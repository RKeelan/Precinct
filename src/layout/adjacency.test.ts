import { expect, test } from "bun:test";
import type { Point } from "../model/vector.ts";
import * as arrangement from "./arrangement.ts";
import * as queries from "./context.ts";
import type { beyond, markBeyond, slabBearing } from "./context.ts";
import type { Context } from "./context.ts";
import type { PlanSpace } from "../walls/plan.ts";

// Checked by the type checker without invoking the queries on a made-up context.
const rejectFixedProbe = (
  visibility: typeof beyond,
  region: typeof markBeyond,
  bearing: typeof slabBearing,
  context: Context,
  space: PlanSpace,
) => {
  // @ts-expect-error A caller cannot construct a branded sample from an arbitrary line interval.
  void arrangement.lineCells;
  // @ts-expect-error Vertical region queries construct samples internally.
  void queries.verticalSample;
  const probe: Point = [0, 5 / 1000];
  // @ts-expect-error A horizontal query requires a boundary-derived sample.
  visibility(context, probe, 1);
  // @ts-expect-error A region query cannot accept a free point and height.
  region(context, probe, 1);
  // @ts-expect-error Vertical samples must also come from the boundary query.
  visibility(context, { point: probe, height: 1 });
  // @ts-expect-error Bearing queries require a cell or interval sample.
  bearing(context, space, probe);
  const rayPoint = arrangement.pointBeside([0, 0], [0, 1], []);
  // @ts-expect-error An arbitrary ray and boundary list cannot manufacture a query sample.
  visibility(context, rayPoint, 1);
  // @ts-expect-error A ray point is not a cell sample.
  region(context, rayPoint, 1);
  // @ts-expect-error A ray point is not a slab bearing sample.
  bearing(context, space, rayPoint);
};

test("adjacency queries require a boundary-derived sample", () => {
  expect(typeof rejectFixedProbe).toBe("function");
  expect([
    ...arrangement.pointBeside(
      [0, 0],
      [0, 1],
      [
        [
          [-1, 0],
          [1, 0],
          [1, 0.0015],
          [-1, 0.0015],
        ],
      ],
    ),
  ]).toEqual([0, 0.00075]);
});
