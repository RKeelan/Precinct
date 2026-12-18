/**
 * The glTF writer: a model as a binary glTF (`.glb`) file.
 *
 * Each material's buffer becomes a mesh with one primitive, under a node of its own named for the
 * material, and the nodes are the children of one root node. A program can therefore find a
 * material's geometry by the node's name, and a loader such as Three.js's gives each its own
 * object.
 *
 * Precinct's frames have z up and glTF's has y up. The writer turns the data itself, writing the
 * point (x, y, z) as (x, z, −y), so that +y of the model's frame becomes glTF's −z, away from a
 * default camera. The turn is exact, and a program that reads the accessors without the node
 * hierarchy sees the same positions as a viewer does.
 *
 * Texture coordinates are written only for a material with a texture, and as (u, 1 − v), since
 * glTF's v runs down the image and Precinct's runs up it. A texture's alpha is kept for materials
 * with an explicit mask or blend mode. Vertex
 * colours are written only for a buffer whose colours are not all white, since white leaves the
 * material's colour as it is.
 *
 * Each mesh's `extras.pieces` lists the pieces in its buffer, each as an array:
 * `[feature, part, side, start, count]`, followed by the kind's full name when the piece has one,
 * or `null` in that place when it has none but is a fallback, and then `true` for a fallback.
 * `start` and `count` are in the primitive's indices. The scene's `extras` hold the model's `lod`
 * and its `missing` kinds.
 */

import type { Material, MeshData, Model, Piece } from "../look.ts";
import { checkPieces } from "../mesh/data.ts";
import { version } from "../version.ts";
import { concat, encodePng } from "./png.ts";

export interface GltfOptions {
  /**
   * The size in pixels per side for textures without a preference, and the upper limit for
   * textures with one. Must be a power of two no greater than 8192. Without this option a texture
   * uses its preferred size or 256.
   */
  textureSize?: number;
  /**
   * Whether to write the pieces marked `inside`. The default is to write them for a model at
   * `full` detail and to drop them at `reduced`.
   */
  inside?: boolean;
  /** The name of the root node. The default is `precinct`. */
  name?: string;
}

const FLOAT = 5126;
const UNSIGNED_SHORT = 5123;
const UNSIGNED_INT = 5125;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;
const TRIANGLES = 4;
const LINEAR = 9729;
const LINEAR_MIPMAP_LINEAR = 9987;
const REPEAT = 10497;

const defaultMaterial: Material = { colour: [1, 1, 1] };

type Json = Record<string, unknown>;

const emissiveStrength = "KHR_materials_emissive_strength";

export const MAX_TEXTURE_SIZE = 8192;

export function isTextureSize(size: number): boolean {
  return (
    Number.isSafeInteger(size) &&
    size >= 1 &&
    size <= MAX_TEXTURE_SIZE &&
    2 ** Math.round(Math.log2(size)) === size
  );
}

function checkTextureSize(size: number): void {
  if (!isTextureSize(size)) {
    throw new RangeError(
      `the texture size must be a power of two from 1 to ${MAX_TEXTURE_SIZE}, got ${size}`,
    );
  }
}

/**
 * Writes a model as a binary glTF file. Throws a RangeError when the model's pieces do not divide
 * its buffers' triangles among them, as `checkPieces` finds.
 */
