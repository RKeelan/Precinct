/**
 * Outlines and paths as lists of edges, each a straight segment or a circular arc, numbered as
 * building.md numbers them. Curves are kept exact here; faceting them is the layout's work.
 */

import type * as File from "../format/building.ts";
import { coincide } from "./tolerance.ts";
import {
  add,
  cross,
  distance,
  dot,
  left,
  normalise,
  type Point,
  polar,
  right,
  scale,
  sub,
} from "./vector.ts";

/** A straight edge from `start` to `end`. */
export interface Segment {
  shape: "segment";
  start: Point;
  end: Point;
  length: number;
}

/**
 * A circular arc from `start` to `end` about `centre`. Angles are in radians, anticlockwise from
 * +x. `sweep` is signed: positive where the arc runs anticlockwise about its centre, negative
 * where it runs clockwise. A whole circle has a sweep of 2π and ends where it starts.
 */
export interface Arc {
  shape: "arc";
  start: Point;
  end: Point;
  centre: Point;
  radius: number;
  startAngle: number;
  sweep: number;
  length: number;
}

export type Edge = Segment | Arc;

/** A point on an edge and the unit tangent there, along the edge's direction. */
export interface Station {
  point: Point;
  tangent: Point;
}

export function segment(start: Point, end: Point): Segment {
  return { shape: "segment", start, end, length: distance(start, end) };
}

/**
 * The arc from `start` to `end` whose middle lies `bulge` from the middle of the chord: to the
 * right of the chord's direction where `bulge` is positive, to the left where it is negative. A
 * bulge of more than half the chord gives the arc of more than a semicircle with that sagitta.
 */
export function bulgedArc(start: Point, end: Point, bulge: number): Arc {
  const chord = distance(start, end);
  const half = chord / 2;
  const sagitta = Math.abs(bulge);
  const radius = (half * half + sagitta * sagitta) / (2 * sagitta);
  const along = normalise(sub(end, start));
  const outward = bulge > 0 ? right(along) : left(along);
  const middle = add(scale(add(start, end), 0.5), scale(outward, sagitta));
  const centre = sub(middle, scale(outward, radius));
  const sweep = Math.sign(bulge) * 4 * Math.atan(sagitta / half);
  const startAngle = Math.atan2(start[1] - centre[1], start[0] - centre[0]);
  return {
    shape: "arc",
    start,
    end,
    centre,
    radius,
    startAngle,
    sweep,
    length: radius * Math.abs(sweep),
  };
}

/** The circle about `centre`, as one anticlockwise edge starting on its +x side. */
export function circleEdge(centre: Point, radius: number): Arc {
  const start: Point = [centre[0] + radius, centre[1]];
  return {
    shape: "arc",
    start,
    end: start,
    centre,
    radius,
    startAngle: 0,
    sweep: 2 * Math.PI,
    length: 2 * Math.PI * radius,
  };
}

/** The edge from one written point to the next, an arc where the first carries a bulge. */
export function edgeBetween(from: File.PathPoint, to: File.PathPoint): Edge {
  const start: Point = [from[0], from[1]];
  const end: Point = [to[0], to[1]];
  const bulge = from[2];
  return bulge === undefined || bulge === 0
    ? segment(start, end)
    : bulgedArc(start, end, bulge);
}

/** The edges of an outline, numbered from 0 as building.md numbers them. */
export function outlineEdges(outline: File.Outline): Edge[] {
  if ("rect" in outline) {
    const [x, y, w, d] = outline.rect;
    const corners: Point[] = [
      [x, y],
      [x + w, y],
      [x + w, y + d],
      [x, y + d],
    ];
    return corners.map((c, i) => segment(c, corners[(i + 1) % 4] ?? c));
  }
  if ("circle" in outline) {
    const [x, y, r] = outline.circle;
    return [circleEdge([x, y], r)];
  }
  return pathEdges(outline.points, true);
}

/** The edges of a path, the last point joined to the first when `closed`. */
export function pathEdges(points: File.PathPoint[], closed: boolean): Edge[] {
  const edges: Edge[] = [];
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i++) {
    const from = points[i];
    const to = points[(i + 1) % points.length];
    if (from !== undefined && to !== undefined) {
      edges.push(edgeBetween(from, to));
    }
  }
  return edges;
}

/** The angle, in radians, at distance `at` along an arc. */
function angleAt(arc: Arc, at: number): number {
  return arc.startAngle + (Math.sign(arc.sweep) * at) / arc.radius;
}

