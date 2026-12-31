import { describe, expect, test } from "bun:test";
import { checkBuilding } from "../check.ts";
import {
  type OpenEdge,
  openEdges,
  trianglesOf,
} from "../layout/test-closure.ts";
import { holesFromAbove, overlaps } from "../layout/test-outdoor.ts";
import {
  describeProblems,
  sightlineProblems,
  viewDifferences,
} from "../layout/test-sightlines.ts";
import {
  arrange,
  inRing,
  isSliverThroughout,
  ringSegments,
} from "../layout/arrangement.ts";
import { contextOf } from "../layout/context.ts";
import { edgePoints } from "../layout/facet.ts";
import { build } from "../layout/build.ts";
import type { PathPoint } from "../format/building.ts";
import type { LandmarkClass } from "../format/landmark.ts";
import type { ExteriorPair, Model, Vec3 } from "../look.ts";
import plain from "../looks/plain/index.ts";
import { type Frame, pointOut } from "../model/frames.ts";
import { distanceTo } from "../model/region.ts";
import type { BuildingModel } from "../model/types.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import type { Point } from "../model/vector.ts";
import { placementRecord } from "./index.ts";
import { checkLimits, landmarkReport } from "./budget.ts";
import { offRing } from "./rings.ts";
import {
  along,
  bulging,
  type Curve,
  curvedPlot,
  type Features,
  shapes,
  strip,
  wedge,
} from "./test-curved-plots.ts";
import { drawn } from "./test-landmarks.ts";

const sorted = (points: Iterable<string>) => [...new Set(points)].sort();

/** The places in plan of a drawing's corners that lie on the curved sides of the plot. */
function rimOf(model: BuildingModel, drawing: Model): string[] {
  const arcs = model.plot.outline.edges.filter(({ shape }) => shape === "arc");
  return sorted(
    trianglesOf(drawing.buffers, drawing.pieces).flatMap(({ corners }) =>
      corners.flatMap(([x, y]) =>
        arcs.some((arc) => distanceTo(arc, [x, y]) < 1e-4)
          ? [`${x.toFixed(4)},${y.toFixed(4)}`]
          : [],
      ),
    ),
  );
}

/**
 * The edges along the plot's curved sides that no face closes. The ground ends at the plot's edge, and
 * so does whatever stands across it, where it meets the ground.
 */
function cracks(model: BuildingModel, drawing: Model): string[] {
  const { plot } = contextOf(model, "full");
  const arcs = model.plot.outline.edges.filter(({ shape }) => shape === "arc");
  const beside = ([x, y]: Vec3) =>
    arcs.some((arc) => distanceTo(arc, [x, y]) < 0.35);
  // An arc written to the millimetre can be a little to either side of the edge.
  const beyond = ([x, y]: Vec3) =>
    !inRing([x, y], plot) || offRing([x, y], plot) < 0.003;
  const low = ({ a, b }: OpenEdge) => Math.max(a[2], b[2]) < 1e-4;
  return openEdges(
    trianglesOf(drawing.buffers, drawing.pieces),
    TOLERANCE,
    (edge) =>
      edge.part !== "opening" &&
      edge.part !== "roof" &&
      beside(edge.a) &&
      beside(edge.b) &&
      !(low(edge) && (beyond(edge.a) || beyond(edge.b))),
  ).map(
    ({ a, b, part, feature }) =>
      `${drawing.lod}: ${part}/${feature} is open from ${a.map((x) => x.toFixed(3))} to ${b.map((x) => x.toFixed(3))}`,
  );
}

function problemsOf(model: BuildingModel, pair: ExteriorPair): string[] {
  // An exterior drawing leaves out the earth below the plot.
  const whole = build(model, plain, "full");
  const full = {
    ...whole,
    pieces: whole.pieces.filter(({ part }) => part !== "earth"),
  };
  const { min, max } = boundsOf(pair.near);
  // Beside the hut, which is clear of everything that stands along the curves.
  const hut = model.buildings.get("hut")?.frame as Frame;
  const yard: Vec3 = [...pointOut(hut, [-3, -1]), 1.7];
  const view = {
    eyes: [
      yard,
      [min[0] - 2, min[1] - 2, 5],
      [max[0] + 2, max[1] + 2, 9],
    ] as Vec3[],
    bounds: [min, max] as [Vec3, Vec3],
    rays: 300,
  };
  return [pair.near, pair.mid].flatMap((drawing) => [
    ...cracks(model, drawing),
    ...describeProblems(sightlineProblems(model, drawing, { rays: 40 })),
    ...viewDifferences(full, drawing, view),
  ]);
}

