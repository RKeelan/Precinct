/**
 * Where points and outlines lie relative to an outline: inside it, outside it, or on its edges.
 * Outlines have no holes, so one outline lies within another exactly when its edges do.
 */

import { type Arc, type Edge, stationAt } from "./edges.ts";
import { meetings } from "./shape.ts";
import { TOLERANCE } from "./tolerance.ts";
import { cross, distance, dot, length, type Point, sub } from "./vector.ts";

export type Placing = "inside" | "outside" | "on";

/** The angle from `a` to `b`, seen from `p`: positive anticlockwise, within (−π, π]. */
function angleSeen(p: Point, a: Point, b: Point): number {
  const u = sub(a, p);
  const v = sub(b, p);
  return Math.atan2(cross(u, v), dot(u, v));
}

/** The angle between `point` and an arc's start, along its sweep, in [0, 2π). */
function angleAlong(arc: Arc, point: Point): number {
  const angle = Math.atan2(point[1] - arc.centre[1], point[0] - arc.centre[0]);
  const turn = 2 * Math.PI;
  const offset = Math.sign(arc.sweep) * (angle - arc.startAngle);
  return ((offset % turn) + turn) % turn;
}

/** The distance from a point to an edge. */
export function distanceTo(edge: Edge, p: Point): number {
  if (edge.shape === "segment") {
    const d = sub(edge.end, edge.start);
    const l = length(d);
    const t = Math.max(0, Math.min(l, dot(sub(p, edge.start), d) / l));
    return distance(p, [
      edge.start[0] + (d[0] * t) / l,
      edge.start[1] + (d[1] * t) / l,
    ]);
  }
  if (angleAlong(edge, p) <= Math.abs(edge.sweep)) {
    return Math.abs(distance(p, edge.centre) - edge.radius);
  }
  return Math.min(distance(p, edge.start), distance(p, edge.end));
}

/**
 * The angle an edge turns through, seen from `p`. For an arc, that of its chord, and a whole turn
 * more where `p` lies between the chord and the arc.
 */
function turning(edge: Edge, p: Point): number {
  if (edge.shape === "segment") return angleSeen(p, edge.start, edge.end);
  const withinCircle = distance(p, edge.centre) < edge.radius;
  const whole = 2 * Math.PI * Math.sign(edge.sweep);
  if (Math.abs(Math.abs(edge.sweep) - 2 * Math.PI) < 1e-9) {
    return withinCircle ? whole : 0;
  }
  const chord = sub(edge.end, edge.start);
  const middle = stationAt(edge, edge.length / 2).point;
  const arcSide = cross(chord, sub(middle, edge.start));
  const pointSide = cross(chord, sub(p, edge.start));
  const between = withinCircle && arcSide * pointSide > 0;
  return angleSeen(p, edge.start, edge.end) + (between ? whole : 0);
}

/** Where a point lies relative to a closed outline. */
export function placePoint(p: Point, edges: Edge[]): Placing {
  if (edges.some((edge) => distanceTo(edge, p) <= TOLERANCE)) return "on";
  const winding = edges.reduce((sum, edge) => sum + turning(edge, p), 0);
  return Math.abs(winding) > Math.PI ? "inside" : "outside";
}

/** The distance along an edge from its start to a point on it. */
export function distanceAlong(edge: Edge, p: Point): number {
  if (edge.shape === "segment") {
    return dot(sub(p, edge.start), sub(edge.end, edge.start)) / edge.length;
  }
  const along = angleAlong(edge, p) * edge.radius;
  // A point just before the start, within the tolerance, comes out a whole turn on.
  return along > edge.length + TOLERANCE ? 0 : Math.min(along, edge.length);
}

/**
 * Where each piece of an outline's edges lies relative to another outline, the edges being cut
 * wherever they meet the other's.
 */
function placePieces(edges: Edge[], other: Edge[]): Set<Placing> {
  const placings = new Set<Placing>();
  for (const edge of edges) {
    const cuts = [0, edge.length];
    for (const against of other) {
      for (const p of meetings(edge, against))
        cuts.push(distanceAlong(edge, p));
    }
    cuts.sort((a, b) => a - b);
    for (let i = 1; i < cuts.length; i++) {
      const from = cuts[i - 1] ?? 0;
      const to = cuts[i] ?? 0;
      if (to - from <= TOLERANCE) continue;
      placings.add(placePoint(stationAt(edge, (from + to) / 2).point, other));
    }
  }
  return placings;
}

/** Whether outline `a` lies within outline `b`, touching its edges or not. */
export function within(a: Edge[], b: Edge[]): boolean {
  return !placePieces(a, b).has("outside");
}

/**
 * Whether two outlines partly overlap: they share some area, and neither lies within the other.
 * Outlines that only touch share no area.
 */
export function partlyOverlap(a: Edge[], b: Edge[]): boolean {
  const aInB = placePieces(a, b);
  const bInA = placePieces(b, a);
  if (!aInB.has("outside") || !bInA.has("outside")) return false;
  return aInB.has("inside") || bInA.has("inside");
}
