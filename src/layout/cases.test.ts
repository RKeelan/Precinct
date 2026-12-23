import { describe, expect, test } from "bun:test";
import { isError } from "../findings.ts";
import { drawPlans } from "../plan/index.ts";
import { parseBuilding } from "../format/parse.ts";
import { layoutOf } from "../bodies/derive.ts";
import { checkBuilding } from "../check.ts";
import type {
  Layout,
  LayoutPiece,
  Look,
  Piece,
  RailingPlacement,
  Vec3,
} from "../look.ts";
import plain from "../looks/plain/index.ts";
import { checkMesh, checkPieces } from "../mesh/data.ts";
import { describeOverlaps, overlappingFaces } from "./test-overlaps.ts";
import { resolve } from "./test-order.ts";
import type { BuildingModel } from "../model/types.ts";
import { deriveWalls } from "../walls/derive.ts";
import { fileWith } from "../walls/test-walls.ts";
import { buildLayout } from "./build.ts";
import { layOutAsFarAsBuilt as makeLayout, UnbuiltError } from "./index.ts";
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
import {
  mismatchedEdges,
  type OpenEdge,
  shellGaps,
  trianglesOf,
} from "./test-closure.ts";
import { coplanarOverlap } from "./test-intersections.ts";
import { crossesMasonry, penetrationCells } from "./roof-geometry.ts";
import { View } from "../plan/index.ts";
import { checkMassIsolation, checkRoofMasonry } from "./test-masonry.ts";

function modelOf(json: unknown): BuildingModel {
  const parsed = parseBuilding(json);
  if (!parsed.ok) throw new Error("the building does not parse");
  const resolved = resolve(parsed.file);
  if (!resolved.ok) {
    throw new Error(
      resolved.findings
        .map(({ path, message }) => `${path}: ${message}`)
        .join("\n"),
    );
  }
  return resolved.building;
}

const plot = (size: number) => ({
  outline: { rect: [0, 0, size, size] },
  surface: "earth",
  frontage: [0],
  levels: { street: 0 },
});

/**
 * A hall and a store under a pitched roof, with a raised dais in the hall, a window splayed on the
 * inside, and a hatch through the store's ceiling with a railing round it.
 */
function hallAndStore(hall: Record<string, unknown>) {
  return {
    version: 1,
    id: "hall-and-store",
    plot: plot(20),
    defaults: { surface: "timber" },
    types: {
      walls: {
        thick: { construction: "masonry.rubble", thickness: 1.0 },
        thin: { construction: "timber-frame", thickness: 0.05 },
      },
    },
    buildings: {
      b: {
        origin: [2, 2],
        levels: { ground: 0, first: 3, eaves: 6 },
        defaults: { wall: "thick", partition: "thin" },
        spaces: {
          hall: {
            level: "ground",
            outline: { rect: [0, 0, 6, 5] },
            ceiling: { kind: "flat", top: { level: "first", offset: -0.3 } },
            areas: {
              dais: {
                outline: { rect: [3, 3, 3, 2] },
                rise: 0.4,
                surface: "stone",
              },
            },
            ...hall,
          },
          store: {
            level: "ground",
            outline: { rect: [6, 0, 3, 5] },
            ceiling: { kind: "flat", top: { level: "first", offset: -0.3 } },
          },
          loft: {
            level: "first",
            outline: { rect: [0, 0, 9, 5] },
            ceiling: "roof",
          },
        },
        openings: {
          door: {
            on: "hall",
            edge: 0,
            at: 1,
            width: 0.8,
            height: 2,
            kind: "door",
            entrance: true,
          },
          win: {
            on: "hall",
            edge: 0,
            at: 3.5,
            width: 0.6,
            height: 1.2,
            kind: "window",
            sill: { level: "ground", offset: 1 },
            back: { width: 1.4, height: 1.8, drop: 0.3 },
          },
          inner: {
            on: "store",
            edge: 3,
            at: 3.5,
            width: 0.8,
            height: 2,
            kind: "door",
          },
        },
        roofs: {
          r: {
            kind: "pitched",
            outline: { rect: [0, 0, 9, 5] },
            eaves: "eaves",
            slopes: [45, null, 45, null],
          },
        },
        shafts: {
          hatch: {
            outline: { rect: [7, 1, 1, 1] },
            from: "ground",
            to: "first",
            barrier: { construction: "railing", height: 0.9 },
          },
        },
      },
    },
  };
}

/** A shop with a room over it that juts out over the street. */
const jettied = {
  version: 1,
  id: "jettied",
  plot: plot(30),
  types: {
    walls: { w: { construction: "timber-frame", thickness: 0.3 } },
  },
  buildings: {
    b: {
      origin: [5, 5],
      levels: { ground: 0, first: 3, eaves: 5.5 },
      defaults: { wall: "w" },
      spaces: {
        shop: {
          level: "ground",
          surface: "earth",
          outline: { rect: [0, 1, 6, 5] },
          ceiling: { kind: "flat", top: { level: "first", offset: -0.3 } },
        },
        room: {
          level: "first",
          outline: { rect: [0, 0, 6, 6] },
          ceiling: { kind: "flat", top: { level: "eaves", offset: -0.3 } },
        },
      },
      openings: {
        d: {
          on: "shop",
          edge: 0,
          at: 3,
          width: 1,
          height: 2,
          kind: "door",
          entrance: true,
        },
      },
      roofs: { r: { kind: "flat", over: "room", eaves: "eaves" } },
    },
  },
};

/**
 * A room over a cellar under a flat roof, on a plot with the given outline, with any walls of the
 * plot's, any more of the cellar's and the room's entries, and any more spaces and roofs.
 */
function overCellar(
  outline: unknown,
  origin: [number, number],
  more: {
    walls?: Record<string, unknown>;
    cellar?: Record<string, unknown>;
    room?: Record<string, unknown>;
    spaces?: Record<string, unknown>;
    roofs?: Record<string, unknown>;
    masses?: Record<string, unknown>;
  } = {},
) {
  return {
    version: 1,
    id: "over-cellar",
    plot: { ...plot(12), outline, walls: more.walls },
    types: {
      walls: {
        w: { construction: "masonry.rubble", thickness: 0.5 },
        "frame-3": { construction: "timber-frame", thickness: 0.03 },
        "frame-5": { construction: "timber-frame", thickness: 0.05 },
        thick: { construction: "masonry.rubble", thickness: 0.8 },
      },
    },
    buildings: {
      b: {
        origin,
        levels: { cellar: -2.5, ground: 0, eaves: 3 },
        defaults: { wall: "w" },
        spaces: {
          cellar: {
            level: "cellar",
            surface: "earth",
            outline: { rect: [0, 0, 5, 4] },
            ceiling: { kind: "flat", top: { level: "ground", offset: -0.3 } },
            ...more.cellar,
          },
          room: {
            level: "ground",
            outline: { rect: [0, 0, 5, 4] },
            ceiling: { kind: "flat", top: { level: "eaves", offset: -0.3 } },
            ...more.room,
          },
          ...more.spaces,
        },
        openings: {
          d: {
            on: "room",
            edge: 0,
            at: 2.5,
            width: 1,
            height: 2,
            kind: "door",
            entrance: true,
          },
        },
        roofs: {
          r: { kind: "flat", over: "room", eaves: "eaves" },
          ...more.roofs,
        },
        masses: more.masses,
      },
    },
  };
}

/** A hut under a hipped roof, with a free-standing yard wall whose gate is open to the sky. */
function hutAndYard(shafts: Record<string, unknown>) {
  return {
    version: 1,
    id: "hut-and-yard",
    plot: {
      ...plot(30),
      walls: {
        "yard-wall": {
          path: [
            [1, 1],
            [12, 1],
          ],
          construction: "masonry.brick",
          thickness: 0.4,
          top: 2,
        },
      },
      openings: {
        gate: {
          on: "yard-wall",
          edge: 0,
          at: 5,
          width: 1.5,
          height: 2,
          kind: "gate",
          entrance: true,
        },
      },
    },
    types: {
      walls: { w: { construction: "masonry.rubble", thickness: 0.6 } },
    },
    buildings: {
      b: {
        origin: [5, 5],
        levels: { ground: 0, eaves: 3 },
        defaults: { wall: "w" },
        spaces: {
          a: {
            level: "ground",
            surface: "earth",
            outline: { rect: [0, 0, 10, 6] },
            ceiling: "roof",
          },
        },
        openings: {
          d: {
            on: "a",
            edge: 0,
            at: 5,
            width: 1,
            height: 2,
            kind: "door",
            entrance: true,
          },
        },
        roofs: {
          r: {
            kind: "pitched",
            outline: { rect: [0, 0, 10, 6] },
            eaves: "eaves",
            slopes: [40, 40, 40, 40],
          },
        },
        shafts,
      },
    },
  };
}

/**
 * Two rooms in a row: `low` under a flat roof 4 metres up, and `high` under a pitched roof. With a
 * `pitch`, the roof of `high` stands higher, and two more rooms adjoin: `next` beside `high`, under
 * a lower slope of that pitch, and `far` at the foot of that slope, under a flat roof 4 metres up.
 */
function besideFlatRoof(
  slopes: readonly (number | null)[],
  side: number,
  end: number,
  pitch?: number,
) {
  const wall = (thickness: number) => ({
    wall: { construction: "masonry", thickness },
  });
  return {
    version: 1,
    id: "gable",
    name: "Gable",
    title: "Gable",
    defaults: {
      wall: { construction: "masonry", thickness: 0.4 },
      surface: "stone",
    },
    plot: { outline: { rect: [0, 0, 30, 24] }, frontage: [0] },
    buildings: {
      range: {
        origin: [6, 8],
        levels: { ground: 0 },
        spaces: {
          low: {
            level: "ground",
            outline: { rect: [0, 0, 5, 4] },
            edges: [wall(side), wall(end), wall(side), wall(side)],
            ceiling: "roof",
          },
          high: {
            level: "ground",
            outline: { rect: [5, 0, 4, 4] },
            ceiling: "roof",
          },
          ...(pitch !== undefined && {
            next: {
              level: "ground",
              outline: { rect: [5, 4, 4, 4] },
              ceiling: "roof",
            },
            far: {
              level: "ground",
              outline: { rect: [9, 4, 3, 4] },
              edges: [wall(side), wall(side), wall(side), wall(end)],
              ceiling: "roof",
            },
          }),
        },
        openings: {
          door: {
            on: "low",
            edge: 3,
            at: 2,
            width: 1,
            height: 2,
            kind: "door",
            entrance: true,
          },
        },
        roofs: {
          flat: { kind: "flat", outline: { rect: [0, 0, 5, 4] }, eaves: 4 },
          shed: {
            kind: "pitched",
            outline: { rect: [5, 0, 4, 4] },
            eaves: pitch === undefined ? 3.2 : 4.5,
            slopes,
          },
          ...(pitch !== undefined && {
            other: {
              kind: "pitched",
              outline: { rect: [5, 4, 4, 4] },
              eaves: 3.2,
              slopes: [null, pitch, null, null],
            },
            end: { kind: "flat", outline: { rect: [9, 4, 3, 4] }, eaves: 4 },
          }),
        },
      },
    },
  };
}

/** A look with no kinds, so that every placement is made by its fallback. */
const bare: Look = {
  interface: 1,
  name: "Bare",
  materials: {
    masonry: { colour: [0.5, 0.5, 0.5] },
    earth: { colour: [0.3, 0.2, 0.1] },
  },
  kinds: {},
};

/** Each triangle of the matching pieces, with its corners and its normal from its winding. */
function faces<P extends Piece>(
  layout: { buffers: Layout["buffers"]; pieces: P[] },
  matches: (piece: P) => boolean,
): { corners: [Vec3, Vec3, Vec3]; normal: Vec3; area: number }[] {
  return trianglesOf(layout.buffers, layout.pieces.filter(matches)).map(
    ({ corners: [a, b, c] }) => {
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as Vec3;
      const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as Vec3;
      const n: Vec3 = [
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0],
      ];
      const length = Math.hypot(...n);
      return {
        corners: [a, b, c],
        normal: [n[0] / length, n[1] / length, n[2] / length],
        area: length / 2,
      };
    },
  );
}

const total = (list: { area: number }[]) =>
  list.reduce((sum, f) => sum + f.area, 0);

/** The gaps in a building's shell, with every placement made by its fallback. */
function unclosed(model: BuildingModel) {
  return shellGaps(buildLayout(layOut(model, "full"), bare));
}

