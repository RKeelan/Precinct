import { describe, expect, test } from "bun:test";
import {
  type Json,
  pack,
  packJson,
  readChunks,
  writeChunks,
} from "../landmark/test-packed.ts";
import { createMeshBuffer } from "../mesh/buffer.ts";
import { freezeMesh } from "../mesh/data.ts";
import { GlbError, readGlb } from "./read.ts";
import { writeGltf } from "./write.ts";

const slab = createMeshBuffer();
slab.poly(
  [
    [1, 2, 0],
    [5, 2, 0],
    [5, 4, 0],
    [1, 4, 0],
  ],
  () => [0, 0],
  [1, 1, 1],
);
/** One rectangle, in glTF's frame from (1, 0, -4) to (5, 0, -2). */
const glb = await writeGltf({
  lod: "full",
  materials: { stone: { colour: [0.5, 0.5, 0.5] } },
  buffers: { stone: freezeMesh(slab) },
  pieces: [
    {
      feature: "slab",
      part: "floor",
      side: "outside",
      material: "stone",
      start: 0,
      count: 6,
    },
  ],
  missing: [],
});

describe("readGlb", () => {
  test("reads an exported file and a packed one alike", () => {
    const [plain, packed] = [glb, pack(glb)].map((file) => readGlb(file));
    for (const drawing of [plain, packed]) {
      expect(drawing?.materials).toHaveLength(1);
      expect(drawing?.materials[0]).toMatchObject({
        name: "stone",
        triangles: 2,
      });
      const { min, max } = drawing?.materials[0]?.bounds ?? {
        min: [],
        max: [],
      };
      [1, 0, -4].forEach((v, k) => {
        expect(min[k]).toBeCloseTo(v, 3);
      });
      [5, 0, -2].forEach((v, k) => {
        expect(max[k]).toBeCloseTo(v, 3);
      });
    }
    expect(plain).toMatchObject({
      bytes: glb.length,
      vertices: 4,
      lod: "full",
    });
  });

  test("applies the transforms of the nodes above a mesh in order", () => {
    const turned = readGlb(
      pack(glb, (json) => {
        const quarter = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
        json.nodes.push({
          children: [0],
          rotation: quarter,
          scale: [1, 1, 2],
          translation: [100, 0, 0],
        });
        json.scenes[0].nodes = [json.nodes.length - 1];
      }),
    );
    // Doubling z gives -8 to -4. A quarter turn about y takes (x, z) to (z, -x).
    const { min, max } = turned.materials[0]?.bounds ?? { min: [], max: [] };
    [92, 0, -5].forEach((v, k) => {
      expect(min[k]).toBeCloseTo(v, 2);
    });
    [96, 0, -1].forEach((v, k) => {
      expect(max[k]).toBeCloseTo(v, 2);
    });
  });

  test("counts what is drawn twice twice, and what is stored once once", () => {
    const once = readGlb(pack(glb));
    const twice = readGlb(
      pack(glb, (json) => {
        json.nodes.push({ ...json.nodes[1] });
        json.nodes[0].children.push(json.nodes.length - 1);
      }),
    );
    expect(twice.materials[0]?.triangles).toBe(4);
    expect(twice.vertices).toBe(once.vertices);
    expect(twice.indexBytes).toBe(once.indexBytes);
  });

  test.each<[string, (json: Json) => void]>([
    [
      "cannot be read: it uses KHR_draco_mesh_compression",
      (json) => json.extensionsRequired.push("KHR_draco_mesh_compression"),
    ],
    [
      "cannot be read: it uses EXT_mesh_gpu_instancing",
      (json) => {
        json.extensionsUsed.push("EXT_mesh_gpu_instancing");
        json.nodes[1].extensions = { EXT_mesh_gpu_instancing: {} };
      },
    ],
    [
      "cannot be read: meshes[0].primitives[0].mode is not 4",
      (json) => {
        json.meshes[0].primitives[0].mode = 5;
      },
    ],
    [
      "is not valid: meshes[0].primitives[0].material is missing",
      (json) => {
        delete json.meshes[0].primitives[0].material;
      },
    ],
    [
      "cannot be read: accessors[0].sparse is not supported",
      (json) => {
        json.accessors[0].sparse = {};
      },
    ],
    [
      "is not valid: the positions of meshes[0].primitives[0] have no min and max",
      (json) => {
        delete json.accessors[0].min;
      },
    ],
    [
      "is not valid: meshes[0].primitives[0] has 2 normals for 3 positions",
      (json) => {
        json.accessors[1].count = 2;
      },
    ],
    [
      "is damaged: accessors[0] has elements of 6 bytes and a stride of 12, but its data has a stride of 8",
      (json) => {
        json.bufferViews[0].byteStride = 12;
        json.accessors[0].count = 2;
      },
    ],
    [
      "keeps geometry outside the file",
      (json) => {
        json.buffers[0].uri = "slab.bin";
      },
    ],
    [
      "is not valid: nodes[1] is in the scene twice",
      (json) => {
        json.nodes[1].children = [1];
      },
    ],
    [
      "draws nothing",
      (json) => {
        json.scenes[0].nodes = [];
      },
    ],
    [
      "is not valid: it uses EXT_meshopt_compression, which extensionsUsed leaves out",
      (json) => {
        json.extensionsUsed = ["KHR_mesh_quantization"];
      },
    ],
    [
      "is not valid: it has integer positions, but extensionsUsed leaves out KHR_mesh_quantization",
      (json) => json.extensionsUsed.shift(),
    ],
    [
      "is not valid: scene is missing",
      (json) => {
        delete json.scene;
      },
    ],
    [
      "is not valid: asset.minVersion is not 2.0",
      (json) => {
        json.asset.minVersion = "2.1";
      },
    ],
    [
      "cannot be read: skins is not supported",
      (json) => {
        json.skins = [{ joints: [0] }];
      },
    ],
    [
      "cannot be read: nodes[1].skin is not supported",
      (json) => {
        json.nodes[1].skin = 0;
      },
    ],
    [
      "cannot be read: animations is not supported",
      (json) => {
        json.animations = [];
      },
    ],
    [
      "cannot be read: meshes[0].weights is not supported",
      (json) => {
        json.meshes[0].weights = [1];
      },
    ],
    [
      "cannot be read: nodes[1].weights is not supported",
      (json) => {
        json.nodes[1].weights = [1];
      },
    ],
    [
      "cannot be read: meshes[0].primitives[0].targets is not supported",
      (json) => {
        json.meshes[0].primitives[0].targets = [{ POSITION: 0 }];
      },
    ],
    [
      "cannot be read: it uses KHR_node_visibility",
      (json) => {
        json.extensionsUsed.push("KHR_node_visibility");
        json.nodes[1].extensions = { KHR_node_visibility: { visible: false } };
      },
    ],
    [
      "is not valid: meshes[0].primitives[0] has 2 corners, not a multiple of 3",
      (json) => {
        json.accessors[2].count = 2;
      },
    ],
    [
      "is not valid: bufferViews[0].byteStride is not a whole number over 0",
      (json) => {
        json.bufferViews[0].byteStride = 0;
        json.accessors[0].count = 2e9;
      },
    ],
    [
      "is damaged: accessors[0] has elements of 6 bytes and a stride of 4, but its data has a stride of 4",
      (json) => {
        json.bufferViews[0].byteStride = 4;
        Object.assign(json.bufferViews[0].extensions.EXT_meshopt_compression, {
          byteStride: 4,
          count: 6,
        });
      },
    ],
    [
      "is damaged: bufferViews[0] unpacks to 16 of 24 bytes",
      (json) => {
        json.bufferViews[0].extensions.EXT_meshopt_compression.count = 2;
      },
    ],
    [
      "is not valid: bufferViews[0].extensions.EXT_meshopt_compression.byteLength is not a whole number over 0",
      (json) => {
        json.bufferViews[0].extensions.EXT_meshopt_compression.byteLength = 0;
      },
    ],
    [
      "is damaged: accessors[0] runs past the end of its data",
      (json) => {
        json.accessors[0].count = 2e9;
      },
    ],
    [
      "is not valid: the min and max of accessors[0] do not agree",
      (json) => {
        const [accessor] = json.accessors;
        [accessor.min, accessor.max] = [accessor.max, accessor.min];
      },
    ],
    [
      "is not valid: accessors[0] cannot hold positions",
      (json) => {
        json.accessors[0].componentType = 5125;
      },
    ],
    [
      "is damaged: bufferViews[0] and bufferViews[6] overlap",
      (json) => {
        const { byteLength } = json.buffers[0];
        json.bufferViews.push({ buffer: 0, byteLength });
        json.images = [{ bufferView: 6, mimeType: "image/png" }];
      },
    ],
    [
      "is not valid: the data of images[0] is not an image",
      (json) => {
        json.images = [{ bufferView: 0, mimeType: "image/png" }];
      },
    ],
  ])("refuses a file that %s", (message, change) => {
    const file = pack(glb, change);
    expect(() => readGlb(file)).toThrow(GlbError);
    expect(() => readGlb(file)).toThrow(message);
  });

  /** The slab uncompressed, with a change to its JSON or its data. */
  const plain = (change: (json: Json, data: DataView) => void) => {
    const { json, data } = readChunks(glb);
    const copy = data.slice();
    change(json, new DataView(copy.buffer));
    return writeChunks(json, copy);
  };

  test.each([
    [5120, "setInt8", -100],
    [5121, "setUint8", 200],
    [5122, "setInt16", -30_000],
    [5123, "setUint16", 60_000],
  ] as const)("reads uncompressed positions of type %d", (type, set, value) => {
    const file = plain((json, data) => {
      const { POSITION } = json.meshes[0].primitives[0].attributes;
      const accessor = json.accessors[POSITION];
      const view = json.bufferViews[accessor.bufferView];
      accessor.componentType = type;
      view.byteStride = 12;
      json.extensionsUsed = ["KHR_mesh_quantization"];
      const size = type < 5122 ? 1 : 2;
      for (let i = 0; i < accessor.count; i++)
        [i, 7, i === 2 ? value : 3].forEach((v, k) => {
          data[set](view.byteOffset + 12 * i + size * k, v, true);
        });
    });
    expect(readGlb(file).materials[0]?.bounds).toEqual({
      min: [0, 7, Math.min(3, value)],
      max: [3, 7, Math.max(3, value)],
    });
  });

  test.each([
    [5121, "setUint8", 1],
    [5125, "setUint32", 4],
  ] as const)("reads uncompressed indices of type %d", (type, set, size) => {
    const withLast = (last: number) =>
      plain((json, data) => {
        const accessor = json.accessors[json.meshes[0].primitives[0].indices];
        Object.assign(accessor, { componentType: type, count: 3 });
        const { byteOffset } = json.bufferViews[accessor.bufferView];
        [0, 1, last].forEach((v, i) => {
          data[set](byteOffset + size * i, v, true);
        });
      });
    expect(readGlb(withLast(3)).indexBytes).toBe(3 * size);
    expect(() => readGlb(withLast(200))).toThrow("reach 200");
  });

  test("refuses an uncompressed index past the last vertex", () => {
    const last = (value: number) =>
      plain((json, data) => {
        const { bufferView, componentType, count } =
          json.accessors[json.meshes[0].primitives[0].indices];
        expect(componentType).toBe(5123);
        const { byteOffset } = json.bufferViews[bufferView];
        data.setUint16(byteOffset + 2 * (count - 1), value, true);
      });
    expect(readGlb(last(3)).materials[0]?.triangles).toBe(2);
    expect(() => readGlb(last(4))).toThrow(
      "is damaged: the indices of meshes[0].primitives[0] reach 4, but it has 4 vertices",
    );
  });

  test("never counts further than the data goes", () => {
    for (const byteStride of [0, 1, 4]) {
      const file = plain((json) => {
        for (const view of json.bufferViews) view.byteStride = byteStride;
        for (const accessor of json.accessors) accessor.count = 2e9;
      });
      expect(() => readGlb(file)).toThrow(GlbError);
    }
  });

  test("refuses an image that is uncompressed geometry", () => {
    const file = plain((json) => {
      json.images = [{ bufferView: 0, mimeType: "image/png" }];
    });
    expect(() => readGlb(file)).toThrow(
      "is not valid: the data of images[0] is not an image",
    );
  });

  test("reads the least normalized integer as -1", () => {
    const { bounds } =
      readGlb(
        pack(glb, (json) => {
          Object.assign(json.accessors[0], {
            componentType: 5120,
            normalized: true,
            min: [-128, -127, 0],
            max: [127, 127, 127],
          });
          json.nodes = [{ mesh: 0 }];
          json.meshes[0].primitives.pop();
        }),
      ).materials[0] ?? {};
    expect(bounds).toEqual({ min: [-1, -1, 0], max: [1, 1, 1] });
  });

  test("counts the images in the file as textures, each once", () => {
    const uri = "data:image/png;base64,AAAA";
    const { textureBytes } = readGlb(
      pack(glb, (json) => {
        const byteOffset = json.buffers[0].byteLength;
        json.buffers[0].byteLength += 40;
        const bufferView = json.bufferViews.length;
        json.bufferViews.push({ buffer: 0, byteOffset, byteLength: 40 });
        const image = { bufferView, mimeType: "image/png" };
        json.images = [image, image, { uri }, { uri: "stone.png" }];
      }),
    );
    expect(textureBytes).toBe(40 + uri.length);
  });

  test("follows a chain of any number of nodes", () => {
    const deep = readGlb(
      pack(glb, (json) => {
        const [, mesh] = json.nodes;
        const length = 60_000;
        json.nodes = Array.from({ length }, (_, i) => ({ children: [i + 1] }));
        json.nodes.push(mesh);
      }),
    );
    expect(deep.materials[0]?.triangles).toBe(2);
  });

  test("refuses a container that is not whole", () => {
    const { json, data } = packJson(glb);
    const good = writeChunks(json, data);
    const altered = (at: number, value: number) => {
      const copy = good.slice();
      new DataView(copy.buffer).setUint32(at, value, true);
      return copy;
    };
    const cases: [Uint8Array, string][] = [
      [altered(0, 0), "is not a binary glTF file"],
      [altered(4, 1), "is glTF version 1, not version 2"],
      [good.subarray(0, 40), `is truncated: it has 40 of ${good.length} bytes`],
      [new Uint8Array([...good, 0, 0]), "has 2 bytes after its end"],
      [altered(12, 1e6), "has a chunk that runs past its end"],
      [altered(16, 7), "has no JSON chunk"],
      [altered(20, 0), "has a JSON chunk that is not valid JSON"],
      [writeChunks([], data), "is not valid: its JSON is not an object"],
    ];
    for (const [file, message] of cases)
      expect(() => readGlb(file)).toThrow(message);
  });
});
