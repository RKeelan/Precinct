/** Describes the visible wall surfaces independently of a look. */
import { arcadeName } from "../bodies/arcades.ts";
import type { Body } from "../bodies/types.ts";
import { bodyHeightsAt } from "../bodies/junctions.ts";
import { reachesOver, topAt } from "../bodies/interiors.ts";
import { bodiesOn } from "../bodies/layout.ts";
import { newell } from "../mesh/vec3.ts";
import { type Edge, stationAt } from "../model/edges.ts";
import type {
  Layout,
  MeshData,
  Piece,
  Placement,
  RoofPlacement,
  Side,
  Vec3,
  WallBoundary,
  WallFace,
  WallHole,
  WallJunction,
  WallRun,
  WallStorey,
} from "../look.ts";
import type { ConstructionBand } from "../model/types.ts";
import {
  add,
  cross,
  degreesOf,
  direction,
  dot,
  left,
  normalise,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";
import { type Box, boxesMeet, boxOfPoints, pointBox } from "../walls/box.ts";
import { type Extent, ExtentIndex, finderOf } from "../walls/extent-index.ts";
import type { Stretch } from "../walls/types.ts";
import { constructionAt } from "../walls/construction.ts";
import { heightAt } from "../walls/profiles.ts";
import { planeHeight } from "../walls/roofs.ts";
import {
  arrange,
  type Face,
  inFace,
  ringSegments,
  ringArea,
  type Ring,
  SNAP,
} from "./arrangement.ts";
import {
  buildingFor,
  type Context,
  markBeyondBoundary,
  markOf,
  slabBearingAlong,
} from "./context.ts";
import { type HoleFrame, holePoint } from "./holes.ts";
import { seedOf } from "./placements.ts";
import {
  clipCover,
  eavesOf,
  overhangEdge,
  ROOF_COVER_HEIGHT,
  roofPointToPlot,
} from "./roof-geometry.ts";
import type { Owner } from "./shell.ts";

export const MAX_PROJECTION = 0.06;

/**
 * How far apart two faces' ranges of heights are before they count as apart, in metres. More than
 * any margin that `reserveWallFaces` allows between faces.
 */
const APART = 0.01;

interface RunMeasure {
  run: WallRun;
  stretches: number[];
  /** Station at local x = 0 and its signed rate along the curved stretch. */
  arc?: { start: number; rate: number };
}

export interface VisibleFace {
  face: Face;
  body: Body;
  owner: Owner;
  facing: 1 | -1;
  bands?: ConstructionBand[];
  facet?: CurvedFacet;
}

/** A trimmed face chord and its interval on the stretch's centreline. */
export interface CurvedFacet {
  a: Point;
  b: Point;
  from: number;
  to: number;
}

export interface PlaneHole {
  ring: Ring;
  facing: 1 | -1;
  frame: Pick<
    HoleFrame,
    | "x"
    | "y"
    | "origin"
    | "front"
    | "back"
    | "filling"
    | "inset"
    | "depth"
    | "through"
  >;
  feature: string;
  kind?: string;
  head: WallHole["head"];
  wall: Stretch | string;
  /** Whether it is a bay of an arcade. */
  bay?: true;
  /** Notes a part of the wall's face that the hole takes away. */
  take: (triangles: readonly [Point, Point, Point][]) => void;
}

const pointKey = (p: Point) => p.join(",");
export const edgeKey = (a: Point, b: Point) => `${pointKey(a)}:${pointKey(b)}`;
const ringsOf = (f: Face) => [f.outer, ...f.holes];

function tangentAlong(edge: Edge, point: Point): Point {
  if (edge.shape === "segment") return normalise(sub(edge.end, edge.start));
  return scale(normalise(left(sub(point, edge.centre))), Math.sign(edge.sweep));
}

function sharedEdge(a: Point, b: Point, c: Point, d: Point): boolean {
  const along = normalise(sub(b, a));
  const p = sub(c, a),
    q = sub(d, a);
  if (Math.abs(cross(along, p)) > SNAP || Math.abs(cross(along, q)) > SNAP)
    return false;
  const x = dot(p, along),
    y = dot(q, along);
  return (
    Math.min(dot(sub(b, a), along), Math.max(x, y)) -
      Math.max(0, Math.min(x, y)) >
    SNAP
  );
}

function centre(points: Ring): Point {
  return scale(points.reduce(add, [0, 0] as Point), 1 / points.length);
}

/** Cancels the shared edges of adjacent cells, leaving the outline and cuts. */
function join(cells: Face[]): Face[] {
  const edges = new Map<string, [Point, Point]>();
  for (const cell of cells) {
    for (const [a, b] of ringSegments(ringsOf(cell))) {
      if (!edges.delete(edgeKey(b, a))) edges.set(edgeKey(a, b), [a, b]);
    }
  }
  const cellsNear = finderOf(cells, (cell) => boxOfPoints(cell.outer));
  return arrange([...edges.values()]).filter(
    (face) =>
      cellsNear(pointBox(face.sample)).some((cell) =>
        inFace(face.sample, cell),
      ) ||
      cellsNear(boxOfPoints(face.outer)).some((cell) =>
        inFace(cell.sample, face),
      ),
  );
}

/** The faces of the walls, which are numbered in order. */
export interface WallFaces {
  count: number;
  /** The description of each face, left out where nothing needs them. */
  described?: WallFace[];
}

/** Groups visibility cells while keeping the ordinary shell's triangulation and attribution. */
export function describeFaces(
  context: Context,
  direction: Point,
  offset: number,
  holes: PlaneHole[],
  visible: VisibleFace[],
  result: WallFaces,
): (region: VisibleFace, buffer: string, points: Ring) => number | undefined {
  const across = left(direction);
  const onPlane = (u: number) =>
    add(scale(direction, u), scale(across, offset));
  const groups = new Map<
    string,
    { region: VisibleFace; face: Face; back: Side }[]
  >();
  const ids = new Map<
    VisibleFace,
    { buffer: string; outline: Face; id: number }[]
  >();
  const bufferAt = ({ owner, bands }: VisibleFace, z: number) =>
    `construction:${constructionAt(owner.buffer.slice("construction:".length), bands, z)}`;
  const bandLines = [
    ...new Set(visible.flatMap((v) => v.bands?.map((b) => b.from) ?? [])),
  ];
  // Split all the cells on the same lines, so a boundary cancels even across a junction fill.
  const cells =
    bandLines.length === 0
      ? visible.map((region) => ({ region, face: region.face }))
      : (() => {
          const edges = ringSegments(visible.flatMap((v) => ringsOf(v.face)));
          const lo = Math.min(...edges.map(([p]) => p[0]));
          const hi = Math.max(...edges.map(([p]) => p[0]));
          for (const z of bandLines)
            edges.push([
              [lo, z],
              [hi, z],
            ]);
          return arrange(edges).flatMap((face) => {
            const region = visible.find((v) => inFace(face.sample, v.face));
            return region === undefined ? [] : [{ region, face }];
          });
        })();
  for (const { region, face } of cells) {
    const { owner, facing, body } = region;
    const stretch = context.bodies.walls.stretches[body.stretch] as Stretch;
    const band = stretch.bands[body.band];
    const p = onPlane(face.sample[0]);
    const backRight =
      dot(tangentAlong(stretch.edge, p), direction) * facing > 0;
    const opposite = backRight ? band?.right : band?.left;
    const back =
      opposite === undefined
        ? (markBeyondBoundary(
            context,
            add(p, scale(across, -facing * body.thickness)),
            scale(across, -facing),
            face.sample[1],
          ) ?? "outside")
        : markOf(context, opposite);
    const key = JSON.stringify([
      owner.feature,
      owner.facingSpace,
      owner.side,
      owner.part,
      facing,
      body.thickness,
      back,
      bufferAt(region, face.sample[1]),
    ]);
    const group = groups.get(key) ?? [];
    group.push({ region, face, back });
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const itemsNear = finderOf(group, ({ face }) => boxOfPoints(face.outer));
    for (const outline of join(group.map((item) => item.face))) {
      const included = itemsNear(boxOfPoints(outline.outer)).filter((item) =>
        inFace(item.face.sample, outline),
      );
      const first = included[0];
      if (first === undefined) continue;
      const id = result.count++;
      const buffer = bufferAt(first.region, first.face.sample[1]);
      result.described?.push(
        describe(
          context,
          direction,
          onPlane,
          holes,
          outline,
          included.map((v) => v.region),
          buffer,
          first.back,
        ),
      );
      for (const { region } of included) {
        const entries = ids.get(region) ?? [];
        if (!entries.some((entry) => entry.id === id))
          entries.push({ buffer, outline, id });
        ids.set(region, entries);
      }
    }
  }
  return (region, buffer, points) => {
    const candidates = ids
      .get(region)
      ?.filter((entry) => entry.buffer === buffer);
    return candidates?.length === 1
      ? candidates[0]?.id
      : candidates?.find((entry) => inFace(centre(points), entry.outline))?.id;
  };
}

function describe(
  context: Context,
  direction: Point,
  onPlane: (u: number) => Point,
  holes: PlaneHole[],
  polygon: Face,
  regions: VisibleFace[],
  buffer: string,
  back: Side,
): WallFace {
  const first = regions[0] as VisibleFace;
  const { body, owner, facing } = first;
  const { walls } = context.bodies;
  const stretch = walls.stretches[body.stretch] as Stretch;
  const sign = -facing;
  const axis = scale(direction, sign);
  const lo = Math.min(...polygon.outer.map((p) => p[0]));
  const hi = Math.max(...polygon.outer.map((p) => p[0]));
  const base = Math.min(...polygon.outer.map((p) => p[1]));
  const top = Math.max(...polygon.outer.map((p) => p[1]));
  const u = sign === 1 ? lo : hi;
  const origin = onPlane(u);
  const local = ([x, z]: Point): Point => [(x - u) * sign, z - base];
  const localRing = (ring: Ring) =>
    sign === 1 ? ring.map(local) : ring.map(local).reverse();
  const outline = localRing(polygon.outer);
  const party = owner.part === "party";
  const projection =
    context.lod.level === "full" && !party ? MAX_PROJECTION : 0;
  const run = runOf(context, body, axis, origin, first.facet);
  const storeys = storeysOf(
    context,
    run.stretches,
    axis,
    origin,
    hi - lo,
    base,
    run.arc,
    body.thickness,
  );
  const junctions = junctionsOf(
    context,
    run.stretches,
    axis,
    origin,
    base,
    top,
    hi - lo,
  );
  const edges = ringSegments(ringsOf(polygon));
  const matchingHoles = holes.filter(
    (h) =>
      h.facing === facing &&
      Math.min(...h.ring.map((p) => p[0])) < hi &&
      Math.max(...h.ring.map((p) => p[0])) > lo &&
      Math.min(...h.ring.map((p) => p[1])) < top &&
      Math.max(...h.ring.map((p) => p[1])) > base &&
      run.stretches.some(
        (s) =>
          walls.stretches[s] === h.wall ||
          (typeof h.wall === "string" &&
            walls.stretches[s]?.bands.some(
              (b) =>
                b.stands.is === "arcade" && arcadeName(b.stands) === h.wall,
            )),
      ) &&
      ringSegments([h.ring]).some(([a, b]) =>
        edges.some(([c, d]) => sharedEdge(a, b, c, d)),
      ),
  );
  const boundaries = boundariesOf(
    context,
    polygon,
    local,
    regions,
    storeys,
    junctions,
    matchingHoles,
    origin,
    axis,
  );
  const leftSide =
    dot(axis, tangentAlong(stretch.edge, onPlane((hi + lo) / 2))) < 0;
  const reversed = stretch.freeWall?.reversed ?? false;
  const near = leftSide ? "left" : "right";
  const band = stretch.bands[body.band];
  const stands = band?.stands;
  const owningSpace =
    stands && stands.is !== "open" && stands.source.by !== "free-wall"
      ? stands.source.space
      : undefined;
  const face = body.derived
    ? owningSpace !== undefined && band?.[near] === owningSpace
      ? "inside"
      : "outside"
    : leftSide !== reversed
      ? "left"
      : "right";
  const building = buildingFor(context, owner.feature);
  return {
    feature: owner.feature,
    building,
    buildingSeed: seedOf(building),
    construction: buffer.slice("construction:".length),
    frame: { origin: [...origin, base], rotation: degreesOf(axis) },
    thickness: body.thickness,
    outline,
    cuts: polygon.holes.map(localRing).sort(compareRings),
    holes: matchingHoles
      .map((h) => describeHole(h, direction, local))
      .map((hole) => ({ hole, x: Math.min(...hole.profile.map(([x]) => x)) }))
      .sort((a, b) => a.x - b.x || a.hole.feature.localeCompare(b.hole.feature))
      .map(({ hole }) => hole),
    side: owner.side,
    back,
    face,
    party,
    run: run.run,
    storeys,
    boundaries,
    junctions,
    lod: context.lod.level,
    seed: seedOf(owner.feature),
    projection,
    flat: [],
  };
}

function compareRings(a: Ring, b: Ring): number {
  const left = (ring: Ring) => Math.min(...ring.map(([x]) => x));
  const bottom = (ring: Ring) => Math.min(...ring.map(([, z]) => z));
  return left(a) - left(b) || bottom(a) - bottom(b);
}

function convexHull(points: Ring): Ring {
  const half = (sorted: Ring) => {
    const chain: Ring = [];
    for (const p of sorted) {
      while (chain.length >= 2) {
        const a = chain[chain.length - 2] as Point;
        const b = chain[chain.length - 1] as Point;
        if (cross(sub(b, a), sub(p, b)) > 0) break;
        chain.pop();
      }
      chain.push(p);
    }
    return chain.slice(0, -1);
  };
  const sorted = points.toSorted(([x, z], [u, v]) => x - u || z - v);
  return [...half(sorted), ...half(sorted.reverse())];
}

function describeHole(
  hole: PlaneHole,
  direction: Point,
  local: (p: Point) => Point,
): WallHole {
  const { frame } = hole;
  const front = dot(frame.x, direction) * hole.facing < 0;
  const map = (ring: Ring, depth: number) =>
    ring.map((p) => {
      const [x, y, z] = holePoint(frame, p, depth);
      return local([dot([x, y], direction), z]);
    });
  const opposite = front ? frame.back : frame.front;
  return {
    feature: hole.feature,
    kind: hole.kind,
    head: hole.head,
    through: frame.through,
    front,
    profile: hole.ring.map(local),
    filling: map(frame.filling, frame.inset),
    opposite:
      opposite === undefined
        ? undefined
        : map(opposite, front ? frame.depth : 0),
    inset: front ? frame.inset : frame.depth - frame.inset,
    depth: frame.depth,
  };
}

function stretchKey(s: Stretch): string {
  return [
    ...s.edges.map((e) => `${e.space}:${e.edge}`).sort(),
    ...(s.freeWall === undefined
      ? []
      : [`${s.freeWall.wall}:${s.freeWall.edge}`]),
  ].join("/");
}

function owningEdge(stretch: Stretch, body: Body) {
  const stands = stretch.bands[body.band]?.stands;
  if (!stands || stands.is === "open") return undefined;
  const { source } = stands;
  if (source.by === "free-wall") {
    const edge = stretch.freeWall;
    return edge === undefined ? undefined : { ...edge, id: edge.wall };
  }
  const edge = stretch.edges.find(
    (e) =>
      e.space === source.space &&
      (source.by !== "entry" || e.edge === source.edge),
  );
  return edge === undefined ? undefined : { ...edge, id: edge.space };
}

function curvedRun(
  context: Context,
  body: Body,
  axis: Point,
  origin: Point,
  facet: CurvedFacet,
): RunMeasure {
  const { walls } = context.bodies;
  const stretch = walls.stretches[body.stretch] as Stretch;
  const { edge } = stretch;
  if (edge.shape !== "arc") throw new Error("Expected a curved stretch");
  const authored = owningEdge(stretch, body);
  const parts = walls.stretches.flatMap((s) => {
    if (s.edge.shape !== "arc" || authored === undefined) return [];
    const part =
      "wall" in authored
        ? s.freeWall
        : s.edges.find(
            (e) => e.space === authored.id && e.edge === authored.edge,
          );
    return part !== undefined &&
      part.edge === authored.edge &&
      (!("wall" in part) || part.wall === authored.id)
      ? [part]
      : [];
  });
  const first = Math.min(authored?.from ?? 0, ...parts.map((p) => p.from));
  const last = Math.max(authored?.to ?? edge.length, ...parts.map((p) => p.to));
  const { a, b, from, to } = facet;
  const rate = (to - from) / dot(sub(b, a), axis);
  const start = from + dot(sub(origin, a), axis) * rate;
  const reversed = authored?.reversed ?? false;
  const id = JSON.stringify([
    authored?.id ?? body.name,
    authored?.edge ?? body.stretch,
    edge.centre,
    edge.radius,
    body.thickness,
  ]);
  return {
    stretches: [body.stretch],
    arc: { start, rate },
    run: {
      id,
      seed: seedOf(id),
      length: last - first,
      start:
        (reversed
          ? (authored?.to ?? last) - start
          : (authored?.from ?? first) + start) - first,
      direction: rate * (reversed ? -1 : 1) < 0 ? -1 : 1,
      scale: Math.abs(rate),
    },
  };
}

function runOf(
  context: Context,
  body: Body,
  axis: Point,
  origin: Point,
  facet: CurvedFacet | undefined,
): RunMeasure {
  const { walls } = context.bodies;
  const { edge } = walls.stretches[body.stretch] as Stretch;
  if (facet !== undefined) return curvedRun(context, body, axis, origin, facet);
  const indices = new Set([body.stretch]);
  for (const i of indices) {
    const s = walls.stretches[i] as Stretch;
    for (const node of [s.start, s.end]) {
      for (const end of walls.adjacency[node] ?? []) {
        if (
          indices.has(end.stretch) ||
          Math.abs(cross(axis, end.tangent)) > 1e-6
        )
          continue;
        if (
          walls.stretches[end.stretch]?.edge.shape === "segment" &&
          bodiesOn(context.bodies, end.stretch).some(
            (b) => b.thickness === body.thickness,
          )
        )
          indices.add(end.stretch);
      }
    }
  }
  const stretches = [...indices].sort((a, b) => {
    const left = walls.stretches[a] as Stretch,
      right = walls.stretches[b] as Stretch;
    return (
      stretchKey(left).localeCompare(stretchKey(right)) ||
      pointKey(left.edge.start).localeCompare(pointKey(right.edge.start))
    );
  });
  const [first] = [...indices]
    .sort((a, b) => a - b)
    .flatMap((i) => bodiesOn(context.bodies, i))
    .filter((b) => b.thickness === body.thickness)
    .flatMap((b) => {
      const stretch = walls.stretches[b.stretch] as Stretch;
      const owner = owningEdge(stretch, b);
      return owner === undefined ? [] : [{ stretch, owner }];
    })
    .sort(
      (a, b) =>
        a.owner.id.localeCompare(b.owner.id) || a.owner.edge - b.owner.edge,
    );
  const chosen = first?.stretch.edge ?? edge;
  const forward = scale(
    tangentAlong(chosen, chosen.start),
    first?.owner.reversed ? -1 : 1,
  );
  const ends = stretches
    .flatMap((i) => {
      const { start, end } = (walls.stretches[i] as Stretch).edge;
      return [start, end];
    })
    .sort((a, b) => dot(a, forward) - dot(b, forward));
  const start = dot(ends[0] as Point, forward);
  const end = dot(ends.at(-1) as Point, forward);
  const id = JSON.stringify([
    [
      ...new Set(
        stretches.map((i) => stretchKey(walls.stretches[i] as Stretch)),
      ),
    ],
    ends[0],
    ends.at(-1),
    body.thickness,
  ]);
  return {
    stretches,
    run: {
      id,
      seed: seedOf(id),
      length: end - start,
      start: dot(origin, forward) - start,
      direction: dot(axis, forward) >= 0 ? 1 : -1,
      scale: 1,
    },
  };
}

function storeysOf(
  context: Context,
  stretches: number[],
  axis: Point,
  origin: Point,
  width: number,
  base: number,
  arc: RunMeasure["arc"],
  thickness: number,
): WallStorey[] {
  const { walls, plan } = context.bodies;
  const xOf = (s: Stretch, at: number): number =>
    arc === undefined
      ? dot(sub(stationAt(s.edge, at).point, origin), axis)
      : (at - arc.start) / arc.rate;
  const ranges = new Map<
    string,
    { side: WallStorey["side"]; from: number; to: number }
  >();
  for (const i of stretches) {
    const s = walls.stretches[i] as Stretch;
    const a = xOf(s, 0);
    const b = xOf(s, s.edge.length);
    const from = Math.max(0, Math.min(a, b));
    const to = Math.min(width, Math.max(a, b));
    if (to - from <= 1e-6) continue;
    for (const e of s.edges) {
      const side = b > a === (e.side === "right") ? "near" : "far";
      const previous = ranges.get(e.space);
      ranges.set(e.space, {
        side,
        from: Math.min(previous?.from ?? from, from),
        to: Math.max(previous?.to ?? to, to),
      });
    }
  }
  return [...ranges]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([id, range]) => {
      const space = plan.spaceById.get(id);
      if (space === undefined) return [];
      const xs = new Set([range.from, range.to]);
      const adjoining = stretches
        .map((i) => walls.stretches[i] as Stretch)
        .filter((s) => s.edges.some((e) => e.space === id));
      for (const s of adjoining) {
        for (const at of [0, s.edge.length]) {
          const x = xOf(s, at);
          if (x > range.from && x < range.to) xs.add(x);
        }
        for (const roof of s.roofs) {
          for (const { at } of roof.surface) {
            const x = xOf(s, at);
            if (x > range.from && x < range.to) xs.add(x);
          }
        }
      }
      const profile = (height: (x: number) => number): Ring =>
        [...xs].sort((a, b) => a - b).map((x) => [x, height(x) - base]);
      const ceiling = space.space.ceiling;
      const underside = adjoining.flatMap((s) => {
        const start = xOf(s, 0);
        const end = xOf(s, s.edge.length);
        const from = Math.max(range.from, Math.min(start, end));
        const to = Math.min(range.to, Math.max(start, end));
        if (to - from <= SNAP) return [];
        const offset = range.side === "near" ? -0.003 : thickness + 0.003;
        const line = add(origin, scale(left(axis), offset));
        const point = (x: number) => add(line, scale(axis, x));
        const breaks = (s.slabs.get(id) ?? []).map(
          ({ at }) => start + ((end - start) * at) / s.edge.length,
        );
        return slabBearingAlong(
          context,
          space,
          line,
          axis,
          from,
          to,
          breaks,
        ).flatMap(({ from: left, to: right, bearing }): Point[] => {
          return [left, right].map((x) => [
            x,
            (typeof bearing === "number"
              ? bearing
              : planeHeight(bearing, point(x))) - base,
          ]);
        });
      });
      const roofTop = (x: number) => {
        const stretch = adjoining.find(
          (s) => (x - xOf(s, 0)) * (x - xOf(s, s.edge.length)) <= SNAP * SNAP,
        );
        if (stretch === undefined)
          return topAt(plan, space, add(origin, scale(axis, x)));
        const { edge } = stretch;
        const at =
          (edge.length * (x - xOf(stretch, 0))) /
          (xOf(stretch, edge.length) - xOf(stretch, 0));
        return topAt(plan, space, stationAt(edge, at).point);
      };
      return [
        {
          ...range,
          space: id,
          floor: space.floor - base,
          underside: underside
            .sort((a, b) => a[0] - b[0])
            .filter(
              (p, i, points) =>
                i === 0 || pointKey(p) !== pointKey(points[i - 1] as Point),
            ),
          ceiling: space.roofed
            ? profile((x) => space.ceilingTop ?? roofTop(x))
            : undefined,
          springing:
            typeof ceiling === "object" && ceiling.vault
              ? ceiling.springing + space.datum - base
              : undefined,
        },
      ];
    });
}