describe("construction bands", () => {
  const materials: Look = {
    ...bare,
    materials: {
      ...bare.materials,
      ashlar: { colour: [0.6, 0.6, 0.6] },
      brick: { colour: [0.7, 0.3, 0.2] },
      oak: { colour: [0.4, 0.3, 0.2] },
      tile: { colour: [0.8, 0.4, 0.3] },
    },
    constructions: {
      masonry: {
        material: "masonry",
        parts: { reveal: "ashlar", sill: "tile", end: "ashlar" },
      },
      "timber-frame": {
        material: "oak",
        parts: { reveal: "oak", top: "tile" },
      },
      "timber-frame.brick": { material: "brick", parts: { head: "tile" } },
    },
  };

  function checked(building: BuildingModel, look = materials) {
    expect(deriveWalls(building).findings).toEqual([]);
    const layout = layOut(building, "full");
    const built = buildLayout(layout, look);
    expect(checkPieces(layout)).toEqual([]);
    expect(checkPieces(built)).toEqual([]);
    for (const mesh of Object.values(built.buffers))
      expect(checkMesh(mesh)).toEqual([]);
    expect(shellGaps(built)).toEqual([]);
    const triangles = trianglesOf(
      built.buffers,
      built.pieces.filter((p) => p.part !== "roof"),
    );
    const keys = triangles.map(({ corners }) =>
      corners
        .map((point) => point.join(","))
        .sort()
        .join("|"),
    );
    expect(new Set(keys).size).toBe(keys.length);
    return { layout, built };
  }

  test("a door and a splayed window have one filling each and linings in both constructions", () => {
    const edge = {
      wall: "thick",
      bands: [{ from: 1.5, construction: "timber-frame.brick" }],
    };
    const file = hallAndStore({ edges: [edge, null, null, null] });
    const b = file.buildings.b;
    const { layout, built } = checked(
      modelOf({
        ...file,
        buildings: {
          b: {
            ...b,
            openings: { ...b.openings, win: { ...b.openings.win, inset: 0.5 } },
          },
        },
      }),
    );
    for (const id of ["door", "win"]) {
      const openings = layout.placements.filter(
        (p) => p.feature === id && p.group === "opening",
      );
      expect(openings).toHaveLength(1);
      expect(openings[0]?.buildingSeed).toBe(seedOf("b"));
      expect(openings[0]?.building).toBe("b");
      expect(openings[0]?.seed).toBe(seedOf(id));
    }
    const lining = (id: string, material: string, side?: Piece["side"]) =>
      total(
        faces(
          built,
          (p) =>
            p.feature === id &&
            p.part === "reveal" &&
            p.material === material &&
            (side === undefined || p.side === side),
        ),
      );
    expect(lining("door", "ashlar")).toBeCloseTo(3, 5);
    expect(lining("door", "brick")).toBeCloseTo(1, 5);
    expect(lining("door", "tile")).toBeCloseTo(1.6, 5);
    expect(lining("win", "ashlar", "outside")).toBeCloseTo(0.5, 5);
    expect(lining("win", "ashlar", "inside")).toBeCloseTo(
      Math.hypot(0.5, 0.4) * 1.3,
      5,
    );
    expect(lining("win", "brick", "outside")).toBeCloseTo(0.7, 5);
    expect(lining("win", "brick", "inside")).toBeCloseTo(
      Math.hypot(0.5, 0.4) * 1.7,
      5,
    );
    expect(lining("win", "tile")).toBeCloseTo(
      2 * (0.3 + Math.hypot(0.5, 0.3)),
      5,
    );
    const wall = (p: LayoutPiece) =>
      p.feature === "hall:0" && p.wallPart === undefined;
    for (const [construction, above] of [
      ["masonry.rubble", false],
      ["timber-frame.brick", true],
    ] as const) {
      const field = faces(
        layout,
        (p) => wall(p) && p.material === `construction:${construction}`,
      );
      expect(total(field)).toBeGreaterThan(0);
      expect(
        field.every(({ corners }) =>
          corners.every((p) => (above ? p[2] >= 1.5 : p[2] <= 1.5)),
        ),
      ).toBe(true);
    }
  });

  test("a head exactly at a change takes the upper construction", () => {
    const edge = {
      wall: "thick",
      bands: [{ from: 2, construction: "timber-frame.brick" }],
    };
    const { built } = checked(
      modelOf(hallAndStore({ edges: [edge, null, null, null] })),
    );
    const head = faces(
      built,
      (p) => p.feature === "door" && p.part === "reveal",
    ).filter((f) => f.normal[2] < -0.99);
    expect(total(head)).toBeCloseTo(0.8, 5);
    expect(
      total(
        faces(
          built,
          (p) =>
            p.feature === "door" &&
            p.part === "reveal" &&
            p.material === "tile",
        ).filter((f) => f.normal[2] < -0.99),
      ),
    ).toBeCloseTo(0.8, 5);
  });

  test("a recess uses the reveal fallback below the change and its own material above it", () => {
    const edge = {
      wall: "thick",
      bands: [{ from: 1.5, construction: "timber-frame.brick" }],
    };
    const file = hallAndStore({ edges: [edge, null, null, null] });
    const b = file.buildings.b;
    const { layout, built } = checked(
      modelOf({
        ...file,
        buildings: {
          b: {
            ...b,
            openings: {
              ...b.openings,
              niche: {
                on: "hall",
                edge: 0,
                at: 5.25,
                width: 0.5,
                height: 1,
                sill: 1,
                face: "inside",
                depth: 0.25,
              },
            },
          },
        },
      }),
    );
    expect(layout.placements.some((p) => p.feature === "niche")).toBe(false);
    const area = (material: string) =>
      total(
        faces(
          built,
          (p) =>
            p.feature === "niche" &&
            p.part === "reveal" &&
            p.material === material,
        ),
      );
    // Each half of the back is 0.25 m². Each pair of half-jambs adds another 0.25 m².
    expect(area("ashlar")).toBeCloseTo(0.5, 5);
    expect(area("brick")).toBeCloseTo(0.5, 5);
    // The sill and the head have explicit overrides in their respective constructions.
    expect(area("tile")).toBeCloseTo(0.25, 5);
    expect(
      faces(built, (p) => p.feature === "niche" && p.side !== "inside"),
    ).toEqual([]);
  });

  test("a timber gable follows the pitched roof above the masonry storey", () => {
    const file = hutAndYard({});
    const b = file.buildings.b;
    const gable = {
      wall: "w",
      bands: [{ from: "eaves", construction: "timber-frame" }],
    };
    const model = modelOf({
      ...file,
      buildings: {
        b: {
          ...b,
          roofs: { r: { ...b.roofs.r, slopes: [45, null, 45, null] } },
          spaces: { a: { ...b.spaces.a, edges: [null, gable, null, null] } },
        },
      },
    });
    const { layout } = checked(model);
    const field = (construction: string) =>
      faces(
        layout,
        (p) =>
          p.feature === "a:1" &&
          p.wallPart === undefined &&
          p.side === "outside" &&
          p.material === `construction:${construction}`,
      ).filter((f) => f.normal[0] > 0.99);
    // The corner fill on one end extends this wall's outside face by half the wall thickness.
    expect(total(field("masonry.rubble"))).toBeCloseTo(6.3 * 3, 5);
    expect(total(field("timber-frame"))).toBeCloseTo(9, 5);
  });

  test("a change along a straight run leaves its bodies and junction geometry intact", () => {
    const file = hutAndYard({});
    const b = file.buildings.b;
    const outline = {
      points: [
        [0, 0],
        [4, 0],
        [10, 0],
        [10, 6],
        [0, 6],
      ],
    };
    const make = (mixed: boolean) =>
      modelOf({
        ...file,
        buildings: {
          b: {
            ...b,
            spaces: {
              a: {
                ...b.spaces.a,
                outline,
                edges: [
                  mixed
                    ? {
                        wall: "w",
                        bands: [{ from: 1, construction: "timber-frame" }],
                      }
                    : "w",
                  mixed
                    ? {
                        wall: "w",
                        bands: [{ from: 2, construction: "timber" }],
                      }
                    : "w",
                  null,
                  null,
                  null,
                ],
              },
            },
            openings: { d: { ...b.openings.d, edge: 1, at: 2 } },
          },
        },
      });
    const base = make(false);
    const mixed = make(true);
    const bodies = (model: BuildingModel) =>
      layoutOf(model, deriveWalls(model).walls, () => {}).layout;
    const outlines = (model: BuildingModel) =>
      bodies(model).pieces.map((pieces) =>
        pieces.map(({ outline, base, top }) => ({ outline, base, top })),
      );
    expect(outlines(mixed)).toEqual(outlines(base));
    expect(bodies(mixed).slices).toEqual(bodies(base).slices);
    const { layout } = checked(mixed);
    expect(
      faces(layout, (p) => p.wallPart === "end").some(({ corners }) =>
        corners.every((p) => Math.abs(p[0] - 9) < 1e-6),
      ),
    ).toBe(false);
  });

  test("a free-standing wall has split ends and a single top and foot construction", () => {
    const file = hutAndYard({});
    const plot = {
      ...file.plot,
      walls: {
        "yard-wall": {
          ...file.plot.walls["yard-wall"],
          base: 0.1,
          bands: [{ from: 0.7, construction: "timber-frame" }],
        },
      },
      openings: {
        gate: { ...file.plot.openings.gate, sill: 0.2, height: 1.8 },
      },
    };
    const { layout, built } = checked(modelOf({ ...file, plot }));
    const end = (material: string) =>
      total(
        faces(
          layout,
          (p) =>
            p.feature === "yard-wall" &&
            p.wallPart === "end" &&
            p.material === material,
        ),
      );
    expect(end("construction:masonry.brick")).toBeCloseTo(0.48, 5);
    expect(end("construction:timber-frame")).toBeCloseTo(1.04, 5);
    expect(
      total(
        faces(
          layout,
          (p) =>
            p.feature === "yard-wall" &&
            p.wallPart === "foot" &&
            p.material === "construction:masonry.brick",
        ),
      ),
    ).toBeCloseTo(4.4, 5);
    expect(
      total(
        faces(built, (p) => p.feature === "yard-wall" && p.material === "tile"),
      ),
    ).toBeCloseTo(3.8, 5);
    expect(layout.placements.find((p) => p.feature === "gate")).toMatchObject({
      building: file.id,
      buildingSeed: seedOf(file.id),
    });
  });

  test("a wing's placements identify its building", () => {
    const file = hutAndYard({});
    const building = {
      ...file.buildings.b,
      wings: {
        annex: {
          origin: [10, 0],
          spaces: {
            room: {
              level: "ground",
              outline: { rect: [0, 0, 3, 3] },
              ceiling: "roof",
            },
          },
          roofs: { "annex-roof": { kind: "flat", over: "room", eaves: 3 } },
        },
      },
    };
    const { placements } = layOut(
      modelOf({ ...file, buildings: { b: building } }),
      "full",
    );
    expect(placements.find((p) => p.feature === "annex-roof")).toMatchObject({
      building: "b",
      buildingSeed: seedOf("b"),
    });
  });

  test("a missing string material retries the base construction and an object supplies its own parts", () => {
    const layout = layOut(modelOf(hallAndStore({})), "full");
    const withVariant = (
      base: string | { material: string; parts: { reveal: string } },
      variant: string | { material: string },
    ) =>
      buildLayout(layout, {
        ...materials,
        constructions: { masonry: base, "masonry.rubble": variant },
      });
    const wall = (material: string) => (p: Piece) =>
      p.feature === "hall:0" && p.part === "wall" && p.material === material;
    const retried = withVariant("ashlar", "missing-stone");
    expect(total(faces(retried, wall("ashlar")))).toBeGreaterThan(0);
    expect(retried.missing.some((m) => m.kind === "masonry.rubble")).toBe(
      false,
    );
    const base = { material: "ashlar", parts: { reveal: "tile" } };
    const own = withVariant(base, { material: "brick" });
    expect(total(faces(own, wall("brick")))).toBeGreaterThan(0);
    const reveal = (material: string) => (p: Piece) =>
      p.feature === "win" && p.part === "reveal" && p.material === material;
    expect(total(faces(own, reveal("brick")))).toBeGreaterThan(0);
    expect(total(faces(own, reveal("tile")))).toBe(0);
    const missing = withVariant(base, { material: "missing-stone" });
    expect(total(faces(missing, wall("masonry")))).toBeGreaterThan(0);
    expect(missing.missing.some((m) => m.kind === "masonry.rubble")).toBe(true);
  });

  test.each([
    ["a", "b"],
    ["b", "a"],
  ] as const)(
    "shared wall construction agrees for banded space %s and timber space %s",
    (banded, timber) => {
      const wall = (construction: "masonry" | "timber") => ({
        construction,
        thickness: 0.4,
      });
      const findings = deriveWalls(
        modelOf(
          fileWith({
            spaces: {
              [banded]: {
                level: "ground",
                outline: { rect: [0, 0, 4, 4] },
                ceiling: "roof",
                edges: [
                  null,
                  {
                    wall: wall("masonry"),
                    base: 1,
                    bands: [{ from: 1.001, construction: "timber" }],
                  },
                  null,
                  null,
                ],
              },
              [timber]: {
                level: "ground",
                outline: { rect: [4, 0, 4, 4] },
                ceiling: "roof",
                edges: [
                  null,
                  null,
                  null,
                  { wall: wall("timber"), base: 1.001 },
                ],
              },
            },
            roofs: {
              "west-roof": { kind: "flat", over: banded, eaves: 3 },
              "east-roof": { kind: "flat", over: timber, eaves: 3 },
            },
          }),
        ),
      ).findings;
      expect(findings).toEqual([]);
    },
  );

  test("a tall wall agrees with two storeys whose band heights use another frame", () => {
    const stone = { construction: "masonry", thickness: 0.4 };
    const timber = { construction: "timber", thickness: 0.4 };
    const frame = { construction: "timber-frame", thickness: 0.4 };
    const make = (upper: typeof timber, lowerChange = 1.5) => ({
      version: 1,
      id: "hall-and-range",
      plot: plot(30),
      defaults: { wall: stone, floor: 0.3 },
      buildings: {
        hall: {
          origin: [4, 4],
          datum: 0.5,
          levels: { ground: 0 },
          spaces: {
            nave: {
              level: "ground",
              outline: { rect: [0, 0, 6, 5] },
              ceiling: "roof",
              edges: [
                null,
                {
                  wall: stone,
                  bands: [
                    {
                      from: { level: "ground", offset: 1 },
                      construction: timber.construction,
                    },
                    { from: 3, construction: frame.construction },
                  ],
                },
                null,
                null,
              ],
            },
          },
          roofs: { overhall: { kind: "flat", over: "nave", eaves: 7 } },
          openings: {
            entry: {
              on: "nave",
              edge: 0,
              at: 3,
              width: 1,
              height: 2,
              kind: "door",
              entrance: true,
            },
          },
        },
        range: {
          origin: [10, 4],
          levels: { lower: 0.5, upper: 3.8 },
          spaces: {
            downstairs: {
              level: "lower",
              outline: { rect: [0, 0, 4, 5] },
              ceiling: { kind: "flat", top: 3.5 },
              edges: [
                null,
                null,
                null,
                {
                  wall: stone,
                  bands: [
                    { from: lowerChange, construction: timber.construction },
                  ],
                },
              ],
            },
            upstairs: {
              level: "upper",
              outline: { rect: [0, 0, 4, 5] },
              ceiling: "roof",
              edges: [null, null, null, { wall: upper }],
            },
          },
          roofs: { overrange: { kind: "flat", over: "upstairs", eaves: 7.5 } },
        },
      },
    });
    checked(modelOf(make(frame)));
    for (const file of [make(timber), make(frame, 1.75)]) {
      expect(checkBuilding(JSON.stringify(file))).toContainEqual(
        expect.objectContaining({
          message: expect.stringContaining("entry differs"),
        }),
      );
    }
  });

  test("a corner fill changes construction and owner at the band height", () => {
    const file = hutAndYard({});
    const model = modelOf({
      ...file,
      plot: {
        ...file.plot,
        walls: {
          ...file.plot.walls,
          west: {
            path: [
              [18, 10],
              [20, 10],
            ],
            thickness: 0.4,
            top: 2,
            construction: "masonry",
            bands: [{ from: 1, construction: "timber-frame" }],
          },
          north: {
            path: [
              [20, 10],
              [20, 13],
            ],
            thickness: 0.4,
            top: 2,
            construction: "timber",
          },
        },
      },
    });
    const walls = deriveWalls(model).walls;
    const { fills } = layoutOf(model, walls, () => {}).layout;
    const corner = fills.filter(
      (fill) => fill.walls.includes("west") && fill.walls.includes("north"),
    );
    expect(
      corner.map(({ base, top, name, construction, finishes }) => [
        base,
        top,
        name,
        construction,
        finishes,
      ]),
    ).toEqual([
      [
        0,
        2,
        "west",
        "masonry",
        [{ from: 1, name: "north", construction: "timber" }],
      ],
    ]);
    const { built } = checked(model, {
      ...materials,
      constructions: { ...materials.constructions, timber: "oak" },
    });
    const outer = (feature: string, material: string, base: number) =>
      faces(
        built,
        (p) =>
          p.feature === feature && p.material === material && p.part === "wall",
      ).filter(({ corners }) =>
        corners.every(
          ([x, y, z]) =>
            Math.abs(y - 9.8) < 1e-5 &&
            x >= 20 - 1e-5 &&
            x <= 20.2 + 1e-5 &&
            z >= base - 1e-5 &&
            z <= base + 1 + 1e-5,
        ),
      );
    expect(total(outer("west", "masonry", 0))).toBeCloseTo(0.2, 5);
    expect(total(outer("north", "oak", 1))).toBeCloseTo(0.2, 5);
  });

  test("a banded corner continues a party wall's far face in both materials", () => {
    const file = fileWith({
      spaces: {
        room: {
          level: "ground",
          outline: { rect: [0, 0, 6, 4] },
          ceiling: "roof",
          edges: [
            {
              wall: "stone",
              bands: [{ from: 1, construction: "timber-frame.brick" }],
            },
            {
              wall: {
                construction: "timber-frame",
                thickness: 0.5,
              },
              party: true,
            },
            null,
            null,
          ],
        },
      },
      openings: {
        entry: {
          on: "room",
          edge: 0,
          at: 3,
          kind: "door",
          width: 1,
          height: 2,
          entrance: true,
        },
      },
      roofs: { roof: { kind: "flat", over: "room", eaves: 3 } },
    });
    const { built } = checked(modelOf(file));
    const corner = (material: string, base: number, top: number) =>
      faces(
        built,
        (p) =>
          p.feature === "room:1" &&
          p.part === "party" &&
          p.side === "outside" &&
          p.material === material,
      ).filter(({ corners }) =>
        corners.every(
          ([x, y, z]) =>
            Math.abs(x - 6.25) < 1e-5 &&
            y >= -0.25 - 1e-5 &&
            y <= 1e-5 &&
            z >= base - 1e-5 &&
            z <= top + 1e-5,
        ),
      );
    expect(total(corner("masonry", 0, 1))).toBeCloseTo(0.25, 5);
    expect(total(corner("oak", 1, 3))).toBeCloseTo(0.5, 5);
  });

  test("the exposed ends at a thickness step use the material at each height", () => {
    const file = hutAndYard({});
    const { built } = checked(
      modelOf({
        ...file,
        plot: {
          ...file.plot,
          walls: {
            ...file.plot.walls,
            thick: {
              path: [
                [18, 10],
                [20, 10],
              ],
              thickness: 0.6,
              top: 2,
              construction: "masonry",
              bands: [{ from: 1, construction: "timber-frame" }],
            },
            thin: {
              path: [
                [20, 10],
                [22, 10],
              ],
              thickness: 0.2,
              top: 2,
              construction: "masonry",
            },
          },
        },
      }),
    );
    const step = (material: string, base: number) =>
      faces(
        built,
        (p) =>
          p.feature === "thick" &&
          p.part === "wall" &&
          p.side === "outside" &&
          p.material === material,
      ).filter(
        ({ corners, normal }) =>
          normal[0] > 0.99 &&
          corners.every(
            ([x, , z]) =>
              Math.abs(x - 20) < 1e-5 &&
              z >= base - 1e-5 &&
              z <= base + 1 + 1e-5,
          ),
      );
    expect(total(step("ashlar", 0))).toBeCloseTo(0.4, 5);
    expect(total(step("oak", 1))).toBeCloseTo(0.4, 5);
  });

  test("a jettied wall uses its foot override on the underside and changes material above", () => {
    const b = jettied.buildings.b;
    const entry = {
      wall: "w",
      bands: [{ from: 4, construction: "timber-frame.brick" }],
    };
    const { built } = checked(
      modelOf({
        ...jettied,
        buildings: {
          b: {
            ...b,
            spaces: { ...b.spaces, room: { ...b.spaces.room, edges: entry } },
          },
        },
      }),
      {
        ...materials,
        constructions: {
          ...materials.constructions,
          "timber-frame": { material: "oak", parts: { foot: "ashlar" } },
        },
      },
    );
    const front = (material: string) =>
      faces(
        built,
        (p) =>
          p.feature === "room:0" &&
          p.part === "wall" &&
          p.side === "outside" &&
          p.material === material,
      );
    const foot = front("ashlar").filter(
      ({ corners, normal }) =>
        normal[2] < -0.99 &&
        corners.every(([, , z]) => Math.abs(z - 2.7) < 1e-5),
    );
    expect(total(foot)).toBeCloseTo(6 * 0.3 + 0.15 ** 2, 5);
    for (const [material, base, top] of [
      ["oak", 2.7, 4],
      ["brick", 4, 5.5],
    ] as const) {
      const face = front(material).filter(
        ({ corners, normal }) =>
          normal[1] < -0.99 &&
          corners.every(
            ([, y, z]) =>
              Math.abs(y - 4.85) < 1e-5 && z >= base - 1e-5 && z <= top + 1e-5,
          ),
      );
      expect(total(face)).toBeCloseTo(6.3 * (top - base), 5);
    }
  });

  test("a sloping wall foot uses each foot override over its share of the slope", () => {
    const file = fileWith({
      spaces: {
        hall: {
          level: "ground",
          outline: { rect: [0, 0, 6, 4] },
          ceiling: "roof",
          edges: [
            null,
            {
              wall: "stone",
              bands: [{ from: 3, construction: "timber-frame" }],
            },
            null,
            null,
          ],
        },
        lean: {
          level: "ground",
          outline: { rect: [6, 0, 2, 4] },
          ceiling: "roof",
        },
      },
      roofs: {
        main: { kind: "flat", over: "hall", eaves: 6 },
        slope: {
          kind: "pitched",
          over: "lean",
          eaves: 1,
          slopes: [45, null, null, null],
        },
      },
      openings: {
        entry: {
          on: "hall",
          edge: 0,
          at: 3,
          kind: "door",
          width: 1,
          height: 2,
          entrance: true,
        },
      },
    });
    const { layout } = layOutAsFarAsBuilt(modelOf(file), "full");
    const built = buildLayout(layout, {
      ...materials,
      constructions: {
        ...materials.constructions,
        masonry: { material: "masonry", parts: { foot: "ashlar" } },
        "timber-frame": { material: "oak", parts: { foot: "tile" } },
      },
    });
    const foot = (material: string, base: number, top: number) =>
      faces(
        built,
        (p) =>
          p.feature === "hall:1" &&
          p.part === "wall" &&
          p.material === material,
      ).filter(
        ({ corners, normal }) =>
          normal[2] < -0.5 &&
          normal[1] > 0.5 &&
          corners.every(([, , z]) => z >= base - 1e-5 && z <= top + 1e-5),
      );
    // Each half spans 2 m along the wall. The end mitre takes a triangle off the foot.
    const half = (2 * 0.5 - 0.25 ** 2 / 2) * Math.SQRT2;
    expect(total(foot("ashlar", 1, 3))).toBeCloseTo(half, 5);
    expect(total(foot("tile", 3, 5))).toBeCloseTo(half, 5);
  });

  test("a change must fall within the wall and cannot involve a railing", () => {
    const base = hutAndYard({});
    const findings = (
      construction: string,
      bands: { from: number; construction: string }[],
    ) =>
      checkBuilding(
        JSON.stringify({
          ...base,
          plot: {
            ...base.plot,
            walls: {
              "yard-wall": {
                ...base.plot.walls["yard-wall"],
                construction,
                bands,
              },
            },
          },
        }),
      ).map((f) => f.message);
    expect(
      findings("masonry", [{ from: 2, construction: "timber" }]),
    ).toContain("the construction change is outside the height of the wall");
    expect(
      findings("masonry", [
        { from: 0.9, construction: "timber" },
        { from: 0.9, construction: "masonry" },
      ]),
    ).toContain("construction band heights must increase strictly");
    expect(
      findings("masonry", [{ from: 1, construction: "railing.iron" }]),
    ).toContain("a construction band cannot be a railing");
    expect(
      findings("railing", [{ from: 1, construction: "timber" }]),
    ).toContain("a railing cannot take construction bands");
  });
});