function boundsOf(model: Model): { min: Vec3; max: Vec3 } {
  const points = trianglesOf(model.buffers, model.pieces).flatMap(
    ({ corners }) => corners,
  );
  const limit = (of: (...values: number[]) => number) =>
    [0, 1, 2].map((i) =>
      points.reduce((m, p) => of(m, p[i] as number), points[0]?.[i] as number),
    ) as Vec3;
  return { min: limit(Math.min), max: limit(Math.max) };
}

function check(
  { file, request }: ReturnType<typeof curvedPlot>,
  budget?: LandmarkClass,
) {
  expect(checkBuilding(JSON.stringify(file))).toEqual([]);
  const [model, pair] = drawn(file);
  if (budget)
    expect(checkLimits(landmarkReport(model, pair, budget))).toEqual([]);
  // The corners of the plot's curved sides, as the near drawing divides them.
  const outline = model.plot.outline.edges
    .filter(({ shape }) => shape === "arc")
    .flatMap((edge) => edgePoints(edge, "full"));
  expect(outline.length).toBeGreaterThan(4);
  expect(rimOf(model, pair.mid)).toEqual(rimOf(model, pair.near));
  expect(overlaps(pair)).toEqual([[], []]);
  expect(problemsOf(model, pair).slice(0, 10)).toEqual([]);
  const result = placementRecord(model, pair, request);
  expect(result.ok ? [] : result.findings).toEqual([]);
  if (!result.ok) return;
  for (const [x, y] of outline)
    expect(offRing([x, y], result.record.plot as Point[])).toBeLessThan(1e-9);
  // Every part of the ground is somewhere wide enough to see.
  for (const { outer } of result.record.coverage) {
    const cells = arrange(ringSegments([outer.map(([x, y]): Point => [x, y])]));
    expect(cells.every(isSliverThroughout)).toBe(false);
  }
}

/** The angle a part of the way along a curve. */
const at = ({ from, to }: Curve, t: number) => from + (to - from) * t;

const turned = { rotation: 31, offset: [40, -25] as Point };

/** A precinct wall with its outer face, or its centreline, on the plot's edge. */
const wall = (curve: Curve, inset: number, from = 0, to = 1): Features => ({
  walls: {
    precinct: {
      path: along(curve, inset, { from: at(curve, from), to: at(curve, to) }),
      thickness: 0.5,
      top: 2.4,
    },
  },
});

const features: Record<string, (curve: Curve) => Features> = {
  "nothing on it": () => ({}),
  "a wall along it": (curve) => wall(curve, 0.25),
  "a wall on it": (curve) => wall(curve, 0),
  "a wall along part of it": (curve) => wall(curve, 0.25, 0.23, 0.71),
  "a gate in a wall along it": (curve) => ({
    ...wall(curve, 0.25, 0.2, 0.8),
    gate: { on: "precinct", at: 3.1 },
  }),
  "a yard and a mass that share it": (curve) => ({
    yards: {
      yard: { points: strip(curve, [0, 3], [at(curve, 0.1), at(curve, 0.47)]) },
    },
    masses: {
      bastion: {
        outline: {
          points: strip(curve, [0, 1.5], [at(curve, 0.55), at(curve, 0.83)]),
        },
        top: 3,
      },
    },
  }),
  "a room whose wall is on it": (curve) => ({
    rooms: {
      lodge: {
        outline: strip(curve, [0.2, 4], [at(curve, 0.3), at(curve, 0.62)]),
        door: 2,
      },
    },
  }),
  "a party wall on it": (curve) => ({
    rooms: {
      lodge: {
        outline: strip(curve, [0.2, 4], [at(curve, 0.3), at(curve, 0.62)]),
        edges: [{ wall: "stone", party: true }, null, null, null],
        door: 2,
      },
    },
  }),
  "two houses that share a wall up to it": (curve) => ({
    rooms: {
      east: {
        outline: strip(curve, [0.2, 4], [at(curve, 0.25), at(curve, 0.48)]),
        door: 2,
      },
      west: {
        outline: strip(curve, [0.2, 4], [at(curve, 0.48), at(curve, 0.7)]),
        door: 2,
      },
    },
    regions: {
      east: wedge(curve, [-1, 4.5], [at(curve, 0.2), at(curve, 0.48)]),
      west: wedge(curve, [-1, 4.5], [at(curve, 0.48), at(curve, 0.75)]),
    },
  }),
};

