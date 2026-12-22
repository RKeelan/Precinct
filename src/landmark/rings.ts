/** Polygons made from the cells of a planar arrangement, and tests of finished rings. */

import {
  arrange,
  type Face,
  inRing,
  type Ring,
  ringArea,
  ringSegments,
  SNAP,
} from "../layout/arrangement.ts";
import type { Vec2, Vec3 } from "../look.ts";
import { cross, distance, dot, type Point, sub } from "../model/vector.ts";

/** An outer ring, anticlockwise, and the rings of its holes, clockwise. */
export interface Polygon {
  outer: Ring;
  holes: Ring[];
}

/** A cell narrower than this comes from outlines that agree only within the format's tolerance. */
const SLIVER = 0.0012;

/** The area of a polygon, less its holes. */
export function areaOf({ outer, holes }: Polygon): number {
  return [outer, ...holes].reduce((sum, ring) => sum + ringArea(ring) / 2, 0);
}

/** Whether a cell is too narrow to be a region of its own. */
export function isSliver(face: Face): boolean {
  const perimeter = [face.outer, ...face.holes].reduce(
    (sum, ring) =>
      sum +
      ring.reduce((length, p, i) => length + distance(p, next(ring, i)), 0),
    0,
  );
  return (2 * areaOf(face)) / perimeter < SLIVER;
}

function next<T>(ring: readonly T[], i: number): T {
  return ring[(i + 1) % ring.length] as T;
}

/**
 * Gives each sliver the label of the neighbour it shares the most boundary with, so that outlines
 * that agree within the tolerance leave neither gaps nor strips between regions. A neighbour
 * outside every cell counts as `outside`.
 */
export function absorbSlivers<T>(
  faces: readonly Face[],
  labels: readonly T[],
  outside: T,
): T[] {
  const left = new Map<Point, Map<Point, number>>();
  faces.forEach((face, i) => {
    for (const ring of [face.outer, ...face.holes])
      ring.forEach((a, k) => {
        const ends = left.get(a) ?? new Map<Point, number>();
        ends.set(next(ring, k), i);
        left.set(a, ends);
      });
  });
  const result = [...labels];
  const pending = new Set(
    faces.flatMap((face, i) => (isSliver(face) ? [i] : [])),
  );
  while (pending.size > 0) {
    const before = pending.size;
    for (const i of pending) {
      const face = faces[i] as Face;
      const shared = new Map<T, number>();
      for (const ring of [face.outer, ...face.holes])
        ring.forEach((a, k) => {
          const b = next(ring, k);
          const beside = left.get(b)?.get(a);
          if (beside !== undefined && pending.has(beside)) return;
          const label = beside === undefined ? outside : (result[beside] as T);
          shared.set(label, (shared.get(label) ?? 0) + distance(a, b));
        });
      const most = [...shared].sort((a, b) => b[1] - a[1])[0];
      if (most === undefined) continue;
      result[i] = most[0];
      pending.delete(i);
    }
    if (pending.size === before) break;
  }
  return result;
}

/**
 * The polygons that groups of cells make, a list for each group. The cells are of one arrangement
 * and each is in at most one group. A point in the middle of a straight side is dropped unless a
 * boundary of any group turns or ends there, so groups that meet have the same points along
 * the boundary they share.
 */
export function polygonsOf(groups: readonly (readonly Face[])[]): Polygon[][] {
  const boundaries = groups.map(boundaryOf);
  const neighbours = new Map<Point, Set<Point>>();
  const join = (a: Point, b: Point) =>
    neighbours.set(a, (neighbours.get(a) ?? new Set()).add(b));
  for (const edges of boundaries)
    for (const [a, ends] of edges)
      for (const b of ends) {
        join(a, b);
        join(b, a);
      }
  const isCorner = (p: Point) => {
    const [a, b, ...others] = [...(neighbours.get(p) as Set<Point>)] as [
      Point,
      Point,
      ...Point[],
    ];
    if (others.length > 0) return true;
    const along = sub(b, a);
    return (
      Math.abs(cross(along, sub(p, a))) > SNAP * Math.hypot(...along) ||
      dot(sub(a, p), sub(b, p)) >= 0
    );
  };
  return boundaries.map((edges) =>
    nest(loopsOf(edges).map((loop) => fromLowest(loop.filter(isCorner)))),
  );
}