describe("the closure check", () => {
  /** The gaps in faces given as corners and triangles, all in one piece. */
  const gapsOf = (corners: Vec3[], indices: number[], part = "ground") => {
    const positions = new Float32Array(corners.flat());
    const buffer = {
      positions,
      normals: new Float32Array(positions.length),
      uvs: new Float32Array((positions.length / 3) * 2),
      colours: new Float32Array((positions.length / 3) * 4),
      indices: new Uint32Array(indices),
    };
    return shellGaps({
      buffers: { earth: buffer },
      pieces: [
        {
          feature: "f",
          part: part as Piece["part"],
          material: "earth",
          side: "outside",
          start: 0,
          count: indices.length,
        },
      ],
    }).map((g) => [g.a, g.b]);
  };
  const tetrahedron: Vec3[] = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];

  test("finds every edge of a lone triangle", () => {
    expect(gapsOf(tetrahedron, [0, 1, 2])).toEqual([
      [
        [0, 0, 0],
        [1, 0, 0],
      ],
      [
        [1, 0, 0],
        [0, 1, 0],
      ],
      [
        [0, 1, 0],
        [0, 0, 0],
      ],
    ]);
  });

  test("finds no edge of a closed solid, nor of a roof", () => {
    expect(gapsOf(tetrahedron, [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2])).toEqual(
      [],
    );
    expect(gapsOf(tetrahedron, [0, 1, 2], "roof")).toEqual([]);
  });

  test("meets an edge with shorter edges that run back along it", () => {
    // A square's bottom edge, met by two triangles below it that divide it at its middle.
    const corners: Vec3[] = [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0],
      [0, 2, 0],
      [1, 0, 0],
      [1, -1, 0],
    ];
    const gaps = gapsOf(corners, [0, 1, 2, 0, 2, 3, 0, 5, 4, 4, 5, 1]);
    expect(gaps).toHaveLength(5);
    expect(gaps).not.toContainEqual([
      [0, 0, 0],
      [2, 0, 0],
    ]);
  });
});

describe("a closed shell", () => {
  test("meets every edge of a hall with a dais and a hatch, built with fallbacks", () => {
    expect(unclosed(modelOf(hallAndStore({})))).toEqual([]);
    expect(unclosed(modelOf(hallAndStore({ surface: "timber" })))).toEqual([]);
  });

  test("meets every edge of a jettied storey", () => {
    expect(unclosed(modelOf(jettied))).toEqual([]);
  });

  // Walls of different thicknesses meet at a flat roof's height, which divides the taller walls there.
  const slope = [null, 45, null, null];
  const ridge = [40, null, 40, null];
  for (const [name, slopes, pitch] of [
    ["under a slope", slope, undefined],
    ["between two slopes", slope, 35],
    ["under a ridge", ridge, undefined],
  ] as const) {
    test(`closes a wall ${name} beside a lower flat roof`, () => {
      for (const [side, end] of [
        [0.3, 0.5],
        [0.4, 0.8],
        [0.6, 0.6],
      ] as const) {
        const model = modelOf(besideFlatRoof(slopes, side, end, pitch));
        const built = buildLayout(checkedLayout(model, "full"), bare);
        // A sloping wall top leaves notches where it meets other walls at a corner, so between two
        // slopes this looks only at the height that divides the walls.
        const atTheFlatRoof = ({ a, b }: OpenEdge) =>
          Math.abs(a[2] - 4) < 1e-4 && Math.abs(b[2] - 4) < 1e-4;
        expect(
          shellGaps(
            built,
            undefined,
            pitch === undefined ? undefined : atTheFlatRoof,
          ),
        ).toEqual([]);
        const walls = built.pieces.filter((p) => p.part !== "roof");
        expect(
          describeOverlaps(overlappingFaces({ ...built, pieces: walls })),
        ).toEqual([]);
      }
    });
  }

  test("meets every edge of a yard wall with a gate open to the sky", () => {
    expect(unclosed(modelOf(hutAndYard({})))).toEqual([]);
  });

  test("meets every edge of a cellar whose walls stand across the plot's edge", () => {
    expect(
      unclosed(modelOf(overCellar({ rect: [0, 0, 12, 12] }, [0, 2]))),
    ).toEqual([]);
  });

  test("meets every edge of a cellar on a plot with a curved edge, at both levels of detail", () => {
    const model = modelOf(
      overCellar(
        {
          points: [
            [0, 0],
            [12, 0],
            [12, 12, 6],
            [0, 12],
          ],
        },
        [3.5, 4],
      ),
    );
    expect(unclosed(model)).toEqual([]);
    const reduced = layOutAsFarAsBuilt(model, "reduced").layout;
    expect(shellGaps(buildLayout(reduced, bare))).toEqual([]);
  });

  const square = { rect: [0, 0, 12, 12] };
  const plotWall = (path: number[][], base?: number, thickness = 0.4) => ({
    pw: {
      path,
      construction: "masonry.rubble",
      thickness,
      top: 2,
      base,
    },
  });

  test("meets every edge of a wall close beside the plot's edge, inside or out", () => {
    // Faces 1 cm beyond the edge and within it, and walls 5 mm and 1.5 cm across it.
    for (const x of [-0.21, 0.21, -0.195, 0.185]) {
      const walls = plotWall(
        [
          [x, 1],
          [x, 10],
        ],
        -1,
      );
      expect(unclosed(modelOf(overCellar(square, [3, 3], { walls })))).toEqual(
        [],
      );
    }
  });

  test("meets every edge of a thin wall that stands across the plot's edge", () => {
    for (const x of [0, 0.01]) {
      const walls = plotWall(
        [
          [x, 1],
          [x, 10],
        ],
        -1,
        0.03,
      );
      expect(unclosed(modelOf(overCellar(square, [3, 3], { walls })))).toEqual(
        [],
      );
    }
  });

  test("meets every edge of a wall on the ground that runs out across the plot's edge", () => {
    const walls = plotWall([
      [-2, 1],
      [2, 1],
    ]);
    expect(unclosed(modelOf(overCellar(square, [3, 3], { walls })))).toEqual(
      [],
    );
  });

  test("meets every edge of a wall whose path lies on the plot's edge", () => {
    for (const base of [undefined, -1]) {
      const walls = plotWall(
        [
          [0, 1],
          [0, 10],
        ],
        base,
      );
      expect(unclosed(modelOf(overCellar(square, [3, 3], { walls })))).toEqual(
        [],
      );
    }
  });

  test("meets every edge of a cellar with an open edge on the plot's edge", () => {
    const cellar = { edges: [null, null, null, "open"] };
    expect(unclosed(modelOf(overCellar(square, [0, 3], { cellar })))).toEqual(
      [],
    );
  });

  test("meets every edge of a thin wall that stands over an open edge on the plot's edge", () => {
    const cellar = { edges: [null, null, null, "open"] };
    for (const type of ["frame-3", "frame-5"]) {
      const room = { edges: [null, null, null, type] };
      expect(
        unclosed(modelOf(overCellar(square, [0, 3], { cellar, room }))),
      ).toEqual([]);
    }
  });
});

