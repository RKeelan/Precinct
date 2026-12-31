/**
 * Planar arrangements: the faces into which a set of segments divides the plane. The shell's
 * surfaces are found by dividing a plane along every outline that bears on it, then keeping or
 * dropping each face by where a point inside it lies, which takes the place of the union,
 * difference and intersection of polygons.
 *
 * Points within `SNAP` of each other are one point, and a point within `SNAP` of a segment lies
 * on it, so outlines that share edges or touch, as the bodies of walls do, divide the plane
 * cleanly.
 */

import { add, type Point, scale, sub } from "../model/vector.ts";
import { type Box, boxOfPoints, pointBox } from "../walls/box.ts";
import { ExtentIndex, finderOf } from "../walls/extent-index.ts";
import earcut from "earcut";

/** The distance within which points are one. */
export const SNAP = 1e-6;

/** A polygon: its points in order, without the first repeated at the end. */
export type Ring = Point[];

declare const sample: unique symbol;
/** An interior point selected from an arrangement cell. */
export type RegionSample = Point & { readonly [sample]: true };

/** Stations where a line with unit direction meets the region boundaries. */
export function boundaryStations(
  origin: Point,
  axis: Point,
  rings: Ring[],
): number[] {
  const stations: number[] = [];
  const [u, v] = axis;
  for (const ring of rings) {
    if (ring.length === 0) continue;
    // Each point from the origin, with how far it lies to the left of the line.
    const first = ring[0] as Point;
    let px = first[0] - origin[0];
    let py = first[1] - origin[1];
    let da = u * py - v * px;
    for (let i = 1; i <= ring.length; i++) {
      const b = ring[i % ring.length] as Point;
      const qx = b[0] - origin[0];
      const qy = b[1] - origin[1];
      const db = u * qy - v * qx;
      if (Math.abs(da) <= SNAP) stations.push(px * u + py * v);
      if (Math.abs(db) <= SNAP) stations.push(qx * u + qy * v);
      if (da * db < 0) {
        const t = da / (da - db);
        stations.push((px + (qx - px) * t) * u + (py + (qy - py) * t) * v);
      }
      px = qx;
      py = qy;
      da = db;
    }
  }
  return stations;
}

/** How many edges a ring has before its edges are indexed. */
const FEW_EDGES = 16;

const edgeIndexes = new WeakMap<Ring, ExtentIndex>();

/** The places in a ring of the edges that meet a box, with perhaps a few others. */
function edgesMeeting(ring: Ring, box: Box): number[] {
  let index = edgeIndexes.get(ring);
  if (index === undefined) {
    index = new ExtentIndex(ring.length, (i) =>
      boxOfPoints([ring[i] as Point, ring[(i + 1) % ring.length] as Point]),
    );
    edgeIndexes.set(ring, index);
  }
  return index.meeting(box);
}

/**
 * The nearest station beyond the origin where a line with unit direction meets the boundary of a
 * region, or infinity. Only the edges that meet `box` are sure to be looked at.
 */
export function nextStation(
  origin: Point,
  [u, v]: Point,
  ring: Ring,
  box: Box,
): number {
  let next = Infinity;
  const meet = (i: number) => {
    const a = ring[i] as Point;
    const b = ring[(i + 1) % ring.length] as Point;
    const px = a[0] - origin[0];
    const py = a[1] - origin[1];
    const qx = b[0] - origin[0];
    const qy = b[1] - origin[1];
    const da = u * py - v * px;
    const db = u * qy - v * qx;
    const found = (at: number) => {
      if (at > SNAP && at < next) next = at;
    };
    if (Math.abs(da) <= SNAP) found(px * u + py * v);
    if (Math.abs(db) <= SNAP) found(qx * u + qy * v);
    if (da * db < 0) {
      const t = da / (da - db);
      found((px + (qx - px) * t) * u + (py + (qy - py) * t) * v);
    }
  };
  if (ring.length > FEW_EDGES) edgesMeeting(ring, box).forEach(meet);
  else for (let i = 0; i < ring.length; i++) meet(i);
  return next;
}