function junctionsOf(
  context: Context,
  stretches: number[],
  axis: Point,
  origin: Point,
  base: number,
  top: number,
  width: number,
): WallJunction[] {
  const { walls } = context.bodies;
  const nodes = new Set(
    stretches.flatMap((i) => {
      const s = walls.stretches[i] as Stretch;
      return [s.start, s.end];
    }),
  );
  const result: WallJunction[] = [];
  for (const node of nodes) {
    const p = walls.nodes[node] as Point;
    const x = dot(sub(p, origin), axis);
    const incident = (walls.adjacency[node] ?? []).flatMap((end) => {
      const s = walls.stretches[end.stretch] as Stretch;
      const at = end.outgoing ? 0 : s.edge.length;
      return bodiesOn(context.bodies, end.stretch).map((b) => {
        const { base: low, top: high } = bodyHeightsAt(b, at);
        return { end, s, b, low, high };
      });
    });
    const oblique = incident
      .map((i) => Math.abs(cross(axis, i.end.tangent)))
      .filter((s) => s > SNAP);
    const reach =
      Math.max(0, ...incident.map((i) => i.b.thickness)) /
        Math.min(1, ...oblique) +
      MAX_PROJECTION;
    if (x < -reach || x > width + reach) continue;
    const heights = [
      ...new Set(
        incident.flatMap((i) => [
          i.low,
          i.high,
          ...(i.b.bands?.map((b) => b.from) ?? []),
        ]),
      ),
    ].sort((a, b) => a - b);
    for (const [i, low] of heights.entries()) {
      const high = heights[i + 1];
      if (high === undefined || high <= base + 1e-6 || low >= top - 1e-6)
        continue;
      const active = incident.filter((j) => j.low <= low && j.high >= high);
      if (!active.some((j) => stretches.includes(j.end.stretch))) continue;
      const members = active
        .map(({ end, s, b }) => {
          const stands = s.bands[b.band]?.stands;
          return {
            feature: b.name,
            construction: constructionAt(b.construction, b.bands, low),
            thickness: b.thickness,
            direction: [
              dot(end.tangent, axis),
              cross(axis, end.tangent),
            ] as Point,
            party: stands?.is === "wall" && stands.party !== undefined,
          };
        })
        .sort(
          (a, b) =>
            Math.atan2(a.direction[1], a.direction[0]) -
            Math.atan2(b.direction[1], b.direction[0]),
        );
      const [first, second] = members;
      const opposite =
        members.length === 2 &&
        first !== undefined &&
        second !== undefined &&
        dot(first.direction, second.direction) < -1 + 1e-6;
      const kind =
        members.length === 1
          ? "end"
          : members.length === 2
            ? opposite
              ? "continuation"
              : "corner"
            : members.length === 3
              ? "tee"
              : "cross";
      const id = JSON.stringify([
        p,
        active.map((j) => j.b.name).sort(),
        low,
        String(high),
      ]);
      result.push({
        id,
        seed: seedOf(id),
        x,
        bottom: low - base,
        top: Math.min(high, Number.MAX_VALUE) - base,
        kind,
        walls: members,
      });
    }
  }
  return result.sort(
    (a, b) => a.x - b.x || a.bottom - b.bottom || a.id.localeCompare(b.id),
  );
}