describe("a cellar with an open edge on the plot's edge", () => {
  const layout = layOut(
    modelOf(
      overCellar({ rect: [0, 0, 12, 12] }, [0, 3], {
        cellar: { edges: [null, null, null, "open"] },
      }),
    ),
    "full",
  );

  test("is enclosed, with the earth beyond the edge", () => {
    expect(
      layout.pieces
        .filter((p) => p.feature === "cellar")
        .every((p) => p.side === "inside"),
    ).toBe(true);
  });

  test("is closed across the edge by the earth, facing into the cellar and out of the plot", () => {
    const across = (side: string, x: number) =>
      faces(layout, (p) => p.part === "earth" && p.side === side).filter(
        (f) =>
          Math.abs(f.normal[0] - x) < 1e-6 &&
          f.corners.every(
            (c) =>
              c[1] > 3.25 - 1e-6 && c[1] < 6.75 + 1e-6 && c[2] > -2.5 - 1e-6,
          ),
      );
    // The cellar is 3.5 m wide between its walls, from its floor at −2.5 to its ceiling at −0.3.
    expect(total(across("inside", 1))).toBeCloseTo(3.5 * 2.2, 4);
    expect(total(across("outside", -1))).toBeCloseTo(3.5 * 2.2, 4);
  });
});

describe("dividing faces at the plot's edge", () => {
  test("divides a wall's faces only below the ground", () => {
    const layout = layOut(
      modelOf(
        overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
          walls: {
            pw: {
              path: [
                [-2, 1],
                [2, 1],
              ],
              construction: "masonry.rubble",
              thickness: 0.4,
              top: 2,
              base: -1,
            },
          },
        }),
      ),
      "full",
    );
    // The wall's faces cross the plot's edge at x 0, from its foot at −1 to its top at 2.
    const corners = faces(layout, (p) => p.feature === "pw")
      .filter((f) => Math.abs(f.normal[1]) > 0.99)
      .flatMap((f) => f.corners);
    const onEdge = (c: Vec3) => Math.abs(c[0]) < 1e-6;
    expect(corners.some((c) => onEdge(c) && c[2] < -1e-6)).toBe(true);
    expect(corners.filter((c) => onEdge(c) && c[2] > 1e-6)).toEqual([]);
  });
});

describe("a wall on the ground beyond the plot's edge", () => {
  test("has its foot beyond the edge, facing down", () => {
    const layout = layOut(
      modelOf(
        overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
          walls: {
            pw: {
              path: [
                [-2, 1],
                [2, 1],
              ],
              construction: "masonry.rubble",
              thickness: 0.4,
              top: 2,
            },
          },
        }),
      ),
      "full",
    );
    const foot = faces(layout, (p) => p.feature === "pw").filter(
      (f) => f.normal[2] < -0.99,
    );
    // The foot beyond the edge runs from x −2 to 0, and is 0.4 m wide.
    expect(total(foot)).toBeCloseTo(2 * 0.4, 4);
  });
});

describe("the earth", () => {
  const earth = (layout: Layout) => faces(layout, (p) => p.part === "earth");

  test("stands under the plot's outline, a metre below the lowest underside", () => {
    const layout = layOut(
      modelOf(overCellar({ rect: [0, 0, 12, 12] }, [3, 3])),
      "full",
    );
    const all = earth(layout);
    const bottom = all.filter((f) => f.normal[2] < -0.99);
    // The cellar's floor is at −2.5, and its slab under it the default 0.3 m thick.
    for (const f of bottom) {
      for (const c of f.corners) expect(c[2]).toBeCloseTo(-3.8, 5);
    }
    expect(total(bottom)).toBeCloseTo(144, 4);
    const sides = all.filter((f) => Math.abs(f.normal[2]) < 1e-6);
    expect(total(sides)).toBeCloseTo(4 * 12 * 3.8, 4);
    for (const f of sides) {
      const [x, y] = f.corners.reduce<[number, number]>(
        (s, c) => [s[0] + c[0] / 3, s[1] + c[1] / 3],
        [0, 0],
      );
      // Each side faces out of the plot.
      expect(f.normal[0] * (x - 6) + f.normal[1] * (y - 6)).toBeGreaterThan(0);
    }
    const pieces = layout.pieces.filter((p) => p.part === "earth");
    expect(pieces.length).toBeGreaterThan(0);
    for (const p of pieces) {
      expect(p).toMatchObject({
        feature: "over-cellar",
        material: "earth",
        side: "outside",
      });
    }
  });

  test("lies a metre under the slab of a building with no cellar", () => {
    const bottom = earth(layOut(modelOf(jettied), "full")).filter(
      (f) => f.normal[2] < -0.99,
    );
    expect(bottom.length).toBeGreaterThan(0);
    for (const f of bottom) {
      for (const c of f.corners) expect(c[2]).toBeCloseTo(-1.3, 5);
    }
  });

  test("gives way to the walls that stand across the plot's edge", () => {
    const layout = layOut(
      modelOf(overCellar({ rect: [0, 0, 12, 12] }, [0, 2])),
      "full",
    );
    // The west wall stands from x −0.25 to 0.25, so the earth's west side has a notch where it
    // passes through, and the wall's face beyond the plot shows down to its foot.
    const west = earth(layout).filter((f) => f.normal[0] < -0.99);
    const inWall = west.filter((f) =>
      f.corners.every(
        (c) => c[1] > 1.75 + 1e-6 && c[1] < 6.25 - 1e-6 && c[2] > -2.8 + 1e-6,
      ),
    );
    expect(inWall).toEqual([]);
    const beyond = faces(
      layout,
      (p) => p.part === "wall" && p.side === "outside",
    ).filter(
      (f) =>
        f.normal[0] < -0.99 &&
        f.corners.every((c) => Math.abs(c[0] + 0.25) < 1e-6 && c[2] < 1e-6),
    );
    expect(total(beyond)).toBeGreaterThan(0);
  });

  test("lays its texture coordinates out in metres, along and up its sides and by plan on its bottom", () => {
    const layout = layOut(modelOf(jettied), "full");
    const buffer = layout.buffers.earth as Layout["buffers"][string];
    for (const piece of layout.pieces.filter((p) => p.part === "earth")) {
      for (let i = piece.start; i < piece.start + piece.count; i++) {
        const v = buffer.indices[i] as number;
        const [x, y, z] = [0, 1, 2].map(
          (k) => buffer.positions[3 * v + k] as number,
        ) as Vec3;
        const [nx, ny] = [0, 1].map(
          (k) => buffer.normals[3 * v + k] as number,
        ) as [number, number];
        const uv = [buffer.uvs[2 * v], buffer.uvs[2 * v + 1]];
        if (Math.abs(nx) + Math.abs(ny) < 1e-6) {
          expect(uv[0]).toBeCloseTo(x, 5);
          expect(uv[1]).toBeCloseTo(y, 5);
        } else {
          expect(uv[0]).toBeCloseTo(-ny * x + nx * y, 4);
          expect(uv[1]).toBeCloseTo(z, 5);
        }
      }
    }
  });
});

describe("a window splayed on the inside", () => {
  const layout = layOut(modelOf(hallAndStore({})), "full");
  const reveals = faces(
    layout,
    (p) => p.feature === "win" && p.part === "reveal",
  );

  test.each([
    ["segmental", 8e-10],
    ["segmental", 0.2],
    ["round", undefined],
    ["round", 0.6],
  ] as const)(
    "aligns %s profile vertices at the front, filling and back with rise %s",
    (head, rise) => {
      const building = hallAndStore({});
      Object.assign(building.buildings.b.openings.win, {
        head,
        ...(rise === undefined ? {} : { rise }),
        inset: 0.5,
        front: { width: 0.9, height: 1.5, drop: 0.2 },
      });
      const layout = layOut(modelOf(building), "full");
      const opening = layout.placements.find((p) => p.feature === "win");
      if (opening?.group !== "opening") throw new Error("Expected a window");
      const { front, filling, back } = opening.hole;
      if (back === undefined) throw new Error("Expected a through opening");
      if (head === "round" && rise !== undefined) {
        const radius = 0.3;
        const start = Math.atan2(radius - rise, radius);
        const samples = filling.slice(3, -1);
        expect(samples.length).toBeGreaterThan(1);
        samples.forEach(([x, z], i) => {
          const angle =
            start + ((Math.PI - 2 * start) * (i + 1)) / (samples.length + 1);
          expect(x).toBeCloseTo(radius * Math.cos(angle), 8);
          expect(z).toBeCloseTo(1.2 - radius + radius * Math.sin(angle), 8);
        });
      }
      for (const [profile, width, sill] of [
        [front, 0.9, -0.2],
        [filling, 0.6, 0],
        [back, 1.4, -0.3],
      ] as const) {
        expect(profile).toHaveLength(filling.length);
        expect(profile.slice(0, 2)).toEqual([
          [-width / 2, sill],
          [width / 2, sill],
        ]);
        profile.forEach((p, i) => {
          expect(p[0] / width).toBeCloseTo(
            (filling[i]?.[0] as number) / 0.6,
            8,
          );
        });
      }
    },
  );

  test("gives each reveal the normal of its own face, leaning towards the hole's axis", () => {
    // The window is on the front wall: its axis runs along +y into the hall.
    const jambs = reveals.filter((f) => Math.abs(f.normal[2]) < 1e-3);
    expect(jambs.length).toBeGreaterThan(0);
    for (const { normal, corners } of jambs) {
      const x = (corners[0][0] + corners[1][0] + corners[2][0]) / 3;
      // A jamb splayed outward faces back into the hole, and partly into the room.
      expect(normal[1]).toBeGreaterThan(0.1);
      expect(Math.sign(normal[0])).toBe(x < 2 + 3.5 ? 1 : -1);
    }
    for (const { normal } of reveals) {
      expect(Math.hypot(...normal)).toBeCloseTo(1, 5);
    }
  });
});

describe("a pitched roof with an overhang and chimneys", () => {
  const building = hallAndStore({});
  Object.assign(building.buildings.b.roofs.r, { overhang: 0.25 });
  Object.assign(building.buildings.b, {
    fixtures: {
      stack: {
        kind: "chimney",
        roof: "r",
        position: [4, 1.5],
        rotation: 30,
        width: 0.8,
        depth: 0.6,
        height: 2,
      },
      round: {
        kind: "chimney",
        roof: "r",
        position: [6, 2.5],
        diameter: 0.6,
        height: 2,
      },
    },
  });
  const layout = layOut(modelOf(building), "full");
  const model = buildLayout(layout, plain);

  test("bounds every corner of every built roof face, including the overhang", () => {
    const roof = layout.placements.find((p) => p.feature === "r");
    if (roof?.group !== "roof") throw new Error("Expected a roof");
    const roofFaces = faces(
      model,
      (piece) => piece.feature === "r" && piece.part === "roof",
    );
    expect(roofFaces.length).toBeGreaterThan(0);
    expect(roof.bounds.min[2]).toBeCloseTo(5.75, 6);
    for (const { corners } of roofFaces) {
      for (const corner of corners) {
        for (const axis of [0, 1, 2] as const) {
          const local = corner[axis] - roof.frame.origin[axis];
          expect(local).toBeGreaterThanOrEqual(roof.bounds.min[axis] - 1e-6);
          expect(local).toBeLessThanOrEqual(roof.bounds.max[axis] + 1e-6);
        }
      }
    }
  });

  test("bounds an acute eaves mitre at four times the overhang", () => {
    const halfWidth = 0.875;
    const layout = layOut(
      modelOf({
        version: 1,
        id: "acute-eaves",
        plot: {
          ...plot(25),
          roofs: {
            r: {
              kind: "pyramid",
              outline: {
                points: [
                  [4, 8],
                  [14, 8 - halfWidth],
                  [14, 8 + halfWidth],
                ],
              },
              eaves: 5,
              rise: 1,
              overhang: 1,
            },
          },
        },
      }),
      "full",
    );
    const roof = layout.placements.find((p) => p.feature === "r");
    if (roof?.group !== "roof") throw new Error("Expected a roof");
    const points = faces(
      buildLayout(layout, plain),
      (p) => p.part === "roof" && p.feature === "r",
    ).flatMap(({ corners }) => corners);
    expect(roof.bounds.min[0]).toBeCloseTo(0, 6);
    expect(Math.min(...points.map(([x]) => x))).toBeCloseTo(0, 6);
    for (const point of points) {
      for (const axis of [0, 1, 2] as const) {
        expect(point[axis]).toBeGreaterThanOrEqual(
          roof.bounds.min[axis] - 1e-6,
        );
        expect(point[axis]).toBeLessThanOrEqual(roof.bounds.max[axis] + 1e-6);
      }
    }
  });

  test("runs the sides of rectangular and round chimneys down to the supporting roof", () => {
    for (const feature of ["stack", "round"]) {
      const chimney = layout.placements.find((p) => p.feature === feature);
      if (chimney?.group !== "fixture") throw new Error("Expected a chimney");
      const points = faces(
        model,
        (piece) => piece.feature === feature && piece.part === "fixture",
      ).flatMap(({ corners }) => corners);
      expect(chimney.bounds.min[2]).toBeLessThan(-0.1);
      expect(Math.min(...points.map((p) => p[2]))).toBeCloseTo(
        chimney.frame.origin[2] + chimney.bounds.min[2],
        5,
      );
      const feet = points.filter((p) => p[2] < chimney.frame.origin[2] + 1.9);
      expect(feet.length).toBeGreaterThan(0);
      for (const [, y, z] of feet)
        expect(z).toBeCloseTo(6 + Math.min(y - 2, 7 - y), 5);
    }
  });
});

