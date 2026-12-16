/**
 * Frames: the plot's, a building's and a wing's, and the moving of points between them. Every
 * frame is right-handed with z up, so a frame in plan is an origin and the direction of its +x
 * axis.
 */

import type * as File from "../format/building.ts";
import type { Edge } from "./edges.ts";
import type { Outline } from "./types.ts";
import {
  add,
  cross,
  degreesOf,
  direction,
  dot,
  normalise,
  type Point,
  sub,
} from "./vector.ts";

/** Where one frame lies in another: in its parent's, or, for a holder's `frame`, in the plot's. */
export interface Frame {
  /** The position of the frame's origin. */
  origin: Point;
  /** The unit vector along the frame's +x axis. */
  axis: Point;
  /** The angle of the frame's +x axis, in degrees anticlockwise from the +x axis it lies in. */
  rotation: number;
  /** The height of the frame's zero. */
  datum: number;
}

/** The plot's frame, in itself. */
export const PLOT_FRAME: Frame = {
  origin: [0, 0],
  axis: [1, 0],
  rotation: 0,
  datum: 0,
};

/** A frame from an origin, a written `rotation` and a datum. */
export function frameFrom(
  origin: Point,
  rotation: File.Rotation | undefined,
  datum: number,
): Frame {
  if (Array.isArray(rotation)) {
    const axis = normalise([rotation[0], rotation[1]]);
    return { origin, axis, rotation: degreesOf(axis), datum };
  }
  const degrees = normaliseDegrees(rotation ?? 0);
  return { origin, axis: direction(degrees), rotation: degrees, datum };
}

/** A direction in `frame` turned into the frame it lies in. */
export function directionOut(frame: Frame, v: Point): Point {
  const [c, s] = frame.axis;
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c];
}

/** A direction in the frame `frame` lies in, turned into `frame`. */
export function directionIn(frame: Frame, v: Point): Point {
  return [dot(v, frame.axis), cross(frame.axis, v)];
}

/** A point in `frame` moved into the frame it lies in. */
export function pointOut(frame: Frame, p: Point): Point {
  return add(frame.origin, directionOut(frame, p));
}

/** A point in the frame `frame` lies in, moved into `frame`. */
export function pointIn(frame: Frame, p: Point): Point {
  return directionIn(frame, sub(p, frame.origin));
}

/**
 * The frame `inner` lies in, given in the frame `outer` lies in: a wing's frame in the plot's
 * from the wing's frame in its building's and the building's in the plot's. The datum is the
 * outer frame's, since a wing shares its building's heights.
 */
export function compose(outer: Frame, inner: Frame): Frame {
  const axis = directionOut(outer, inner.axis);
  return {
    origin: pointOut(outer, inner.origin),
    axis,
    rotation: normaliseDegrees(outer.rotation + inner.rotation),
    datum: outer.datum,
  };
}

/** A point moved from the frame `from` to the frame `to`, both given in the plot's frame. */
export function movePoint(from: Frame, to: Frame, p: Point): Point {
  return pointIn(to, pointOut(from, p));
}

/** A height in a frame, given in the plot's z. */
export function heightOut(frame: Frame, z: number): number {
  return z + frame.datum;
}

/** A height in the plot's z, given in a frame's. */
export function heightIn(frame: Frame, z: number): number {
  return z - frame.datum;
}

/** An angle in degrees brought into [0, 360). */
export function normaliseDegrees(degrees: number): number {
  const turn = degrees % 360;
  return turn < 0 ? turn + 360 : turn;
}

/**
 * An edge in a holder's frame moved into the plot's, given the holder's frame in the plot's. An
 * arc's centre moves with its ends, and its start angle turns by the frame's rotation; its
 * sweep, radius and length are unchanged.
 */
export function edgeToPlot(frame: Frame, edge: Edge): Edge {
  const start = pointOut(frame, edge.start);
  const end = pointOut(frame, edge.end);
  if (edge.shape === "segment") return { ...edge, start, end };
  return {
    ...edge,
    start,
    end,
    centre: pointOut(frame, edge.centre),
    startAngle: edge.startAngle + Math.atan2(frame.axis[1], frame.axis[0]),
  };
}

/** An outline in a holder's frame moved into the plot's. */
export function outlineToPlot(frame: Frame, outline: Outline): Outline {
  return { edges: outline.edges.map((edge) => edgeToPlot(frame, edge)) };
}
