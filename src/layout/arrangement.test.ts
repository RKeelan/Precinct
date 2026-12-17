import { describe, expect, test } from "bun:test";
import type { Point } from "../model/vector.ts";
import {
  arrange,
  inFace,
  ringArea,
  ringSegments,
  triangulate,
} from "./arrangement.ts";

function square(x: number, y: number, size: number): Point[] {
  return [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
  ];
}

function triangulatedArea(points: Point[], indices: number[]): number {
  let total = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map(
      (k) => points[indices[i + k] as number] as Point,
    );
    total += ringArea([a as Point, b as Point, c as Point]) / 2;
  }
  return total;
}

describe("triangulate", () => {
  test("triangulates a polygon with a hole, anticlockwise", () => {
    const outer = square(0, 0, 4);
    const hole = square(1, 1, 2).reverse();
    const indices = triangulate(outer, [hole]);
    const points = [...outer, ...hole];
    expect(triangulatedArea(points, indices)).toBeCloseTo(16 - 4, 9);
    for (let i = 0; i < indices.length; i += 3) {
      const corners = [0, 1, 2].map(
        (k) => points[indices[i + k] as number] as Point,
      );
      expect(ringArea(corners)).toBeGreaterThan(0);
    }
  });

  test("triangulates a concave polygon", () => {
    const ell: Point[] = [
      [0, 0],
      [3, 0],
      [3, 1],
      [1, 1],
      [1, 3],
      [0, 3],
    ];
    expect(triangulatedArea(ell, triangulate(ell))).toBeCloseTo(5, 9);
  });

  test("triangulates a clockwise polygon anticlockwise", () => {
    const outer = square(0, 0, 1).reverse();
    expect(triangulatedArea(outer, triangulate(outer))).toBeCloseTo(1, 9);
  });
});

describe("arrange", () => {
  test("divides overlapping squares into the faces they bound", () => {
    const faces = arrange(ringSegments([square(0, 0, 2), square(1, 1, 2)]));
    expect(faces).toHaveLength(3);
    const areas = faces.map((f) => f.area).sort((a, b) => a - b);
    expect(areas[0]).toBeCloseTo(1, 9);
    expect(areas[1]).toBeCloseTo(3, 9);
    expect(areas[2]).toBeCloseTo(3, 9);
  });

  test("gives a face with a hole in it a hole, and a sample point inside it", () => {
    const faces = arrange(ringSegments([square(0, 0, 4), square(1, 1, 1)]));
    const outer = faces.find((f) => f.holes.length === 1);
    expect(outer?.area).toBeCloseTo(16, 9);
    expect(outer?.holes[0]).toHaveLength(4);
    expect(outer !== undefined && inFace(outer.sample, outer)).toBe(true);
  });

  test("splits edges where another ends on them, and drops lines that bound nothing", () => {
    const faces = arrange([
      ...ringSegments([square(0, 0, 2)]),
      [
        [1, 0],
        [1, 2],
      ],
      [
        [2, 1],
        [3, 1],
      ],
    ]);
    expect(faces.map((f) => f.area).sort()).toEqual([2, 2]);
  });
});
