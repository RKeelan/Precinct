/**
 * Clear interiors: a space's outline less half the thickness of whatever stands on each edge,
 * through its extent (building.md, Extent and overlap).
 *
 * The space's extent is cut into ranges of heights through which the thickness on every length of
 * its edges is the same. Where the thickness on a stretch changes part-way up a range, because a
 * band's base or top slopes across it, the range takes the greatest thickness that stands there.
 * The faces round the outline meet at its corners by the junction rule, so a clear interior
 * follows the faces and fills of the walls that bound it.
 */

import {
  type Edge,
  endingAt,
  offsetEdge,
  partBetween,
  reversed,
  segment,
  stationAt,
} from "../model/edges.ts";
import { overlap, placePoint } from "../model/region.ts";
import { centroid } from "../model/shape.ts";
import { coincide, TOLERANCE } from "../model/tolerance.ts";
import type { Id } from "../model/types.ts";
import {
  cross,
  distance,
  dot,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";
import { holds } from "../walls/box.ts";
import {
  cutsMass,
  type Plan,
  type PlanMass,
  type PlanSpace,
} from "../walls/plan.ts";
import { highest, lowest } from "../walls/profiles.ts";
import type { Walls } from "../walls/types.ts";
import { type EndFaces, join } from "./join.ts";
import { thicknessOf } from "../walls/extensions.ts";
import type { ClearInterior, InteriorSlice } from "./types.ts";
import { sliceAt } from "./layout.ts";

const inWalls = new WeakMap<readonly PlanSpace[], PlanSpace[]>();

/** The spaces within walls, in order. */
function spacesInWalls({ spaces }: Plan): PlanSpace[] {
  let found = inWalls.get(spaces);
  if (found === undefined) {
    found = spaces.filter(({ space }) => space.inWall);
    inWalls.set(spaces, found);
  }
  return found;
}

/** The ranges of heights left in a mass after removing the interiors of spaces. */
export function massRanges(
  mass: PlanMass,
  cuts: [number, number][],
): [number, number][] {
  const parts: [number, number][] = [];
  let from = mass.bottom;
  for (const [low, high] of cuts.sort((a, b) => a[0] - b[0])) {
    const to = Math.min(low, mass.top);
    if (to > from) parts.push([from, to]);
    from = Math.max(from, high);
  }
  if (mass.top > from) parts.push([from, mass.top]);
  return parts;
}

/** The clear interior that removes masonry at this point and height. */
export function cavityAt(
  plan: Plan,
  interiors: ReadonlyMap<Id, ClearInterior>,
  p: Point,
  z: number,
  mass?: PlanMass,
  contains: (outline: readonly Edge[], p: Point) => boolean = (
    outline,
    point,
  ) => placePoint(point, outline) === "inside",
  heightPoint = p,
): PlanSpace | undefined {
  const spaces = mass === undefined ? spacesInWalls(plan) : plan.spaces;
  return spaces.find((space) => {
    if (mass !== undefined && !cutsMass(space, mass)) return false;
    const slice = sliceAt(interiors.get(space.id), z);
    return (
      slice !== undefined &&
      contains(slice.outline, p) &&
      z < topAt(plan, space, heightPoint)
    );
  });
}

/** One length of a space's outline that runs along one stretch. */
interface Length {
  stretch: number;
  /** The length, along the outline's direction. */
  edge: Edge;
}

/** The lengths of each space's outline, in order round it, by space. */
export function lengthsBySpace(walls: Walls): Map<Id, Map<number, Length[]>> {
  const result = new Map<Id, Map<number, (Length & { from: number })[]>>();
  for (const [stretch, s] of walls.stretches.entries()) {
    for (const e of s.edges) {
      const edges = result.get(e.space) ?? new Map();
      const list = edges.get(e.edge) ?? [];
      list.push({
        stretch,
        from: e.from,
        edge: e.reversed ? reversed(s.edge) : s.edge,
      });
      edges.set(e.edge, list);
      result.set(e.space, edges);
    }
  }
  for (const edges of result.values()) {
    for (const list of edges.values()) list.sort((a, b) => a.from - b.from);
  }
  return result;
}

/** The lengths of a space's outline in order, each whole edge where no stretch runs along it. */
export function lengthsOf(
  space: PlanSpace,
  byEdge: Map<number, Length[]> | undefined,
): Length[] {
  return space.outline.flatMap(
    (edge, i) => byEdge?.get(i) ?? [{ stretch: -1, edge }],
  );
}

const roomsOver = new WeakMap<PlanSpace, Map<PlanSpace, boolean>>();

/** Whether a room stands over part of another in plan, rather than only against its edge. */
export function reachesOver(upper: PlanSpace, lower: PlanSpace): boolean {
  let found = roomsOver.get(lower);
  if (found === undefined) {
    found = new Map();
    roomsOver.set(lower, found);
  }
  let over = found.get(upper);
  if (over === undefined) {
    over = overlap(upper.outline, lower.outline);
    found.set(upper, over);
  }
  return over;
}

/**
 * The top of a space at a point: the ceiling's top, the highest roof over it there that lies above
 * its floor and below the next floor above, or unlimited under the sky. Where no roof covers a
 * space open to its roofs, it has no extent there, and its top is its floor.
 */
export function topAt(plan: Plan, space: PlanSpace, p: Point): number {
  const { ceiling } = space.space;
  if (ceiling === "none") return Number.POSITIVE_INFINITY;
  if (space.ceilingTop !== undefined) return space.ceilingTop;
  if (ceiling !== "roof") return space.floor;
  const above = plan.spaces
    .filter(
      (s) =>
        !s.ofPlot &&
        s.floor > space.floor + TOLERANCE &&
        holds(s.outline, s.box, p) &&
        reachesOver(s, space),
    )
    .map((s) => s.floor);
  const next = Math.min(Number.POSITIVE_INFINITY, ...above);
  let top = space.floor;
  for (const roof of plan.roofs) {
    if (!holds(roof.outline, roof.box, p)) continue;
    const z = roof.heightAt(p);
    if (z > space.floor + TOLERANCE && z < next + TOLERANCE)
      top = Math.max(top, z);
  }
  return top;
}

/** Points spread over a space's outline: its corners, the middles of its edges, its centroid and a grid. */
export function pointsOver(space: PlanSpace): Point[] {
  const points: Point[] = [centroid(space.outline)];
  for (const edge of space.outline) {
    points.push(edge.start, stationAt(edge, edge.length / 2).point);
  }
  const { min, max } = space.box;
  const steps = 8;
  for (let a = 0; a <= steps; a++) {
    for (let b = 0; b <= steps; b++) {
      const p: Point = [
        min[0] + ((max[0] - min[0]) * a) / steps,
        min[1] + ((max[1] - min[1]) * b) / steps,
      ];
      if (placePoint(p, space.outline) !== "outside") points.push(p);
    }
  }
  return points;
}

/** The highest top a space has anywhere over its outline. */
export function highestTop(plan: Plan, space: PlanSpace): number {
  const { ceiling } = space.space;
  if (ceiling === "none") return Number.POSITIVE_INFINITY;
  if (space.ceilingTop !== undefined) return space.ceilingTop;
  return Math.max(...pointsOver(space).map((p) => topAt(plan, space, p)));
}

/** The thickness that stands on a stretch through a range of heights: the greatest there. */
export function thicknessIn(
  walls: Walls,
  stretch: number,
  base: number,
  top: number,
): number {
  let thickness = 0;
  for (const band of walls.stretches[stretch]?.bands ?? []) {
    if (band.stands.is === "open") continue;
    const bandTop =
      band.top === undefined ? Number.POSITIVE_INFINITY : highest(band.top);
    if (
      Math.min(top, bandTop) - Math.max(base, lowest(band.base)) >
      TOLERANCE
    ) {
      thickness = Math.max(thickness, thicknessOf(band));
    }
  }
  return thickness;
}

/** The outline less half each thickness, the faces meeting at each corner by the junction rule. */
export function inset(lengths: Length[], halves: number[]): Edge[] {
  // Mitre the continuous face before introducing stations where it does not change thickness.
  // Otherwise a short length can end inside the mitre of a corner on the same face.
  const runs: Length[] = [];
  const widths: number[] = [];
  for (const [i, length] of lengths.entries()) {
    const previous = runs.at(-1);
    const half = halves[i] ?? 0;
    if (
      previous &&
      Math.abs((widths.at(-1) ?? 0) - half) < 1e-9 &&
      coincide(previous.edge.end, length.edge.start) &&
      inLine(previous.edge, length.edge)
    ) {
      runs[runs.length - 1] = {
        ...previous,
        edge: segment(previous.edge.start, length.edge.end),
      };
    } else {
      runs.push(length);
      widths.push(half);
    }
  }
  return insetRuns(runs, widths);
}

function insetRuns(lengths: Length[], halves: number[]): Edge[] {
  const faces = lengths.map((l, k) => offsetEdge(l.edge, halves[k] ?? 0));
  const n = lengths.length;
  const starts = faces.map(() => 0);
  const ends = faces.map((f) => f.length);
  /** The corners at the start and the end of each face, where its junctions give them. */
  const corners: [Point?, Point?][] = faces.map(() => []);
  const paths: Edge[][] = [];
  for (let k = 0; k < n; k++) {
    const next = (k + 1) % n;
    const before = lengths[k] as Length;
    const after = lengths[next] as Length;
    const hBefore = halves[k] ?? 0;
    const hAfter = halves[next] ?? 0;
    const out = stationAt(after.edge, 0);
    const inward = stationAt(before.edge, before.edge.length);
    const a: EndFaces = {
      node: out.point,
      tangent: out.tangent,
      half: hAfter,
      left: faces[next] as Edge,
      right: offsetEdge(after.edge, -hAfter),
    };
    const back = reversed(before.edge);
    const b: EndFaces = {
      node: distance(out.point, inward.point) > 1e-9 ? inward.point : out.point,
      tangent: scale(inward.tangent, -1),
      half: hBefore,
      left: offsetEdge(back, hBefore),
      right: reversed(faces[k] as Edge),
    };
    const j = join(a, b);
    starts[next] = j.i.face;
    ends[k] = (faces[k] as Edge).length - j.j.face;
    (corners[next] as [Point?, Point?])[0] = j.i.point;
    (corners[k] as [Point?, Point?])[1] = j.j.point;
    paths.push(j.path.map(reversed).reverse());
  }
  const outline: Edge[] = [];
  for (let k = 0; k < n; k++) {
    const face = faces[k] as Edge;
    const from = starts[k] ?? 0;
    const to = ends[k] ?? face.length;
    if (to - from > TOLERANCE)
      outline.push(
        endingAt(partBetween(face, from, to), ...(corners[k] ?? [])),
      );
    outline.push(...(paths[k] ?? []));
  }
  return tidied(outline);
}

/**
 * An outline with any break between one edge's end and the next's start closed by a segment, as
 * where a face runs back past its wall's square end, and with segments that run on in one line
 * made one.
 */
function tidied(edges: Edge[]): Edge[] {
  const closed: Edge[] = [];
  for (const edge of edges) {
    const last = closed[closed.length - 1];
    if (last !== undefined && !coincide(last.end, edge.start)) {
      closed.push(segment(last.end, edge.start));
    }
    closed.push(edge);
  }
  const first = closed[0];
  const last = closed[closed.length - 1];
  if (
    first !== undefined &&
    last !== undefined &&
    !coincide(last.end, first.start)
  ) {
    closed.push(segment(last.end, first.start));
  }
  const merged: Edge[] = [];
  for (const edge of closed) {
    const previous = merged[merged.length - 1];
    if (previous !== undefined && inLine(previous, edge)) {
      merged[merged.length - 1] = segment(previous.start, edge.end);
    } else {
      merged.push(edge);
    }
  }
  const head = merged[0];
  const tail = merged[merged.length - 1];
  if (
    merged.length > 2 &&
    head !== undefined &&
    tail !== undefined &&
    inLine(tail, head)
  ) {
    merged.splice(merged.length - 1, 1);
    merged[0] = segment(tail.start, head.end);
  }
  return merged;
}

function inLine(a: Edge, b: Edge): boolean {
  return (
    a.shape === "segment" &&
    b.shape === "segment" &&
    Math.abs(cross(sub(a.end, a.start), sub(b.end, b.start))) <=
      1e-9 * a.length * b.length &&
    dot(sub(a.end, a.start), sub(b.end, b.start)) > 0
  );
}

/** The clear interior of a space. */
export function clearInterior(
  plan: Plan,
  walls: Walls,
  space: PlanSpace,
  byEdge: Map<number, Length[]> | undefined,
): ClearInterior {
  const lengths = lengthsOf(space, byEdge);
  const floor = space.floor;
  const top = highestTop(plan, space);
  if (top - floor <= TOLERANCE) return { space: space.id, slices: [] };
  const heights = [floor, top];
  for (const { stretch } of lengths) {
    for (const band of walls.stretches[stretch]?.bands ?? []) {
      const zs = [lowest(band.base), highest(band.base)];
      if (band.top !== undefined) zs.push(lowest(band.top), highest(band.top));
      for (const z of zs) {
        if (z > floor + TOLERANCE && z < top - TOLERANCE) heights.push(z);
      }
    }
  }
  heights.sort((a, b) => a - b);
  const slices: InteriorSlice[] = [];
  let previous: { halves: number[]; slice: InteriorSlice } | undefined;
  for (let k = 1; k < heights.length; k++) {
    const base = heights[k - 1] as number;
    const high = heights[k] as number;
    if (high - base <= TOLERANCE) continue;
    const halves = lengths.map((l) =>
      l.stretch < 0 ? 0 : thicknessIn(walls, l.stretch, base, high) / 2,
    );
    if (
      previous?.halves.every((h, i) => Math.abs(h - (halves[i] ?? 0)) < 1e-9)
    ) {
      if (Number.isFinite(high)) previous.slice.top = high;
      else delete previous.slice.top;
      continue;
    }
    const slice: InteriorSlice = { base, outline: inset(lengths, halves) };
    if (Number.isFinite(high)) slice.top = high;
    slices.push(slice);
    previous = { halves, slice };
  }
  return { space: space.id, slices };
}
