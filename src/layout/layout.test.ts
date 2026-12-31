import { describe, expect, test } from "bun:test";
import { validateBytes } from "gltf-validator";
import church from "../../examples/parish-church.building.json";
import temple from "../../examples/podium-temple.building.json";
import priory from "../../examples/priory.building.json";
import house from "../../examples/house.building.json";
import { parseBuilding } from "../format/parse.ts";
import { writeGltf } from "../gltf/index.ts";
import type {
  CoursePlacement,
  Layout,
  Look,
  MeshData,
  OpeningPlacement,
  Piece,
  Placement,
  RailingPlacement,
  Vec3,
} from "../look.ts";
import plain from "../looks/plain/index.ts";
import { checkMesh, checkPieces } from "../mesh/data.ts";
import {
  glbGolden,
  type PieceDigest,
  pieceDigestDifferences,
} from "../test-golden.ts";
import { resolve } from "./test-order.ts";
import type { BuildingModel } from "../model/types.ts";
import { build, buildLayout } from "./build.ts";
import { inRing } from "./arrangement.ts";
import { buildExteriors } from "./exterior.ts";
import { layOutAsFarAsBuilt as partialLayout } from "./index.ts";
import { resolve as resolveFile } from "../model/resolve.ts";
import { houseWithHalfCellar } from "./test-shell-baselines.ts";
import {
  layOut as checkedLayout,
  layOutAsFarAsBuilt as checkedPartialLayout,
  testLayout,
} from "./test-wall-faces.ts";
import type { Lod } from "./facet.ts";

const layOut = (model: BuildingModel, lod: Lod) =>
  checkedLayout(model, lod, true);
const layOutAsFarAsBuilt = (model: BuildingModel, lod: Lod) =>
  checkedPartialLayout(model, lod, true);
import { seedOf } from "./placements.ts";
import { shellGaps } from "./test-closure.ts";
import { exteriorSteps, testExteriorLayouts } from "./test-exteriors.ts";
import { overlappingFaces } from "./test-overlaps.ts";
import { range } from "./test-ranges.ts";

function modelOf(json: unknown): BuildingModel {
  const parsed = parseBuilding(json);
  if (!parsed.ok) throw new Error("the example does not parse");
  const resolved = resolve(parsed.file);
  if (!resolved.ok) throw new Error("the example does not resolve");
  return resolved.building;
}

async function expectGolden(
  bytes: Uint8Array,
  example: "church" | "house",
  digest: string,
) {
  const actual = glbGolden(bytes, true);
  if (actual.digest === digest) return;
  const fixture = new URL(`./golden/${example}.jsonl`, import.meta.url);
  const expected = (await Bun.file(fixture).text())
    .trim()
    .split(/\r?\n/)
    .map((line): PieceDigest => JSON.parse(line));
  const differences = pieceDigestDifferences(expected, actual.pieces);
  throw new Error(
    [
      `${example} GLB digest: expected ${digest}, got ${actual.digest}`,
      ...(differences.length ? differences : ["All per-piece digests match."]),
    ].join("\n"),
  );
}

const houseModel = modelOf(house);
const houseLayout = layOut(houseModel, "full");
const churchDigest =
  "466cfff3cd980e21f8b2cc7582fc66d4b048e9077144d9244e9813be6e30688d";

/** The triangles of a piece, as their corners and the normal of their first corner. */
function trianglesOf(
  buffers: Record<string, MeshData>,
  piece: Piece,
): { corners: [Vec3, Vec3, Vec3]; normal: Vec3 }[] {
  const buffer = buffers[piece.material] as MeshData;
  const vertex = (array: Float32Array, v: number): Vec3 => [
    array[3 * v] as number,
    array[3 * v + 1] as number,
    array[3 * v + 2] as number,
  ];
  const triangles = [];
  for (let i = piece.start; i < piece.start + piece.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => buffer.indices[i + k] as number) as [
      number,
      number,
      number,
    ];
    triangles.push({
      corners: [
        vertex(buffer.positions, a),
        vertex(buffer.positions, b),
        vertex(buffer.positions, c),
      ] as [Vec3, Vec3, Vec3],
      normal: vertex(buffer.normals, a),
    });
  }
  return triangles;
}

function areaOf([a, b, c]: [Vec3, Vec3, Vec3]): number {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  return (
    Math.hypot(
      (u[1] as number) * (v[2] as number) - (u[2] as number) * (v[1] as number),
      (u[2] as number) * (v[0] as number) - (u[0] as number) * (v[2] as number),
      (u[0] as number) * (v[1] as number) - (u[1] as number) * (v[0] as number),
    ) / 2
  );
}

