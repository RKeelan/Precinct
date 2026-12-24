/**
 * The plan outlines of bodies, for testing where they lie. A body's outline at a height takes its
 * ends from the junctions at that height; where the body does not reach a node at that height, as
 * under a gable, it takes the end of the nearest range of heights that it does.
 */

import {
  type Edge,
  cornerAt,
  endingAt,
  partBetween,
  reversed,
  segment,
  stationAt,
} from "../model/edges.ts";
import { coincide, TOLERANCE } from "../model/tolerance.ts";
import { add, dot, type Point, scale, sub } from "../model/vector.ts";
import { type Box, boxOf } from "../walls/box.ts";
import { highest, lowest } from "../walls/profiles.ts";
import type { Walls } from "../walls/types.ts";
import { freeEnd } from "./junctions.ts";
import type { Body, BodyCut, BodyEnd, EndShape, FaceEnd } from "./types.ts";

/** A body's outline through a range of heights. */
export interface BodyPiece {
  body: Body;
  base: number;
  top: number;
  outline: Edge[];
  box: Box;
}

/** A segment, or nothing where its ends coincide. */
function join(a: Point, b: Point): Edge[] {
  return coincide(a, b) ? [] : [segment(a, b)];
}

/**
 * Segments joining the points in turn, each starting where the one before it ends. A point that
 * coincides with the one before it is left out, and so is any that coincides with the last point,
 * so that the first and last points stay where they are: a face that ends at one of them keeps to
 * its line.
 */
function polyline(points: Point[]): Edge[] {
  const last = points[points.length - 1];
  if (last === undefined) return [];
  const kept: Point[] = [];
  for (const p of points.slice(0, -1)) {
    const before = kept[kept.length - 1];
    if (before === undefined || !(coincide(p, before) || coincide(p, last)))
      kept.push(p);
  }
  return [...kept.slice(1), last].flatMap((p, k) => join(kept[k] as Point, p));
}

/**
 * A face from the corner at its start to the corner at its end. A corner behind the face, where
 * the body runs back past its square end, is joined to the face's end by a segment. Where the
 * corners meet or cross, the face is the point midway between them.
 */
function faceBetween(
  face: Edge,
  from: FaceEnd,
  to: FaceEnd,
): { edges: Edge[]; start: Point; end: Point } {
  const { length } = face;
  if (from.corner >= to.corner - TOLERANCE) {
    const middle = (from.corner + to.corner) / 2;
    // A corner off the face, as where a divider ends past the wall's end, is where the face ends.
    const off = (end: FaceEnd) =>
      !coincide(
        end.point,
        stationAt(face, Math.max(0, Math.min(length, end.corner))).point,
      );
    const point =
      from.corner < 0 || off(from)
        ? from.point
        : to.corner > length || off(to)
          ? to.point
          : stationAt(face, Math.max(0, Math.min(length, middle))).point;
    return { edges: [], start: point, end: point };
  }
  const lo = Math.max(0, from.corner);
  const hi = Math.min(length, to.corner);
  const at = (distance: number, { point }: FaceEnd) =>
    cornerAt(stationAt(face, distance).point, point);
  const start = from.corner < 0 ? from.point : at(lo, from);
  const end = to.corner > length ? to.point : at(hi, to);
  return {
    edges: [
      ...(from.corner < 0 ? join(from.point, face.start) : []),
      ...(hi - lo > TOLERANCE
        ? [endingAt(partBetween(face, lo, hi), from.point, to.point)]
        : []),
      ...(to.corner > length ? join(face.end, to.point) : []),
    ],
    start,
    end,
  };
}

/** A body's outline, anticlockwise, with the given ends at its stretch's start and end nodes. */
function bodyOutline(
  walls: Walls,
  body: Body,
  start: EndShape,
  end: EndShape,
): Edge[] {
  const stretch = walls.stretches[body.stretch];
  if (stretch === undefined) return [];
  const first = walls.nodes[stretch.start] as Point;
  const last = walls.nodes[stretch.end] as Point;
  const right = faceBetween(body.right, start.right, end.right);
  const left = faceBetween(body.left, start.left, end.left);
  return [
    ...right.edges,
    ...polyline([right.end, ...(end.via ?? [last]), left.end]),
    ...[...left.edges].reverse().map(reversed),
    ...polyline([left.start, ...(start.via ?? [first]), right.start]),
  ];
}

/**
 * The parts of outlines on the near side of a cut. Where the cut has a second line, each outline
 * gives two convex-cut parts: the part on the near side of the first line, and the part beyond it
 * on the near side of the second. An outline with a curved edge is left whole: only bodies along
 * a straight run are cut, and a run stops at the first curved stretch.
 */