/** A station in the first open interval on the positive side of the origin. */
export function adjacentStation(stations: readonly number[]): number {
  let next = Infinity;
  for (const at of stations) if (at > SNAP && at < next) next = at;
  // With no further boundary the interval extends to infinity.
  return Number.isFinite(next) ? next / 2 : 1;
}

/** Find a point beside a boundary, using the next boundary on the ray. */
export function pointBeside(origin: Point, axis: Point, rings: Ring[]): Point {
  return add(
    origin,
    scale(axis, adjacentStation(boundaryStations(origin, axis, rings))),
  );
}

/** Look up the bounded arrangement cell on the right of a directed edge. */
export function adjoiningCells(faces: Face[]) {
  const left = new Map<Point, Map<Point, Face>>();
  for (const face of faces) {
    for (const ring of [face.outer, ...face.holes]) {
      for (const [i, a] of ring.entries()) {
        const b = ring[(i + 1) % ring.length] as Point;
        const ends = left.get(a) ?? new Map<Point, Face>();
        ends.set(b, face);
        left.set(a, ends);
      }
    }
  }
  return (a: Point, b: Point) => left.get(b)?.get(a);
}

/** One face of an arrangement: an outer ring, anticlockwise, and its holes, clockwise. */
export interface Face {
  outer: Ring;
  holes: Ring[];
  /** The face as triangles, each anticlockwise. */
  triangles: [Point, Point, Point][];
  /** A point inside the face, away from its edges. */
  sample: RegionSample;
  /** The area within the outer ring, holes included. */
  area: number;
}

/** A cell narrower than this comes from outlines that agree only within the format's tolerance. */
const SLIVER = 0.0012;

/** Whether a cell is too narrow to be a region of its own. */
export function isSliver({
  outer,
  holes,
}: Pick<Face, "outer" | "holes">): boolean {
  const rings = [outer, ...holes];
  const area = rings.reduce((sum, ring) => sum + ringArea(ring) / 2, 0);
  const perimeter = rings.reduce(
    (sum, ring) =>
      sum +
      ring.reduce((length, p, i) => {
        const [x, y] = sub(ring[(i + 1) % ring.length] as Point, p);
        return length + Math.hypot(x, y);
      }, 0),
    0,
  );
  return (2 * area) / perimeter < SLIVER;
}

/**
 * Whether a cell is as narrow as a sliver all along, with no wider part. A strip that tapers to
 * nothing is up to twice as wide as it is on average.
 */
export function isSliverThroughout({
  triangles,
}: Pick<Face, "triangles">): boolean {
  return triangles.every((ring) => {
    const sides = ring.map((p, i) => {
      const [x, y] = sub(ring[(i + 1) % 3] as Point, p);
      return Math.hypot(x, y);
    });
    return ringArea(ring) / Math.max(...sides) < 2 * SLIVER;
  });
}

/**
 * Triangulates the polygon whose outer ring is `outer`, less `holes`, by ear clipping. The rings
 * may run either way. Returns triangles as triples of indices into `[...outer, ...holes.flat()]`,
 * each running anticlockwise.
 */
export function triangulate(outer: Point[], holes: Point[][] = []): number[] {
  const points = [outer, ...holes].flat();
  const starts: number[] = [];
  let start = outer.length;
  for (const hole of holes) {
    starts.push(start);
    start += hole.length;
  }
  // Earcut uses exact comparisons for ordering and orientation. Feed it a nanometre
  // grid so round-off in the input cannot decide between nearly coincident vertices.
  // The resulting indices still refer to the original, unrounded points.
  const coordinates: number[] = [];
  for (const point of points) coordinates.push(...triangulationPoint(point));
  const indices = earcut(coordinates, starts);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = points[indices[i] as number] as Point;
    const b = points[indices[i + 1] as number] as Point;
    const c = points[indices[i + 2] as number] as Point;
    if (localArea([a, b, c]) < 0) {
      [indices[i + 1], indices[i + 2]] = [
        indices[i + 2] as number,
        indices[i + 1] as number,
      ];
    }
  }
  return indices;
}

