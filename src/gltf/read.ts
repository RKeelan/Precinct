/**
 * The glTF reader: what a binary glTF (`.glb`) file says about its drawing, for a check of a file
 * that a packer has compressed.
 *
 * It decodes no compressed data. The JSON gives the counts, the materials, the nodes' transforms
 * and the least and greatest position of each primitive. The values in a buffer view that is not
 * compressed are read, and otherwise the bounds that the accessor states are taken.
 */

import {
  GlbError,
  type GltfDocument,
  invalid,
  readDocument,
} from "./document.ts";

export { GlbError };

/** The least and greatest value on each axis. */
export interface Box {
  min: number[];
  max: number[];
}

/** What is known of the values of a vertex attribute without decoding it. */
export type Extent =
  /** The least and greatest values. */
  | { known: "values"; box: Box }
  /**
   * The least and greatest values that the attribute's integers can stand for, and the step from
   * one to the next on each axis.
   */
  | { known: "limits"; box: Box; step: number[] }
  | { known: "nothing" };

/** What is known of the texture coordinates of a primitive, with any texture transform applied. */
export type Coordinates = Extent & {
  /** Whether they are integers, which stand for coordinates only through a transform. */
  integers: boolean;
  /** Whether a texture transform applies to them. */
  transformed: boolean;
};

export type MaterialValue = number | string | boolean | number[];

/** One glTF material, with everything drawn in it. */
export interface GlbMaterial {
  name: string;
  /** The effective value of each property, with glTF's default where the file states none. */
  values: Record<string, MaterialValue>;
  /** How the base colour's texture is sampled, for a material with one. */
  texture?: Record<string, MaterialValue>;
  triangles: number;
  /** The box round it in the frame of the scene. */
  bounds: Box;
  /** The texture coordinates of each primitive. One without any has no entry. */
  coordinates: Coordinates[];
  /** The vertex colours of each primitive. One without any has no entry. */
  colours: Extent[];
  primitives: number;
}

export interface GlbDrawing {
  /** The length of the file. */
  bytes: number;
  /** The part of `bytes` that is textures. */
  textureBytes: number;
  /** Whether any of the data is compressed, so that it is not read. */
  compressed: boolean;
  /** The vertices the file stores, whether or not a node draws them. */
  vertices: number;
  /** The length of the indices the file stores, uncompressed. */
  indexBytes: number;
  /** The materials that the scene draws anything in. */
  materials: GlbMaterial[];
  /** The level of detail, where the file has the one that `writeGltf` states. */
  lod?: string;
}

const JSON_CHUNK = 0x4e4f534a;
const BINARY_CHUNK = 0x004e4942;

type Item<K extends keyof GltfDocument> = GltfDocument[K] extends (infer T)[]
  ? T
  : never;

/** Reads a drawing. Throws a GlbError if the file is damaged or its geometry cannot be counted. */
export function readGlb(bytes: Uint8Array): GlbDrawing {
  const { json, binary } = chunksOf(bytes);
  const document = readDocument(json);
  const views = viewsOf(document, binary);
  const textureBytes = textureBytesOf(document, views);
  const materials = document.materials.map((material, i) =>
    materialOf(document, material, `materials[${i}]`),
  );
  const { meshes, vertices, indexBytes } = meshesOf(document, views, materials);

  for (const { mesh, transform } of drawnNodes(document)) {
    for (const primitive of itemOf(meshes, mesh, "meshes")) {
      const { material } = primitive;
      const bounds = moved(transform, primitive.bounds);
      material.bounds =
        material.primitives === 0 ? bounds : around([material.bounds, bounds]);
      material.primitives++;
      material.triangles += primitive.triangles;
      material.colours.push(...primitive.colours);
      material.coordinates.push(...primitive.coordinates);
    }
  }
  const drawn = materials.filter((material) => material.primitives > 0);
  if (drawn.length === 0) throw new GlbError("draws nothing");
  const { lod } = itemOf(document.scenes, document.scene, "scenes").extras;
  return {
    bytes: bytes.length,
    textureBytes,
    compressed: views.some((view) => view.data === undefined),
    vertices,
    indexBytes,
    materials: drawn,
    ...(lod === undefined ? {} : { lod }),
  };
}

