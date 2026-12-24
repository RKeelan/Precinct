import { describe, expect, test } from "bun:test";
import { checkBuilding } from "../check.ts";
import { isError } from "../findings.ts";
import type {
  BuildingFile,
  FlightStair,
  Outline,
  PathPoint,
  Stair,
} from "../format/building.ts";
import type { Layout, Vec3 } from "../look.ts";
import { outlineEdges, segment, stationAt } from "../model/edges.ts";
import { distanceTo } from "../model/region.ts";
import { near } from "../model/tolerance.ts";
import type { BuildingModel } from "../model/types.ts";
import {
  add,
  direction,
  distance,
  dot,
  left,
  type Point,
  polar,
  right,
  scale,
  sub,
} from "../model/vector.ts";
import { fileWith } from "../walls/test-walls.ts";
import type { Lod } from "./facet.ts";
import { layOut } from "./index.ts";
import { resolve } from "./test-order.ts";
import { checkStairEnds, railingsOf, stairEndsOf } from "./test-stair-ends.ts";
import { layOutAsFarAsBuilt } from "./test-wall-faces.ts";

const RAIL = 0.1;

/** Three storeys of one room each, with a well through the upper two floors. */
function storeys(
  well: Outline,
  stairs: Record<string, Stair>,
  rotation = 0,
): BuildingFile {
  const outline = { rect: [0, 0, 10, 10] } satisfies Outline;
  const room = (level: string, top: number) => ({
    level,
    outline,
    ceiling: { kind: "flat" as const, top },
  });
  return fileWith({
    origin: [5, 5],
    rotation,
    levels: { ground: 0, first: 3, second: 6 },
    spaces: {
      hall: room("ground", 2.8),
      chamber: room("first", 5.8),
      attic: room("second", 8.8),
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
    },
    roofs: { roof: { kind: "flat", over: "attic", eaves: 9 } },
    shafts: {
      well: {
        outline: well,
        from: "ground",
        to: "second",
        barrier: { construction: "railing", height: 0.9, thickness: RAIL },
      },
    },
    stairs,
  });
}

/** One flight from each storey to the next, the upper over the lower. */
function flights(
  path: PathPoint[],
  kind: FlightStair["kind"] = "flight",
): Record<string, Stair> {
  const flight = { kind, path, width: 1 };
  return {
    lower: { ...flight, in: "hall", serves: ["ground", "first"] },
    upper: { ...flight, in: "chamber", serves: ["first", "second"] },
  };
}

function newel(
  exits: [number, number, number],
  clockwise = false,
): Record<string, Stair> {
  return {
    newel: {
      kind: "newel",
      in: "hall",
      position: [5, 5],
      diameter: 2,
      clockwise,
      exits,
      serves: ["ground", "first", "second"],
    },
  };
}

/** One newel from each storey to the next, the upper over the lower. */
function newels(
  lower: [number, number],
  upper: [number, number],
  clockwise = false,
): Record<string, Stair> {
  const both = {
    kind: "newel" as const,
    position: [5, 5] as [number, number],
    diameter: 2,
    clockwise,
  };
  return {
    lower: { ...both, in: "hall", exits: lower, serves: ["ground", "first"] },
    upper: {
      ...both,
      in: "chamber",
      exits: upper,
      serves: ["first", "second"],
    },
  };
}

const mm = (x: number) => Math.round(x * 1000) / 1000;

/** The written points of an arc about (5, 5), without its end's bulge, to the millimetre. */
function arc(
  radius: number,
  from: number,
  to: number,
): [PathPoint, [x: number, y: number]] {
  const at = (degrees: number): [number, number] => {
    const [x, y] = polar((degrees * Math.PI) / 180);
    return [mm(5 + radius * x), mm(5 + radius * y)];
  };
  const half = ((to - from) * Math.PI) / 360;
  const bulge = Math.sign(half) * radius * (1 - Math.cos(half));
  return [[...at(from), mm(bulge)], at(to)];
}

/** The well of a curved flight, between two radii. */
const ringPart = (
  inner: number,
  outer: number,
  from: number,
  to: number,
): Outline => ({
  points: [...arc(outer, from, to), ...arc(inner, to, from)],
});

const quarter = 2 * (1 - Math.SQRT1_2);
/** A straight run, then a quarter turn on a curve of 2 m radius. */
const hooked: Outline = {
  points: [
    [3, 1.5],
    [5, 1.5, mm((quarter * 2.5) / 2)],
    [7.5, 4],
    [6.5, 4, -mm((quarter * 1.5) / 2)],
    [5, 2.5],
    [3, 2.5],
  ],
};
const dogleg: Outline = {
  points: [
    [2, 1.5],
    [6.5, 1.5],
    [6.5, 6],
    [5.5, 6],
    [5.5, 2.5],
    [2, 2.5],
  ],
};
const circle: Outline = { circle: [5, 5, 1] };

