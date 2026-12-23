/**
 * A check that a set of faces closes: that every edge of every triangle is met along its whole
 * length by edges of other triangles that run the other way, as they do round a closed surface.
 * Edges may divide differently on the two sides, so an edge is met when the edges that run back
 * along its line cover it.
 */

import type { MeshData, Piece, Vec3 } from "../look.ts";
import { distanceFromLine, sub } from "../mesh/vec3.ts";

/** An edge of a triangle, from `a` to `b`. */
export interface OpenEdge {
  a: Vec3;
  b: Vec3;
  feature: string;
  part: string;
}

/** The triangles of the pieces, as their corners and the piece each belongs to. */
export function trianglesOf(
  buffers: Record<string, MeshData>,
  pieces: readonly Piece[],
): { corners: [Vec3, Vec3, Vec3]; piece: Piece }[] {
  const triangles: { corners: [Vec3, Vec3, Vec3]; piece: Piece }[] = [];
  for (const piece of pieces) {
    const buffer = buffers[piece.material];
    if (buffer === undefined) continue;
    const vertex = (v: number): Vec3 => [
      buffer.positions[3 * v] as number,
      buffer.positions[3 * v + 1] as number,
      buffer.positions[3 * v + 2] as number,
    ];
    for (let i = piece.start; i < piece.start + piece.count; i += 3) {
      triangles.push({
        corners: [
          vertex(buffer.indices[i] as number),
          vertex(buffer.indices[i + 1] as number),
          vertex(buffer.indices[i + 2] as number),
        ],
        piece,
      });
    }
  }
  return triangles;
}

/** The place of a point along a slanted line, on which few edges of a building lie together. */
const placeOf = ([x, y, z]: Vec3) => x + 0.7 * y + 0.4 * z;

/**
 * Finds the edges whose bounds meet those of a given edge, by their numbers. Edges that lie apart
 * along the slanted line are passed over without a look at each.
 */
function edgesBeside(
  edges: OpenEdge[],
  tolerance: number,
): (edge: OpenEdge) => number[] {
  // An edge a few tolerances away can still meet the other.
  const margin = 10 * tolerance;
  const from = ({ a, b }: OpenEdge) =>
    Math.min(placeOf(a), placeOf(b)) - margin;
  const to = ({ a, b }: OpenEdge) => Math.max(placeOf(a), placeOf(b)) + margin;
  /** The most that a short edge takes up of the line. */
  const short = 0.5;
  const isShort = edges.map((edge) => to(edge) - from(edge) <= short);
  const groups = [true, false].map((wanted) => {
    const starts = edges.map(from);
    const order = edges
      .map((_, k) => k)
      .filter((k) => isShort[k] === wanted)
      .sort((x, y) => (starts[x] as number) - (starts[y] as number));
    // The start of each edge on the line, then its least and greatest coordinates.
    const bounds = new Float64Array(7 * order.length);
    for (const [n, k] of order.entries()) {
      const { a, b } = edges[k] as OpenEdge;
      bounds[7 * n] = starts[k] as number;
      for (const axis of [0, 1, 2] as const) {
        bounds[7 * n + 1 + axis] = Math.min(a[axis], b[axis]) - tolerance;
        bounds[7 * n + 4 + axis] = Math.max(a[axis], b[axis]) + tolerance;
      }
    }
    return { order, bounds, reach: wanted ? short : Infinity };
  });
  return (edge) => {
    const { a, b } = edge;
    const x0 = Math.min(a[0], b[0]) - tolerance;
    const y0 = Math.min(a[1], b[1]) - tolerance;
    const z0 = Math.min(a[2], b[2]) - tolerance;
    const x1 = Math.max(a[0], b[0]) + tolerance;
    const y1 = Math.max(a[1], b[1]) + tolerance;
    const z1 = Math.max(a[2], b[2]) + tolerance;
    const end = to(edge);
    const found: number[] = [];
    for (const { order, bounds, reach } of groups) {
      // The first edge that starts near enough to reach this one.
      const least = from(edge) - reach;
      let [low, high] = [0, order.length];
      while (low < high) {
        const middle = (low + high) >> 1;
        if ((bounds[7 * middle] as number) < least) low = middle + 1;
        else high = middle;
      }
      for (let n = 7 * low; n < bounds.length; n += 7) {
        if ((bounds[n] as number) > end) break;
        if (
          (bounds[n + 1] as number) <= x1 &&
          (bounds[n + 4] as number) >= x0 &&
          (bounds[n + 2] as number) <= y1 &&
          (bounds[n + 5] as number) >= y0 &&
          (bounds[n + 3] as number) <= z1 &&
          (bounds[n + 6] as number) >= z0
        )
          found.push(order[n / 7] as number);
      }
    }
    return found;
  };
}

