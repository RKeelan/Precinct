/** The tops of walls that lie partly under a roof, in exterior drawings. */

import { describe, expect, test } from "bun:test";
import { checkBuilding } from "../check.ts";
import type { Model, Vec3 } from "../look.ts";
import plain from "../looks/plain/index.ts";
import { checkMesh } from "../mesh/data.ts";
import type { Point } from "../model/vector.ts";
import { build } from "./build.ts";
import { buildExteriors } from "./exterior.ts";
import { holesFromAbove, modelOf, overlaps } from "./test-outdoor.ts";
import { houses, randomHouses } from "./test-ranges.ts";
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
  for (const seed of [143, 381])
    test(`pair ${seed}, with slivers`, () => check(randomHouses(seed)));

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
