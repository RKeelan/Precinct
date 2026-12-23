/**
 * Packed drawings for tests: a GLB from `writeGltf` with its JSON rewritten the way gltfpack 1.3
 * writes it. The compressed data is filler, since the check decodes none.
 */

// biome-ignore lint/suspicious/noExplicitAny: the glTF JSON is read without a schema.
export type Json = any;

const MESHOPT = "EXT_meshopt_compression";
/** The greatest integer that gltfpack stores for a position and a texture coordinate by default. */
const POSITION_STEPS = 16383;
const COORDINATE_STEPS = 4095;

export function readChunks(glb: Uint8Array): { json: Json; data: Uint8Array } {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const length = view.getUint32(12, true);
  const json = JSON.parse(
    new TextDecoder().decode(glb.subarray(20, 20 + length)),
  );
  return { json, data: glb.subarray(28 + length) };
}

/** A GLB of the given JSON and data, padded with spaces to `size` bytes where one is given. */
export function writeChunks(
  json: Json,
  data: Uint8Array,
  size = 0,
): Uint8Array<ArrayBuffer> {
  const text = new TextEncoder().encode(JSON.stringify(json));
  const padded = Math.max(
    4 * Math.ceil(text.length / 4),
    size - 28 - data.length,
  );
  const glb = new Uint8Array(28 + padded + data.length).fill(0x20);
  const view = new DataView(glb.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, glb.length, true);
  view.setUint32(12, padded, true);
  view.setUint32(16, 0x4e4f534a, true);
  glb.set(text, 20);
  view.setUint32(20 + padded, data.length, true);
  view.setUint32(24 + padded, 0x004e4942, true);
  glb.set(data, 28 + padded);
  return glb;
}

/** The rows of an accessor of a GLB that is not compressed. */
function rowsOf(
  { json, data }: { json: Json; data: Uint8Array },
  index: number,
) {
  const { bufferView, componentType, count, type } = json.accessors[index];
  const { byteOffset, byteLength } = json.bufferViews[bufferView];
  const bytes = data.slice(byteOffset, byteOffset + byteLength).buffer;
  const values =
    componentType === 5126
      ? new Float32Array(bytes)
      : componentType === 5123
        ? new Uint16Array(bytes)
        : new Uint32Array(bytes);
  const width = type === "SCALAR" ? 1 : Number(type.slice(3));
  return Array.from({ length: count }, (_, i) =>
    Array.from(values.subarray(i * width, (i + 1) * width)),
  );
}

function ends(rows: number[][]): { min: number[]; max: number[] } {
  const [first = []] = rows;
  const over = (of: (...values: number[]) => number) =>
    first.map((_, k) =>
      rows.map((row) => row[k] as number).reduce((x, y) => of(x, y)),
    );
  return { min: over(Math.min), max: over(Math.max) };
}

/**
 * Packs an exported drawing. Positions become integers under a scaled node, texture coordinates
 * become normalized integers under a texture transform, colours take 8 bits a channel, and each
 * material's triangles are divided between two primitives.
 */
