/** Properties of closed outlines and open paths made of edges: area, centroid, crossing, convexity. */

import { type Arc, type Edge, endTangents, turnsLeft } from "./edges.ts";
import { coincide, TOLERANCE } from "./tolerance.ts";
import {
  add,
  cross,
  distance,
  dot,
  length,
  type Point,
  polar,
  scale,
  sub,
} from "./vector.ts";

/** The signed area of a circular segment between an arc and its chord: positive for an anticlockwise arc. */
function segmentArea(arc: Arc): number {
  const theta = Math.abs(arc.sweep);
  return (
    (Math.sign(arc.sweep) * arc.radius ** 2 * (theta - Math.sin(theta))) / 2
  );
}

/** The signed area of a closed outline: positive when it runs anticlockwise. */
export function signedArea(edges: Edge[]): number {
  let area = 0;
  for (const edge of edges) {
    area += cross(edge.start, edge.end) / 2;
    if (edge.shape === "arc") area += segmentArea(edge);
  }
  return area;
}

/** The centroid of the area of a closed outline. */
export function centroid(edges: Edge[]): Point {
  let area = 0;
  let moment: Point = [0, 0];
  for (const edge of edges) {
    const triangle = cross(edge.start, edge.end) / 2;
    area += triangle;
    moment = add(moment, scale(add(edge.start, edge.end), triangle / 3));
    if (edge.shape === "arc") {
      const piece = segmentArea(edge);
      const theta = Math.abs(edge.sweep);
      const reach =
        (4 * edge.radius * Math.sin(theta / 2) ** 3) /
        (3 * (theta - Math.sin(theta)));
      const middle = polar(edge.startAngle + edge.sweep / 2);
      area += piece;
      moment = add(
        moment,
        scale(add(edge.centre, scale(middle, reach)), piece),
      );
    }
  }
  return scale(moment, 1 / area);
}

/** Whether an angle, in radians, lies within an arc's sweep, allowing the tolerance at each end. */
function onArc(arc: Arc, point: Point): boolean {
  const angle = Math.atan2(point[1] - arc.centre[1], point[0] - arc.centre[0]);
  const turn = 2 * Math.PI;
  const offset = Math.sign(arc.sweep) * (angle - arc.startAngle);
  const wrapped = ((offset % turn) + turn) % turn;
  const slack = TOLERANCE / arc.radius;
  return wrapped <= Math.abs(arc.sweep) + slack || wrapped >= turn - slack;
}

/** The points where two segments meet, with the ends of the length they share where they overlap. */
function segmentsMeet(a0: Point, a1: Point, b0: Point, b1: Point): Point[] {
  const da = sub(a1, a0);
  const db = sub(b1, b0);
  const la = length(da);
  const lb = length(db);
  const denominator = cross(da, db);
  if (Math.abs(denominator) <= 1e-12 * la * lb) {
    if (Math.abs(cross(da, sub(b0, a0))) / la > TOLERANCE) return [];
    const unit = scale(da, 1 / la);
    const s0 = dot(sub(b0, a0), unit);
    const s1 = dot(sub(b1, a0), unit);
    const from = Math.max(0, Math.min(s0, s1));
    const to = Math.min(la, Math.max(s0, s1));
    if (to < from - TOLERANCE) return [];
    return [add(a0, scale(unit, from)), add(a0, scale(unit, to))];
  }
  const offset = sub(b0, a0);
  const t = cross(offset, db) / denominator;
  const u = cross(offset, da) / denominator;
  const slackA = TOLERANCE / la;
  const slackB = TOLERANCE / lb;
  if (t < -slackA || t > 1 + slackA || u < -slackB || u > 1 + slackB) return [];
  return [add(a0, scale(da, t))];
}

/** The points where a segment meets an arc. */
function segmentMeetsArc(a0: Point, a1: Point, arc: Arc): Point[] {
  const d = sub(a1, a0);
  const la = length(d);
  const f = sub(a0, arc.centre);
  const qa = dot(d, d);
  const qb = 2 * dot(f, d);
  const qc = dot(f, f) - arc.radius ** 2;
  const discriminant = qb * qb - 4 * qa * qc;
  const nearest = Math.abs(cross(d, f)) / la;
  if (nearest > arc.radius + TOLERANCE) return [];
  const root = Math.sqrt(Math.max(0, discriminant));
  const slack = TOLERANCE / la;
  const ts =
    root === 0
      ? [-qb / (2 * qa)]
      : [(-qb - root) / (2 * qa), (-qb + root) / (2 * qa)];
  return ts
    .filter((t) => t >= -slack && t <= 1 + slack)
    .map((t) => add(a0, scale(d, t)))
    .filter((p) => onArc(arc, p));
}

/** The points where two arcs meet, with the ends of the length they share where they overlap. */
function arcsMeet(a: Arc, b: Arc): Point[] {
  const gap = distance(a.centre, b.centre);
  if (gap <= TOLERANCE && Math.abs(a.radius - b.radius) <= TOLERANCE) {
    return [a.start, a.end, b.start, b.end].filter(
      (p) => onArc(a, p) && onArc(b, p),
    );
  }
  if (
    gap > a.radius + b.radius + TOLERANCE ||
    gap < Math.abs(a.radius - b.radius) - TOLERANCE ||
    gap === 0
  ) {
    return [];
  }
  const along = (gap * gap + a.radius ** 2 - b.radius ** 2) / (2 * gap);
  const half = Math.sqrt(Math.max(0, a.radius ** 2 - along * along));
  const unit = scale(sub(b.centre, a.centre), 1 / gap);
  const foot = add(a.centre, scale(unit, along));
  const across: Point = [-unit[1] * half, unit[0] * half];
  const points = half === 0 ? [foot] : [add(foot, across), sub(foot, across)];
  return points.filter((p) => onArc(a, p) && onArc(b, p));
}

/** The points where two edges meet, with the ends of the length they share where they overlap. */
export function meetings(a: Edge, b: Edge): Point[] {
  if (a.shape === "segment" && b.shape === "segment") {
    return segmentsMeet(a.start, a.end, b.start, b.end);
  }
  if (a.shape === "segment" && b.shape === "arc") {
    return segmentMeetsArc(a.start, a.end, b);
  }
  if (a.shape === "arc" && b.shape === "segment") {
    return segmentMeetsArc(b.start, b.end, a);
  }
  return arcsMeet(a as Arc, b as Arc);
}

/**
 * Whether the edges cross or touch themselves anywhere but where one edge runs into the next.
 * `closed` joins the last edge to the first.
 */
export function crossesItself(edges: Edge[], closed: boolean): boolean {
  const n = edges.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = edges[i];
      const b = edges[j];
      if (a === undefined || b === undefined) continue;
      const shared: Point[] = [];
      if (j === i + 1) shared.push(a.end);
      if (closed && i === 0 && j === n - 1) shared.push(a.start);
      const stray = meetings(a, b).filter(
        (p) => !shared.some((s) => coincide(p, s)),
      );
      if (stray.length > 0) return true;
    }
  }
  return false;
}

/** Whether a closed outline that does not cross itself is convex. */
export function isConvex(edges: Edge[]): boolean {
  for (const [i, edge] of edges.entries()) {
    if (edge.shape === "arc" && edge.sweep < 0) return false;
    const next = edges[(i + 1) % edges.length];
    if (next === undefined) continue;
    const [, outgoing] = endTangents(edge);
    const [incoming] = endTangents(next);
    if (!turnsLeft(outgoing, incoming)) return false;
  }
  return true;
}
