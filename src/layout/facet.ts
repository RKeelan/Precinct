/**
 * Curves as straight segments. An arc is divided at every whole multiple of the level of detail's
 * step of angle about its centre, as well as at its ends, so two arcs of one circle are divided at
 * the same points wherever they overlap: the face of a curved wall, the edge of the floor beside
 * it and the outline a kind is given all meet without a gap.
 */

import { type Arc, type Edge, stationAt } from "../model/edges.ts";
import { edgeToPlot, type Frame, pointIn } from "../model/frames.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import { cross, type Point, sub } from "../model/vector.ts";

export type Lod = "full" | "reduced";

/** The angle of each segment of a curve, in radians. */
export function stepOf(lod: Lod): number {
  return lod === "full" ? Math.PI / 24 : Math.PI / 8;
}

/** How a drawing divides its curves. */
export interface Detail {
  level: Lod;
  /**
   * For a reduced drawing that divides some curves as finely as a full one: whether it does so to an
   * arc's circle over the step of the reduced level that starts at the given multiple of it.
   */
  isFine?: (circle: Arc, step: number) => boolean;
}

/** Every curve divided by the step of one level of detail. */
export const uniform: Readonly<Record<Lod, Detail>> = {
  full: { level: "full" },
  reduced: { level: "reduced" },
};

/** The steps of the full level of detail in one of the reduced level. */
const STEPS = Math.round(stepOf("reduced") / stepOf("full"));

/**
 * The points of an edge in the plot's frame, from its start to its end, with a curve divided into
 * segments. `like` is a concentric arc to divide it in line with, such as the face of the wall whose
 * centreline it is.
 */
export function edgePoints(
  edge: Edge,
  lod: Lod | Detail,
  like: Edge = edge,
): Point[] {
  if (edge.shape === "segment") return [edge.start, edge.end];
  const { level, isFine } = typeof lod === "string" ? uniform[lod] : lod;
  // The points of a drawing that is fine in places are those of the full level, without the ones it
  // leaves out, so that the two levels have the same numbers.
  const step = stepOf(isFine === undefined ? level : "full");
  const circle = like.shape === "arc" ? like : edge;
  const isPoint = (k: number) =>
    isFine === undefined ||
    k % STEPS === 0 ||
    isFine(circle, Math.floor(k / STEPS));
  const a0 = edge.startAngle;
  const a1 = edge.startAngle + edge.sweep;
  const lo = Math.min(a0, a1);
  const hi = Math.max(a0, a1);
  const angles: number[] = [];
  const slack = 1e-9 + TOLERANCE / Math.max(edge.radius, TOLERANCE);
  for (let k = Math.ceil((lo + slack) / step); k * step < hi - slack; k++) {
    if (isPoint(k)) angles.push(k * step);
  }
  if (edge.sweep < 0) angles.reverse();
  const at = (angle: number): Point => [
    edge.centre[0] + edge.radius * Math.cos(angle),
    edge.centre[1] + edge.radius * Math.sin(angle),
  ];
  return [edge.start, ...angles.map(at), edge.end];
}

/** A closed outline in the plot's frame as a polygon, without the first point repeated at the end. */
export function outlinePoints(
  edges: readonly Edge[],
  lod: Lod | Detail,
): Point[] {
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

/**
 * An open path in a holder's frame as a list of points in that frame. Its curves are divided in the
 * plot's frame, in line with what stands beside them.
 */
export function pathPoints(
  frame: Frame,
  edges: readonly Edge[],
  lod: Lod | Detail,
): Point[] {
  const points: Point[] = [];
  for (const edge of edges) {
    const between = edgePoints(edgeToPlot(frame, edge), lod).slice(1, -1);
    const list = [
      edge.start,
      ...between.map((p) => pointIn(frame, p)),
      edge.end,
    ];
    points.push(...(points.length === 0 ? list : list.slice(1)));
  }
  return points;
}

/** Whether an edge of a piece continues the plane or curve of a wall face. */
export function alongFace(a: Point, b: Point, face: Edge): boolean {
  const onLine = (p: Point, at: Point, direction: Point) =>
    Math.abs(cross(sub(p, at), direction)) <= 1e-6;
  const onTangent = (distance: number) => {
    const { point, tangent } = stationAt(face, distance);
    return onLine(a, point, tangent) && onLine(b, point, tangent);
  };
  if (face.shape === "segment") return onTangent(0);
  const onCircle = (p: Point) =>
    Math.abs(Math.hypot(...sub(p, face.centre)) - face.radius) <= 1e-6;
  return (onCircle(a) && onCircle(b)) || onTangent(0) || onTangent(face.length);
}
