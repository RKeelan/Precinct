import { describe, expect, mock, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { validateBytes } from "gltf-validator";
import packageJson from "../../package.json";
import type {
  Material,
  MeshBuffer,
  MeshData,
  Model,
  Piece,
  Side,
  Vec3,
} from "../look.ts";
import { createMeshBuffer } from "../mesh/buffer.ts";
import { checkMesh, freezeMesh } from "../mesh/data.ts";
import { cross, dot, sub } from "../mesh/vec3.ts";
import { glbDigest } from "../test-golden.ts";
import { writeGltf } from "./write.ts";

// biome-ignore lint/suspicious/noExplicitAny: the glTF JSON is read without a schema.
type Json = any;

interface Glb {
  json: Json;
  bin: Uint8Array;
}

/** Reads a GLB, checking its header and the length, type and alignment of each chunk. */
function parseGlb(bytes: Uint8Array): Glb {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint32(0, true)).toBe(0x46546c67);
  expect(view.getUint32(4, true)).toBe(2);
  expect(view.getUint32(8, true)).toBe(bytes.length);
  const jsonLength = view.getUint32(12, true);
  expect(view.getUint32(16, true)).toBe(0x4e4f534a);
  expect(jsonLength % 4).toBe(0);
  const json = JSON.parse(
    new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)),
  );
  let bin: Uint8Array = new Uint8Array(0);
  const binAt = 20 + jsonLength;
  if (binAt < bytes.length) {
    const binLength = view.getUint32(binAt, true);
    expect(view.getUint32(binAt + 4, true)).toBe(0x004e4942);
    expect(binLength % 4).toBe(0);
    expect(binAt + 8 + binLength).toBe(bytes.length);
    bin = bytes.subarray(binAt + 8, binAt + 8 + binLength);
    expect(json.buffers).toEqual([{ byteLength: binLength }]);
  } else {
    expect(binAt).toBe(bytes.length);
    expect(json.buffers).toBeUndefined();
  }
  return { json, bin };
}

const sizes: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3 };

/** Reads an accessor's values, as numbers in rows of the accessor's type. */
function read({ json, bin }: Glb, index: number): number[][] {
  const accessor = json.accessors[index];
  const view = json.bufferViews[accessor.bufferView];
  const width = sizes[accessor.type] as number;
  const component = accessor.componentType === 5123 ? 2 : 4;
  const stride = view.byteStride ?? width * component;
  const data = new DataView(
    bin.buffer,
    bin.byteOffset + view.byteOffset,
    view.byteLength,
  );
  const rows = [];
  for (let i = 0; i < accessor.count; i++) {
    const row = [];
    for (let k = 0; k < width; k++) {
      const at = i * stride + k * component + (accessor.byteOffset ?? 0);
      row.push(
        accessor.componentType === 5126
          ? data.getFloat32(at, true)
          : accessor.componentType === 5123
            ? data.getUint16(at, true)
            : data.getUint32(at, true),
      );
    }
    rows.push(row);
  }
  return rows;
}

function primitive(glb: Glb, material: string): Json {
  const mesh = glb.json.meshes.find((m: Json) => m.name === material);
  return mesh.primitives[0];
}

test("GLB goldens ignore normal round-off and detect position and index changes", async () => {
  const bytes = await writeGltf(hall());
  const expected = glbDigest(bytes);
  const { json, bin } = parseGlb(bytes);
  const { attributes, indices } = json.meshes[0].primitives[0];
  const offset = (index: number) =>
    json.bufferViews[json.accessors[index].bufferView].byteOffset ?? 0;
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const normal = offset(attributes.NORMAL);
  const zero = [0, 4, 8].find((i) => view.getFloat32(normal + i, true) === 0);
  expect(zero).toBeDefined();
  const component = normal + (zero as number);
  view.setFloat32(component, -4e-16, true);
  expect(glbDigest(bytes)).toBe(expected);
  expect(view.getFloat32(component, true)).toBe(Math.fround(-4e-16));
  view.setFloat32(component, 2e-5, true);
  expect(glbDigest(bytes)).not.toBe(expected);
  view.setFloat32(component, 0, true);

  const position = offset(attributes.POSITION);
  const x = view.getFloat32(position, true);
  view.setFloat32(position, x + 0.01, true);
  expect(glbDigest(bytes)).not.toBe(expected);
  view.setFloat32(position, x, true);

  const index = offset(indices);
  view.setUint16(index, view.getUint16(index, true) + 1, true);
  expect(glbDigest(bytes)).not.toBe(expected);
});