function chunksOf(bytes: Uint8Array): { json: unknown; binary: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 12 || view.getUint32(0, true) !== 0x46546c67)
    throw new GlbError("is not a binary glTF file");
  const version = view.getUint32(4, true);
  if (version !== 2)
    throw new GlbError(`is glTF version ${version}, not version 2`);
  const length = view.getUint32(8, true);
  if (length > bytes.length)
    throw new GlbError(
      `is truncated: it has ${bytes.length} of ${length} bytes`,
    );
  if (length < bytes.length)
    throw new GlbError(`has ${bytes.length - length} bytes after its end`);
  const chunks: { type: number; data: Uint8Array }[] = [];
  for (let at = 12; at < length;) {
    const size = at + 8 <= length ? view.getUint32(at, true) : Infinity;
    if (at + 8 + size > length)
      throw new GlbError("has a chunk that runs past its end");
    chunks.push({
      type: view.getUint32(at + 4, true),
      data: bytes.subarray(at + 8, at + 8 + size),
    });
    at += 8 + size;
  }
  const [first, second] = chunks;
  if (first?.type !== JSON_CHUNK) throw new GlbError("has no JSON chunk");
  let json: unknown;
  try {
    json = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(first.data),
    );
  } catch {
    throw new GlbError("has a JSON chunk that is not valid JSON");
  }
  return {
    json,
    binary: second?.type === BINARY_CHUNK ? second.data : new Uint8Array(0),
  };
}

function itemOf<T>(items: T[], index: number, kind: string): T {
  const item = items[index];
  if (item === undefined) throw invalid(`it has no ${kind}[${index}]`);
  return item;
}

interface View {
  /** The bytes, unless they are compressed. */
  data?: DataView;
  /** The length, uncompressed. */
  length: number;
  /** The stride that the view states. */
  stride?: number;
  /** The stride that compressed data unpacks to. */
  unpacked?: number;
}

/** The buffer views, once each is found to have bytes of its own in the file. */
function viewsOf(
  { buffers, bufferViews }: GltfDocument,
  binary: Uint8Array,
): View[] {
  const isFallback = ({ extensions }: Item<"buffers">) =>
    Object.values(extensions).some((extension) => extension?.fallback === true);
  buffers.forEach((buffer, i) => {
    if (isFallback(buffer)) return;
    if (i > 0 || buffer.uri !== undefined)
      throw new GlbError("keeps geometry outside the file");
    if (buffer.byteLength > binary.length)
      throw new GlbError(
        `is damaged: its data has ${binary.length} of ${buffer.byteLength} bytes`,
      );
  });

  const spans: { from: number; to: number; what: string }[] = [];
  const views = bufferViews.map((view, i): View => {
    const what = `bufferViews[${i}]`;
    const { EXT_meshopt_compression, KHR_meshopt_compression } =
      view.extensions;
    const compressed = EXT_meshopt_compression ?? KHR_meshopt_compression;
    const stored = compressed ?? view;
    for (const { buffer, byteOffset, byteLength } of [view, stored])
      if (
        byteOffset + byteLength >
        itemOf(buffers, buffer, "buffers").byteLength
      )
        throw new GlbError(
          `is damaged: ${what} runs past the end of its buffer`,
        );
    if (isFallback(itemOf(buffers, stored.buffer, "buffers")))
      throw new GlbError(`is damaged: ${what} has no data`);
    const { byteOffset: from, byteLength } = stored;
    spans.push({ from, to: from + byteLength, what });
    const shared = { length: view.byteLength, stride: view.byteStride };
    if (compressed === undefined)
      return {
        ...shared,
        data: new DataView(binary.buffer, binary.byteOffset + from, byteLength),
      };
    const { count, byteStride: unpacked } = compressed;
    if (count * unpacked !== view.byteLength)
      throw new GlbError(
        `is damaged: ${what} unpacks to ${count * unpacked} of ${view.byteLength} bytes`,
      );
    return { ...shared, unpacked };
  });

  spans.sort((a, b) => a.from - b.from);
  spans.forEach(({ from, what }, i) => {
    const before = spans[i - 1];
    if (before !== undefined && before.to > from)
      throw new GlbError(`is damaged: ${before.what} and ${what} overlap`);
  });
  return views;
}

/** The bytes of the images in the file, none of which is geometry. */
function textureBytesOf(
  { images, accessors }: GltfDocument,
  views: View[],
): number {
  const geometry = new Set(accessors.map((accessor) => accessor.bufferView));
  const embedded = new Set<number>();
  let bytes = 0;
  images.forEach(({ uri, bufferView, mimeType }, i) => {
    if (uri?.startsWith("data:")) bytes += uri.length;
    if (uri !== undefined) return;
    if (bufferView === undefined || mimeType === undefined)
      throw invalid(`images[${i}] has no data`);
    const { data, length } = itemOf(views, bufferView, "bufferViews");
    if (data === undefined || geometry.has(bufferView))
      throw invalid(`the data of images[${i}] is not an image`);
    if (!embedded.has(bufferView)) bytes += length;
    embedded.add(bufferView);
  });
  return bytes;
}

