/**
 * The sides of an arcade's bays: its sill, its jambs and the underside of its arch or beam. A mass
 * that stands in the bay hides what it touches of them.
 */

import { TOLERANCE } from "../model/tolerance.ts";
import { add, normalise, type Point, scale, sub } from "../model/vector.ts";
import type { Vec3 } from "../look.ts";
import { type Box, boxesMeet } from "../walls/box.ts";
import type { PlanMass } from "../walls/plan.ts";
import { arrange, inRing, type Ring, ringSegments } from "./arrangement.ts";
import { localPoint, type OpenBay } from "./bays.ts";
import { type Context, holdsAt } from "./context.ts";
import { outlinePoints } from "./facet.ts";
import { holePoint } from "./holes.ts";

/** How far in front of a side to look for a mass: more than the tolerance of an outline. */
const BESIDE = 2 * TOLERANCE;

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
  /** The point at a distance along the side and across the wall, moved into the bay by `out`. */
  const at = ([t, y]: Point, out = 0): Vec3 =>
    holePoint(bay.frame, add(a, add(scale(along, t), scale(inward, out))), y);
  const side: Ring = [
    [0, 0],
    [length, 0],
    [length, depth],
    [0, depth],
  ];
  const corners = side.map((p) => at(p));
  const box: Box = {
    min: [0, 1].map(
      (k) => Math.min(...corners.map((p) => p[k] as number)) - BESIDE,
    ) as Point,
    max: [0, 1].map(
      (k) => Math.max(...corners.map((p) => p[k] as number)) + BESIDE,
    ) as Point,
  };
  const near = masses.filter((mass) => boxesMeet(mass.box, box));
  if (near.length === 0) return undefined;
  const upright = Math.abs(along[0]) < 1e-9;
  const lines: [Point, Point][] = [];
  // Divide the side where the masses meet its plane.
  for (const { outline, bottom, top } of near) {
    const ring = outlinePoints(outline, context.lod).map((p) =>
      localPoint(bay, p),
    );
    if (Math.abs(along[1]) > 1e-9)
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
    const beside = a[0] + inward[0] * BESIDE;
    for (const [p, q] of ringSegments([ring])) {
      if (p[0] <= beside === q[0] <= beside) continue;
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
    const [x, y, z] = at(cell.sample, BESIDE);
    if (
      near.some(
        (mass) =>
          mass.bottom < z &&
          z < mass.top &&
          holdsAt(context, mass.outline, [x, y]),
      )
    )
      hidden = true;
    else
      shown.push(
        ...cell.triangles.map((t) => t.map((p) => at(p)) as [Vec3, Vec3, Vec3]),
      );
  }
  return hidden ? shown : undefined;
}
