import { describe, expect, test } from "bun:test";
import type { Point } from "../model/vector.ts";
import {
  arrange,
  inFace,
  inRing,
  ringArea,
  ringSegments,
  triangulate,
} from "./arrangement.ts";
import { checkCoverage, randomOf } from "./test-coverage.ts";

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

describe("inRing", () => {
  test("puts a point on the edge between two rings in exactly one of them", () => {
    const random = randomOf(7);
    const coordinate = () => Math.round(random() * 200) / 10;
    for (let i = 0; i < 2000; i++) {
      const a: Point = [coordinate(), coordinate()];
      const b: Point = [coordinate() + 20, coordinate()];
      const left: Point = [(a[0] + b[0]) / 2, 40];
      const right: Point = [(a[0] + b[0]) / 2, -20];
      const t = random();
      const p: Point = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
      const held = [
        [a, b, left],
        [b, a, right],
      ].filter((ring) => inRing(p, ring));
      expect(held, `${p} between ${a} and ${b}`).toHaveLength(1);
    }
  });
});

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
  test.each([Number.NaN, Infinity, -Infinity])(
    "throws at once where a coordinate is %p",
    (value) => {
      for (const axis of [0, 1]) {
        const ring = square(0, 0, 4);
        (ring[2] as Point)[axis] = value;
        expect(() => arrange(ringSegments([square(1, 1, 5), ring]))).toThrow(
          "Cannot arrange a point at",
        );
      }
    },
    1000,
  );

  test("covers nested, bridged and shared regions in seeded simple polygons", () => {
    for (let seed = 1; seed <= 80; seed++) {
      const random = randomOf(seed * 7919);
      const width = 8 + random() * 4;
      const gap = (3 + random() * 5) * 1e-6;
      const outer: Point[] = [
        [0, 0],
        [width, 0],
        [width, 8],
        [width / 2, 6 + random()],
        [0, 8],
      ];
      const inner = square(gap, gap, 4);
      const island = square(1 + random(), 1 + random(), 1);
      const adjacent = square(width, 0, 3);
      const segments = ringSegments([outer, inner, island, adjacent]);
      if (seed % 3 !== 0)
        segments.push(
          [
            [0, 0],
            [gap, gap],
          ],
          [inner[2] as Point, island[2] as Point],
        );
      if (seed % 2 === 0) segments.reverse();
      const regions = [
        { outer, holes: [inner] },
        { outer: inner, holes: [island] },
        { outer: island, holes: [] },
        { outer: adjacent, holes: [] },
      ];
      const verify = (cells: ReturnType<typeof arrange>) => {
        expect(cells).toHaveLength(regions.length);
        for (const region of regions) {
          const matches = cells.filter(({ sample }) => inFace(sample, region));
          expect(matches).toHaveLength(1);
          const cell = matches[0] as (typeof cells)[number];
          expect(inFace(cell.sample, cell)).toBe(true);
          checkCoverage(region, cell.triangles, `seed ${seed}`, 4e-8);
        }
      };
      verify(arrange(segments));
      if (seed === 1) {
        const union: Point[] = [
          [0, 0],
          [width + 3, 0],
          [width + 3, 3],
          [width, 3],
          ...outer.slice(2),
        ];
        expect(() => verify(arrange(ringSegments([union])))).toThrow();
      }
    }
  });
  test("ends however far from the origin the segments lie", () => {
    for (const far of [1e6, 1e12, -1e12]) {
      const [face, ...others] = arrange(ringSegments([square(far, far, 8)]));
      expect(others).toEqual([]);
      expect(face?.area).toBeGreaterThan(0);
    }
  });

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
