/**
 * The bodies of the walls and the junctions where they meet. Building.md applies the junction rule
 * at each height to the walls that stand there, so each node is cut into ranges of heights
 * through which the same bodies reach it, and the rule is applied to each range.
 *
 * A straight wall runs on through each node where a straight stretch carries it on in the same
 * direction with a body of the same thickness, and the junction at each end of the run takes its
 * whole length. Ground a straight wall's end takes in outside its own strip, where a thicker
 * wall's square end reaches past its far face, goes to the wall whose strip holds it, so each end
 * lies within its run's strip. Where an end reaches past the stretch it starts on, the bodies along
 * the run are cut so that they share it.
 */

import {
  type Edge,
  offsetEdge,
  reversed,
  segment,
  stationAt,
} from "../model/edges.ts";
import { distanceTo } from "../model/region.ts";
import { coincide, TOLERANCE } from "../model/tolerance.ts";
import { add, cross, dot, type Point, scale, sub } from "../model/vector.ts";
import { thicknessOf } from "../walls/extensions.ts";
import { constructionAt } from "../walls/construction.ts";
import { heightAt } from "../walls/profiles.ts";
import type { Band, NodeEnd, Stretch, Walls } from "../walls/types.ts";
import { type EndFaces, type FaceCut, type Join, join } from "./join.ts";
import { type EndCut, sectorEnds } from "./sectors.ts";
import type {
  Body,
  BodyCut,
  BodyExtra,
  BodyEnd,
  EndShape,
  FaceEnd,
  Fill,
} from "./types.ts";

/** A body reaching a node: one end of its stretch, through the heights its band has there. */
export interface Reach {
  body: number;
  /** Whether the body's stretch starts at the node, rather than ending there. */
  outgoing: boolean;
  base: number;
  top: number;
  /** The faces, moved on along the wall's run where it continues straight past its stretch. */
  faces: EndFaces;
  /** The length of the body's own stretch. */
  length: number;
  /** The bodies the run continues into past the far end of the stretch. */
  run: Continuation[];
}

/** A range of heights at a node through which the same bodies reach it, in anticlockwise order. */
export interface NodeSlice {
  node: number;
  base: number;
  top: number;
  reaches: Reach[];
  joins: Join[];
  ends: EndCut[];
}

/** The construction of what stands in a band: an arcade with no wall is masonry. */
function constructionOf(band: Band): string {
  const { stands } = band;
  if (stands.is === "wall") return stands.wall.construction;
  if (stands.is === "arcade")
    return stands.arcade.wall?.construction ?? "masonry";
  return "masonry";
}

/** The body of each band of each stretch on which a wall or an arcade stands, with no ends yet. */
export function bodiesOf(walls: Walls): Body[] {
  const bodies: Body[] = [];
  for (const [s, stretch] of walls.stretches.entries()) {
    for (const [b, band] of stretch.bands.entries()) {
      if (band.stands.is === "open") continue;
      const thickness = thicknessOf(band);
      const body: Body = {
        stretch: s,
        band: b,
        name: band.stands.name,
        is: band.stands.is,
        derived: !(
          band.stands.is === "wall" && band.stands.source.by === "free-wall"
        ),
        construction: constructionOf(band),
        thickness,
        base: band.base,
        left: offsetEdge(stretch.edge, thickness / 2),
        right: offsetEdge(stretch.edge, -thickness / 2),
        start: [],
        end: [],
      };
      if (band.stands.is === "wall" && band.stands.bands !== undefined) {
        body.bands = band.stands.bands;
      }
      if (band.top !== undefined) body.top = band.top;
      bodies.push(body);
    }
  }
  return bodies;
}

/** A body's end at one of its stretch's nodes, with its faces directed away from the node. */
function reachOf(
  body: Body,
  stretch: Stretch,
  outgoing: boolean,
): Omit<Reach, "length" | "run"> {
  const at = outgoing ? 0 : stretch.edge.length;
  const { base, top } = bodyHeightsAt(body, at);
  const { point, tangent } = stationAt(stretch.edge, at);
  const faces: EndFaces = outgoing
    ? {
        node: point,
        tangent,
        half: body.thickness / 2,
        left: body.left,
        right: body.right,
      }
    : {
        node: point,
        tangent: scale(tangent, -1),
        half: body.thickness / 2,
        left: reversed(body.right),
        right: reversed(body.left),
      };
  return { body: -1, outgoing, base, top, faces };
}