type Boundary = Map<Point, Set<Point>>;

/** The directed edges round a group of cells, with the group on their left. */
function boundaryOf(faces: readonly Face[]): Boundary {
  const edges: Boundary = new Map();
  for (const face of faces)
    for (const ring of [face.outer, ...face.holes])
      ring.forEach((a, i) => {
        const b = next(ring, i);
        const back = edges.get(b);
        if (back?.delete(a)) {
          if (back.size === 0) edges.delete(b);
          return;
        }
        edges.set(a, (edges.get(a) ?? new Set()).add(b));
      });
  return edges;
}

/** Follows boundary edges into loops, none of which passes twice through a point. */
function loopsOf(boundary: Boundary): Ring[] {
  const edges = new Map([...boundary].map(([a, ends]) => [a, new Set(ends)]));
  const loops: Ring[] = [];
  const take = (from: Point | undefined, at: Point): Point => {
    const ends = edges.get(at) as Set<Point>;
    let best = [...ends][0] as Point;
    if (from !== undefined && ends.size > 1) {
      // The group lies between the way back and the first edge clockwise of it.
      const back = angle(at, from);
      const turn = (to: Point) => {
        const t = back - angle(at, to);
        return t > 0 ? t : t + 2 * Math.PI;
      };
      for (const end of ends) if (turn(end) < turn(best)) best = end;
    }
    ends.delete(best);
    if (ends.size === 0) edges.delete(at);
    return best;
  };
  for (let first = firstOf(edges); first; first = firstOf(edges)) {
    const path: Point[] = [first];
    let from: Point | undefined;
    let at = first;
    do {
      const to = take(from, at);
      from = at;
      at = to;
      const seen = path.indexOf(at);
      if (seen < 0) path.push(at);
      else loops.push(path.splice(seen, path.length, at));
    } while (at !== first);
  }
  return loops;
}

function firstOf(edges: Boundary): Point | undefined {
  return edges.keys().next().value;
}

function angle(from: Point, to: Point): number {
  return Math.atan2(to[1] - from[1], to[0] - from[0]);
}

/** The ring from its leftmost point, the lowest where several are. */
function fromLowest(ring: Ring): Ring {
  let start = 0;
  ring.forEach((p, i) => {
    const q = ring[start] as Point;
    if (p[0] < q[0] || (p[0] === q[0] && p[1] < q[1])) start = i;
  });
  return [...ring.slice(start), ...ring.slice(0, start)];
}

/** Puts each clockwise loop in the smallest anticlockwise one that holds it. */
function nest(loops: Ring[]): Polygon[] {
  const polygons = loops
    .filter((loop) => ringArea(loop) > 0)
    .map((outer): Polygon => ({ outer, holes: [] }))
    .sort((a, b) => ringArea(a.outer) - ringArea(b.outer));
  for (const hole of loops) {
    if (ringArea(hole) >= 0) continue;
    polygons.find(({ outer }) => holdsPoints(outer, hole))?.holes.push(hole);
  }
  return polygons.sort(
    (a, b) =>
      (a.outer[0] as Point)[0] - (b.outer[0] as Point)[0] ||
      (a.outer[0] as Point)[1] - (b.outer[0] as Point)[1],
  );
}

/** Whether every point of `inner` lies in `outer` or on it. */
function holdsPoints(outer: Ring, inner: Ring): boolean {
  return inner.every((p) => inRing(p, outer) || offRing(p, outer) <= SNAP);
}

/** Whether all that `inner` encloses lies in `outer`. */
export function holdsRing(outer: Ring, inner: Ring): boolean {
  return (
    holdsPoints(outer, inner) &&
    !arrange(ringSegments([outer, inner])).some(
      (face) =>
        !isSliver(face) &&
        inRing(face.sample, inner) &&
        !inRing(face.sample, outer),
    )
  );
}

