/** The check of a packed pair, on a small pair of drawings whose counts are worked out by hand. */

import { describe, expect, test } from "bun:test";
import { validateBytes } from "gltf-validator";
import { formatFinding } from "../findings.ts";
import { GlbError, readGlb } from "../gltf/read.ts";
import { writeGltf } from "../gltf/write.ts";
import type { Material, MeshBuffer, Model, Piece, Rgb } from "../look.ts";
import { createMeshBuffer } from "../mesh/buffer.ts";
import { freezeMesh } from "../mesh/data.ts";
import { checkPacked, type ExportedLandmark } from "./index.ts";
import {
  type Json,
  pack,
  packJson,
  readChunks,
  writeChunks,
} from "./test-packed.ts";

const materials: Record<string, Material> = {
  stone: { colour: [0.5, 0.4, 0.3], roughness: 0.8 },
  render: { colour: [0.5, 0.4, 0.3], roughness: 0.8 },
  glass: { colour: [0.1, 0.2, 0.3], opacity: 0.3, metalness: 0.2 },
  grille: { colour: [0.1, 0.1, 0.1], alpha: "mask", cutoff: 0.4 },
  lamp: {
    colour: [1, 1, 1],
    emissive: { colour: [1, 0.5, 0.25], strength: 3 },
  },
  tile: {
    colour: [0.6, 0.3, 0.2],
    texture: {
      metres: 0.5,
      size: 4,
      draw: (size) => new Uint8ClampedArray(size * size * 4).fill(200),
    },
  },
};

/** The squares drawn in each material: two triangles each, a metre wide and two metres apart. */
const squares = {
  near: { stone: 5, render: 2, glass: 1, grille: 1, lamp: 1, tile: 3 },
  mid: { stone: 2, render: 1, tile: 1 },
};

const tints: Record<string, Rgb> = { tile: [1, 0.5, 0.25] };

/** Each material has a row of its own, along x, and the rows are 2 m apart in y. */
function draw(level: keyof typeof squares): Model {
  const buffers: Record<string, MeshBuffer> = {};
  const pieces: Piece[] = [];
  const names = Object.keys(materials);
  for (const [material, count] of Object.entries(squares[level])) {
    const buffer = createMeshBuffer();
    buffers[material] = buffer;
    const y = 2 * names.indexOf(material);
    for (let i = 0; i < count; i++) {
      const start = buffer.indices.length;
      buffer.poly(
        [
          [2 * i, y, 1],
          [2 * i + 1, y, 1],
          [2 * i + 1, y + 1, 4],
          [2 * i, y + 1, 4],
        ],
        ([u, v]) => [u / 0.5, v / 0.5],
        tints[material] ?? [1, 1, 1],
      );
      pieces.push({
        feature: `${material}-${i}`,
        part: "mass",
        side: "outside",
        material,
        start,
        count: buffer.indices.length - start,
      });
    }
  }
  return {
    lod: level === "near" ? "full" : "reduced",
    materials,
    buffers: Object.fromEntries(
      Object.entries(buffers).map(([name, buffer]) => [
        name,
        freezeMesh(buffer),
      ]),
    ),
    pieces,
    missing: [],
  };
}

const near = await writeGltf(draw("near"));
const mid = await writeGltf(draw("mid"));
const exported: ExportedLandmark = {
  near,
  mid,
  report: {
    class: "standard",
    near: { triangles: 26, materials: 6 },
    mid: { triangles: 8, materials: 3 },
  },
  // Five squares along x, and six rows along y.
  placement: {
    bounds: [
      [0, 0, 1],
      [9, 11, 4],
    ],
  },
};

const messages = (
  packed: { near: Uint8Array; mid: Uint8Array },
  from = exported,
) => checkPacked(from, packed).findings.map(formatFinding);

/** The findings on a pair whose near drawing has the change. */
const changed = (change: (json: Json) => void) =>
  messages({ near: pack(near, change), mid: pack(mid) });

const materialOf = (json: Json, name: string): Json =>
  json.materials.find((material: Json) => material.name === name);

/** The primitives of a material. The packer makes two where there is more than one triangle. */
const primitivesOf = (json: Json, name: string): Json[] =>
  json.meshes
    .flatMap((mesh: Json) => mesh.primitives)
    .filter((p: Json) => json.materials[p.material].name === name);