/** The point and tangent at distance `at` from the start of an edge, measured along it. */
export function stationAt(edge: Edge, at: number): Station {
  if (edge.shape === "segment") {
    const tangent =
      edge.length === 0
        ? ([1, 0] as Point)
        : normalise(sub(edge.end, edge.start));
    return { point: add(edge.start, scale(tangent, at)), tangent };
  }
  const angle = angleAt(edge, at);
  const radial = polar(angle);
  const tangent = edge.sweep > 0 ? left(radial) : right(radial);
  return { point: add(edge.centre, scale(radial, edge.radius)), tangent };
}

/** The unit tangent at the start and at the end of an edge. */
export function endTangents(edge: Edge): [start: Point, end: Point] {
  return [stationAt(edge, 0).tangent, stationAt(edge, edge.length).tangent];
}

/** Whether an angle, in radians, lies within an arc's sweep. */
export function withinSweep(arc: Arc, angle: number): boolean {
  const turn = 2 * Math.PI;
  const offset = Math.sign(arc.sweep) * (angle - arc.startAngle);
  const wrapped = ((offset % turn) + turn) % turn;
  return wrapped <= Math.abs(arc.sweep) + 1e-12;
}

/**
 * The least and greatest of `dot(p - origin, axis)` over every point of the edges: the extent of
 * the edges along a direction.
 */
export function extentAlong(
  edges: readonly Edge[],
  origin: Point,
  axis: Point,
): [min: number, max: number] {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  const take = (p: Point) => {
    const s = dot(sub(p, origin), axis);
    min = Math.min(min, s);
    max = Math.max(max, s);
  };
  for (const edge of edges) {
    take(edge.start);
    take(edge.end);
    if (edge.shape === "arc") {
      const facing = Math.atan2(axis[1], axis[0]);
      for (const angle of [facing, facing + Math.PI]) {
        if (withinSweep(edge, angle)) {
          take(add(edge.centre, scale(polar(angle), edge.radius)));
        }
      }
    }
  }
  return [min, max];
}

/** Whether the turn from direction `a` to direction `b` is anticlockwise or straight on. */
export function turnsLeft(a: Point, b: Point, tolerance = 1e-9): boolean {
  return cross(a, b) >= -tolerance;
}

/** The edge run the other way: from its end to its start. */
export function reversed(edge: Edge): Edge {
  if (edge.shape === "segment") return segment(edge.end, edge.start);
  return {
    ...edge,
    start: edge.end,
    end: edge.start,
    startAngle: edge.startAngle + edge.sweep,
    sweep: -edge.sweep,
  };
}

/**
 * The edge moved sideways by `offset`, to the left of its direction where `offset` is positive.
 * An arc keeps its centre and sweep, and its radius shrinks or grows. A radius that would reach
 * zero or less is kept just above zero.
 */
export function offsetEdge(edge: Edge, offset: number): Edge {
  if (edge.shape === "segment") {
    const side = scale(left(normalise(sub(edge.end, edge.start))), offset);
    return segment(add(edge.start, side), add(edge.end, side));
  }
  const radius = Math.max(
    1e-6,
    edge.sweep > 0 ? edge.radius - offset : edge.radius + offset,
  );
  return {
    ...edge,
    start: add(edge.centre, scale(polar(edge.startAngle), radius)),
    end: add(edge.centre, scale(polar(edge.startAngle + edge.sweep), radius)),
    radius,
    length: radius * Math.abs(edge.sweep),
  };
}

/**
 * The part of an edge between distances `from` and `to` along it, `from` ≤ `to`. An arc keeps its
 * centre and radius.
 */
export function partBetween(edge: Edge, from: number, to: number): Edge {
  const start = stationAt(edge, from).point;
  const end = stationAt(edge, to).point;
  if (edge.shape === "segment") return segment(start, end);
  const sweep = (Math.sign(edge.sweep) * (to - from)) / edge.radius;
  return {
    ...edge,
    start,
    end,
    startAngle: edge.startAngle + (Math.sign(edge.sweep) * from) / edge.radius,
    sweep,
    length: edge.radius * Math.abs(sweep),
  };
}

/**
 * A point on an edge, or the corner given for it where the two coincide, so that edges worked out
 * apart share their corners. A point that differs from the corner only by rounding is kept.
 */
export function cornerAt(on: Point, corner: Point | undefined): Point {
  return corner !== undefined &&
    coincide(on, corner) &&
    distance(on, corner) > 1e-9
    ? corner
    : on;
}

/** An edge that ends at the corners given for its ends, where they coincide. */
export function endingAt(edge: Edge, start?: Point, end?: Point): Edge {
  const from = cornerAt(edge.start, start);
  const to = cornerAt(edge.end, end);
  if (from === edge.start && to === edge.end) return edge;
  return edge.shape === "segment"
    ? segment(from, to)
    : { ...edge, start: from, end: to };
}