describe("a plot with", () => {
  for (const [i, [name, { curve, outline }]] of Object.entries(
    shapes,
  ).entries())
    describe(name, () => {
      for (const [j, [what, of]] of Object.entries(features).entries()) {
        // Every other plot is turned, and so has its curves rounded to other millimetres.
        const place = (i + j) % 2 === 0 ? {} : turned;
        test(`${what}${place === turned ? ", turned and moved" : ""}`, () => {
          check(curvedPlot(outline, of(curve), place));
        });
      }
    });
});

/** The triangles of a drawing that belong to features whose names start in a given way. */
function trianglesIn(drawing: Model, start: string): number {
  return drawing.pieces
    .filter(({ feature }) => feature.startsWith(start))
    .reduce((sum, { count }) => sum + count / 3, 0);
}

test("the middle drawing keeps the bend in both rims of a gate's head and sill", () => {
  // The gate straddles the bend at x = 2. Dividing each rim at the other
  // rim's corners puts two vertices less than 0.01 mm apart on each side.
  const { file } = curvedPlot(
    [
      [-20, 0],
      [20, 0],
      [20, 30],
      [-20, 30],
    ],
    {
      walls: {
        precinct: {
          path: [
            [12, 14, 5],
            [-8, 14],
          ],
          thickness: 0.5,
          top: 2.4,
        },
      },
      gate: { on: "precinct", at: 11.591 },
    },
  );
  expect(checkBuilding(JSON.stringify(file))).toEqual([]);
  const [, { mid }] = drawn(file);
  const lining = trianglesOf(
    mid.buffers,
    mid.pieces.filter((p) => p.feature === "gate" && p.part === "reveal"),
  ).flatMap((t) => t.corners);
  for (const y of [18.75, 19.25]) {
    for (const z of [0, 1.8]) {
      const distances = lining.map(([a, b, c]) =>
        Math.hypot(a - 2, b - y, c - z),
      );
      expect(Math.min(...distances)).toBeLessThan(1e-5);
    }
  }
});

test("a gate in a wall around a circular plot fits the standard budget", () => {
  const shape = shapes["a circle with a short frontage"];
  if (!shape) throw new Error("Missing circular plot");
  const { curve, outline } = shape;
  check(
    curvedPlot(
      outline,
      { ...wall(curve, 0.25), gate: { on: "precinct", at: 6 } },
      turned,
    ),
    "standard",
  );
});

describe("a plot with a round corner", () => {
  // The corner at the back is a quarter of a circle, 4 m in radius.
  const corner: Curve = { centre: [6, 10], radius: 4, from: 0, to: 90 };
  const outline: PathPoint[] = [[-10, 0], [10, 0], ...along(corner), [-10, 14]];
  const square: PathPoint[] = [
    [-10, 0],
    [10, 0],
    [10, 14],
    [-10, 14],
  ];
  const tower = (roof: object, circle: [number, number, number]) => ({
    towers: { tower: { circle, roof } },
  });
  const roofs = {
    cone: { kind: "cone", rise: 3 },
    dome: { kind: "dome", rise: 2 },
  };

  for (const [kind, roof] of Object.entries(roofs))
    test(`and a tower with a ${kind} that fills it`, () => {
      check(curvedPlot(outline, tower(roof, [6, 10, 3.8]), turned));
    });

  test("divides finely only the part of a tower that stands on it", () => {
    const { cone } = roofs;
    const midOf = (points: PathPoint[], y: number) =>
      drawn(curvedPlot(points, tower(cone, [6, y, 3.8])).file)[1].mid;
    const plain = trianglesIn(midOf(square, 9.9), "tower");
    const filling = trianglesIn(midOf(outline, 10), "tower");
    // A quarter of the circle is four steps of the reduced level, each divided in three. That adds
    // two triangles to the wall, one to the roof and up to two to the wall's top for each new side.
    expect(filling).toBeGreaterThan(plain);
    expect(filling).toBeLessThanOrEqual(plain + 8 * 5);
    // One that stands clear of the corner is drawn as it is on a square plot.
    const clear = (points: PathPoint[]) =>
      trianglesIn(
        drawn(curvedPlot(points, tower(cone, [5, 9, 3.2])).file)[1].mid,
        "tower",
      );
    expect(clear(outline)).toBe(clear(square));
  });
});

