import { describe, expect, test } from "bun:test";
import { type Edge, segment } from "./edges.ts";
import { placePoint } from "./region.ts";
import { add, type Point, polar, scale } from "./vector.ts";

/** An arc about the origin, between two angles in radians. */
function arc(radius: number, from: number, to: number): Edge {
  return {
    shape: "arc",
    centre: [0, 0],
    radius,
    start: scale(polar(from), radius),
    end: scale(polar(to), radius),
    startAngle: from,
    sweep: to - from,
    length: radius * Math.abs(to - from),
  };
}

describe("a point on the chord of a curved wall's inner face", () => {
  // The point lies outside the wall, in the room that the wall curves round. The wall is turned
  // through many angles, since rounding puts the point to either side of the chord.
  test("lies outside the wall at any rotation", () => {
    const inside: string[] = [];
    for (let degrees = 0; degrees < 360; degrees++) {
      const from = (degrees * Math.PI) / 180;
      const to = from + 2.9;
      const inner = arc(2.5, to, from);
      const outer = arc(2.9, from, to);
      const wall = [
        inner,
        segment(inner.end, outer.start),
        outer,
        segment(outer.end, inner.start),
      ];
      for (const at of [0.25, 0.5, 0.7]) {
        const p: Point = add(scale(inner.start, 1 - at), scale(inner.end, at));
        if (placePoint(p, wall) !== "outside") inside.push(`${degrees}, ${at}`);
      }
    }
    expect(inside).toEqual([]);
  });
});