interface Component {
  size: number;
  /** The least and greatest integer, for a type of integers. */
  range?: [number, number];
  read(data: DataView, at: number): number;
}

const components: Record<Item<"accessors">["componentType"], Component> = {
  5120: { size: 1, range: [-128, 127], read: (d, at) => d.getInt8(at) },
  5121: { size: 1, range: [0, 255], read: (d, at) => d.getUint8(at) },
  5122: {
    size: 2,
    range: [-32768, 32767],
    read: (d, at) => d.getInt16(at, true),
  },
  5123: { size: 2, range: [0, 65535], read: (d, at) => d.getUint16(at, true) },
  5125: {
    size: 4,
    range: [0, 4294967295],
    read: (d, at) => d.getUint32(at, true),
  },
  5126: { size: 4, read: (d, at) => d.getFloat32(at, true) },
};

/** What an accessor can hold, by what it is used for, with the extensions that are supported. */
interface Use {
  widths: Record<string, number>;
  componentTypes: number[];
  /** Whether integers have to be normalized. */
  normalized?: true;
}

const uses = {
  indices: { widths: { SCALAR: 1 }, componentTypes: [5121, 5123, 5125] },
  positions: {
    widths: { VEC3: 3 },
    componentTypes: [5120, 5121, 5122, 5123, 5126],
  },
  normals: {
    widths: { VEC3: 3 },
    componentTypes: [5120, 5122, 5126],
    normalized: true,
  },
  "texture coordinates": {
    widths: { VEC2: 2 },
    componentTypes: [5120, 5121, 5122, 5123, 5126],
  },
  colours: {
    widths: { VEC3: 3, VEC4: 4 },
    componentTypes: [5121, 5123, 5126],
    normalized: true,
  },
} satisfies Record<string, Use>;

interface Accessor {
  count: number;
  /** The length of one component in bytes. */
  size: number;
  integers: boolean;
  extent: Extent;
}

function accessorOf(
  { accessors }: GltfDocument,
  views: View[],
  index: number,
  use: keyof typeof uses,
): Accessor {
  const accessor = itemOf(accessors, index, "accessors");
  const what = `accessors[${index}]`;
  const allowed: Use = uses[use];
  const { size, range, read } = components[accessor.componentType];
  const width = Object.hasOwn(allowed.widths, accessor.type)
    ? allowed.widths[accessor.type]
    : undefined;
  const { count, byteOffset, normalized } = accessor;
  if (
    width === undefined ||
    !allowed.componentTypes.includes(accessor.componentType) ||
    (allowed.normalized && range !== undefined && !normalized)
  )
    throw invalid(`${what} cannot hold ${use}`);

  const view = itemOf(views, accessor.bufferView, "bufferViews");
  const element = width * size;
  const { stride = element } = view;
  if (stride < element || (view.unpacked ?? stride) !== stride)
    throw new GlbError(
      `is damaged: ${what} has elements of ${element} bytes and a stride of ${stride}, but its data has a stride of ${view.unpacked ?? stride}`,
    );
  if (byteOffset + (count - 1) * stride + element > view.length)
    throw new GlbError(`is damaged: ${what} runs past the end of its data`);

  const top = normalized ? range?.[1] : undefined;
  const value = (stored: number) =>
    top === undefined ? stored : Math.max(stored / top, -1);
  const filled = (stored: number): number[] => Array(width).fill(stored);
  const { min, max } = accessor;
  if (
    [min, max].some((side) => side !== undefined && side.length !== width) ||
    min?.some((low, k) => low > (max?.[k] ?? low))
  )
    throw invalid(`the min and max of ${what} do not agree`);
  let extent: Extent;
  if (view.data !== undefined) {
    const box: Box = { min: filled(Infinity), max: filled(-Infinity) };
    for (let i = 0; i < count; i++)
      for (let k = 0; k < width; k++) {
        const stored = value(
          read(view.data, byteOffset + i * stride + k * size),
        );
        // A minimum of NaN stays NaN, so no later comparison accepts it.
        box.min[k] = Math.min(box.min[k] as number, stored);
        box.max[k] = Math.max(box.max[k] as number, stored);
      }
    extent = { known: "values", box };
  } else if (min !== undefined && max !== undefined) {
    extent = {
      known: "values",
      box: { min: min.map(value), max: max.map(value) },
    };
  } else if (range !== undefined) {
    const [low, high] = range.map(value) as [number, number];
    extent = {
      known: "limits",
      box: { min: filled(low), max: filled(high) },
      step: filled(1 / (top ?? 1)),
    };
  } else extent = { known: "nothing" };
  return { count, size, integers: range !== undefined, extent };
}