/** The vertical span of a wall body at a centreline station. */
export function bodyHeightsAt(
  body: Body,
  at: number,
): { base: number; top: number } {
  return {
    base: heightAt(body.base, at),
    top:
      body.top === undefined
        ? Number.POSITIVE_INFINITY
        : heightAt(body.top, at),
  };
}

/** A body that a straight wall's run continues into, and how far from the node its stretch starts. */
interface Continuation {
  body: number;
  offset: number;
}

/**
 * How far a straight wall runs on from a node, and the bodies it continues into past the far end
 * of its own stretch: straight on through each node where a straight stretch carries on in the
 * same direction with a body of the same thickness standing at least as low and as high there.
 */
function runFrom(
  walls: Walls,
  bodies: Body[],
  byStretch: Map<number, number[]>,
  index: number,
  outgoing: boolean,
): { length: number; next: Continuation[] } {
  let body = bodies[index] as Body;
  let stretch = walls.stretches[body.stretch] as Stretch;
  let length = stretch.edge.length;
  const next: Continuation[] = [];
  if (stretch.edge.shape !== "segment") return { length, next };
  const { tangent } = stationAt(stretch.edge, 0);
  const direction = outgoing ? tangent : scale(tangent, -1);
  let forward = outgoing;
  const seen = new Set([body.stretch]);
  for (;;) {
    const at = forward ? stretch.edge.length : 0;
    const { base, top } = bodyHeightsAt(body, at);
    const far = forward ? stretch.end : stretch.start;
    let found: { index: number; end: NodeEnd } | undefined;
    for (const end of walls.adjacency[far] ?? []) {
      const next = walls.stretches[end.stretch] as Stretch;
      if (seen.has(end.stretch) || next.edge.shape !== "segment") continue;
      if (dot(end.tangent, direction) < 1 - 1e-9) continue;
      const on = end.outgoing ? 0 : next.edge.length;
      const match = (byStretch.get(end.stretch) ?? []).find((k) => {
        const other = bodies[k] as Body;
        const span = bodyHeightsAt(other, on);
        return (
          Math.abs(other.thickness - body.thickness) <= TOLERANCE &&
          span.base <= base + TOLERANCE &&
          span.top >= top - TOLERANCE
        );
      });
      if (match !== undefined) {
        found = { index: match, end };
        break;
      }
    }
    if (found === undefined) return { length, next };
    body = bodies[found.index] as Body;
    stretch = walls.stretches[body.stretch] as Stretch;
    seen.add(body.stretch);
    next.push({ body: found.index, offset: length });
    length += stretch.edge.length;
    forward = found.end.outgoing;
  }
}

/** Faces moved on along a straight run to `length` from the point. */
function runFaces(faces: EndFaces, length: number): EndFaces {
  const on = (face: Edge) =>
    segment(face.start, add(face.start, scale(faces.tangent, length)));
  return { ...faces, left: on(faces.left), right: on(faces.right) };
}
/** Distinct heights in order, each more than the tolerance above the one before. */
function breaks(heights: number[]): number[] {
  const sorted = [...heights].sort((a, b) => a - b);
  const kept: number[] = [];
  for (const z of sorted) {
    const last = kept[kept.length - 1];
    if (last === undefined || z - last > TOLERANCE) kept.push(z);
  }
  return kept;
}

/**
 * Cuts each node into ranges of heights through which the same bodies reach it, applies the
 * junction rule in each, and sets each body's ends and the fills from the result.
 */
