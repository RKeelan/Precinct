/** Boxes round outlines, for skipping outlines that lie apart before testing them exactly. */

import { type Edge, extentAlong } from "../model/edges.ts";
import { placePoint } from "../model/region.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import type { Point } from "../model/vector.ts";

/** The least and greatest x and y of an outline. */
export interface Box {
  min: Point;
  max: Point;
}

export function boxOf(edges: readonly Edge[]): Box {
  const [minX, maxX] = extentAlong(edges, [0, 0], [1, 0]);
  const [minY, maxY] = extentAlong(edges, [0, 0], [0, 1]);
  return { min: [minX, minY], max: [maxX, maxY] };
}

/** The box round some points. */
export function boxOfPoints(points: readonly Point[]): Box {
  const min: Point = [Infinity, Infinity];
  const max: Point = [-Infinity, -Infinity];
  for (const [x, y] of points) {
    min[0] = Math.min(min[0], x);
    min[1] = Math.min(min[1], y);
    max[0] = Math.max(max[0], x);
    max[1] = Math.max(max[1], y);
  }
  return { min, max };
}

/** A box that holds only a point. */
export const pointBox = (p: Point): Box => ({ min: p, max: p });

/** Whether two boxes meet, within the tolerance. */
export function boxesMeet(a: Box, b: Box): boolean {
  return (
    a.min[0] <= b.max[0] + TOLERANCE &&
    b.min[0] <= a.max[0] + TOLERANCE &&
    a.min[1] <= b.max[1] + TOLERANCE &&
    b.min[1] <= a.max[1] + TOLERANCE
  );
}

/** Whether a point lies in a box, or within the tolerance of it. */
export function inBox(box: Box, p: Point): boolean {
  return (
    p[0] >= box.min[0] - TOLERANCE &&
    p[0] <= box.max[0] + TOLERANCE &&
    p[1] >= box.min[1] - TOLERANCE &&
    p[1] <= box.max[1] + TOLERANCE
  );
}

/** Whether a point lies within an outline, on its edges or inside it. */
export function holds(outline: readonly Edge[], box: Box, p: Point): boolean {
  return inBox(box, p) && placePoint(p, outline) !== "outside";
}