const accessorsOf = (json: Json, name: string, attribute: string): Json[] =>
  primitivesOf(json, name).map((p) => json.accessors[p.attributes[attribute]]);

/** Makes an attribute of the tile into floating-point numbers with no bounds, still compressed. */
function widen(json: Json, attribute: string, stride: number): void {
  for (const accessor of accessorsOf(json, "tile", attribute)) {
    accessor.componentType = 5126;
    delete accessor.normalized;
    const view = json.bufferViews[accessor.bufferView];
    view.byteOffset = json.buffers[1].byteLength;
    view.byteLength = accessor.count * stride;
    view.byteStride = stride;
    view.extensions.EXT_meshopt_compression.byteStride = stride;
    json.buffers[1].byteLength += view.byteLength;
  }
}

describe("a sound pair", () => {
  test("passes, with what it uses counted by hand", () => {
    const pair = { near: pack(near), mid: pack(mid) };
    const { findings, packed } = checkPacked(exported, pair);
    expect(findings).toEqual([]);
    const image = (glb: Uint8Array) => {
      const { json } = readChunks(glb);
      return json.bufferViews[json.images[0].bufferView].byteLength;
    };
    // Each square has four vertices, and the packer stores two of them twice for the square that
    // it divides between two primitives, which each material with an odd number of squares has.
    const vertices = { near: 4 * 13 + 2 * 5, mid: 4 * 4 + 2 * 2 };
    expect(packed).toEqual({
      class: "standard",
      near: { triangles: 26, materials: 6 },
      mid: { triangles: 8, materials: 3 },
      download:
        pair.near.length + pair.mid.length - image(pair.near) - image(pair.mid),
      resident: 48 * (vertices.near + vertices.mid) + 2 * 3 * (26 + 8),
    });
  });

  test("has several primitives to a material", () => {
    const { json } = packJson(near);
    expect(primitivesOf(json, "stone")).toHaveLength(2);
    expect(primitivesOf(json, "tile")).toHaveLength(2);
  });

  test("passes uncompressed", () => {
    expect(messages({ near, mid })).toEqual([]);
  });

  test("is what the Khronos validator accepts, but for the filler", async () => {
    const { issues } = await validateBytes(pack(near), {
      format: "glb",
      maxIssues: 0,
    });
    expect(issues.messages.filter((m) => m.severity === 0)).toEqual([]);
  });

  test.each<[string, (json: Json) => void]>([
    [
      "with one mesh of everything and other node names",
      (json) => {
        json.meshes = [
          { primitives: json.meshes.flatMap((mesh: Json) => mesh.primitives) },
        ];
        json.nodes = [{ ...json.nodes[1], name: "x" }];
        json.nodes[0].translation = json.nodes[0].translation.map(
          (v: number, k: number) => v + ([5, -3, 2][k] as number),
        );
      },
    ],
    [
      "with KHR_meshopt_compression",
      (json) => {
        const text = JSON.stringify(json).replaceAll("EXT_mesh", "KHR_mesh");
        Object.assign(json, JSON.parse(text));
      },
    ],
    [
      "with pieces that are not the export's",
      (json) => {
        json.meshes[0].extras = { pieces: [["other", {}], null] };
      },
    ],
    [
      "with its matrices written out",
      (json) => {
        for (const node of json.nodes) {
          const [x, y, z] = node.translation;
          const [s] = node.scale ?? [1];
          delete node.translation;
          delete node.scale;
          node.matrix = [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, x, y, z, 1];
        }
      },
    ],
    [
      "with positions normalized",
      (json) => {
        for (const name of Object.keys(materials))
          for (const accessor of accessorsOf(json, name, "POSITION"))
            accessor.normalized = true;
        for (const node of json.nodes.slice(1))
          node.scale = node.scale.map((s: number) => s * 65535);
      },
    ],
    [
      "with a material split into two of the same name",
      (json) => {
        json.materials.push(structuredClone(materialOf(json, "stone")));
        const second = primitivesOf(json, "stone")[1];
        second.material = json.materials.length - 1;
      },
    ],
    [
      "with values rounded to single precision",
      (json) => {
        for (const { pbrMetallicRoughness: surface } of json.materials)
          surface.baseColorFactor = surface.baseColorFactor.map(Math.fround);
      },
    ],
    [
      "with its texture in another file",
      (json) => {
        json.images = [{ uri: "tile.ktx2" }];
      },
    ],
  ])("passes %s", (_, change) => {
    expect(changed(change)).toEqual([]);
  });
});