/**
 * The edges that the faces do not close, to within `tolerance`.
 * The predicate selects edges to report. Every edge can contribute to closing a selected edge.
 */
export function openEdges(
  triangles: { corners: [Vec3, Vec3, Vec3]; piece: Piece }[],
  tolerance = 1e-4,
  check: (edge: OpenEdge) => boolean = () => true,
  requireSharedEdges = false,
): OpenEdge[] {
  const edges: OpenEdge[] = [];
  for (const { corners, piece } of triangles) {
    for (let k = 0; k < 3; k++) {
      edges.push({
        a: corners[k] as Vec3,
        b: corners[(k + 1) % 3] as Vec3,
        feature: piece.feature,
        part: piece.part,
      });
    }
  }
  const beside = edgesBeside(edges, tolerance);
  const open: OpenEdge[] = [];
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i] as OpenEdge;
    if (!check(edge)) continue;
    const d: Vec3 = [
      edge.b[0] - edge.a[0],
      edge.b[1] - edge.a[1],
      edge.b[2] - edge.a[2],
    ];
    const length = Math.hypot(d[0], d[1], d[2]);
    if (length <= tolerance) continue;
    const u: Vec3 = [d[0] / length, d[1] / length, d[2] / length];
    const along = (p: Vec3) =>
      (p[0] - edge.a[0]) * u[0] +
      (p[1] - edge.a[1]) * u[1] +
      (p[2] - edge.a[2]) * u[2];
    const isOff = (p: Vec3) => {
      const x = p[0] - edge.a[0];
      const y = p[1] - edge.a[1];
      const z = p[2] - edge.a[2];
      return (
        Math.hypot(
          y * u[2] - z * u[1],
          z * u[0] - x * u[2],
          x * u[1] - y * u[0],
        ) > tolerance
      );
    };
    const covered: [number, number][] = [];
    for (const j of beside(edge)) {
      if (j === i) continue;
      const { a, b } = edges[j] as OpenEdge;
      // An edge meets this one when it runs the other way along the same line.
      const ta = along(a);
      const tb = along(b);
      if (!(ta > tb)) continue;
      // The line of the longer edge is the better known, so either may lie along the other.
      if (isOff(a) || isOff(b)) {
        const back = sub(b, a);
        const reach = Math.hypot(...back);
        if (reach < length) continue;
        const offBack = (p: Vec3) =>
          distanceFromLine(sub(p, a), back.map((v) => v / reach) as Vec3);
        if (offBack(edge.a) > tolerance || offBack(edge.b) > tolerance)
          continue;
      }
      covered.push([tb, ta]);
    }
    if (requireSharedEdges) {
      const meets = covered.filter(
        ([from, to]) => from < length - tolerance && to > tolerance,
      );
      if (
        meets.some(
          ([from, to]) =>
            Math.abs(from) > tolerance || Math.abs(to - length) > tolerance,
        )
      )
        open.push(edge);
      continue;
    }
    covered.sort((x, y) => x[0] - y[0]);
    let reached = 0;
    for (const [from, to] of covered) {
      if (from > reached + tolerance) break;
      reached = Math.max(reached, to);
    }
    if (reached < length - tolerance) open.push(edge);
  }
  return open;
}

/** Adjoining faces must use the same subdivisions where they share an edge. */
export function mismatchedEdges(
  shell: { buffers: Record<string, MeshData>; pieces: readonly Piece[] },
  check: (edge: OpenEdge) => boolean,
): OpenEdge[] {
  return openEdges(trianglesOf(shell.buffers, shell.pieces), 1e-5, check, true);
}

/**
 * The edges of a building's faces that nothing meets, but for the edges of the roofs, which the
 * shell leaves open by design. A roof's faces are left out altogether, so the meeting of a roof and
 * the tops of its walls, which belongs to the look, is not tested.
 */
export function shellGaps(
  built: { buffers: Record<string, MeshData>; pieces: readonly Piece[] },
  tolerance = 1e-4,
  check?: (edge: OpenEdge) => boolean,
): OpenEdge[] {
  const triangles = trianglesOf(
    built.buffers,
    built.pieces.filter((p) => p.part !== "roof"),
  );
  return openEdges(triangles, tolerance, check);
}