test("GLB goldens survive one float32 ULP per coordinate and detect a removed triangle", async () => {
  const model = hall();
  const expected = glbDigest(await writeGltf(model));
  for (const { positions } of Object.values(model.buffers)) {
    const bits = new Uint32Array(
      positions.buffer,
      positions.byteOffset,
      positions.length,
    );
    for (let i = 0; i < bits.length; i++) bits[i] = (bits[i] as number) + 1;
  }
  expect(glbDigest(await writeGltf(model))).toBe(expected);

  const roof = model.pieces.find(({ part }) => part === "roof") as Piece;
  const tile = model.buffers.tile as MeshData;
  const shortened = {
    ...model,
    pieces: model.pieces.map((p) =>
      p === roof ? { ...p, count: p.count - 3 } : p,
    ),
    buffers: {
      ...model.buffers,
      tile: { ...tile, indices: tile.indices.slice(0, -3) },
    },
  };
  expect(glbDigest(await writeGltf(shortened))).not.toBe(expected);
});

function piece(
  feature: string,
  part: Piece["part"],
  side: Side,
  buffer: MeshBuffer,
  appended: () => void,
  extra: Partial<Piece> = {},
): Omit<Piece, "material"> {
  const start = buffer.indices.length;
  appended();
  return {
    feature,
    part,
    side,
    start,
    count: buffer.indices.length - start,
    ...extra,
  };
}

const drawn: number[] = [];

const materials: Record<string, Material> = {
  masonry: { colour: [0.5, 0.4, 0.3], roughness: 0.8 },
  glass: {
    colour: [0.1, 0.2, 0.3],
    opacity: 0.3,
    roughness: 0.05,
    metalness: 0,
  },
  tile: {
    colour: [0.6, 0.3, 0.2],
    metalness: 1,
    texture: {
      metres: 0.5,
      draw: async (size) => {
        drawn.push(size);
        const pixels = new Uint8ClampedArray(size * size * 4);
        for (let i = 0; i < size * size; i++) {
          const v = ((i % size) + Math.floor(i / size)) % 2 ? 255 : 64;
          pixels.set([v, v, v, 255], i * 4);
        }
        return pixels;
      },
    },
  },
  earth: { colour: [0.3, 0.25, 0.2] },
};

/**
 * A hall 4 m by 3 m: its floor, inside, and the outer face of its north wall at y = 3, in
 * masonry; a pane of glass in the wall; and a tiled roof facet, made as a fallback.
 */
function hall(lod: Model["lod"] = "full"): Model {
  const masonry = createMeshBuffer();
  const glass = createMeshBuffer();
  const tile = createMeshBuffer();
  const pieces: Piece[] = [
    {
      material: "masonry",
      ...piece("hall", "floor", "inside", masonry, () =>
        masonry.poly(
          [
            [0, 0, 0],
            [4, 0, 0],
            [4, 3, 0],
            [0, 3, 0],
          ],
          (p) => [p[0], p[1]],
          [1, 1, 1],
        ),
      ),
    },
    {
      material: "masonry",
      ...piece("north-wall", "wall", "outside", masonry, () =>
        masonry.grid(
          [4, 3, 0],
          [0, 3, 0],
          [0, 3, 2.5],
          [4, 3, 2.5],
          2,
          1,
          (a, t) => [a * 4, t * 2.5],
          (_, a) => [1, 1 - a / 4, 1],
        ),
      ),
    },
    {
      material: "glass",
      ...piece(
        "hall-window",
        "opening",
        "outside",
        glass,
        () =>
          glass.poly(
            [
              [1, 3, 1],
              [2, 3, 1],
              [2, 3, 2],
              [1, 3, 2],
            ],
            () => [0, 0],
            [1, 1, 1],
            [0, 1, 0],
          ),
        { kind: "window.lattice" },
      ),
    },
    {
      material: "tile",
      ...piece(
        "hall-roof",
        "roof",
        "outside",
        tile,
        () =>
          tile.poly(
            [
              [0, 0, 2.5],
              [4, 0, 2.5],
              [4, 1.5, 3.5],
              [0, 1.5, 3.5],
            ],
            (p) => [p[0] / 0.5, p[2] / 0.5],
            (p) => [1, 1, 0.8 + p[2] / 20],
          ),
        { fallback: true },
      ),
    },
  ];
  return {
    lod,
    materials,
    buffers: {
      masonry: freezeMesh(masonry),
      glass: freezeMesh(glass),
      tile: freezeMesh(tile),
    },
    pieces,
    missing: [
      { feature: "hall-roof", kind: "pitched", reason: { type: "absent" } },
    ],
  };
}

