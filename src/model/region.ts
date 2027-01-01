/**
 * Where points and outlines lie relative to an outline: inside it, outside it, or on its edges.
 * Outlines have no holes, so one outline lies within another exactly when its edges do.
 */

import { type Arc, type Edge, type Station, stationAt } from "./edges.ts";
import { meetings } from "./shape.ts";
import { TOLERANCE } from "./tolerance.ts";
import { cross, distance, dot, type Point, sub } from "./vector.ts";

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
    const { start, end } = edge;
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    const l = Math.hypot(dx, dy);
    const along = ((p[0] - start[0]) * dx + (p[1] - start[1]) * dy) / l;
    const t = Math.max(0, Math.min(l, along));
    return Math.hypot(
      p[0] - (start[0] + (dx * t) / l),
      p[1] - (start[1] + (dy * t) / l),
    );
  }
  if (angleAlong(edge, p) <= Math.abs(edge.sweep)) {
    return Math.abs(distance(p, edge.centre) - edge.radius);
  }
  return Math.min(distance(p, edge.start), distance(p, edge.end));
}

/** Whether a point is too far from an edge to be on it, told without working out the distance. */
function apartFrom(edge: Edge, p: Point): boolean {
  // Twice the tolerance allows for rounding.
  const reach = 2 * TOLERANCE;
  if (edge.shape === "arc")
    return Math.abs(distance(p, edge.centre) - edge.radius) > reach;
  const { start, end } = edge;
  return (
    (p[0] < start[0] - reach && p[0] < end[0] - reach) ||
    (p[0] > start[0] + reach && p[0] > end[0] + reach) ||
    (p[1] < start[1] - reach && p[1] < end[1] - reach) ||
    (p[1] > start[1] + reach && p[1] > end[1] + reach)
  );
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
  const seen = angleSeen(p, edge.start, edge.end);
  if (!withinCircle) return seen;
  // Which side of the chord the point is on comes from the angle itself, so that the two agree for
  // a point on the chord, where rounding decides both.
  const pointSide = seen >= 0 ? 1 : -1;
  const chord = sub(edge.end, edge.start);
  const middle = stationAt(edge, edge.length / 2).point;
  const arcSide = cross(chord, sub(middle, edge.start));
  return seen + (arcSide * pointSide > 0 ? whole : 0);
}

/**
 * How many times a ring of straight edges turns round a point that is not on it, counted where the
 * ring crosses the line to the point's right. Undefined if an edge does not start exactly where the
 * last one ends.
 */
function turnsRound(edges: readonly Edge[], p: Point): number | undefined {
  let turns = 0;
  let last = edges[edges.length - 1]?.end;
  for (const { shape, start, end } of edges) {
    if (shape !== "segment" || start[0] !== last?.[0] || start[1] !== last[1])
      return undefined;
    last = end;
    const rises = start[1] <= p[1];
    if (rises === end[1] <= p[1]) continue;
    const side =
      (end[0] - start[0]) * (p[1] - start[1]) -
      (p[0] - start[0]) * (end[1] - start[1]);
    if (rises ? side > 0 : side < 0) turns += rises ? 1 : -1;
  }
  return turns;
}

/** Where a point lies relative to a closed outline. */
export function placePoint(p: Point, edges: readonly Edge[]): Placing {
  for (const edge of edges)
    if (!apartFrom(edge, p) && distanceTo(edge, p) <= TOLERANCE) return "on";
  return insideOutline(p, edges) ? "inside" : "outside";
}

/** Whether an interior sample lies inside an outline, without widening its edges by the plan tolerance. */
export function insideOutline(p: Point, edges: readonly Edge[]): boolean {
  const turns = turnsRound(edges, p);
  if (turns !== undefined) return turns !== 0;
  const winding = edges.reduce((sum, edge) => sum + turning(edge, p), 0);
  return Math.abs(winding) > Math.PI;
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
function placePieces(
  edges: readonly Edge[],
  other: readonly Edge[],
): Set<Placing> {
  return new Set(
    pieceStations(edges, other).map(({ point }) => placePoint(point, other)),
  );
}

/** Whether some length of an edge lies within an outline or along its edges. */
export function runsThrough(edge: Edge, outline: readonly Edge[]): boolean {
  const places = placePieces([edge], outline);
  return places.has("inside") || places.has("on");
}

/** The middle of each piece of the edges, the edges being cut wherever they meet `cutters`. */
export function pieceStations(
  edges: readonly Edge[],
  cutters: readonly Edge[],
): Station[] {
  const middles: Station[] = [];
  for (const edge of edges) {
    const cuts = [0, edge.length];
    for (const against of cutters) {
      for (const p of meetings(edge, against))
        cuts.push(distanceAlong(edge, p));
    }
    cuts.sort((a, b) => a - b);
    for (let i = 1; i < cuts.length; i++) {
      const from = cuts[i - 1] ?? 0;
      const to = cuts[i] ?? 0;
      if (to - from <= TOLERANCE) continue;
      middles.push(stationAt(edge, (from + to) / 2));
    }
  }
  return middles;
}

/** Whether outline `a` lies within outline `b`, touching its edges or not. */
export function within(a: readonly Edge[], b: readonly Edge[]): boolean {
  return !placePieces(a, b).has("outside");
}

/**
 * Whether outline `a` lies within the union of the outlines `regions`, touching their edges or not:
 * its edges lie within the union, and no edge of the union lies inside it.
 */
export function withinUnion(
  a: readonly Edge[],
  regions: readonly (readonly Edge[])[],
): boolean {
  const covered = (p: Point, among: readonly (readonly Edge[])[]) =>
    among.some((r) => placePoint(p, r) !== "outside");
  if (
    !pieceStations(a, regions.flat()).every(({ point }) =>
      covered(point, regions),
    )
  ) {
    return false;
  }
  for (const [k, region] of regions.entries()) {
    const others = regions.filter((_, j) => j !== k);
    for (const { point: p } of pieceStations(region, [
      ...a,
      ...others.flat(),
    ])) {
      if (placePoint(p, a) === "inside" && !covered(p, others)) return false;
    }
  }
  return true;
}

/**
 * Whether two outlines partly overlap: they share some area, and neither lies within the other.
 * Outlines that only touch share no area.
 */
export function partlyOverlap(a: readonly Edge[], b: readonly Edge[]): boolean {
  const aInB = placePieces(a, b);
  const bInA = placePieces(b, a);
  if (!aInB.has("outside") || !bInA.has("outside")) return false;
  return aInB.has("inside") || bInA.has("inside");
}

/**
 * Whether two outlines share some area: one lies within the other, they partly overlap, or they
 * are the same outline. Outlines that only touch share no area.
 */
export function overlap(a: readonly Edge[], b: readonly Edge[]): boolean {
  const aInB = placePieces(a, b);
  const bInA = placePieces(b, a);
  if (aInB.has("inside") || bInA.has("inside")) return true;
  return aInB.size === 1 && aInB.has("on") && bInA.size === 1 && bInA.has("on");
}