describe("a plot with a side that bulges in a little", () => {
  // The chord of a reduced curve this long lies 0.9 m from its arc.
  const curve: Curve = { centre: [0, 60], radius: 48, from: -78, to: -102 };
  const outline: PathPoint[] = [[-10, 0], [10, 0], ...along(curve)];

  // The coarse chords of each wall would cross the edge, or the wall before it.
  test("and walls beside it, each nearer to the next than a coarse chord", () => {
    const wall = (inset: number) => ({
      path: along(curve, inset),
      thickness: 0.4,
      top: 2,
    });
    check(
      curvedPlot(outline, { walls: { outer: wall(0.6), inner: wall(1.9) } }),
    );
  });

  test("and a yard along it", () => {
    const yards = { yard: { points: strip(curve, [0.5, 3], [-81, -99]) } };
    check(curvedPlot(outline, { yards }, turned));
  });
});

describe("a plot with a shallow side and a house a little within it", () => {
  const curve = bulging([10, 14], [-10, 14], 1);
  // The chords of the edge lie up to 108 mm within it, so the corners of the house stand out through
  // them.
  for (const inset of [0.006, 0.02, 0.06])
    test(`${inset * 1000} mm from the edge`, () => {
      const outline = strip(
        curve,
        [0.2 + inset, 3.5],
        [at(curve, 0.15), at(curve, 0.7)],
      );
      check(
        curvedPlot(
          [[-10, 0], [10, 0], ...along(curve)],
          { rooms: { lodge: { outline, door: 2 } } },
          turned,
        ),
      );
    });
});

describe("a gutter along the wall of a yard on a side that bulges in", () => {
  const { curve, outline } = shapes["one side that bulges in"] as {
    curve: Curve;
    outline: PathPoint[];
  };
  const ends = { from: at(curve, 0.25), to: at(curve, 0.75) };

  for (const place of [{}, { offset: [40, -25] as Point }, turned])
    test(`is clear of the wall at ${JSON.stringify(place)}`, () => {
      const { file } = curvedPlot(
        outline,
        {
          rooms: {
            court: {
              outline: strip(
                curve,
                [0.2, 4],
                [at(curve, 0.15), at(curve, 0.85)],
              ),
              door: 2,
            },
          },
        },
        place,
      );
      const court = file.buildings?.court;
      if (court?.spaces?.["court-room"] === undefined)
        throw new Error("The building has no court");
      const wall = { wall: "stone", top: 2 };
      court.spaces["court-room"].ceiling = "none";
      court.spaces["court-room"].edges = [wall, wall, wall, wall];
      delete court.roofs;
      delete court.openings;
      court.fixtures = {
        gutter: {
          kind: "channel.gutter",
          in: "court-room",
          path: along(curve, 0.6, ends).map(
            (p) => p.map((v) => Math.round(v * 1000) / 1000) as PathPoint,
          ),
          width: 0.3,
          height: 0.15,
        },
      };
      expect(checkBuilding(JSON.stringify(file))).toEqual([]);
      const [model, { near, mid }] = drawn(file);
      const edges = model.plot.outline.edges.filter(
        ({ shape }) => shape === "arc",
      );
      const sidesOf = (drawing: Model) =>
        trianglesOf(drawing.buffers, drawing.pieces)
          .filter(({ piece }) => piece.feature === "gutter")
          .flatMap(({ corners }) =>
            corners.map(([x, y], i): Point => {
              const next = corners[(i + 1) % 3] as Vec3;
              return [(x + next[0]) / 2, (y + next[1]) / 2];
            }),
          );
      for (const drawing of [near, mid]) {
        const gaps = sidesOf(drawing).map((p) =>
          Math.min(...edges.map((edge) => distanceTo(edge, p))),
        );
        // The wall is 0.4 m thick, and the gutter stands 0.05 m clear of it.
        expect(gaps.length).toBeGreaterThan(20);
        expect(Math.min(...gaps)).toBeGreaterThan(0.4);
      }
      expect(sidesOf(mid)).toHaveLength(sidesOf(near).length);
    });
});

test("two houses whose curved walls meet almost in line, on a plot with a shallow side", () => {
  // The corners where the houses meet are so close together that the ground between them has
  // triangles with no area once their corners are rounded to single precision.
  const curve = bulging([10, 14], [-10, 14], 1);
  const house = (from: number, to: number) => ({
    outline: strip(curve, [0.2, 4], [at(curve, from), at(curve, to)]),
    door: 2,
  });
  check(
    curvedPlot(
      [[-10, 0], [10, 0], ...along(curve)],
      {
        rooms: { east: house(0.1, 0.485), west: house(0.485, 0.9) },
        regions: {
          east: wedge(curve, [-1, 4.5], [at(curve, 0.05), at(curve, 0.485)]),
          west: wedge(curve, [-1, 4.5], [at(curve, 0.485), at(curve, 0.95)]),
        },
      },
      { rotation: 5, offset: [40, -25] },
    ),
  );
});

