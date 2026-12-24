/**
 * Building.md's junction rule for one gap at a point: between one wall's face and the next wall's
 * facing face, taking the walls in anticlockwise order round the point.
 *
 * Rays from the point cut the ground round it into sectors, one for each wall and one for each gap
 * that is filled; `sectors.ts` gives each wall's end from them.
 *
 * - Where the gap is less than a half turn, the faces close on each other. The gap has one
 *   divider, from the point to where the faces cross, which bounds the sectors of the walls either
 *   side of it. It is a mitre: a wall whose square end falls short of the crossing runs back past
 *   it, and one whose square end reaches past the crossing is cut back to it. The ground a wall
 *   runs back into is the gap's fill, and it is taken into that wall's end.
 * - Where the gap is more than a half turn, the faces open away from each other. Each wall's end
 *   is square on that side, and the gap is a sector of its own, between the two square ends,
 *   filled out to where the faces cross.
 * - Where the faces would cross further from the point than twice the greater thickness, the fill
 *   is cut off square to the line through the crossing that bisects the corner, where that line
 *   is that distance from the point. The ground a wall runs back into also reaches along that
 *   line no further than the end of the other wall.
 * - Where the faces cross ahead of both square ends but beyond the end of either wall, the walls'
 *   bodies overlap past the junction, which the consistency checks report. The divider then ends
 *   where the other face crosses that wall's end, so that past the end the other wall keeps its
 *   strip.
 * - Where the walls leave in opposite directions, the faces are parallel: nothing is filled, and
 *   the faces step. The divider is the thicker wall's square end, and the thinner wall runs
 *   to it. Walls less than the tolerance out of line count as in line.
 * - Walls that leave in one direction close on each other where a curved face meets the other, or
 *   where one of them ends first. Where they are the only walls at the point, nothing is filled
 *   behind their square ends.
 *
 * Faces are straight lines through the junction, but a curved face that reaches the crossing is
 * followed to where it really meets the other face; behind its end, a curved face is continued
 * along its tangent. The two walls take the same point. A wall's end is the end of its run: a
 * straight wall's faces run on through each point where a straight stretch carries the wall on.
 *
 * The same rule gives the corners of a clear interior, which follows the faces of the walls round
 * a space.
 */