function cutAll(outlines: Edge[][], cut: BodyCut): Edge[][] {
  const { or } = cut;
  return outlines
    .flatMap((o) => {
      if (or === undefined || o.some((e) => e.shape !== "segment")) {
        return [cutOff(o, cut)];
      }
      const beyond = cutOff(o, { at: cut.at, away: scale(cut.away, -1) });
      return [cutOff(o, cut), cutOff(beyond, or)];
    })
    .filter((o) => o.length >= 3);
}

/** The part of an outline of segments on the near side of a line. */
function cutOff(outline: Edge[], cut: { at: Point; away: Point }): Edge[] {
  if (outline.some((e) => e.shape !== "segment")) return outline;
  const side = (p: Point) => dot(sub(p, cut.at), cut.away);
  const points: Point[] = [];
  for (const edge of outline) {
    const a = side(edge.start);
    const b = side(edge.end);
    if (a <= 1e-12) points.push(edge.start);
    if (a > 1e-12 !== b > 1e-12) {
      const t = a / (a - b);
      points.push(add(edge.start, scale(sub(edge.end, edge.start), t)));
    }
  }
  return polyline([...points, ...points.slice(0, 1)]);
}
/** The end that holds a height, or the nearest one where none does, or a free end where there is none. */
function endAt(
  ends: BodyEnd[],
  z: number,
  body: Body,
  outgoing: boolean,
): EndShape {
  const holding = ends.find(
    (e) => e.base <= z && (e.top === undefined || z <= e.top),
  );
  if (holding !== undefined) return holding;
  const [lowestEnd] = ends;
  const highestEnd = ends[ends.length - 1];
  if (lowestEnd === undefined || highestEnd === undefined) {
    return freeEnd(body, outgoing);
  }
  return z < lowestEnd.base ? lowestEnd : highestEnd;
}

/** The lowest and highest heights of a body anywhere along its stretch. */
export function bodyHeights(body: Body): [number, number] {
  return [
    lowest(body.base),
    body.top === undefined ? Number.POSITIVE_INFINITY : highest(body.top),
  ];
}

/** A body's outlines, each through the range of heights in which its ends are the same. */
export function bodyPieces(walls: Walls, body: Body): BodyPiece[] {
  const [bottom, top] = bodyHeights(body);
  const heights = [bottom, top];
  for (const end of [...body.start, ...body.end, ...(body.cuts ?? [])]) {
    for (const z of [end.base, end.top]) {
      if (z !== undefined && z > bottom + TOLERANCE && z < top - TOLERANCE) {
        heights.push(z);
      }
    }
  }
  heights.sort((a, b) => a - b);
  const pieces: BodyPiece[] = [];
  let previous:
    | { start: unknown; end: unknown; cuts: string; pieces: BodyPiece[] }
    | undefined;
  for (let k = 1; k < heights.length; k++) {
    const base = heights[k - 1] as number;
    const high = heights[k] as number;
    if (high - base <= TOLERANCE) continue;
    const middle = Number.isFinite(high) ? (base + high) / 2 : base + 1;
    const start = endAt(body.start, middle, body, true);
    const end = endAt(body.end, middle, body, false);
    const holding = (body.cuts ?? []).filter(
      (c) => c.base <= middle && (c.top === undefined || middle <= c.top),
    );
    const cuts = JSON.stringify(holding);
    if (
      previous !== undefined &&
      previous.start === start &&
      previous.end === end &&
      previous.cuts === cuts
    ) {
      for (const piece of previous.pieces) piece.top = high;
      continue;
    }
    const outlines = holding.reduce(cutAll, [
      bodyOutline(walls, body, start, end),
    ]);
    const added = outlines.map((outline): BodyPiece => ({
      body,
      base,
      top: high,
      outline,
      box: boxOf(outline),
    }));
    pieces.push(...added);
    previous = { start, end, cuts, pieces: added };
  }
  // Ground beyond the body's strip that it takes in is a piece of its own.
  for (const extra of body.extras ?? []) {
    const outline = polyline([...extra.outline, ...extra.outline.slice(0, 1)]);
    // Ground too narrow for its corners to be told apart has no area, and is no piece.
    if (outline.length < 3) continue;
    pieces.push({
      body,
      base: Math.max(bottom, extra.base),
      top: Math.min(top, extra.top ?? Number.POSITIVE_INFINITY),
      outline,
      box: boxOf(outline),
    });
  }
  return pieces;
}