describe("a fault in the packed pair", () => {
  const cannotHoldColours =
    /^the packed near drawing is not valid: accessors\[\d+\] cannot hold colours$/;

  test.each<[string, (json: Json) => void, string[]]>([
    [
      "a lost triangle",
      (json) => {
        const [first] = primitivesOf(json, "stone");
        json.accessors[first.indices].count -= 3;
      },
      ["near drawing: stone has 9 triangles, not 10"],
    ],
    [
      "a mesh that no node draws",
      (json) => {
        json.nodes[0].children.pop();
      },
      ["near drawing: the material tile is missing"],
    ],
    [
      "a material merged into another of the same values",
      (json) => {
        const stone = json.materials.indexOf(materialOf(json, "stone"));
        for (const primitive of primitivesOf(json, "render"))
          primitive.material = stone;
      },
      [
        "near drawing: stone has 14 triangles, not 10",
        "near drawing: the bounds of stone are [0, 1, -3] to [9, 4, 0], not [0, 1, -1] to [9, 4, 0]",
        "near drawing: the material render is missing, and may be merged into stone, which has the same values",
      ],
    ],
    [
      "a renamed material",
      (json) => {
        materialOf(json, "lamp").name = "light";
      },
      [
        "near drawing: the material lamp is missing",
        "near drawing: the material light is not in the export",
      ],
    ],
    [
      "a material without a name",
      (json) => {
        delete materialOf(json, "lamp").name;
      },
      [
        "near drawing: the material lamp is missing",
        "near drawing: the material (unnamed) is not in the export",
      ],
    ],
    [
      "one of two materials of a name with other values",
      (json) => {
        const other = structuredClone(materialOf(json, "stone"));
        other.pbrMetallicRoughness.roughnessFactor = 0.5;
        json.materials.push(other);
        const second = primitivesOf(json, "stone")[1];
        second.material = json.materials.length - 1;
      },
      ["near drawing: stone: roughness is 0.5, not 0.8"],
    ],
    [
      "a changed alpha mode",
      (json) => {
        delete materialOf(json, "glass").alphaMode;
      },
      ["near drawing: glass: alpha mode is OPAQUE, not BLEND"],
    ],
    [
      "a changed opacity",
      (json) => {
        materialOf(json, "glass").pbrMetallicRoughness.baseColorFactor[3] =
          0.301;
      },
      ["near drawing: glass: opacity is 0.301, not 0.3"],
    ],
    [
      "a changed cutoff",
      (json) => {
        delete materialOf(json, "grille").alphaCutoff;
      },
      ["near drawing: grille: alpha cutoff is 0.5, not 0.4"],
    ],
    [
      "a lost emissive strength",
      (json) => {
        delete materialOf(json, "lamp").extensions;
      },
      ["near drawing: lamp: emission is [1, 0.5, 0.25], not [3, 1.5, 0.75]"],
    ],
    [
      "a scaled colour",
      (json) => {
        materialOf(json, "tile").pbrMetallicRoughness.baseColorFactor[0] = 1;
      },
      ["near drawing: tile: colour is [1, 0.3, 0.2], not [0.6, 0.3, 0.2]"],
    ],
    [
      "a material seen from both sides",
      (json) => {
        materialOf(json, "glass").doubleSided = true;
      },
      ["near drawing: glass: double-sided setting is true, not false"],
    ],
    [
      "an extension that changes a material",
      (json) => {
        json.extensionsUsed.push("KHR_materials_unlit");
        materialOf(json, "glass").extensions = { KHR_materials_unlit: {} };
      },
      ["the packed near drawing cannot be read: it uses KHR_materials_unlit"],
    ],
    [
      "a texture of another kind",
      (json) => {
        materialOf(json, "tile").normalTexture = { index: 0 };
      },
      [
        "the packed near drawing cannot be read: materials[5].normalTexture is not supported",
      ],
    ],
    [
      "a texture on a plain material",
      (json) => {
        materialOf(json, "stone").pbrMetallicRoughness.baseColorTexture = {
          index: 0,
        };
      },
      ["near drawing: stone has a texture that the export does not"],
    ],
    [
      "another wrap mode",
      (json) => {
        json.samplers[0].wrapS = 33071;
      },
      ["near drawing: tile: horizontal wrap mode is 33071, not 10497"],
    ],
    [
      "lost texture coordinates",
      (json) => {
        delete primitivesOf(json, "tile")[1].attributes.TEXCOORD_0;
      },
      ["near drawing: tile has lost its texture coordinates"],
    ],
    [
      "a lost texture transform",
      (json) => {
        delete materialOf(json, "tile").pbrMetallicRoughness.baseColorTexture
          .extensions;
      },
      [
        "near drawing: the texture coordinates of tile are integers with no texture transform, so their scale is lost",
      ],
    ],
    [
      "a texture transform that does not reach the coordinates",
      (json) => {
        materialOf(
          json,
          "tile",
        ).pbrMetallicRoughness.baseColorTexture.extensions.KHR_texture_transform.scale =
          [1, 1];
      },
      [
        // Three squares over 5 m, 1 m deep from y = 10, at two repeats to the metre, with v
        // running down the image.
        "near drawing: the texture coordinates of tile run over [0, -21] to [1, -20], not [0, -21] to [10, -19]",
      ],
    ],
    [
      "a turned texture",
      (json) => {
        materialOf(
          json,
          "tile",
        ).pbrMetallicRoughness.baseColorTexture.extensions.KHR_texture_transform.rotation =
          1;
      },
      [
        "the packed near drawing cannot be read: materials[5].pbrMetallicRoughness.baseColorTexture.extensions.KHR_texture_transform.rotation is not 0",
      ],
    ],
    [
      "a texture transform for other coordinates",
      (json) => {
        materialOf(
          json,
          "tile",
        ).pbrMetallicRoughness.baseColorTexture.extensions.KHR_texture_transform.texCoord =
          1;
      },
      [
        "the packed near drawing cannot be read: materials[5].pbrMetallicRoughness.baseColorTexture.extensions.KHR_texture_transform.texCoord is not 0",
      ],
    ],
    [
      "stated texture coordinates that are not the export's",
      (json) => {
        for (const accessor of accessorsOf(json, "tile", "TEXCOORD_0")) {
          accessor.min = [0, 0];
          accessor.max = [4095, 2000];
        }
      },
      [
        "near drawing: the texture coordinates of tile run over [0, -21] to [10, -20.023], not [0, -21] to [10, -19]",
      ],
    ],
    [
      "lost vertex colours",
      (json) => {
        delete primitivesOf(json, "tile")[0].attributes.COLOR_0;
      },
      ["near drawing: tile has lost its vertex colours"],
    ],
    [
      "vertex colours over 1",
      (json) => {
        for (const accessor of accessorsOf(json, "tile", "COLOR_0"))
          delete accessor.normalized;
      },
      [expect.stringMatching(cannotHoldColours)],
    ],
    [
      "stated vertex colours over 1",
      (json) => {
        for (const accessor of accessorsOf(json, "tile", "COLOR_0")) {
          accessor.min = [0, 0, 0, 0];
          accessor.max = [256, 255, 255, 255];
        }
      },
      ["near drawing: the vertex colours of tile are not all from 0 to 1"],
    ],
    [
      "signed vertex colours",
      (json) => {
        for (const accessor of accessorsOf(json, "tile", "COLOR_0"))
          accessor.componentType = 5120;
      },
      [expect.stringMatching(cannotHoldColours)],
    ],
    [
      "vertex colours on a plain material",
      (json) => {
        const [normal] = accessorsOf(json, "glass", "NORMAL");
        const colour = {
          ...normal,
          componentType: 5121,
          min: [255, 255, 0],
          max: [255, 255, 255],
        };
        json.accessors.push(colour);
        for (const p of primitivesOf(json, "glass"))
          p.attributes.COLOR_0 = json.accessors.length - 1;
      },
      ["near drawing: glass has vertex colours that the export does not"],
    ],
    [
      "a drawing moved by 2 cm",
      (json) => {
        json.nodes[1].translation[0] += 0.02;
      },
      [
        "near drawing: the bounds of stone are [0.02, 1, -1] to [9.02, 4, 0], not [0, 1, -1] to [9, 4, 0]",
      ],
    ],
    [
      "a drawing with z up",
      (json) => {
        json.nodes[0].rotation = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
        json.nodes[0].children = [1];
      },
      [
        "near drawing: the bounds of stone are [0, -1, 6] to [9, 0, 9], not [0, 1, -1] to [9, 4, 0]",
        "near drawing: the material render is missing, and may be merged into stone, which has the same values",
        ...["glass", "grille", "lamp", "tile"].map(
          (name) => `near drawing: the material ${name} is missing`,
        ),
      ],
    ],
    [
      "another level of detail",
      (json) => {
        json.scenes[0].extras = { lod: "reduced" };
      },
      ["near drawing: its level of detail is reduced, not full"],
    ],
  ])("%s", (_, change, expected) => {
    expect(changed(change)).toEqual(expected);
  });

  test("near and mid the wrong way round", () => {
    const { findings, packed } = checkPacked(exported, {
      near: pack(mid),
      mid: pack(near),
    });
    expect(findings.map(formatFinding)).toEqual([
      "the packed near and mid drawings are the wrong way round",
    ]);
    expect(packed).toBeUndefined();
  });

  test("the same drawing twice", () => {
    expect(messages({ near: pack(near), mid: pack(near) })).toContain(
      "mid drawing: stone has 10 triangles, not 4",
    );
    expect(messages({ near: pack(mid), mid: pack(mid) })).toContain(
      "near drawing: stone has 4 triangles, not 10",
    );
  });

  test("compressed floating-point colours with no bounds", () => {
    expect(changed((json) => widen(json, "COLOR_0", 16))).toEqual([
      "near drawing: the vertex colours of tile cannot be checked: they are compressed floating-point numbers with no min and max",
    ]);
  });
});