export function packJson(glb: Uint8Array): { json: Json; data: Uint8Array } {
  const source = readChunks(glb);
  const { json } = source;
  const views: Json[] = [];
  const accessors: Json[] = [];
  let [packed, unpacked] = [0, 0];
  const store = (accessor: Json, stride: number, mode: string) => {
    const byteLength = accessor.count * stride;
    const filler = 4 * Math.ceil(byteLength / 16);
    views.push({
      buffer: 1,
      byteOffset: unpacked,
      byteLength,
      ...(mode === "ATTRIBUTES" ? { byteStride: stride } : {}),
      extensions: {
        [MESHOPT]: {
          buffer: 0,
          byteOffset: packed,
          byteLength: filler,
          byteStride: stride,
          mode,
          count: accessor.count,
        },
      },
    });
    unpacked += 4 * Math.ceil(byteLength / 4);
    packed += filler;
    return accessors.push({ bufferView: views.length - 1, ...accessor }) - 1;
  };

  const all = json.meshes.map((mesh: Json) => {
    const [{ attributes, indices, material }] = mesh.primitives;
    const read = (index?: number) =>
      index === undefined ? undefined : rowsOf(source, index);
    return {
      material,
      positions: read(attributes.POSITION) as number[][],
      coordinates: read(attributes.TEXCOORD_0),
      coloured: attributes.COLOR_0 !== undefined,
      corners: (read(indices) as number[][]).map(([i]) => i as number),
    };
  });
  const whole = ends(all.flatMap((mesh: Json) => mesh.positions));
  const step =
    Math.max(...whole.max.map((v, k) => v - (whole.min[k] as number))) /
    POSITION_STEPS;
  const materials = structuredClone(json.materials);
  const meshes = all.map((mesh: Json) => {
    const { positions, coordinates, coloured, corners, material } = mesh;
    if (coordinates !== undefined) {
      const { min, max } = ends(coordinates);
      materials[material].pbrMetallicRoughness.baseColorTexture.extensions = {
        KHR_texture_transform: {
          offset: min,
          scale: max.map(
            (v, k) => ((v - (min[k] as number)) * 65535) / COORDINATE_STEPS,
          ),
        },
      };
    }
    const half = 3 * Math.ceil(corners.length / 6);
    const primitives = [corners.slice(0, half), corners.slice(half)]
      .filter((part) => part.length > 0)
      .map((part: number[]) => {
        const used = [...new Set(part)];
        const { min, max } = ends(used.map((i) => positions[i]));
        const stored = (corner: number[]) =>
          corner.map((v, k) =>
            Math.round((v - (whole.min[k] as number)) / step),
          );
        const count = used.length;
        const short = { componentType: 5123, count };
        return {
          attributes: {
            POSITION: store(
              { ...short, type: "VEC3", min: stored(min), max: stored(max) },
              8,
              "ATTRIBUTES",
            ),
            NORMAL: store(
              { componentType: 5120, count, type: "VEC3", normalized: true },
              4,
              "ATTRIBUTES",
            ),
            ...(coordinates === undefined
              ? {}
              : {
                  TEXCOORD_0: store(
                    { ...short, type: "VEC2", normalized: true },
                    4,
                    "ATTRIBUTES",
                  ),
                }),
            ...(coloured
              ? {
                  COLOR_0: store(
                    {
                      componentType: 5121,
                      count,
                      type: "VEC4",
                      normalized: true,
                    },
                    4,
                    "ATTRIBUTES",
                  ),
                }
              : {}),
          },
          indices: store(
            { componentType: 5123, count: part.length, type: "SCALAR" },
            2,
            "TRIANGLES",
          ),
          material,
        };
      });
    return { primitives };
  });
  const images = (json.images ?? []).map(({ bufferView, mimeType }: Json) => {
    const { byteLength } = json.bufferViews[bufferView];
    views.push({ buffer: 0, byteOffset: packed, byteLength });
    packed += 4 * Math.ceil(byteLength / 4);
    return { bufferView: views.length - 1, mimeType };
  });
  // The parent's shift and the child's cancel, so a reader has to compose the two.
  const nodes = [
    {
      children: meshes.map((_: Json, i: number) => i + 1),
      translation: [5, -3, 2],
    },
    ...meshes.map((_: Json, i: number) => ({
      mesh: i,
      translation: whole.min.map((v, k) => v - ([5, -3, 2][k] as number)),
      scale: [step, step, step],
    })),
  ];
  return {
    json: {
      asset: { version: "2.0", generator: "gltfpack 1.3" },
      extensionsUsed: [
        "KHR_mesh_quantization",
        MESHOPT,
        "KHR_texture_transform",
        ...(json.extensionsUsed ?? []),
      ],
      extensionsRequired: ["KHR_mesh_quantization", MESHOPT],
      buffers: [
        { byteLength: packed },
        {
          byteLength: unpacked,
          extensions: { [MESHOPT]: { fallback: true } },
        },
      ],
      bufferViews: views,
      accessors,
      materials,
      ...(images.length > 0
        ? { images, textures: json.textures, samplers: json.samplers }
        : {}),
      meshes,
      nodes,
      scenes: [{ nodes: [0] }],
      scene: 0,
    },
    data: new Uint8Array(packed),
  };
}

/**
 * Packs an exported drawing, with a change to its JSON where one is given. The data grows to the
 * length that the changed JSON states.
 */
export function pack(
  glb: Uint8Array,
  change: (json: Json) => void = () => {},
  size?: number,
): Uint8Array<ArrayBuffer> {
  const { json, data } = packJson(glb);
  change(json);
  const grown = new Uint8Array(
    Math.max(data.length, json.buffers[0].byteLength),
  );
  return writeChunks(json, grown, size);
}