function boundariesOf(
  context: Context,
  polygon: Face,
  local: (p: Point) => Point,
  regions: VisibleFace[],
  storeys: WallStorey[],
  junctions: WallJunction[],
  holes: PlaneHole[],
  origin: Point,
  axis: Point,
): WallBoundary[] {
  const result: WallBoundary[] = [];
  for (const [a, b] of ringSegments([polygon.outer])) {
    if (
      holes.some((h) =>
        ringSegments([h.ring]).some(([p, q]) => sharedEdge(a, b, p, q)),
      )
    )
      continue;
    const points = [local(a), local(b)];
    const z = (a[1] + b[1]) / 2;
    const band = regions
      .flatMap((r) => r.bands ?? [])
      .find(
        (change) =>
          Math.abs(change.from - a[1]) < 1e-6 &&
          Math.abs(change.from - b[1]) < 1e-6,
      );
    const vertical = Math.abs(a[0] - b[0]) < 1e-6;
    const rising = b[0] > a[0];
    const onRoof = regions.some(({ body }) => {
      const stretch = context.bodies.walls.stretches[body.stretch] as Stretch;
      if (stretch.edge.shape !== "segment") return false;
      const tangent = tangentAlong(stretch.edge, origin);
      return stretch.roofs.some(({ surface }) =>
        [a, b].every((p) => {
          const [x] = local(p);
          const at = dot(
            sub(add(origin, scale(axis, x)), stretch.edge.start),
            tangent,
          );
          return Math.abs(heightAt(surface, at) - p[1]) < SNAP;
        }),
      );
    });
    const at = points[0]?.[0];
    const continuation = junctions.find(
      (j) =>
        j.kind === "continuation" &&
        Math.abs(j.x - (at ?? 0)) <=
          Math.max(...j.walls.map((w) => w.thickness)) + SNAP &&
        j.bottom < Math.max(...points.map((p) => p[1])) &&
        j.top > Math.min(...points.map((p) => p[1])),
    );
    const step = continuation?.walls.find(
      (w) => w.thickness !== regions[0]?.body.thickness,
    );
    const kind =
      band !== undefined
        ? "band"
        : vertical
          ? step
            ? "step"
            : continuation
              ? "seam"
              : "end"
          : rising
            ? "foot"
            : onRoof
              ? "roof"
              : "top";
    const below = kind === "band" && rising;
    const source =
      band === undefined
        ? undefined
        : regions.find((r) => r.bands?.includes(band));
    result.push({
      kind,
      points,
      neighbour: step?.feature,
      offset:
        step === undefined
          ? undefined
          : (step.thickness - (regions[0]?.body.thickness ?? 0)) / 2,
      construction:
        source === undefined
          ? step?.construction
          : constructionAt(
              source.owner.buffer.slice("construction:".length),
              source.bands,
              z,
              below,
            ),
    });
  }
  for (const { space, from, to, floor, underside, ceiling, side } of storeys) {
    result.push({
      kind: "storey",
      points: [
        [from, floor],
        [to, floor],
      ],
      neighbour: space,
    });
    if (underside.some((p) => Math.abs(p[1] - floor) > 1e-6))
      result.push({ kind: "storey", points: underside, neighbour: space });
    if (
      side === "near" &&
      ceiling !== undefined &&
      context.bodies.plan.spaceById.get(space)?.ceilingTop !== undefined
    ) {
      result.push({ kind: "storey", points: ceiling, neighbour: space });
    }
  }
  return result;
}