describe("a difference", () => {
  const transformOf = (json: Json): Json =>
    materialOf(json, "tile").pbrMetallicRoughness.baseColorTexture.extensions
      .KHR_texture_transform;
  /** States that the integers of the tile's texture coordinates run from 0 to 4095. */
  const stateRange = (json: Json) => {
    for (const accessor of accessorsOf(json, "tile", "TEXCOORD_0"))
      Object.assign(accessor, { min: [0, 0], max: [4095, 4095] });
  };

  // The tile's coordinates run over 10 along u and 2 along v.
  test.each<[string, number, number, (json: Json, by: number) => void]>([
    [
      "of a position, in metres",
      0.009,
      0.011,
      (json, by) => {
        json.nodes[1].translation[1] += by;
      },
    ],
    [
      "of a value",
      0.00009,
      0.00011,
      (json, by) => {
        materialOf(json, "stone").pbrMetallicRoughness.roughnessFactor += by;
      },
    ],
    [
      "of an emission of 3",
      0.00025,
      0.00035,
      (json, by) => {
        materialOf(
          json,
          "lamp",
        ).extensions.KHR_materials_emissive_strength.emissiveStrength += by;
      },
    ],
    [
      "between the least texture coordinates along u",
      0.009,
      0.011,
      (json, by) => {
        transformOf(json).offset[0] += by;
      },
    ],
    [
      "between the least texture coordinates along v",
      0.0019,
      0.0021,
      (json, by) => {
        transformOf(json).offset[1] += by;
      },
    ],
    [
      "between texture coordinates that are stated and past the export's",
      0.009,
      0.011,
      (json, by) => {
        stateRange(json);
        transformOf(json).offset[0] -= by;
      },
    ],
    [
      "between steps of the texture coordinates",
      0.019,
      0.021,
      (json, by) => {
        transformOf(json).scale[0] = 65535 * by;
      },
    ],
  ])("%s passes at %d and not at %d", (_, within, past, change) => {
    expect(changed((json) => change(json, within))).toEqual([]);
    expect(changed((json) => change(json, past))).toHaveLength(1);
  });

  test("of a placement record's bounds passes at 0.9 mm and not at 1.1 mm", () => {
    const pair = { near: pack(near), mid: pack(mid) };
    const raised = (top: number) =>
      messages(pair, {
        ...exported,
        placement: {
          bounds: [
            [0, 0, 1],
            [9, 11, top],
          ],
        },
      });
    expect(raised(4.0009)).toEqual([]);
    expect(raised(4.0011)).toHaveLength(1);
  });
});