const cases: Record<string, [Outline, Record<string, Stair>, number?]> = {
  "a straight flight": [
    { rect: [3, 4, 4, 1] },
    flights([
      [3, 4.5],
      [7, 4.5],
    ]),
  ],
  "a straight flight in a wider well": [
    { rect: [3, 3.4, 4, 2] },
    flights([
      [3, 4.5],
      [7, 4.5],
    ]),
  ],
  "a straight flight of a turned building": [
    { rect: [3, 4, 4, 1] },
    flights([
      [3, 4.5],
      [7, 4.5],
    ]),
    33,
  ],
  "a ladder": [
    { rect: [3, 4, 1.2, 1] },
    flights(
      [
        [3, 4.5],
        [4.2, 4.5],
      ],
      "ladder",
    ),
  ],
  "winders round a corner": [
    dogleg,
    flights(
      [
        [2, 2],
        [6, 2],
        [6, 6],
      ],
      "flight.winder",
    ),
  ],
  "a curved flight": [ringPart(1.5, 2.5, -35, 80), flights(arc(2, -35, 80))],
  "a curved flight that climbs clockwise": [
    ringPart(1.5, 2.5, -35, 80),
    flights(arc(2, 80, -35)),
  ],
  "a curved flight in a wider well": [
    ringPart(1.2, 3, 10, 130),
    flights(arc(2, 10, 130)),
  ],
  "a curved flight of a turned building": [
    ringPart(1.5, 2.5, 0, 90),
    flights(arc(2, 0, 90)),
    33,
  ],
  "a curved flight after a straight run": [
    hooked,
    flights([
      [3, 2],
      [5, 2, mm(quarter)],
      [7, 4],
    ]),
  ],
  "a newel": [circle, newel([0, 90, 200])],
  "a newel that climbs clockwise": [circle, newel([10, 145, 280], true)],
  "a newel of a turned building": [circle, newel([0, 90, 200]), 33],
  "two newels, one over the other": [circle, newels([0, 90], [200, 310])],
  "two clockwise newels, one over the other": [
    circle,
    newels([0, 90], [200, 310], true),
  ],
  "two newels that meet": [circle, newels([0, 90], [90, 200])],
};

/** Points of a rectangle laid along a slanted line through (5, 5), written to the millimetre. */
const slanted =
  (degrees: number) =>
  (points: Point[]): [number, number][] => {
    const along = direction(degrees);
    return points.map(([x, y]) => {
      const [px, py] = add([5, 5], add(scale(along, x), scale(left(along), y)));
      return [mm(px), mm(py)];
    });
  };
const slants = Array.from({ length: 14 }, (_, i) => 7 + 25.1 * i);

/**
 * Whether the ends of a slanted building's flights, as written, all lie along the edges of the well,
 * so that the stairs arrive. Rounding puts a few further out than the format's tolerance.
 */
function arrives(model: BuildingModel, points: [number, number][]): boolean {
  const edges = outlineEdges({
    points: points.map(([x, y]): [number, number] => [x + 5, y + 5]),
  });
  return stairEndsOf(model)
    .filter(({ height }) => height > 0)
    .every(({ across }) => {
      const [first, last] = [across[0], across[across.length - 1]];
      if (first === undefined || last === undefined) return false;
      // From the outermost points checked to the corners of the stair's end.
      const beyond = scale(sub(last.point, first.point), (1 / 0.7 - 1) / 2);
      const [from, to] = [
        sub(first.point, beyond),
        add(last.point, beyond),
      ] as const;
      const end = segment(from, to);
      return (
        [from, to].every((p) => edges.some((e) => distanceTo(e, p) <= 1e-3)) &&
        edges.every(({ start }) => {
          const off = distanceTo(end, start);
          return off <= 1e-3 || off > 0.01;
        })
      );
    });
}

/** The lengths of the unbroken runs of a railing. */
const runLengths = (layout: Layout) =>
  railingsOf(layout).flatMap(({ runs }) =>
    runs.map(({ foot }) =>
      foot
        .slice(1)
        .reduce(
          (sum, [x, y], i) =>
            sum + distance([x, y], (foot[i] as Vec3).slice(0, 2) as Point),
          0,
        ),
    ),
  );

/** The length of an outline that a railing doesn't stand beside. */
function unguarded(
  layout: Layout,
  points: [number, number][],
  height: number,
): number {
  const { edges } = railingsOf(layout).find((r) => near(r.height, height)) ?? {
    edges: [],
  };
  let open = 0;
  for (const edge of outlineEdges({ points }))
    for (let at = 0.005; at < edge.length; at += 0.01) {
      const { point, tangent } = stationAt(edge, at);
      const beside = add([5, 5], add(point, scale(right(tangent), RAIL / 2)));
      if (!edges.some((e) => distanceTo(e, beside) < 1e-3)) open += 0.01;
    }
  return open;
}