/** Whether two parallel faces adjoin storeys of the same building at a shared slab. */
function stacked(context: Context, a: WallFace, b: WallFace): boolean {
  const { spaceById } = context.bodies.plan;
  return a.storeys.some((r) =>
    b.storeys.some((s) => {
      if (r.side !== s.side || r.space === s.space) return false;
      const u = spaceById.get(r.space),
        v = spaceById.get(s.space);
      return (
        u !== undefined &&
        v !== undefined &&
        u.floor !== v.floor &&
        !u.ofPlot &&
        !v.ofPlot &&
        boxesMeet(u.box, v.box) &&
        reachesOver(u, v)
      );
    }),
  );
}

function horizontalOffsets(
  face: WallFace,
  other: WallFace,
  x: number,
  z: number,
  offset: number,
): WallBoundary[] {
  const result: WallBoundary[] = [];
  for (const bound of face.boundaries) {
    const kind = bound.kind;
    if (kind !== "foot" && kind !== "top") continue;
    const [a, b] = bound.points;
    if (a === undefined || b === undefined || Math.abs(a[1] - b[1]) > SNAP)
      continue;
    for (const adjacent of other.boundaries) {
      if (adjacent.kind !== (kind === "foot" ? "top" : "foot")) continue;
      const [p, q] = adjacent.points;
      if (
        p === undefined ||
        q === undefined ||
        Math.abs(a[1] - p[1] - z) > SNAP ||
        Math.abs(a[1] - q[1] - z) > SNAP
      )
        continue;
      const lo = Math.max(Math.min(a[0], b[0]), x + Math.min(p[0], q[0]));
      const hi = Math.min(Math.max(a[0], b[0]), x + Math.max(p[0], q[0]));
      if (hi - lo <= SNAP) continue;
      const thicknessStep =
        Math.abs(offset - (other.thickness - face.thickness) / 2) <= SNAP;
      result.push({
        kind: thicknessStep ? "step" : "jetty",
        points: [
          [lo, a[1]],
          [hi, a[1]],
        ],
        neighbour: other.feature,
        construction: other.construction,
        offset,
      });
    }
  }
  return result;
}