/** A material that nothing is drawn in yet, and the transform of its texture. */
type Material = GlbMaterial & { transform?: TextureTransform };
type TextureTransform = NonNullable<
  NonNullable<
    Item<"materials">["pbrMetallicRoughness"]["baseColorTexture"]
  >["extensions"]["KHR_texture_transform"]
>;

function materialOf(
  { textures, samplers, images }: GltfDocument,
  json: Item<"materials">,
  what: string,
): Material {
  const surface = json.pbrMetallicRoughness;
  const strength =
    json.extensions.KHR_materials_emissive_strength?.emissiveStrength ?? 1;
  const material: Material = {
    name: json.name,
    values: {
      colour: surface.baseColorFactor.slice(0, 3),
      opacity: surface.baseColorFactor[3] as number,
      "alpha mode": json.alphaMode,
      ...(json.alphaMode === "MASK"
        ? { "alpha cutoff": json.alphaCutoff }
        : {}),
      metalness: surface.metallicFactor,
      roughness: surface.roughnessFactor,
      emission: json.emissiveFactor.map((channel) => channel * strength),
      "double-sided setting": json.doubleSided,
    },
    triangles: 0,
    bounds: { min: [], max: [] },
    coordinates: [],
    colours: [],
    primitives: 0,
  };
  const info = surface.baseColorTexture;
  if (info === undefined) return material;
  const { source, sampler, extensions } = itemOf(
    textures,
    info.index,
    "textures",
  );
  const image =
    source ??
    Object.values(extensions).find((format) => format !== undefined)?.source;
  if (image === undefined) throw invalid(`the texture of ${what} has no image`);
  itemOf(images, image, "images");
  const { wrapS, wrapT, magFilter, minFilter } =
    sampler === undefined
      ? { wrapS: 10497, wrapT: 10497 }
      : itemOf(samplers, sampler, "samplers");
  return {
    ...material,
    transform: info.extensions.KHR_texture_transform,
    texture: {
      "horizontal wrap mode": wrapS,
      "vertical wrap mode": wrapT,
      "magnification filter": magFilter ?? "unset",
      "minification filter": minFilter ?? "unset",
    },
  };
}

interface Primitive {
  material: Material;
  triangles: number;
  bounds: Box;
  coordinates: Coordinates[];
  colours: Extent[];
}

/** The meshes, and what they store. Data that several primitives share counts once. */
function meshesOf(
  document: GltfDocument,
  views: View[],
  materials: Material[],
): { meshes: Primitive[][]; vertices: number; indexBytes: number } {
  const known = new Map<string, Accessor>();
  const accessor = (index: number, use: keyof typeof uses) => {
    const key = `${index} ${use}`;
    const found = known.get(key) ?? accessorOf(document, views, index, use);
    known.set(key, found);
    return found;
  };
  const quantized = document.extensionsUsed.includes("KHR_mesh_quantization");
  const meshes = document.meshes.map(({ primitives }, m) =>
    primitives.map(({ attributes, ...json }, p): Primitive => {
      const what = `meshes[${m}].primitives[${p}]`;
      const position = accessor(attributes.POSITION, "positions");
      if (position.extent.known !== "values")
        throw invalid(`the positions of ${what} have no min and max`);
      if (position.integers && !quantized)
        throw invalid(
          "it has integer positions, but extensionsUsed leaves out KHR_mesh_quantization",
        );
      const attribute = (
        index: number | undefined,
        use: keyof typeof uses,
      ): Accessor[] => {
        if (index === undefined) return [];
        const found = accessor(index, use);
        if (found.count !== position.count)
          throw invalid(
            `${what} has ${found.count} ${use} for ${position.count} positions`,
          );
        return [found];
      };
      attribute(attributes.NORMAL, "normals");

      const indices =
        json.indices === undefined
          ? undefined
          : accessor(json.indices, "indices");
      if (
        indices?.extent.known === "values" &&
        (indices.extent.box.max[0] as number) >= position.count
      )
        throw new GlbError(
          `is damaged: the indices of ${what} reach ${indices.extent.box.max[0]}, but it has ${position.count} vertices`,
        );
      const corners = (indices ?? position).count;
      if (corners % 3 !== 0)
        throw invalid(`${what} has ${corners} corners, not a multiple of 3`);

      const material = itemOf(materials, json.material, "materials");
      const coordinates = attribute(
        attributes.TEXCOORD_0,
        "texture coordinates",
      );
      return {
        material,
        triangles: corners / 3,
        bounds: position.extent.box,
        coordinates: coordinates.map((c) => placed(c, material.transform)),
        colours: attribute(attributes.COLOR_0, "colours").map((c) => c.extent),
      };
    }),
  );
  const total = (use: keyof typeof uses, of: (found: Accessor) => number) =>
    [...known]
      .filter(([key]) => key.endsWith(` ${use}`))
      .reduce((sum, [, found]) => sum + of(found), 0);
  return {
    meshes,
    vertices: total("positions", ({ count }) => count),
    indexBytes: total("indices", ({ count, size }) => count * size),
  };
}