test("reports a chimney inside a round roof's authored rim that crosses a facet chord", () => {
  const angle = Math.PI / 48;
  const centreAt = (radius: number) => [
    12 + Math.round(1000 * radius * Math.cos(angle)) / 1000,
    12 + Math.round(1000 * radius * Math.sin(angle)) / 1000,
  ];
  const { layout, unbuilt } = layOutAsFarAsBuilt(
    modelOf({
      version: 1,
      id: "round-roof",
      plot: {
        ...plot(25),
        roofs: {
          r: { kind: "flat", outline: { circle: [12, 12, 10] }, eaves: 5 },
        },
        fixtures: {
          rim: {
            kind: "chimney",
            roof: "r",
            position: centreAt(9.98),
            width: 0.02,
            depth: 0.02,
            height: 1,
          },
          inset: {
            kind: "chimney",
            roof: "r",
            position: centreAt(9.95),
            width: 0.02,
            depth: 0.02,
            height: 1,
          },
        },
      },
    }),
    "full",
  );
  expect(unbuilt).toEqual([
    {
      feature: "rim",
      what: 'a fixture whose footprint crosses the faceted outline of roof "r"',
    },
  ]);
  expect(layout.placements.some((p) => p.feature === "rim")).toBe(false);
  const cap = faces(
    buildLayout(layout, plain),
    (p) => p.feature === "inset",
  ).filter(({ normal }) => normal[2] > 0.99);
  expect(total(cap)).toBeCloseTo(0.02 ** 2, 7);
});

describe("a jettied storey", () => {
  const layout = layOut(modelOf(jettied), "full");

  test("has an underside over the street, at the floor less the slab", () => {
    const under = faces(
      layout,
      (p) => p.feature === "room" && p.part === "slab",
    ).filter((f) => f.normal[2] < -0.99);
    expect(under.length).toBeGreaterThan(0);
    for (const f of under) {
      for (const c of f.corners) expect(c[2]).toBeCloseTo(2.7, 5);
      for (const c of f.corners) expect(c[1]).toBeLessThanOrEqual(6.15 + 1e-6);
    }
    expect(
      layout.pieces.some(
        (p) =>
          p.feature === "room" && p.part === "slab" && p.side === "outside",
      ),
    ).toBe(true);
  });

  test("is closed over the street by the slab's underside and the feet of the room's walls", () => {
    // The room's walls stand outside it by 0.15 m, so the overhang runs from y 4.85 to the shop's
    // front wall at 5.85, and from x 4.85 to 11.15.
    const under = faces(
      layout,
      (p) => (p.part === "wall" || p.part === "slab") && p.side === "outside",
    ).filter(
      (f) =>
        f.normal[2] < -0.99 &&
        f.corners.every(
          (c) => Math.abs(c[2] - 2.7) < 1e-5 && c[1] < 5.85 + 1e-5,
        ),
    );
    expect(total(under)).toBeCloseTo(6.3 * 1, 4);
  });
});

describe("a shaft through a roof", () => {
  test("is reported as not built", () => {
    const model = modelOf(
      hutAndYard({
        smoke: { outline: { rect: [1, 1, 0.6, 0.6] }, from: "ground", to: 8 },
      }),
    );
    expect(() => layOut(model, "full")).toThrow(UnbuiltError);
    try {
      layOut(model, "full");
    } catch (error) {
      expect((error as Error).message).toContain(
        "smoke: the cut for a shaft through a roof",
      );
    }
  });
});

describe("floor areas", () => {
  const dais = (layout: Layout) => ({
    top: faces(layout, (p) => p.feature === "dais" && p.part === "floor"),
    sides: faces(layout, (p) => p.feature === "dais" && p.part === "area"),
  });

  test("stand on the ground in a space with no floor of its own, marked inside", () => {
    const layout = layOut(modelOf(hallAndStore({})), "full");
    const { top, sides } = dais(layout);
    // The dais runs from the hall's clear interior to its walls: 3 by 1.5 m, less the partition.
    expect(total(top)).toBeCloseTo((3 - 0.025) * 1.5, 4);
    for (const f of top) expect(f.corners[0][2]).toBeCloseTo(0.4, 5);
    expect(total(sides)).toBeCloseTo((3 - 0.025 + 1.5) * 0.4, 4);
    const ground = layout.pieces.filter(
      (p) => p.feature === "hall-and-store" && p.part === "ground",
    );
    expect(ground.some((p) => p.side === "inside")).toBe(true);
    expect(
      layout.pieces
        .filter((p) => p.feature === "dais")
        .every((p) => p.side === "inside"),
    ).toBe(true);
  });

  test("stand on a space's own floor, with their sides held within the clear interior", () => {
    const layout = layOut(modelOf(hallAndStore({ surface: "timber" })), "full");
    const { top, sides } = dais(layout);
    expect(total(top)).toBeCloseTo((3 - 0.025) * 1.5, 4);
    // The west side stands only where the hall is, 1.5 m of its 2 m.
    const west = sides.filter((f) => f.normal[0] < -0.99);
    expect(total(west)).toBeCloseTo(1.5 * 0.4, 4);
  });

  describe("sunk below the feet of the walls", () => {
    const sump = {
      areas: { sump: { outline: { rect: [0, 0, 1.5, 4] }, rise: -0.6 } },
    };

    test("close against the walls, inside the plot and on its edge", () => {
      for (const origin of [
        [3, 3],
        [0, 3],
      ] as [number, number][]) {
        const model = modelOf(
          overCellar({ rect: [0, 0, 12, 12] }, origin, { cellar: sump }),
        );
        for (const lod of ["full", "reduced"] as const) {
          const { layout } = layOutAsFarAsBuilt(model, lod);
          expect(shellGaps(buildLayout(layout, bare))).toEqual([]);
        }
      }
    });

    test("have sides up to the walls' feet, facing into the sump", () => {
      const layout = layOut(
        modelOf(overCellar({ rect: [0, 0, 12, 12] }, [3, 3], { cellar: sump })),
        "full",
      );
      // The sump's floor is 0.3 m below the cellar walls' feet, which stand under the cellar's
      // slab. Its west side runs along the clear interior's 3.5 m, and its north and south
      // sides 1.25 m each, to where the sump's own east side rises to the cellar's floor.
      const sides = faces(
        layout,
        (p) => p.feature === "sump" && p.part === "area",
      );
      const west = sides.filter((f) => f.normal[0] > 0.99);
      expect(total(west)).toBeCloseTo(3.5 * 0.3, 4);
      const across = sides.filter((f) => Math.abs(f.normal[1]) > 0.99);
      expect(total(across)).toBeCloseTo(2 * 1.25 * 0.3, 4);
      const east = sides.filter((f) => f.normal[0] < -0.99);
      expect(total(east)).toBeCloseTo(3.5 * 0.6, 4);
    });

    const square = { rect: [0, 0, 12, 12] };
    const closed = (model: BuildingModel) => {
      for (const lod of ["full", "reduced"] as const) {
        const { layout } = layOutAsFarAsBuilt(model, lod);
        expect(shellGaps(buildLayout(layout, bare))).toEqual([]);
      }
    };

    test("leave a sump that runs to an open edge on the plot's outline to the earth", () => {
      const model = modelOf(
        overCellar(square, [0, 3], {
          cellar: {
            edges: [null, null, null, "open"],
            areas: { sump: { outline: { rect: [0, 1, 1.5, 2] }, rise: -0.6 } },
          },
        }),
      );
      closed(model);
      // The earth's face along the open edge closes the sump, with no side of the sump's own on it.
      const { layout } = layOutAsFarAsBuilt(model, "full");
      const onEdge = faces(
        layout,
        (p) => p.feature === "sump" && p.part === "area",
      ).filter((f) => f.corners.every((c) => Math.abs(c[0]) < 1e-6));
      expect(onEdge).toEqual([]);
    });

    describe("running to an open edge between two cellars", () => {
      const model = (floor?: number) =>
        modelOf(
          overCellar(square, [3, 3], {
            cellar: {
              edges: [null, "open", null, null],
              areas: {
                sump: { outline: { rect: [3.5, 1, 1.5, 2] }, rise: -0.6 },
              },
            },
            room: { outline: { rect: [0, 0, 8, 4] } },
            spaces: {
              cellar2: {
                level: "cellar",
                surface: "earth",
                outline: { rect: [5, 0, 3, 4] },
                edges: [null, null, null, "open"],
                ceiling: {
                  kind: "flat",
                  top: { level: "ground", offset: -0.3 },
                },
                floor,
              },
            },
          }),
        );
      /** The faces on the open edge, between the cellars. */
      const onEdge = (floor?: number) =>
        faces(
          layOutAsFarAsBuilt(model(floor), "full").layout,
          (p) => p.part === "area" || p.part === "riser",
        ).filter((f) => f.corners.every((c) => Math.abs(c[0] - 8) < 1e-6));

      test.each([
        ["as low as the cellar's", undefined],
        ["between the cellar's and the sump's", -2.8],
        ["below the sump's", -3.5],
      ])("close where the neighbouring cellar's floor is %s", (_, floor) => {
        closed(model(floor));
      });

      test("have the sump's side under a neighbouring floor as low as the cellar's", () => {
        // The sump's side stands under the neighbour's floor along the sump's 2 m, 0.6 m deep.
        const edge = onEdge();
        expect(total(edge)).toBeCloseTo(2 * 0.6, 4);
        expect(edge.every((f) => f.normal[0] < -0.99)).toBe(true);
      });

      test("have the sump's side and a riser above a neighbouring floor between the two", () => {
        // The neighbour's floor is at -2.8: the sump's side runs 0.3 m up to it along the sump's
        // 2 m, and the riser 0.3 m from it to the cellar's floor along the rest of the 3.5 m.
        const edge = onEdge(-2.8);
        const sump = edge.filter((f) => f.normal[0] < -0.99);
        const riser = edge.filter((f) => f.normal[0] > 0.99);
        expect(total(sump)).toBeCloseTo(2 * 0.3, 4);
        expect(total(riser)).toBeCloseTo(1.5 * 0.3, 4);
      });

      test("have risers up to the sump's floor and the cellar's over a lower neighbouring floor", () => {
        // The neighbour's floor is at -3.5: the riser runs 0.4 m up to the sump's floor along the
        // sump's 2 m, and 1 m up to the cellar's floor along the rest of the 3.5 m.
        const edge = onEdge(-3.5);
        expect(edge.every((f) => f.normal[0] > 0.99)).toBe(true);
        expect(total(edge)).toBeCloseTo(2 * 0.4 + 1.5 * 1, 4);
      });
    });

    test("close when round, at both levels of detail", () => {
      closed(
        modelOf(
          overCellar(square, [3, 3], {
            cellar: {
              areas: { sump: { outline: { circle: [1, 2, 1] }, rise: -0.6 } },
            },
          }),
        ),
      );
    });
  });

  test("close a round dais at both levels of detail", () => {
    const model = modelOf(
      overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
        room: {
          surface: "timber",
          areas: {
            dais: {
              outline: { circle: [2.5, 3, 1] },
              rise: 0.4,
              surface: "stone",
            },
          },
        },
      }),
    );
    for (const lod of ["full", "reduced"] as const) {
      const { layout } = layOutAsFarAsBuilt(model, lod);
      expect(shellGaps(buildLayout(layout, bare))).toEqual([]);
    }
  });
});

