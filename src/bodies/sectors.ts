/**
 * The ends of the walls at a point. Rays from the point cut the ground round it into sectors: the
 * divider of each gap whose faces close bounds the sectors of the walls either side of it, and a
 * gap whose faces open is a sector of its own, filled, between the square ends of its walls. A
 * wall's end takes everything in its sector that a strip or a running back covers, so the ends
 * and the fills at the point cover the ground round it once each, even where a thick wall's square
 * end reaches past the far face of a thin one.
 *
 * Every strip and every running back is convex with the point on its boundary, so along each ray
 * from the point they cover one length, from the point out. A wall's end runs through the outer
 * ends of those lengths across its sector. A strip runs no further than the end of its stretch, a
 * curved one no further than half a turn about its centre, and a running back no further than
 * where it is cut off. A curved strip is taken as a run of short four-sided pieces with their
 * corners on its faces, among them each point where a divider meets a face.
 */

import { type Edge, stationAt } from "../model/edges.ts";
import { distanceAlong } from "../model/region.ts";
import { meetings } from "../model/shape.ts";
import {
  add,
  cross,
  distance,
  dot,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";
import { alongFace, type EndFaces, type FaceCut, type Join } from "./join.ts";

/** How a wall's end cuts its faces, and the points it passes through between its corners. */
export interface EndCut {
  left: FaceCut;
  right: FaceCut;
  /**
   * The points the end passes through from its left corner to its right, outward from the point.
   * Absent, the end runs from each corner straight to the point.
   */
  via?: Point[];
  /**
   * The directions of the rays from the point that bound the wall's sector, clockwise one first.
   */
  sector: [Point, Point];
}

/**
 * A wall's left or right face, the far edge of the length of its strip taken, a cut-off, or an
 * edge within the ground the pieces cover.
 */
type Kind = "left" | "right" | "far" | "cut" | "inner";

/** Which wall an edge of a piece belongs to, and which of its edges it is. */
interface Tag {
  owner: number;
  kind: Kind;
}

/** A convex piece of ground, anticlockwise, with a tag for each edge from each point to the next. */
interface Piece {
  points: Point[];
  tags: Tag[];
}

/** The longest chord of a curved face taken as straight. */
const ARC_STEP = 0.04;
const MAX_STEPS = 400;
const EPSILON = 1e-9;

function ray(angle: number): Point {
  return [Math.cos(angle), Math.sin(angle)];
}

function angleOf(node: Point, p: Point): number {
  return Math.atan2(p[1] - node[1], p[0] - node[0]);
}

/** An angle brought into [0, 2π). */
function turned(angle: number): number {
  const whole = 2 * Math.PI;
  return ((angle % whole) + whole) % whole;
}

/** A piece made anticlockwise, its tags following its edges. */
function piece(points: Point[], tags: Tag[]): Piece {
  let area = 0;
  for (let k = 0; k < points.length; k++) {
    area += cross(points[k] as Point, points[(k + 1) % points.length] as Point);
  }
  if (area >= 0) return { points, tags };
  const n = points.length;
  return {
    points: [...points].reverse(),
    tags: points.map((_, k) => tags[(2 * n - 2 - k) % n] as Tag),
  };
}

/** The strip of a wall leaving the point, out to `reach` along it, as convex pieces. */
function stripPieces(
  faces: EndFaces,
  owner: number,
  reach: number,
  marks: Point[],
): Piece[] {
  const tag = (kind: Kind): Tag => ({ owner, kind });
  const { left, right } = faces;
  if (left.shape === "segment" || right.shape === "segment") {
    const along = scale(faces.tangent, Math.min(reach, left.length));
    return [
      piece(
        [
          right.start,
          add(right.start, along),
          add(left.start, along),
          left.start,
        ],
        [tag("right"), tag("far"), tag("left"), tag("inner")],
      ),
    ];
  }
  const longest = Math.max(left.length, right.length);
  // A curved strip runs no further than half a turn about its centre. Further round, it comes
  // back past the point, over the strip of the wall that leaves the point the other way, as where
  // a tight circle closes on itself.
  const span = Math.min(
    1,
    reach / Math.min(left.length, right.length),
    Math.PI / Math.abs(left.sweep),
  );
  const steps = Math.min(
    MAX_STEPS,
    Math.max(1, Math.ceil((span * longest) / ARC_STEP)),
  );
  const fractions = Array.from(
    { length: steps + 1 },
    (_, k) => (k * span) / steps,
  );
  for (const mark of marks) {
    for (const face of [left, right]) {
      const f = distanceAlong(face, mark) / face.length;
      const on = stationAt(face, f * face.length).point;
      if (f > 0 && f < span && distance(on, mark) < 1e-6) fractions.push(f);
    }
  }
  fractions.sort((a, b) => a - b);
  const kept = fractions.filter(
    (f, k) => k === 0 || f - (fractions[k - 1] ?? 0) > EPSILON,
  );
  const at = (face: Edge, f: number) => stationAt(face, f * face.length).point;
  const pieces: Piece[] = [];
  for (let k = 1; k < kept.length; k++) {
    const a = kept[k - 1] as number;
    const b = kept[k] as number;
    pieces.push(
      piece(
        [at(right, a), at(right, b), at(left, b), at(left, a)],
        [
          tag("right"),
          tag(k === kept.length - 1 ? "far" : "inner"),
          tag("left"),
          tag("inner"),
        ],
      ),
    );
  }
  return pieces;
}

/** An edge of a piece, as the line through it: its inward normal, and how far within it the point lies. */
interface Side {
  edge: number;
  inward: Point;
  within: number;
}

/** A piece with its sides as the point sees them, worked out once for all the rays from the point. */
interface Seen {
  piece: Piece;
  sides: Side[];
}

function seenFrom(node: Point, piece: Piece): Seen {
  const { points } = piece;
  const sides: Side[] = [];
  for (const [edge, a] of points.entries()) {
    const ab = sub(points[(edge + 1) % points.length] as Point, a);
    const length = Math.hypot(ab[0], ab[1]);
    if (length < 1e-12) continue;
    const inward: Point = [-ab[1] / length, ab[0] / length];
    sides.push({ edge, inward, within: dot(inward, sub(node, a)) });
  }
  return { piece, sides };
}

/** Where a piece covers the ray from the point along `u`, and the edge through which it leaves. */
function cover(
  sides: Side[],
  u: Point,
): { lo: number; hi: number; edge: number } | undefined {
  let lo = 0;
  let hi = Number.POSITIVE_INFINITY;
  let edge = -1;
  for (const { edge: e, inward, within } of sides) {
    const s = dot(inward, u);
    if (Math.abs(s) < 1e-12) {
      if (within < -EPSILON) return undefined;
      continue;
    }
    const t = -within / s;
    if (s > 0) lo = Math.max(lo, t);
    else if (t < hi) {
      hi = t;
      edge = e;
    }
  }
  if (edge < 0 || lo > hi + EPSILON) return undefined;
  return { lo, hi, edge };
}

/** The piece and edge at the outer end of what the pieces cover along a ray from the point. */
function outermost(
  pieces: Seen[],
  angle: number,
): { piece: Piece; edge: number } | undefined {
  const u = ray(angle);
  const spans: { lo: number; hi: number; edge: number; piece: Piece }[] = [];
  for (const { piece, sides } of pieces) {
    const c = cover(sides, u);
    if (c !== undefined) spans.push({ ...c, piece });
  }
  let reach = 0;
  let best: { piece: Piece; edge: number } | undefined;
  let grew = true;
  while (grew) {
    grew = false;
    for (const s of spans) {
      if (s.lo <= reach + 1e-7 && s.hi > reach + 1e-12) {
        reach = s.hi;
        best = { piece: s.piece, edge: s.edge };
        grew = true;
      }
    }
  }
  return best;
}

/** Where the ray from the point at an angle crosses the line through an edge. */
function onRay(node: Point, angle: number, a: Point, b: Point): Point {
  const u = ray(angle);
  const ab = sub(b, a);
  const across = cross(u, ab);
  if (Math.abs(across) < 1e-15) return node;
  return add(node, scale(u, cross(sub(a, node), ab) / across));
}

/** The point where two segments cross, if they do. */
function crossing(a: Point, b: Point, c: Point, d: Point): Point | undefined {
  const ab = sub(b, a);
  const cd = sub(d, c);
  const across = cross(ab, cd);
  if (Math.abs(across) < 1e-15) return undefined;
  const ac = sub(c, a);
  const s = cross(ac, cd) / across;
  const t = cross(ac, ab) / across;
  if (s < 0 || s > 1 || t < 0 || t > 1) return undefined;
  return add(a, scale(ab, s));
}

/** The angles about the point at which what covers the ground round it can change. */
function eventAngles(pieces: Piece[], node: Point): number[] {
  const angles: number[] = [];
  // Only the outer edges of pieces bound what they cover, so only those need be crossed.
  const edges: [Point, Point, number][] = [];
  for (const [k, p] of pieces.entries()) {
    for (const [e, a] of p.points.entries()) {
      if (distance(a, node) > EPSILON) angles.push(angleOf(node, a));
      if (p.tags[e]?.kind === "inner") continue;
      edges.push([a, p.points[(e + 1) % p.points.length] as Point, k]);
    }
  }
  for (let x = 0; x < edges.length; x++) {
    const [a, b, pa] = edges[x] as [Point, Point, number];
    for (let y = x + 1; y < edges.length; y++) {
      const [c, d, pb] = edges[y] as [Point, Point, number];
      if (pa === pb) continue;
      const meet = crossing(a, b, c, d);
      if (meet !== undefined && distance(meet, node) > EPSILON) {
        angles.push(angleOf(node, meet));
      }
    }
  }
  return angles;
}

/** A stretch of the outer edge of what covers a sector, between two angles. */
interface Run {
  start: Point;
  end: Point;
  tag?: Tag;
}

/** The outer edge of what the pieces cover between two angles, anticlockwise. */
function runs(
  pieces: Seen[],
  node: Point,
  events: number[],
  from: number,
  width: number,
): Run[] {
  const within = events
    .map((a) => turned(a - from))
    .filter((a) => a > 1e-10 && a < width - 1e-10);
  const cuts = [0, ...within.sort((a, b) => a - b), width].filter(
    (a, k, all) => k === 0 || a - (all[k - 1] ?? 0) > 1e-10,
  );
  const result: Run[] = [];
  for (let k = 1; k < cuts.length; k++) {
    const a = from + (cuts[k - 1] as number);
    const b = from + (cuts[k] as number);
    const best = outermost(pieces, (a + b) / 2);
    if (best === undefined) {
      result.push({ start: node, end: node });
      continue;
    }
    const { points } = best.piece;
    const p = points[best.edge] as Point;
    const q = points[(best.edge + 1) % points.length] as Point;
    result.push({
      start: onRay(node, a, p, q),
      end: onRay(node, b, p, q),
      tag: best.piece.tags[best.edge] as Tag,
    });
  }
  return result;
}

function isOf(run: Run | undefined, owner: number, kind: Kind): boolean {
  return run?.tag?.owner === owner && run.tag.kind === kind;
}

/** The cut of a face at a corner, which lies on the face or on its line behind the point. */
function cutAt(face: Edge, tangent: Point, p: Point, covered: number): FaceCut {
  if (dot(sub(p, face.start), tangent) < -EPSILON) {
    return { corner: -distance(face.start, p), point: p, face: 0, covered };
  }
  const at = alongFace(face, p);
  return { corner: at, point: p, face: at, covered };
}

/** Points with any that repeat the one before, or lie straight between their neighbours, left out. */
function tidied(points: Point[], keep: Point): Point[] {
  const distinct = points.filter(
    (p, k) => k === 0 || distance(p, points[k - 1] as Point) > EPSILON,
  );
  return distinct.filter((p, k) => {
    if (k === 0 || k === distinct.length - 1 || p === keep) return true;
    const a = distinct[k - 1] as Point;
    const c = distinct[k + 1] as Point;
    const ab = sub(p, a);
    const bc = sub(c, p);
    return (
      Math.abs(cross(ab, bc)) > 1e-9 * Math.hypot(...ab) * Math.hypot(...bc) ||
      dot(ab, bc) < 0
    );
  });
}

/**
 * The ends of the walls leaving a point, in anticlockwise order, given the joins of the gaps
 * between them: the gap after each wall in turn.
 */
export function sectorEnds(faces: EndFaces[], joins: Join[]): EndCut[] {
  const n = faces.length;
  const node = (faces[0] as EndFaces).node;
  const meets = joins.map((j) => j.meet);
  const size = Math.max(
    ...faces.map((f) => 2 * f.half),
    ...meets.map((m) => (m === undefined ? 0 : distance(m, node))),
  );
  const reach = 4 * size + 1;
  const pieces: Piece[] = [];
  for (const [k, f] of faces.entries()) {
    const marks = [meets[k], meets[(k - 1 + n) % n]].filter(
      (m): m is Point => m !== undefined,
    );
    pieces.push(...stripPieces(f, k, reach, marks));
  }
  for (const [k, j] of joins.entries()) {
    if (j.runBack === undefined) continue;
    const inner: Tag = { owner: -1, kind: "inner" };
    const face: Tag =
      j.runBack.wall === "i"
        ? { owner: k, kind: "left" }
        : { owner: (k + 1) % n, kind: "right" };
    pieces.push(
      piece(j.runBack.points, [inner, { owner: -1, kind: "cut" }, face, inner]),
    );
  }
  const events = eventAngles(pieces, node);
  const seen = pieces.map((p) => seenFrom(node, p));
  const direction = (f: EndFaces) => Math.atan2(f.tangent[1], f.tangent[0]);
  const boundsOf = (dividers: (Point | undefined)[]) =>
    faces.map((f, k) => {
      const before = dividers[(k - 1 + n) % n];
      const after = dividers[k];
      const from =
        before === undefined
          ? direction(f) - Math.PI / 2
          : angleOf(node, before);
      const to =
        after === undefined ? direction(f) + Math.PI / 2 : angleOf(node, after);
      const width = turned(to - from);
      // Where the walls either side overlap this one and their dividers cross, the sector between
      // them turns the long way round, away from the wall: the wall then has no sector.
      const crossed =
        before !== undefined &&
        after !== undefined &&
        width > Math.PI &&
        turned(direction(f) - from) > width;
      return { from, width, crossed };
    });
  // The walls either side of a wall with no sector are divided where their own faces cross.
  const dividers = [...meets];
  for (const [k, b] of boundsOf(meets).entries()) {
    if (!b.crossed) continue;
    const i = faces[(k - 1 + n) % n] as EndFaces;
    const j = faces[(k + 1) % n] as EndFaces;
    const [c] = meetings(i.left, j.right).sort(
      (p, q) => distance(p, node) - distance(q, node),
    );
    if (c === undefined) continue;
    dividers[(k - 1 + n) % n] = c;
    dividers[k] = c;
  }
  const bounds = boundsOf(dividers).map((b, k) => ({
    ...b,
    crossed: b.crossed || (dividers[k] !== meets[k] && b.width < EPSILON),
  }));
  const outlines = bounds.map((b) =>
    b.crossed ? [] : runs(seen, node, events, b.from, b.width),
  );
  return faces.map((f, k) => {
    const list = outlines[k] as Run[];
    const { from, width, crossed } = bounds[k] as (typeof bounds)[number];
    if (crossed) {
      // The wall ends square at the point, and the walls either side take everything round it.
      const along: Point = [Math.cos(direction(f)), Math.sin(direction(f))];
      return {
        left: cutAt(f.left, f.tangent, f.left.start, 0),
        right: cutAt(f.right, f.tangent, f.right.start, 0),
        sector: [along, along],
      };
    }
    const after = joins[k] as Join;
    const before = joins[(k - 1 + n) % n] as Join;
    // The middle of the end's outer edge: where it runs along the wall's far edge, or, where the
    // strip curves out of its sector first, where it turns from one face to the other.
    let middle = list.findIndex((r) => isOf(r, k, "far"));
    if (middle < 0) middle = list.findIndex((r) => isOf(r, k, "left"));
    if (middle < 0) middle = list.length - 1;
    let right = middle;
    while (right > 0 && isOf(list[right - 1], k, "right")) right--;
    let left = middle;
    while (left < list.length - 1 && isOf(list[left + 1], k, "far")) left++;
    while (left < list.length - 1 && isOf(list[left + 1], k, "left")) left++;
    const leftCorner = (list[left] as Run).end;
    const rightCorner = (list[right] as Run).start;
    const leftReach = distance((list[list.length - 1] as Run).end, node);
    const rightReach = distance((list[0] as Run).start, node);
    const nextList = outlines[(k + 1) % n] as Run[];
    const lastList = outlines[(k - 1 + n) % n] as Run[];
    const leftCovered =
      after.meet === undefined
        ? after.i.covered
        : Math.min(
            leftReach,
            nextList[0] === undefined
              ? leftReach
              : distance(nextList[0].start, node),
          );
    const rightCovered =
      before.meet === undefined
        ? before.j.covered
        : Math.min(
            rightReach,
            lastList.length === 0
              ? rightReach
              : distance((lastList[lastList.length - 1] as Run).end, node),
          );
    const between = [
      leftCorner,
      ...list.slice(left + 1).flatMap((r) => [r.start, r.end]),
      node,
      ...list.slice(0, right).flatMap((r) => [r.start, r.end]),
      rightCorner,
    ];
    const cut: EndCut = {
      left: cutAt(f.left, f.tangent, leftCorner, leftCovered),
      right: cutAt(f.right, f.tangent, rightCorner, rightCovered),
      sector: [
        [Math.cos(from), Math.sin(from)],
        [Math.cos(from + width), Math.sin(from + width)],
      ],
    };
    const via = tidied(between, node).slice(1, -1);
    if (!(via.length === 1 && via[0] === node)) cut.via = via;
    return cut;
  });
}