describe("what the check cannot read", () => {
  const unchecked =
    "warning: near drawing: texture coordinates that cannot be checked, since they are compressed floating-point numbers with no min and max: tile";

  test.each(["POSITION", "TEXCOORD_0", "COLOR_0"])(
    "is reported for %s",
    (attribute) => {
      const strides = { POSITION: 12, TEXCOORD_0: 8, COLOR_0: 16 };
      const findings = changed((json) => {
        for (const accessor of accessorsOf(json, "tile", attribute)) {
          delete accessor.min;
          delete accessor.max;
        }
        widen(json, attribute, strides[attribute as keyof typeof strides]);
      });
      expect(findings).toEqual([
        expect.stringMatching(/cannot be checked|have no min and max/),
      ]);
    },
  );

  test("is a warning for texture coordinates", () => {
    expect(changed((json) => widen(json, "TEXCOORD_0", 8))).toEqual([
      unchecked,
    ]);
  });

  test("does not hide a primitive whose coordinates are known", () => {
    const withOneKnown = (max: number[]) =>
      changed((json) => {
        widen(json, "TEXCOORD_0", 8);
        delete materialOf(json, "tile").pbrMetallicRoughness.baseColorTexture
          .extensions;
        const [first] = accessorsOf(json, "tile", "TEXCOORD_0");
        Object.assign(first, { min: [0, -21], max });
      });
    expect(withOneKnown([5, -19])).toEqual([unchecked]);
    expect(withOneKnown([10.1, -19])).toEqual([
      "near drawing: the texture coordinates of tile run over [0, -21] to [10.1, -19], not [0, -21] to [10, -19]",
      unchecked,
    ]);
  });
});