export async function writeGltf(
  model: Model,
  options: GltfOptions = {},
): Promise<Uint8Array> {
  const limit = options.textureSize;
  if (limit !== undefined) checkTextureSize(limit);
  const [problem] = checkPieces(model);
  if (problem !== undefined) throw new RangeError(problem);
  const inside = options.inside ?? model.lod === "full";
  const out = new BinaryBuilder();
  const accessors: Json[] = [];
  const materials: Json[] = [];
  const textures: Json[] = [];
  const images: Json[] = [];
  const meshes: Json[] = [];
  const nodes: Json[] = [{ name: options.name ?? "precinct" }];

  for (const [name, data] of Object.entries(model.buffers)) {
    const pieces = model.pieces.filter((piece) => piece.material === name);
    const mesh = inside
      ? { data, pieces }
      : keep(data, pieces, (piece) => piece.side !== "inside");
    const vertices = mesh.data.positions.length / 3;
    if (mesh.data.indices.length === 0 || vertices === 0) continue;

    const material = model.materials[name] ?? defaultMaterial;
    const gltfMaterial = materialJson(name, material);
    if (material.texture) {
      const preferred = material.texture.size;
      if (preferred !== undefined) checkTextureSize(preferred);
      const size =
        preferred === undefined
          ? (limit ?? 256)
          : Math.min(preferred, limit ?? preferred);
      const pixels = await material.texture.draw(size);
      if (pixels.length !== size * size * 4) {
        throw new RangeError(
          `the texture of ${name} is ${pixels.length} bytes, not ${size * size * 4} for ${size} pixels a side`,
        );
      }
      const rgba = Uint8Array.from(pixels);
      if (material.alpha !== "mask" && material.alpha !== "blend") {
        for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
      }
      const png = await encodePng(rgba, size, size);
      images.push({ bufferView: out.view(png), mimeType: "image/png" });
      textures.push({ sampler: 0, source: images.length - 1 });
      (gltfMaterial.pbrMetallicRoughness as Json).baseColorTexture = {
        index: textures.length - 1,
      };
    }
    materials.push(gltfMaterial);

    const attributes = vertexAttributes(mesh.data);
    const accessor = (json: Json) => accessors.push(json) - 1;
    const position = accessor({
      bufferView: out.view(attributes.positions, ARRAY_BUFFER, 12),
      componentType: FLOAT,
      count: vertices,
      type: "VEC3",
      ...bounds(attributes.positions),
    });
    const normal = accessor({
      bufferView: out.view(attributes.normals, ARRAY_BUFFER, 12),
      componentType: FLOAT,
      count: vertices,
      type: "VEC3",
    });
    // Texture coordinates are written only for a material with a texture, which uses them.
    const uv = material.texture
      ? accessor({
          bufferView: out.view(attributes.uvs, ARRAY_BUFFER, 8),
          componentType: FLOAT,
          count: vertices,
          type: "VEC2",
        })
      : undefined;
    const colour = attributes.colours.every((value) => value === 1)
      ? undefined
      : accessor({
          bufferView: out.view(attributes.colours, ARRAY_BUFFER, 12),
          componentType: FLOAT,
          count: vertices,
          type: "VEC3",
        });
    // The largest value of a component type is not a valid index, so 16 bits serve up to 65535
    // vertices, numbered from 0 to 65534.
    const short = vertices <= 0xffff;
    const indices = accessor({
      bufferView: out.view(
        short ? Uint16Array.from(mesh.data.indices) : mesh.data.indices,
        ELEMENT_ARRAY_BUFFER,
      ),
      componentType: short ? UNSIGNED_SHORT : UNSIGNED_INT,
      count: mesh.data.indices.length,
      type: "SCALAR",
    });

    meshes.push({
      name,
      primitives: [
        {
          attributes: {
            POSITION: position,
            NORMAL: normal,
            ...(uv !== undefined ? { TEXCOORD_0: uv } : {}),
            ...(colour !== undefined ? { COLOR_0: colour } : {}),
          },
          indices,
          material: materials.length - 1,
          mode: TRIANGLES,
        },
      ],
      extras: { pieces: mesh.pieces.map(pieceJson) },
    });
    nodes.push({ name, mesh: meshes.length - 1 });
  }

  if (nodes.length > 1) {
    (nodes[0] as Json).children = nodes.slice(1).map((_, i) => i + 1);
  }
  const binary = out.bytes();
  const gltf: Json = {
    asset: { version: "2.0", generator: `Precinct ${version}` },
    scene: 0,
    scenes: [
      { nodes: [0], extras: { lod: model.lod, missing: model.missing } },
    ],
    nodes,
    ...nonEmpty({ meshes, materials, accessors }),
    ...nonEmpty({ bufferViews: out.views }),
    ...nonEmpty({ textures, images }),
    ...(materials.some((material) => material.extensions !== undefined)
      ? { extensionsUsed: [emissiveStrength] }
      : {}),
    ...(textures.length > 0
      ? {
          samplers: [
            {
              magFilter: LINEAR,
              minFilter: LINEAR_MIPMAP_LINEAR,
              wrapS: REPEAT,
              wrapT: REPEAT,
            },
          ],
        }
      : {}),
    ...(binary.length > 0 ? { buffers: [{ byteLength: binary.length }] } : {}),
  };
  return glb(gltf, binary);
}

/** The members of `arrays` that are not empty; glTF does not allow an empty array. */
function nonEmpty(
  arrays: Record<string, unknown[]>,
): Record<string, unknown[]> {
  return Object.fromEntries(
    Object.entries(arrays).filter(([, array]) => array.length > 0),
  );
}

function materialJson(name: string, material: Material): Json {
  const [r, g, b] = material.colour.map(clamp);
  const opacity =
    material.alpha === "opaque" ? 1 : clamp(material.opacity ?? 1);
  const alpha = material.alpha ?? (opacity < 1 ? "blend" : "opaque");
  const emission = material.emissive;
  const strength = emission?.strength ?? 1;
  return {
    name,
    pbrMetallicRoughness: {
      baseColorFactor: [r, g, b, opacity],
      metallicFactor: clamp(material.metalness ?? 0),
      roughnessFactor: clamp(material.roughness ?? 1),
    },
    ...(alpha !== "opaque" ? { alphaMode: alpha.toUpperCase() } : {}),
    ...(alpha === "mask" && material.cutoff !== undefined
      ? { alphaCutoff: clamp(material.cutoff) }
      : {}),
    ...(emission === undefined
      ? {}
      : {
          emissiveFactor: emission.colour.map(
            (channel) => clamp(channel) * clamp(strength),
          ),
          ...(strength > 1
            ? {
                extensions: {
                  [emissiveStrength]: { emissiveStrength: strength },
                },
              }
            : {}),
        }),
  };
}

