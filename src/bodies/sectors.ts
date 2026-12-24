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

import { cornerAt, type Edge, stationAt } from "../model/edges.ts";
import { distanceAlong } from "../model/region.ts";
import { meetings } from "../model/shape.ts";
import { TOLERANCE } from "../model/tolerance.ts";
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

/** The ground round a point between two rays from it. */
export interface WallSector {
  /** The point the rays leave from, which can lie beside the wall's own end. */
  at: Point;
  /** The direction of the clockwise ray. */
  from: Point;
  /** The direction of the anticlockwise ray. */
  to: Point;
}

/** How a wall's end cuts its faces, and the points it passes through between its corners. */
export interface EndCut {
  left: FaceCut;
  right: FaceCut;
  /**
   * The points the end passes through from its left corner to its right, outward from the point.
   * Absent, the wall ends square at its own end.
   */
  via?: Point[];
  sector: WallSector;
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

/** The corners a wall's strip starts from. */
interface StripStart {
  left: Point;
  right: Point;
}

/**
 * The corners the strip of wall `k` starts from: those of its square end, except where the faces
 * step out from the end of the wall beside it to a corner ahead of its own, and it starts there.
 */
function stripStart(faces: EndFaces[], joins: Join[], k: number): StripStart {
  const n = faces.length;
  const { left, right } = faces[k] as EndFaces;
  const corner = (join: Join, cut: FaceCut, beside: number, own: Point) => {
    const { step, meet } = join;
    if (step === undefined || meet === undefined || cut.corner <= 0) return own;
    const { half } = faces[beside] as EndFaces;
    return distance(step, meet) > Math.abs(half) + EPSILON ? meet : own;
  };
  const after = joins[k] as Join;
  const before = joins[(k - 1 + n) % n] as Join;
  return {
    left: corner(after, after.i, (k + 1) % n, left.start),
    right: corner(before, before.j, (k - 1 + n) % n, right.start),
  };
}

/** The strip of a wall leaving the point, out to `reach` along it, as convex pieces. */
function stripPieces(
  faces: EndFaces,
  start: StripStart,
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
          start.right,
          add(right.start, along),
          add(left.start, along),
          start.left,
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
  // The first cut past the corners the strip starts from lies clear of both.
  const past = Math.max(
    alongFace(left, start.left) / left.length,
    alongFace(right, start.right) / right.length,
  );
  const kept = fractions.filter(
    (f, k) =>
      k === 0 ||
      (f > past + 1e-6 / longest && f - (fractions[k - 1] ?? 0) > EPSILON),
  );
  const at = (face: Edge, f: number) => {
    if (f === 0) return face === left ? start.left : start.right;
    return stationAt(face, f * face.length).point;
  };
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
  /**
   * The angle about the point of the middle of the ground the piece spans, and how far that ground
   * reaches either side of it. Absent where the point lies in the piece or beside it.
   */
  spans?: { middle: number; half: number };
}

/** The margin about a piece's angles, in radians, that keeps rays along its corners. */
const GRAZING = 1e-4;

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
  if (sides.every(({ within }) => within > -1e-6)) return { piece, sides };
  // The point lies off a convex piece, which then spans less than half a turn about it.
  const first = angleOf(node, points[0] as Point);
  const angles = points.map(
    (p) => turned(angleOf(node, p) - first + Math.PI) - Math.PI,
  );
  const least = Math.min(...angles);
  const most = Math.max(...angles);
  const spans = {
    middle: first + (least + most) / 2,
    half: (most - least) / 2,
  };
  return { piece, sides, spans };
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
  for (const { piece, sides, spans: about } of pieces) {
    if (
      about !== undefined &&
      Math.abs(turned(angle - about.middle + Math.PI) - Math.PI) >
        about.half + GRAZING
    ) {
      continue;
    }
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
  // Only the outer edges of pieces bound what they cover, so only those need be crossed. Taken from
  // the least x up, an edge meets none that starts beyond its greatest.
  const edges: { a: Point; b: Point; piece: number; low: number }[] = [];
  for (const [k, p] of pieces.entries()) {
    for (const [e, a] of p.points.entries()) {
      if (distance(a, node) > EPSILON) angles.push(angleOf(node, a));
      if (p.tags[e]?.kind === "inner") continue;
      const b = p.points[(e + 1) % p.points.length] as Point;
      edges.push({ a, b, piece: k, low: Math.min(a[0], b[0]) });
    }
  }
  edges.sort((e, f) => e.low - f.low);
  for (const [x, { a, b, piece: of }] of edges.entries()) {
    const high = Math.max(a[0], b[0]) + EPSILON;
    for (let y = x + 1; y < edges.length; y++) {
      const other = edges[y] as (typeof edges)[number];
      if (other.low > high) break;
      if (other.piece === of) continue;
      const meet = crossing(a, b, other.a, other.b);
      if (meet !== undefined && distance(meet, node) > EPSILON) {
        angles.push(angleOf(node, meet));
      }
    }
  }
  return angles;
}

/** The ground round the point that a wall's end takes: `width` radians, anticlockwise from `from`. */
interface Sector {
  from: number;
  width: number;
}

/** The least width of a sector, in radians. */
const SLIVER = 1e-9;

/**
 * The sector of each wall, or nothing for a wall the walls either side of it cover wholly.
 *
 * Each gap's divider is placed by its angles from the directions of the walls either side of it,
 * which add up to the gap between them, so the sectors and the gaps whose faces open make one whole
 * turn. A wall whose divider on its left lies on or to the right of the one on its right has no
 * sector. The walls either side of it are then next to each other, and are divided where their own
 * faces cross.
 */
function sectorsOf(
  faces: EndFaces[],
  joins: Join[],
  node: Point,
): (Sector | undefined)[] {
  const n = faces.length;
  const quarter = Math.PI / 2;
  const directions = faces.map(({ tangent }) =>
    Math.atan2(tangent[1], tangent[0]),
  );
  /** The angle about the point of each gap's divider. */
  const dividers = joins.map(({ meet }) =>
    meet === undefined ? undefined : angleOf(node, meet),
  );
  /** How far an angle lies to the left of a wall's direction. A divider is never far to the right. */
  const leftOf = (k: number, angle: number) =>
    turned(angle - (directions[k] as number) + quarter) - quarter;
  /** For each wall, the wall next to it on each side, leaving out those with no sector. */
  const following = faces.map((_, k) => (k + 1) % n);
  const preceding = faces.map((_, k) => (k - 1 + n) % n);
  const gaps = faces.map((f, k) => {
    const { tangent } = faces[(k + 1) % n] as EndFaces;
    const turn = cross(f.tangent, tangent);
    if (Math.abs(turn) < 1e-9 && dot(f.tangent, tangent) > 0) return 0;
    return turned(Math.atan2(turn, dot(f.tangent, tangent)));
  });
  /** How far each wall's sector reaches to the left and to the right of its direction. */
  const lefts = dividers.map((angle, k) =>
    angle === undefined ? quarter : leftOf(k, angle),
  );
  const rights = faces.map((_, k) => {
    const before = (k - 1 + n) % n;
    return dividers[before] === undefined
      ? quarter
      : (gaps[before] as number) - (lefts[before] as number);
  });
  const widthOf = (k: number) => (lefts[k] as number) + (rights[k] as number);
  const kept = new Set(faces.keys());
  for (;;) {
    const covered = [...kept].find((k) => widthOf(k) < SLIVER);
    if (covered === undefined) break;
    kept.delete(covered);
    const i = preceding[covered] as number;
    const j = following[covered] as number;
    following[i] = j;
    preceding[j] = i;
    const gap = (gaps[i] as number) + (gaps[covered] as number);
    gaps[i] = gap;
    // Where the covered wall has less than no ground, its dividers would give some out twice, and the
    // wall before it gives that up. With no divider before it, a wall has no less than none.
    const [before, after] = [dividers[i], dividers[covered]];
    dividers[i] = undefined;
    if (before === undefined) continue;
    lefts[i] = (lefts[i] as number) + widthOf(covered);
    if (after === undefined || i === j) continue;
    dividers[i] = after;
    const { left } = faces[i] as EndFaces;
    const [crossing] = meetings(left, (faces[j] as EndFaces).right).sort(
      (p, q) => distance(p, node) - distance(q, node),
    );
    if (crossing === undefined) continue;
    const angle = angleOf(node, crossing);
    dividers[i] = angle;
    lefts[i] = leftOf(i, angle);
    rights[j] = gap - (lefts[i] as number);
  }
  return faces.map((_, k) => {
    if (!kept.has(k)) return undefined;
    // A divider's own angle is the exact one, on both sides of it.
    const direction = directions[k] as number;
    const from =
      dividers[preceding[k] as number] ?? direction - (rights[k] as number);
    const to = dividers[k] ?? direction + (lefts[k] as number);
    return { from, width: turned(to - from) };
  });
}

/** A stretch of the outer edge of what covers a sector, between two angles. */
interface Run {
  start: Point;
  end: Point;
  tag?: Tag;
}

/** The outer edge of what the pieces cover across a sector, anticlockwise. */
function runs(
  pieces: Seen[],
  node: Point,
  events: number[],
  { from, width }: Sector,
): [Run, ...Run[]] {
  const within = events
    .map((a) => turned(a - from))
    .filter((a) => a > 1e-10 && a < width - 1e-10);
  const cuts = [0, ...within.sort((a, b) => a - b), width].filter(
    (a, k, all) => k === 0 || a - (all[k - 1] ?? 0) > 1e-10,
  );
  const between = (start: number, end: number): Run => {
    const a = from + start;
    const b = from + end;
    const best = outermost(pieces, (a + b) / 2);
    if (best === undefined) return { start: node, end: node };
    const { points } = best.piece;
    const p = points[best.edge] as Point;
    const q = points[(best.edge + 1) % points.length] as Point;
    return {
      start: onRay(node, a, p, q),
      end: onRay(node, b, p, q),
      tag: best.piece.tags[best.edge] as Tag,
    };
  };
  const [first = width, ...rest] = cuts.slice(1);
  return [
    between(0, first),
    ...rest.map((cut, k) => between(cuts[k + 1] as number, cut)),
  ];
}

function isOf(run: Run | undefined, owner: number, kind: Kind): boolean {
  return run?.tag?.owner === owner && run.tag.kind === kind;
}

/**
 * Whether runs of other walls' ground barely go past a curved face, so that the face runs on past
 * them. A room's clear interior may overlap a wall by a corner up to twice the tolerance deep, as
 * the middles of the corner's edges are then within the tolerance of the face (`placePieces`).
 */
function hugs(face: Edge, own: number, runs: Run[]): boolean {
  const near = (p: Point) =>
    distance(p, stationAt(face, alongFace(face, p)).point) <= 2 * TOLERANCE;
  return (
    face.shape === "arc" &&
    runs.every(
      ({ start, end, tag }) =>
        tag !== undefined &&
        tag.owner >= 0 &&
        tag.owner !== own &&
        near(start) &&
        near(end),
    )
  );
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
  // The walls' own ends can lie apart, as points within the tolerance of each other are joined into
  // one, directly or through others. So one end stands for all: the end the faces step along, where
  // they do, since the divider there is square to it.
  const node = joins.find((j) => j.step)?.step ?? (faces[0] as EndFaces).node;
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
    const start = stripStart(faces, joins, k);
    pieces.push(...stripPieces(f, start, k, reach, marks));
    // The ground between the point and a wall whose own end lies off it counts as the wall's.
    if (distance(f.node, node) > EPSILON) {
      const inner: Tag = { owner: k, kind: "inner" };
      pieces.push(
        piece([node, start.right, start.left], [inner, inner, inner]),
      );
    }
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
  const sectors = sectorsOf(faces, joins, node);
  const outlines = sectors.map((s) =>
    s === undefined ? undefined : runs(seen, node, events, s),
  );
  const reachOf = (p: Point | undefined) =>
    p === undefined ? Number.POSITIVE_INFINITY : distance(p, node);
  const ends = faces.map((f, k): EndCut => {
    const list = outlines[k];
    const sector = sectors[k];
    if (list === undefined || sector === undefined) {
      // The wall ends square at the point, and the walls either side take everything round it.
      return {
        left: cutAt(f.left, f.tangent, f.left.start, 0),
        right: cutAt(f.right, f.tangent, f.right.start, 0),
        sector: { at: node, from: f.tangent, to: f.tangent },
      };
    }
    const { from, width } = sector;
    const after = joins[k] as Join;
    const before = joins[(k - 1 + n) % n] as Join;
    // The middle of the end's outer edge: where it runs along the wall's far edge, or, where the
    // strip curves out of its sector first, where it turns from one face to the other.
    let middle = list.findIndex((r) => isOf(r, k, "far"));
    if (middle < 0) middle = list.findIndex((r) => isOf(r, k, "left"));
    if (middle < 0) middle = list.length - 1;
    let left = middle;
    while (left < list.length - 1 && isOf(list[left + 1], k, "far")) left++;
    /** The last run on a face from one of the runs, past corners that barely reach through it. */
    const alongRuns = (from: number, step: 1 | -1, kind: "left" | "right") => {
      let at = from;
      for (let m = at + step; m >= 0 && m < list.length; m += step) {
        if (!isOf(list[m], k, kind)) continue;
        const between = list.slice(Math.min(at, m) + 1, Math.max(at, m));
        if (between.length > 0 && !hugs(f[kind], k, between)) break;
        at = m;
      }
      return at;
    };
    const right = alongRuns(middle, -1, "right");
    left = alongRuns(left, 1, "left");
    const leftCorner = (list[left] as Run).end;
    const rightCorner = (list[right] as Run).start;
    const leftReach = distance((list[list.length - 1] as Run).end, node);
    const rightReach = distance(list[0].start, node);
    const nextStart = outlines[(k + 1) % n]?.[0].start;
    const lastEnd = outlines[(k - 1 + n) % n]?.at(-1)?.end;
    const leftCovered =
      after.meet === undefined
        ? after.i.covered
        : Math.min(leftReach, reachOf(nextStart));
    const rightCovered =
      before.meet === undefined
        ? before.j.covered
        : Math.min(rightReach, reachOf(lastEnd));
    const between = [
      leftCorner,
      ...list.slice(left + 1).flatMap((r) => [r.start, r.end]),
      node,
      ...list.slice(0, right).flatMap((r) => [r.start, r.end]),
      rightCorner,
    ];
    return {
      left: cutAt(f.left, f.tangent, leftCorner, leftCovered),
      right: cutAt(f.right, f.tangent, rightCorner, rightCovered),
      via: tidied(between, node).slice(1, -1),
      sector: {
        at: node,
        from: [Math.cos(from), Math.sin(from)],
        to: [Math.cos(from + width), Math.sin(from + width)],
      },
    };
  });
  // The walls either side of a gap take the corners its join gives, so that they and the rooms
  // beside them, which are bounded by the same joins, agree exactly.
  for (const [k, { i, j }] of joins.entries()) {
    const { left } = ends[k] as EndCut;
    const { right } = ends[(k + 1) % n] as EndCut;
    for (const [end, { point }] of [
      [left, i],
      [right, j],
    ] as const)
      if (end.point) end.point = cornerAt(end.point, point);
  }
  return ends;
}