describe("what the check leaves to the receiver", () => {
  test("a texture left out is a warning if its coordinates are kept", () => {
    const leaveOut = (json: Json) => {
      delete materialOf(json, "tile").pbrMetallicRoughness.baseColorTexture;
    };
    const warning =
      "warning: near drawing: no texture, so the receiver must supply one: tile";
    expect(
      changed((json) => {
        widen(json, "TEXCOORD_0", 8);
        leaveOut(json);
      }),
    ).toEqual([
      warning,
      "warning: near drawing: texture coordinates that cannot be checked, since they are compressed floating-point numbers with no min and max: tile",
    ]);
    expect(changed(leaveOut)).toEqual([
      "near drawing: the texture coordinates of tile are integers with no texture transform, so their scale is lost",
      warning,
    ]);
  });

  test("compressed colours on plain materials are one warning", () => {
    expect(
      changed((json) => {
        for (const name of ["glass", "stone"])
          for (const p of primitivesOf(json, name)) {
            json.accessors.push({
              ...json.accessors[p.attributes.NORMAL],
              componentType: 5121,
            });
            p.attributes.COLOR_0 = json.accessors.length - 1;
          }
      }),
    ).toEqual([
      "warning: near drawing: vertex colours that the export does not have, and that must all be white: stone, glass",
    ]);
  });
});