describe("a curved open edge between two floors", () => {
  const model = (bulge: number) =>
    modelOf(
      overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
        cellar: {
          outline: {
            points: [
              [0, 0],
              [5, 0, bulge],
              [5, 4],
              [0, 4],
            ],
          },
          edges: [null, "open", null, null],
        },
        room: { outline: { rect: [0, 0, 8, 4] } },
        spaces: {
          cellar2: {
            level: "cellar",
            surface: "earth",
            outline: {
              points: [
                [5, 0],
                [8, 0],
                [8, 4],
                [5, 4, -bulge],
              ],
            },
            edges: [null, null, null, "open"],
            ceiling: { kind: "flat", top: { level: "ground", offset: -0.3 } },
            floor: -2.2,
          },
        },
      }),
    );

  for (const bulge of [0.4, -0.4, 1])
    test.each(["full", "reduced"] as const)(
      `is closed where it meets the walls, curving by ${bulge} m, at %s detail`,
      (lod) => {
        const { layout } = layOutAsFarAsBuilt(model(bulge), lod);
        expect(shellGaps(buildLayout(layout, bare))).toEqual([]);
      },
    );

  test("gives each facet of its riser the normal square to it, towards the lower floor", () => {
    const { layout } = layOutAsFarAsBuilt(model(1), "full");
    const risers = layout.pieces.filter((p) => p.part === "riser");
    expect(risers.length).toBeGreaterThan(0);
    let checked = 0;
    for (const piece of risers) {
      const buffer = layout.buffers[piece.material];
      if (buffer === undefined) continue;
      const at = (v: number, of: ArrayLike<number>): Vec3 => [
        of[3 * v] as number,
        of[3 * v + 1] as number,
        of[3 * v + 2] as number,
      ];
      for (let i = piece.start; i < piece.start + piece.count; i += 3) {
        const ids = [0, 1, 2].map((k) => buffer.indices[i + k] as number);
        const [a, b, c] = ids.map((v) => at(v, buffer.positions)) as [
          Vec3,
          Vec3,
          Vec3,
        ];
        // The triangle's own normal, from its winding.
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const n = [
          (u[1] ?? 0) * (w[2] ?? 0) - (u[2] ?? 0) * (w[1] ?? 0),
          (u[2] ?? 0) * (w[0] ?? 0) - (u[0] ?? 0) * (w[2] ?? 0),
          (u[0] ?? 0) * (w[1] ?? 0) - (u[1] ?? 0) * (w[0] ?? 0),
        ];
        const size = Math.hypot(...n);
        for (const v of ids) {
          const normal = at(v, buffer.normals);
          const along =
            (normal[0] * (n[0] ?? 0) +
              normal[1] * (n[1] ?? 0) +
              normal[2] * (n[2] ?? 0)) /
            size;
          expect(along).toBeGreaterThan(1 - 1e-6);
          // The lower cellar lies to the west of the edge.
          expect(normal[0]).toBeLessThan(0);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe("a wall that bends by less than a millimetre in its thickness", () => {
  test("is closed at the bend, at both levels of detail", () => {
    const model = modelOf(
      overCellar({ rect: [0, 0, 12, 12] }, [1, 3], {
        walls: {
          bent: {
            path: [
              [1, 2],
              [5, 2],
              [9, 2.002],
            ],
            construction: "masonry",
            thickness: 0.5,
            top: 2.5,
          },
        },
      }),
    );
    for (const lod of ["full", "reduced"] as const) {
      const { layout } = makeLayout(model, lod);
      expect(shellGaps(buildLayout(layout, bare))).toEqual([]);
    }
  });
});

describe("a round tower that touches a straight wall", () => {
  const model = modelOf(
    overCellar({ rect: [0, 0, 12, 12] }, [1, 3], {
      spaces: {
        tower: {
          level: "ground",
          outline: { circle: [6.5, 2, 1.5] },
          ceiling: { kind: "flat", top: { level: "eaves", offset: -0.3 } },
        },
      },
      roofs: { r2: { kind: "flat", over: "tower", eaves: "eaves" } },
    }),
  );
  for (const lod of ["full", "reduced"] as const) {
    testLayout("the tower", model, lod);
    test(`is closed where its face meets the wall's at ${lod} detail`, () => {
      const { layout } = layOutAsFarAsBuilt(model, lod);
      expect(shellGaps(buildLayout(layout, bare))).toEqual([]);
    });
  }
});

describe("a round room over a round cellar", () => {
  const round = (origin: [number, number]) =>
    modelOf(
      overCellar({ rect: [0, 0, 12, 12] }, origin, {
        cellar: { outline: { circle: [3, 3, 3] } },
        room: { outline: { circle: [3, 3, 3] } },
      }),
    );
  const inside = round([3, 3]);
  const tangent = round([0, 3]);
  const tight = { outline: { circle: [2, 2, 1] }, edges: ["thick"] };
  const small = modelOf(
    overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
      cellar: tight,
      room: tight,
    }),
  );
  for (const lod of ["full", "reduced"] as const) {
    testLayout("a room inside the plot", inside, lod);
    testLayout("a room tangent to the plot edge", tangent, lod);
    testLayout("a small room with thick walls", small, lod);
  }

  test.each([
    ["inside the plot", "full", inside],
    ["inside the plot", "reduced", inside],
    ["tangent to the plot edge", "full", tangent],
    ["tangent to the plot edge", "reduced", tangent],
  ] as const)("is closed %s at %s detail", (_, lod, model) => {
    const { layout, unbuilt } = layOutAsFarAsBuilt(model, lod);
    expect(unbuilt.map((u) => u.feature)).toEqual(
      lod === "full" ? [] : ["over-cellar"],
    );
    expect(shellGaps(buildLayout(layout, bare))).toEqual([]);
  });

  test.each(["full", "reduced"] as const)(
    "is closed at its seam when small and thick-walled at %s detail",
    (lod) => {
      const { layout } = layOutAsFarAsBuilt(small, lod);
      expect(shellGaps(buildLayout(layout, bare))).toEqual([]);
    },
  );

  test("has the outer faces of its curved walls", () => {
    const { layout } = layOutAsFarAsBuilt(inside, "full");
    // Each facet of the room's wall faces away from the centre, at (6, 6) in the plot.
    const outer = faces(
      layout,
      (p) => p.feature.startsWith("room:") && p.side === "outside",
    ).filter((f) => {
      const [x, y] = f.corners[0];
      const out = (x - 6) * f.normal[0] + (y - 6) * f.normal[1];
      return Math.abs(f.normal[2]) < 1e-6 && out > 3;
    });
    // A one-metre chord cuts slightly more than a metre of the faceted perimeter.
    const perimeter = 48 * 2 * 3.25 * Math.sin(Math.PI / 48);
    expect(total(outer)).toBeCloseTo(perimeter * 3 - 2, 1);
    expect(shellGaps(layout, undefined, (e) => e.feature === "d")).toEqual([]);
  });
});

describe("a space within a wall", () => {
  const json = overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
    spaces: {
      passage: {
        level: "ground",
        inWall: true,
        edges: "open",
        outline: { rect: [1, -0.4, 3, 0.8] },
        ceiling: { kind: "flat", top: { level: "ground", offset: 2.2 } },
      },
    },
    roofs: {
      "passage-roof": { kind: "flat", over: "passage", eaves: "eaves" },
    },
  });
  json.types.walls.w.thickness = 1.4;
  const building: Record<string, unknown> = json.buildings.b;
  building.openings = {
    ...json.buildings.b.openings,
    "passage-door": {
      on: "passage",
      edge: 1,
      at: 0.4,
      width: 0.6,
      height: 1.8,
      kind: "door",
    },
  };
  building.stairs = {
    newel: {
      kind: "newel",
      in: "passage",
      position: [2, 0],
      diameter: 0.7,
      clockwise: true,
      exits: [0, 0],
      serves: ["ground", "eaves"],
    },
  };
  building.fixtures = {
    cross: {
      kind: "monument.cross",
      in: "passage",
      position: [3.5, 0],
      width: 0.4,
      depth: 0.4,
      height: 1,
    },
  };
  const model = modelOf(json);
  const inPassage = [
    "passage",
    "passage-door",
    "newel",
    "cross",
    "passage-roof",
  ];

  test("is reported as not built, with what is in or on it", () => {
    expect(() => layOut(model, "full")).toThrow(UnbuiltError);
    const { unbuilt } = layOutAsFarAsBuilt(model, "full");
    expect(unbuilt.filter((u) => inPassage.includes(u.feature))).toEqual([
      { feature: "passage", what: "a space within a wall" },
      { feature: "passage-door", what: "an opening on a space within a wall" },
      { feature: "cross", what: "a fixture in a space within a wall" },
      { feature: "newel", what: "a stair in a space within a wall" },
      { feature: "passage-roof", what: "a roof over a space within a wall" },
    ]);
  });

  test("draws and places nothing of it and leaves the shell closed", () => {
    for (const lod of ["full", "reduced"] as const) {
      const { layout } = layOutAsFarAsBuilt(model, lod);
      const features = [
        ...layout.pieces.map((p) => p.feature),
        ...layout.placements.map((p) => p.feature),
      ];
      expect(features.filter((f) => inPassage.includes(f))).toEqual([]);
      expect(shellGaps(buildLayout(layout, bare))).toEqual([]);
    }
  });
});

describe("a mass that meets a wall", () => {
  function gapsBeside(
    origin: [number, number],
    rect: [number, number, number, number],
    bottom: number,
    top: number,
  ) {
    const model = modelOf(
      overCellar({ rect: [0, 0, 12, 12] }, origin, {
        masses: {
          m: { outline: { rect }, bottom, top, construction: "masonry.rubble" },
        },
      }),
    );
    return (["full", "reduced"] as const).map((lod) => {
      const { layout } = layOutAsFarAsBuilt(model, lod);
      return shellGaps(buildLayout(layout, bare));
    });
  }

  test("divides the wall's face where the mass meets it", () => {
    // The mass runs from the ground to 2 m, halfway into the room's south wall.
    for (const gaps of gapsBeside([1, 3], [3.4, -1.5, 1.2, 1.75], 0, 2)) {
      expect(gaps).toEqual([]);
    }
  });

  test("divides the wall's top where the mass rises past it", () => {
    // The mass runs from below the cellar's floor to above the wall's top, against the outer face of
    // the room's east wall.
    for (const gaps of gapsBeside([3, 3], [5.25, 1, 0.6, 1.5], -2, 3.5)) {
      expect(gaps).toEqual([]);
    }
  });
});

describe("mass solids", () => {
  const base = () => overCellar({ rect: [0, 0, 12, 12] }, [3, 3]);
  const massLook: Look = {
    ...bare,
    materials: {
      ...bare.materials,
      brick: { colour: [0.7, 0.3, 0.2] },
      stone: { colour: [0.6, 0.6, 0.6] },
      trim: { colour: [0.4, 0.4, 0.4] },
    },
    constructions: {
      "masonry.brick": {
        material: "brick",
        parts: {
          top: "trim",
          foot: "trim",
          end: "trim",
          reveal: "trim",
          sill: "trim",
          head: "trim",
        },
      },
      "masonry.rubble": {
        material: "stone",
        parts: { sill: "trim", reveal: "trim", head: "trim" },
      },
    },
  };

  const onPlane =
    (axis: number, at: number) =>
    ({ corners }: { corners: Vec3[] }) =>
      corners.every((p) => Math.abs((p[axis] as number) - at) < 1e-5);

  function expectBoxFaces(
    surface: ReturnType<typeof faces>,
    min: Vec3,
    max: Vec3,
  ) {
    for (const axis of [0, 1, 2] as const) {
      const a = ((axis + 1) % 3) as 0 | 1 | 2;
      const b = ((axis + 2) % 3) as 0 | 1 | 2;
      const area = (max[a] - min[a]) * (max[b] - min[b]);
      for (const sign of [-1, 1]) {
        const side = surface.filter(
          onPlane(axis, sign < 0 ? min[axis] : max[axis]),
        );
        for (const { corners, normal } of side) {
          expect(normal[axis]).toBeCloseTo(sign);
          for (const p of corners) {
            expect(p[a]).toBeGreaterThanOrEqual(min[a] - 1e-5);
            expect(p[a]).toBeLessThanOrEqual(max[a] + 1e-5);
            expect(p[b]).toBeGreaterThanOrEqual(min[b] - 1e-5);
            expect(p[b]).toBeLessThanOrEqual(max[b] + 1e-5);
          }
        }
        expect(total(side)).toBeCloseTo(area, 4);
      }
    }
  }

  test.each(["full", "reduced"] as const)(
    "attributes coincident mass faces to the mass surviving the cavity at %s detail",
    (lod) => {
      const volume = { outline: { rect: [1, 1, 1, 1] }, bottom: 0.4, top: 2 };
      for (const [carved, pier] of [
        ["a", "z"],
        ["z", "a"],
      ] as const) {
        const model = modelOf(
          overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
            masses: {
              [carved]: {
                ...volume,
                mode: "subtractive",
                construction: "masonry.rubble",
              },
              [pier]: {
                ...volume,
                mode: "additive",
                construction: "masonry.brick",
              },
            },
          }),
        );
        const built = buildLayout(
          checkedPartialLayout(model, lod).layout,
          massLook,
        );
        expect(built.pieces.some((p) => p.feature === carved)).toBe(false);
        for (const piece of built.pieces.filter((p) => p.feature === pier))
          expect(piece).toMatchObject({ part: "mass", material: "brick" });
        expectBoxFaces(
          faces(built, (p) => p.feature === pier),
          [4, 4, 0.4],
          [5, 5, 2],
        );
      }
    },
  );

  test.each(["full", "reduced"] as const)(
    "uses the construction's base material for every mass face at %s detail",
    (lod) => {
      const masses = {
        pier: {
          outline: { rect: [6, 1, 1, 1] },
          construction: "masonry.brick",
          mode: "additive",
          bottom: 0.4,
          top: 2,
        },
        block: {
          outline: { rect: [1, -1, 1, 2] },
          construction: "masonry.brick",
          mode: "subtractive",
          bottom: 0.2,
          top: 3.6,
        },
        lintel: {
          outline: { rect: [1, 3, 1, 2] },
          construction: "masonry.brick",
          mode: "subtractive",
          bottom: 0.2,
          top: 3.6,
        },
      };
      const model = modelOf(
        overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
          masses: {
            ...masses,
            "spare-block": { ...masses.block, construction: "masonry.rubble" },
            "spare-lintel": {
              ...masses.lintel,
              construction: "masonry.rubble",
            },
            "spare-pier": { ...masses.pier, construction: "masonry.rubble" },
          },
          room: { edges: ["w", "w", "open", "w"] },
        }),
      );
      const built = buildLayout(
        checkedPartialLayout(model, lod).layout,
        massLook,
      );

      for (const piece of built.pieces) {
        expect(piece.feature.startsWith("spare")).toBe(false);
        if (Object.hasOwn(masses, piece.feature)) {
          expect(piece).toMatchObject({ part: "mass", material: "brick" });
        } else {
          expect(piece.part).not.toBe("mass");
        }
      }
      expectBoxFaces(
        faces(built, (p) => p.feature === "pier"),
        [9, 4, 0.4],
        [10, 5, 2],
      );
      const front = faces(built, (p) => p.feature === "block")
        .filter(onPlane(1, 2))
        .filter((f) => f.normal[1] < -0.99);
      expect(total(front)).toBeCloseTo(3.4, 4);
      const lining = faces(built, (p) => p.feature === "lintel")
        .filter(onPlane(1, 7))
        .filter((f) => f.normal[1] < -0.99);
      expect(total(lining)).toBeCloseTo(2.5, 4);
      for (const { corners } of lining)
        for (const [x, , z] of corners) {
          expect(x).toBeGreaterThanOrEqual(4 - 1e-5);
          expect(x).toBeLessThanOrEqual(5 + 1e-5);
          expect(z).toBeGreaterThanOrEqual(0.2 - 1e-5);
          expect(z).toBeLessThanOrEqual(2.7 + 1e-5);
        }
      const adjoining = faces(
        built,
        (p) =>
          p.feature === "room:0" && p.part === "wall" && p.material === "stone",
      )
        .filter(onPlane(1, 2.75))
        .filter((f) => f.normal[1] < -0.99);
      expect(
        adjoining.some(({ corners }) =>
          corners.some(
            ([x, , z]) => Math.abs(x - 4) < 1e-5 && Math.abs(z - 0.2) < 1e-5,
          ),
        ),
      ).toBe(true);
    },
  );

  test.each(["full", "reduced"] as const)(
    "uses the backing wall's construction bands on an open-edge lining at %s detail",
    (lod) => {
      const fixture = fixtures["window through a wall and mass"]();
      const b = fixture.buildings.b;
      const file = {
        ...fixture,
        plot: {
          ...fixture.plot,
          walls: {
            facing: {
              path: [
                [3.5, 2],
                [7.5, 2],
              ],
              thickness: 0.4,
              top: 2.7,
              construction: "masonry.brick",
              bands: [{ from: 1.4, construction: "masonry.ashlar" }],
            },
          },
        },
        buildings: {
          b: {
            ...b,
            spaces: {
              ...b.spaces,
              room: { ...b.spaces.room, edges: ["open", null, null, null] },
            },
            masses: {
              core: {
                outline: { rect: [0.5, -0.9, 4, 0.9] },
                bottom: 0,
                top: 2.7,
                construction: "masonry.rubble",
              },
            },
          },
        },
      };
      expect(checkBuilding(JSON.stringify(file)).filter(isError)).toEqual([]);
      const { layout, unbuilt } = checkedPartialLayout(modelOf(file), lod);
      if (lod === "full") expect(unbuilt).toEqual([]);
      const reveal = (p: Piece) =>
        p.feature === "window" && p.part === "reveal";
      for (const [axis, at, brick, ashlar, stone] of [
        [2, 0.9, 0.4, 0, 0.8],
        [2, 1.9, 0, 0.4, 0.8],
        [0, 5, 0.2, 0.2, 0.8],
        [0, 6, 0.2, 0.2, 0.8],
      ] as const) {
        const plane = onPlane(axis, at);
        expect(total(faces(layout, reveal).filter(plane))).toBeCloseTo(1.2, 4);
        for (const [kind, expected] of [
          ["masonry.brick", brick],
          ["masonry.ashlar", ashlar],
          ["masonry.rubble", stone],
        ] as const) {
          const patches = faces(
            layout,
            (p) => reveal(p) && p.material === `construction:${kind}`,
          ).filter(plane);
          expect(total(patches)).toBeCloseTo(expected, 4);
          for (const { corners } of patches)
            for (const [, y, z] of corners) {
              if (kind === "masonry.rubble")
                expect(y).toBeGreaterThanOrEqual(2.2 - 1e-5);
              else {
                expect(y).toBeLessThanOrEqual(2.2 + 1e-5);
                if (kind === "masonry.brick")
                  expect(z).toBeLessThanOrEqual(1.4 + 1e-5);
                else expect(z).toBeGreaterThanOrEqual(1.4 - 1e-5);
              }
            }
        }
      }
    },
  );

  function stackedWindow(reverse: boolean, diagonal: boolean) {
    const fixture = fixtures["window through a wall and mass"]();
    const building = fixture.buildings.b;
    const extension = {
      outline: { rect: [1.5, -0.9, 2, 1] },
      mode: "subtractive",
    };
    const lower = {
      ...extension,
      construction: "masonry.brick",
      bottom: 0,
      top: 1.4,
    };
    const overlapping = { ...lower, construction: "masonry.rubble" };
    return modelOf({
      ...fixture,
      buildings: {
        b: {
          ...building,
          masses: {
            ...(reverse ? { overlapping, lower } : { lower, overlapping }),
            upper: {
              ...extension,
              construction: "masonry.rubble",
              bottom: 1.4,
              top: 2.7,
            },
            ...(diagonal
              ? {
                  recess: {
                    ...overlapping,
                    outline: {
                      points: [
                        [2.45, -0.65],
                        [2.8, -0.65],
                        [2.75, -0.4],
                      ],
                    },
                  },
                }
              : {}),
          },
        },
      },
    });
  }

  test.each(["full", "reduced"] as const)(
    "splits opening linings by backing at %s detail in either declaration order",
    (lod) => {
      for (const reverse of [false, true]) {
        const { layout } = checkedPartialLayout(
          stackedWindow(reverse, false),
          lod,
        );
        expect(shellGaps(buildLayout(layout, bare))).toEqual([]);
        const built = buildLayout(layout, massLook);
        expect(built.pieces.some((p) => p.feature === "overlapping")).toBe(
          false,
        );
        const matches = (piece: Piece) =>
          piece.feature === "window" && piece.part === "reveal";
        const lining = faces(built, matches);
        for (const [i, { corners }] of lining.entries())
          expect(
            lining
              .slice(i + 1)
              .some((other) => coplanarOverlap(corners, other.corners)),
          ).toBe(false);
        expect(
          mismatchedEdges(
            layout,
            (e) => e.feature === "window" && e.part === "reveal",
          ),
        ).toEqual([]);
        for (const [axis, at, brick, stone] of [
          [2, 0.9, 0.65, 0],
          [2, 1.9, 0, 0.65],
          [0, 5, 0.325, 0.325],
          [0, 6, 0.325, 0.325],
        ] as const) {
          const plane = onPlane(axis, at);
          expect(total(lining.filter(plane))).toBeCloseTo(1.15, 4);
          for (const [material, area] of [
            ["trim", 0.5],
            ["brick", brick],
            ["stone", stone],
          ] as const) {
            const patch = faces(
              built,
              (p) => matches(p) && p.material === material,
            ).filter(plane);
            expect(total(patch)).toBeCloseTo(area, 4);
            for (const { corners } of patch)
              for (const [, y, z] of corners) {
                if (material === "trim")
                  expect(y).toBeGreaterThanOrEqual(2.75 - 1e-5);
                else expect(y).toBeLessThanOrEqual(2.75 + 1e-5);
                if (material === "brick")
                  expect(z).toBeLessThanOrEqual(1.4 + 1e-5);
                if (material === "stone")
                  expect(z).toBeGreaterThanOrEqual(1.4 - 1e-5);
              }
          }
        }
      }
    },
  );

  test.each(["full", "reduced"] as const)(
    "a bounded backing edge behind the opening leaves its mouth intact at %s detail",
    (lod) => {
      const layout = (diagonal: boolean) =>
        checkedPartialLayout(stackedWindow(false, diagonal), lod).layout;
      const mouth = (shell: Layout) =>
        [
          ...new Set(
            faces(shell, (p) => p.feature === "window" && p.part === "reveal")
              .flatMap(({ corners }) => corners)
              .filter(([, y]) => Math.abs(y - 2.1) < 1e-5)
              .map((p) => p.map((n) => Math.round(n * 1e5)).join(",")),
          ),
        ].sort();
      const baseline = mouth(layout(false));
      expect(baseline.length).toBeGreaterThan(0);
      const withDiagonal = layout(true);
      expect(mouth(withDiagonal)).toEqual(baseline);
      expect(
        mismatchedEdges(
          withDiagonal,
          (e) => e.feature === "window" && e.part === "reveal",
        ),
      ).toEqual([]);
    },
  );

  test.each(["stepped", "round"])(
    "reports a %s masonry face across an opening",
    (shape) => {
      const fixture = fixtures["window through a wall and mass"]();
      const b = fixture.buildings.b;
      const outline =
        shape === "round"
          ? { circle: [2.5, 0, 1] }
          : { rect: [1.5, -0.2, 2, 1] };
      const model = modelOf({
        ...fixture,
        buildings: {
          b: {
            ...b,
            masses: {
              breast: {
                outline,
                mode: "additive",
                bottom: 0,
                top: shape === "round" ? 2.7 : 1.5,
              },
            },
          },
        },
      });
      const { layout, unbuilt } = makeLayout(model, "full");
      expect(unbuilt).toContainEqual({
        feature: "window",
        what: "an opening through a varying masonry face",
      });
      expect(layout.placements.some((p) => p.feature === "window")).toBe(false);
    },
  );

  function pitchedCavity() {
    const fixture = overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
      room: { ceiling: "roof" },
      roofs: {
        r: {
          kind: "pitched",
          over: "room",
          eaves: 2,
          slopes: [56.31, null, 56.31, null],
        },
      },
      masses: {
        block: { outline: { rect: [1, 0.4, 0.6, 1.2] }, bottom: 0, top: 5.5 },
      },
    });
    return modelOf({
      ...fixture,
      buildings: {
        b: {
          ...fixture.buildings.b,
          levels: { ...fixture.buildings.b.levels, section: 2 },
        },
      },
    });
  }

  test("the side of a subtractive mass starts at the pitched roof", () => {
    const { layout } = checkedPartialLayout(pitchedCavity(), "full");
    const side = faces(layout, (p) => p.feature === "block").filter(
      (f) => f.normal[0] > 0.99,
    );
    expect(total(side)).toBeCloseTo(2.4);
    expect(
      side
        .flatMap((f) => f.corners)
        .every(([, y, z]) => z + 1e-5 >= 2 + 1.5 * (y - 3)),
    ).toBe(true);
  });

  test("the plan masks subtractive masonry only on the uphill side of the roof contour", () => {
    const svg = drawPlans(pitchedCavity()).find(
      (plan) => plan.level === "section",
    )?.svg;
    const view = new View([0, 0], [12, 12]);
    const mask = svg?.match(/<mask id="mass-cut-0">.*?<\/mask>/)?.[0];
    expect(mask).toContain(view.point([4.6, 3.8]).join(","));
    expect(mask).not.toContain(view.point([4, 3.4]).join(","));
  });

  test("a domed roof bounds the same subtractive cavity in the wall and plan", () => {
    const fixture = overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
      room: { ceiling: "roof" },
      roofs: {
        r: {
          kind: "dome",
          outline: { circle: [2.5, 2, 2] },
          eaves: 2,
          rise: 1.8,
        },
      },
      masses: {
        block: { outline: { rect: [2.5, 0.3, 0.2, 1.3] }, bottom: 0, top: 4 },
      },
    });
    const model = modelOf({
      ...fixture,
      buildings: {
        b: {
          ...fixture.buildings.b,
          levels: { ...fixture.buildings.b.levels, section: 2 },
        },
      },
    });
    const { layout } = checkedPartialLayout(model, "full");
    const side = faces(layout, (p) => p.feature === "block").filter(
      (f) => f.normal[0] > 0.99,
    );
    expect(
      side.some((f) => f.corners.some(([, , z]) => z > 2.5 && z < 3.8)),
    ).toBe(true);
    const svg = drawPlans(model).find((plan) => plan.level === "section")?.svg;
    const mask = svg?.match(/<mask id="mass-cut-0">.*?<\/mask>/)?.[0];
    expect(mask).toBeDefined();
    expect(mask).not.toContain(
      new View([0, 0], [12, 12]).point([5.5, 3.3]).join(","),
    );
  });

  test.each(["barrel", "flat.beamed"])(
    "a %s ceiling clears an additive pier",
    (kind) => {
      const model = modelOf(
        overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
          room: {
            ceiling:
              kind === "barrel"
                ? { kind, springing: 1.8, top: 2.7 }
                : { kind, top: 2.7 },
          },
          masses: {
            pier: {
              outline: { rect: [1, 1, 3, 2] },
              mode: "additive",
              bottom: 0,
              top: 2.9,
            },
          },
        }),
      );
      const built = buildLayout(checkedLayout(model, "full"), plain);
      const ceiling = trianglesOf(
        built.buffers,
        built.pieces.filter((p) => p.kind === kind && p.part === "ceiling"),
      );
      expect(ceiling.length).toBeGreaterThan(0);
      const cells = penetrationCells({
        outline: [
          [4, 4],
          [7, 4],
          [7, 6],
          [4, 6],
        ],
        bottom: 0,
        top: 2.9,
      });
      expect(
        ceiling.some(({ corners }) => crossesMasonry(corners, cells)),
      ).toBe(false);
    },
  );

  test("a passage through a wall with only additive masonry is reported as unbuilt", () => {
    const fixture = overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
      spaces: {
        passage: {
          level: "ground",
          inWall: true,
          edges: "open",
          outline: { rect: [1, -0.7, 0.8, 1.4] },
          ceiling: { kind: "flat", top: 2.2 },
        },
      },
      masses: {
        pier: {
          mode: "additive",
          outline: { rect: [1, -0.3, 0.2, 0.2] },
          bottom: 0,
          top: 1,
        },
      },
    });
    const { layout, unbuilt } = checkedPartialLayout(modelOf(fixture), "full");
    expect(unbuilt).toContainEqual({
      feature: "passage",
      what: "a space within a wall",
    });
    expect(layout.pieces.some((p) => p.feature === "passage")).toBe(false);
  });

  test("a carved mass does not cover an additive mass's underside", () => {
    const model = modelOf(
      overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
        masses: {
          lower: { outline: { rect: [1, 1, 2, 2] }, bottom: 0, top: 2 },
          upper: {
            outline: { rect: [1.5, 1.5, 1, 1] },
            mode: "additive",
            bottom: 2,
            top: 2.6,
          },
        },
      }),
    );
    const layout = checkedLayout(model, "full");
    expect(
      total(
        faces(layout, (p) => p.feature === "upper").filter(
          (f) => f.normal[2] < -0.99,
        ),
      ),
    ).toBeCloseTo(1);
  });

  test.each([0, 3.04])(
    "a short roof penetration starting at %s uses the available height for flashing",
    (bottom) => {
      const model = modelOf(
        overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
          masses: {
            pier: {
              outline: { rect: [1, 1, 1, 1] },
              mode: "additive",
              bottom,
              top: 3.15,
            },
          },
        }),
      );
      const built = buildLayout(checkedLayout(model, "full"), plain);
      expect(built.missing).toEqual([]);
      const lead = faces(
        built,
        (p) => p.feature === "r" && p.material === "lead",
      ).flatMap((f) => f.corners);
      expect(Math.max(...lead.map((p) => p[2]))).toBeCloseTo(3.15);
    },
  );

  test.each(["subtractive", "additive"])(
    "a fixture sits on the exposed face of %s masonry",
    (mode) => {
      const fixture = overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
        room: mode === "additive" ? { edges: ["open", "w", "w", "w"] } : {},
        masses: {
          breast: {
            outline: { rect: [0.6, -0.3, 1, 1.35] },
            mode,
            bottom: 0,
            top: 1.5,
          },
        },
      });
      const b = fixture.buildings.b;
      const model = modelOf({
        ...fixture,
        buildings: {
          b: {
            ...b,
            openings: {},
            fixtures: {
              seat: {
                kind: "monument",
                on: "room",
                in: "room",
                edge: 0,
                at: 1.1,
                face: "inside",
                depth: 0.2,
                width: 0.25,
                height: 0.3,
              },
            },
          },
        },
      });
      const { layout } = checkedPartialLayout(model, "full");
      expect(
        layout.placements.find((p) => p.feature === "seat")?.frame.origin[1],
      ).toBeCloseTo(mode === "additive" ? 4.15 : 3.35);
    },
  );

  test.each([undefined, "subtractive", "additive"] as const)(
    "an enclosed room and a mass with mode %s",
    (mode) => {
      const model = modelOf(
        overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
          masses: {
            pier: {
              outline: { rect: [1, 1, 0.7, 0.8] },
              bottom: 0,
              top: 2.7,
              ...(mode === undefined ? {} : { mode }),
            },
          },
        }),
      );
      const layout = checkedLayout(model, "full");
      expect(faces(layout, (p) => p.feature === "pier").length > 0).toBe(
        mode === "additive",
      );
      expect(
        total(
          faces(layout, (p) => p.feature === "room" && p.part === "ceiling"),
        ),
      ).toBeCloseTo(4.5 * 3.5 - (mode === "additive" ? 0.7 * 0.8 : 0));
      const plan =
        drawPlans(model).find((plan) => plan.level === "ground")?.svg ?? "";
      expect(plan).toContain('fill="#666"');
      expect(plan.includes('mask="url(#mass-cut-0)"')).toBe(
        mode !== "additive",
      );
      expect(shellGaps(buildLayout(layout, bare))).toEqual([]);
    },
  );
  function chimney(pitched: boolean) {
    const fixture = overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
      masses: {
        chimney: {
          mode: "additive",
          outline: { rect: [0.5, -0.1, 1.3, 0.9] },
          bottom: 0,
          top: 7.5,
        },
      },
      spaces: {
        upper: {
          level: "upper",
          outline: { rect: [0, 0, 5, 4] },
          ceiling: { kind: "flat", top: 5.75 },
        },
      },
      roofs: {
        r: pitched
          ? {
              kind: "pitched",
              over: "upper",
              eaves: 6,
              slopes: [35, null, 35, null],
            }
          : { kind: "flat", over: "upper", eaves: 6 },
      },
    });
    const b = fixture.buildings.b;
    return {
      ...fixture,
      types: {
        ...fixture.types,
        fixtures: {
          embers: { kind: "fire", width: 0.3, depth: 0.2, height: 0.2 },
        },
      },
      buildings: {
        b: {
          ...b,
          levels: { ...b.levels, upper: 3 },
          openings: {
            ...b.openings,
            fireplace: {
              on: "room",
              edge: 0,
              at: 1.15,
              face: "inside",
              width: 0.65,
              height: 0.75,
              sill: 0.1,
              kind: "fireplace",
              depth: 0.35,
            },
          },
          fixtures: {
            fire: {
              type: "embers",
              in: "room",
              on: "room",
              edge: 0,
              at: 1.15,
              face: "inside",
              base: 0.1,
            },
          },
        },
      },
    };
  }
  test.each(["eaves", "slope", "ridge", "valley"] as const)(
    "flashes every face of a stack through a %s",
    (where) => {
      const input = chimney(true);
      const b = input.buildings.b;
      const atEaves = where === "eaves" || where === "slope";
      const roof = { kind: "pitched", over: "upper", eaves: 6 };
      const roofs =
        where === "valley"
          ? {
              r: {
                kind: "pitched",
                outline: { rect: [0.4, 0.4, 4.2, 3.2] },
                eaves: 6,
                slopes: [35, null, null, null],
              },
              other: {
                kind: "pitched",
                outline: { rect: [0.4, 0.4, 4.2, 3.2] },
                eaves: 6,
                slopes: [null, null, 35, null],
              },
            }
          : {
              r: {
                ...roof,
                slopes: [35, null, 35, null],
                overhang: where === "eaves" ? 0 : 0.3,
              },
            };
      const model = modelOf({
        ...input,
        buildings: {
          b: {
            ...b,
            roofs,
            openings: atEaves ? b.openings : { d: b.openings.d },
            fixtures: atEaves ? b.fixtures : {},
            masses: atEaves
              ? b.masses
              : {
                  stack: {
                    outline: { rect: [2.5, 1.55, 1.3, 0.9] },
                    bottom: 5,
                    top: 9,
                    mode: "additive",
                  },
                },
          },
        },
      });
      for (const lod of ["full", "reduced"] as const) {
        const { layout, unbuilt } = makeLayout(model, lod);
        expect(
          unbuilt.filter(
            ({ feature }) => feature === "r" || feature === "other",
          ),
        ).toEqual([]);
        const joints = checkRoofMasonry(model, layout, unbuilt);
        expect(new Set(joints.map(({ face }) => face))).toEqual(
          new Set(where === "eaves" ? [1, 2, 3] : [0, 1, 2, 3]),
        );
        if (where === "valley")
          for (const face of [1, 3])
            expect(
              new Set(
                joints.filter((j) => j.face === face).map(({ roof }) => roof),
              ),
            ).toEqual(new Set(["r", "other"]));
        if (where === "ridge")
          for (const face of [1, 3])
            expect(
              new Set(
                joints.filter((j) => j.face === face).map(({ facet }) => facet),
              ).size,
            ).toBe(2);
      }
    },
  );

  test.each(["covering", "flashing", "a gap in flashing"])(
    "the roof assertion detects missing %s",
    (part) => {
      const model = modelOf(chimney(true));
      const { layout, unbuilt } = makeLayout(model, "full");
      const look: Look = {
        ...plain,
        kinds: {
          ...plain.kinds,
          roof: {
            pitched: {
              make(p, context, buffers) {
                plain.kinds.roof?.pitched?.make(p, context, buffers);
                if (part === "covering") {
                  // Drop one covering triangle and leave the rest of the roof in place.
                  context.outside["roof-tile"]?.indices.splice(0, 3);
                  return;
                }
                const lead = context.outside.lead;
                if (lead === undefined) return;
                if (part === "a gap in flashing") {
                  const firstUpstand = lead.indices.findIndex(
                    (vertex) =>
                      Math.abs(lead.normals[vertex * 3 + 2] as number) < 1e-5,
                  );
                  if (firstUpstand >= 0) lead.indices.splice(firstUpstand, 3);
                  return;
                }
                // Keep the aprons and remove only the vertical flashing.
                lead.indices = lead.indices.filter(
                  (vertex) =>
                    Math.abs(lead.normals[vertex * 3 + 2] as number) > 1e-5,
                );
              },
            },
          },
        },
      };
      expect(() => checkRoofMasonry(model, layout, unbuilt, look)).toThrow(
        /missing.*(covering|flashing)/,
      );
    },
  );

  test("the isolation assertion detects changed bands without changed findings", () => {
    const model = modelOf(chimney(false));
    expect(() =>
      checkMassIsolation(model, (input) => {
        const derived = deriveWalls(input);
        if (input !== model)
          for (const stretch of derived.walls.stretches)
            for (const band of stretch.bands)
              if (band.stands.is === "wall")
                band.stands.wall = {
                  ...band.stands.wall,
                  construction: "timber-frame",
                };
        return derived;
      }),
    ).toThrow(/changed wall bands/);
  });
  const fixtures = {
    "freestanding mass": () =>
      overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
        masses: {
          pier: {
            mode: "additive",
            outline: { rect: [1, 1, 0.7, 0.8] },
            bottom: 0,
            top: 2.7,
          },
        },
      }),
    "chimney breast through a flat roof": () => chimney(false),
    "chimney breast through a pitched roof": () => chimney(true),
    "window through a wall and mass": () => {
      const fixture = overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
        masses: {
          pier: { outline: { rect: [1.5, -0.9, 2, 1] }, bottom: 0, top: 2.7 },
        },
      });
      return {
        ...fixture,
        buildings: {
          b: {
            ...fixture.buildings.b,
            openings: {
              d: { ...fixture.buildings.b.openings.d, edge: 2 },
              window: {
                on: "room",
                edge: 0,
                at: 2.5,
                width: 1,
                height: 1,
                sill: 0.9,
                kind: "window",
              },
            },
          },
        },
      };
    },
    "podium and cellar": () => {
      const fixture = base();
      const b = fixture.buildings.b;
      return {
        ...fixture,
        buildings: {
          b: {
            ...b,
            levels: {
              ...b.levels,
              podium: { height: 1, solid: true, from: -2 },
            },
            spaces: {
              ...b.spaces,
              room: { ...b.spaces.room, level: "podium" },
              cellar: {
                ...b.spaces.cellar,
                outline: { rect: [1, 1, 3, 2] },
                ceiling: { kind: "flat", top: 0.5 },
              },
            },
            openings: { d: { ...b.openings.d, edge: 2, height: 1.5 } },
          },
        },
      };
    },
  };
  for (const [name, fixture] of Object.entries(fixtures)) {
    for (const lod of ["full", "reduced"] as const) {
      test(`${name} is closed at ${lod} detail`, () => {
        const input = fixture();
        expect(checkBuilding(JSON.stringify(input)).filter(isError)).toEqual(
          [],
        );
        const { layout, unbuilt } = checkedPartialLayout(modelOf(input), lod);
        expect(unbuilt.map((u) => u.what)).toEqual(
          lod === "full" ? [] : ["the caps of the reduced level of detail"],
        );
        expect(buildLayout(layout, plain).missing).toEqual([]);
        expect(shellGaps(buildLayout(layout, bare))).toEqual([]);
      });
    }
  }

  for (const pitched of [false, true]) {
    test(`the fire sits on the fireplace's rear face under a ${pitched ? "pitched" : "flat"} roof`, () => {
      const layout = checkedLayout(modelOf(chimney(pitched)), "full");
      const fire = layout.placements.find((p) => p.feature === "fire");
      expect(fire?.frame.origin[1]).toBeCloseTo(3 + 0.8 - 0.35 + 0.1);
      const roof = buildLayout(layout, plain);
      expect(
        trianglesOf(roof.buffers, roof.pieces).some(
          ({ piece, corners }) =>
            piece.feature === "r" &&
            piece.material === "lead" &&
            corners.every(([x]) => Math.abs(x - (3.5 - 0.005)) < 1e-5),
        ),
      ).toBe(true);
      const kind = pitched ? "pitched" : "flat";
      const original = plain.kinds.roof?.[kind];
      if (original === undefined) throw new Error(`Missing ${kind} roof kind`);
      const ignoringPenetrations: Look = {
        ...plain,
        kinds: {
          ...plain.kinds,
          roof: {
            ...plain.kinds.roof,
            [kind]: {
              make(input, context, buffers) {
                if (!("facets" in input))
                  throw new Error("Expected roof facets");
                const { penetrations: _, ...uncut } = input;
                original.make(uncut, context, buffers);
              },
            },
          },
        },
      };
      expect(buildLayout(layout, ignoringPenetrations).missing).toContainEqual({
        feature: "r",
        kind,
        reason: {
          type: "invalid",
          message: expect.stringContaining(
            "crosses a roof's masonry penetration",
          ),
        },
      });
    });
  }

  test("plans cut the podium using the masonry outline from the shell", () => {
    const model = modelOf(fixtures["podium and cellar"]());
    const { layout } = layoutOf(model, deriveWalls(model).walls, () => {});
    expect(layout.plan.masses).toMatchObject([
      {
        id: "room",
        mode: "subtractive",
        bottom: -2,
        top: 1,
        box: { min: [2.75, 2.75], max: [8.25, 7.25] },
      },
    ]);
    const plans = drawPlans(model);
    expect(plans.find((plan) => plan.level === "street")?.svg).not.toContain(
      'fill="#666"',
    );
    expect(plans.find((plan) => plan.level === "cellar")?.svg).toContain(
      'mask="url(#mass-cut-0)"',
    );
  });

  test("the window filling shares the extended cut's thickness", () => {
    const model = modelOf(fixtures["window through a wall and mass"]());
    const layout = checkedLayout(model, "full");
    expect(layout.placements.find((p) => p.feature === "window")).toMatchObject(
      {
        group: "opening",
        hole: { depth: 1.15 },
      },
    );
  });
});