export function joinBodies(
  walls: Walls,
  bodies: Body[],
): {
  slices: NodeSlice[];
  fills: JoinedFill[];
} {
  const byStretch = new Map<number, number[]>();
  for (const [index, body] of bodies.entries()) {
    const list = byStretch.get(body.stretch) ?? [];
    list.push(index);
    byStretch.set(body.stretch, list);
  }
  const slices: NodeSlice[] = [];
  const fills: JoinedFill[] = [];
  for (const [node, ends] of walls.adjacency.entries()) {
    const reaches: Reach[] = [];
    for (const end of ends) {
      const stretch = walls.stretches[end.stretch] as Stretch;
      for (const index of byStretch.get(end.stretch) ?? []) {
        const reach = reachOf(bodies[index] as Body, stretch, end.outgoing);
        if (reach.top - reach.base <= TOLERANCE) continue;
        const run = runFrom(walls, bodies, byStretch, index, end.outgoing);
        reaches.push({
          ...reach,
          body: index,
          length: stretch.edge.length,
          run: run.next,
          faces:
            run.next.length > 0
              ? runFaces(reach.faces, run.length)
              : reach.faces,
        });
      }
    }
    const heights = breaks(reaches.flatMap((r) => [r.base, r.top]));
    let previous: NodeSlice | undefined;
    for (let k = 1; k < heights.length; k++) {
      const base = heights[k - 1] as number;
      const top = heights[k] as number;
      const here = reaches.filter(
        (r) => r.base <= base + TOLERANCE && r.top >= top - TOLERANCE,
      );
      if (here.length === 0) {
        previous = undefined;
        continue;
      }
      if (previous !== undefined && sameReaches(previous.reaches, here)) {
        previous.top = top;
        continue;
      }
      previous = { node, base, top, reaches: here, ...junctionAt(here) };
      slices.push(previous);
    }
  }
  for (const slice of slices) {
    handOver(slice, bodies);
    setEnds(slice, bodies);
    shareRuns(slice, bodies);
    fills.push(...fillsOf(slice, bodies));
  }
  for (const body of bodies) {
    body.start = mergeEnds(body.start);
    body.end = mergeEnds(body.end);
  }
  return { slices, fills };
}

function sameReaches(a: Reach[], b: Reach[]): boolean {
  return (
    a.length === b.length &&
    a.every((r, k) => r.body === b[k]?.body && r.outgoing === b[k]?.outgoing)
  );
}

/**
 * The junction at a node: the join of each gap round it, the gap after each reach in turn, and the
 * end of each reach, cut to its sector.
 */
function junctionAt(reaches: Reach[]): {
  joins: Join[];
  ends: EndCut[];
} {
  const n = reaches.length;
  if (n < 2) return { joins: [], ends: [] };
  const joins = reaches.map((r, k) =>
    join(r.faces, (reaches[(k + 1) % n] as Reach).faces),
  );
  return {
    joins,
    ends: sectorEnds(
      reaches.map((r) => r.faces),
      joins,
    ),
  };
}

/** A face end, from a cut measured along the face from the node's end. */
function faceEnd(face: Edge, cut: FaceCut, fromStart: boolean): FaceEnd {
  const turn = (d: number) => (fromStart ? d : face.length - d);
  const corner = turn(cut.corner);
  return {
    corner,
    point: cut.point ?? stationAt(face, corner).point,
    face: turn(cut.face),
    covered: cut.covered,
  };
}

/** A free end at a node: square across the body, with nothing against it. */
export function freeEnd(body: Body, outgoing: boolean): EndShape {
  const none: FaceCut = { corner: 0, face: 0, covered: 0 };
  return {
    left: faceEnd(body.left, none, outgoing),
    right: faceEnd(body.right, none, outgoing),
  };
}

/** The end of a body at a node, from how the end cuts its outward faces. */
export function endOf(body: Body, outgoing: boolean, cut: EndCut): EndShape {
  const end: EndShape = outgoing
    ? {
        left: faceEnd(body.left, cut.left, true),
        right: faceEnd(body.right, cut.right, true),
      }
    : {
        left: faceEnd(body.left, cut.right, false),
        right: faceEnd(body.right, cut.left, false),
      };
  if (cut.via !== undefined) end.via = cut.via;
  return end;
}

/** The end of the `k`th reach round a node, from the ends of the node's junction. */
function endAmong(
  reaches: Reach[],
  ends: EndCut[],
  k: number,
  body: Body,
): EndShape {
  const reach = reaches[k] as Reach;
  const cut = ends[k];
  return cut === undefined
    ? freeEnd(body, reach.outgoing)
    : endOf(body, reach.outgoing, cut);
}