function modelOf(file: BuildingFile): BuildingModel {
  const errors = checkBuilding(JSON.stringify(file)).filter(isError);
  if (errors.length > 0) throw new Error(JSON.stringify(errors));
  return resolve(file).building;
}

describe("the railing round a stair's well", () => {
  for (const [name, [well, stairs, rotation]] of Object.entries(cases)) {
    for (const lod of ["full", "reduced"] as const satisfies Lod[]) {
      test(`leaves the ends of ${name} clear at ${lod} detail, and guards the rest`, () => {
        const model = modelOf(storeys(well, stairs, rotation));
        // The caps of the reduced level of detail are not the layout's.
        const { layout } = layOutAsFarAsBuilt(model, lod);
        checkStairEnds(model, layout);
        const railings = railingsOf(layout);
        expect(railings.map(({ height }) => height)).toEqual([3, 6]);
        const house = model.buildings.get("house");
        if (house === undefined) throw new Error("no house");
        const { axis, origin } = house.frame;
        const toPlot = (p: Point): Point =>
          add(origin, [
            axis[0] * p[0] - axis[1] * p[1],
            axis[1] * p[0] + axis[0] * p[1],
          ]);
        // The room is wide enough for the railing to stand all round the well.
        for (const { edges, height } of railings) {
          const gaps = stairEndsOf(model).filter((e) => e.height === height);
          expect(gaps).toHaveLength(
            height === 3 && !("newel" in stairs) ? 2 : 1,
          );
          let [guarded, open] = [0, 0];
          for (const edge of outlineEdges(well)) {
            for (let at = 0.01; at < edge.length; at += 0.05) {
              const { point, tangent } = stationAt(edge, at);
              const beside = toPlot(
                add(point, scale(right(tangent), RAIL / 2)),
              );
              const stands = edges.some((e) => distanceTo(e, beside) < 0.06);
              const isEnd = gaps.some(({ across, width }) => {
                const middle = across[2];
                if (middle === undefined) return false;
                const from = sub(toPlot(point), middle.point);
                return (
                  Math.abs(dot(from, middle.off)) < 0.2 &&
                  distance(toPlot(point), middle.point) < width / 2 + 0.05
                );
              });
              if (stands) guarded++;
              else open++;
              if (!stands) expect(isEnd).toBe(true);
            }
          }
          expect(guarded).toBeGreaterThan(open);
        }
      });
    }
  }

  // Rounding to the millimetre leaves a slanted well's edges a little out of line with the stair.
  test.each([0.03, 0.08, 0.5, 0.95])(
    "leaves the end of a slanted flight clear where the well has another corner %d m along it",
    (split) => {
      let checked = 0;
      for (const degrees of slants) {
        const place = slanted(degrees);
        const well = place([
          [-2, -0.5],
          [2, -0.5],
          [2, split - 0.5],
          [2, 0.5],
          [-2, 0.5],
        ]);
        const path = place([
          [-2, 0],
          [2, 0],
        ]);
        const model = modelOf(storeys({ points: well }, flights(path)));
        if (!arrives(model, well)) continue;
        checked++;
        const layout = layOut(model, "full");
        checkStairEnds(model, layout);
        // Only the ends of the stairs are open: both at the middle floor, and one at the top.
        expect(Math.abs(unguarded(layout, well, 3) - 2)).toBeLessThan(0.05);
        expect(Math.abs(unguarded(layout, well, 6) - 1)).toBeLessThan(0.05);
      }
      expect(checked).toBeGreaterThan(10);
    },
  );

  test("has no post between two flights that arrive side by side", () => {
    let checked = 0;
    for (const degrees of slants) {
      const place = slanted(degrees);
      const well = place([
        [-2, -1],
        [2, -1],
        [2, 1],
        [-2, 1],
      ]);
      const beside = (y: number): Stair => ({
        kind: "flight",
        in: "hall",
        width: 1,
        path: place([
          [-2, y],
          [2, y],
        ]),
        serves: ["ground", "first"],
      });
      const stairs = { one: beside(-0.5), other: beside(0.5) };
      const model = modelOf(storeys({ points: well }, stairs));
      if (!arrives(model, well)) continue;
      checked++;
      const layout = layOut(model, "full");
      checkStairEnds(model, layout);
      expect(Math.min(...runLengths(layout))).toBeGreaterThan(3.9);
      expect(Math.abs(unguarded(layout, well, 3) - 2)).toBeLessThan(0.05);
      expect(unguarded(layout, well, 6)).toBe(0);
    }
    expect(checked).toBeGreaterThan(10);
  });
});
