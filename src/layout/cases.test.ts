import { describe, expect, test } from "bun:test";
import { parseBuilding } from "../format/parse.ts";
import type { Layout, Look, Piece, RailingPlacement, Vec3 } from "../look.ts";
import plain from "../looks/plain/index.ts";
import { checkMesh, checkPieces } from "../mesh/data.ts";
import { resolve } from "../model/resolve.ts";
import type { BuildingModel } from "../model/types.ts";
import { buildLayout } from "./build.ts";
import { layOut, layOutAsFarAsBuilt, UnbuiltError } from "./index.ts";
import { shellGaps, trianglesOf } from "./test-closure.ts";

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
function faces(
  layout: Pick<Layout, "buffers" | "pieces">,
  matches: (piece: Piece) => boolean,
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

      test("close whatever the neighbouring cellar's floor", () => {
        for (const floor of [undefined, -2.8, -3.5]) closed(model(floor));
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

  test("is closed where it meets the walls, curving either way, at both levels of detail", () => {
    for (const bulge of [0.4, -0.4, 1]) {
      for (const lod of ["full", "reduced"] as const) {
        const { layout } = layOutAsFarAsBuilt(model(bulge), lod);
        expect(shellGaps(buildLayout(layout, bare))).toEqual([]);
      }
    }
  });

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

describe("a round tower that touches a straight wall", () => {
  test("is closed where its face meets the wall's, at both levels of detail", () => {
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
      const { layout } = layOutAsFarAsBuilt(model, lod);
      expect(shellGaps(buildLayout(layout, bare))).toEqual([]);
    }
  });
});

describe("a round room over a round cellar", () => {
  const round = (origin: [number, number]) =>
    modelOf(
      overCellar({ rect: [0, 0, 12, 12] }, origin, {
        cellar: { outline: { circle: [3, 3, 3] } },
        room: { outline: { circle: [3, 3, 3] } },
      }),
    );

  test("is closed at both levels of detail, inside the plot and tangent to its edge", () => {
    for (const origin of [
      [3, 3],
      [0, 3],
    ] as [number, number][]) {
      for (const lod of ["full", "reduced"] as const) {
        // The door is a hole in a curved wall, which is not built; the wall stands whole. Nor are
        // the caps of the reduced level of detail.
        const { layout, unbuilt } = layOutAsFarAsBuilt(round(origin), lod);
        expect(unbuilt.map((u) => u.feature)).toEqual(
          lod === "full" ? ["d"] : ["over-cellar", "d"],
        );
        expect(shellGaps(buildLayout(layout, bare))).toEqual([]);
      }
    }
  });

  test("is closed at its seam when small and thick-walled", () => {
    const tight = { outline: { circle: [2, 2, 1] }, edges: ["thick"] };
    const model = modelOf(
      overCellar({ rect: [0, 0, 12, 12] }, [3, 3], {
        cellar: tight,
        room: tight,
      }),
    );
    for (const lod of ["full", "reduced"] as const) {
      const { layout } = layOutAsFarAsBuilt(model, lod);
      expect(shellGaps(buildLayout(layout, bare))).toEqual([]);
    }
  });

  test("has the outer faces of its curved walls", () => {
    const { layout } = layOutAsFarAsBuilt(round([3, 3]), "full");
    // Each facet of the room's wall faces away from the centre, at (6, 6) in the plot.
    const outer = faces(
      layout,
      (p) => p.feature.startsWith("room:") && p.side === "outside",
    ).filter((f) => {
      const [x, y] = f.corners[0];
      const out = (x - 6) * f.normal[0] + (y - 6) * f.normal[1];
      return Math.abs(f.normal[2]) < 1e-6 && out > 3;
    });
    // The outer face stands from the ground to the eaves, all round a circle 3.25 m across.
    const height = 3;
    expect(total(outer)).toBeGreaterThan(0.99 * 2 * Math.PI * 3.25 * height);
    expect(total(outer)).toBeLessThan(2 * Math.PI * 3.25 * height);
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
  /** The gaps in the shell, given a mass, which is not built, with its box in the plot's frame. */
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
    const x = [origin[0] + rect[0], origin[0] + rect[0] + rect[2]];
    const y = [origin[1] + rect[1], origin[1] + rect[1] + rect[3]];
    const near = (v: number, list: number[]) =>
      list.some((w) => Math.abs(v - w) < 1e-6);
    const inBox = (p: Vec3) =>
      [x, y, [bottom, top]].every(
        ([lo, hi], k) =>
          (p[k] as number) > (lo as number) - 1e-6 &&
          (p[k] as number) < (hi as number) + 1e-6,
      );
    // A gap the mass would close lies in one of the sides, the foot or the top of its box.
    const onBox = ({ a, b }: { a: Vec3; b: Vec3 }) =>
      inBox(a) &&
      inBox(b) &&
      ((near(a[0], x) && near(b[0], [a[0]])) ||
        (near(a[1], y) && near(b[1], [a[1]])) ||
        (near(a[2], [bottom, top]) && near(b[2], [a[2]])));
    return (["full", "reduced"] as const).map((lod) => {
      const { layout } = layOutAsFarAsBuilt(model, lod);
      const gaps = shellGaps(buildLayout(layout, bare));
      return { gaps: gaps.length, off: gaps.filter((g) => !onBox(g)) };
    });
  }

  test("divides the wall's face where the mass meets it", () => {
    // The mass runs from the ground to 2 m, halfway into the room's south wall.
    for (const { gaps, off } of gapsBeside(
      [1, 3],
      [3.4, -1.5, 1.2, 1.75],
      0,
      2,
    )) {
      expect(gaps).toBeGreaterThan(0);
      expect(off).toEqual([]);
    }
  });

  test("divides the wall's top where the mass rises past it", () => {
    // The mass runs from below the cellar's floor to above the wall's top, against the outer face of
    // the room's east wall.
    for (const { gaps, off } of gapsBeside(
      [3, 3],
      [5.25, 1, 0.6, 1.5],
      -2,
      3.5,
    )) {
      expect(gaps).toBeGreaterThan(0);
      expect(off).toEqual([]);
    }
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