/** Reads an 8-bit RGBA PNG, undoing each row's filter. */
function decodePng(png: Uint8Array): { width: number; pixels: Uint8Array } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  expect([png[24], png[25]]).toEqual([8, 6]);
  const parts: Uint8Array[] = [];
  for (let at = 8; at < png.length;) {
    const length = view.getUint32(at);
    const type = new TextDecoder().decode(png.subarray(at + 4, at + 8));
    if (type === "IDAT") parts.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * 4;
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x] as number;
      const left = x >= 4 ? (pixels[y * stride + x - 4] as number) : 0;
      const up = y > 0 ? (pixels[(y - 1) * stride + x] as number) : 0;
      const corner =
        x >= 4 && y > 0 ? (pixels[(y - 1) * stride + x - 4] as number) : 0;
      const p = left + up - corner;
      const [pa, pb, pc] = [p - left, p - up, p - corner].map(Math.abs) as [
        number,
        number,
        number,
      ];
      const paeth = pa <= pb && pa <= pc ? left : pb <= pc ? up : corner;
      const predicted = [0, left, up, (left + up) >> 1, paeth][
        filter as number
      ] as number;
      pixels[y * stride + x] = (value + predicted) & 0xff;
    }
  }
  return { width, pixels };
}

async function validate(bytes: Uint8Array): Promise<Json> {
  const report = await validateBytes(bytes, { format: "glb", maxIssues: 0 });
  return report.issues.messages.filter((m) => m.severity <= 1);
}