describe("a gate open to the top of a free-standing wall", () => {
  const layout = layOut(modelOf(hutAndYard({})), "full");

  test("has no head over it and leaves the wall's top open", () => {
    const head = faces(layout, (p) => p.feature === "gate").filter(
      (f) => Math.abs(f.normal[2]) > 0.99 && f.corners.some((c) => c[2] > 1e-6),
    );
    expect(head).toEqual([]);
    const top = faces(layout, (p) => p.feature === "yard-wall").filter(
      (f) => f.normal[2] > 0.99,
    );
    // The top is 11 m by 0.4 m, less the gate's 1.5 m.
    expect(total(top)).toBeCloseTo((11 - 1.5) * 0.4, 4);
  });
});

describe("a railing round a shaft enclosed on every side", () => {
  test("runs round it in one closed run", () => {
    const layout = layOut(modelOf(hallAndStore({})), "full");
    const railing = layout.placements.find(
      (p) => p.feature === "hatch" && p.group === "construction",
    ) as RailingPlacement;
    expect(railing.runs).toHaveLength(1);
    const foot = railing.runs[0]?.foot as Vec3[];
    expect(foot[0]).toEqual(foot[foot.length - 1] as Vec3);
    expect(foot).toHaveLength(5);
  });
});

describe("fallbacks", () => {
  const built = buildLayout(layOut(modelOf(hallAndStore({})), "full"), bare);

  test("mark each face of an opening's block by the side it faces", () => {
    const window = built.pieces.filter(
      (p) => p.feature === "win" && p.fallback,
    );
    expect(window.map((p) => p.side).sort()).toEqual(["inside", "outside"]);
    const inner = faces(
      built,
      (p) => p.feature === "win" && p.fallback === true && p.side === "inside",
    );
    // Only the face towards the hall, +y, is inside.
    expect(inner.every((f) => f.normal[1] > 0.99)).toBe(true);
  });

  test("leave nothing out of the buffers", () => {
    expect(checkPieces(built)).toEqual([]);
    for (const buffer of Object.values(built.buffers)) {
      expect(checkMesh(buffer)).toEqual([]);
    }
  });
});

test("the reduced level of detail is reported as not built", () => {
  const model = modelOf(jettied);
  expect(() => layOut(model, "reduced")).toThrow(UnbuiltError);
});