/** Sets the end each body in a node's slice has there. */
function setEnds(slice: NodeSlice, bodies: Body[]): void {
  for (const [k, reach] of slice.reaches.entries()) {
    const body = bodies[reach.body] as Body;
    const end: BodyEnd = {
      base: slice.base,
      ...endAmong(slice.reaches, slice.ends, k, body),
    };
    if (Number.isFinite(slice.top)) end.top = slice.top;
    (reach.outgoing ? body.start : body.end).push(end);
  }
}

/**
 * Where a wall's run continues straight past the far end of its stretch and its end at a node
 * reaches past that, shares the end among the bodies along the run. The body on the stretch is
 * cut off square at the stretch's far end, and each body further along the run is cut to the
 * wall's sector at the node, which holds all of the end within the run's strip.
 */
function shareRuns(slice: NodeSlice, bodies: Body[]): void {
  for (const [k, reach] of slice.reaches.entries()) {
    const cut = slice.ends[k];
    if (cut === undefined || reach.run.length === 0) continue;
    const { node, tangent, left, right } = reach.faces;
    const pointOf = (face: Edge, c: FaceCut) =>
      c.point ?? stationAt(face, c.corner).point;
    const leftCorner = pointOf(left, cut.left);
    const rightCorner = pointOf(right, cut.right);
    const between = cut.via ?? [node];
    const along = (p: Point) => dot(sub(p, node), tangent);
    const reaching = [leftCorner, ...between, rightCorner].some(
      (p) => along(p) > reach.length + TOLERANCE,
    );
    if (!reaching) continue;
    const ranged = <T extends { top?: number }>(item: T): T => {
      if (Number.isFinite(slice.top)) item.top = slice.top;
      return item;
    };
    const cutBody = (index: number, cut: Omit<BodyCut, "base" | "top">) => {
      const body = bodies[index] as Body;
      body.cuts = [
        ...(body.cuts ?? []),
        ranged<BodyCut>({ base: slice.base, ...cut }),
      ];
    };
    const far = add(node, scale(tangent, reach.length));
    cutBody(reach.body, { at: far, away: tangent });
    // The sector is where the half-plane anticlockwise of its first ray meets, or, wider than a
    // half turn, joins, the half-plane clockwise of its second.
    const [from, to] = cut.sector;
    const first = { at: node, away: [from[1], -from[0]] as Point };
    const second = { at: node, away: [-to[1], to[0]] as Point };
    for (const { body } of reach.run) {
      if (cross(from, to) >= 0) {
        cutBody(body, first);
        cutBody(body, second);
      } else {
        cutBody(body, { ...first, or: second });
      }
    }
  }
}

/** Whether a direction from the point lies in a sector, given by the directions of its rays. */
function inSector([from, to]: [Point, Point], v: Point): boolean {
  const after = cross(from, v) >= 0;
  const before = cross(v, to) >= 0;
  return cross(from, to) >= 0 ? after && before : after || before;
}

/** Whether a point lies within a wall's strip at a node, between its faces. */
function inStrip(faces: EndFaces, p: Point): boolean {
  return (
    distanceTo(faces.left, p) + distanceTo(faces.right, p) <=
    2 * faces.half + 1e-4
  );
}

/**
 * Hands the ground a straight wall's end takes in ahead of its square end but outside its own
 * strip, as where a thicker wall's square end reaches past this wall's far face, to the wall at
 * the node whose strip holds it, and cuts the end back to its own strip there.
 */
