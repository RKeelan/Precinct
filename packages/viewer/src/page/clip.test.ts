import { describe, expect, test } from "bun:test";
import {
  outsideRegions as clip,
  prepareRegion,
  type Region,
  type Vertex,
} from "./clip.ts";

function outsideRegions(polygon: Vertex[], regions: Region[]) {
  return clip(polygon, regions.map(prepareRegion));
}

const vertex = (x: number, y: number, z = 0): Vertex => ({
  point: [x, y, z],
  values: [x, y, 7],
});

/** The area of a polygon in plan. */
function area(polygon: Vertex[]): number {
  let twice = 0;
  polygon.forEach((v, i) => {
    const w = polygon[(i + 1) % polygon.length] as Vertex;
    twice += v.point[0] * w.point[1] - w.point[0] * v.point[1];
  });
  return Math.abs(twice) / 2;
}

const total = (parts: Vertex[][]) =>
  parts.reduce((sum, part) => sum + area(part), 0);

const square = (x0: number, y0: number, x1: number, y1: number): Region => ({
  plan: [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ],
});

// A triangle with corners at (0, 0), (4, 0) and (0, 4), of area 8.
const triangle = [vertex(0, 0), vertex(4, 0), vertex(0, 4)];

describe("outsideRegions", () => {
  test("a height-only cut keeps faces lying in either boundary plane", () => {
    const band = prepareRegion({ plan: [], base: 1, top: 3 });
    const box = { minX: 0, maxX: 2, minY: 0, maxY: 2, bottom: 1.5, top: 2.5 };
    expect(band.covers(box)).toBe(true);
    expect(band.covers({ ...box, bottom: 1 })).toBe(false);
    expect(band.covers({ ...box, top: 3 })).toBe(false);
  });
  test("a diagonal clipping plane rejects only boxes wholly beyond it", () => {
    const region = prepareRegion({
      plan: [
        [0, 0],
        [4, 0],
        [0, 4],
      ],
      base: 1,
      top: 3,
    });
    const box = { minX: 2, maxX: 5, minY: 1, maxY: 5, bottom: 0, top: 2 };
    expect(region.reaches(box)).toBe(true);
    expect(region.reaches({ ...box, minX: 3.5 })).toBe(false);
    expect(region.reaches({ ...box, top: 0.5 })).toBe(false);
    expect(region.reaches({ ...box, bottom: 4, top: 5 })).toBe(false);
  });

  test("a swept cut can reach a box outside the base footprint", () => {
    const region = prepareRegion({
      ...square(0, 0, 1, 1),
      base: 0,
      sweep: [1, 0, 1],
    });
    expect(
      region.reaches({ minX: 2, maxX: 3, minY: 0, maxY: 1, bottom: 2, top: 3 }),
    ).toBe(true);
  });

  test("returns a polygon no region reaches as it is", () => {
    const parts = outsideRegions(triangle, [square(5, 5, 6, 6)]);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toBe(triangle);
  });

  test("leaves nothing of a polygon within a region", () => {
    expect(outsideRegions(triangle, [square(-1, -1, 5, 5)])).toEqual([]);
  });

  test("keeps what lies outside a region that takes part of the polygon", () => {
    const parts = outsideRegions(triangle, [square(-1, -1, 1, 5)]);
    // The strip from x = 0 to 1 takes 4 − 0.5 = 3.5 of the triangle.
    expect(total(parts)).toBeCloseTo(4.5);
    for (const part of parts) {
      for (const v of part) expect(v.point[0]).toBeGreaterThanOrEqual(1 - 1e-9);
    }
  });

  test("keeps what lies outside a region within the polygon, around it", () => {
    const parts = outsideRegions(triangle, [square(0.5, 0.5, 1.5, 1.5)]);
    expect(total(parts)).toBeCloseTo(7);
  });

  test("keeps what lies outside every one of several regions", () => {
    const parts = outsideRegions(triangle, [
      square(-1, -1, 1, 5),
      square(-1, -1, 5, 1),
    ]);
    // Of the triangle, the part with x and y both above 1: a triangle with legs of 2.
    expect(total(parts)).toBeCloseTo(2);
  });

  test("gives each new corner the values a share of the way along its side", () => {
    const parts = outsideRegions(triangle, [square(-1, -1, 2, 5)]);
    for (const part of parts) {
      for (const v of part) {
        expect(v.values[0]).toBeCloseTo(v.point[0]);
        expect(v.values[1]).toBeCloseTo(v.point[1]);
        expect(v.values[2]).toBe(7);
      }
    }
  });

  test("leaves the two corners beside a diagonal sweep", () => {
    const face = [
      vertex(0, 0, 1),
      vertex(4, 0, 1),
      vertex(4, 4, 1),
      vertex(0, 4, 1),
    ];
    const parts = outsideRegions(face, [
      { ...square(0, 0, 2, 2), base: 0, sweep: [2, 2, 1] },
    ]);
    expect(parts.map(area).sort()).toEqual([2, 2]);
    for (const part of parts) {
      const offsets = part.map(({ point: [x, y] }) => x - y);
      expect(
        offsets.every((offset) => offset >= 2) ||
          offsets.every((offset) => offset <= -2),
      ).toBe(true);
    }
  });

  test("cuts only between a region's base and top", () => {
    // A wall's face standing from a height of 0 to 4.
    const face = [
      vertex(0, 0, 0),
      vertex(4, 0, 0),
      vertex(4, 0, 4),
      vertex(0, 0, 4),
    ];
    const area3 = (parts: Vertex[][]) =>
      parts.reduce((sum, part) => {
        let twice = 0;
        part.forEach((v, i) => {
          const w = part[(i + 1) % part.length] as Vertex;
          twice += v.point[0] * w.point[2] - w.point[0] * v.point[2];
        });
        return sum + Math.abs(twice) / 2;
      }, 0);
    const region = { ...square(-1, -1, 2, 1), base: 1, top: 3 };
    // The region takes x from 0 to 2 between heights 1 and 3: 4 of the face's 16.
    expect(area3(outsideRegions(face, [region]))).toBeCloseTo(12);
    expect(outsideRegions(face, [{ ...region, base: 5 }])[0]).toBe(face);
  });
});