describe("the limits of the packed pair", () => {
  // The textures' bytes do not count, so each file is made larger by its own.
  const sized = (total: number) => {
    const small = pack(mid);
    const textures = [near, mid].reduce((n, glb) => {
      const { json } = readChunks(glb);
      return n + json.bufferViews[json.images[0].bufferView].byteLength;
    }, 0);
    return {
      near: pack(near, undefined, total + textures - small.length),
      mid: small,
    };
  };

  test.each([
    ["standard", 128_000],
    ["compound", 256_000],
  ])("a %s pair takes at most %d bytes to download", (name, limit) => {
    const from = {
      ...exported,
      report: { ...(exported.report as object), class: name },
    };
    expect(checkPacked(from, sized(limit)).packed?.download).toBe(limit);
    expect(messages(sized(limit), from)).toEqual([]);
    expect(messages(sized(limit + 1), from)).toEqual([
      `packed pair: ${limit + 1} bytes to download, over the ${name} limit of ${limit}`,
    ]);
  });

  /** Adds vertices that nothing uses, and one mesh of indices, until the pair takes `total` bytes. */
  const filled = (total: number, width: 2 | 4) => {
    const base = checkPacked(exported, { near: pack(near), mid: pack(mid) });
    const left = total - (base.packed?.resident ?? 0);
    const triangles = 8;
    const vertices = Math.floor((left - 3 * triangles * width) / 48);
    return {
      expected: (base.packed?.resident ?? 0) + 48 * vertices + 24 * width,
      pair: {
        near: pack(near, (json) => {
          const add = (accessor: Json, stride: number) => {
            const byteLength = accessor.count * stride;
            const [data] = json.buffers;
            const byteOffset = data.byteLength;
            data.byteLength += 4;
            json.bufferViews.push({
              buffer: 1,
              byteOffset: 0,
              byteLength,
              ...(accessor.type === "VEC3" ? { byteStride: stride } : {}),
              extensions: {
                EXT_meshopt_compression: {
                  buffer: 0,
                  byteOffset,
                  byteLength: 4,
                  byteStride: stride,
                  count: accessor.count,
                  mode: "ATTRIBUTES",
                },
              },
            });
            json.buffers[1].byteLength = Math.max(
              json.buffers[1].byteLength,
              byteLength,
            );
            return (
              json.accessors.push({
                bufferView: json.bufferViews.length - 1,
                ...accessor,
              }) - 1
            );
          };
          json.meshes.push({
            primitives: [
              {
                attributes: {
                  POSITION: add(
                    {
                      componentType: 5123,
                      count: vertices,
                      type: "VEC3",
                      min: [0, 0, 0],
                      max: [1, 1, 1],
                    },
                    8,
                  ),
                  NORMAL: add(
                    {
                      componentType: 5120,
                      count: vertices,
                      type: "VEC3",
                      normalized: true,
                    },
                    4,
                  ),
                },
                indices: add(
                  {
                    componentType: width === 2 ? 5123 : 5125,
                    count: 3 * triangles,
                    type: "SCALAR",
                  },
                  width,
                ),
                material: 0,
              },
            ],
          });
        }),
        mid: pack(mid),
      },
    };
  };

  test.each([
    ["standard", 900_000, 2],
    ["standard", 900_000, 4],
    ["compound", 1_800_000, 4],
  ] as const)(
    "a %s pair takes at most %d bytes in memory, with indices of %d bytes",
    (name, limit, width) => {
      const from = {
        ...exported,
        report: { ...(exported.report as object), class: name },
      };
      const under = filled(limit, width);
      expect(limit - under.expected).toBeWithin(0, 48);
      const { packed } = checkPacked(from, under.pair);
      expect(packed?.resident).toBe(under.expected);
      expect(messages(under.pair, from)).toEqual([]);
      const over = filled(limit + 48, width);
      expect(messages(over.pair, from)).toEqual([
        `packed pair: ${over.expected} bytes in memory, over the ${name} limit of ${limit}`,
      ]);
    },
  );
});

describe("the files of an export", () => {
  const pair = { near: pack(near), mid: pack(mid) };
  test.each<[string, Partial<ExportedLandmark>, string[]]>([
    [
      "a report without a class",
      { report: {} },
      ["the export report does not state a class"],
    ],
    [
      "a report with another class",
      { report: { ...(exported.report as object), class: "toString" } },
      ["the export report does not state a class"],
    ],
    [
      "no report",
      { report: null },
      ["the export report does not state a class"],
    ],
    [
      "the report of another build",
      {
        report: {
          ...(exported.report as object),
          mid: { triangles: 8, materials: 4 },
        },
      },
      ["the export report is not of the exported mid drawing"],
    ],
    [
      "no placement record",
      { placement: undefined },
      ["the placement record is not of the exported drawings"],
    ],
    [
      "a compressed export",
      { near: pair.near },
      ["the exported near drawing is compressed"],
    ],
    [
      "the placement record of another build",
      {
        placement: {
          bounds: [
            [0, 0, 1],
            [9, 11, 4.01],
          ],
        },
      },
      ["the placement record is not of the exported drawings"],
    ],
  ])("%s", (_, change, expected) => {
    expect(messages(pair, { ...exported, ...change })).toEqual(expected);
  });
});