export function rectangle(
  x0: number,
  x1: number,
  z0: number,
  z1: number,
): Ring {
  return [
    [x0, z0],
    [x1, z0],
    [x1, z1],
    [x0, z1],
  ];
}

/** The soffit polygons of the eaves strips, bounded by the feet of their fascias. */
function roofSoffits(
  p: RoofPlacement,
): { polygon: Vec3[]; overhang: boolean }[] {
  const overhang = p.dimensions.overhang ?? 0;
  const eaves = eavesOf(p.facets);
  const result: { polygon: Vec3[]; overhang: boolean }[] = [];
  for (const { points, edges } of p.facets) {
    const [nx, ny, nz] = newell(points);
    if (nz <= SNAP) continue;
    result.push({ polygon: points, overhang: false });
    const [x, y, z] = points[0] as Vec3;
    const lift = (q: Point): Vec3 => [
      ...q,
      z - (nx * (q[0] - x) + ny * (q[1] - y)) / nz,
    ];
    for (const [i, edge] of edges.entries()) {
      if (edge !== "eaves" && edge !== "verge" && edge !== "cut") continue;
      const start = points[i] as Vec3;
      const end = points[(i + 1) % points.length] as Vec3;
      if (edge !== "eaves" || overhang <= 0) {
        result.push({ polygon: [start, end], overhang: false });
        continue;
      }
      const [ax, ay] = start;
      const [bx, by] = end;
      const a: Point = [ax, ay];
      const b: Point = [bx, by];
      const { a2, b2 } = overhangEdge(a, b, eaves, overhang);
      result.push({ polygon: [a, b, b2, a2].map(lift), overhang: true });
    }
  }
  const toPlot = roofPointToPlot(p);
  return result.map(({ polygon, overhang }) => ({
    overhang,
    polygon: polygon.map(toPlot),
  }));
}