import { type Edge, reversed, segment, stationAt } from "../model/edges.ts";
import { distanceAlong, distanceTo } from "../model/region.ts";
import { meetings, signedArea } from "../model/shape.ts";
import { coincide, TOLERANCE } from "../model/tolerance.ts";
import {
  add,
  cross,
  distance,
  dot,
  left,
  length,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";

/** One wall leaving a point, with its faces directed away from the point. */
export interface EndFaces {
  node: Point;
  /** The unit direction in which the wall leaves the point. */
  tangent: Point;
  /** Half the wall's thickness. */
  half: number;
  /** The face to the left of `tangent`, from the end at the point. */
  left: Edge;
  /** The face to the right of `tangent`, from the end at the point. */
  right: Edge;
}

/** How a gap's junction cuts one face. Distances are along the face, from its end at the point. */
export interface FaceCut {
  /**
   * The corner of the body's end on the face. It is negative where the body runs back past its
   * square end, to `point` on the face's line continued behind the face.
   */
  corner: number;
  /** The corner, where it is given: behind the face, or where a curved face is met. */
  point?: Point;
  /** Where the face leaves the junction and shows. */
  face: number;
  /** How much of the body's end, from the point to the corner, has something built against it. */
  covered: number;
}

export interface Join {
  /**
   * Whether the faces close on each other, open away from each other, or are parallel. A gap
   * whose faces close has one divider, from the point to `meet`; a gap whose faces open is a
   * sector of its own, between the square ends of its walls; between parallel faces, those of
   * walls of one thickness in line, the divider is square to the walls.
   */
  kind: "closing" | "opening" | "parallel";
  /**
   * The far end of the divider, where the faces close on each other: where they meet, or, where
   * the ground one wall runs back into is cut off, where the cut meets the other wall's face.
   */
  meet?: Point;
  /**
   * One wall's own end at the point, the thicker one's where they differ, where walls run on in
   * line and the faces step along that end. The divider is square to that wall, and `meet` is on it.
   */
  step?: Point;
  /**
   * The ground the wall on one side runs back into, past its square end, where the faces close
   * and cross behind it: `[node, meet, cut, corner]`, where `cut` is where the cut-off meets the
   * wall's face continued behind it, or `meet` where nothing is cut off, and `corner` is the
   * corner of its square end on that face.
   */
  runBack?: { wall: "i" | "j"; points: [Point, Point, Point, Point] };
  /**
   * Whether the faces close and cross beyond the end of either wall, so that the walls' bodies
   * overlap past the junction.
   */
  overlaps?: boolean;
  /** The cut of the left face of the wall before the gap. */
  i: FaceCut;
  /** The cut of the right face of the wall after it. */
  j: FaceCut;
  /**
   * The outer edge of the junction across the gap, from where it leaves the first wall to where it
   * reaches the second: the fill's outer edges, or the step between parallel faces.
   */
  path: Edge[];
  /** The fill, anticlockwise, where the gap is filled. */
  fill?: Edge[];
}

/** A length far beyond any building, for the lines a face is continued along. */
const FAR = 1e5;

/** The points where two edges meet, the one nearest `near` first. */
function nearestMeeting(a: Edge, b: Edge, near: Point): Point | undefined {
  return meetings(a, b).sort(
    (p, q) => distance(p, near) - distance(q, near),
  )[0];
}

/**
 * The distance along a face to a point on it, kept within the face. A whole circle ends where it
 * starts, and rounding can put a point at its start a whole turn on, so such a point is taken back
 * to the start.
 */
export function alongFace(face: Edge, p: Point): number {
  const at = Math.max(0, Math.min(face.length, distanceAlong(face, p)));
  const turned =
    face.shape === "arc" &&
    at > face.length - TOLERANCE &&
    coincide(face.start, p);
  return turned ? 0 : at;
}

/** A face as a line: the face itself where it is straight, its tangent at its start otherwise. */
function line(face: Edge, tangent: Point): Edge {
  return face.shape === "segment"
    ? segment(
        sub(face.start, scale(tangent, FAR)),
        add(face.start, scale(tangent, FAR)),
      )
    : segment(face.start, sub(face.start, scale(tangent, FAR)));
}

/** Joins the points into segments, leaving out any of no length. */
function polyline(points: Point[]): Edge[] {
  const edges: Edge[] = [];
  for (let k = 1; k < points.length; k++) {
    const a = points[k - 1] as Point;
    const b = points[k] as Point;
    if (!coincide(a, b)) edges.push(segment(a, b));
  }
  return edges;
}

/** An outline turned to run anticlockwise. */
function anticlockwise(outline: Edge[]): Edge[] {
  return signedArea(outline) < 0 ? outline.map(reversed).reverse() : outline;
}

/** The part of a polygon on the near side of the line `dot(p - node, b) = limit`. */
function clipped(
  points: Point[],
  node: Point,
  b: Point,
  limit: number,
): Point[] {
  const inside = (p: Point) => dot(sub(p, node), b) <= limit + 1e-12;
  const out: Point[] = [];
  for (let k = 0; k < points.length; k++) {
    const p = points[k] as Point;
    const q = points[(k + 1) % points.length] as Point;
    if (inside(p)) out.push(p);
    if (inside(p) !== inside(q)) {
      const a = dot(sub(p, node), b);
      const c = dot(sub(q, node), b);
      out.push(add(p, scale(sub(q, p), (limit - a) / (c - a))));
    }
  }
  return out;
}

/**
 * The cut of a face whose wall runs to the divider at `meet`: a corner on the face where the
 * meeting lies ahead of the wall's square end, behind it otherwise.
 */
function toDivider(
  face: Edge,
  ahead: boolean,
  meet: Point,
  reach: number,
): FaceCut {
  if (ahead) {
    const at = alongFace(face, meet);
    return { corner: at, point: meet, face: at, covered: reach };
  }
  return {
    corner: -distance(face.start, meet),
    point: meet,
    face: 0,
    covered: reach,
  };
}

/** Twice the greater thickness: how far from the point a fill reaches before it is cut off. */
function limitOf(i: EndFaces, j: EndFaces): number {
  return 2 * 2 * Math.max(i.half, j.half);
}

/**
 * The line that bisects the corner where two faces cross, pointing away from the point: along
 * each wall's direction where the crossing lies ahead of its square end, against it where behind.
 */
function bisectorOf(
  i: EndFaces,
  j: EndFaces,
  iAhead: boolean,
  jAhead: boolean,
): Point | undefined {
  const b = add(
    scale(i.tangent, iAhead ? 1 : -1),
    scale(j.tangent, jAhead ? 1 : -1),
  );
  const l = length(b);
  return l < 1e-9 ? undefined : scale(b, 1 / l);
}

/**
 * How far along `b` the cut-off lies, where the faces cross at `x`: square to the line through
 * `x` along `b`, which bisects the corner, where that line is `limit` from the point.
 */
function cutLevel(node: Point, x: Point, b: Point, limit: number): number {
  const v = sub(x, node);
  const across = cross(v, b);
  return Math.sqrt(Math.max(0, limit * limit - across * across));
}

/** Whether a point lies off a face, beyond its end. */
function beyond(face: Edge, p: Point): boolean {
  return distanceTo(face, p) > TOLERANCE;
}

/**
 * Where `other` crosses the square end of a wall, nearest the point. `face` is the wall's face
 * beside the gap, and the end runs from it across the wall and on: to the `side` of the face's
 * direction, 1 for its left and -1 for its right. A curved wall ends no more than half a turn on, as
 * its strip does, and its end stops at the centre of the curve: a round room's wall ends where it
 * starts, which is no end for a wall beside it there.
 */
function endCrossing(
  face: Edge,
  side: 1 | -1,
  other: Edge,
  node: Point,
): Point | undefined {
  const at =
    face.shape === "arc"
      ? Math.min(face.length, Math.PI * face.radius)
      : face.length;
  const { point, tangent } = stationAt(face, at);
  const across: Point = [-side * tangent[1], side * tangent[0]];
  const inward =
    face.shape === "arc" && dot(sub(face.centre, point), across) > 0;
  const end = segment(
    point,
    add(point, scale(across, inward ? face.radius : FAR)),
  );
  return nearestMeeting(other, end, node);
}

/** The point on a face, ahead of the point, where `dot(p - node, b)` reaches `limit`. */
function reaching(face: Edge, node: Point, b: Point, limit: number): Point {
  const at = (s: number) => stationAt(face, s).point;
  if (face.shape === "segment") {
    const d = sub(face.end, face.start);
    const s = (limit - dot(sub(face.start, node), b)) / dot(d, b);
    return add(face.start, scale(d, s));
  }
  let lo = 0;
  let hi = face.length;
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2;
    if (dot(sub(at(mid), node), b) < limit) lo = mid;
    else hi = mid;
  }
  return at((lo + hi) / 2);
}