describe("a damaged file", () => {
  const good = pack(near);
  const rest = { mid: pack(mid) };

  test("of any length short of its own is reported, and never throws", () => {
    for (let length = 0; length < good.length; length += 7)
      expect(messages({ near: good.subarray(0, length), ...rest })).toEqual([
        length < 12
          ? "the packed near drawing is not a binary glTF file"
          : `the packed near drawing is truncated: it has ${length} of ${good.length} bytes`,
      ]);
  });

  test("that is something else is reported", () => {
    const text = new TextEncoder().encode('{"asset":{"version":"2.0"}}');
    expect(messages({ near: text, ...rest })).toEqual([
      "the packed near drawing is not a binary glTF file",
    ]);
  });

  test("whose data is cut short is reported", () => {
    const { json, data } = packJson(near);
    const cut = writeChunks(json, data.subarray(0, data.length - 4));
    expect(messages({ near: cut, ...rest })).toEqual([
      `the packed near drawing is damaged: its data has ${data.length - 4} of ${data.length} bytes`,
    ]);
  });

  /** Every place in a value, as the keys that lead to it. */
  const placesIn = (value: Json): string[][] =>
    typeof value === "object" && value !== null
      ? Object.entries(value).flatMap(([key, inner]) => [
          [key],
          ...placesIn(inner).map((place) => [key, ...place]),
        ])
      : [];
  const packedMid = packJson(mid);
  const withChange = (
    { json: whole, data }: { json: Json; data: Uint8Array },
    place: string[],
    change: (owner: Json, key: string) => void,
  ) => {
    const json = structuredClone(whole);
    const owner = place.slice(0, -1).reduce((at, key) => at[key], json);
    change(owner, place.at(-1) as string);
    return { near: good, mid: writeChunks(json, data) };
  };

  const isReadable = (glb: Uint8Array) => {
    try {
      readGlb(glb);
      return true;
    } catch (error) {
      if (error instanceof GlbError) return false;
      throw error;
    }
  };

  const hostile: Json[] = [
    null,
    true,
    -1,
    0,
    0.5,
    2e9,
    1e308,
    "x",
    "toString",
    "__proto__",
    [],
    [[]],
    [null],
    {},
    { toString: 1, valueOf: 1 },
  ];

  for (const [kind, file] of [
    ["packed", packedMid],
    ["uncompressed", readChunks(mid)],
  ] as const) {
    const places = placesIn(file.json);
    for (const wrong of hostile)
      test(`that is ${kind}, with any value replaced by ${JSON.stringify(wrong)}, never throws`, () => {
        expect(places.length).toBeGreaterThan(200);
        for (const place of places) {
          const pair = withChange(file, place, (owner, key) => {
            owner[key] = wrong;
          });
          if (isReadable(pair.mid)) messages(pair);
        }
      });
  }

  test("with any member missing is reported, unless it is one the check does not use", () => {
    const missed = new Set<string>();
    for (const place of placesIn(packedMid.json)) {
      const pair = withChange(packedMid, place, (owner, key) => {
        if (!Array.isArray(owner)) delete owner[key];
        // A missing item moves the rest, so empty it instead.
        else owner[Number(key)] = null;
      });
      if (messages(pair).length === 0)
        missed.add(
          place.map((key) => (/^\d+$/.test(key) ? "*" : key)).join("."),
        );
    }
    expect([...missed].sort()).toEqual([
      // Notes that no loader needs.
      "asset.generator",
      // The compressed data is not decoded, so the wrong part of it looks the same.
      "bufferViews.*.byteOffset",
      "bufferViews.*.byteStride",
      "bufferViews.*.extensions.EXT_meshopt_compression.byteOffset",
      // A loader that reads the file at all has the extensions it uses.
      "extensionsRequired",
      // glTF's default, or an order of corners that one triangle has anyway.
      "materials.*.pbrMetallicRoughness.roughnessFactor",
      "meshes.*.primitives.*.indices",
      "samplers.*.wrapS",
      "samplers.*.wrapT",
    ]);
  });
});