export function triangulationPoint([x, y]: Point): Point {
  return [Math.round(x * 1e9), Math.round(y * 1e9)];
}

/** Twice the signed area of a ring: positive where it runs anticlockwise. */
export function ringArea(ring: readonly (readonly [...Point])[]): number {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j] as Point;
    const b = ring[i] as Point;
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum;
}

/**
 * Twice the signed area of a ring, measured from its first point, so that rounding does not turn
 * over one a few `SNAP` across that lies far from the origin.
 */
function localArea(ring: Ring): number {
  const base = ring[0] as Point;
  return ringArea(ring.map((p) => sub(p, base)));
}

/**
 * Whether a point lies inside a ring, by the crossing rule. A point on its edge may go either way,
 * but of two rings on either side of an edge with the same ends, exactly one holds it.
 */
export function inRing(
  p: Point,
  ring: readonly (readonly [...Point])[],
): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i] as Point;
    const b = ring[j] as Point;
    if (a[1] > p[1] === b[1] > p[1]) continue;
    // Taken from its lower end, an edge crosses at the same place whichever way the ring runs.
    const low = a[1] < b[1] ? a : b;
    const high = low === a ? b : a;
    const crossing =
      ((high[0] - low[0]) * (p[1] - low[1])) / (high[1] - low[1]) + low[0];
    if (p[0] < crossing) inside = !inside;
  }
  return inside;
}

/** Whether a point lies inside a face: in its outer ring and in none of its holes. */
export function inFace(
  p: Point,
  face: {
    outer: readonly (readonly [...Point])[];
    holes: readonly (readonly (readonly [...Point])[])[];
  },
): boolean {
  return inRing(p, face.outer) && !face.holes.some((h) => inRing(p, h));
}

/** The segments of the edges of rings. */
export function ringSegments(
  rings: readonly (readonly (readonly [...Point])[])[],
): [Point, Point][] {
  const segments: [Point, Point][] = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      if (a !== undefined && b !== undefined)
        segments.push([
          [a[0], a[1]],
          [b[0], b[1]],
        ]);
    }
  }
  return segments;
}

/** The pool of the arrangement's points, which merges points within `SNAP`. */
class Points {
  readonly list: Point[] = [];
  private readonly cells = new Map<number, number[]>();
  private static readonly CELL = 1e-4;

  /** Cells far apart can share a key, as only points within `SNAP` are taken as one. */
  private key(x: number, y: number): number {
    return x * 0x100000 + y;
  }

  /** The index of the point, or of a point already within `SNAP` of it. */
  index(p: Point): number {
    // Such a point equals no other, not even itself, so the arrangement would never settle.
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]))
      throw new Error(`Cannot arrange a point at ${p[0]}, ${p[1]}`);
    // A point within `SNAP` lies in another cell only across a side of this one that is as near.
    const cell = (at: number) => Math.floor(at / Points.CELL);
    // Twice `SNAP` allows for rounding.
    const reach = 2 * SNAP;
    const [x, y] = [cell(p[0] - reach), cell(p[1] - reach)];
    const [across, up] = [cell(p[0] + reach) - x, cell(p[1] + reach) - y];
    for (let dx = 0; dx <= across; dx++) {
      for (let dy = 0; dy <= up; dy++) {
        const near = this.cells.get(this.key(x + dx, y + dy));
        if (near === undefined) continue;
        for (const i of near) {
          const q = this.list[i] as Point;
          if (Math.hypot(q[0] - p[0], q[1] - p[1]) <= SNAP) return i;
        }
      }
    }
    const i = this.list.length;
    this.list.push([p[0], p[1]]);
    const key = this.key(cell(p[0]), cell(p[1]));
    const held = this.cells.get(key);
    if (held === undefined) this.cells.set(key, [i]);
    else held.push(i);
    return i;
  }
}

/** A segment as `divide` compares it with others: its ends, its vector and its length. */
interface Span {
  a: Point;
  b: Point;
  dx: number;
  dy: number;
  length: number;
}

function spanOf(a: Point, b: Point): Span {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  return { a, b, dx, dy, length: Math.hypot(dx, dy) };
}