/** How sharply a wall turns to its left as it leaves the point: negative where it turns right. */
function turning({ left, right }: EndFaces): number {
  if (left.shape !== "arc" || right.shape !== "arc") return 0;
  return (2 * Math.sign(left.sweep)) / (left.radius + right.radius);
}

/**
 * The gap between two walls that leave in one direction. Walls round a point stand in anticlockwise
 * order, and of two that leave in one direction the one that turns further right comes first. So
 * where `i` turns further right than `j`, the gap is no turn at all: the faces close on each other
 * where they meet, or, where one wall ends before they do, at its end. Otherwise the two are the
 * only walls at the point, and the gap is the whole turn behind their square ends.
 */
function alongside(i: EndFaces, j: EndFaces): Join {
  const { node, tangent } = i;
  if (turning(i) > turning(j)) {
    const covered = Math.min(i.half, j.half);
    const square: FaceCut = { corner: 0, face: 0, covered };
    return {
      kind: "opening",
      i: square,
      j: { ...square },
      path: polyline([i.left.start, j.right.start]),
    };
  }
  const meet = nearestMeeting(i.left, j.right, node);
  const ahead = add(node, scale(tangent, FAR));
  return closing(
    i,
    j,
    meet === undefined || coincide(meet, node) ? ahead : meet,
    true,
    true,
  );
}

/**
 * Whether two walls leave the point in opposite directions, so nearly that their square ends lie
 * within the tolerance of each other. Coordinates in whole millimetres put two arcs of one circle
 * a little out of line, and faces so nearly parallel can cross far from the point.
 */
function inLine(i: EndFaces, j: EndFaces): boolean {
  const turn = Math.abs(cross(i.tangent, j.tangent));
  return (
    dot(i.tangent, j.tangent) < 0 &&
    turn * Math.max(Math.abs(i.half), Math.abs(j.half)) <= TOLERANCE
  );
}

/**
 * Whether the faces of walls in line step along `i`'s own end: that of the thicker wall, and
 * between walls of one thickness, whose ends then lie apart, the one that comes first in plan.
 */