describe("a mass 1 mm within the edge of a plot, with a gap 40 mm deep", () => {
  // The mass runs from one side of the plot to the other, so the ground beyond it is a closed strip.
  const checkGap = (outline: PathPoint[], points: PathPoint[]) => {
    const { file, request } = curvedPlot(outline, {
      masses: { bastion: { outline: { points }, top: 2 } },
    });
    expect(checkBuilding(JSON.stringify(file))).toEqual([]);
    const [model, pair] = drawn(file);
    const { plot } = contextOf(model, "full");
    expect(
      [pair.near, pair.mid].flatMap((drawing) =>
        holesFromAbove(drawing, plot, 0.004),
      ),
    ).toEqual([]);
    const result = placementRecord(model, pair, request);
    expect(result.ok ? [] : result.findings).toEqual([]);
  };
  const inner: PathPoint[] = [
    [-10, 11],
    [10, 11],
  ];

  // Each gap in a curved edge is where the edge and the mass both have a corner. Elsewhere its own
  // corners reach the edge, and part it from the rest of the strip.
  for (const [where, start] of [
    ["in the middle", 0.5],
    ["near an end", 0.1706],
  ] as const) {
    const end = start + 0.002;
    test(`${where} of a straight edge`, () => {
      const [a, b] = [10 - 20 * start, 10 - 20 * end];
      checkGap(
        [
          [-10, 0],
          [10, 0],
          [10, 14],
          [-10, 14],
        ],
        [
          [10, 13.999],
          [a, 13.999],
          [a, 13.959],
          [b, 13.959],
          [b, 13.999],
          [-10, 13.999],
          ...inner,
        ],
      );
    });

    test(`${where} of a curved edge`, () => {
      const edge = bulging([10, 14], [-10, 14], 1);
      const face = bulging([10, 13.999], [-10, 13.999], 1);
      const part = (inset: number, from: number, to: number) =>
        along(face, inset, { from: at(face, from), to: at(face, to) });
      checkGap(
        [[-10, 0], [10, 0], ...along(edge)],
        [
          ...part(0, 0, start),
          ...part(0.04, start, end),
          ...part(0, end, 1),
          ...inner,
        ],
      );
    });
  }

  test("at a corner that the mass cuts off", () => {
    checkGap(
      [
        [-10, 0],
        [10, 0],
        [10, 14],
        [-10, 14],
      ],
      [[9.999, 13.959], [9.959, 13.999], [-10, 13.999], ...inner],
    );
  });
});

test("a straight plot with a curved wall and a mass that follows it", () => {
  // The ground between the two is a strip less than 1 mm wide in the near drawing, and wider in the
  // mid drawing, where the two are divided differently.
  const curve = bulging([8, 15], [-8, 15], 3);
  const { file, request } = curvedPlot(
    [
      [-12, 0],
      [12, 0],
      [12, 22],
      [-12, 22],
    ],
    {
      walls: { precinct: { path: along(curve), thickness: 0.4, top: 2 } },
      masses: {
        bastion: {
          outline: {
            points: strip(curve, [0.201, 2], [at(curve, 0.1), at(curve, 0.4)]),
          },
          top: 3,
        },
      },
    },
    turned,
  );
  const [model, pair] = drawn(file);
  const { plot } = contextOf(model, "full");
  // Only a strip along the plot's edge is left out, so both drawings have the ground here.
  for (const drawing of [pair.near, pair.mid])
    expect(holesFromAbove(drawing, plot)).toEqual([]);
  const result = placementRecord(model, pair, request);
  expect(result.ok ? [] : result.findings).toEqual([]);
});

test("a plot whose side bulges out and then in", () => {
  const out: Curve = { centre: [5, 14], radius: 5, from: 0, to: 180 };
  const into: Curve = { centre: [-5, 14], radius: 5, from: 0, to: -180 };
  const path = [...along(out, 0.2).slice(0, -1), ...along(into, 0.2)];
  check(
    curvedPlot(
      [[-10, 0], [10, 0], ...along(out).slice(0, -1), ...along(into)],
      {
        walls: { precinct: { path, thickness: 0.4, top: 2 } },
      },
    ),
  );
});