function handOver(slice: NodeSlice, bodies: Body[]): void {
  for (const [k, reach] of slice.reaches.entries()) {
    const cut = slice.ends[k];
    const { node, tangent, left, right, half } = reach.faces;
    // An end that runs from its corners straight to the point keeps to its own strip.
    if (cut?.via === undefined || cut.via.length < 2) continue;
    if (left.shape !== "segment") continue;
    const pointOf = (face: Edge, c: FaceCut) =>
      c.point ?? stationAt(face, c.corner).point;
    const along = (p: Point) => dot(sub(p, node), tangent);
    const across: Point = [-tangent[1], tangent[0]];
    const offset = (p: Point) => dot(sub(p, node), across);
    // The body with this end, as one outline: its right face, its far end, its left face, and the
    // end back through the point.
    let outline = [
      pointOf(right, cut.right),
      right.end,
      left.end,
      pointOf(left, cut.left),
      ...cut.via,
    ];
    // An end that reaches past the far end of the run is left as it is: the walls overlap there.
    if (outline.some((p) => along(p) > left.length + TOLERANCE)) continue;
    const handed = { left: false, right: false };
    for (const side of [1, -1]) {
      const line = add(node, scale(across, side * half));
      // Points on the face line that lead to no ground off it are slivers along the face.
      const off = (p: Point) => Math.abs(dot(sub(p, line), across)) > 1e-9;
      const clipped = kept(outline, line, scale(across, -side));
      const outside = clipped.filter(
        (p, m) =>
          off(p) ||
          off(clipped[(m + 1) % clipped.length] as Point) ||
          off(clipped[(m - 1 + clipped.length) % clipped.length] as Point),
      );
      if (Math.abs(areaOf(outside)) <= TOLERANCE * TOLERANCE) continue;
      if (outside.some((p) => along(p) < -TOLERANCE)) continue;
      // The ground goes to a wall whose strip holds it, unless that wall's end already takes it in.
      // The test looks only at the middle of the ground, which lies in that wall's sector only where
      // the sectors of the two walls overlap, as where the dividers either side of a wall cross.
      const middle = scale(
        outside.reduce((s, p) => add(s, p), [0, 0] as Point),
        1 / outside.length,
      );
      const holding = slice.reaches.findIndex(
        (r, j) => j !== k && outside.every((p) => inStrip(r.faces, p)),
      );
      const holder = slice.reaches[holding];
      const sector = slice.ends[holding]?.sector;
      if (holder === undefined || sector === undefined) continue;
      if (inSector(sector, sub(middle, node))) continue;
      const body = bodies[holder.body] as Body;
      const extra: BodyExtra = {
        base: slice.base,
        outline: areaOf(outside) < 0 ? [...outside].reverse() : outside,
      };
      if (Number.isFinite(slice.top)) extra.top = slice.top;
      body.extras = [...(body.extras ?? []), extra];
      outline = kept(outline, line, scale(across, side));
      handed[side > 0 ? "left" : "right"] = true;
    }
    if (!handed.left && !handed.right) continue;
    // The end now runs from the last corner on the left face, after the left face's far end, to
    // the first on the right face, before the right face's far end.
    const n = outline.length;
    const at = (m: number) => outline[(m + n) % n] as Point;
    const onLine = (p: Point, side: number) =>
      Math.abs(offset(p) - side * half) < 1e-9;
    let first = outline.findIndex((p) => coincide(p, left.end));
    while (onLine(at(first + 1), 1) && !coincide(at(first + 1), right.end)) {
      first++;
    }
    let last = outline.findIndex((p) => coincide(p, right.end));
    if (last < first) last += n;
    while (onLine(at(last - 1), -1) && last - 1 > first) last--;
    const leftCorner = at(first);
    const rightCorner = at(last);
    const via: Point[] = [];
    for (let m = first + 1; m < last; m++) via.push(at(m));
    const moved = (c: FaceCut, p: Point): FaceCut => {
      const corner = along(p);
      return { ...c, corner, point: p, face: Math.max(c.face, corner) };
    };
    slice.ends[k] = {
      ...cut,
      left: handed.left ? moved(cut.left, leftCorner) : cut.left,
      right: handed.right ? moved(cut.right, rightCorner) : cut.right,
      via,
    };
  }
}

/** The part of a polygon where `dot(p - at, away) <= 0`. */
function kept(points: Point[], at: Point, away: Point): Point[] {
  const side = (p: Point) => dot(sub(p, at), away);
  const out: Point[] = [];
  for (const [k, p] of points.entries()) {
    const q = points[(k + 1) % points.length] as Point;
    const a = side(p);
    const b = side(q);
    if (a <= 0) out.push(p);
    if (a <= 0 !== b <= 0) out.push(add(p, scale(sub(q, p), a / (a - b))));
  }
  return out;
}