function pieceJson(piece: Piece): unknown[] {
  const row: unknown[] = [
    piece.feature,
    piece.part,
    piece.side,
    piece.start,
    piece.count,
  ];
  if (
    piece.kind !== undefined ||
    piece.fallback ||
    piece.facingSpace !== undefined
  )
    row.push(piece.kind ?? null);
  if (piece.fallback || piece.facingSpace !== undefined)
    row.push(piece.fallback ?? null);
  if (piece.facingSpace !== undefined) row.push(piece.facingSpace);
  return row;
}

/**
 * The pieces of a buffer for which `wanted` holds, with only their triangles and the vertices
 * those use, and each piece's range of indices made to match.
 */
function keep(
  data: MeshData,
  pieces: Piece[],
  wanted: (piece: Piece) => boolean,
): { data: MeshData; pieces: Piece[] } {
  const kept = pieces.filter(wanted);
  const renumber = new Int32Array(data.positions.length / 3).fill(-1);
  const indices = new Uint32Array(
    kept.reduce((sum, piece) => sum + piece.count, 0),
  );
  const order: number[] = [];
  const result: Piece[] = [];
  let at = 0;
  for (const piece of kept) {
    result.push({ ...piece, start: at });
    for (let i = piece.start; i < piece.start + piece.count; i++) {
      const old = data.indices[i] as number;
      if (renumber[old] === -1) {
        renumber[old] = order.length;
        order.push(old);
      }
      indices[at++] = renumber[old] as number;
    }
  }
  const gather = (array: Float32Array, width: number) => {
    const copy = new Float32Array(order.length * width);
    order.forEach((old, i) => {
      copy.set(array.subarray(old * width, (old + 1) * width), i * width);
    });
    return copy;
  };
  return {
    data: {
      positions: gather(data.positions, 3),
      normals: gather(data.normals, 3),
      uvs: gather(data.uvs, 2),
      colours: gather(data.colours, 3),
      indices,
    },
    pieces: result,
  };
}

/** The vertex attributes in glTF's frame and conventions. */
function vertexAttributes(data: MeshData): {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colours: Float32Array;
} {
  const yUp = (array: Float32Array) => {
    const turned = new Float32Array(array.length);
    for (let i = 0; i < array.length; i += 3) {
      turned[i] = array[i] as number;
      turned[i + 1] = array[i + 2] as number;
      turned[i + 2] = -(array[i + 1] as number) || 0;
    }
    return turned;
  };
  const uvs = new Float32Array(data.uvs.length);
  for (let i = 0; i < uvs.length; i += 2) {
    uvs[i] = data.uvs[i] as number;
    uvs[i + 1] = 1 - (data.uvs[i + 1] as number);
  }
  return {
    positions: yUp(data.positions),
    normals: yUp(data.normals),
    uvs,
    colours: data.colours.map(clamp),
  };
}

function bounds(positions: Float32Array): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const k = i % 3;
    const value = positions[i] as number;
    if (value < (min[k] as number)) min[k] = value;
    if (value > (max[k] as number)) max[k] = value;
  }
  return { min, max };
}

function clamp(value: number): number {
  return Math.min(Math.max(value, 0), 1);
}

/** The binary chunk, built up one buffer view at a time, each starting on a 4-byte boundary. */
class BinaryBuilder {
  readonly views: Json[] = [];
  private readonly parts: Uint8Array[] = [];
  private length = 0;

  /** Adds `data` as a buffer view, and returns the view's index. */
  view(data: ArrayBufferView, target?: number, byteStride?: number): number {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    this.views.push({
      buffer: 0,
      byteOffset: this.length,
      byteLength: bytes.length,
      ...(byteStride !== undefined ? { byteStride } : {}),
      ...(target !== undefined ? { target } : {}),
    });
    this.parts.push(bytes);
    this.length += bytes.length;
    const padding = (4 - (this.length % 4)) % 4;
    if (padding > 0) {
      this.parts.push(new Uint8Array(padding));
      this.length += padding;
    }
    return this.views.length - 1;
  }

  bytes(): Uint8Array {
    return concat(this.parts);
  }
}

/** The GLB container: a 12-byte header, the JSON chunk and the binary chunk. */
function glb(gltf: Json, binary: Uint8Array): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(gltf));
  const json = new Uint8Array(Math.ceil(text.length / 4) * 4).fill(0x20);
  json.set(text);
  const chunks = [chunkHeader(json.length, 0x4e4f534a), json];
  if (binary.length > 0)
    chunks.push(chunkHeader(binary.length, 0x004e4942), binary);
  const body = concat(chunks);
  const header = new Uint8Array(12);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, 12 + body.length, true);
  return concat([header, body]);
}

function chunkHeader(length: number, type: number): Uint8Array {
  const header = new Uint8Array(8);
  const view = new DataView(header.buffer);
  view.setUint32(0, length, true);
  view.setUint32(4, type, true);
  return header;
}
