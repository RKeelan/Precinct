/**
 * A check that a set of faces closes: that every edge of every triangle is met along its whole
 * length by edges of other triangles that run the other way, as they do round a closed surface.
 * Edges may divide differently on the two sides, so an edge is met when the edges that run back
 * along its line cover it.
 */

import type { MeshData, Piece, Vec3 } from "../look.ts";
import { edgeToPlot } from "../model/frames.ts";
import type { BuildingModel } from "../model/types.ts";
import { outlinePoints } from "./facet.ts";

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

/** The edges that the faces do not close, to within `tolerance`. */
export function openEdges(
  triangles: { corners: [Vec3, Vec3, Vec3]; piece: Piece }[],
  tolerance = 1e-4,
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
  const boxes = edges.map(({ a, b }) => [
    Math.min(a[0], b[0]) - tolerance,
    Math.min(a[1], b[1]) - tolerance,
    Math.min(a[2], b[2]) - tolerance,
    Math.max(a[0], b[0]) + tolerance,
    Math.max(a[1], b[1]) + tolerance,
    Math.max(a[2], b[2]) + tolerance,
  ]);
  const order = edges.map((_, i) => i);
  order.sort((x, y) => (boxes[x]?.[0] ?? 0) - (boxes[y]?.[0] ?? 0));
  const open: OpenEdge[] = [];
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i] as OpenEdge;
    const box = boxes[i] as number[];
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
    const off = (p: Vec3) => {
      const t = along(p);
      return Math.hypot(
        p[0] - edge.a[0] - t * u[0],
        p[1] - edge.a[1] - t * u[1],
        p[2] - edge.a[2] - t * u[2],
      );
    };
    const covered: [number, number][] = [];
    for (const j of order) {
      const other = boxes[j] as number[];
      if ((other[0] as number) > (box[3] as number)) break;
      if (
        j === i ||
        (other[3] as number) < (box[0] as number) ||
        (other[1] as number) > (box[4] as number) ||
        (other[4] as number) < (box[1] as number) ||
        (other[2] as number) > (box[5] as number) ||
        (other[5] as number) < (box[2] as number)
      ) {
        continue;
      }
      const { a, b } = edges[j] as OpenEdge;
      if (off(a) > tolerance || off(b) > tolerance) continue;
      const ta = along(a);
      const tb = along(b);
      // An edge meets this one when it runs the other way along the same line.
      if (!(ta > tb)) continue;
      covered.push([tb, ta]);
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

/**
 * The edges of a building's faces that nothing meets, but for two kinds the shell leaves open by
 * design: the edges that lie along the plot's outline at ground level, where the ground and the
 * feet of walls on the plot's edge end, and the edges of the roofs. A roof's faces are left out
 * altogether, so the meeting of a roof and the tops of its walls, which belongs to the look, is not
 * tested.
 */
export function shellGaps(
  model: BuildingModel,
  built: { buffers: Record<string, MeshData>; pieces: readonly Piece[] },
  tolerance = 1e-4,
): OpenEdge[] {
  const ring = outlinePoints(
    model.plot.outline.edges.map((e) => edgeToPlot(model.plot.frame, e)),
    "full",
  );
  const onSegment = (p: Vec3, a: [number, number], b: [number, number]) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const length = Math.hypot(dx, dy);
    if (length <= tolerance) return false;
    const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length;
    const off = Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / length;
    return off <= tolerance && t >= -tolerance && t <= length + tolerance;
  };
  // Both ends on the same segment of the outline, at ground level.
  const alongPlot = (edge: OpenEdge) =>
    Math.abs(edge.a[2]) <= tolerance &&
    Math.abs(edge.b[2]) <= tolerance &&
    ring.some((a, i) => {
      const b = ring[(i + 1) % ring.length] as [number, number];
      return onSegment(edge.a, a, b) && onSegment(edge.b, a, b);
    });
  const triangles = trianglesOf(
    built.buffers,
    built.pieces.filter((p) => p.part !== "roof"),
  );
  return openEdges(triangles, tolerance).filter((e) => !alongPlot(e));
}