/** The signed area of a polygon, positive where it runs anticlockwise. */
function areaOf(points: Point[]): number {
  let area = 0;
  for (const [k, p] of points.entries()) {
    const q = points[(k + 1) % points.length] as Point;
    area += cross(p, q);
  }
  return area / 2;
}
/** A fill, with the stretches of the two walls it joins. */
export type JoinedFill = Fill & {
  stretches: [number, number];
  /** The two incident faces continued along the outside of the junction. */
  faces: [Edge, Edge];
  /** Changes of construction and ownership within this physical fill. */
  finishes: { from: number; construction: string; name: string }[];
};

/** The fills of a node's slice. */
function fillsOf(slice: NodeSlice, bodies: Body[]): JoinedFill[] {
  const fills: JoinedFill[] = [];
  const n = slice.reaches.length;
  for (const [k, j] of slice.joins.entries()) {
    if (j.fill === undefined) continue;
    const i = slice.reaches[k] as Reach;
    const jNext = slice.reaches[(k + 1) % n] as Reach;
    const a = bodies[i.body] as Body;
    const b = bodies[jNext.body] as Body;
    const changes = [...(a.bands ?? []), ...(b.bands ?? [])]
      .map((band) => band.from)
      .filter((z) => slice.base < z && z < slice.top);
    const finishAt = (from: number) => {
      const ca = constructionAt(a.construction, a.bands, from);
      const cb = constructionAt(b.construction, b.bands, from);
      const owner = ownerOf(a, b, ca, cb);
      return { from, construction: owner === a ? ca : cb, name: owner.name };
    };
    const { construction, name } = finishAt(slice.base);
    const finishes: JoinedFill["finishes"] = [];
    for (const z of [...new Set(changes)].sort((x, y) => x - y)) {
      const finish = finishAt(z);
      const previous = finishes.at(-1) ?? { construction, name };
      if (
        finish.construction !== previous.construction ||
        finish.name !== previous.name
      )
        finishes.push(finish);
    }
    const fill: JoinedFill = {
      stretches: [a.stretch, b.stretch],
      faces: [i.faces.left, jNext.faces.right],
      node: slice.node,
      base: slice.base,
      outline: j.fill,
      construction,
      name,
      finishes,
      walls: [a.name, b.name],
      derived: a.derived && b.derived,
    };
    if (Number.isFinite(slice.top)) fill.top = slice.top;
    fills.push(fill);
  }
  return fills;
}

/**
 * The wall whose construction a fill takes: the thicker, or between equals the one whose
 * construction sorts first, and between those the one whose name sorts first.
 */
function ownerOf(a: Body, b: Body, ca: string, cb: string): Body {
  if (Math.abs(a.thickness - b.thickness) > TOLERANCE) {
    return a.thickness > b.thickness ? a : b;
  }
  if (ca !== cb) return ca < cb ? a : b;
  return a.name <= b.name ? a : b;
}

function sameCut(a: FaceEnd, b: FaceEnd): boolean {
  return (
    Math.abs(a.corner - b.corner) < 1e-9 &&
    Math.abs(a.face - b.face) < 1e-9 &&
    Math.abs(a.covered - b.covered) < 1e-9
  );
}

function sameVia(a?: Point[], b?: Point[]): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((p, k) => coincide(p, b[k] as Point));
}

/** A body's ends at one node in order of height, with adjacent ranges that end alike made one. */
function mergeEnds(ends: BodyEnd[]): BodyEnd[] {
  const sorted = [...ends].sort((a, b) => a.base - b.base);
  const merged: BodyEnd[] = [];
  for (const end of sorted) {
    const last = merged[merged.length - 1];
    if (
      last !== undefined &&
      last.top !== undefined &&
      Math.abs(last.top - end.base) <= TOLERANCE &&
      sameCut(last.left, end.left) &&
      sameCut(last.right, end.right) &&
      sameVia(last.via, end.via)
    ) {
      if (end.top === undefined) delete last.top;
      else last.top = end.top;
      continue;
    }
    merged.push({ ...end });
  }
  return merged;
}
