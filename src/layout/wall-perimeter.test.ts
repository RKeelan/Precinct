import { describe, expect, test } from "bun:test";
import type { Point } from "../model/vector.ts";
import { sourceBoundary } from "./wall-perimeter.ts";

/** The angle of the `i`th of `count` points round a circle, from −π. */
const around = (i: number, count: number) =>
  2 * Math.PI * (i / count) - Math.PI;

describe("the source edges of a chord", () => {
  test("are found whichever way it runs from a point linked to many others", () => {
    const hub: Point = [3, 2];
    // Whole steps of a grid, so that the points of a chord stand exactly in line.
    const ways: Point[] = [];
    for (let x = -4; x <= 4; x++)
      for (let y = -4; y <= 4; y++) if (x !== 0 || y !== 0) ways.push([x, y]);
    const chords = ways.map(([x, y]) =>
      [0, 1, 2, 3].map((k): Point =>
        k === 0 ? hub : [3 + 0.25 * k * x, 2 + 0.25 * k * y],
      ),
    );
    const boundary = sourceBoundary({
      outer: [],
      holes: chords.flatMap((chord) =>
        chord.slice(1).map((p, i) => [chord[i] as Point, p]),
      ),
    });
    for (const chord of chords) {
      const back = chord.toReversed();
      expect(boundary(hub, chord[3] as Point)).toEqual(chord);
      expect(boundary(back[0] as Point, hub)).toEqual(back);
    }
  });

  test("take work in step with the number of points linked to one", () => {
    const readsOf = (count: number) => {
      let reads = 0;
      const counted = (x: number, y: number): Point =>
        new Proxy<Point>([x, y], {
          get(point, key) {
            if (key === "0") reads++;
            return Reflect.get(point, key);
          },
        });
      const hub = counted(0, 0);
      const rim = Array.from({ length: count }, (_, i) =>
        counted(9 * Math.cos(around(i, count)), 9 * Math.sin(around(i, count))),
      );
      const boundary = sourceBoundary({
        outer: rim,
        holes: [],
        triangles: rim.map((p, i) => [hub, p, rim[(i + 1) % count] as Point]),
      });
      for (const p of rim) expect(boundary(hub, p)).toEqual([hub, p]);
      return reads;
    };
    expect(readsOf(400) / readsOf(200)).toBeLessThan(2.2);
  });
});
