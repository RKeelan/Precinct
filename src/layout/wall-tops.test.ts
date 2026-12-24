/** The tops of walls that lie partly under a roof, in exterior drawings. */

import { describe, expect, test } from "bun:test";
import { checkBuilding } from "../check.ts";
import type { Model, Vec3 } from "../look.ts";
import plain from "../looks/plain/index.ts";
import { checkMesh } from "../mesh/data.ts";
import { cross, sub } from "../mesh/vec3.ts";
import type { Point } from "../model/vector.ts";
import { build } from "./build.ts";
import { buildExteriors } from "./exterior.ts";
import { trianglesOf } from "./test-closure.ts";
import { holesFromAbove, modelOf, overlaps } from "./test-outdoor.ts";
import { houses, onPlot, randomHouses } from "./test-ranges.ts";
import {
  describeProblems,
  sightlineProblems,
  viewDifferences,
} from "./test-sightlines.ts";

const field: Point[] = [
  [0, 0],
  [80, 0],
  [80, 80],
  [0, 80],
];

/** Checks both drawings of a file from above and from round about. */
function check(file: ReturnType<typeof randomHouses>) {
  const model = modelOf(file);
  const pair = buildExteriors(model, plain);
  const whole = build(model, plain, "full");
  // An exterior drawing leaves out the earth below the plot.
  const full: Model = {
    ...whole,
    pieces: whole.pieces.filter(({ part }) => part !== "earth"),
  };
  const view = {
    eyes: [
      [30, 30, 9],
      [50, 52, 9],
    ] as Vec3[],
    bounds: [
      [31, 34, 0],
      [49, 46, 6],
    ] as [Vec3, Vec3],
    rays: 200,
  };
  // The reduced drawing has fewer sides to a curve, so it looks the same only where all are straight.
  const straight = [...model.buildings.values()].every(({ spaces }) =>
    [...spaces.values()].every(({ outline }) =>
      outline.edges.every(({ shape }) => shape === "segment"),
    ),
  );
  const problems = [
    // The drawings are checked as they are built.
    ...Object.values(whole.buffers).flatMap(checkMesh),
    ...[pair.near, pair.mid].flatMap((drawing) => [
      // Walls that are a millimetre out of line leave slits of up to 3 mm between them.
      ...holesFromAbove(drawing, field, 0.004),
      ...describeProblems(sightlineProblems(model, drawing, { rays: 40 })),
      ...(drawing.lod === "full" || straight
        ? viewDifferences(full, drawing, view)
        : []),
    ]),
  ];
  expect(problems).toEqual([]);
  expect(overlaps(pair)).toEqual([[], []]);
}

/** The area in plan of the tops of walls that slope. */
function slopingTops({ buffers, pieces }: Model): number {
  return trianglesOf(buffers, pieces).reduce((sum, { corners, piece }) => {
    const [a, b, c] = corners;
    const across = cross(sub(b, a), sub(c, a));
    const slopes = across[2] > 0 && across[2] < 0.999 * Math.hypot(...across);
    return piece.part === "wall" && slopes ? sum + across[2] / 2 : sum;
  }, 0);
}

