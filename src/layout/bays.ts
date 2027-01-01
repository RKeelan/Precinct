/**
 * The bays of arcades, and the openings with no filling, as open space. The body of an arcade or of
 * a wall is the whole of it, and its bays and openings are cut from the faces. A mass can stand in a
 * bay, where its faces show through the opening, and whatever lies beyond them is found with the bay
 * left out of the body. The earth outside a sunken room can show through either.
 */

import type { Id } from "../model/types.ts";
import { overlap } from "../model/region.ts";
import { dot, type Point, sub } from "../model/vector.ts";
import { boxesMeet } from "../walls/box.ts";
import {
  cutsMass,
  type Plan,
  type PlanMass,
  type PlanSpace,
} from "../walls/plan.ts";
import type { ArcadeStanding, Walls } from "../walls/types.ts";
import type { Ring } from "./arrangement.ts";
import { type HoleShape, holePoint } from "./holes.ts";

/**
 * The open space of an opening with no filling, or of one bay of an arcade and the line of supports
 * beside it up to the springing.
 */
export interface OpenBay {
  /** What it is cut from. */
  of: "arcade" | "wall";
  /** The space whose edge that stands on, unless it is a free-standing wall. */
  space?: PlanSpace;
  frame: Pick<HoleShape, "origin" | "x" | "y" | "front" | "depth">;
  /** The masses that give way to the bay. */
  cleared: ReadonlySet<Id>;
}

/**
 * Whether a mass gives way to the bays of an arcade. A space cut from a mass takes the openings on
 * its edges with it, so the bays are open through the wall between such a space and its neighbour.
 */
export function givesWay(
  plan: Plan,
  walls: Walls,
  { source }: ArcadeStanding,
  mass: PlanMass,
): boolean {
  if (mass.mode !== "subtractive") return false;
  const beside = new Set(
    walls.stretches
      .filter(({ edges }) =>
        edges.some((e) => e.space === source.space && e.edge === source.edge),
      )
      .flatMap(({ edges }) => edges.map((e) => e.space)),
  );
  return plan.spaces.some(
    (space) =>
      beside.has(space.id) &&
      cutsMass(space, mass) &&
      mass.top > space.floor &&
      mass.bottom < (space.ceilingTop ?? Number.POSITIVE_INFINITY) &&
      boxesMeet(mass.box, space.box) &&
      overlap(mass.outline, space.outline),
  );
}

/** Where a point in plan lies in a bay's frame. */
export function localPoint(
  { frame: { origin, x, y } }: OpenBay,
  p: Point,
): Point {
  const from = sub(p, [origin[0], origin[1]]);
  return [dot(from, x), dot(from, y)];
}

/** Where a line of constant x or z crosses a profile. Measure the same facets at `station`. */
function crossings(
  profile: Ring,
  axis: 0 | 1,
  at: number,
  station = at,
): number[] {
  const other = axis === 0 ? 1 : 0;
  return profile.flatMap((a, i) => {
    const b = profile[(i + 1) % profile.length] as Point;
    if (a[axis] <= at === b[axis] <= at) return [];
    const t = Math.max(
      0,
      Math.min(1, (station - a[axis]) / (b[axis] - a[axis])),
    );
    return [a[other] + t * (b[other] - a[other])];
  });
}

/**
 * The heights between which a bay is open at a point, if it is there. The sample picks the
 * facets of the head and sill. Their heights can be taken at the edge of the cell, even at a jamb.
 */
export function openHeights(
  bay: OpenBay,
  p: Point,
  heightPoint = p,
): [number, number] | undefined {
  const [x, y] = localPoint(bay, p);
  const { front, depth, origin } = bay.frame;
  if (y <= 0 || y >= depth) return undefined;
  const at = heightPoint === p ? x : localPoint(bay, heightPoint)[0];
  const heights = crossings(front, 0, x, at);
  if (heights.length < 2) return undefined;
  return [origin[2] + Math.min(...heights), origin[2] + Math.max(...heights)];
}

