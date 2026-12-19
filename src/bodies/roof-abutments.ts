import { segment } from "../model/edges.ts";
import {
  arrange,
  inRing,
  type Ring,
  ringSegments,
} from "../layout/arrangement.ts";
import { holeFaces, holeShape, onStraight } from "../layout/holes.ts";
import { clipFace } from "../layout/roof-geometry.ts";
import type { Vec3 } from "../look.ts";
import { placePoint } from "../model/region.ts";
import { isConvex, meetings } from "../model/shape.ts";
import { near, TOLERANCE } from "../model/tolerance.ts";
import type { Roof } from "../model/types.ts";
import {
  add,
  dot,
  left,
  normalise,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";
import { heightAt } from "../walls/profiles.ts";
import { type RoofSurface, surfaceAlong } from "../walls/roofs.ts";
import type { Layout } from "./layout.ts";
import type { Placed } from "./opening-checks.ts";

export interface RoofCut {
  at: Point;
  end: Point;
  inward: Point;
  limitStart: boolean;
  limitEnd: boolean;
  offset: number;
  clearance: number;
  /** The exposed run requiring flashing, in the same direction as the cut. */
  flashing: [Point, Point];
}

/** Finds the wall face for each authored abutment, in the plot's frame. */
export function roofCuts(
  layout: Layout,
  roof: Roof,
  surface: RoofSurface,
  placed: Placed[],
): RoofCut[] {
  const cuts: RoofCut[] = [];
  for (const [index, number] of (roof.abutments ?? []).entries()) {
    const edge = surface.outline[number];
    if (edge?.shape !== "segment" || edge.length <= TOLERANCE) continue;
    const path = `${roof.path}/abutments/${index}`;
    if (
      !surface.planes ||
      !surface.outline.every((e) => e.shape === "segment") ||
      !isConvex(surface.outline)
    ) {
      layout.report(
        roof.id,
        path,
        "abutments need a convex roof made of planes on a straight-edged outline",
      );
      continue;
    }
    const along = normalise(sub(edge.end, edge.start));
    const inward = left(along);
    const across = (p: Point) => dot(sub(p, edge.start), inward);
    const station = (p: Point) => dot(sub(p, edge.start), along);
    const collinear = surface.outline.filter(
      (e) => e !== edge && near(across(e.start), 0) && near(across(e.end), 0),
    );
    const limitStart = collinear.some((e) => near(station(e.end), 0));
    const limitEnd = collinear.some((e) => near(station(e.start), edge.length));
    const sides = [
      surface.outline.at(number - 1),
      surface.outline[(number + 1) % surface.outline.length],
    ];
    const faces = new Map<number, { range: Span; backing: Backing[] }>();
    const holes = placed.flatMap((p) => {
      if (p.masonry || !onStraight(p)) return [];
      return holeFaces(holeShape(p, "full"))
        .filter((face) => dot(face.along, along) < -1 + 1e-8)
        .map(({ points }) =>
          points.map(([x, y, z]): Vec3 => [station([x, y]), across([x, y]), z]),
        );
    });
    for (const pieces of layout.pieces) {
      for (const piece of pieces) {
        const { body } = piece;
        const stretch = layout.walls.stretches[body.stretch];
        if (body.is !== "wall" || stretch?.edge.shape !== "segment") continue;
        const centre = stretch.edge;
        for (const face of piece.outline) {
          if (face.shape !== "segment") continue;
          const offset = across(face.start);
          if (!near(offset, across(face.end)) || offset < -1e-8) continue;
          if (
            !near(offset, across(centre.start) + body.thickness / 2) ||
            !near(offset, across(centre.end) + body.thickness / 2) ||
            !(near(offset, 0) || near(offset, body.thickness / 2))
          )
            continue;
          const key =
            [...faces.keys()].find((value) => near(value, offset)) ?? offset;
          let candidate = faces.get(key);
          if (candidate === undefined) {
            const range = cutRange(surface, across, station, key);
            if (!range) continue;
            if (limitStart) range[0] = Math.max(range[0], 0);
            if (limitEnd) range[1] = Math.min(range[1], edge.length);
            if (range[1] - range[0] <= TOLERANCE) continue;
            candidate = { range, backing: [] };
            faces.set(key, candidate);
          }
          const [low, high] = candidate.range;
          const from = Math.max(low, station(face.end));
          const to = Math.min(high, station(face.start));
          if (to <= from) continue;
          const at = add(edge.start, scale(inward, key));
          const onCut = (t: number) => add(at, scale(along, t));
          const run = segment(onCut(low), onCut(high));
          const height = surfaceAlong(surface, run);
          const axis = normalise(sub(centre.end, centre.start));
          const onWall = (p: Point) => dot(sub(p, centre.start), axis);
          const start = onWall(at);
          const direction = dot(along, axis);
          const stations = [
            from,
            to,
            ...height.map((k) => k.at + low),
            ...[...body.base, ...(body.top ?? [])].map(
              (k) => (k.at - start) / direction,
            ),
          ]
            .filter((t) => from <= t && t <= to)
            .sort((a, b) => a - b);
          const clearances = (t: number) => {
            const z = heightAt(height, t - low);
            const s = onWall(onCut(t));
            return [
              z - piece.base,
              z - heightAt(body.base, s),
              piece.top - z,
              body.top ? heightAt(body.top, s) - z : Infinity,
            ] as const;
          };
          candidate.backing.push({
            stations,
            clearances,
            height: (t) => heightAt(height, t - low),
            holes: holes.filter((ring) => near(ring[0]?.[1] ?? Infinity, key)),
          });
        }
      }
    }
    const matches = [...faces].flatMap(([offset, { range, backing }]) => {
      const origin = add(edge.start, scale(inward, offset));
      const point = (t: number) => add(origin, scale(along, t));
      const run = segment(point(range[0]), point(range[1]));
      const flashing: Span = [
        limitStart
          ? range[0]
          : sideWallEnd(layout, surface, sides[0], run, placed, false) +
            range[0],
        limitEnd
          ? range[1]
          : range[1] -
            sideWallEnd(layout, surface, sides[1], run, placed, true),
      ];
      if (flashing[1] - flashing[0] <= TOLERANCE) return [];
      const clearance = solidHeight(flashing, backing);
      return clearance > TOLERANCE
        ? [{ offset, range, point, flashing, clearance }]
        : [];
    });
    if (matches.length !== 1) {
      layout.report(
        roof.id,
        path,
        matches.length === 0
          ? "no wall face rises above the roof along this whole edge"
          : "more than one wall face rises above the roof along this edge",
      );
      continue;
    }
    const { offset, range, point, flashing, clearance } =
      matches[0] as (typeof matches)[number];
    cuts.push({
      at: point(range[0]),
      end: point(range[1]),
      inward,
      limitStart,
      limitEnd,
      offset,
      clearance: clearance - TOLERANCE,
      flashing: [point(flashing[0]), point(flashing[1])],
    });
  }
  return cuts;
}

type Span = [number, number];

/** Only solid portions of a roof's own side wall can close the end of a joint. */
function sideWallEnd(
  layout: Layout,
  surface: RoofSurface,
  side: (typeof surface.outline)[number] | undefined,
  cut: ReturnType<typeof segment>,
  placed: Placed[],
  reverse: boolean,
): number {
  if (side?.shape !== "segment") return 0;
  const run = reverse ? segment(cut.end, cut.start) : cut;
  const axis = normalise(sub(run.end, run.start));
  const sideNormal = left(normalise(sub(side.end, side.start)));
  const height = surfaceAlong(surface, run);
  const spans: Span[] = [];
  for (const pieces of layout.pieces) {
    for (const piece of pieces) {
      const { body } = piece;
      const stretch = layout.walls.stretches[body.stretch];
      const centre = stretch?.edge;
      if (
        body.is !== "wall" ||
        !body.derived ||
        centre?.shape !== "segment" ||
        !near(dot(sub(centre.start, side.start), sideNormal), 0) ||
        !near(dot(sub(centre.end, side.start), sideNormal), 0)
      )
        continue;
      const wallAxis = normalise(sub(centre.end, centre.start));
      const s = (t: number) =>
        dot(sub(add(run.start, scale(axis, t)), centre.start), wallAxis);
      const rate = dot(axis, wallAxis);
      const stations = [
        0,
        run.length,
        ...piece.outline.flatMap((e) =>
          meetings(run, e).map((p) => dot(sub(p, run.start), axis)),
        ),
        ...height.map((k) => k.at),
        ...(Math.abs(rate) > 1e-8
          ? [...body.base, ...(body.top ?? [])].map((k) => (k.at - s(0)) / rate)
          : []),
      ]
        .filter((t) => t >= 0 && t <= run.length)
        .sort((a, b) => a - b);
      for (let i = 1; i < stations.length; i++) {
        const a = stations[i - 1] as number;
        const b = stations[i] as number;
        if (
          b <= a ||
          placePoint(
            add(run.start, scale(axis, (a + b) / 2)),
            piece.outline,
          ) === "outside"
        )
          continue;
        const za = heightAt(height, a);
        const zb = heightAt(height, b);
        if (
          placed.some(
            (p) =>
              p.stretch === stretch &&
              p.low <= Math.max(za, zb) + TOLERANCE &&
              p.high >= Math.min(za, zb) - TOLERANCE &&
              p.spot.at - p.half <= Math.max(s(a), s(b)) + TOLERANCE &&
              p.spot.at + p.half >= Math.min(s(a), s(b)) - TOLERANCE,
          )
        )
          continue;
        const solid = intersectLinear(a, b, (t) => {
          const z = heightAt(height, t);
          return [
            z - Math.max(piece.base, heightAt(body.base, s(t))) + TOLERANCE,
            Math.min(
              piece.top,
              body.top ? heightAt(body.top, s(t)) : Infinity,
            ) -
              z +
              TOLERANCE,
          ];
        });
        if (solid) spans.push(solid);
      }
    }
  }
  const end = coveredEnd(spans, 0);
  return end > TOLERANCE ? end : 0;
}

interface Backing {
  stations: number[];
  height: (t: number) => number;
  clearances: (t: number) => readonly number[];
  holes: Vec3[][];
}

/** Height of the first gap across the union of wall faces, measured from the roof. */
function solidHeight([from, to]: Span, backing: Backing[]): number {
  const limit = 1;
  const ground: Ring = [
    [from, 0],
    [to, 0],
    [to, limit],
    [from, limit],
  ];
  const solids: Ring[] = [];
  const openings: Ring[] = [];
  const ring = (points: Vec3[]): Ring => points.map(([x, y]) => [x, y]);
  for (const { stations, height, clearances, holes } of backing) {
    for (let i = 1; i < stations.length; i++) {
      const a = Math.max(from, stations[i - 1] as number);
      const b = Math.min(to, stations[i] as number);
      if (b <= a) continue;
      let face: Vec3[] = [
        [a, 0, 0],
        [b, 0, 0],
        [b, limit, 0],
        [a, limit, 0],
      ];
      for (const [j, value] of clearances(a).entries()) {
        if (value === Infinity) continue;
        const slope = ((clearances(b)[j] as number) - value) / (b - a);
        face = clipFace(
          face,
          ([t, h]) => value + slope * (t - a) + (j < 2 ? h : -h),
        );
      }
      if (face.length < 3) continue;
      solids.push(ring(face));
      for (const hole of holes) {
        const section = clipFace(
          clipFace(hole, ([t]) => t - a),
          ([t]) => b - t,
        );
        const relative = section.map(([t, , z]): Vec3 => [t, z - height(t), 0]);
        const inside = clipFace(
          clipFace(relative, ([, z]) => z),
          ([, z]) => limit - z,
        );
        if (inside.length >= 3) openings.push(ring(inside));
      }
    }
  }
  const faces = arrange(ringSegments([ground, ...solids, ...openings]));
  let clearance = limit;
  for (const { sample, outer } of faces) {
    if (!inRing(sample, ground)) continue;
    if (
      solids.some((solid) => inRing(sample, solid)) &&
      !openings.some((hole) => inRing(sample, hole))
    )
      continue;
    clearance = Math.min(clearance, ...outer.map(([, z]) => z));
  }
  return clearance;
}

/** Clips one station interval by linear constraints on height. */
function intersectLinear(
  a: number,
  b: number,
  values: (t: number) => readonly number[],
): Span | undefined {
  let from = a;
  let to = b;
  const next = values(b);
  for (const [j, first] of values(a).entries()) {
    const last = next[j] as number;
    if (first < 0 && last < 0) return undefined;
    if (first < 0)
      from = Math.max(from, a + ((b - a) * first) / (first - last));
    if (last < 0) to = Math.min(to, a + ((b - a) * first) / (first - last));
  }
  return to > from ? [from, to] : undefined;
}

/** The extremes of a straight cut across the authored outline. */
function cutRange(
  surface: RoofSurface,
  across: (p: Point) => number,
  station: (p: Point) => number,
  offset: number,
): Span | undefined {
  const hits = surface.outline.flatMap(({ start, end }) => {
    const a = across(start) - offset;
    const b = across(end) - offset;
    if (Math.abs(a) < 1e-8) return [station(start)];
    if (a * b < 0)
      return [station(start) + ((station(end) - station(start)) * a) / (a - b)];
    return [];
  });
  const low = Math.min(...hits);
  const high = Math.max(...hits);
  return high - low > TOLERANCE &&
    surface.outline.some((e) => across(e.start) > offset + TOLERANCE)
    ? [low, high]
    : undefined;
}

function coveredEnd(spans: Span[], start: number): number {
  let end = start;
  for (const [from, to] of spans.sort(([a], [b]) => a - b)) {
    if (from > end + TOLERANCE) break;
    end = Math.max(end, to);
  }
  return end;
}