/** How far along a direction from a point each side of a ring is crossed, the nearest first. */
export function hitsAlong(p: Point, direction: Vec2, ring: Ring): number[] {
  return ring
    .flatMap((a, i) => {
      const b = next(ring, i);
      const from = cross(direction, sub(a, p));
      const to = cross(direction, sub(b, p));
      if (from > 0 === to > 0) return [];
      const at = dot(direction, sub(a, p));
      const t = at + (dot(direction, sub(b, a)) * from) / (from - to);
      return t > 0 ? [t] : [];
    })
    .sort((a, b) => a - b);
}

/** The distance of a point from the nearest side of a ring. */
export function offRing(p: Point, ring: readonly Vec2[]): number {
  return ring.reduce(
    (least, a, i) => Math.min(least, distance(p, footOn(p, a, next(ring, i)))),
    Number.POSITIVE_INFINITY,
  );
}

/** The point of a segment nearest to `p`. */
export function footOn(p: Point, a: Point, b: Point): Point {
  const along = sub(b, a);
  const t = dot(sub(p, a), along) / dot(along, along);
  if (!(t > 0)) return a;
  if (t >= 1) return b;
  return [a[0] + along[0] * t, a[1] + along[1] * t];
}

/** What stops a list of points being a simple, unclosed ring that runs the way it should. */
export function ringFault(
  ring: readonly (Vec2 | Vec3)[],
  direction: "anticlockwise" | "clockwise",
): string | undefined {
  if (ring.length < 3) return "has fewer than three points";
  const points = ring.map(([x, y]): Point => [x, y]);
  const n = points.length;
  const repeated = points.find((p, i) => distance(p, next(points, i)) <= SNAP);
  if (repeated !== undefined) return `repeats the point ${show(repeated)}`;
  for (let i = 0; i < n; i++) {
    const a = points[i] as Point;
    const b = next(points, i);
    for (let j = i + 1; j < n; j++) {
      const c = points[j] as Point;
      const d = next(points, j);
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      if (
        adjacent
          ? doublesBack(a, b, c, d, j === i + 1)
          : segmentsMeet(a, b, c, d)
      )
        return `crosses or touches itself near ${show(c)}`;
    }
  }
  const anticlockwise = ringArea(points) > 0;
  if (anticlockwise !== (direction === "anticlockwise"))
    return `does not run ${direction}`;
  return undefined;
}

/** Whether two sides that share an end lie along each other. */
function doublesBack(
  a: Point,
  b: Point,
  c: Point,
  d: Point,
  forward: boolean,
): boolean {
  const [corner, p, q] = forward ? [b, a, d] : [a, b, c];
  const u = sub(p, corner);
  const v = sub(q, corner);
  return (
    dot(u, v) > 0 &&
    Math.abs(cross(u, v)) <= SNAP * Math.max(Math.hypot(...u), Math.hypot(...v))
  );
}

function segmentsMeet(a: Point, b: Point, c: Point, d: Point): boolean {
  const side = (p: Point, q: Point, r: Point) => cross(sub(q, p), sub(r, p));
  if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0)
    return true;
  return (
    [c, d].some((p) => distance(p, footOn(p, a, b)) <= SNAP) ||
    [a, b].some((p) => distance(p, footOn(p, c, d)) <= SNAP)
  );
}

/** A plan position as a message shows it. */
export function show(p: readonly number[]): string {
  return `[${p.map((v) => Math.round(v * 1000) / 1000 + 0).join(", ")}]`;
}

/**
 * A coordinate without the round-off of the frames it passed through: a whole number of
 * nanometres, and never a negative zero.
 */
export function clean(value: number): number {
  return Math.round(value * 1e9) / 1e9 + 0;
}

export function cleanPoint(p: Point): Vec2 {
  return [clean(p[0]), clean(p[1])];
}