/** The groups of placements that stand against walls. */
const OBSTACLES: ReadonlySet<Placement["group"]> = new Set([
  "support",
  "course",
  "fixture",
  "construction",
  "ceiling",
  "stair",
] as const);

/** The box round some points in plan. */
function planOf(points: readonly (Point | Vec3)[]): Box {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return {
    min: [Math.min(...xs), Math.min(...ys)],
    max: [Math.max(...xs), Math.max(...ys)],
  };
}

function extentOf(points: readonly Vec3[]): Extent {
  const zs = points.map((p) => p[2]);
  return { ...planOf(points), low: Math.min(...zs), high: Math.max(...zs) };
}

/** The extent of a face and of the space that its relief can take up in front of it. */
function envelopeOf({ frame, outline }: WallFace, height: number): Extent {
  const { origin, rotation } = frame;
  const axis = direction(rotation);
  const width = Math.max(...outline.map((p) => p[0]));
  const from: Point = [origin[0], origin[1]];
  const to = add(from, scale(axis, width));
  const out = scale(left(axis), -MAX_PROJECTION);
  return {
    ...planOf([from, to, add(from, out), add(to, out)]),
    low: origin[2],
    high: origin[2] + height,
  };
}

/** An extent that holds the box round a placement, whichever way the box is turned in plan. */
function roundPlacement({ bounds: { min, max }, frame }: Placement): Extent {
  const { origin, rotation } = frame;
  const middle = scale(add([min[0], min[1]], [max[0], max[1]]), 1 / 2);
  const along = direction(rotation);
  const centre = add(
    [origin[0], origin[1]],
    add(scale(along, middle[0]), scale(left(along), middle[1])),
  );
  // Turned any way, the box lies in a circle through its corners, and so in every square round it.
  // The square's corners are farthest from the centre, by half the box's diagonal times root two.
  const reach = Math.SQRT1_2 * Math.hypot(max[0] - min[0], max[1] - min[1]);
  return {
    min: sub(centre, [reach, reach]),
    max: add(centre, [reach, reach]),
    low: origin[2] + min[2],
    high: origin[2] + max[2],
  };
}

/**
 * Finds faces turned the same way that have a level foot at the height of the other's level top, or
 * the other way round, over a shared length, however far apart they are.
 */