/** Whether a point lies in the open space of a bay. */
export function inBay(
  bays: readonly OpenBay[],
  p: Point,
  z: number,
  heightPoint = p,
): boolean {
  return bays.some((bay) => {
    const open = openHeights(bay, p, heightPoint);
    return open !== undefined && open[0] < z && z < open[1];
  });
}

/** Whether a mass gives way to a bay at a point. */
export function clearedAt(
  bays: readonly OpenBay[],
  mass: PlanMass,
  p: Point,
  z: number,
): boolean {
  return inBay(
    bays.filter(({ cleared }) => cleared.has(mass.id)),
    p,
    z,
  );
}

/** Whether a point lies over or under the opening of a bay, in the wall that the bay is cut from. */
export function besideBay(
  bays: readonly OpenBay[],
  p: Point,
  z: number,
): boolean {
  return (
    !inBay(bays, p, z) && bays.some((bay) => openHeights(bay, p) !== undefined)
  );
}

/** The part of a bay's plan between two positions along it. */
function strip({ frame }: OpenBay, lo: number, hi: number): Ring {
  const at = (x: number, y: number): Point => {
    const [u, v] = holePoint(frame, [x, 0], y);
    return [u, v];
  };
  return [at(lo, 0), at(hi, 0), at(hi, frame.depth), at(lo, frame.depth)];
}

/** Divide the plan at the ends of each facet that can meet the ground. */
export function baysBelow(bays: readonly OpenBay[], height: number): Ring[] {
  return bays.flatMap((bay) => {
    const { front, origin } = bay.frame;
    return front.flatMap(([x, z], i) => {
      const [u, v] = front[(i + 1) % front.length] as Point;
      if (Math.abs(u - x) < 1e-6 || origin[2] + Math.min(z, v) >= height)
        return [];
      return [strip(bay, Math.min(x, u), Math.max(x, u))];
    });
  });
}

/** The plans of the bays at a height. */
export function baysAt(bays: readonly OpenBay[], z: number): Ring[] {
  return bays.flatMap((bay) => {
    const { frame } = bay;
    const xs = crossings(frame.front as Ring, 1, z - frame.origin[2]);
    if (xs.length < 2) return [];
    return [strip(bay, Math.min(...xs), Math.max(...xs))];
  });
}

/**
 * The edges of the bays on an upright plane, as segments of its distance and height: `origin` is
 * where the distance is 0, and `direction` the way it runs.
 */
export function baysAcross(
  bays: readonly OpenBay[],
  origin: Point,
  direction: Point,
): [Point, Point][] {
  return bays.flatMap((bay): [Point, Point][] => {
    const { x, y, front, depth } = bay.frame;
    const sill = bay.frame.origin[2];
    const from = localPoint(bay, origin);
    const along = dot(direction, x);
    const over = dot(direction, y);
    // The part of the plane that lies within the wall.
    let [low, high] = [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY];
    if (Math.abs(over) > 1e-9) {
      const ends = [-from[1] / over, (depth - from[1]) / over];
      low = Math.min(...ends);
      high = Math.max(...ends);
    } else if (from[1] < 1e-6 || from[1] > depth - 1e-6) return [];
    if (Math.abs(along) <= 1e-9)
      return crossings(front as Ring, 0, from[0]).map((z) => [
        [low, sill + z],
        [high, sill + z],
      ]);
    return front.flatMap((a, i): [Point, Point][] => {
      const b = front[(i + 1) % front.length] as Point;
      const [u, v] = [(a[0] - from[0]) / along, (b[0] - from[0]) / along];
      if (Math.abs(v - u) <= 1e-9)
        return u < low || u > high
          ? []
          : [
              [
                [u, sill + a[1]],
                [u, sill + b[1]],
              ],
            ];
      const at = (w: number): Point => [
        w,
        sill + a[1] + ((b[1] - a[1]) * (w - u)) / (v - u),
      ];
      const start = Math.max(low, Math.min(u, v));
      const end = Math.min(high, Math.max(u, v));
      return end - start <= 1e-9 ? [] : [[at(start), at(end)]];
    });
  });
}