/** The area of the shell's faces that match a test, by piece and by the normal of each triangle. */
function area(
  layout: Pick<Layout, "buffers" | "pieces">,
  matches: (piece: Piece, normal: Vec3, corners: [Vec3, Vec3, Vec3]) => boolean,
): number {
  let total = 0;
  for (const piece of layout.pieces) {
    for (const { corners, normal } of trianglesOf(layout.buffers, piece)) {
      if (matches(piece, normal, corners)) total += areaOf(corners);
    }
  }
  return total;
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-4;
const facing = (n: Vec3, [x, y, z]: Vec3) =>
  near(n[0], x) && near(n[1], y) && near(n[2], z);

function placement<T extends Placement>(layout: Layout, feature: string): T {
  const found = layout.placements.find((p) => p.feature === feature);
  if (found === undefined) throw new Error(`no placement for ${feature}`);
  return found as T;
}

describe("the house's shell", () => {
  test("is built whole, with every triangle in exactly one piece", () => {
    expect(checkPieces(houseLayout)).toEqual([]);
    for (const buffer of Object.values(houseLayout.buffers)) {
      expect(checkMesh(buffer)).toEqual([]);
    }
  });

  test("names each buffer for what gives its faces their material", () => {
    expect(Object.keys(houseLayout.buffers).sort()).toEqual([
      "ceiling",
      "construction:masonry.brick",
      "construction:timber-frame",
      "earth",
      "surface:earth",
      "surface:stone.cobbles",
      "surface:stone.flags",
      "surface:timber",
    ]);
  });

  test("cuts the front door and the hall window out of the front wall's face", () => {
    // The face runs 6 m along the front, on the plot's edge, and 2.8 m up from the cellar's ceiling
    // at −0.05 to the first floor's band.
    const face = area(
      houseLayout,
      (piece, normal) =>
        piece.feature === "hall:0" &&
        piece.part === "wall" &&
        piece.side === "outside" &&
        facing(normal, [0, -1, 0]),
    );
    expect(face).toBeCloseTo(6 * 2.8 - 0.9 * 2 - 1 * 1.2, 6);
  });

  test("lines each hole with reveals the size of its sides, marked by the side of the filling", () => {
    const reveal = (side: string) =>
      area(
        houseLayout,
        (piece) =>
          piece.feature === "front-door" &&
          piece.part === "reveal" &&
          piece.side === side,
      );
    // Jambs, head and sill, through a wall 0.5 m thick with the filling half-way.
    const half = (2 + 2 + 0.9 + 0.9) * 0.25;
    expect(reveal("outside")).toBeCloseTo(half, 6);
    expect(reveal("inside")).toBeCloseTo(half, 6);
  });

  test("lines a recess with its sides and back, all facing the room", () => {
    const back = area(
      houseLayout,
      (piece, normal) =>
        piece.feature === "kitchen-fireplace" && facing(normal, [-1, 0, 0]),
    );
    expect(back).toBeCloseTo(1.2 * 1.3, 6);
    expect(
      houseLayout.pieces
        .filter((p) => p.feature === "kitchen-fireplace")
        .every((p) => p.side === "inside"),
    ).toBe(true);
  });

  test("lays floors and flat ceilings over the clear interiors, cut for the stairwell", () => {
    const floor = (feature: string) =>
      area(
        houseLayout,
        (piece, normal) =>
          piece.feature === feature &&
          piece.part === "floor" &&
          facing(normal, [0, 0, 1]),
      );
    const ceiling = (feature: string) =>
      area(
        houseLayout,
        (piece, normal) =>
          piece.feature === feature &&
          piece.part === "ceiling" &&
          facing(normal, [0, 0, -1]),
      );
    const stairwell = 0.9 * 3;
    expect(floor("cellar")).toBeCloseTo(5 * 8, 6);
    expect(ceiling("cellar")).toBeCloseTo(5 * 8 - stairwell, 6);
    expect(floor("hall")).toBeCloseTo(5 * 4.675 - stairwell, 5);
    expect(ceiling("hall")).toBeCloseTo(5 * 4.675 - stairwell, 5);
    expect(floor("front-chamber")).toBeCloseTo(5 * 4.675 - stairwell, 5);
  });

  test("lines the stairwell's cuts through the slabs, facing into the shaft", () => {
    const cuts = houseLayout.pieces.filter(
      (p) => p.feature === "stairwell" && p.part === "cut",
    );
    expect(cuts.length).toBeGreaterThan(0);
    expect(cuts.every((p) => p.material === "ceiling")).toBe(true);
  });

  test("marks the faces of the enclosed rooms inside and the ground and outer faces outside", () => {
    const sides = (part: string) =>
      new Set(
        houseLayout.pieces.filter((p) => p.part === part).map((p) => p.side),
      );
    expect(sides("ground")).toEqual(new Set(["outside"]));
    expect(sides("ceiling")).toEqual(new Set(["inside"]));
    const yard = houseLayout.pieces.filter((p) => p.feature === "yard");
    expect(yard.every((p) => p.side === "outside")).toBe(true);
    const chamber = houseLayout.pieces.filter(
      (p) => p.feature === "front-chamber" && p.part === "floor",
    );
    expect(chamber.every((p) => p.side === "inside")).toBe(true);
  });

  test("is closed with the earth, with a far face on each party wall", () => {
    const bare: Look = {
      interface: 1,
      name: "Bare",
      materials: {
        masonry: { colour: [0.5, 0.5, 0.5] },
        earth: { colour: [0.3, 0.2, 0.1] },
      },
      kinds: {},
    };
    expect(shellGaps(buildLayout(houseLayout, bare))).toEqual([]);
    // The party walls' far faces lie in the planes x = 0 and x = 6, the plot's sides, the cellar's
    // below ground.
    const party = houseLayout.pieces.filter((p) => p.part === "party");
    expect(new Set(party.map((p) => p.feature))).toEqual(
      new Set([
        "cellar:1:stretch-0",
        "cellar:1:stretch-1",
        "cellar:3:stretch-0",
        "cellar:3:stretch-1",
        "hall:1",
        "hall:3",
        "kitchen:1",
        "kitchen:3",
        "front-chamber:1",
        "front-chamber:3",
        "back-chamber:1",
        "back-chamber:3",
      ]),
    );
    expect(party.every((p) => p.side === "outside")).toBe(true);
    const faces = area(houseLayout, (piece) => piece.part === "party");
    const outward = area(
      houseLayout,
      (piece, normal, corners) =>
        piece.part === "party" &&
        (facing(normal, [-1, 0, 0]) || facing(normal, [1, 0, 0])) &&
        corners.every((c) => near(c[0], 0) || near(c[0], 6)),
    );
    expect(outward).toBeCloseTo(faces, 6);
    expect(faces).toBeGreaterThan(0);
  });

  describe("takes the corners at each end of a party wall into its far face", () => {
    // Where a party wall meets a wall that turns away from it, the faces in the corner beyond the
    // party wall's own face are written as its far face and belong to it, so that a view that hides
    // the other wall leaves them. `on` picks the faces in and beside the far face, and `party`
    // the party walls.
    const expectFarFaces = (
      layout: Layout,
      party: (feature: string) => boolean,
      on: (normal: Vec3, corners: [Vec3, Vec3, Vec3]) => boolean,
    ) => {
      const far = (piece: Piece) =>
        piece.part === "party" && party(piece.feature);
      const others = area(
        layout,
        (piece, normal, corners) =>
          piece.part !== "earth" && !far(piece) && on(normal, corners),
      );
      expect(others).toBe(0);
      expect(
        area(
          layout,
          (piece, normal, corners) => far(piece) && on(normal, corners),
        ),
      ).toBeGreaterThan(0);
    };
    const onSides = (normal: Vec3, corners: [Vec3, Vec3, Vec3]) =>
      (facing(normal, [-1, 0, 0]) || facing(normal, [1, 0, 0])) &&
      corners.every((c) => near(c[0], 0) || near(c[0], 6));
    const housePartyWalls = (feature: string) =>
      /^(cellar|hall|kitchen|front-chamber|back-chamber):[13]\b/.test(feature);

    test("in the house", () => {
      expectFarFaces(houseLayout, housePartyWalls, onSides);
    });

    test("where the house's cellar runs under the kitchen alone", () => {
      // The cellar's front wall meets the party walls below the hall, so its corners there lie
      // between the hall's earth and the party walls' far faces.
      const halfCellar = houseWithHalfCellar();
      expectFarFaces(
        layOut(modelOf(halfCellar), "full"),
        housePartyWalls,
        onSides,
      );
    });

    test("below an ordinary wall that carries the party wall's line on above ground", () => {
      // A cellar rises through the ground floor, with a party wall at x = 6, and a ground-floor room
      // in front of it has an ordinary wall there, under a first floor with a party wall along both.
      // Below ground, the cellar's front wall turns away from the party wall, and nothing carries it
      // on.
      const file = {
        version: 1,
        id: "tall-front",
        types: {
          walls: {
            brick: { construction: "masonry.brick", thickness: 0.5 },
            party: {
              construction: "masonry.brick",
              thickness: 0.5,
              party: true,
            },
          },
        },
        defaults: { wall: "brick", partition: "brick", surface: "timber" },
        plot: {
          outline: { rect: [0, 0, 6, 16] },
          frontage: [0],
          surface: "earth",
          levels: { street: 0 },
        },
        buildings: {
          house: {
            origin: [0.25, 0.25],
            levels: { basement: -2.3, ground: 0.2, first: 3.0, eaves: 5.4 },
            spaces: {
              tall: {
                level: "basement",
                outline: { rect: [0, 3.5, 5.5, 5] },
                edges: [null, "party", null, null],
                ceiling: {
                  kind: "flat",
                  top: { level: "first", offset: -0.25 },
                },
                surface: "earth",
              },
              front: {
                level: "ground",
                outline: { rect: [0, 0, 5.5, 3.5] },
                ceiling: {
                  kind: "flat",
                  top: { level: "first", offset: -0.25 },
                },
              },
              upper: {
                level: "first",
                outline: { rect: [0, 0, 5.5, 8.5] },
                edges: [null, "party", null, null],
                ceiling: "roof",
              },
            },
            roofs: {
              roof: {
                kind: "flat.lead",
                outline: { rect: [0, 0, 5.5, 8.5] },
                eaves: "eaves",
              },
            },
            openings: {
              door: {
                on: "front",
                edge: 0,
                at: 2,
                width: 0.9,
                height: 2,
                kind: "door.plank",
                entrance: true,
              },
            },
          },
        },
      };
      expectFarFaces(
        layOut(modelOf(file), "full"),
        (feature) => feature === "tall:1",
        (normal, corners) =>
          facing(normal, [1, 0, 0]) &&
          corners.every((c) => near(c[0], 6) && c[2] < -0.1 + 1e-4),
      );
    });

    test("at the ends of a curved party wall", () => {
      // The party wall bows out to the east between straight front and back walls. Its far face and
      // the corners at its ends are the only faces east of x = 5.4 that face east, other than the
      // earth's.
      const outline = {
        points: [
          [0, 0],
          [5, 0, 0.6],
          [5, 6],
          [0, 6],
        ],
      };
      const file = {
        version: 1,
        id: "curved",
        types: {
          walls: {
            brick: { construction: "masonry.brick", thickness: 0.5 },
            party: {
              construction: "masonry.brick",
              thickness: 0.5,
              party: true,
            },
          },
        },
        defaults: { wall: "brick", surface: "timber" },
        plot: {
          outline: { rect: [0, 0, 8, 12] },
          frontage: [0],
          surface: "earth",
          levels: { street: 0 },
        },
        buildings: {
          a: {
            origin: [0.25, 0.25],
            levels: { ground: 0, eaves: 3 },
            spaces: {
              room: {
                level: "ground",
                outline,
                edges: [null, "party", null, null],
                ceiling: "roof",
              },
            },
            roofs: { roof: { kind: "flat.lead", outline, eaves: "eaves" } },
            openings: {
              door: {
                on: "room",
                edge: 0,
                at: 2.4,
                width: 0.9,
                height: 2,
                kind: "door.plank",
                entrance: true,
              },
            },
          },
        },
      };
      expectFarFaces(
        layOut(modelOf(file), "full"),
        (feature) => feature === "room:1",
        (normal, corners) =>
          normal[0] > 0.5 && corners.every((c) => c[0] > 5.4),
      );
    });
  });

  test("leaves out the ground where masonry's top is at ground level", () => {
    // Where the yard wall meets the back wall, the junction's fill below ground level reaches up to
    // it beside the yard wall, from x 5.95 to 6 and y 8.75 to 9.
    const p: [number, number] = [5.975, 8.875];
    const holds = ([a, b, c]: [Vec3, Vec3, Vec3]) => {
      const side = (u: Vec3, v: Vec3) =>
        (v[0] - u[0]) * (p[1] - u[1]) - (v[1] - u[1]) * (p[0] - u[0]);
      const s = [side(a, b), side(b, c), side(c, a)];
      return s.every((x) => x >= 0) || s.every((x) => x <= 0);
    };
    const at = (part: string) =>
      area(
        houseLayout,
        (piece, normal, corners) =>
          piece.part === part &&
          facing(normal, [0, 0, 1]) &&
          corners.every((c) => near(c[2], 0)) &&
          holds(corners),
      );
    expect(at("ground")).toBe(0);
    expect(at("wall")).toBeGreaterThan(0);
  });

  test("lays the shell's texture coordinates out in metres", () => {
    const ground = houseLayout.pieces.find((p) => p.part === "ground") as Piece;
    const buffer = houseLayout.buffers[ground.material] as MeshData;
    const v = buffer.indices[ground.start] as number;
    expect(buffer.uvs[2 * v]).toBeCloseTo(buffer.positions[3 * v] as number, 5);
    expect(buffer.uvs[2 * v + 1]).toBeCloseTo(
      buffer.positions[3 * v + 1] as number,
      5,
    );
  });
});

test.each([
  ["a floor at the same height", 3, 3, 3.6 ** 2],
  ["a floor above it", 3, 3.2, 0],
  ["a sunken area in the ground floor", -0.3, 0, 2 ** 2],
  ["a door threshold at ground level", 0, 0, 1 * 0.4],
] as const)(
  "a ceiling exposed by a window beneath %s",
  (_, top, upper, covered) => {
    const outline = { rect: [0, 0, 8, 8] };
    const cellar = upper === 0;
    const file = range(
      {},
      {
        levels: { lower: cellar ? -3 : 0, upper },
        spaces: {
          hall: { level: "lower", outline, ceiling: { kind: "flat", top } },
          store: {
            level: "upper",
            outline: { rect: [2, 2, 4, 4] },
            ceiling: { kind: "flat", top: cellar ? 3 : 6 },
            ...(top < 0 && {
              areas: { basin: { outline: { rect: [3, 3, 2, 2] }, rise: top } },
            }),
          },
        },
        openings: {
          door: {
            on: cellar ? "store" : "hall",
            edge: 2,
            at: cellar ? 2 : 4,
            width: 1,
            height: 2,
            kind: "door",
            entrance: true,
          },
          window: {
            on: "hall",
            edge: 0,
            at: 4,
            width: 1,
            height: cellar ? 1.2 : 2.1,
            sill: cellar ? -1 : 1,
          },
        },
        roofs: { roof: { kind: "flat", outline, eaves: cellar ? 3.3 : 6.3 } },
      },
    );
    const model = modelOf(file);
    const layout = checkedLayout(model, "full");
    const built = buildLayout(layout, plain);
    expect(overlappingFaces(built)).toEqual([]);
    const ceiling = 7.6 ** 2;
    for (const drawing of [layout, built]) {
      const face = (z: number) =>
        area(
          drawing,
          (piece, normal) =>
            piece.feature === "hall" &&
            piece.part === "ceiling" &&
            normal[2] === z,
        );
      expect(face(-1)).toBeCloseTo(ceiling, 4);
      expect(face(1)).toBeCloseTo(ceiling - covered, 4);
      if (!cellar)
        expect(
          area(drawing, (p) => p.feature === "store" && p.part === "floor"),
        ).toBeCloseTo(3.6 ** 2, 4);
    }
    const visited = partialLayout(model, "full", (region) => {
      region.height *= 1000;
    });
    expect(visited.layout.buffers).toEqual(layout.buffers);
  },
);

describe("the house's placements", () => {
  test("place the front door on the wall's front face at the middle of its sill", () => {
    const door = placement<OpeningPlacement>(houseLayout, "front-door");
    expect(door).toMatchObject({
      group: "opening",
      kind: "door",
      variant: "plank",
      seed: seedOf("front-door"),
      frame: { origin: [2.25, 0, 0.2], rotation: 0 },
      dimensions: { width: 0.9, height: 2, leaves: 1 },
      bounds: { min: [-0.45, 0, 0], max: [0.45, 0.5, 2] },
      side: "outside",
      back: "inside",
    });
    expect(door.hole).toMatchObject({
      head: "flat",
      inset: 0.25,
      depth: 0.5,
      through: true,
    });
  });

  test("turn a recess to face its room and give it no back", () => {
    const fireplace = placement<OpeningPlacement>(
      houseLayout,
      "kitchen-fireplace",
    );
    expect(fireplace.frame).toEqual({ origin: [5.5, 7, 0.2], rotation: 270 });
    expect(fireplace.hole.through).toBe(false);
    expect(fireplace.hole.back).toBeUndefined();
    expect(fireplace.back).toBeUndefined();
  });

  test("set a fixture on the roof at the roof's surface", () => {
    const chimney = placement(houseLayout, "chimney-stack");
    expect(chimney.frame.origin[2]).toBeCloseTo(5.7, 6);
    expect(chimney.side).toBe("outside");
  });

  test("give each floor the stairwell cuts a railing, with the shaft on the right of its runs", () => {
    const railings = houseLayout.placements.filter(
      (p): p is RailingPlacement => p.group === "construction",
    );
    expect(railings).toHaveLength(2);
    const shaft = [...houseModel.buildings.values()]
      .flatMap((b) => [...b.shafts.values()])
      .find((s) => s.id === "stairwell");
    const xs = shaft?.outline.edges.map((e) => e.start[0]) ?? [];
    const ys = shaft?.outline.edges.map((e) => e.start[1]) ?? [];
    const inShaft = (x: number, y: number) =>
      x > Math.min(...xs) &&
      x < Math.max(...xs) &&
      y > Math.min(...ys) &&
      y < Math.max(...ys);
    for (const railing of railings) {
      for (const run of railing.runs) {
        for (let i = 0; i + 1 < run.foot.length; i++) {
          const a = run.foot[i] as Vec3;
          const b = run.foot[i + 1] as Vec3;
          const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const right = [(b[1] - a[1]) / length, -(b[0] - a[0]) / length] as [
            number,
            number,
          ];
          const x = (a[0] + b[0]) / 2 + right[0] * 0.1;
          const y = (a[1] + b[1]) / 2 + right[1] * 0.1;
          expect(inShaft(x, y)).toBe(true);
        }
      }
    }
  });

  test("hold every kind the house uses", () => {
    const groups = new Set(
      houseLayout.placements.map((p) => `${p.group} ${p.kind}`),
    );
    expect([...groups].sort()).toEqual([
      "ceiling flat",
      "construction railing",
      "fixture bed",
      "fixture cask",
      "fixture chimney",
      "fixture fire",
      "fixture table",
      "fixture well",
      "opening door",
      "opening fireplace",
      "opening window",
      "roof pitched",
      "stair flight",
    ]);
  });

  test("cover the roof's outline with its facets", () => {
    const roof = placement(houseLayout, "house-roof");
    if (
      roof.group !== "roof" ||
      roof.kind === "dormer" ||
      roof.kind === "parapet"
    ) {
      throw new Error("not a roof");
    }
    const planArea = (points: readonly (readonly number[])[]) => {
      let sum = 0;
      points.forEach((p, i) => {
        const q = points[(i + 1) % points.length] as number[];
        sum +=
          (p[0] as number) * (q[1] as number) -
          (q[0] as number) * (p[1] as number);
      });
      return sum / 2;
    };
    const covered = roof.facets.reduce((sum, f) => sum + planArea(f.points), 0);
    expect(covered).toBeCloseTo(planArea(roof.outline), 6);
    expect(roof.facets.flatMap((f) => f.edges)).toContain("ridge");
  });
});

describe("seeds", () => {
  test("are the 32-bit FNV-1a hash of the feature", () => {
    expect(seedOf("")).toBe(0x811c9dc5);
    expect(seedOf("a")).toBe(0xe40c292c);
  });
});

describe("building the house with the plain look", () => {
  const model = build(houseModel, plain, "full");

  test("misses no kind and keeps every triangle in exactly one piece", () => {
    expect(model.missing).toEqual([]);
    expect(checkPieces(model)).toEqual([]);
    for (const buffer of Object.values(model.buffers)) {
      expect(checkMesh(buffer)).toEqual([]);
    }
    expect(Object.keys(model.materials).sort()).toEqual(
      Object.keys(model.buffers).sort(),
    );
  });

  test("writes a binary glTF file that the Khronos validator accepts", async () => {
    const bytes = await writeGltf(model, {});
    await expectGolden(
      bytes,
      "house",
      "9efd579fe2cb3f9d1f7135b45cf6f10c2186eb85061a0f30123fa13e8c5c7e7b",
    );
    const report = await validateBytes(bytes, { format: "glb", maxIssues: 0 });
    expect(report.issues.numErrors).toBe(0);
    expect(report.issues.numWarnings).toBe(0);
  });
});

describe("building with a look that lacks kinds and materials", () => {
  const bare: Look = {
    interface: 1,
    name: "Bare",
    materials: {
      masonry: { colour: [0.5, 0.5, 0.5] },
      earth: { colour: [0.3, 0.2, 0.1] },
    },
    kinds: {},
  };
  const model = buildLayout(houseLayout, bare);

  test("makes a fallback for each placement and reports its kind as missing", () => {
    expect(model.missing).toContainEqual({
      feature: "front-door",
      kind: "door.plank",
      reason: { type: "absent" },
    });
    expect(model.missing).toContainEqual({
      feature: "hall:0",
      kind: "masonry.brick",
      reason: { type: "absent" },
    });
    const fallbacks = model.pieces.filter((p) => p.fallback);
    expect(fallbacks.some((p) => p.feature === "house-roof")).toBe(true);
    expect(fallbacks.every((p) => p.material === "masonry")).toBe(true);
    expect(checkPieces(model)).toEqual([]);
    for (const buffer of Object.values(model.buffers)) {
      expect(checkMesh(buffer)).toEqual([]);
    }
  });

  test("makes nothing in place of a variant of a flat ceiling", () => {
    expect(
      model.pieces.some(
        (p) => p.feature === "hall" && p.part === "ceiling" && p.fallback,
      ),
    ).toBe(false);
  });

  test("gives the shell masonry and earth where the look has no construction or surface", () => {
    expect(Object.keys(model.buffers).sort()).toEqual(["earth", "masonry"]);
  });

  test("uses the preferred material for blocks and keeps the roof and shell fallbacks", () => {
    const model = buildLayout(houseLayout, { ...bare, fallback: "earth" });
    expect(
      model.pieces
        .filter((piece) => piece.fallback && piece.feature === "front-door")
        .map((piece) => piece.material),
    ).toEqual(["earth", "earth"]);
    expect(
      model.pieces.find((piece) => piece.feature === "house-roof")?.material,
    ).toBe("masonry");
    expect(
      model.pieces.find(
        (piece) => piece.feature === "hall:0" && piece.part === "wall",
      )?.material,
    ).toBe("masonry");
  });
});

describe("a look's kind that fails", () => {
  test("falls back when the thrown value cannot be converted to a string", () => {
    const look: Look = {
      ...plain,
      kinds: {
        ...plain.kinds,
        fixture: {
          ...plain.kinds.fixture,
          well: {
            make() {
              throw Object.create(null);
            },
          },
        },
      },
    };
    const model = buildLayout(houseLayout, look);
    expect(model.missing).toContainEqual({
      feature: "yard-well",
      kind: "well",
      reason: { type: "threw", message: "could not read the thrown value" },
    });
    expect(
      model.pieces.some((p) => p.feature === "yard-well" && p.fallback),
    ).toBe(true);
  });

  test.each(["positions", "normals", "uvs", "colours"] as const)(
    "falls back when %s would overflow float32",
    (attribute) => {
      const look: Look = {
        ...plain,
        kinds: {
          ...plain.kinds,
          fixture: {
            ...plain.kinds.fixture,
            table: {
              make(_, __, buffers) {
                const buffer = buffers.masonry;
                if (buffer === undefined) throw new Error("Expected masonry");
                buffer.poly(
                  [
                    [0, 0, 0],
                    [1, 0, 0],
                    [0, 1, 0],
                  ],
                  () => [0, 0],
                  [1, 1, 1],
                );
                buffer[attribute][0] = 1e40;
              },
            },
          },
        },
      };
      const model = buildLayout(houseLayout, look);
      expect(model.missing).toContainEqual({
        feature: "kitchen-table",
        kind: "table",
        reason: {
          type: "invalid",
          message: expect.stringMatching(
            new RegExp(`${attribute} .*outside float32 range`),
          ),
        },
      });
      expect(
        model.pieces.some((p) => p.feature === "kitchen-table" && p.fallback),
      ).toBe(true);
    },
  );

  test("is replaced by the fallback", () => {
    const look: Look = {
      ...plain,
      kinds: {
        ...plain.kinds,
        fixture: {
          ...plain.kinds.fixture,
          well: {
            make() {
              throw new Error("broken");
            },
          },
          table: {
            make(_, context) {
              context.outside.masonry?.indices.push(0, 1, 2);
            },
          },
        },
      },
    };
    const model = buildLayout(houseLayout, look);
    expect(model.missing).toEqual([
      {
        feature: "yard-well",
        kind: "well",
        reason: { type: "threw", message: "broken" },
      },
      {
        feature: "kitchen-table",
        kind: "table",
        reason: {
          type: "invalid",
          message: expect.stringContaining("not the number of a vertex"),
        },
      },
    ]);
  });
});

describe("the Roman podium temple", () => {
  const model = modelOf(temple);

  test("eight columns carry the porch and the vault ends in masonry above the springing", () => {
    const { layout, unbuilt } = partialLayout(model, "full");
    expect(unbuilt).toEqual([]);
    const columns = layout.placements.filter(
      (p) => p.group === "support" && p.kind === "column",
    );
    expect(columns).toHaveLength(8);
    expect(
      columns
        .filter((p) => p.frame.origin[1] === 8)
        .map((p) => p.frame.origin[0])
        .sort((a, b) => a - b),
    ).toEqual([2, 4.4, 7.6, 10]);
    const full = buildLayout(layout, plain);
    expect(full.missing).toEqual([]);
    const faces = full.pieces.flatMap((p) => trianglesOf(full.buffers, p));
    expect(
      faces.some(
        ({ corners, normal }) =>
          normal[1] > 0.99 &&
          corners.every(([, y]) => y === 17) &&
          inRing(
            [6, 2],
            corners.map(([x, , z]) => [x, z]),
          ),
      ),
    ).toBe(true);
  });

  test("the porch corners stand clear and both exterior drawings retain the approach", () => {
    const { near, mid } = buildExteriors(model, plain);
    for (const [drawing, budget, materials] of [
      [near, 6000, 12],
      [mid, 400, 8],
    ] as const) {
      const features = new Set(drawing.pieces.map((p) => p.feature));
      for (const name of [
        "west-steps",
        "east-steps",
        "west-gate",
        "east-gate",
        "street-altar",
        "porch-steps",
        "cella-door",
        "vault-door",
        "temple-roof",
      ])
        expect(features.has(name), name).toBe(true);
      expect(features.has("cult-shrine")).toBe(false);
      const faces = drawing.pieces
        .filter((p) => p.part === "wall" || p.part === "reveal")
        .flatMap((p) => trianglesOf(drawing.buffers, p));
      for (const x of [2, 10]) {
        expect(
          faces.some(
            ({ corners }) =>
              corners.every(([, y]) => Math.abs(y - 7.6) < 0.001) &&
              inRing(
                [x, 5],
                corners.map(([u, , z]) => [u, z]),
              ),
          ),
        ).toBe(false);
        for (const z of [2.4, 9]) {
          const cover = faces.filter(
            ({ corners }) =>
              corners.every((q) => Math.abs(q[2] - z) < 0.001) &&
              inRing(
                [x + 0.13, 8.05],
                corners.map(([u, v]) => [u, v]),
              ),
          );
          expect(cover).toHaveLength(1);
        }
      }
      expect(
        drawing.pieces.reduce((sum, p) => sum + p.count / 3, 0),
      ).toBeLessThanOrEqual(budget);
      expect(Object.keys(drawing.buffers).length).toBeLessThanOrEqual(
        materials,
      );
    }
  });
});

describe("the priory", () => {
  const model = modelOf(priory);

  test("two arcades that meet without a corner wall share one column", () => {
    const file = structuredClone(priory);
    const { spaces } = file.buildings.monastery;
    for (const walk of [
      spaces["north-walk"],
      spaces["east-walk"],
      spaces["south-walk"],
      spaces["west-walk"],
    ]) {
      // Run the arcade all the way to both corners.
      walk.outline.points.splice(3, 2);
      walk.edges.splice(4, 1);
      walk.edges.splice(2, 1);
    }
    const { layout, unbuilt } = partialLayout(modelOf(file), "full");
    expect(unbuilt).toEqual([]);
    const columns = layout.placements.filter(
      (p) => p.group === "support" && p.feature.includes("-walk:"),
    );
    expect(columns).toHaveLength(8);
    expect(new Set(columns.map((p) => p.frame.origin.join())).size).toBe(8);
  });

  test("the cloister walks and gate passage are outside, the chamber above is inside", () => {
    const { layout, unbuilt } = partialLayout(model, "full");
    expect(unbuilt).toEqual([]);
    expect(buildLayout(layout, plain).missing).toEqual([]);
    const columns = layout.placements.filter(
      (p) => p.group === "support" && p.feature.includes("-walk:"),
    );
    expect(columns).toHaveLength(4);
    for (const name of [
      "east-walk",
      "west-walk",
      "north-walk",
      "south-walk",
      "gate-passage",
      "gate-chamber",
    ]) {
      const floors = layout.pieces.filter(
        (p) => p.feature === name && p.part === "floor",
      );
      expect(floors.length, name).toBeGreaterThan(0);
      for (const p of floors)
        expect(p.side, name).toBe(
          name === "gate-chamber" ? "inside" : "outside",
        );
    }
  });

  const exteriors = exteriorSteps(() => model);
  testExteriorLayouts(exteriors);

  test("both exterior drawings retain the open bays and exclude the furniture", () => {
    const { near, mid } = exteriors.pair();
    for (const [drawing, budget, materials] of [
      [near, 13000, 16],
      [mid, 800, 10],
    ] as const) {
      const bays = new Set(
        drawing.pieces
          .filter((p) => p.part === "reveal" && p.feature.includes(":bay-"))
          .map((p) => p.feature),
      );
      expect(bays.size).toBe(9);
      // Look east through the gate and across the two east walk bays.
      // Each sightline must reach the wall on the far side of the passage.
      const triangles = drawing.pieces.flatMap((p) =>
        trianglesOf(drawing.buffers, p),
      );
      for (const [y, from, to] of [
        [18, 0, 18.6],
        [29, 32, 39.6],
        [32, 32, 39.6],
      ] as const) {
        const hits = triangles.filter(
          ({ corners }) =>
            inRing(
              [y, 1.6],
              corners.map(([, v, z]) => [v, z]),
            ) && corners.every(([x]) => x >= from),
        );
        expect(
          hits.some(({ corners }) =>
            corners.every(([x]) => Math.abs(x - to) < 0.001),
          ),
        ).toBe(true);
        expect(
          hits.some(({ corners }) => corners.every(([x]) => x < to - 0.001)),
        ).toBe(false);
      }
      const features = new Set(drawing.pieces.map((p) => p.feature));
      for (const name of [
        "cloister-well",
        "crossing-belfry",
        "chapter-door",
        "gate-passage",
        "prior-stack",
        "church-roof",
        "gate-roof",
      ])
        expect(features.has(name), name).toBe(true);
      for (const name of [
        "high-altar",
        "prior-bed",
        "high-table",
        "dormitory-stair",
        "gate-ladder",
      ])
        expect(features.has(name), name).toBe(false);
      expect(
        drawing.pieces.reduce((n, p) => n + p.count / 3, 0),
      ).toBeLessThanOrEqual(budget);
      expect(Object.keys(drawing.buffers).length).toBeLessThanOrEqual(
        materials,
      );
    }
  });
});

describe("the parish church", () => {
  const churchModel = modelOf(church);

  const { layout, unbuilt } = layOutAsFarAsBuilt(churchModel, "full");

  test("builds the whole church at full detail", () => {
    expect(unbuilt).toEqual([]);
  });

  test("keeps the whole churchyard within both exterior budgets", async () => {
    const { near, mid } = buildExteriors(churchModel, plain);
    const openings = layout.placements.filter(
      (p): p is OpeningPlacement =>
        p.group === "opening" && p.side === "outside",
    );
    expect(openings).toHaveLength(30);
    for (const [drawing, triangles, materials] of [
      [near, 6000, 12],
      [mid, 400, 8],
    ] as const) {
      expect(
        drawing.pieces.reduce((n, p) => n + p.count / 3, 0),
      ).toBeLessThanOrEqual(triangles);
      expect(Object.keys(drawing.buffers).length).toBeLessThanOrEqual(
        materials,
      );
      expect(drawing.pieces.every((p) => p.side === "outside")).toBe(true);
      expect(drawing.pieces.filter((p) => p.part === "support")).toHaveLength(
        17,
      );
      expect(checkPieces(drawing)).toEqual([]);
      // A horizontal sightline just above each aisle roof crosses the
      // exposed mitre where the sloping wall meets the nave.
      const walls = drawing.pieces
        .filter((p) => p.part === "wall")
        .flatMap((p) => trianglesOf(drawing.buffers, p));
      for (const [x, side] of [
        [11.4, -1],
        [11.4, 1],
        [29.1, 1],
      ] as const) {
        expect(
          walls.some(
            ({ corners, normal }) =>
              normal[1] * side > 0 &&
              corners.every(([, y]) => (y - 18.8) * side > 0) &&
              inRing(
                [x, 8.91],
                corners.map(([u, , z]) => [u, z]),
              ),
          ),
        ).toBe(true);
      }
      const features = new Set(drawing.pieces.map((p) => p.feature));
      for (const f of [
        "churchyard-wall",
        "churchyard",
        "gate-path",
        "churchyard-cross",
        "west-buttress-south",
        "west-buttress-north",
        "spire-cross",
        "belfry-string",
        "stair-turret",
        "turret-cap",
        "main-roof",
        "tower-spire",
        ...openings.map((p) => p.feature),
      ])
        expect(features.has(f), f).toBe(true);
      for (const f of ["high-altar", "bell", "tower-newel", "belfry-hatch"])
        expect(features.has(f), f).toBe(false);
      const glb = await writeGltf(drawing, {});
      const validation = await validateBytes(glb);
      expect(validation.issues.numErrors).toBe(0);
    }
    const backed = openings.filter(
      (p) => p.kind === "window" || p.kind === "louvre",
    );
    const caps = near.pieces.filter((p) => p.part === "cap");
    expect(caps).toHaveLength(backed.length);
    for (const p of backed) {
      const cap = caps.find((c) => c.feature === p.feature);
      if (!cap || !p.hole.back) throw new Error(p.feature);
      expect(cap.count / 3).toBe(p.hole.back.length - 2);
      const angle = (p.frame.rotation * Math.PI) / 180;
      const [ox, oy] = p.frame.origin;
      for (const { corners } of trianglesOf(near.buffers, cap))
        for (const [x, y] of corners)
          expect(
            (y - oy) * Math.cos(angle) - (x - ox) * Math.sin(angle),
          ).toBeCloseTo(p.hole.depth, 4);
    }
    expect(
      mid.pieces.some(
        (p) => p.part === "reveal" && p.feature !== "churchyard-gate",
      ),
    ).toBe(false);
    expect(
      Object.values(mid.materials).every((m) => (m.opacity ?? 1) === 1),
    ).toBe(true);
  });

  test("reports a missing exterior fitting by level and identifier", () => {
    const look: Look = {
      ...plain,
      kinds: {
        ...plain.kinds,
        fixture: {
          ...plain.kinds.fixture,
          "finial.cross": {
            make(p, context, buffers) {
              if (context.lod === "full")
                plain.kinds.fixture?.finial?.make(p, context, buffers);
            },
          },
        },
      },
    };
    expect(() => buildExteriors(churchModel, look)).toThrow(
      "Missing mid exterior fixture spire-cross",
    );
  });

  test("cuts the eight bays and clerestory windows through both faces", () => {
    const holes = layout.wallFaces.flatMap((f) => f.face.holes);
    const openings = layout.placements.filter(
      (p) => p.group === "arcade" || p.feature.startsWith("clerestory-"),
    );
    expect(openings).toHaveLength(16);
    const features = new Set(openings.map((p) => p.feature));
    expect(
      shellGaps(layout, undefined, (e) => features.has(e.feature)),
    ).toEqual([]);
    for (const p of openings) {
      const cuts = holes.filter((h) => h.feature === p.feature);
      expect(cuts.map((h) => h.front).sort(), p.feature).toEqual([false, true]);
      expect(
        layout.pieces.some(
          (piece) =>
            piece.feature === p.feature &&
            piece.part === "reveal" &&
            piece.material === "construction:masonry.ashlar" &&
            piece.wallPart === (p.group === "arcade" ? "soffit" : "head"),
        ),
        p.feature,
      ).toBe(true);
    }
  });
  let built: ReturnType<typeof buildLayout> | undefined;
  const fullModel = () => (built ??= buildLayout(layout, plain));

  test("the aisle vault rises over the centre of each arcade bay", () => {
    const aisle = placement(layout, "south-aisle");
    if (aisle.group !== "ceiling" || aisle.kind !== "rib")
      throw new Error("Expected a rib vault");
    const mesh = fullModel();
    const rim = mesh.pieces
      .filter((p) => p.feature === aisle.feature && p.part === "ceiling")
      .flatMap((p) => trianglesOf(mesh.buffers, p).flatMap((t) => t.corners))
      .filter(([, y]) => Math.abs(y - 15.425) < 1e-4);
    for (const x of [13.55, 17.9, 22.5, 26.825]) {
      expect(
        rim.some(
          ([u, , z]) => Math.abs(u - x) < 1e-4 && Math.abs(z - 6.45) < 1e-4,
        ),
      ).toBe(true);
    }
  });

  test("makes valid meshes", () => {
    expect(unbuilt.map((u) => u.feature)).not.toContain("stair-turret");
    expect(layout.pieces.some((p) => p.feature === "stair-turret")).toBe(true);
    expect(checkPieces(layout)).toEqual([]);
    for (const buffer of Object.values(layout.buffers)) {
      expect(checkMesh(buffer)).toEqual([]);
    }
  });

  testLayout("the church", churchModel, "reduced");
  for (const lod of ["full", "reduced"] as const) {
    test(`closes the turret and stair linings at ${lod} detail`, () => {
      const model =
        lod === "full"
          ? fullModel()
          : buildLayout(checkedPartialLayout(churchModel, lod).layout, plain);
      for (const feature of ["stair-door-foot", "stair-door-head"]) {
        const lining = model.pieces.filter(
          (p) => p.feature === feature && p.part === "reveal",
        );
        expect(lining.length).toBeGreaterThan(0);
        expect(lining.every((p) => p.side === "inside")).toBe(true);
      }
      expect(
        shellGaps(
          model,
          undefined,
          ({ feature }) =>
            feature === "stair-turret" ||
            feature === "tower-stair" ||
            feature.startsWith("stair-door-"),
        ),
      ).toEqual([]);
    });
  }

  test("builds with the plain look and preserves the GLB", async () => {
    const model = fullModel();
    expect(model.missing).toEqual([]);
    expect(checkPieces(model)).toEqual([]);
    const bytes = await writeGltf(model, {});
    await expectGolden(bytes, "church", churchDigest);
  });

  for (const name of ["sin", "cos", "tan", "atan2", "hypot"] as const) {
    for (const error of [-Number.EPSILON, Number.EPSILON]) {
      test(`preserves the GLB with ${name} perturbed by ${error}`, async () => {
        const original = Math[name] as (...values: number[]) => number;
        let perturbed: ReturnType<typeof writeGltf>;
        try {
          Math[name] = (...values: number[]) =>
            original(...values) * (1 + error);
          const parsed = parseBuilding(church);
          if (!parsed.ok) throw new Error("The church did not parse");
          const resolved = resolveFile(parsed.file);
          if (!resolved.ok) throw new Error("The church did not resolve");
          const { layout } = partialLayout(resolved.building, "full");
          perturbed = writeGltf(buildLayout(layout, plain), {});
        } finally {
          Math[name] = original;
        }
        await expectGolden(await perturbed, "church", churchDigest);
      });
    }
  }

  test("encloses the nave, reached only through its doors", () => {
    const nave = placement(layout, "nave");
    expect(nave.side).toBe("inside");
  });

  test("places the arcades' bays, supports and responds", () => {
    const bay = placement(layout, "nave:0:bay-1");
    expect(bay).toMatchObject({
      group: "arcade",
      kind: "arcade",
      frame: { rotation: 0 },
      side: "inside",
      back: "inside",
    });
    expect(placement(layout, "nave:0:line-1")).toMatchObject({
      group: "support",
      kind: "column",
    });
    expect(placement(layout, "nave:0:line-0")).toMatchObject({
      group: "support",
      kind: "pilaster",
      variant: "respond",
    });
  });

  test("runs a course round the tower with the wall on its left", () => {
    const course = placement<CoursePlacement>(layout, "belfry-string");
    const [run] = course.runs;
    let sum = 0;
    (run as Vec3[]).forEach((p, i, all) => {
      const q = all[(i + 1) % all.length] as Vec3;
      sum += p[0] * q[1] - q[0] * p[1];
    });
    expect(sum).toBeGreaterThan(0);
  });
});