describe("two houses under roofs of their own", () => {
  // The shared wall runs out to the curved backs, where its top is only partly under the two roofs.
  const flat = { kind: "flat" };
  test("whose curved backs meet at a shallow angle", () => {
    check(
      houses(
        {
          east: {
            points: [
              [0.16, -0.615],
              [9.063, 0.552],
              [8.1, 4.228, -0.253],
              [0.143, 3.185],
            ],
            roof: flat,
          },
          west: {
            points: [
              [-9.063, 0.552],
              [0.16, -0.615],
              [0.143, 3.185, -0.271],
              [-8.1, 4.228],
            ],
            roof: flat,
          },
        },
        235,
      ),
    );
  });

  test("whose curved backs meet at a sharper angle", () => {
    check(
      houses(
        {
          east: {
            points: [
              [2.344, -0.095],
              [7.926, 0.956],
              [6.846, 4.599, -0.125],
              [2.025, 3.691],
            ],
            roof: flat,
          },
          west: {
            points: [
              [-8.21, 1.042],
              [2.344, -0.095],
              [2.025, 3.691, -0.44],
              [-7.091, 4.673],
            ],
            roof: flat,
          },
        },
        122,
      ),
    );
  });

  // In these the top of a wall sticks out past the edge of a roof, by up to 190 mm.
  for (const seed of [4, 30, 80, 81, 138])
    test(`pair ${seed}`, () => check(randomHouses(seed)));

  // In these a roof is cut where the sloping head of a wall stands through it by less than a
  // millimetre, which leaves faces that single precision can flatten or turn over.
  for (const seed of [143, 375, 381])
    test(`pair ${seed}, with slivers`, () => check(randomHouses(seed)));

  // In these the sloping head of a wall leans away from the roof over it by a little over a
  // millimetre, so the two lie in one plane for only part of their length.
  for (const seed of [71, 137, 139])
    test(`pair ${seed}, with a leaning head`, () => check(randomHouses(seed)));

  // The end wall of the lean-to is shared for most of its length, and whole millimetres put the side
  // of the other house a quarter of a millimetre out of line with it, so that the wall's sloping head
  // stands through the roof by a hair.
  test("one a lean-to with a sloping end wall that the other shares", () => {
    const rectangle = (width: number, depth: number): [number, number][] => [
      [0, 0],
      [width, 0],
      [width, depth],
      [0, depth],
    ];
    const slopes = [36.685, null, null, null];
    const file = houses(
      {
        east: {
          points: rectangle(4.94, 4.856),
          roof: { kind: "pitched", eaves: 4.417, slopes },
        },
        west: { points: rectangle(2.32, 5.38), roof: flat },
      },
      105,
    );
    Object.assign(file.buildings.west as object, { origin: [38.244, 44.644] });
    check(file);
  });

  // Rounding to single precision moves the corners of a steep head by more the farther it is from the
  // origin, and a top must not then seem to lie inside the wall that it is the top of.
  for (const [seed, slope] of [
    [83, 60],
    [97, 75],
    [133, 60],
    [149, 75],
  ] as const)
    test(`pair ${seed}, with the same sloping tops far from the origin`, () => {
      const headsAt = (at: number) => {
        const file = randomHouses(seed);
        const size = at + 40;
        file.plot.outline = { rect: [0, 0, size, size] };
        for (const building of Object.values(file.buildings)) {
          building.origin = [at, at];
          for (const roof of Object.values(building.roofs))
            if ("slopes" in roof && Array.isArray(roof.slopes))
              roof.slopes = roof.slopes.map((s) => (s === null ? s : slope));
        }
        const { mid } = buildExteriors(modelOf(file), plain);
        const corners: Point[] = [
          [0, 0],
          [size, 0],
          [size, size],
          [0, size],
        ];
        expect(holesFromAbove(mid, corners, 0.004)).toEqual([]);
        return slopingTops(mid);
      };
      const near = headsAt(40);
      expect(near).toBeGreaterThan(1);
      for (const at of [150, 300]) expect(headsAt(at)).toBeCloseTo(near, 2);
    });

  // The two roofs almost agree, and the wall that stands on the shared wall's top tapers to nothing
  // where they cross. Near there, the two tops are less than a millimetre apart.
  for (const seed of [341, 457])
    test(`pair ${seed}, with roofs of one slope`, () => {
      const file = randomHouses(seed);
      for (const building of Object.values(file.buildings))
        for (const roof of Object.values(building.roofs))
          if ("slopes" in roof && Array.isArray(roof.slopes))
            roof.slopes = roof.slopes.map((s) => (s === null ? s : 45));
      check(file);
    });

  test("a taller house's wall that stands on a sloping top hides it", () => {
    const pitched = (eaves: number) => ({
      kind: "pitched" as const,
      eaves,
      slopes: [45, null, 45, null],
    });
    const room = (x: number) => ({
      level: "ground",
      outline: { rect: [x, 0, 5, 4] as [number, number, number, number] },
      ceiling: { kind: "flat" as const, top: 3 },
    });
    const file = onPlot({
      origin: [16, 16],
      rotation: 0,
      levels: { ground: 0 },
      spaces: { low: room(0), high: room(5) },
      roofs: {
        "low-roof": { ...pitched(3.4), over: "low" },
        "high-roof": { ...pitched(5), over: "high" },
      },
    });
    const { buffers, pieces } = build(modelOf(file), plain, "full");
    // The wall between them stands from x = 20.8 to 21.2, and the higher house's top starts at 5 m.
    const hidden = trianglesOf(buffers, pieces).filter(({ corners, piece }) => {
      const [p, q, r] = corners;
      const [x, y, z] = cross(sub(q, p), sub(r, p));
      const steep = Math.abs(z) < 0.1 * Math.hypot(x, y, z);
      const flat = Math.hypot(x, y) < 0.1 * Math.abs(z);
      return (
        piece.part === "wall" &&
        !steep &&
        !flat &&
        corners.every(([x]) => x > 20.7 && x < 21.3) &&
        corners.some(([, , z]) => z < 4.9)
      );
    });
    const area = hidden.reduce((sum, { corners: [p, q, r] }) => {
      return sum + Math.hypot(...cross(sub(q, p), sub(r, p))) / 2;
    }, 0);
    // The walls turn at the corners, where the tops of the two differ in outline.
    expect(area).toBeLessThan(0.15);
  });

  for (const first of [500, 1000, 3000])
    test(`pairs from ${first}`, () => {
      let built = 0;
      for (let seed = first; built < 3; seed++) {
        const file = randomHouses(seed);
        if (checkBuilding(JSON.stringify(file)).length > 0) continue;
        check(file);
        built++;
      }
    });
});
