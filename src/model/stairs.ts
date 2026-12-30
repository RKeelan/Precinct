/**
 * Where a stair stands in plan and where it arrives, as building.md's Stairs section gives them, in
 * the frame of its holder.
 */

import {
  circleEdge,
  type Edge,
  endTangents,
  offsetEdge,
  partBetween,
  pathEdges,
  reversed,
  segment,
  stationAt,
} from "./edges.ts";
import type { FlightStair, NewelStair, Stair } from "./types.ts";
import { add, cross, dot, left, type Point, scale, sub } from "./vector.ts";

/** Half the angle of a newel's exit, in radians. */
export const HALF_EXIT = Math.PI / 6;

/** The least change of direction in a flight's path that is a turn, with a landing: 1 degree. */
const LEAST_TURN = Math.PI / 180;

/**
 * The part of a newel's rim round the middle of its exit at the height it serves at `index`, from
 * the angle `below` before the middle, in the direction it climbs, to the angle `above` after it.
 */
export function exitOf(
  stair: NewelStair,
  index: number,
  below = HALF_EXIT,
  above = HALF_EXIT,
): Edge | undefined {
  const exit = stair.exits[index];
  if (exit === undefined) return undefined;
  const rim = circleEdge(stair.position, stair.diameter / 2);
  const middle = (exit * Math.PI) / 180;
  const startAngle = middle - (stair.clockwise ? above : below);
  const length = (below + above) * rim.radius;
  return partBetween({ ...rim, startAngle }, 0, length);
}

/** The line across the foot of a flight or ladder, at `index` 0, or across its head. */
export function flightEnd(stair: FlightStair, index: number): Edge | undefined {
  const { edges } = stair.centreline;
  const edge = index === 0 ? edges[0] : edges[edges.length - 1];
  if (edge === undefined) return undefined;
  const { point, tangent } = stationAt(edge, index === 0 ? 0 : edge.length);
  const across = scale(left(tangent), stair.width / 2);
  return segment(sub(point, across), add(point, across));
}

/** A part of a stair's footprint: the ground that lies within every one of these outlines. */
export type FootprintPart = Edge[][];

/**
 * A stair's footprint, as parts that together cover it: a newel's circle, or a flight's path at its
 * width with its landings. A landing is taken as the ground common to the square along the flight
 * before the turn and the square along the flight after it, which are the same at a square turn.
 */
export function footprintOfStair(stair: Stair): FootprintPart[] {
  if ("exits" in stair)
    return [[[circleEdge(stair.position, stair.diameter / 2)]]];
  const { edges } = stair.centreline;
  const half = stair.width / 2;
  const parts: FootprintPart[] = edges.map((edge) => [strip(edge, half)]);
  for (const [i, edge] of edges.entries()) {
    const next = edges[i + 1];
    if (next === undefined) continue;
    const before = endTangents(edge)[1];
    const after = endTangents(next)[0];
    const turn = Math.abs(Math.atan2(cross(before, after), dot(before, after)));
    if (turn < LEAST_TURN) continue;
    parts.push([square(edge.end, before, half), square(edge.end, after, half)]);
  }
  return parts;
}

/** The outline of an edge widened by `half` to each side. */
function strip(edge: Edge, half: number): Edge[] {
  const near = offsetEdge(edge, -half);
  const far = offsetEdge(edge, half);
  return [
    near,
    segment(near.end, far.end),
    reversed(far),
    segment(far.start, near.start),
  ];
}

/** A square about a point with two sides along a direction, each side `half` from the point. */
function square(centre: Point, along: Point, half: number): Edge[] {
  const u = scale(along, half);
  const v = scale(left(along), half);
  return pathEdges(
    [
      sub(sub(centre, u), v),
      sub(add(centre, u), v),
      add(add(centre, u), v),
      add(sub(centre, u), v),
    ],
    true,
  );
}