/** Whether dividing a segment at a point leaves two that are each shorter than it. */
function shortens(p: Point, { a, b, length }: Span): boolean {
  return (
    Math.hypot(p[0] - a[0], p[1] - a[1]) < length &&
    Math.hypot(p[0] - b[0], p[1] - b[1]) < length
  );
}

/** Whether a point that is neither end of a segment lies on it, within `SNAP`. */
function liesOn(p: Point, span: Span): boolean {
  const { a, dx, dy, length } = span;
  const across = ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / length;
  return Math.abs(across) <= SNAP && shortens(p, span);
}

/**
 * The point where two segments cross further than `SNAP` from their ends, if they do. Nearer than
 * that, the end lies on the other segment.
 */
function crossing(e: Span, f: Span): Point | undefined {
  const denominator = e.dx * f.dy - e.dy * f.dx;
  if (Math.abs(denominator) <= 1e-12 * (e.length * f.length)) return undefined;
  const qx = f.a[0] - e.a[0];
  const qy = f.a[1] - e.a[1];
  const t = (qx * f.dy - qy * f.dx) / denominator;
  const u = (qx * e.dy - qy * e.dx) / denominator;
  const tEnd = SNAP / e.length;
  const uEnd = SNAP / f.length;
  if (t <= tEnd || t >= 1 - tEnd || u <= uEnd || u >= 1 - uEnd) {
    return undefined;
  }
  return [e.a[0] + t * e.dx, e.a[1] + t * e.dy];
}

/**
 * Whether two segments that cross at a point coincide there: an end of one lies on the other to
 * each side of it. They are divided at those ends, and between them they are one segment. Dividing
 * them at the crossing as well would give a bundle of such segments a point for every pair.
 */
function runTogether(x: Point, { dx, dy }: Span, touching: Point[]): boolean {
  const sides = touching.map((p) =>
    Math.sign((p[0] - x[0]) * dx + (p[1] - x[1]) * dy),
  );
  return sides.includes(1) && sides.includes(-1);
}

/** The edges between the points of a chain, less those from a point to itself. */
function piecesOf(chain: number[]): [number, number][] {
  return chain.flatMap((v, n): [number, number][] => {
    const u = chain[n - 1];
    return u === undefined || u === v ? [] : [[u, v]];
  });
}