describe("writeGltf", () => {
  test("writes a GLB that the Khronos validator reports no issues in, unused objects included", async () => {
    const bytes = await writeGltf(hall());
    parseGlb(bytes);
    const report = await validateBytes(bytes, { format: "glb", maxIssues: 0 });
    expect(report.issues.messages).toEqual([]);
  });

  test("writes normals that pass checkMesh's tolerance as normals the Khronos validator accepts", async () => {
    const model = hall();
    const masonry = model.buffers.masonry as MeshData;
    for (const [i, length] of [1.0049, 0.9951].entries()) {
      masonry.normals.set([0, 0, length], 3 * i);
    }
    expect(checkMesh(masonry)).toEqual([]);
    expect(await validate(await writeGltf(model))).toEqual([]);
  });

  test("names the generator with Precinct's version", async () => {
    const { json } = parseGlb(await writeGltf(hall()));
    expect(json.asset).toEqual({
      version: "2.0",
      generator: `Precinct ${packageJson.version}`,
    });
  });

  test("writes a node and a mesh for each material with faces, under one root node", async () => {
    const { json } = parseGlb(await writeGltf(hall(), { name: "hall" }));
    expect(json.scene).toBe(0);
    expect(json.scenes[0].nodes).toEqual([0]);
    expect(json.nodes).toEqual([
      { name: "hall", children: [1, 2, 3] },
      { name: "masonry", mesh: 0 },
      { name: "glass", mesh: 1 },
      { name: "tile", mesh: 2 },
    ]);
    expect(json.meshes.map((m: Json) => m.name)).toEqual([
      "masonry",
      "glass",
      "tile",
    ]);
    expect(json.materials.map((m: Json) => m.name)).toEqual([
      "masonry",
      "glass",
      "tile",
    ]);
  });

  test("lays out buffer views on 4-byte boundaries, with a stride for each vertex attribute", async () => {
    const glb = parseGlb(await writeGltf(hall()));
    const { json, bin } = glb;
    let end = 0;
    for (const view of json.bufferViews) {
      expect(view.buffer).toBe(0);
      expect(view.byteOffset % 4).toBe(0);
      expect(view.byteOffset).toBeGreaterThanOrEqual(end);
      end = view.byteOffset + view.byteLength;
    }
    expect(end).toBeLessThanOrEqual(bin.length);
    expect(bin.length - end).toBeLessThan(4);

    const { attributes, indices, mode } = primitive(glb, "tile");
    expect(mode).toBe(4);
    const strides = { POSITION: 12, NORMAL: 12, TEXCOORD_0: 8, COLOR_0: 12 };
    expect(Object.keys(attributes).sort()).toEqual(Object.keys(strides).sort());
    for (const [name, stride] of Object.entries(strides)) {
      const accessor = json.accessors[attributes[name]];
      expect(accessor.componentType).toBe(5126);
      expect(accessor.count).toBe(4);
      const view = json.bufferViews[accessor.bufferView];
      expect(view).toMatchObject({ byteStride: stride, target: 34962 });
      expect(view.byteLength).toBe(stride * 4);
    }
    expect(json.accessors[attributes.POSITION].type).toBe("VEC3");
    expect(json.accessors[attributes.TEXCOORD_0].type).toBe("VEC2");
    expect(json.accessors[attributes.COLOR_0].type).toBe("VEC3");
    const index = json.accessors[indices];
    expect(index).toMatchObject({
      componentType: 5123,
      count: 6,
      type: "SCALAR",
    });
    const view = json.bufferViews[index.bufferView];
    expect(view.target).toBe(34963);
    expect(view.byteStride).toBeUndefined();
    expect(view.byteLength).toBe(12);
  });

  test("leaves out texture coordinates for a material with no texture, and vertex colours that are all white", async () => {
    const glb = parseGlb(await writeGltf(hall()));
    const names = (material: string) =>
      Object.keys(primitive(glb, material).attributes).sort();
    expect(names("masonry")).toEqual(["COLOR_0", "NORMAL", "POSITION"]);
    expect(names("glass")).toEqual(["NORMAL", "POSITION"]);
    expect(names("tile")).toEqual([
      "COLOR_0",
      "NORMAL",
      "POSITION",
      "TEXCOORD_0",
    ]);
  });

  test("writes positions turned to y up, which turn back to the model's, with their bounds", async () => {
    const model = hall();
    const glb = parseGlb(await writeGltf(model));
    for (const [name, data] of Object.entries(model.buffers)) {
      const { attributes } = primitive(glb, name);
      const positions = read(glb, attributes.POSITION);
      const back = positions.flatMap(([x, y, z]) => [
        x as number,
        -(z as number) || 0,
        y as number,
      ]);
      expect(new Float32Array(back)).toEqual(new Float32Array(data.positions));
      const accessor = glb.json.accessors[attributes.POSITION];
      for (let k = 0; k < 3; k++) {
        const column = positions.map((p) => p[k] as number);
        expect(accessor.min[k]).toBe(Math.min(...column));
        expect(accessor.max[k]).toBe(Math.max(...column));
      }
    }
    expect(
      glb.json.accessors[primitive(glb, "masonry").attributes.POSITION],
    ).toMatchObject({
      min: [0, 0, -3],
      max: [4, 2.5, 0],
    });
  });

  test("turns +z to glTF's +y and +y to glTF's −z", async () => {
    const glb = parseGlb(await writeGltf(hall()));
    const normals = read(glb, primitive(glb, "masonry").attributes.NORMAL);
    // The floor faces up, and the north wall's outer face faces north.
    expect(normals.slice(0, 4)).toEqual(Array(4).fill([0, 1, 0]));
    expect(normals.slice(4)).toEqual(Array(6).fill([0, 0, -1]));
  });

  test("keeps every triangle anticlockwise seen from its normal's side", async () => {
    const glb = parseGlb(await writeGltf(hall()));
    for (const name of ["masonry", "glass", "tile"]) {
      const { attributes, indices } = primitive(glb, name);
      const positions = read(glb, attributes.POSITION);
      const normals = read(glb, attributes.NORMAL);
      const corners = read(glb, indices).flat();
      for (let i = 0; i < corners.length; i += 3) {
        const [a, b, c] = [corners[i], corners[i + 1], corners[i + 2]].map(
          (v) => positions[v as number] as Vec3,
        ) as [Vec3, Vec3, Vec3];
        const normal = normals[corners[i] as number] as Vec3;
        const facing = dot(cross(sub(b, a), sub(c, a)), normal);
        expect(facing).toBeGreaterThan(0);
      }
    }
  });

  test("writes v down the image, as glTF's texture coordinates run", async () => {
    const model = hall();
    const glb = parseGlb(await writeGltf(model));
    const uvs = read(glb, primitive(glb, "tile").attributes.TEXCOORD_0);
    const source = model.buffers.tile?.uvs ?? [];
    expect(uvs.flat()).toEqual(
      [...source].map((value, i) => (i % 2 ? Math.fround(1 - value) : value)),
    );
  });

  test("writes the vertex colours", async () => {
    const model = hall();
    const glb = parseGlb(await writeGltf(model));
    const colours = read(glb, primitive(glb, "masonry").attributes.COLOR_0);
    expect(new Float32Array(colours.flat())).toEqual(
      new Float32Array(model.buffers.masonry?.colours ?? []),
    );
  });

  test("writes each material's colour, opacity, roughness and metalness", async () => {
    const { json } = parseGlb(await writeGltf(hall()));
    const f = Math.fround;
    expect(json.materials[0]).toEqual({
      name: "masonry",
      pbrMetallicRoughness: {
        baseColorFactor: [0.5, 0.4, 0.3, 1],
        metallicFactor: 0,
        roughnessFactor: 0.8,
      },
    });
    expect(json.materials[1]).toEqual({
      name: "glass",
      pbrMetallicRoughness: {
        baseColorFactor: [0.1, 0.2, 0.3, 0.3],
        metallicFactor: 0,
        roughnessFactor: 0.05,
      },
      alphaMode: "BLEND",
    });
    expect(json.materials[2]).toMatchObject({
      name: "tile",
      pbrMetallicRoughness: {
        metallicFactor: 1,
        roughnessFactor: 1,
        baseColorTexture: { index: 0 },
      },
    });
    expect(f(json.materials[2].pbrMetallicRoughness.baseColorFactor[0])).toBe(
      f(0.6),
    );
  });

  test("writes a texture as a PNG drawn at the texture size, repeating", async () => {
    drawn.length = 0;
    const glb = parseGlb(await writeGltf(hall(), { textureSize: 16 }));
    expect(drawn).toEqual([16]);
    const { json, bin } = glb;
    expect(json.textures).toEqual([{ sampler: 0, source: 0 }]);
    expect(json.samplers).toEqual([
      { magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 },
    ]);
    const image = json.images[0];
    expect(image.mimeType).toBe("image/png");
    const view = json.bufferViews[image.bufferView];
    expect(view.target).toBeUndefined();
    const png = bin.slice(view.byteOffset, view.byteOffset + view.byteLength);
    expect(await new Bun.Image(png).metadata()).toMatchObject({
      width: 16,
      height: 16,
      format: "png",
    });
  });

  test("draws textures at 256 pixels by default, and rejects a drawing of the wrong size", async () => {
    drawn.length = 0;
    await writeGltf(hall());
    expect(drawn).toEqual([256]);

    const model = hall();
    model.materials = {
      ...materials,
      tile: {
        colour: [1, 1, 1],
        texture: { metres: 1, draw: () => new Uint8ClampedArray(4) },
      },
    };
    await expect(writeGltf(model, { textureSize: 2 })).rejects.toThrow(
      "the texture of tile is 4 bytes, not 16 for 2 pixels a side",
    );
    for (const size of [0, 3, 100, 2.5, 16384]) {
      await expect(writeGltf(model, { textureSize: size })).rejects.toThrow(
        `the texture size must be a power of two from 1 to 8192, got ${size}`,
      );
    }
  });

  test("rejects a preferred texture size above 8192 before drawing, even with a cap", async () => {
    const model = hall();
    const draw = mock(() => new Uint8ClampedArray(0));
    model.materials = {
      ...model.materials,
      tile: { colour: [1, 1, 1], texture: { metres: 1, size: 16384, draw } },
    };
    await expect(writeGltf(model, { textureSize: 256 })).rejects.toThrow(
      "the texture size must be a power of two from 1 to 8192, got 16384",
    );
    expect(draw).not.toHaveBeenCalled();
    await expect(writeGltf(model, { textureSize: 8192 })).rejects.toThrow(
      "the texture size must be a power of two from 1 to 8192, got 16384",
    );
  });

  test("uses the preferred size unless the build-wide size caps it", async () => {
    const model = hall();
    const texture = model.materials.tile?.texture;
    if (texture === undefined) throw new Error("Expected a tile texture");
    model.materials = {
      ...model.materials,
      tile: { colour: [1, 1, 1], texture: { ...texture, size: 512 } },
    };
    drawn.length = 0;
    await writeGltf(model);
    await writeGltf(model, { textureSize: 128 });
    await writeGltf(model, { textureSize: 1024 });
    expect(drawn).toEqual([512, 128, 512]);
  });

  test.each(["mask", "blend", "opaque"] as const)(
    "writes %s alpha and emissive materials accepted by the Khronos validator",
    async (alpha) => {
      const model = hall();
      model.materials = {
        ...model.materials,
        tile: {
          colour: [1, 1, 1],
          opacity: 0.8,
          alpha,
          cutoff: 0.25,
          emissive: {
            colour: [0.5, 0.25, 0],
            strength: alpha === "mask" ? 3 : 0.5,
          },
          texture: {
            metres: 1,
            size: 2,
            draw: () => new Uint8ClampedArray(16).fill(128),
          },
        },
      };
      const bytes = await writeGltf(model);
      const { json, bin } = parseGlb(bytes);
      const tile = json.materials.find(
        (material: Json) => material.name === "tile",
      );
      expect(tile.alphaMode).toBe(
        alpha === "opaque" ? undefined : alpha.toUpperCase(),
      );
      expect(tile.alphaCutoff).toBe(alpha === "mask" ? 0.25 : undefined);
      expect(tile.pbrMetallicRoughness.baseColorFactor[3]).toBe(
        alpha === "opaque" ? 1 : 0.8,
      );
      expect(tile.emissiveFactor).toEqual(
        alpha === "mask" ? [0.5, 0.25, 0] : [0.25, 0.125, 0],
      );
      if (alpha === "mask") {
        expect(json.extensionsUsed).toContain(
          "KHR_materials_emissive_strength",
        );
        expect(tile.extensions.KHR_materials_emissive_strength).toEqual({
          emissiveStrength: 3,
        });
      }
      const view = json.bufferViews[json.images[0].bufferView];
      const png = bin.slice(view.byteOffset, view.byteOffset + view.byteLength);
      const image = decodePng(await new Bun.Image(png).png().bytes());
      expect(image.pixels[3]).toBe(alpha === "opaque" ? 255 : 128);
      const report = await validateBytes(bytes, {
        format: "glb",
        maxIssues: 0,
      });
      expect(report.issues.numErrors).toBe(0);
      expect(report.issues.numWarnings).toBe(0);
    },
  );

  test("writes a texture's top row first and ignores alpha when no mode is given", async () => {
    const model = hall();
    model.materials = {
      ...materials,
      tile: {
        colour: [1, 1, 1],
        opacity: 0.5,
        texture: {
          metres: 1,
          draw: (size) => {
            const pixels = new Uint8ClampedArray(size * size * 4);
            for (let i = 0; i < size * size; i++) {
              const top = i < size;
              pixels.set(top ? [255, 0, 0, 0] : [0, 0, 255, 128], i * 4);
            }
            return pixels;
          },
        },
      },
    };
    const { json, bin } = parseGlb(await writeGltf(model, { textureSize: 4 }));
    const view = json.bufferViews[json.images[0].bufferView];
    const png = bin.slice(view.byteOffset, view.byteOffset + view.byteLength);
    // Bun.Image decodes the PNG and writes it again, which the test then reads.
    const image = decodePng(await new Bun.Image(png).png().bytes());
    expect(image.width).toBe(4);
    const pixel = (x: number, y: number) => [
      ...image.pixels.subarray((y * 4 + x) * 4, (y * 4 + x + 1) * 4),
    ];
    expect(pixel(0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixel(3, 0)).toEqual([255, 0, 0, 255]);
    expect(pixel(0, 1)).toEqual([0, 0, 255, 255]);
    expect(pixel(3, 3)).toEqual([0, 0, 255, 255]);
  });

  test("rejects pieces that do not divide a buffer's triangles, naming the first bad piece", async () => {
    const model = hall();
    model.pieces = model.pieces.map((p) =>
      p.feature === "north-wall" ? { ...p, count: 9 } : p,
    );
    await expect(writeGltf(model)).rejects.toThrow(
      "indices 15 to 17 of masonry are in no piece",
    );
    model.pieces = [...hall().pieces, { ...(hall().pieces[0] as Piece) }];
    await expect(writeGltf(model)).rejects.toThrow(
      "piece 4 (floor of hall) overlaps another piece of masonry",
    );
  });

  test("records each mesh's pieces in its extras, and the lod and missing kinds in the scene's", async () => {
    const { json } = parseGlb(await writeGltf(hall()));
    expect(json.meshes.map((m: Json) => m.extras.pieces)).toEqual([
      [
        ["hall", "floor", "inside", 0, 6],
        ["north-wall", "wall", "outside", 6, 12],
      ],
      [["hall-window", "opening", "outside", 0, 6, "window.lattice"]],
      [["hall-roof", "roof", "outside", 0, 6, null, true]],
    ]);
    expect(json.scenes[0].extras).toEqual({
      lod: "full",
      missing: [
        { feature: "hall-roof", kind: "pitched", reason: { type: "absent" } },
      ],
    });
  });

  test("drops the pieces marked inside from a reduced model, with the vertices only they use", async () => {
    const bytes = await writeGltf(hall("reduced"));
    const glb = parseGlb(bytes);
    const masonry = glb.json.meshes[0];
    expect(masonry.extras.pieces).toEqual([
      ["north-wall", "wall", "outside", 0, 12],
    ]);
    const { attributes, indices } = masonry.primitives[0];
    expect(read(glb, attributes.POSITION)).toHaveLength(6);
    expect(read(glb, indices).flat()).toEqual([
      0, 1, 2, 0, 2, 3, 1, 4, 5, 1, 5, 2,
    ]);
    expect(read(glb, attributes.NORMAL)).toEqual(Array(6).fill([0, 0, -1]));
    expect(await validate(bytes)).toEqual([]);
  });

  test("keeps pieces between dropped ones, with the vertices they share with them", async () => {
    // Four quadrilaterals in a row, each a piece, the second and fourth inside. Each shares its
    // side edge with the next.
    const buffer = createMeshBuffer();
    buffer.grid(
      [0, 0, 0],
      [4, 0, 0],
      [4, 0, 1],
      [0, 0, 1],
      4,
      1,
      (a, t) => [a, t],
      (point) => [point[0] / 4, 1, 1],
    );
    const sides: Side[] = ["outside", "inside", "outside", "inside"];
    const model: Model = {
      lod: "reduced",
      materials,
      buffers: { masonry: freezeMesh(buffer) },
      pieces: sides.map((side, i) => ({
        feature: `bay-${i}`,
        part: "wall",
        material: "masonry",
        side,
        start: 6 * i,
        count: 6,
      })),
      missing: [],
    };
    const bytes = await writeGltf(model);
    const glb = parseGlb(bytes);
    const mesh = glb.json.meshes[0];
    expect(mesh.extras.pieces).toEqual([
      ["bay-0", "wall", "outside", 0, 6],
      ["bay-2", "wall", "outside", 6, 6],
    ]);
    const { attributes, indices } = mesh.primitives[0];
    // Bay 0 uses vertices 0, 1, 6 and 5 of the grid, and bay 2 uses 2, 3, 8 and 7. Vertices 1 and
    // 2, shared with bay 1, are kept, and vertex 4 and 9, used only by bay 3, are not.
    const kept = [0, 1, 6, 5, 2, 3, 8, 7];
    expect(read(glb, indices).flat()).toEqual([
      0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7,
    ]);
    expect(read(glb, attributes.POSITION)).toEqual(
      kept.map((v) => {
        const [x, y, z] = buffer.positions.slice(3 * v, 3 * v + 3) as Vec3;
        return [x, z, -y || 0];
      }),
    );
    expect(read(glb, attributes.COLOR_0).map((c) => c[0])).toEqual(
      kept.map((v) => buffer.colours[3 * v] as number),
    );
    expect(await validate(bytes)).toEqual([]);
  });

  test("keeps or drops the inside pieces as the option says, whatever the level of detail", async () => {
    const kept = parseGlb(await writeGltf(hall("reduced"), { inside: true }));
    expect(kept.json.meshes[0].extras.pieces).toHaveLength(2);
    const dropped = parseGlb(await writeGltf(hall("full"), { inside: false }));
    expect(dropped.json.meshes[0].extras.pieces).toHaveLength(1);
  });

  test("leaves out a material with no faces, and a material that has only inside faces when they are dropped", async () => {
    const model = hall("reduced");
    model.buffers.earth = freezeMesh(createMeshBuffer());
    model.pieces = model.pieces.map((p) =>
      p.material === "glass" ? { ...p, side: "inside" } : p,
    );
    const { json } = parseGlb(await writeGltf(model));
    expect(json.meshes.map((m: Json) => m.name)).toEqual(["masonry", "tile"]);
    expect(json.materials.map((m: Json) => m.name)).toEqual([
      "masonry",
      "tile",
    ]);
  });

  test("writes 32-bit indices for a buffer of more than 65535 vertices", async () => {
    const buffer = createMeshBuffer();
    buffer.grid(
      [0, 0, 0],
      [300, 0, 0],
      [300, 300, 0],
      [0, 300, 0],
      300,
      300,
      (a, t) => [a, t],
      () => [1, 1, 1],
    );
    const model: Model = {
      lod: "full",
      materials,
      buffers: { earth: freezeMesh(buffer) },
      pieces: [
        {
          feature: "plot",
          part: "ground",
          material: "earth",
          side: "outside",
          start: 0,
          count: buffer.indices.length,
        },
      ],
      missing: [],
    };
    const bytes = await writeGltf(model);
    const glb = parseGlb(bytes);
    const { attributes, indices } = glb.json.meshes[0].primitives[0];
    expect(glb.json.accessors[attributes.POSITION].count).toBe(301 * 301);
    expect(glb.json.accessors[indices].componentType).toBe(5125);
    expect(read(glb, indices).flat()).toEqual(buffer.indices);
    expect(await validate(bytes)).toEqual([]);
  });

  test("writes a material missing from the model's materials in white", async () => {
    const model = hall();
    model.materials = {};
    const { json } = parseGlb(await writeGltf(model));
    expect(json.materials[0]).toEqual({
      name: "masonry",
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        metallicFactor: 0,
        roughnessFactor: 1,
      },
    });
  });

  test("writes a model with no faces as a scene with an empty root node and no binary chunk", async () => {
    const bytes = await writeGltf({
      lod: "full",
      materials,
      buffers: {},
      pieces: [],
      missing: [],
    });
    const { json } = parseGlb(bytes);
    expect(json.nodes).toEqual([{ name: "precinct" }]);
    expect(json.meshes).toBeUndefined();
    expect(json.bufferViews).toBeUndefined();
    expect(await validate(bytes)).toEqual([]);
  });
});