function placed(
  { integers, extent }: Accessor,
  transform: TextureTransform | undefined,
): Coordinates {
  const shared = { integers, transformed: transform !== undefined };
  if (transform === undefined || extent.known === "nothing")
    return { ...extent, ...shared };
  const { offset, scale } = transform;
  const move = (side: number[]) =>
    side.map((v, k) => (offset[k] as number) + (scale[k] as number) * v);
  const ends = [move(extent.box.min), move(extent.box.max)];
  const box = around(ends.map((end) => ({ min: end, max: end })));
  return extent.known === "values"
    ? { known: "values", box, ...shared }
    : {
        known: "limits",
        box,
        step: extent.step.map((v, k) => Math.abs(v * (scale[k] as number))),
        ...shared,
      };
}

/** A transform to the scene's frame: three rows of four. */
type Transform = number[][];

const identity: Transform = [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, 1, 0],
];

/** The nodes of the scene that draw a mesh. */
function drawnNodes({
  scene,
  scenes,
  nodes,
}: GltfDocument): { mesh: number; transform: Transform }[] {
  const drawn: { mesh: number; transform: Transform }[] = [];
  const seen = new Set<number>();
  const waiting = [
    { indices: itemOf(scenes, scene, "scenes").nodes, outer: identity },
  ];
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop())
    for (const index of next.indices) {
      const node = itemOf(nodes, index, "nodes");
      if (seen.has(index))
        throw invalid(`nodes[${index}] is in the scene twice`);
      seen.add(index);
      const transform = compose(next.outer, transformOf(node));
      if (node.mesh !== undefined) drawn.push({ mesh: node.mesh, transform });
      waiting.push({ indices: node.children, outer: transform });
    }
  return drawn;
}

function transformOf({
  matrix,
  rotation,
  scale,
  translation,
}: Item<"nodes">): Transform {
  if (matrix !== undefined)
    return [0, 1, 2].map((row) =>
      [0, 4, 8, 12].map((column) => matrix[column + row] as number),
    );
  const [x, y, z, w] = rotation as [number, number, number, number];
  const turn = [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
  return turn.map((row, i) => [
    ...row.map((value, k) => value * (scale[k] as number)),
    translation[i] as number,
  ]);
}

function compose(outer: Transform, inner: Transform): Transform {
  return outer.map((row) =>
    [0, 1, 2, 3].map(
      (column) =>
        inner.reduce(
          (sum, r, k) => sum + (row[k] as number) * (r[column] as number),
          0,
        ) + (column === 3 ? (row[3] as number) : 0),
    ),
  );
}

/** The box round a box that has been moved. It is exact unless the box is turned off its axes. */
function moved(transform: Transform, { min, max }: Box): Box {
  const ends = transform.map((row) => {
    let [low, high] = [row[3] as number, row[3] as number];
    min.forEach((value, k) => {
      const a = (row[k] as number) * value;
      const b = (row[k] as number) * (max[k] as number);
      low += Math.min(a, b);
      high += Math.max(a, b);
    });
    return [low, high] as const;
  });
  return { min: ends.map(([low]) => low), max: ends.map(([, high]) => high) };
}

/** The box round one or more boxes. */
export function around(boxes: Box[]): Box {
  return boxes.reduce((a, b) => ({
    min: a.min.map((v, k) => Math.min(v, b.min[k] as number)),
    max: a.max.map((v, k) => Math.max(v, b.max[k] as number)),
  }));
}