function stepsAlongFirst(i: EndFaces, j: EndFaces): boolean {
  if (i.half !== j.half) return i.half > j.half;
  const [[ix, iy], [jx, jy]] = [i.node, j.node];
  return ix === jx ? iy < jy : ix < jx;
}

/** The step between the faces of two walls in line, along the square end of one of them. */
function stepped(i: EndFaces, j: EndFaces): Join {
  const first = stepsAlongFirst(i, j);
  const [thick, thin] = first ? [i.left, j.right] : [j.right, i.left];
  const [{ node, tangent: along }, { tangent }] = first ? [i, j] : [j, i];
  // Where the other wall's face, continued along its tangent, crosses the line of the end. The end
  // of an edge with no wall is only a point, so the line is square to the edge instead.
  const across = left(along);
  const from = sub(thin.start, node);
  const meet = add(
    node,
    scale(across, cross(from, tangent) / cross(across, tangent)),
  );
  const reach = distance(meet, node);
  const ahead = dot(sub(meet, thin.start), tangent) >= 0;
  const cut = toDivider(thin, ahead, meet, reach);
  const square = { corner: 0, point: thick.start, face: 0, covered: reach };
  const step: [Point, Point] = first
    ? [thick.start, meet]
    : [meet, thick.start];
  const result: Join = {
    kind: "closing",
    meet,
    step: node,
    i: first ? square : cut,
    j: first ? cut : square,
    path: distance(meet, thick.start) > 0 ? [segment(...step)] : [],
  };
  if (!ahead) {
    const wall = first ? "j" : "i";
    result.runBack = { wall, points: [node, meet, meet, thin.start] };
  }
  return result;
}

/** Applies the junction rule to the gap between `i`'s left face and `j`'s right face. */
export function join(i: EndFaces, j: EndFaces): Join {
  const pi = i.left.start;
  const pj = j.right.start;
  const di = i.tangent;
  const dj = j.tangent;
  const turn = cross(di, dj);
  const gap = sub(pj, pi);
  if (Math.abs(turn) < 1e-9) {
    if (dot(di, dj) > 0) return alongside(i, j);
    if (Math.abs(cross(di, gap)) > 1e-9) return stepped(i, j);
    const cut = { corner: 0, point: pi, face: 0, covered: i.half };
    return { kind: "parallel", i: { ...cut }, j: { ...cut }, path: [] };
  }
  const s = cross(gap, dj) / turn;
  const u = cross(gap, di) / turn;
  const x = add(pi, scale(di, s));
  // The faces of walls in line meet at one corner only where they cross at both square ends.
  const straight = inLine(i, j);
  if (straight && !(coincide(x, pi) && coincide(x, pj))) return stepped(i, j);
  const iAhead = s >= -TOLERANCE;
  const jAhead = u >= -TOLERANCE;
  if (turn < 0) {
    const open = opening(i, j, x, iAhead, jAhead);
    // The square ends of walls in line all but meet, so both walls take one corner.
    if (straight) {
      open.i.point = x;
      open.j.point = x;
    }
    return open;
  }

  // Where a curved face reaches the crossing, the divider ends where it really meets the other.
  let meet = x;
  if (iAhead && i.left.shape === "arc") {
    meet = nearestMeeting(i.left, jAhead ? j.right : line(j.right, dj), x) ?? x;
  } else if (jAhead && j.right.shape === "arc") {
    meet = nearestMeeting(j.right, line(i.left, di), x) ?? x;
  }
  if (iAhead && jAhead && i.left.shape === "arc" && j.right.shape === "arc") {
    meet = nearestMeeting(i.left, j.right, x) ?? meet;
  }
  // The curves of walls in line can cross again far along them.
  if (straight && !coincide(meet, x)) meet = x;
  return closing(i, j, meet, iAhead, jAhead);
}

/**
 * The faces close on each other and cross at `meet`. Where it lies ahead of both square ends, the
 * walls are mitred: each runs to the divider from the point to `meet`, and nothing is filled.
 * Where it lies behind one wall's square end, that wall runs back along its face continued behind
 * it, taking in the ground between the faces out to `meet`. That ground is the gap's fill, so it
 * is cut off like any other, and no further than the end of the other wall: the divider then ends
 * where the cut meets the other wall's face, the wall that runs back ends along the cut, and
 * beyond the cut the other wall's face shows and the ground between the faces is left open.
 */