function levelEdgesOf(faces: readonly WallFace[]) {
  const edgesOf = ({ frame, boundaries }: WallFace) => {
    const { origin, rotation } = frame;
    const start = dot([origin[0], origin[1]], direction(rotation));
    return boundaries.flatMap(({ kind, points }) => {
      const [a, b] = points;
      if ((kind !== "foot" && kind !== "top") || !a || !b) return [];
      if (Math.abs(a[1] - b[1]) > SNAP) return [];
      const z = origin[2] + a[1];
      const [from, to] = a[0] < b[0] ? [a[0], b[0]] : [b[0], a[0]];
      return [{ kind, z, from: start + from, to: start + to }];
    });
  };
  const edges = faces.flatMap((face, place) =>
    edgesOf(face).map((edge) => ({ ...edge, place, face })),
  );
  const turnOf = ({ frame }: WallFace) => ((frame.rotation % 360) + 360) % 360;
  // Each edge is filed by the way its face is turned, in degrees, and its stations.
  const extentOfEdge = (
    turn: number,
    { from, to, z }: { from: number; to: number; z: number },
  ): Extent => ({ min: [turn, from], max: [turn, to], low: z, high: z });
  const index = new ExtentIndex(edges.length, (i) => {
    const edge = edges[i] as (typeof edges)[number];
    return extentOfEdge(turnOf(edge.face), edge);
  });
  return {
    /** The places in the list of the faces that stand so to `face`, and perhaps others. */
    offsetFrom(face: WallFace): number[] {
      const turn = turnOf(face);
      return edgesOf(face).flatMap((edge) =>
        [turn - 360, turn, turn + 360]
          .flatMap((t) => index.meeting(extentOfEdge(t, edge)))
          .map((i) => edges[i] as (typeof edges)[number])
          .filter(({ kind }) => kind !== edge.kind)
          .map(({ place }) => place),
      );
    },
  };
}

