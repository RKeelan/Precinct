/**
 * The consistency checks of openings that need the bodies of the walls:
 *
 * - an opening off its wall: beyond the ends of its edge, not clear of the wall's ends, crossed by
 *   a roof or a floor, cutting an arcade's openings, or on an open edge with no masonry behind the
 *   whole of it;
 * - an opening whose hole meets a floor area whose floor stands above the hole's sill on that face;
 * - two openings whose cuts meet, from the same face or from opposite faces;
 * - an opening that overlaps an attached support;
 * - a recess depth or an inset against a thickness the edge entry does not state.
 *
 * What an opening cuts is taken as a box: the widest of its sizes at the filling and at its faces,
 * through the heights from the lowest of its sills to the highest of its heads, and from face to
 * face or to the depth of a recess. Where the wall stands on an open edge, its thickness is the
 * masonry the hole is cut through, square to the edge, to where the masonry ends. In a curved wall
 * the cut ends at the wall's curved faces, with the hole's own width at each, and a jamb reaches
 * farther round the inner face than one of the same width does round the outer face. Tested against
 * the ends of other walls, the cut runs a little past each face the opening opens on.
 */

import { type Arc, type Edge, pathEdges, stationAt } from "../model/edges.ts";
import { edgeToPlot } from "../model/frames.ts";
import { checkThickness, statedThickness } from "../model/checks.ts";
import { allHolders } from "../model/queries.ts";
import { overlap } from "../model/region.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import type { AttachedSupport, Holder, Id, Opening } from "../model/types.ts";
import {
  add,
  cross,
  left,
  normalise,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";
import { type Box, boxOf } from "../walls/box.ts";
import { heightAt, knotsOfBoth, lowest } from "../walls/profiles.ts";
import type { Band, Side, Stretch } from "../walls/types.ts";
import { thicknessOf } from "../walls/extensions.ts";
import {
  boxesMeet,
  fillsNear,
  type Layout,
  piecesNear,
  shared,
  topOf,
} from "./layout.ts";
import {
  across,
  covers,
  masonryAt,
  masonryFace,
  masonryReach,
  opposite,
  sideOf,
  type Spot,
  spotOf,
  standingAt,
} from "./spots.ts";
import type { OpeningCut } from "./types.ts";

/** An opening, where it lies, and what it cuts. */
export interface Placed {
  opening: Opening;
  holder: Holder;
  spot: Spot;
  stretch: Stretch;
  /** Half the widest of the hole's sizes. */
  half: number;
  sill: number;
  /** The heights the cut runs between. */
  low: number;
  high: number;
  /** The side of the stretch its front is on. */
  front: Side;
  /** Whether it is cut from masonry on an open edge, rather than through a wall on its edge. */
  masonry: boolean;
  thickness: number;
  /** Signed extent across a straight wall, measured to the left of its centreline. */
  extent?: readonly [right: number, left: number];
  centre: Point;
}

/** Places every opening of the model that lies on a stretch. */
export function placeAll(layout: Layout): Placed[] {
  const placed: Placed[] = [];
  for (const holder of allHolders(layout.model)) {
    for (const opening of holder.openings.values()) {
      const spot = spotOf(layout, opening.on, opening.edge, opening.at);
      const stretch = spot && layout.walls.stretches[spot.stretch];
      if (spot === undefined || stretch === undefined) continue;
      const sill =
        opening.sill !== undefined
          ? opening.sill + spot.datum
          : (spot.space?.floor ?? footOf(stretch, spot.at));
      const faces = [opening.front, opening.back].filter(
        (s) => s !== undefined,
      );
      const half = Math.max(opening.width, ...faces.map((s) => s.width)) / 2;
      const low = sill - Math.max(0, ...faces.map((s) => s.drop));
      const high =
        sill + Math.max(opening.height, ...faces.map((s) => s.height - s.drop));
      const centre = stationAt(stretch.edge, spot.at).point;
      const band = standingAt(stretch, spot.at, sill + TOLERANCE);
      const z = sill + Math.min(opening.height / 2, 0.01);
      const masonry = band === undefined;
      const out = across(stretch, spot.at, opposite(spot.near));
      const wallThickness = masonry
        ? masonryReach(layout, centre, out, z)
        : band === undefined
          ? 0
          : thicknessOf(band);
      const halfWall = wallThickness / 2;
      const reach = (side: Side) =>
        masonry
          ? halfWall
          : masonryFace(layout, stretch, spot.at, side, z, halfWall);
      const right = reach("right");
      const left = reach("left");
      placed.push({
        opening,
        holder,
        spot,
        stretch,
        half,
        sill,
        low,
        high,
        front: sideOf(spot, opening.face),
        masonry,
        thickness: right + left,
        extent:
          right === halfWall && left === halfWall ? undefined : [-right, left],
        centre,
      });
    }
  }
  return placed;
}

/** Distance from the centreline to the opening's front, towards its front side. */
export function openingFace(p: Placed): number {
  if (p.masonry) return p.front === p.spot.near ? 0 : p.thickness;
  return p.front === "left"
    ? (p.extent?.[1] ?? p.thickness / 2)
    : -(p.extent?.[0] ?? -p.thickness / 2);
}

/** The foot of the walls on a stretch at a distance along it: the lowest base of what stands there. */
export function footOf(stretch: Stretch, at: number): number {
  const bases = stretch.bands
    .filter((b) => b.stands.is !== "open")
    .map((b) => heightAt(b.base, at));
  return bases.length > 0
    ? Math.min(...bases)
    : lowest(stretch.bands[0]?.base ?? []);
}

/** A curved face of a hole, a flat face in masonry or the flat back of a recess. */
interface CurvedEnd {
  radius?: number;
  half: number;
  /** The distance of the middle of the chord from the wall's centre of curvature. */
  jamb: number;
  /** On an oblique face, how much farther the jamb along the edge lies than the middle. */
  skew?: number;
}

/** A hole's cut in a curved wall. Distances are from the wall's centre of curvature. */
interface CurvedCut {
  edge: Arc;
  outer: CurvedEnd;
  inner: CurvedEnd;
  /** Where the jambs of a splayed hole meet the filling. */
  filling?: CurvedEnd;
  /** How far the cut reaches along the stretch before and after the hole's centre. */
  reach: [number, number];
  /** What is wrong with a hole that does not fit in the curve, and what to change. */
  misfit?: string;
}

/**
 * How much of the room between a curved wall's two faces the flat back of a recess can take up, where
 * the wall leaves less than the recess's depth.
 */
export const MOST_OF_ROOM = 0.95;

/** Where a hole's jambs and faces lie in a curved wall, or nothing for a straight one. */
function curvedCut(layout: Layout, p: Placed): CurvedCut | undefined {
  const { edge } = p.stretch;
  if (edge.shape !== "arc") return undefined;
  const { opening } = p;
  const face = (
    radius: number,
    side: Side,
    width = opening.width,
  ): CurvedEnd => {
    const half = width / 2;
    // On an open edge only the face along the space follows the curve of the edge.
    if (p.masonry && side !== p.spot.near) {
      const { tangent } = stationAt(edge, p.spot.at);
      const out = across(p.stretch, p.spot.at, side);
      const z = (p.low + p.high) / 2;
      const sign = (side === "left") !== edge.sweep > 0 ? 1 : -1;
      const at = (x: number) => {
        const point = add(p.centre, scale(tangent, x));
        return edge.radius + sign * masonryReach(layout, point, out, z);
      };
      const a = at(-half),
        b = at(half);
      return { half, jamb: (a + b) / 2, skew: (b - a) / 2 };
    }
    const jamb = Math.sqrt(Math.max(0, radius ** 2 - half ** 2));
    return { radius, half, jamb };
  };
  const convex = (p.front === "left") !== edge.sweep > 0;
  const towardsFront = convex ? 1 : -1;
  const front = edge.radius + towardsFront * Math.abs(openingFace(p));
  const back = front - towardsFront * p.thickness;
  const near = face(front, p.front, opening.front?.width);
  let far = face(back, opposite(p.front), opening.back?.width);
  const isWide = ({ half, radius = Infinity }: CurvedEnd) =>
    half > radius + TOLERANCE;
  const { depth } = opening;
  // Masonry on an open edge can have any shape behind it.
  const behind = !p.masonry;
  // The back of a recess lies behind the whole of the front and before the whole of the other face.
  const room = towardsFront * (convex ? near.jamb - back : front - far.jamb);
  let misfit: string | undefined;
  if (isWide(near) || (depth === undefined ? isWide(far) : behind && room <= 0))
    misfit = "too wide for the curve of its wall; make it narrower";
  else if (behind && convex && depth !== undefined && depth < p.thickness) {
    if (depth >= room)
      misfit =
        "too deep for the curve of its wall; make it narrower or shallower";
  }
  if (depth !== undefined) {
    const { half } = far;
    const from =
      (convex ? near.jamb : front) - towardsFront * Math.abs(near.skew ?? 0);
    const most =
      behind && !convex ? MOST_OF_ROOM * Math.max(0, room) : Infinity;
    const to = Math.min(depth, most);
    far = { half, jamb: from - towardsFront * to };
  }
  const [outer, inner] = convex ? [near, far] : [far, near];
  let filling: CurvedEnd | undefined;
  const inset =
    opening.inset ??
    (opening.front && opening.back ? p.thickness / 2 : undefined);
  if (
    depth === undefined &&
    inset !== undefined &&
    (opening.front || opening.back)
  ) {
    const jamb = near.jamb - towardsFront * inset;
    if (
      inset > 0 &&
      inset < p.thickness &&
      jamb > inner.jamb &&
      jamb < outer.jamb
    )
      filling = { half: opening.width / 2, jamb };
  }
  const reach = (side: 1 | -1) =>
    edge.radius *
    Math.max(
      ...[near, far].map(({ half, jamb, skew = 0 }) =>
        Math.atan2(half, jamb + side * skew),
      ),
    );
  return { edge, outer, inner, filling, reach: [reach(-1), reach(1)], misfit };
}

/** The cut in plan. Only the test against other walls extends the cut past its faces. */
function curvedOutline(
  p: Placed,
  { edge, outer, inner, filling }: CurvedCut,
  extend = false,
): Edge[] {
  const { tangent } = stationAt(edge, p.spot.at);
  const out = normalise(sub(p.centre, edge.centre));
  const turn = Math.sign(edge.sweep);
  /** The end's jambs, and the rise of its face between them. */
  const line = (end: CurvedEnd, outward: 1 | -1) => {
    const half = Math.max(0, end.half - (extend ? TOLERANCE : 0));
    if (end.radius === undefined)
      return {
        half,
        jamb: end.jamb - outward * (extend ? TOLERANCE : 0),
        skew: end.skew,
        rise: 0,
      };
    const radius = Math.max(half, end.radius + outward * (extend ? BEYOND : 0));
    const jamb = Math.sqrt(radius ** 2 - half ** 2);
    return { half, jamb, rise: radius - jamb };
  };
  const low = line(inner, -1);
  const high = line(outer, 1);
  const at = (side: 1 | -1, { half, jamb, skew = 0 }: CurvedEnd) =>
    add(
      edge.centre,
      add(scale(tangent, side * half), scale(out, jamb + side * skew)),
    );
  const middle = extend ? undefined : filling;
  return pathEdges(
    [
      [...at(-1, low), turn * low.rise],
      at(1, low),
      ...(middle ? [at(1, middle)] : []),
      [...at(1, high), -turn * high.rise],
      at(-1, high),
      ...(middle ? [at(-1, middle)] : []),
    ],
    true,
  );
}

/** The outline and flat back of a recess in the plan, before the wall is faceted. */
export function curvedRecess(layout: Layout, p: Placed) {
  if (p.opening.depth === undefined) return undefined;
  const cut = curvedCut(layout, p);
  if (!cut || cut.misfit) return undefined;
  const normal = across(p.stretch, p.spot.at, p.front);
  const convex = (p.front === "left") !== cut.edge.sweep > 0;
  const offset = convex
    ? cut.inner.jamb - cut.edge.radius
    : cut.edge.radius - cut.outer.jamb;
  return {
    outline: curvedOutline(p, cut),
    back: add(p.centre, scale(normal, offset)),
    normal,
  };
}

/** The opening's cut in plan, across the wall's thickness, a little inside its edges. */
function cutOutline(p: Placed, curved: CurvedCut | undefined): Edge[] {
  if (curved !== undefined) return curvedOutline(p, curved, true);
  const { tangent } = stationAt(p.stretch.edge, p.spot.at);
  const along = scale(tangent, Math.max(0, p.half - TOLERANCE));
  const across = left(tangent);
  // Offsets across the stretch, to its left. Where the cut opens on a face, it runs on a little
  // past it, so that a wall built against that face in front of the hole meets it.
  const [from, to] = depths(p);
  const half = p.extent?.[1] ?? p.thickness / 2;
  const right = p.extent?.[0] ?? -half;
  const high = from <= TOLERANCE ? half + BEYOND : half - from - TOLERANCE;
  const low =
    to >= p.thickness - TOLERANCE ? right - BEYOND : half - to + TOLERANCE;
  const centre = (o: number) => add(p.centre, scale(across, o));
  return pathEdges(
    [
      sub(centre(low), along),
      add(centre(low), along),
      add(centre(high), along),
      sub(centre(high), along),
    ],
    true,
  );
}

/** How far past a face of its wall an opening's cut is taken to run, to meet what stands there. */
const BEYOND = 0.01;

/** Whether the edge an opening is on runs over a stretch. */
function isOwn({ on, edge }: Opening, stretch: Stretch): boolean {
  return (
    stretch.edges.some((e) => e.space === on && e.edge === edge) ||
    (stretch.freeWall?.wall === on && stretch.freeWall.edge === edge)
  );
}

/** Where a placed opening cuts its wall. */
export function cutOf(p: Placed): OpeningCut {
  return {
    opening: p.opening.id,
    stretch: p.spot.stretch,
    at: p.spot.at,
    half: p.half,
    low: p.low,
    high: p.high,
    front: p.front,
    depths: depths(p),
    thickness: p.thickness,
    masonry: p.masonry,
  };
}

/**
 * Runs the opening checks on the openings placed. The overlap of openings and attached supports is
 * left out where `supports` is false, as where a support did not resolve.
 */
export function checkOpenings(
  layout: Layout,
  placed: Placed[],
  supports: boolean,
): void {
  const outlines = new Map<Placed, { edges: Edge[]; box: Box }>();
  for (const p of placed) {
    const cut = curvedCut(layout, p);
    checkPlaced(layout, p, cut);
    if (cut && !cut.misfit) {
      const edges = curvedOutline(p, cut);
      outlines.set(p, { edges, box: boxOf(edges) });
    }
  }
  checkCuts(layout, placed, outlines);
  if (supports) checkSupports(layout, placed);
}

function checkPlaced(
  layout: Layout,
  p: Placed,
  curved: CurvedCut | undefined,
): void {
  const { opening } = p;
  const report = (message: string) =>
    layout.report(opening.id, opening.path, message);
  // A circle's edge starts and ends at a point where its wall runs on.
  const isCircle =
    p.spot.edge.shape === "arc" &&
    Math.abs(p.spot.edge.sweep) > 2 * Math.PI - 1e-9;
  const [before, after] = curved?.reach ?? [p.half, p.half];
  const reversed = p.spot.toStretch(0) > p.spot.toStretch(p.spot.edge.length);
  const start = isCircle ? p.half : reversed ? after : before;
  const end = isCircle ? p.half : reversed ? before : after;
  if (curved?.misfit !== undefined) {
    const kind = opening.depth === undefined ? "opening" : "recess";
    report(`the ${kind} is ${curved.misfit}`);
  } else if (
    opening.at - start < -TOLERANCE ||
    opening.at + end > p.spot.edge.length + TOLERANCE
  ) {
    report("the opening runs beyond the end of its edge");
  }
  if (p.masonry) {
    if (!backed(layout, p)) {
      report(
        "the opening is on an open edge with no masonry behind the whole of it",
      );
    }
  } else if (curved?.misfit === undefined && !clearOfEnds(layout, p, curved)) {
    report("the opening is not clear of the end of its wall");
  }
  if (crossed(layout, p, before, after))
    report("a floor or a roof crosses the opening");
  if (cutsArcade(layout, p))
    report("the opening cuts the openings of the arcade on its edge");
  if (blockedByArea(layout, p)) {
    report("a floor area stands above the opening's sill");
  }
  if (statedThickness(p.holder, opening) === undefined && p.thickness > 0) {
    checkThickness(opening, p.thickness, layout.report);
  }
}

/** Whether masonry stands behind the whole of a hole on an open edge, through its heights. */
function backed(layout: Layout, p: Placed): boolean {
  const { tangent } = stationAt(p.stretch.edge, p.spot.at);
  const out = across(p.stretch, p.spot.at, opposite(p.spot.near));
  const reach = Math.max(0, p.half - TOLERANCE);
  return [-reach, 0, reach].every((s) => {
    const point = add(add(p.centre, scale(tangent, s)), scale(out, 0.01));
    return covers(masonryAt(layout, point), p.low, p.high);
  });
}

/**
 * Whether an opening's cut keeps clear of the bodies of other walls and the fills of junctions,
 * within the wall and on each face it opens on: a wall built against the face in front of a hole
 * blocks it.
 */
function clearOfEnds(
  layout: Layout,
  p: Placed,
  curved: CurvedCut | undefined,
): boolean {
  const cut = cutOutline(p, curved);
  const box = boxOf(cut);
  const near = { ...box, low: p.low, high: p.high };
  for (const { piece } of piecesNear(layout, near)) {
    if (shared(piece.base, piece.top, p.low, p.high) <= TOLERANCE) continue;
    if (!boxesMeet(box, piece.box)) continue;
    const stretch = layout.walls.stretches[piece.body.stretch] as Stretch;
    if (!isOwn(p.opening, stretch) && overlap(cut, piece.outline)) return false;
  }
  return !fillsNear(layout, near).some((place) => {
    const f = layout.fills[place] as Layout["fills"][number];
    return (
      shared(f.base, topOf(f), p.low, p.high) > TOLERANCE &&
      boxesMeet(box, f.box) &&
      overlap(cut, f.outline)
    );
  });
}

/**
 * Whether a floor or a roof meets the wall within the heights of an opening: the underside of a
 * space's slab, its floor, or its top, on either side, at the opening's jambs or its centre. The
 * top of the opening's own space is left to the check of its wall's height.
 */
function crossed(
  layout: Layout,
  p: Placed,
  before: number,
  after: number,
): boolean {
  const { stretch } = p;
  const length = stretch.edge.length;
  const ats = [p.spot.at - before, p.spot.at, p.spot.at + after].map((d) =>
    Math.max(0, Math.min(length, d)),
  );
  for (const at of ats) {
    for (const side of ["left", "right"] as const) {
      const governed = new Map<Id, { base: number; top: number }>();
      for (const band of stretch.bands) {
        const id = band[side];
        if (id === undefined) continue;
        const base = heightAt(band.base, at);
        const top =
          band.top === undefined
            ? Number.POSITIVE_INFINITY
            : heightAt(band.top, at);
        const range = governed.get(id) ?? { base, top };
        governed.set(id, {
          base: Math.min(range.base, base),
          top: Math.max(range.top, top),
        });
      }
      for (const [id, range] of governed) {
        const floor = layout.plan.spaceById.get(id)?.floor ?? range.base;
        const own = id === p.opening.on && side === p.spot.near;
        const heights = own
          ? [range.base, floor]
          : [range.base, floor, range.top];
        if (
          heights.some((z) => z > p.low + TOLERANCE && z < p.high - TOLERANCE)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Whether a face the hole opens on meets a floor area, just beyond the face, whose floor stands
 * above the hole's sill on that face.
 */
function blockedByArea(layout: Layout, p: Placed): boolean {
  if (p.masonry) return false;
  const { opening } = p;
  const { tangent } = stationAt(p.stretch.edge, p.spot.at);
  const along = scale(tangent, Math.max(0, p.half - TOLERANCE));
  const toLeft = left(tangent);
  const [from, to] = depths(p);
  const half = p.thickness / 2;
  // Each face the hole opens on, as the side of the stretch it faces and that face's sill.
  const faces: { side: Side; sill: number }[] = [
    { side: p.front, sill: p.sill - (opening.front?.drop ?? 0) },
  ];
  if (from <= TOLERANCE && to >= p.thickness - TOLERANCE) {
    faces.push({
      side: opposite(p.front),
      sill: p.sill - (opening.back?.drop ?? 0),
    });
  }
  for (const face of faces) {
    const sign = face.side === "left" ? 1 : -1;
    const at = (o: number) => add(p.centre, scale(toLeft, sign * o));
    const strip = pathEdges(
      [
        sub(at(half), along),
        add(at(half), along),
        add(at(half + BEYOND), along),
        sub(at(half + BEYOND), along),
      ],
      true,
    );
    const id = standingAt(p.stretch, p.spot.at, face.sill + TOLERANCE)?.[
      face.side
    ];
    const space = id === undefined ? undefined : layout.plan.spaceById.get(id);
    if (space === undefined) continue;
    for (const area of space.space.areas.values()) {
      if (area.floor + space.datum <= face.sill + TOLERANCE) continue;
      const outline = area.outline.edges.map((e) =>
        edgeToPlot(space.holder.frame, e),
      );
      if (overlap(strip, outline)) return true;
    }
  }
  return false;
}

/** Whether an opening's cut shares heights with a band of its stretch, somewhere along the cut. */
function reachesBand(p: Placed, { base, top }: Band): boolean {
  const [from, to] = [p.spot.at - p.half, p.spot.at + p.half];
  const between = knotsOfBoth(base, top ?? []).filter(
    (at) => from < at && at < to,
  );
  return [from, ...between, to].some(
    (at) =>
      shared(
        p.low,
        p.high,
        heightAt(base, at),
        top === undefined ? Number.POSITIVE_INFINITY : heightAt(top, at),
      ) > TOLERANCE,
  );
}

/**
 * Whether an opening on an arcade's edge reaches down into the arcade's openings or supports. An
 * opening in the storey above or below the arcade does not.
 */
function cutsArcade(layout: Layout, p: Placed): boolean {
  for (const band of p.stretch.bands) {
    if (band.stands.is !== "arcade" || !reachesBand(p, band)) continue;
    const { source, arcade } = band.stands;
    const bays = layout.arcades.find(
      (a) => a.space === source.space && a.edge === source.edge,
    );
    const along = p.stretch.edges.find(
      (e) => e.space === source.space && e.edge === source.edge,
    );
    if (bays === undefined || along === undefined) continue;
    if (arcade.wall === undefined) return true;
    const toEdge = (d: number) =>
      along.reversed ? along.to - d : along.from + d;
    const ends = [toEdge(p.spot.at - p.half), toEdge(p.spot.at + p.half)];
    const from = Math.min(...ends);
    const to = Math.max(...ends);
    if (p.low < bays.springing - TOLERANCE) return true;
    for (const bay of bays.bays) {
      if (
        Math.min(to, bay.to) - Math.max(from, bay.from) > TOLERANCE &&
        p.low < bay.crown - TOLERANCE
      ) {
        return true;
      }
    }
  }
  return false;
}

/** The range of depths a cut takes, measured across the stretch from its left face. */
export function depths(p: Placed): [number, number] {
  const { depth } = p.opening;
  if (depth === undefined) return [0, p.thickness];
  return p.front === "left" ? [0, depth] : [p.thickness - depth, p.thickness];
}

/** Reports two openings whose cuts meet. */
function checkCuts(
  layout: Layout,
  placed: Placed[],
  outlines: Map<Placed, { edges: Edge[]; box: Box }>,
): void {
  const sorted = [...placed].sort((a, b) =>
    a.opening.id < b.opening.id ? -1 : a.opening.id > b.opening.id ? 1 : 0,
  );
  for (const [i, a] of sorted.entries()) {
    for (const b of sorted.slice(i + 1)) {
      if (a.spot.stretch !== b.spot.stretch) continue;
      if (shared(a.low, a.high, b.low, b.high) <= TOLERANCE) continue;
      if (a.stretch.edge.shape === "arc") {
        // The widest and deepest points of a cut can be at different places. In the plot's
        // frame the two ends of a circular stretch also meet without wrapping distances.
        const first = outlines.get(a);
        const second = outlines.get(b);
        if (
          !first ||
          !second ||
          !boxesMeet(first.box, second.box) ||
          !overlap(first.edges, second.edges)
        )
          continue;
      } else {
        if (
          shared(
            a.spot.at - a.half,
            a.spot.at + a.half,
            b.spot.at - b.half,
            b.spot.at + b.half,
          ) <= TOLERANCE
        )
          continue;
        const [a0, a1] = depths(a);
        const [b0, b1] = depths(b);
        if (shared(a0, a1, b0, b1) <= TOLERANCE) continue;
      }
      layout.report(
        b.opening.id,
        b.opening.path,
        `the opening's cut meets the cut of opening "${a.opening.id}"`,
      );
    }
  }
}

/** Where an attached support stands against a face: along a stretch, on a side, through heights. */
interface SupportSpan {
  stretch: number;
  from: number;
  to: number;
  side: Side;
  low: number;
  high: number;
}

/** The spans of an attached support: one on its edge, and for one on a corner, one on the edge before. */
function supportSpans(layout: Layout, support: AttachedSupport): SupportSpan[] {
  const spans: SupportSpan[] = [];
  const half = support.width / 2;
  const space = layout.plan.spaceById.get(support.on);
  const outline =
    space?.outline ?? layout.plan.walls.find((w) => w.id === support.on)?.edges;
  const count = outline?.length ?? 0;
  const places: { edge: number; from: number; to: number }[] = [];
  if (support.vertex && outline !== undefined) {
    const edge = outline[support.edge];
    const before = outline[(support.edge - 1 + count) % count];
    if (edge !== undefined && before !== undefined) {
      const a = stationAt(before, before.length).tangent;
      const b = stationAt(edge, 0).tangent;
      const bisector = normalise(add(scale(left(a), -1), scale(left(b), -1)));
      const reach = (t: Point) =>
        half / Math.max(1e-9, Math.abs(cross(bisector, t)));
      places.push({ edge: support.edge, from: 0, to: reach(b) });
      places.push({
        edge: (support.edge - 1 + count) % count,
        from: before.length - reach(a),
        to: before.length,
      });
    }
  } else {
    places.push({
      edge: support.edge,
      from: support.at - half,
      to: support.at + half,
    });
  }
  for (const place of places) {
    const spot = spotOf(
      layout,
      support.on,
      place.edge,
      (place.from + place.to) / 2,
    );
    const stretch = spot && layout.walls.stretches[spot.stretch];
    if (spot === undefined || stretch === undefined) continue;
    const ends = [spot.toStretch(place.from), spot.toStretch(place.to)];
    const side = sideOf(spot, support.face);
    const low =
      support.base !== undefined
        ? support.base + spot.datum
        : Math.max(footOf(stretch, spot.at), groundOn(layout, stretch, side));
    spans.push({
      stretch: spot.stretch,
      from: Math.min(...ends),
      to: Math.max(...ends),
      side,
      low,
      high: low + support.height,
    });
  }
  return spans;
}

/**
 * The floor on one side of a stretch: the lowest floor of the spaces with an edge on it on that
 * side, or the ground where there are none.
 */
function groundOn(layout: Layout, stretch: Stretch, side: Side): number {
  const floors = stretch.edges
    .filter((e) => e.side === side)
    .map((e) => layout.plan.spaceById.get(e.space)?.floor ?? 0);
  return floors.length > 0 ? Math.min(...floors) : 0;
}

/** Reports each opening that overlaps an attached support on a face it cuts. */
function checkSupports(layout: Layout, placed: Placed[]): void {
  for (const holder of allHolders(layout.model)) {
    for (const support of holder.supports.values()) {
      if (support.placing !== "attached") continue;
      for (const span of supportSpans(layout, support)) {
        for (const p of placed) {
          if (p.spot.stretch !== span.stretch) continue;
          const through = p.opening.depth === undefined;
          if (!through && p.front !== span.side) continue;
          const size = span.side === p.front ? p.opening.front : p.opening.back;
          const half = (size?.width ?? p.opening.width) / 2;
          if (
            shared(p.spot.at - half, p.spot.at + half, span.from, span.to) <=
            TOLERANCE
          )
            continue;
          if (shared(p.low, p.high, span.low, span.high) <= TOLERANCE) continue;
          layout.report(
            p.opening.id,
            p.opening.path,
            `the opening overlaps attached support "${support.id}"`,
          );
        }
      }
    }
  }
}
