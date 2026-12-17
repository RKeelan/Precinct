/**
 * Curves as straight segments. An arc is divided at every whole multiple of the level of detail's
 * step of angle about its centre, as well as at its ends, so two arcs of one circle are divided at
 * the same points wherever they overlap: the face of a curved wall, the edge of the floor beside
 * it and the outline a kind is given all meet without a gap.
 */

import type { Edge } from "../model/edges.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import type { Point } from "../model/vector.ts";

export type Lod = "full" | "reduced";

/** The angle of each segment of a curve, in radians. */
export function stepOf(lod: Lod): number {
  return lod === "full" ? Math.PI / 24 : Math.PI / 8;
}

/** The points of an edge, from its start to its end, with a curve divided into segments. */
export function edgePoints(edge: Edge, lod: Lod): Point[] {
  if (edge.shape === "segment") return [edge.start, edge.end];
  const step = stepOf(lod);
  const a0 = edge.startAngle;
  const a1 = edge.startAngle + edge.sweep;
  const lo = Math.min(a0, a1);
  const hi = Math.max(a0, a1);
  const angles: number[] = [];
  const slack = 1e-9 + TOLERANCE / Math.max(edge.radius, TOLERANCE);
  for (let k = Math.ceil((lo + slack) / step); k * step < hi - slack; k++) {
    angles.push(k * step);
  }
  if (edge.sweep < 0) angles.reverse();
  const at = (angle: number): Point => [
    edge.centre[0] + edge.radius * Math.cos(angle),
    edge.centre[1] + edge.radius * Math.sin(angle),
  ];
  return [edge.start, ...angles.map(at), edge.end];
}

/** A closed outline as a polygon, without the first point repeated at the end. */
export function outlinePoints(edges: readonly Edge[], lod: Lod): Point[] {
  const points: Point[] = [];
  for (const edge of edges) {
    const list = edgePoints(edge, lod);
    for (const p of list.slice(0, -1)) {
      const last = points[points.length - 1];
      if (
        last === undefined ||
        Math.hypot(last[0] - p[0], last[1] - p[1]) > 1e-9
      ) {
        points.push(p);
      }
    }
  }
  const first = points[0];
  const last = points[points.length - 1];
  if (
    points.length > 1 &&
    first !== undefined &&
    last !== undefined &&
    Math.hypot(last[0] - first[0], last[1] - first[1]) <= 1e-9
  ) {
    points.pop();
  }
  return points;
}

/** An open path as a list of points. */
export function pathPoints(edges: readonly Edge[], lod: Lod): Point[] {
  const points: Point[] = [];
  for (const edge of edges) {
    const list = edgePoints(edge, lod);
    points.push(...(points.length === 0 ? list : list.slice(1)));
  }
  return points;
}