function closing(
  i: EndFaces,
  j: EndFaces,
  meet: Point,
  iAhead: boolean,
  jAhead: boolean,
): Join {
  const { node } = i;
  if (iAhead && jAhead) {
    // Where the faces cross beyond the end of a wall, the divider ends where the other face
    // crosses that wall's end, so that past its end the other wall takes all of its own strip.
    const ends = [
      ...(beyond(i.left, meet) ? [endCrossing(i.left, -1, j.right, node)] : []),
      ...(beyond(j.right, meet) ? [endCrossing(j.right, 1, i.left, node)] : []),
    ];
    const [divider = meet] = ends
      .filter((p) => p !== undefined)
      .sort((p, q) => distance(p, node) - distance(q, node));
    const reach = distance(divider, node);
    const result: Join = {
      kind: "closing",
      meet: divider,
      i: toDivider(i.left, true, divider, reach),
      j: toDivider(j.right, true, divider, reach),
      path: [],
    };
    if (ends.length > 0) result.overlaps = true;
    return result;
  }
  const ahead = iAhead ? i.left : j.right;
  const back = iAhead ? j : i;
  const backFace = iAhead ? j.right : i.left;
  const b = bisectorOf(i, j, iAhead, jAhead);
  let divider = meet;
  let cut = meet;
  if (b !== undefined) {
    const aheadEnd = stationAt(ahead, ahead.length).point;
    const far = distance(meet, node) > limitOf(i, j) + TOLERANCE;
    const limit = Math.max(
      dot(sub(ahead.start, node), b) + TOLERANCE,
      Math.min(
        far ? cutLevel(node, meet, b, limitOf(i, j)) : Number.POSITIVE_INFINITY,
        dot(sub(aheadEnd, node), b),
      ),
    );
    if (dot(sub(meet, node), b) > limit + TOLERANCE) {
      divider = reaching(ahead, node, b, limit);
      const behind = scale(back.tangent, -1);
      const t = (limit - dot(sub(backFace.start, node), b)) / dot(behind, b);
      cut = add(backFace.start, scale(behind, t));
    }
  }
  const reach = distance(divider, node);
  const aheadCut = toDivider(ahead, true, divider, reach);
  const backCut = toDivider(backFace, false, cut, reach);
  return {
    kind: "closing",
    meet: divider,
    runBack: {
      wall: iAhead ? "j" : "i",
      points: [node, divider, cut, backFace.start],
    },
    i: iAhead ? aheadCut : backCut,
    j: iAhead ? backCut : aheadCut,
    path: polyline(iAhead ? [divider, cut] : [cut, divider]),
  };
}

/**
 * The faces open away from each other: the gap is filled out to where they cross, `x`, within
 * its sector behind the square ends of both walls, so each wall keeps its square end. Where `x`
 * lies further from the point than twice the greater thickness, the fill is cut off square to the
 * line through `x` that bisects the corner, where that line is that distance from the point.
 */
function opening(
  i: EndFaces,
  j: EndFaces,
  x: Point,
  iAhead: boolean,
  jAhead: boolean,
): Join {
  const { node } = i;
  const pi = i.left.start;
  const pj = j.right.start;
  let region: Point[] = [
    node,
    ...(iAhead ? [] : [pi]),
    x,
    ...(jAhead ? [] : [pj]),
  ];
  region = clipped(region, node, i.tangent, 0);
  region = clipped(region, node, j.tangent, 0);
  const limit = limitOf(i, j);
  const b = bisectorOf(i, j, iAhead, jAhead);
  if (b !== undefined && distance(x, node) > limit + TOLERANCE) {
    region = clipped(region, node, b, cutLevel(node, x, b, limit));
  }
  const first = Math.max(
    0,
    region.findIndex((p) => coincide(p, node)),
  );
  const filled = [...region.slice(first), ...region.slice(0, first)];
  const outer = filled.slice(1);
  const reachOf = (p: Point | undefined) =>
    p === undefined ? 0 : distance(p, node);
  const result: Join = {
    kind: "opening",
    i: { corner: 0, face: 0, covered: Math.min(i.half, reachOf(outer[0])) },
    j: {
      corner: 0,
      face: 0,
      covered: Math.min(j.half, reachOf(outer[outer.length - 1])),
    },
    path: polyline([pi, ...outer, pj]),
  };
  const fill = polyline([...filled, node]);
  if (fill.length >= 3 && Math.abs(signedArea(fill)) > TOLERANCE * TOLERANCE) {
    result.fill = anticlockwise(fill);
  }
  return result;
}
