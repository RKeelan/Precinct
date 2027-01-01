/**
 * The sides of an arcade's bays: its sill, its jambs and the underside of its arch or beam. A mass
 * that stands in the bay hides what it touches of them.
 */

import { add, normalise, type Point, scale, sub } from "../model/vector.ts";
import type { Vec3 } from "../look.ts";
import { boxesMeet, boxOfPoints } from "../walls/box.ts";
import type { PlanMass } from "../walls/plan.ts";
import {
  arrange,
  inRing,
  type Ring,
  ringSegments,
  SNAP,
} from "./arrangement.ts";
import { localPoint, type OpenBay } from "./bays.ts";
import type { Context } from "./context.ts";
import { outlinePoints } from "./facet.ts";
import { holePoint } from "./holes.ts";

/** Pick the bay side of a coincident face without crossing a gap in the arrangement. */
const BESIDE = SNAP / 10;

/**
 * The parts that show of the side of a bay from `a` to `b`, which are points of its outline,
 * anticlockwise seen from the front, or nothing where the whole of it does. `masses` are those that
 * can stand in the bay.
 */
export function bayLining(
  context: Context,
  bay: OpenBay,
  [a, b]: [Point, Point],
  masses: readonly PlanMass[],
): [Vec3, Vec3, Vec3][] | undefined {
  const { depth, origin } = bay.frame;
  const along = normalise(sub(b, a));
  const inward: Point = [-along[1], along[0]];
  const length = Math.hypot(...sub(b, a));
  const at = ([t, y]: Point): Vec3 =>
    holePoint(bay.frame, add(a, scale(along, t)), y);
  const side: Ring = [
    [0, 0],
    [length, 0],
    [length, depth],
    [0, depth],
  ];
  const box = boxOfPoints(
    side.map((p): Point => {
      const [x, y] = at(p);
      return [x, y];
    }),
  );
  const near = masses
    .filter((mass) => boxesMeet(mass.box, box))
    .map(({ outline, bottom, top }) => ({
      ring: outlinePoints(outline, context.lod).map((p) => localPoint(bay, p)),
      bottom,
      top,
    }));
  if (near.length === 0) return undefined;
  const upright = Math.abs(along[0]) < 1e-9;
  const horizontal = Math.abs(along[1]) < 1e-9;
  // Only a vertical or horizontal side can coincide with a face of a mass.
  const beside = upright || horizontal ? add(a, scale(inward, BESIDE)) : a;
  const lines: [Point, Point][] = [];
  // Divide the side where the masses meet its plane.
  for (const { ring, bottom, top } of near) {
    if (!horizontal)
      for (const z of [bottom, top]) {
        const t = (z - origin[2] - a[1]) / along[1];
        if (t > 1e-6 && t < length - 1e-6)
          lines.push([
            [t, 0],
            [t, depth],
          ]);
      }
    if (!upright) {
      const across = ring.map(([x, y]): Point => [(x - a[0]) / along[0], y]);
      lines.push(...ringSegments([across]));
      continue;
    }
    for (const [p, q] of ringSegments([ring])) {
      if (p[0] <= beside[0] === q[0] <= beside[0]) continue;
      // The end of a mass can lie just short of the plane, or in it.
      const t = (a[0] - p[0]) / (q[0] - p[0]);
      const y = p[1] + (q[1] - p[1]) * Math.min(Math.max(t, 0), 1);
      if (y > 1e-6 && y < depth - 1e-6)
        lines.push([
          [0, y],
          [length, y],
        ]);
    }
  }
  const shown: [Vec3, Vec3, Vec3][] = [];
  let hidden = false;
  for (const cell of arrange([...ringSegments([side]), ...lines])) {
    if (!inRing(cell.sample, side)) continue;
    const [t, y] = cell.sample;
    const [x, height] = add(beside, scale(along, t));
    const z = origin[2] + height;
    if (
      near.some(
        ({ bottom, top, ring }) =>
          bottom < z && z < top && inRing([x, y], ring),
      )
    )
      hidden = true;
    else
      shown.push(...cell.triangles.map((t) => t.map(at) as [Vec3, Vec3, Vec3]));
  }
  return hidden ? shown : undefined;
}
