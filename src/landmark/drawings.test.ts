import { expect, test } from "bun:test";
import type { Ring } from "../layout/arrangement.ts";
import type { Vec3 } from "../look.ts";
import { highestOver } from "./drawings.ts";

const range: Ring = [
  [30, 0],
  [40, 0],
  [40, 10],
  [30, 10],
];

test("the highest roof over a range is where its slope leaves the range", () => {
  const slope: Vec3[] = [
    [30, 0, 0],
    [50, 0, 10],
    [30, 10, 0],
  ];
  expect(highestOver(range, [slope])).toBeCloseTo(5, 9);
  expect(highestOver(range, [])).toBeUndefined();
});

test("a neighbour's roof that single precision carries over the boundary is not a range's own", () => {
  const edge = 40 - 4e-6;
  const neighbour: Vec3[] = [
    [edge, 0, 9],
    [50, 0, 9],
    [edge, 10, 9],
  ];
  const own: Vec3[] = [
    [30, 0, 4],
    [40, 0, 4],
    [30, 10, 4],
  ];
  expect(highestOver(range, [neighbour, own])).toBeCloseTo(4, 9);
});
