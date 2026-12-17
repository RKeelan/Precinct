import { describe, expect, test } from "bun:test";
import { parseBuilding } from "../format/parse.ts";
import type { Layout, Look, Piece, RailingPlacement, Vec3 } from "../look.ts";
import { checkMesh, checkPieces } from "../mesh/data.ts";
import { resolve } from "../model/resolve.ts";
import type { BuildingModel } from "../model/types.ts";
import { buildLayout } from "./build.ts";
import { layOut, UnbuiltError } from "./index.ts";
import { shellGaps, trianglesOf } from "./test-closure.ts";

function modelOf(json: unknown): BuildingModel {
  const parsed = parseBuilding(json);
  if (!parsed.ok) throw new Error("the building does not parse");
  const resolved = resolve(parsed.file);
  if (!resolved.ok) throw new Error("the building does not resolve");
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
  return shellGaps(model, buildLayout(layOut(model, "full"), bare));
}

describe("the closure check", () => {
  test("leaves out only the edges that lie along the plot's outline at ground level", () => {
    // One triangle in the plot's corner: two of its edges lie along the outline, and the third
    // crosses the plot. A second, raised off the ground, lies over the outline.
    const positions = new Float32Array([
      0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1,
    ]);
    const buffer = {
      positions,
      normals: new Float32Array(positions.length),
      uvs: new Float32Array((positions.length / 3) * 2),
      colours: new Float32Array((positions.length / 3) * 4),
      indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
    };
    const gaps = shellGaps(modelOf(jettied), {
      buffers: { earth: buffer },
      pieces: [
        {
          feature: "f",
          part: "ground",
          material: "earth",
          side: "outside",
          start: 0,
          count: 6,
        },
      ],
    });
    expect(gaps.map((g) => [g.a, g.b])).toEqual([
      [
        [1, 0, 0],
        [0, 1, 0],
      ],
      [
        [0, 0, 1],
        [1, 0, 1],
      ],
      [
        [1, 0, 1],
        [0, 1, 1],
      ],
      [
        [0, 1, 1],
        [0, 0, 1],
      ],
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
});

describe("a window splayed on the inside", () => {
  const layout = layOut(modelOf(hallAndStore({})), "full");
  const reveals = faces(
    layout,
    (p) => p.feature === "win" && p.part === "reveal",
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