/** A conservative reservation for each placement intersecting the wall's relief envelope. */
export function reserveWallFaces(
  context: Context,
  faces: WallFace[],
  placements: Placement[],
  shell: Pick<Layout, "pieces" | "buffers">,
): void {
  const soffits = placements.flatMap((p) =>
    p.group === "roof" && "facets" in p ? roofSoffits(p) : [],
  );
  const masses = new Set(context.bodies.plan.masses.map((mass) => mass.id));
  // The first index of each triangle that can stand in the way of a face's relief, and its piece.
  const triangles: number[] = [];
  const piecesOf: number[] = [];
  if (faces.some(({ projection }) => projection > 0))
    for (const [k, piece] of shell.pieces.entries()) {
      if (
        piece.wallPart === undefined &&
        (piece.part === "wall" || piece.part === "party") &&
        !masses.has(piece.feature)
      )
        continue;
      if (shell.buffers[piece.material] === undefined) continue;
      for (let i = piece.start; i < piece.start + piece.count; i += 3) {
        triangles.push(i);
        piecesOf.push(k);
      }
    }
  const pieceOf = (triangle: number) =>
    shell.pieces[piecesOf[triangle] as number] as Piece;
  const pointsOf = (triangle: number): Vec3[] => {
    const { indices, positions } = shell.buffers[
      pieceOf(triangle).material
    ] as MeshData;
    const first = triangles[triangle] as number;
    return [first, first + 1, first + 2].map((j): Vec3 => {
      const v = 3 * (indices[j] as number);
      return [
        positions[v] as number,
        positions[v + 1] as number,
        positions[v + 2] as number,
      ];
    });
  };
  const triangleIndex = new ExtentIndex(triangles.length, (i) =>
    extentOf(pointsOf(i)),
  );
  // A strip that covers a roof reserves the heights that it has over a face, whatever the face's.
  const soffitIndex = new ExtentIndex(soffits.length, (i) =>
    planOf((soffits[i] as (typeof soffits)[number]).polygon),
  );
  const obstacles = placements.filter(({ group }) => OBSTACLES.has(group));
  const obstacleIndex = new ExtentIndex(obstacles.length, (i) =>
    roundPlacement(obstacles[i] as Placement),
  );
  const heights = faces.map((f) => Math.max(...f.outline.map((p) => p[1])));
  const envelopes = faces.map((face, i) => envelopeOf(face, heights[i] ?? 0));
  const faceIndex = new ExtentIndex(
    faces.length,
    (i) => envelopes[i] as Extent,
  );
  const levelEdges = levelEdgesOf(faces);
  for (const [place, face] of faces.entries()) {
    const envelope = envelopes[place] as Extent;
    const { origin, rotation } = face.frame;
    const axis: Point = [
      Math.cos((rotation * Math.PI) / 180),
      Math.sin((rotation * Math.PI) / 180),
    ];
    const out = scale(left(axis), -1);
    const width = Math.max(...face.outline.map((p) => p[0]));
    const height = Math.max(...face.outline.map((p) => p[1]));
    const reserve = (xs: number[], zs: number[]) => {
      const a = Math.max(0, Math.min(...xs));
      const b = Math.min(width, Math.max(...xs));
      const low = Math.max(0, Math.min(...zs));
      const high = Math.min(height, Math.max(...zs));
      if (b - a > 1e-6 && high - low > 1e-6)
        face.flat.push(rectangle(a, b, low, high));
    };
    const local = (p: Vec3): Vec3 => {
      const d = sub([p[0], p[1]], [origin[0], origin[1]]);
      return [dot(d, axis), dot(d, out), p[2] - origin[2]];
    };
    if (face.projection > 0) {
      for (const triangle of triangleIndex.meeting(envelope)) {
        const points = pointsOf(triangle);
        // Whether every point lies beyond each side of the envelope. Few triangles come near a face.
        let before = true;
        let after = true;
        let behind = true;
        let beyond = true;
        let under = true;
        let over = true;
        for (const p of points) {
          const dx = p[0] - origin[0];
          const dy = p[1] - origin[1];
          const x = dx * axis[0] + dy * axis[1];
          const y = dx * out[0] + dy * out[1];
          const z = p[2] - origin[2];
          before &&= x < -SNAP;
          after &&= x > width + SNAP;
          behind &&= y <= 2 * SNAP;
          beyond &&= y > face.projection + SNAP;
          under &&= z < -SNAP;
          over &&= z > height + SNAP;
        }
        if (before || after || behind || beyond || under || over) continue;
        const clipped = clipCover(
          clipCover(points.map(local), 1, 0, 1),
          1,
          face.projection + SNAP,
          -1,
        );
        if (clipped.length === 0) continue;
        const margin = pieceOf(triangle).part === "ground" ? 4 * SNAP : 0.002;
        reserve(
          clipped.flatMap(([x]) => [x - margin, x + margin]),
          clipped.flatMap(([, , z]) => [z - margin, z + margin]),
        );
      }
      const { min, max } = envelope;
      for (const i of soffitIndex.meeting({ min, max })) {
        const { polygon, overhang } = soffits[i] as (typeof soffits)[number];
        let clipped = polygon.map(local);
        clipped = clipCover(clipped, 0, 0, 1);
        clipped = clipCover(clipped, 0, width, -1);
        clipped = clipCover(clipped, 1, overhang ? -SNAP : 0, 1);
        clipped = clipCover(clipped, 1, face.projection + SNAP, -1);
        if (clipped.length === 0) continue;
        if (!overhang) {
          // The projection of the covering includes its underside and the volume above it.
          const ring = convexHull(
            clipped.flatMap(([x, , z]) =>
              (polygon.length === 2 ? [x - 0.002, x + 0.002] : [x]).flatMap(
                (u): Point[] => [
                  [u, z - 0.002],
                  [u, z + ROOF_COVER_HEIGHT + 0.002],
                ],
              ),
            ),
          );
          if (Math.abs(ringArea(ring)) > SNAP) face.flat.push(ring);
          continue;
        }
        // Include the fascia above the soffit and keep returns clear of the covering.
        reserve(
          clipped.flatMap(([x]) => [x - 0.002, x + 0.002]),
          clipped.flatMap(([, , z]) => [
            z - 0.002,
            z + ROOF_COVER_HEIGHT + 0.002,
          ]),
        );
      }
    }
    for (const i of obstacleIndex.meeting(envelope)) {
      const p = obstacles[i] as Placement;
      const { min, max } = p.bounds;
      const angle = (p.frame.rotation * Math.PI) / 180;
      const points = [min[0], max[0]].flatMap((x) =>
        [min[1], max[1]].map((y) =>
          local([
            p.frame.origin[0] + x * Math.cos(angle) - y * Math.sin(angle),
            p.frame.origin[1] + x * Math.sin(angle) + y * Math.cos(angle),
            p.frame.origin[2],
          ]),
        ),
      );
      if (
        Math.max(...points.map((v) => v[1])) < -1e-6 ||
        Math.min(...points.map((v) => v[1])) > MAX_PROJECTION
      )
        continue;
      const base = p.frame.origin[2] - origin[2];
      reserve(
        points.flatMap(([x]) => [x - 0.002, x + 0.002]),
        [min[2] + base - 0.002, max[2] + base + 0.002],
      );
    }
    for (const boundary of face.boundaries) {
      if (
        boundary.kind === "storey" &&
        face.storeys.some(
          (s) => s.side === "near" && s.space === boundary.neighbour,
        )
      ) {
        for (const [a, b] of lineSegments(boundary.points)) {
          reserve(
            [a[0], b[0]],
            [Math.min(a[1], b[1]) - 0.002, Math.max(a[1], b[1]) + 0.002],
          );
        }
      }
      if (boundary.kind !== "step") continue;
      reserve(
        boundary.points.flatMap(([x]) => [x - 0.002, x + 0.002]),
        boundary.points.map((p) => p[1]),
      );
    }
    // Sweep adjacent faces outwards. The overlap of the two envelopes is kept flat;
    // the small margin keeps the returns of the relief clear of one another as well.
    const others = new Set([
      ...faceIndex.meeting(envelope),
      ...levelEdges.offsetFrom(face),
    ]);
    for (const i of [...others].sort((a, b) => a - b)) {
      const other = faces[i] as WallFace;
      if (face === other) continue;
      const [a, b, z] = local(other.frame.origin);
      const h = heights[i] as number;
      // A face wholly above or below this one can't meet it.
      if (z > height + APART || z + h < -APART) continue;
      const angle = (other.frame.rotation * Math.PI) / 180;
      const c = Math.cos(angle),
        s = Math.sin(angle);
      const dx = dot([c, s], axis),
        dy = dot([c, s], out);
      const nx = dot([s, -c], axis),
        ny = dot([s, -c], out);
      const w = Math.max(...other.outline.map((p) => p[0]));
      if (face.face === other.face && face.run.id === other.run.id) {
        for (const boundary of face.boundaries) {
          if (boundary.kind !== "end") continue;
          const [start, end] = boundary.points as [Point, Point];
          const meets = other.boundaries.some(({ kind, points }) => {
            if (kind !== "end" && kind !== "seam") return false;
            const [p, q] = points as [Point, Point];
            return (
              Math.abs(a + p[0] * dx - start[0]) <= SNAP &&
              Math.abs(b + p[0] * dy) <= SNAP &&
              Math.min(Math.max(start[1], end[1]), z + Math.max(p[1], q[1])) -
                Math.max(Math.min(start[1], end[1]), z + Math.min(p[1], q[1])) >
                SNAP
            );
          });
          if (meets) boundary.kind = "seam";
        }
      }
      if (Math.abs(dy) <= 1e-6 && dx > 0) {
        if (
          Math.abs(b) > SNAP &&
          a < width &&
          a + w > 0 &&
          z <= height + SNAP &&
          z + h >= -SNAP
        ) {
          const offsets = horizontalOffsets(face, other, a, z, b);
          // Comparing storeys takes longer, and few faces have any offsets.
          const steps =
            offsets.length > 0 && stacked(context, face, other) ? offsets : [];
          for (const boundary of steps) {
            face.boundaries.push(boundary);
            // At the recessed face, the return would otherwise coincide with the ledge.
            if (b > 0) {
              reserve(
                boundary.points.map((p) => p[0]),
                boundary.points.flatMap(([, z]) => [z - 0.002, z + 0.002]),
              );
            }
          }
        }
        if (Math.abs(b) <= 1e-6) continue;
      }
      const corners: Ring = [
        [a, b],
        [a + w * dx, b + w * dy],
        [a + w * dx + MAX_PROJECTION * nx, b + w * dy + MAX_PROJECTION * ny],
        [a + MAX_PROJECTION * nx, b + MAX_PROJECTION * ny],
      ];
      const xs = corners
        .filter((p) => p[1] >= -1e-6 && p[1] <= MAX_PROJECTION + 1e-6)
        .map((p) => p[0]);
      for (const [p, q] of ringSegments([corners])) {
        for (const y of [0, MAX_PROJECTION]) {
          if ((p[1] - y) * (q[1] - y) < 0)
            xs.push(p[0] + ((q[0] - p[0]) * (y - p[1])) / (q[1] - p[1]));
        }
      }
      if (xs.length > 0)
        reserve(
          [Math.min(...xs) - 0.002, Math.max(...xs) + 0.002],
          [z - 0.002, z + h + 0.002],
        );
    }
    face.flat.sort(
      (a, b) =>
        compareRings(a, b) ||
        JSON.stringify(a).localeCompare(JSON.stringify(b)),
    );
  }
}

export function lineSegments(points: Ring): [Point, Point][] {
  return points.slice(1).map((p, i) => [points[i] as Point, p]);
}
