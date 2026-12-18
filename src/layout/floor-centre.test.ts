import { expect, test } from "bun:test";
import type { Point } from "../model/vector.ts";
import { arrange, ringSegments } from "./arrangement.ts";
import { floorCentre } from "./floor-centre.ts";

test("finds an interior centre of a concave floor and respects holes", () => {
  const ell: Point[] = [
    [0, 0],
    [6, 0],
    [6, 2],
    [2, 2],
    [2, 6],
    [0, 6],
  ];
  const shaft: Point[] = [
    [0.25, 0.25],
    [0.25, 1.75],
    [1.75, 1.75],
    [1.75, 0.25],
  ];
  const face = arrange(ringSegments([ell, shaft])).find(
    ({ holes }) => holes.length === 1,
  );
  if (face === undefined) throw new Error("Missing floor around shaft");
  const {
    point: [x, y],
    clearance,
  } = floorCentre(face);
  expect(clearance).toBeGreaterThan(0.98);
  expect(x > 2 || y > 2).toBe(true);
  expect(x < 2 || y < 2).toBe(true);
});