/** The edges, with only the first of those that join the same two points. */
function distinct(edges: [number, number][]): [number, number][] {
  const seen = new Set<string>();
  return edges.filter(([i, j]) => {
    const key = i < j ? `${i}:${j}` : `${j}:${i}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The segments, with every point where one meets another made a point of both, and those that
 * coincide made one. Returns the pool of points and the segments as pairs of indices.
 */
function divide(input: [Point, Point][]): {
  points: Point[];
  edges: [number, number][];
} {
  const pool = new Points();
  let edges: [number, number][] = [];
  for (const [a, b] of input) {
    const i = pool.index(a);
    const j = pool.index(b);
    if (i !== j) edges.push([i, j]);
  }
  edges = distinct(edges);
  // Moving a crossing to a point within `SNAP` of it bends the segments that cross there, so they
  // can meet others anew. In a bundle of lines where each lies on the next, a division carries one
  // line further in each pass, so the passes grow with the lines, which are fewer than the points.
  // Every division replaces an edge with shorter ones between points further apart than `SNAP`, so
  // the passes end. The first finds the points where the input meets, and the rest add few to them.
  let most = Infinity;
  for (let pass = 0; ; pass++) {
    if (pass === 1) most = 4 * pool.list.length;
    if (pool.list.length > most || pass > most)
      throw new Error(
        `Cannot arrange ${input.length} segments: after ${pass} passes they still divide each other, at ${pool.list.length} points`,
      );
    const points = pool.list;
    const splits: (Point[] | undefined)[] = edges.map(() => undefined);
    const split = (k: number, p: Point) => {
      const held = splits[k];
      if (held === undefined) splits[k] = [p];
      else held.push(p);
    };
    const spans = edges.map(([i, j]) =>
      spanOf(points[i] as Point, points[j] as Point),
    );
    const lefts = spans.map(({ a, b }) => Math.min(a[0], b[0]) - SNAP);
    const order = edges.map((_, k) => k);
    order.sort((x, y) => (lefts[x] as number) - (lefts[y] as number));
    // The box of each edge, in that order.
    const boxes = new Float64Array(4 * order.length);
    order.forEach((k, n) => {
      const { a, b } = spans[k] as Span;
      boxes[4 * n] = lefts[k] as number;
      boxes[4 * n + 1] = Math.min(a[1], b[1]) - SNAP;
      boxes[4 * n + 2] = Math.max(a[0], b[0]) + SNAP;
      boxes[4 * n + 3] = Math.max(a[1], b[1]) + SNAP;
    });
    for (let m = 0; m < order.length; m++) {
      const e = order[m] as number;
      const low = boxes[4 * m + 1] as number;
      const right = boxes[4 * m + 2] as number;
      const high = boxes[4 * m + 3] as number;
      const [ei, ej] = edges[e] as [number, number];
      for (let n = m + 1; n < order.length; n++) {
        if ((boxes[4 * n] as number) > right) break;
        if (
          (boxes[4 * n + 1] as number) > high ||
          (boxes[4 * n + 3] as number) < low
        ) {
          continue;
        }
        const f = order[n] as number;
        const [fi, fj] = edges[f] as [number, number];
        const se = spans[e] as Span;
        const sf = spans[f] as Span;
        const touching: Point[] = [];
        const touch = (k: number, p: Point) => {
          split(k, p);
          touching.push(p);
        };
        if (fi !== ei && fi !== ej && liesOn(sf.a, se)) touch(e, sf.a);
        if (fj !== ei && fj !== ej && liesOn(sf.b, se)) touch(e, sf.b);
        if (ei !== fi && ei !== fj && liesOn(se.a, sf)) touch(f, se.a);
        if (ej !== fi && ej !== fj && liesOn(se.b, sf)) touch(f, se.b);
        const x = crossing(se, sf);
        if (x !== undefined && !runTogether(x, se, touching)) {
          split(e, x);
          split(f, x);
        }
      }
    }
    let divided = false;
    const next: [number, number][] = [];
    edges.forEach(([i, j], k) => {
      const inside = splits[k] ?? [];
      const span = spans[k] as Span;
      const along = (p: Point) =>
        (p[0] - span.a[0]) * span.dx + (p[1] - span.a[1]) * span.dy;
      const inner = inside
        .sort((p, q) => along(p) - along(q))
        .map((p) => pool.index(p))
        .filter((n) => shortens(points[n] as Point, span));
      if (inner.length === 0) {
        next.push([i, j]);
        return;
      }
      divided = true;
      let pieces = piecesOf([i, ...inner, j]);
      // Points on either side of a segment about as short as `SNAP` can be further apart than its
      // ends are.
      if (
        !pieces.every(
          ([u, v]) =>
            spanOf(points[u] as Point, points[v] as Point).length < span.length,
        )
      )
        pieces = piecesOf([i, inner[0] as number, j]);
      for (const piece of pieces) next.push(piece);
    });
    if (!divided) return { points, edges };
    edges = distinct(next);
  }
}

/** Removes the edges that lead to a point no other edge meets, until there are none. */
function prune(count: number, edges: [number, number][]): [number, number][] {
  let kept = edges;
  for (;;) {
    const degree = new Array<number>(count).fill(0);
    for (const [i, j] of kept) {
      degree[i] = (degree[i] as number) + 1;
      degree[j] = (degree[j] as number) + 1;
    }
    const next = kept.filter(
      ([i, j]) => (degree[i] as number) > 1 && (degree[j] as number) > 1,
    );
    if (next.length === kept.length) return kept;
    kept = next;
  }
}

/** The faces of the arrangement of segments. */
export function arrange(segments: [Point, Point][]): Face[] {
  const divided = divide(segments);
  const { points } = divided;
  const edges = prune(points.length, divided.edges);
  // Half-edges: 2k runs from edges[k][0] to edges[k][1], and 2k + 1 back.
  const from = (h: number) => (edges[h >> 1] as number[])[h & 1] as number;
  const to = (h: number) => (edges[h >> 1] as number[])[1 - (h & 1)] as number;
  const outgoing = new Map<number, number[]>();
  for (let h = 0; h < 2 * edges.length; h++) {
    const list = outgoing.get(from(h));
    if (list === undefined) outgoing.set(from(h), [h]);
    else list.push(h);
  }
  const angles = new Float64Array(2 * edges.length);
  for (let h = 0; h < angles.length; h++) {
    const a = points[from(h)] as Point;
    const b = points[to(h)] as Point;
    angles[h] = Math.atan2(b[1] - a[1], b[0] - a[0]);
  }
  const place = new Int32Array(2 * edges.length);
  for (const list of outgoing.values()) {
    list.sort((x, y) => (angles[x] as number) - (angles[y] as number));
    list.forEach((h, k) => {
      place[h] = k;
    });
  }
  // The next half-edge round the face on the left: at the end of `h`, the one just clockwise of
  // the way back.
  const next = (h: number) => {
    const back = h ^ 1;
    const list = outgoing.get(from(back)) as number[];
    const k = place[back] as number;
    return list[(k - 1 + list.length) % list.length] as number;
  };
  const visited = new Uint8Array(2 * edges.length);
  const cycles: Ring[] = [];
  for (let h = 0; h < 2 * edges.length; h++) {
    if (visited[h]) continue;
    const ring: Ring = [];
    let e = h;
    while (!visited[e]) {
      visited[e] = 1;
      ring.push(points[from(e)] as Point);
      e = next(e);
    }
    cycles.push(ring);
  }
  // Equal-area cells and triangles retain their traversal order within round-off.
  const areaRank = (area: number) => Math.round(area * 1e10);
  const outers: { ring: Ring; area: number; rank: number; holes: Ring[] }[] =
    [];
  const inners: Ring[] = [];
  for (const ring of cycles) {
    const area = localArea(ring);
    const rank = areaRank(ringArea(ring));
    if (area > 1e-14) outers.push({ ring, area, rank, holes: [] });
    else if (area < -1e-14) inners.push(ring);
  }
  outers.sort((x, y) => x.rank - y.rank);
  const outersNear = finderOf(outers, ({ ring }) => boxOfPoints(ring));
  for (const ring of inners) {
    const [a, b] = ring as [Point, Point, ...Point[]];
    const middle: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    // The arrangement splits both cycles at every shared vertex. If the
    // probe edge also bounds a candidate, its direction tells which side
    // contains the face. Otherwise its midpoint is strictly off that ring.
    const host = outersNear(pointBox(middle)).find(({ ring: outer }) => {
      if (outer.some((p, i) => p === a && outer[(i + 1) % outer.length] === b))
        return true;
      if (outer.some((p, i) => p === b && outer[(i + 1) % outer.length] === a))
        return false;
      return inRing(middle, outer);
    });
    host?.holes.push(ring);
  }
  const faces: Face[] = [];
  for (const { ring, holes, area } of outers) {
    const all = [ring, ...holes].flat();
    const indices = triangulate(ring, holes);
    const triangles: [Point, Point, Point][] = [];
    let best = -1;
    let sample: Point = ring[0] as Point;
    for (let k = 0; k + 2 < indices.length; k += 3) {
      const t: [Point, Point, Point] = [
        all[indices[k] as number] as Point,
        all[indices[k + 1] as number] as Point,
        all[indices[k + 2] as number] as Point,
      ];
      const size = localArea(t);
      if (!(size > 1e-14)) continue;
      triangles.push(t);
      const rank = areaRank(size);
      if (rank > best) {
        best = rank;
        sample = [
          (t[0][0] + t[1][0] + t[2][0]) / 3,
          (t[0][1] + t[1][1] + t[2][1]) / 3,
        ];
      }
    }
    if (triangles.length > 0) {
      faces.push({
        outer: ring,
        holes,
        triangles,
        sample: sample as RegionSample,
        area: area / 2,
      });
    }
  }
  return faces;
}
