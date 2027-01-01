/**
 * The walls of the shell: the faces of every wall, its foot and its top, the fill of every
 * junction, and the reveals of the holes cut through them.
 *
 * Each body and fill is a solid: an outline in plan between heights. Its sides are gathered by the
 * vertical plane they lie in, and on each plane the faces are divided along every side and hole
 * that lies there. Where two solids' sides meet, facing each other, neither shows; a hole takes
 * away the face it is cut through; and what is left shows where it looks onto a space or the open
 * air, and takes that space's mark. Tops and feet are treated likewise, by height.
 *
 * The sides of the earth are gathered with them, so that a side gives way to masonry whose face
 * lies in it or that passes through it.
 */

import type {
  ArcadePlacement,
  Side,
  Vec3,
  WallFace,
  WallPart,
} from "../look.ts";
import { newell } from "../mesh/vec3.ts";
import * as vector3 from "../mesh/vec3.ts";
import type { BodyPiece } from "../bodies/outlines.ts";
import type { ArcadeEnd, Body } from "../bodies/types.ts";
import { type Edge, type Segment, stationAt } from "../model/edges.ts";
import { distanceAlong, distanceTo, overlap, within } from "../model/region.ts";
import { heightAt, highest, lowest, type Profile } from "../walls/profiles.ts";
import type { Stretch, Walls } from "../walls/types.ts";
import { baseKind } from "../model/holders.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import type { ConstructionBand, Id } from "../model/types.ts";
import {
  add,
  cross,
  distance,
  dot,
  left,
  normalise,
  type Point,
  right,
  scale,
  sub,
} from "../model/vector.ts";
import {
  boundaryStations,
  arrange,
  inRing,
  ringArea,
  ringSegments,
  type Ring,
  triangulate,
} from "./arrangement.ts";
import {
  type CurvedFacet,
  type PlaneHole,
  describeFaces,
  type VisibleFace,
  type WallFaces,
} from "./wall-faces.ts";
import { sourceBoundary, triangleSeams } from "./wall-perimeter.ts";
import {
  besideVault,
  ceilingSlice,
  areasIn,
  buildingFor,
  beyondVertical,
  type Context,
  heightBeside,
  heightsOfChange,
  massAt,
  massCutAt,
  massHolds,
  preferredMass,
  partsNear,
  piecesOf,
  pointInRegionBeside,
  regionRings,
  spacesNear,
  beyondBoundary,
  markBeyondBoundary,
  holdsAt,
  inEarth,
  markBeyondVertical,
} from "./context.ts";
import {
  baysAcross,
  baysAt,
  besideBay,
  clearedAt,
  givesWay,
  inBay,
  type OpenBay,
} from "./bays.ts";
import { bayLining } from "./bay-lining.ts";
import { alongFace, edgePoints, outlinePoints } from "./facet.ts";
import {
  type HoleFrame,
  hasUniformProfile,
  holePoint,
  faceDepth,
  holeFaces,
  ledgesAcross,
  type Reveal,
  recessFaces,
  revealsOf,
  liningTriangles,
} from "./holes.ts";
import type { Mapping, Owner, Shell } from "./shell.ts";
import { writeBare } from "./uprights.ts";
import { constructionAt } from "../walls/construction.ts";
import { unsupportedUnderside } from "../walls/slabs.ts";
import { arcadeName } from "../bodies/arcades.ts";
import { sliceAt, topOf } from "../bodies/layout.ts";
import { topAt } from "../bodies/interiors.ts";
import {
  cutsMass,
  hasFloor,
  type PlanMass,
  type PlanSpace,
  spacesNear as planSpacesNear,
} from "../walls/plan.ts";
import { boxesMeet, boxOfPoints, pointBox } from "../walls/box.ts";
import { finderOf } from "../walls/extent-index.ts";
import { planeHeight } from "../walls/roofs.ts";
import { cavityRoofLimits, cavityRoofRings } from "./cavity-geometry.ts";
import { lineWithin } from "./openness.ts";
import {
  clipFace,
  penetrationCells,
  planBox,
  type PlaneDistance,
  roofWallBody,
  wallCells,
} from "./roof-geometry.ts";

/** Texture coordinates by the two axes that lie most nearly in a face. */
export function mappingFor(normal: Vec3): Mapping {
  if (
    Math.abs(normal[2]) >= Math.max(Math.abs(normal[0]), Math.abs(normal[1]))
  ) {
    return (p) => [p[0], p[1]];
  }
  const along = normalise([-normal[1], normal[0]]);
  return (p) => [p[0] * along[0] + p[1] * along[1], p[2]];
}

/** What a face of a solid belongs to, before its mark is known. */
type Maker = {
  cut?: PlanSpace;
  /** The bay that a mass closes, where the side is that of a bay cut from the mass. */
  bay?: OpenBay;
  facingSpace?: string;
  body?: Body;
  facet?: CurvedFacet;
  buffer: string;
  bands?: ConstructionBand[];
  wallPart?: WallPart;
  feature: Id;
  /**
   * The part a side is written as: a party wall's far face is `party`, a side of the earth `earth`,
   * a mass face `mass`, any other side `wall`.
   */
} & (
  { part?: "party" | "earth"; mass?: never } | { part: "mass"; mass: PlanMass }
);

function massMaker(mass: PlanMass): Maker {
  return {
    buffer: `construction:${mass.construction}`,
    feature: mass.id,
    part: "mass",
    mass,
  };
}

/** Masses use their construction's base material on every face. */
function solidOwner(
  maker: Maker,
  side: Side,
  wallPart = maker.wallPart,
): Owner {
  return {
    buffer: maker.buffer,
    feature: maker.feature,
    part: maker.part ?? "wall",
    side,
    ...(maker.facingSpace === undefined
      ? {}
      : { facingSpace: maker.facingSpace }),
    ...(maker.part === "mass" || wallPart === undefined ? {} : { wallPart }),
  };
}

/** The space on a shared body's side where its two sides can have different cuts. */
function facingSpace(
  context: Context,
  stretch: Stretch | undefined,
  body: Body,
  side: Body["left"],
) {
  const band = stretch?.bands[body.band];
  if (band?.left === undefined || band.right === undefined) return undefined;
  const left = buildingFor(context, band.left);
  const right = buildingFor(context, band.right);
  const plot = context.model.plot.id;
  if (left === right || left === plot || right === plot) return undefined;
  return band[side === body.left ? "left" : "right"];
}

/** The source facet's stations, carried by the chord that survives the junction. */
function curvedFacet(
  edge: Edge | undefined,
  side: Edge,
  a: Point,
  b: Point,
  lod: Context["lod"],
): CurvedFacet | undefined {
  if (edge?.shape !== "arc" || side.shape !== "arc") return undefined;
  const middle = scale(add(a, b), 0.5);
  if (distanceTo(side, a) > 1e-6 || distanceTo(side, b) > 1e-6) {
    // A junction can extend the face along the tangent beyond the square end.
    const at =
      distance(middle, side.start) < distance(middle, side.end)
        ? 0
        : side.length;
    const { point, tangent } = stationAt(side, at);
    const station = (p: Point) =>
      ((at + dot(sub(p, point), tangent)) * edge.radius) / side.radius;
    return { a, b, from: station(a), to: station(b) };
  }
  const forward =
    cross(sub(a, edge.centre), sub(b, edge.centre)) * edge.sweep >= 0;
  const at = distanceAlong(edge, middle);
  const points = edgePoints(edge, lod, side);
  let start = 0;
  for (let i = 1; i < points.length; i++) {
    const end =
      i === points.length - 1
        ? edge.length
        : distanceAlong(edge, points[i] as Point);
    if (at <= end) {
      return forward
        ? { a, b, from: start, to: end }
        : { a, b, from: end, to: start };
    }
    start = end;
  }
  return undefined;
}

/** Clips a planar polygon to one side of a construction change. */
function clipHeight(
  points: Vec3[],
  z: number,
  above: boolean,
  cut?: ReturnType<typeof triangleSeams>["cut"],
): Vec3[] {
  const clipped: Vec3[] = [];
  for (const [i, p] of points.entries()) {
    const q = points[(i + 1) % points.length] as Vec3;
    const keep = above ? p[2] >= z : p[2] <= z;
    if (keep) clipped.push(p);
    if ((p[2] - z) * (q[2] - z) < 0) {
      const t = (z - p[2]) / (q[2] - p[2]);
      const point: Vec3 = [
        p[0] + t * (q[0] - p[0]),
        p[1] + t * (q[1] - p[1]),
        z,
      ];
      cut?.(p, q, point, t);
      clipped.push(point);
    }
  }
  return clipped;
}

/** Writes the portion of each surface in each construction, without adding faces at the cuts. */
function writeConstruction(
  shell: Shell,
  owner: Owner,
  bands: ConstructionBand[] | undefined,
  triangles: [Vec3, Vec3, Vec3][],
  normal: Vec3,
  below = false,
  faceAt?: (buffer: string, points: Vec3[]) => number | undefined,
  seamsAt?: (
    triangle: [Vec3, Vec3, Vec3],
    index: number,
  ) => ReturnType<typeof triangleSeams>,
): void {
  const mapping = mappingFor(normal);
  if (bands === undefined || bands.length === 0) {
    const first = triangles[0];
    const wallFace =
      first === undefined ? undefined : faceAt?.(owner.buffer, first);
    shell.triangles({ ...owner, wallFace }, triangles, normal, mapping);
    if (seamsAt !== undefined)
      shell.addWallSpans(wallFace, () =>
        triangles.flatMap((triangle, i) =>
          seamsAt(triangle, i).spans(triangle),
        ),
      );
    return;
  }
  const construction = owner.buffer.slice("construction:".length);
  const write = (
    points: Vec3[],
    z: number,
    seams?: ReturnType<typeof triangleSeams>,
  ) => {
    const buffer = `construction:${constructionAt(construction, bands, z, below)}`;
    const wallFace = faceAt?.(buffer, points);
    shell.polygon(
      {
        ...owner,
        buffer,
        wallFace,
      },
      points,
      normal,
      mapping,
    );
    if (seams !== undefined)
      shell.addWallSpans(wallFace, () => seams.spans(points));
  };
  for (const [i, triangle] of triangles.entries()) {
    const seams = seamsAt?.(triangle, i);
    let low = Math.min(...triangle.map((p) => p[2]));
    const high = Math.max(...triangle.map((p) => p[2]));
    let rest: Vec3[] = triangle;
    for (const { from } of bands) {
      if (from <= low + 1e-9 || from >= high - 1e-9) continue;
      write(clipHeight(rest, from, false, seams?.cut), (low + from) / 2, seams);
      rest = clipHeight(rest, from, true, seams?.cut);
      low = from;
    }
    write(rest, (low + high) / 2, seams);
  }
}

/** A face on a vertical plane, in the plane's coordinates: u along it, and z. */
interface PlaneFace {
  ring: Ring;
  /** +1 where the face's normal is to the left of the plane's direction, −1 to the right. */
  facing: 1 | -1;
  maker: Maker;
}

interface Plane {
  /** The plane's direction in plan, and its offset: the distance of its line to the left of the origin. */
  direction: Point;
  offset: number;
  faces: PlaneFace[];
  holes: PlaneHole[];
}

/** The vertical planes of a set of faces, each found from any segment that lies in it. */
class Planes {
  readonly all: Plane[] = [];
  private readonly index = new Map<string, Plane>();

  /** The plane of the segment from `a` to `b`, with the facing of a face whose outward normal is to its right. */
  of(a: Point, b: Point): { plane: Plane; facing: 1 | -1 } | undefined {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length <= 1e-9) return undefined;
    let d: Point = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    let facing: 1 | -1 = -1;
    if (d[0] < -1e-12 || (Math.abs(d[0]) <= 1e-12 && d[1] < 0)) {
      d = [-d[0], -d[1]];
      facing = 1;
    }
    const offset = d[0] * a[1] - d[1] * a[0];
    const angle = Math.round(Math.atan2(d[1], d[0]) * 1e6);
    const at = Math.round(offset * 1e5);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const found = this.index.get(`${angle + i}:${at + j}`);
        if (found !== undefined) return { plane: found, facing };
      }
    }
    const plane: Plane = { direction: d, offset, faces: [], holes: [] };
    this.index.set(`${angle}:${at}`, plane);
    this.all.push(plane);
    return { plane, facing };
  }
}

/** The position along a plane of a point in plan. */
function uOf(plane: Plane, p: Point): number {
  return dot(p, plane.direction);
}

/** The point in plan at a position along a plane. */
function onPlane(plane: Plane, u: number): Point {
  const l = left(plane.direction);
  return [
    plane.direction[0] * u + l[0] * plane.offset,
    plane.direction[1] * u + l[1] * plane.offset,
  ];
}

/** A face at one height, in plan. */
interface LevelFace {
  ring: Ring;
  maker: Maker;
  /** Whether it is the underside of a mass over a vaulted room, seen only beside the vault. */
  overVault?: true;
}

interface Level {
  z: number;
  up: LevelFace[];
  down: LevelFace[];
  /** The plan of each hole open to the sky at this height, which the tops leave open. */
  open: Ring[];
  /** The plan of each hole that runs up through this height, which leaves out tops and feet. */
  through: Ring[];
}

/**
 * A range of a vertical plane, facing one way, whose sides are written as a party wall's far face:
 * along the plane from `from` to `to`, and from `base` to `top`.
 */
interface FarRange {
  /** The party wall. */
  feature: Id;
  /**
   * Whether the range is a corner at an end of the wall, which takes any wall's sides there as the
   * party wall's, rather than the party wall's own face, which takes only its own.
   */
  corner: boolean;
  plane: Plane;
  facing: 1 | -1;
  from: number;
  to: number;
  base: number;
  top: number;
}

/** A part of a wall's sloping top or foot, over which its height is linear along the stretch. */
interface SlopingFace {
  stretch: Segment;
  ring: Ring;
  /** The heights of the whole top or foot, and the range along the stretch that the part covers. */
  profile: Profile;
  from: number;
  to: number;
  up: boolean;
  maker: Maker;
}

/** The faces gathered for the walls before they are divided and written. */
class Gathered {
  readonly planes = new Planes();
  readonly levels = new Map<number, Level>();
  readonly slopes: SlopingFace[] = [];
  /** The far faces of party walls and the corners at their ends. */
  readonly party: FarRange[] = [];

  level(z: number): Level {
    const key = Math.round(z * 1e6);
    let level = this.levels.get(key);
    if (level === undefined) {
      level = { z, up: [], down: [], open: [], through: [] };
      this.levels.set(key, level);
    }
    return level;
  }

  /** Adds the side of a solid on the segment `a`→`b`, between heights given at points along it. */
  side(a: Point, b: Point, heights: Heights, maker: Maker): void {
    const found = this.planes.of(a, b);
    if (found === undefined) return;
    const { plane, facing } = found;
    const ua = uOf(plane, a);
    const ub = uOf(plane, b);
    const samples = heights(a, b);
    if (samples.every((s) => s.top - s.base <= 1e-9)) return;
    const low = Math.min(...samples.map((s) => s.base));
    const high = Math.max(...samples.map((s) => Math.max(s.top, s.base)));
    const holds = (p: FarRange) =>
      p.plane === plane &&
      p.facing === facing &&
      Math.min(ua, ub) > p.from - 1e-6 &&
      Math.max(ua, ub) < p.to + 1e-6 &&
      low > p.base - 1e-6 &&
      high < p.top + 1e-6;
    // A wall's side on its own far face stays its own; one in a corner goes to the party wall.
    if (maker.part === undefined) {
      const far =
        this.party.find(
          (p) => !p.corner && p.feature === maker.feature && holds(p),
        ) ?? this.party.find((p) => p.corner && holds(p));
      if (far !== undefined)
        maker = { ...maker, feature: far.feature, part: "party" };
    }
    const u = (w: number) => ua + (ub - ua) * w;
    const ring: Ring = [
      ...samples.map((s): Point => [u(s.at), s.base]),
      ...[...samples]
        .reverse()
        .map((s): Point => [u(s.at), Math.max(s.top, s.base)]),
    ];
    plane.faces.push({
      ring: dedupe(ring),
      facing,
      maker,
    });
  }
}

/** Heights at points along a segment: each `at` is a fraction of the way from its start. */
type Heights = (
  a: Point,
  b: Point,
) => { at: number; base: number; top: number }[];

/** A ring without points repeated one after another. */
function dedupe(ring: Ring): Ring {
  const out: Ring = [];
  for (const p of ring) {
    const last = out[out.length - 1];
    if (
      last === undefined ||
      Math.hypot(last[0] - p[0], last[1] - p[1]) > 1e-9
    ) {
      out.push(p);
    }
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (
    out.length > 1 &&
    first !== undefined &&
    last !== undefined &&
    Math.hypot(last[0] - first[0], last[1] - first[1]) <= 1e-9
  ) {
    out.pop();
  }
  return out;
}

/** Heights that do not vary along a segment. */
function constant(base: number, top: number): Heights {
  return () => [
    { at: 0, base, top },
    { at: 1, base, top },
  ];
}

/**
 * The heights of a body's side between the body's base and top, held within a piece's range,
 * with a point wherever either profile turns or meets the range.
 */
function bodyHeights(
  stretch: Edge,
  base: Profile,
  top: Profile,
  low: number,
  high: number,
): Heights {
  return (a, b) => {
    const sa = distanceAlong(stretch, a);
    const sb = distanceAlong(stretch, b);
    const ats = new Set<number>([0, 1]);
    if (Math.abs(sb - sa) > 1e-9) {
      for (const knot of [...base, ...top]) {
        const w = (knot.at - sa) / (sb - sa);
        if (w > 1e-9 && w < 1 - 1e-9) ats.add(w);
      }
    }
    const raw = (w: number) => {
      const s = sa + (sb - sa) * w;
      return { base: heightAt(base, s), top: heightAt(top, s) };
    };
    // Where a profile crosses the range's bounds between two points, add a point there.
    const sorted = [...ats].sort((x, y) => x - y);
    for (let k = 1; k < sorted.length; k++) {
      const w0 = sorted[k - 1] as number;
      const w1 = sorted[k] as number;
      const r0 = raw(w0);
      const r1 = raw(w1);
      for (const [z0, z1] of [
        [r0.base, r1.base],
        [r0.top, r1.top],
      ] as const) {
        for (const bound of [low, high]) {
          if ((z0 - bound) * (z1 - bound) < 0) {
            ats.add(w0 + ((w1 - w0) * (bound - z0)) / (z1 - z0));
          }
        }
      }
    }
    return [...ats]
      .sort((x, y) => x - y)
      .map((at) => {
        const r = raw(at);
        return {
          at,
          base: Math.min(high, Math.max(low, r.base)),
          top: Math.max(low, Math.min(high, r.top)),
        };
      });
  };
}

/** The part of a ring where `dot(p, axis)` lies between `from` and `to`. */
export function between(
  ring: Ring,
  axis: Point,
  from: number,
  to: number,
): Ring {
  const clip = (input: Ring, keep: (p: Point) => number): Ring => {
    const out: Ring = [];
    for (let i = 0; i < input.length; i++) {
      const p = input[i] as Point;
      const q = input[(i + 1) % input.length] as Point;
      const kp = keep(p);
      const kq = keep(q);
      if (kp >= 0) out.push(p);
      if (kp >= 0 !== kq >= 0) {
        const t = kp / (kp - kq);
        out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    }
    return out;
  };
  return dedupe(
    clip(
      clip(ring, (p) => dot(p, axis) - from),
      (p) => to - dot(p, axis),
    ),
  );
}

/**
 * The parts of a piece's outline where the body stands within the piece's heights. A sloping top
 * can fall below the piece's base part of the way along, a sloping base can rise above its top, and
 * the body has no height where its base and top meet.
 */
function standing(
  stretch: Segment,
  ring: Ring,
  body: { base: Profile; top: Profile },
  piece: { base: number; top: number },
): Ring[] {
  const stands = (at: number) =>
    heightAt(body.top, at) > heightAt(body.base, at) + 1e-9 &&
    heightAt(body.top, at) > piece.base + 1e-9 &&
    heightAt(body.base, at) < piece.top - 1e-9;
  const cuts = new Set<number>([0, stretch.length]);
  for (const [profile, bound] of [
    [body.top, piece.base],
    [body.base, piece.top],
  ] as const) {
    for (const [k, b] of profile.entries()) {
      const a = profile[k - 1];
      if (b.at > 0 && b.at < stretch.length) cuts.add(b.at);
      if (a !== undefined && (a.z - bound) * (b.z - bound) < 0)
        cuts.add(a.at + ((b.at - a.at) * (bound - a.z)) / (b.z - a.z));
    }
  }
  const sorted = [...cuts].sort((x, y) => x - y);
  const ranges: [number, number][] = [];
  for (let k = 1; k < sorted.length; k++) {
    const from = sorted[k - 1] as number;
    const to = sorted[k] as number;
    if (!stands((from + to) / 2)) continue;
    const last = ranges.at(-1);
    if (last?.[1] === from) last[1] = to;
    else ranges.push([from, to]);
  }
  const axis = normalise(sub(stretch.end, stretch.start));
  const origin = dot(stretch.start, axis);
  return ranges.flatMap(([from, to]) => {
    if (from === 0 && to === stretch.length) return [ring];
    // The outline runs on past the stretch where walls meet at its ends.
    const part = between(
      ring,
      axis,
      from === 0 ? Number.NEGATIVE_INFINITY : origin + from,
      to === stretch.length ? Number.POSITIVE_INFINITY : origin + to,
    );
    return part.length < 3 ? [] : [part];
  });
}

/**
 * Gathers the top or the foot of a body's piece: flat at the piece's bound where the body's profile
 * lies beyond it, and following the profile elsewhere.
 */
function cap(
  gathered: Gathered,
  masses: readonly PlanMass[],
  stretch: Segment,
  ring: Ring,
  profile: Profile,
  bound: number,
  up: boolean,
  maker: Maker,
): void {
  const beyondBound = (z: number) =>
    up ? z >= bound - 1e-9 : z <= bound + 1e-9;
  const flat = (part: Ring, z: number) => {
    if (part.length < 3) return;
    const level = gathered.level(z);
    (up ? level.up : level.down).push({ ring: part, maker });
  };
  if (
    highest(profile) - lowest(profile) <= 1e-9 ||
    (up ? bound <= lowest(profile) + 1e-9 : bound >= highest(profile) - 1e-9)
  ) {
    flat(
      ring,
      up ? Math.min(bound, lowest(profile)) : Math.max(bound, highest(profile)),
    );
    return;
  }
  const axis = normalise(sub(stretch.end, stretch.start));
  const origin = dot(stretch.start, axis);
  const cuts = new Set<number>(profile.map((k) => k.at));
  for (let k = 1; k < profile.length; k++) {
    const a = profile[k - 1] as { at: number; z: number };
    const b = profile[k] as { at: number; z: number };
    if ((a.z - bound) * (b.z - bound) < 0) {
      cuts.add(a.at + ((b.at - a.at) * (bound - a.z)) / (b.z - a.z));
    }
  }
  const sorted = [...cuts].sort((x, y) => x - y);
  const box = planBox(ring);
  const atMass = (z: number) =>
    masses.some(
      (m) => m.bottom <= z + 1e-9 && z <= m.top + 1e-9 && boxesMeet(m.box, box),
    );
  // A mitre past the end of the slope stays at the endpoint's height.
  // Keep it separate where it can meet the flat top or foot of a mass.
  const edges = [
    Number.NEGATIVE_INFINITY,
    ...sorted.filter(
      (at, i) =>
        (i > 0 && i < sorted.length - 1) || atMass(heightAt(profile, at)),
    ),
    Number.POSITIVE_INFINITY,
  ];
  for (let k = 1; k < edges.length; k++) {
    const from = edges[k - 1] as number;
    const to = edges[k] as number;
    const part = between(ring, axis, origin + from, origin + to);
    if (part.length < 3) continue;
    const lo = Math.max(from, 0);
    const hi = Math.min(to, stretch.length);
    const middle = (lo + hi) / 2;
    if (beyondBound(heightAt(profile, middle))) {
      flat(part, bound);
      continue;
    }
    // The level owns coincident faces, including a flat span between slopes.
    const z = heightAt(profile, lo);
    if (Math.abs(z - heightAt(profile, hi)) <= 1e-9 && atMass(z)) {
      flat(part, z);
      continue;
    }
    gathered.slopes.push({
      stretch,
      ring: part,
      profile,
      from: lo,
      to: hi,
      up,
      maker,
    });
  }
}

/** Whether two faces along one stretch lie in one plane where they pass each other. */
function inOnePlane(a: SlopingFace, b: SlopingFace): boolean {
  const from = Math.max(a.from, b.from);
  const to = Math.min(a.to, b.to);
  return (
    to - from > 1e-9 &&
    [from, to].every(
      (at) =>
        Math.abs(heightAt(a.profile, at) - heightAt(b.profile, at)) <= 1e-6,
    )
  );
}

/** Where a mass or a room cut from it starts or ends on a wall's top or foot. */
function massesAcrossSlope(
  context: Context,
  { ring, profile, from, to }: SlopingFace,
  axis: Point,
  origin: number,
  slope: number,
): [Point, Point][] {
  const { cavityPlan: plan, lod } = context;
  if (!plan.masses.length) return [];
  const box = planBox(ring);
  const a = heightAt(profile, from);
  const b = heightAt(profile, to);
  const low = Math.min(a, b) - 1e-9;
  const high = Math.max(a, b) + 1e-9;
  const masses = plan.masses.filter(
    (mass) =>
      mass.top >= low && mass.bottom <= high && boxesMeet(box, mass.box),
  );
  if (!masses.length) return [];
  const plane = {
    gradient: scale(axis, slope),
    constant: a - slope * (origin + from),
  };
  const segments: [Point, Point][] = [];
  const divide = (outline: readonly Edge[], base: number, top: number) => {
    if (top < low || base > high) return;
    const boundary = outlinePoints(outline, lod);
    segments.push(...ringSegments([boundary]));
    for (const z of [base, top]) {
      // The wall can run past the end of its slope at a mitred corner.
      if (low <= z && z <= high)
        segments.push(
          ...lineWithin(plane, { gradient: [0, 0], constant: z }, [
            ring,
            boundary,
          ]),
        );
    }
  };
  for (const mass of masses) divide(mass.outline, mass.bottom, mass.top);
  const limits = new Set<number>();
  for (const space of plan.spaces) {
    if (!boxesMeet(space.box, box) || !masses.some((m) => cutsMass(space, m)))
      continue;
    for (const slice of context.bodies.interiors.get(space.id)?.slices ?? [])
      divide(slice.outline, slice.base, topOf(slice));
    if (space.space.ceiling === "roof")
      for (const z of cavityRoofLimits(plan, space)) limits.add(z);
  }
  if (limits.size) {
    // The floor above a room can put a roof beyond the room's reach.
    for (const space of plan.spaces)
      if (
        !space.ofPlot &&
        limits.has(space.floor + TOLERANCE) &&
        boxesMeet(space.box, box)
      )
        segments.push(...ringSegments([outlinePoints(space.outline, lod)]));
    for (const roof of plan.roofs) {
      if (!boxesMeet(roof.box, box)) continue;
      const boundary = outlinePoints(roof.outline, lod);
      segments.push(...ringSegments([boundary]));
      for (const surface of roof.planes ?? []) {
        segments.push(...lineWithin(plane, surface, [ring, boundary]));
        for (const z of limits)
          segments.push(
            ...lineWithin(surface, { gradient: [0, 0], constant: z }, [
              ring,
              boundary,
            ]),
          );
      }
    }
  }
  return segments;
}

/**
 * Writes the sloping tops and feet of walls. Where a wall stands on another's sloping top, as where
 * one of two houses that share a wall is the taller, neither the top nor the foot on it shows.
 */
function writeSlopes(
  context: Context,
  shell: Shell,
  slopes: readonly SlopingFace[],
): void {
  const along = new Map<Segment, SlopingFace[]>();
  for (const face of slopes) {
    const faces = along.get(face.stretch);
    if (faces === undefined) along.set(face.stretch, [face]);
    else faces.push(face);
  }
  for (const face of slopes) {
    const { stretch, ring, profile, from, to, up, maker } = face;
    const against = (along.get(stretch) ?? []).filter(
      (other) => other.up !== up && inOnePlane(face, other),
    );
    const axis = normalise(sub(stretch.end, stretch.start));
    const origin = dot(stretch.start, axis);
    const slope =
      (heightAt(profile, to) - heightAt(profile, from)) /
      Math.max(to - from, 1e-9);
    const cuts = massesAcrossSlope(context, face, axis, origin, slope);
    // The parts that show, each with a point inside it, away from its edges.
    const parts =
      against.length === 0 && cuts.length === 0
        ? [{ triangles: trianglesIn(ring), sample: undefined }]
        : arrange([
            ...ringSegments([ring, ...against.map((other) => other.ring)]),
            ...cuts,
          ]).filter(
            ({ sample }) =>
              inRing(sample, ring) &&
              !against.some((other) => inRing(sample, other.ring)),
          );
    const z = (p: Point) =>
      heightAt(
        profile,
        Math.max(0, Math.min(stretch.length, dot(p, axis) - origin)),
      );
    const normal: Vec3 = up
      ? [-slope * axis[0], -slope * axis[1], 1]
      : [slope * axis[0], slope * axis[1], -1];
    for (const { triangles, sample } of parts) {
      const [first] = triangles;
      if (first === undefined) continue;
      if (
        sample &&
        cuts.length &&
        massAt(
          context,
          sample,
          heightBeside(context, sample, z(sample), up ? 1 : -1),
        )
      )
        continue;
      let side: Side = "outside";
      if (!up) {
        const p = sample ?? middleOf(first);
        side = markBeyondVertical(context, p, z(p), -1) ?? "outside";
      }
      writeConstruction(
        shell,
        solidOwner(maker, side, up ? "top" : "foot"),
        maker.bands,
        triangles.map(
          (triangle) =>
            triangle.map((p) => [p[0], p[1], z(p)]) as [Vec3, Vec3, Vec3],
        ),
        normal,
        up,
      );
    }
  }
}

/** The middle of a triangle. */
function middleOf([a, b, c]: [Point, Point, Point]): Point {
  return [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3];
}

/** The triangles a ring divides into. */
function trianglesIn(ring: Ring): [Point, Point, Point][] {
  const indices = triangulate(ring);
  return Array.from(
    { length: Math.floor(indices.length / 3) },
    (_, k) =>
      [0, 1, 2].map((i) => ring[indices[3 * k + i] as number]) as [
        Point,
        Point,
        Point,
      ],
  );
}

/** The bodies whose shell can be made at this detail. */
function builtBodies(context: Context): { body: Body; index: number }[] {
  const built: { body: Body; index: number }[] = [];
  context.bodies.bodies.forEach((body, index) => {
    if (
      body.is === "arcade" &&
      context.bodies.walls.stretches[body.stretch]?.edge.shape !== "segment"
    ) {
      context.unbuilt(body.name, "a curved arcade");
      return;
    }
    if (body.top === undefined) {
      context.unbuilt(body.name, "a wall with no top");
      return;
    }
    const stretch = context.bodies.walls.stretches[body.stretch];
    if (stretch === undefined) return;
    const level = (p: Profile) => highest(p) - lowest(p) <= 1e-9;
    if (
      stretch.edge.shape !== "segment" &&
      (!level(body.base) || !level(body.top))
    ) {
      context.unbuilt(
        body.name,
        "a curved wall whose foot or top is not level",
      );
      return;
    }
    built.push({ body, index });
  });
  return built;
}

/**
 * Makes the walls, the fills of their junctions, and the reveals of the holes in them. The faces of
 * the walls are returned only where `describesFaces` asks for them.
 */
export function makeWalls(
  context: Context,
  shell: Shell,
  holes: HoleFrame[],
  arcades: ArcadePlacement[],
  describesFaces = true,
): { faces: WallFace[]; bays: OpenBay[] } {
  const { bodies } = context;
  const gathered = new Gathered();
  const built = builtBodies(context);
  // The far faces of party walls go first, so the sides on them are written as such.
  for (const { body } of built) {
    const stretch = bodies.walls.stretches[body.stretch];
    const stands = stretch?.bands[body.band]?.stands;
    if (stretch === undefined || stands?.is !== "wall") continue;
    const { party } = stands;
    if (party === undefined) continue;
    const base = lowest(body.base);
    const top =
      body.top === undefined ? Number.POSITIVE_INFINITY : highest(body.top);
    // The far face runs along the body; its outward normal is away from the stretch. `p` and `q`
    // run in the stretch's direction.
    const range = (
      p: Point,
      q: Point,
      corner: boolean,
      heights: { base: number; top: number } = { base, top },
    ) => {
      const [a, b] = party === "left" ? [q, p] : [p, q];
      const found = gathered.planes.of(a, b);
      if (found === undefined) return;
      const ua = uOf(found.plane, a);
      const ub = uOf(found.plane, b);
      gathered.party.push({
        feature: body.name,
        corner,
        plane: found.plane,
        facing: found.facing,
        from: Math.min(ua, ub),
        to: Math.max(ua, ub),
        base: heights.base,
        top: heights.top,
      });
    };
    const points = edgePoints(
      party === "left" ? body.left : body.right,
      context.lod,
    );
    for (let k = 1; k < points.length; k++) {
      range(points[k - 1] as Point, points[k] as Point, false);
    }
    // At each end, the far face runs on to the outer corner of the walls that turn away there,
    // whichever wall the faces in the corner belong to.
    for (const node of [stretch.start, stretch.end]) {
      const starts = node === stretch.start;
      const at = starts ? points[0] : points.at(-1);
      // The stretch's own end at the node: a circle's start and end share one.
      const end = bodies.walls.adjacency[node]?.find(
        (e) => e.stretch === body.stretch && e.outgoing === starts,
      );
      if (at === undefined || end === undefined) continue;
      // The corner lies along the tangent at the node, where a curved wall's last facet does not.
      const onward = scale(end.tangent, -1);
      const along = starts ? end.tangent : onward;
      const far = party === "left" ? left(along) : right(along);
      const corners = cornersAt(
        bodies.walls,
        node,
        body.stretch,
        onward,
        far,
        body.thickness / 2,
        [base, top],
      );
      for (const corner of corners) {
        const to = add(at, scale(onward, corner.reach));
        if (starts) range(to, at, true, corner);
        else range(at, to, true, corner);
      }
    }
  }
  for (const { body, index } of built) {
    const stretch = bodies.walls.stretches[body.stretch];
    if (stretch === undefined || body.top === undefined) continue;
    const maker: Maker = {
      body,
      buffer: `construction:${body.construction}`,
      feature: body.name,
    };
    if (body.bands !== undefined) maker.bands = body.bands;
    for (const piece of bodies.pieces[index] ?? []) {
      const heights = bodyHeights(
        stretch.edge,
        body.base,
        body.top,
        piece.base,
        piece.top,
      );
      const ring = outlinePoints(piece.outline, context.lod);
      for (let k = 0; k < ring.length; k++) {
        const a = ring[k] as Point;
        const b = ring[(k + 1) % ring.length] as Point;
        const side = [body.left, body.right].find((face) =>
          alongFace(a, b, face),
        );
        gathered.side(
          a,
          b,
          heights,
          side !== undefined
            ? {
                ...maker,
                facingSpace: facingSpace(context, stretch, body, side),
                facet: curvedFacet(stretch.edge, side, a, b, context.lod),
              }
            : { ...maker, wallPart: "end" },
        );
      }
      if (stretch.edge.shape === "segment") {
        const profiles = { base: body.base, top: body.top };
        for (const part of standing(stretch.edge, ring, profiles, piece)) {
          for (const up of [true, false]) {
            cap(
              gathered,
              bodies.plan.masses,
              stretch.edge,
              part,
              up ? profiles.top : profiles.base,
              up ? piece.top : piece.base,
              up,
              maker,
            );
          }
        }
      } else {
        const top = Math.min(piece.top, lowest(body.top));
        const base = Math.max(piece.base, highest(body.base));
        gathered.level(top).up.push({ ring, maker });
        gathered.level(base).down.push({ ring, maker });
      }
    }
  }
  writeSlopes(context, shell, gathered.slopes);
  const builtByName = Map.groupBy(built, ({ body }) => body.name);
  for (const fill of bodies.fills) {
    if (fill.top === undefined) continue;
    const ring = outlinePoints(fill.outline, context.lod);
    const finishes = [
      { from: fill.base, construction: fill.construction, name: fill.name },
      ...fill.finishes,
    ];
    const beside = [...new Set(fill.walls)]
      .flatMap((name) => builtByName.get(name) ?? [])
      .sort((a, b) => a.index - b.index);
    for (const [index, finish] of finishes.entries()) {
      const to = finishes[index + 1]?.from ?? fill.top;
      const maker: Maker = {
        buffer: `construction:${finish.construction}`,
        feature: finish.name,
      };
      for (let k = 0; k < ring.length; k++) {
        const a = ring[k] as Point;
        const b = ring[(k + 1) % ring.length] as Point;
        const [adjoining] = beside.flatMap(({ body }) => {
          const side = [body.left, body.right].find((face) =>
            alongFace(a, b, face),
          );
          return side === undefined ? [] : [{ body, side }];
        });
        gathered.side(
          a,
          b,
          constant(finish.from, to),
          fill.faces.some((face) => alongFace(a, b, face))
            ? {
                ...maker,
                body: adjoining?.body,
                facingSpace:
                  adjoining === undefined
                    ? undefined
                    : facingSpace(
                        context,
                        bodies.walls.stretches[adjoining.body.stretch],
                        adjoining.body,
                        adjoining.side,
                      ),
                facet:
                  adjoining === undefined
                    ? undefined
                    : curvedFacet(
                        bodies.walls.stretches[adjoining.body.stretch]?.edge,
                        adjoining.side,
                        a,
                        b,
                        context.lod,
                      ),
              }
            : { ...maker, wallPart: "end" },
        );
      }
      if (index === 0) gathered.level(fill.base).down.push({ ring, maker });
      if (index === finishes.length - 1)
        gathered.level(fill.top).up.push({ ring, maker });
    }
  }
  for (const mass of bodies.plan.masses) {
    const ring = outlinePoints(mass.outline, context.lod);
    const maker = massMaker(mass);
    for (const [i, a] of ring.entries()) {
      gathered.side(
        a,
        ring[(i + 1) % ring.length] as Point,
        constant(mass.bottom, mass.top),
        maker,
      );
    }
    gathered.level(mass.bottom).down.push({ ring, maker });
    gathered.level(mass.top).up.push({ ring, maker });
  }
  for (const space of bodies.plan.spaces) {
    const masses = bodies.plan.masses.filter(
      (mass) =>
        cutsMass(space, mass) &&
        mass.top > space.floor &&
        boxesMeet(mass.box, space.box),
    );
    if (!masses.length) continue;
    const highest = Math.max(...masses.map((mass) => mass.top));
    // A barrel vault leaves its end walls visible up to the crown.
    // A dome meets its wall at the springing all the way round.
    const ceiling = space.space.ceiling;
    const liningTop =
      typeof ceiling === "object" &&
      ceiling.vault &&
      baseKind(ceiling.kind) !== "barrel"
        ? ceiling.springing + space.datum
        : highest;
    for (const slice of bodies.interiors.get(space.id)?.slices ?? []) {
      const ring = outlinePoints(slice.outline, context.lod);
      for (const [i, a] of ring.entries()) {
        gathered.side(
          ring[(i + 1) % ring.length] as Point,
          a,
          constant(slice.base, Math.min(topOf(slice), liningTop)),
          { feature: space.id, buffer: "construction:masonry", cut: space },
        );
      }
    }
    // A vault leaves the space over a low wall beside it open up to the mass.
    const top = space.ceilingTop;
    if (typeof ceiling !== "object" || !ceiling.vault || top === undefined)
      continue;
    const over = sliceAt(bodies.interiors.get(space.id), top - 1e-4);
    if (over === undefined) continue;
    const ring = outlinePoints(over.outline, context.lod);
    for (const mass of masses)
      if (mass.bottom < top - 1e-6 && top < mass.top - 1e-6)
        gathered.level(top).down.push({
          ring,
          maker: massMaker(mass),
          overVault: true,
        });
  }
  // The sides of the earth stand on the plot's outline, from the earth's bottom to the ground, and
  // are divided with the walls' faces that lie in the same planes.
  const bottom = context.bottom;
  const earth: Maker = {
    buffer: "earth",
    feature: context.model.id,
    part: "earth",
  };
  const { plot } = context;
  for (let k = 0; k < plot.length; k++) {
    gathered.side(
      plot[k] as Point,
      plot[(k + 1) % plot.length] as Point,
      constant(bottom, 0),
      earth,
    );
  }
  const {
    bays: allBays,
    occupied: bays,
    linings,
  } = addArcades(context, gathered, shell, arcades);
  const openings: { frame: HoleFrame; cut: HoleCut }[] = [];
  for (const frame of holes) {
    const { opening, stretch } = frame.placed;
    const metadata = {
      feature: opening.id,
      kind: opening.kind,
      head: opening.head,
      wall: stretch,
    };
    openings.push({ frame, cut: addHole(gathered, frame, metadata) });
    const plan = openToSky(frame);
    if (plan !== undefined) gathered.level(wallTopAt(frame)).open.push(plan);
    for (const { z, ring } of ledgesAcross(frame))
      gathered.level(z).through.push(ring);
  }
  const wallFaces: WallFaces = { count: 0 };
  if (describesFaces) wallFaces.described = [];
  for (const plane of gathered.planes.all)
    writePlane(context, shell, plane, wallFaces, bays);
  for (const { frame, cut } of openings)
    if (isCovered(context, frame, cut))
      context.unbuilt(
        frame.placed.opening.id,
        "an opening that is not cut through the whole of its wall's face",
      );
  for (const level of gathered.levels.values())
    writeLevel(context, shell, level, bays);
  // Where a bay ends at the face of another wall, that face lines it.
  const made = shell.uprights();
  for (const { owner, line, normal, face } of linings)
    writeBare(
      shell,
      made,
      owner,
      line,
      normal,
      face,
      mappingFor([...normal, 0]),
    );
  for (const frame of holes) makeReveals(context, shell, frame);
  return { faces: wallFaces.described ?? [], bays: allBays };
}

/** A corner at one end of a party wall: how far its far face runs on there, through some heights. */
interface Corner {
  reach: number;
  base: number;
  top: number;
}

/**
 * The corners at the node at one end of a party wall's stretch, where its far face runs on, in
 * direction `onward`, to the outer corner of each wall that turns away there: where that wall's
 * faces, run back if need be, cross the line of the far face. `far` points across the far face,
 * half the party wall's thickness from the stretch. Each corner holds the heights the turning wall
 * shares with the party wall, less those through which a wall carries the stretch straight on with
 * a face in the far face's plane that is not a party wall's far face.
 */
function cornersAt(
  walls: Walls,
  node: number,
  index: number,
  onward: Point,
  far: Point,
  half: number,
  [base, top]: [number, number],
): Corner[] {
  const corners: Corner[] = [];
  const carried: [number, number][] = [];
  for (const end of walls.adjacency[node] ?? []) {
    if (end.stretch === index) continue;
    const straight = dot(end.tangent, onward) > 1 - 1e-6;
    for (const band of walls.stretches[end.stretch]?.bands ?? []) {
      const { stands } = band;
      if (stands.is !== "wall" || stands.wall.thickness <= 0) continue;
      const from = Math.max(base, lowest(band.base));
      const to = Math.min(
        top,
        band.top === undefined ? Number.POSITIVE_INFINITY : highest(band.top),
      );
      if (to - from <= TOLERANCE) continue;
      if (straight) {
        // Only a wall whose face lies in the far face's plane carries it on.
        if (Math.abs(stands.wall.thickness / 2 - half) > TOLERANCE) continue;
        // A stretch that starts at the node runs in its tangent's direction, one that ends there
        // against it.
        const party =
          stands.party === undefined
            ? undefined
            : (stands.party === "left") === end.outgoing
              ? left(end.tangent)
              : right(end.tangent);
        if (party === undefined || dot(party, far) <= 0)
          carried.push([from, to]);
        continue;
      }
      const across = dot(end.tangent, far);
      if (Math.abs(across) <= 1e-9) continue;
      const side = left(end.tangent);
      let reach = 0;
      for (const sign of [1, -1]) {
        const offset = (sign * stands.wall.thickness) / 2;
        const back = (half - offset * dot(side, far)) / across;
        const corner = add(scale(side, offset), scale(end.tangent, back));
        reach = Math.max(reach, dot(corner, onward));
      }
      if (reach > 1e-9) corners.push({ reach, base: from, top: to });
    }
  }
  return corners.flatMap((corner) =>
    carried.reduce(
      (kept, [from, to]) =>
        kept.flatMap((c) => [
          ...(from - c.base > TOLERANCE
            ? [{ ...c, top: Math.min(c.top, from) }]
            : []),
          ...(c.top - to > TOLERANCE
            ? [{ ...c, base: Math.max(c.base, to) }]
            : []),
        ]),
      [corner],
    ),
  );
}

/** The plan of a hole that reaches the wall's top, where it leaves the top open, or nothing. */
function openToSky(frame: HoleFrame): Ring | undefined {
  const top = wallTopAt(frame) - frame.origin[2];
  if (!Number.isFinite(top)) return undefined;
  const xs = [frame.front, frame.filling, frame.back ?? frame.filling]
    .flat()
    .filter((p) => p[1] >= top - 1e-6)
    .map((p) => p[0]);
  if (xs.length < 2) return undefined;
  const lo = Math.min(...xs);
  const hi = Math.max(...xs);
  if (hi - lo <= 1e-9) return undefined;
  const at = (x: number, y: number): Point => {
    const q = holePoint(frame, [x, 0], y);
    return [q[0], q[1]];
  };
  const ring = [at(lo, 0), at(hi, 0), at(hi, frame.depth), at(lo, frame.depth)];
  let twice = 0;
  for (let i = 0; i < 4; i++) {
    const a = ring[i] as Point;
    const b = ring[(i + 1) % 4] as Point;
    twice += a[0] * b[1] - b[0] * a[1];
  }
  return twice > 0 ? ring : ring.reverse();
}

/** An upright lining at the end of a row of bays, or a part of one that shows. */
interface Lining {
  owner: Owner;
  line: [Point, Point];
  normal: Point;
  face: Ring;
}

/** Cut the same arch profiles that the look receives. Below springing the supports
 * replace the wall, so adjacent cuts meet on each column's centreline. Returns the bays, those of
 * them that a mass stands in, and the upright linings at the ends of the rows. */
function addArcades(
  context: Context,
  gathered: Gathered,
  shell: Shell,
  placements: ArcadePlacement[],
): { bays: OpenBay[]; occupied: OpenBay[]; linings: Lining[] } {
  const linings: Lining[] = [];
  const bays: OpenBay[] = [];
  const occupied: OpenBay[] = [];
  const byName = new Map(placements.map((p) => [p.feature, p]));
  const standings = new Map(
    context.bodies.walls.stretches
      .flatMap((s) => s.bands)
      .map((b) => b.stands)
      .filter((s) => s.is === "arcade")
      .map((s) => [arcadeName(s), s]),
  );
  const { plan, walls } = context.bodies;
  for (const row of context.bodies.arcades) {
    const space = plan.spaceById.get(row.space);
    const edge = space?.outline[row.edge];
    const stands = standings.get(row.name);
    if (!space || edge?.shape !== "segment" || !stands) continue;
    const { arcade } = stands;
    const x = stationAt(edge, 0).tangent,
      y = left(x);
    // At a square return both outer faces are cut to the outside corner. The arcade that starts
    // there owns the common square of soffit and sill.
    const beyond = ({ is }: ArcadeEnd, thickness: number) =>
      is === "corner" ? thickness / 2 : is === "support" ? 0 : undefined;
    const construction = arcade.wall?.construction ?? "masonry";
    const cleared = new Set(
      plan.masses
        .filter((mass) => givesWay(plan, walls, stands, mass))
        .map(({ id }) => id),
    );
    for (const [index, bay] of row.bays.entries()) {
      const placement = byName.get(bay.name);
      if (!placement) continue;
      const { profile, springing, thickness, side, back } = placement;
      const middle = (bay.from + bay.to) / 2;
      const before = row.bays[index - 1],
        after = row.bays[index + 1];
      const jamb = ({ is }: ArcadeEnd) =>
        is === "wall" ? (arcade.respond?.projection ?? 0) : 0;
      const past = {
        start: beyond(row.start, thickness),
        end: beyond(row.end, thickness),
      };
      const lo =
        (before
          ? (before.to + bay.from) / 2
          : past.start === undefined
            ? bay.from - jamb(row.start)
            : -past.start) - middle;
      const hi =
        (after
          ? (bay.to + after.from) / 2
          : past.end === undefined
            ? bay.to + jamb(row.end)
            : edge.length + past.end) - middle;
      const profileTo = (hi: number): Ring => [
        [lo, 0],
        [hi, 0],
        [hi, springing],
        ...profile.slice(2),
        [lo, springing],
      ];
      const cut = profileTo(hi);
      const origin = add(
        stationAt(edge, middle).point,
        scale(y, -thickness / 2),
      );
      const frame: PlaneHole["frame"] = {
        origin: [...origin, stands.sill],
        x,
        y,
        front: cut,
        back: cut,
        filling: profile,
        depth: thickness,
        inset: thickness / 2,
        through: true,
      };
      addHole(gathered, frame, {
        feature: bay.name,
        kind: arcade.kind,
        head: arcade.head,
        wall: row.name,
        bay: true,
      });
      const open: OpenBay = { of: "arcade", space, frame, cleared };
      bays.push(open);
      addBay(gathered, occupied, open, plan.masses, space);
      const standing = plan.masses.filter(({ id }) => !cleared.has(id));
      // Where a support stands alone at the end, the end of the wall is cut away behind it.
      for (const [end, step, last] of [
        [row.start, -1, !before],
        [row.end, 1, !after],
      ] as const) {
        if (!last || end.is !== "support") continue;
        const inward = scale(x, -step);
        const across = right(inward);
        const face: Ring = [
          [-thickness / 2, 0],
          [thickness / 2, 0],
          [thickness / 2, springing],
          [-thickness / 2, springing],
        ];
        const { point } = stationAt(edge, step < 0 ? 0 : edge.length);
        addHole(
          gathered,
          {
            ...frame,
            origin: [...point, stands.sill],
            x: across,
            y: inward,
            front: face,
            back: undefined,
            filling: face,
          },
          {
            feature: bay.name,
            kind: arcade.kind,
            head: "flat",
            wall: row.name,
            bay: true,
          },
        );
      }
      // The next bay lines the shared square, so stop at its inside face.
      const outline =
        row.end.is === "corner" && !after ? profileTo(hi - thickness) : cut;
      for (const [i, a] of outline.entries()) {
        const b = outline[(i + 1) % outline.length] as Point;
        if (
          (i === 1 && (after || row.end.hidden)) ||
          (i === outline.length - 1 && (before || row.start.hidden)) ||
          distance(a, b) < 1e-9
        )
          continue;
        const along = normalise(sub(b, a));
        const normal: Vec3 = [-x[0] * along[1], -x[1] * along[1], along[0]];
        const wallPart =
          i === 0
            ? "sill"
            : i === 1 || i === outline.length - 1
              ? "reveal"
              : "soffit";
        const owner: Owner = {
          feature: bay.name,
          part: "reveal",
          wallPart,
          buffer: `construction:${construction}`,
          side: side === "outside" || back === "outside" ? "outside" : "inside",
        };
        const shown = bayLining(context, open, [a, b], standing);
        if (wallPart === "reveal") {
          const [from, to] = [0, thickness].map((depth): Point => {
            const [px, py] = holePoint(frame, a, depth);
            return [px, py];
          }) as [Point, Point];
          const [first, last] = [a, b].map(
            ([, height]) => stands.sill + height,
          ) as [number, number];
          const whole: Ring = [
            [0, first],
            [0, last],
            [thickness, last],
            [thickness, first],
          ];
          const parts = shown?.map((triangle) =>
            triangle.map(([px, py, z]): Point => [
              dot(sub([px, py], from), y),
              z,
            ]),
          );
          for (const face of parts ?? [whole])
            linings.push({
              owner,
              line: [from, to],
              normal: [normal[0], normal[1]],
              face,
            });
          continue;
        }
        if (shown !== undefined) {
          shell.triangles(owner, shown, normal, mappingFor(normal));
          continue;
        }
        shell.polygon(
          owner,
          [
            holePoint(frame, a, 0),
            holePoint(frame, b, 0),
            holePoint(frame, b, thickness),
            holePoint(frame, a, thickness),
          ],
          normal,
          mappingFor(normal),
        );
      }
    }
  }
  return { bays, occupied, linings };
}

/**
 * Notes a bay that a mass stands in. Where a mass gives way to the bay and runs on beyond the wall,
 * the bay ends at the mass, in the plane of the wall's face.
 */
function addBay(
  gathered: Gathered,
  bays: OpenBay[],
  bay: OpenBay,
  masses: readonly PlanMass[],
  space: PlanSpace,
): void {
  const { frame, cleared } = bay;
  const faces = holeFaces({ ...frame, back: frame.front });
  const points = faces.flatMap((face) => face.points);
  const extent = (axis: 0 | 1 | 2) => {
    const values = points.map((p) => p[axis]);
    return [Math.min(...values), Math.max(...values)] as const;
  };
  const [x, y, z] = [extent(0), extent(1), extent(2)];
  const box = {
    min: [x[0], y[0]],
    max: [x[1], y[1]],
  } satisfies PlanMass["box"];
  const near = masses.filter(
    (mass) => mass.bottom < z[1] && mass.top > z[0] && boxesMeet(mass.box, box),
  );
  if (near.length === 0) return;
  bays.push(bay);
  if (!near.some(({ id }) => cleared.has(id))) return;
  for (const { points, along } of faces) {
    const a: Point = [points[0]?.[0] ?? 0, points[0]?.[1] ?? 0];
    // The wall's face looks out of the bay, and the mass's looks in.
    const found = gathered.planes.of([a[0] + along[0], a[1] + along[1]], a);
    if (found === undefined) continue;
    found.plane.faces.push({
      ring: points.map((p): Point => [uOf(found.plane, [p[0], p[1]]), p[2]]),
      facing: found.facing,
      maker: {
        feature: space.id,
        buffer: "construction:masonry",
        cut: space,
        bay,
      },
    });
  }
}

/** The parts of a wall's front and back faces that a hole takes away, in the hole's x and z. */
interface HoleCut {
  front: Ring[];
  back: Ring[];
}

/** How many samples a hole's profile is checked at, across and up. */
const COVER_SAMPLES = 24;

/** How far to each side of a hole's face a check looks for the open air and the wall, in metres. */
const COVER_MARGIN = 0.01;

/** Whether part of a wall's front or back face still stands across a hole. */
function isCovered(context: Context, frame: HoleFrame, cut: HoleCut): boolean {
  const { front, back, y } = frame;
  const across = (profile: Ring, isFront: boolean): boolean => {
    const taken = isFront ? cut.front : cut.back;
    const area = taken.reduce((sum, t) => sum + Math.abs(ringArea(t)), 0);
    if (area > ringArea(profile) - 2e-3) return false;
    const extent = ([0, 1] as const).map((axis) => {
      const values = profile.map((p) => p[axis]);
      const low = Math.min(...values);
      const step = (Math.max(...values) - low) / COVER_SAMPLES;
      return Array.from(
        { length: COVER_SAMPLES },
        (_, i) => low + (i + 0.5) * step,
      );
    }) as [number[], number[]];
    const out = isFront ? scale(y, -1) : y;
    return extent[1].some((v) =>
      extent[0].some((u) => {
        const p: Point = [u, v];
        if (!inRing(p, profile) || taken.some((t) => inRing(p, t)))
          return false;
        const [px, py, z] = holePoint(frame, p, faceDepth(frame, isFront, p));
        // Looked at from a little to each side, in case the hole's face is not quite the wall's.
        const beyond = (axis: Point) => {
          const at = add([px, py], scale(axis, COVER_MARGIN));
          return markBeyondBoundary(context, at, axis, z, at, undefined, at);
        };
        return (
          beyond(out) !== undefined && beyond(scale(out, -1)) === undefined
        );
      }),
    );
  };
  return across(front, true) || (back !== undefined && across(back, false));
}

/** Adds a hole's profiles to the planes of the faces it is cut through. */
function addHole(
  gathered: Gathered,
  frame: PlaneHole["frame"],
  metadata: Pick<PlaneHole, "feature" | "kind" | "head" | "wall" | "bay">,
): HoleCut {
  const cut: HoleCut = { front: [], back: [] };
  const origin: Point = [frame.origin[0], frame.origin[1]];
  for (const { points, along, front } of holeFaces(frame)) {
    const a: Point = [points[0]?.[0] ?? 0, points[0]?.[1] ?? 0];
    const found = gathered.planes.of(a, [a[0] + along[0], a[1] + along[1]]);
    if (found === undefined) continue;
    found.plane.holes.push({
      ...metadata,
      frame,
      ring: points.map((p): Point => [uOf(found.plane, [p[0], p[1]]), p[2]]),
      facing: found.facing,
      take: (triangles) => {
        const local = ([u, z]: Point): Point => [
          dot(sub(onPlane(found.plane, u), origin), frame.x),
          z - frame.origin[2],
        ];
        cut[front ? "front" : "back"].push(
          ...triangles.map((t) => t.map(local)),
        );
      },
    });
  }
  return cut;
}

/**
 * The sloping or stepped top and foot of a piece of a wall where a plane passes through it, between
 * the outermost of the places where the piece's outline crosses the plane. The parts that lie at
 * the piece's own top and base are left out.
 */
function slopesAcross(
  plane: Plane,
  { body, base, top }: BodyPiece,
  stretch: Segment,
  crossings: number[],
): [Point, Point][] {
  const from = Math.min(...crossings);
  const to = Math.max(...crossings);
  if (body.top === undefined || !(to - from > 1e-6)) return [];
  const samples = bodyHeights(
    stretch,
    body.base,
    body.top,
    base,
    top,
  )(onPlane(plane, from), onPlane(plane, to));
  const u = (at: number) => from + (to - from) * at;
  const level = (ends: Point) =>
    [base, top].some((z) => ends.every((end) => Math.abs(end - z) <= 1e-9));
  return samples.slice(1).flatMap((b, i) => {
    const a = samples[i] as typeof b;
    const lines: Point[] = [
      [a.base, b.base],
      [a.top, b.top],
    ];
    return lines
      .filter((ends) => !level(ends))
      .map(([za, zb]): [Point, Point] => [
        [u(a.at), za],
        [u(b.at), zb],
      ]);
  });
}

/** Divides a plane's faces and writes what shows. */
function writePlane(
  context: Context,
  shell: Shell,
  plane: Plane,
  wallFaces: WallFaces,
  bays: readonly OpenBay[],
): void {
  if (plane.faces.length === 0) return;
  const rings = [
    ...plane.faces.map((f) => f.ring),
    ...plane.holes.map((h) => h.ring),
  ];
  let uMin = Number.POSITIVE_INFINITY;
  let uMax = Number.NEGATIVE_INFINITY;
  let zMin = Number.POSITIVE_INFINITY;
  let zMax = Number.NEGATIVE_INFINITY;
  for (const ring of rings) {
    for (const [u, z] of ring) {
      uMin = Math.min(uMin, u);
      uMax = Math.max(uMax, u);
      zMin = Math.min(zMin, z);
      zMax = Math.max(zMax, z);
    }
  }
  const boxOf = ({ ring }: { ring: Ring }) => boxOfPoints(ring);
  const facesNear = finderOf(plane.faces, boxOf);
  const holesNear = finderOf(plane.holes, boxOf);
  const segments: [Point, Point][] = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      segments.push([ring[i] as Point, ring[(i + 1) % ring.length] as Point]);
    }
  }
  for (const z of heightsOfChange(context)) {
    if (z > zMin + 1e-6 && z < zMax - 1e-6)
      segments.push([
        [uMin, z],
        [uMax, z],
      ]);
  }
  const l = left(plane.direction);
  /** Where a ring crosses the plane, along it. */
  const crossings = (ring: Ring): number[] => {
    const found: number[] = [];
    // How far each point lies to the left of the plane, taken as 0 within a tolerance.
    const sides = ring.map((p) => {
      const s = dot(p, l) - plane.offset;
      return Math.abs(s) <= 1e-7 ? 0 : s;
    });
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i] as Point;
      const q = ring[(i + 1) % ring.length] as Point;
      const sp = sides[i] as number;
      const sq = sides[(i + 1) % ring.length] as number;
      // A point on the plane divides it, so a ring that crosses at a corner is not missed.
      if (sp === 0) found.push(uOf(plane, p));
      if (!(sp * sq < 0)) continue;
      const t = sp / (sp - sq);
      found.push(
        uOf(plane, [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]),
      );
    }
    return found;
  };
  /** Divides the face upright wherever a ring crosses the plane. */
  const divide = (ring: Ring, top = zMax): boolean => {
    let crossed = false;
    for (const u of crossings(ring)) {
      if (u <= uMin + 1e-6 || u >= uMax - 1e-6) continue;
      crossed = true;
      segments.push([
        [u, zMin],
        [u, top],
      ]);
    }
    return crossed;
  };
  const across = (z: number) => {
    if (z > zMin + 1e-6 && z < zMax - 1e-6) {
      segments.push([
        [uMin, z],
        [uMax, z],
      ]);
    }
  };
  // The face divides where a space's clear interior or a floor area meets it, since what lies
  // beyond changes there, as where a curved open edge between two floors meets a wall's face.
  const line = [uMin, uMax].map((u) => onPlane(plane, u));
  for (const space of spacesNear(context, boxOfPoints(line))) {
    for (const slice of context.bodies.interiors.get(space.id)?.slices ?? []) {
      divide(outlinePoints(slice.outline, context.lod));
    }
    for (const { ring } of areasIn(space, context.lod)) divide(ring);
  }
  // It divides where a mass meets it, at the mass's sides, foot and top, since what lies beyond is
  // masonry within them.
  for (const mass of context.bodies.plan.masses) {
    if (divide(outlinePoints(mass.outline, context.lod))) {
      across(mass.bottom);
      across(mass.top);
    }
  }
  // Below the ground, it divides at the plot's outline, where the earth gives way to the open air.
  if (zMin < -1e-6) divide(context.plot, Math.min(zMax, 0));
  // A pier can carry a slab higher than its underside beside the pier.
  // Its side shows up to the unsupported underside and is hidden above it.
  for (const face of plane.faces) {
    const mass = face.maker.mass;
    if (!mass) continue;
    const { min, max } = boxOf(face);
    const ends = [onPlane(plane, min[0]), onPlane(plane, max[0])];
    for (const space of spacesNear(context, boxOfPoints(ends))) {
      if (
        space.ofPlot ||
        space.podium ||
        !hasFloor(space) ||
        mass.top > space.floor + TOLERANCE
      )
        continue;
      const z = unsupportedUnderside(space);
      if (z > mass.bottom + 1e-6 && z < mass.top - 1e-6)
        segments.push([
          [min[0], z],
          [max[0], z],
        ]);
    }
  }
  // A side of the earth divides where masonry passes through it, at the masonry's sides and foot.
  const massPlane = plane.faces.some(
    (f) => f.maker.part === "mass" || f.maker.cut,
  );
  const plan = context.cavityPlan;
  const roofed = plan.spaces.filter((s) => s.space.ceiling === "roof");
  if (massPlane && roofed.length) {
    const a = onPlane(plane, uMin);
    const limits = new Set(roofed.flatMap((s) => cavityRoofLimits(plan, s)));
    for (const roof of plan.roofs) {
      const ring = outlinePoints(roof.outline, context.lod);
      const width = uMax - uMin;
      const cuts = [
        0,
        ...boundaryStations(a, plane.direction, [ring]).filter(
          (u) => u > 0 && u < width,
        ),
        width,
      ].sort((a, b) => a - b);
      for (let i = 1; i < cuts.length; i++) {
        const u = uMin + (cuts[i - 1] as number);
        const v = uMin + (cuts[i] as number);
        if (
          v - u <= 1e-7 ||
          !holdsAt(context, roof.outline, onPlane(plane, (u + v) / 2))
        )
          continue;
        divide(ring);
        for (const surface of roof.planes ?? []) {
          const za = planeHeight(surface, onPlane(plane, u));
          const zb = planeHeight(surface, onPlane(plane, v));
          for (const height of limits) {
            if ((height - za) * (height - zb) >= 0) continue;
            const at = u + ((v - u) * (height - za)) / (zb - za);
            segments.push([
              [at, zMin],
              [at, zMax],
            ]);
          }
          if (Math.max(za, zb) < zMin || Math.min(za, zb) > zMax) continue;
          segments.push([
            [u, za],
            [v, zb],
          ]);
        }
      }
    }
  }
  if (massPlane || plane.faces.some((f) => f.maker.part === "earth")) {
    const { pieces, fills } = context.bodies;
    for (const piece of pieces.flat()) {
      const ring = outlinePoints(piece.outline, context.lod);
      if (divide(ring) || massPlane) {
        across(piece.base);
        if (massPlane) across(piece.top);
      }
      const { edge } = context.bodies.walls.stretches[
        piece.body.stretch
      ] as Stretch;
      if (massPlane && edge.shape === "segment")
        segments.push(...slopesAcross(plane, piece, edge, crossings(ring)));
    }
    for (const fill of fills) {
      if (divide(outlinePoints(fill.outline, context.lod)) || massPlane) {
        across(fill.base);
        if (massPlane) across(fill.top ?? Infinity);
      }
    }
  }
  if (massPlane && bays.length > 0) {
    for (const [a, b] of baysAcross(bays, onPlane(plane, 0), plane.direction)) {
      const [from, to] = [Math.max(uMin, a[0]), Math.min(uMax, b[0])];
      if (a[0] === b[0]) {
        if (a[0] > uMin && a[0] < uMax) segments.push([a, b]);
      } else if (to > from) {
        const at = (u: number): Point => [
          u,
          Number.isFinite(a[0] + b[0])
            ? a[1] + ((b[1] - a[1]) * (u - a[0])) / (b[0] - a[0])
            : a[1],
        ];
        segments.push([at(from), at(to)]);
      }
    }
  }
  const openContext: Context = { ...context, bays };
  /** The mark of a mass's face within the opening of a bay, which the arcade's body holds. */
  const markInBay = (at: Point, normal: Point, z: number) => {
    const [out, back] = [1e-4, -1e-4].map((d) => add(at, scale(normal, d))) as [
      Point,
      Point,
    ];
    return inBay(bays, out, z) && !besideBay(bays, back, z)
      ? markBeyondBoundary(openContext, at, normal, z, at, baysAt(bays, z), at)
      : undefined;
  };
  const visible: VisibleFace[] = [];
  const writes: ((faceAt: ReturnType<typeof describeFaces>) => void)[] = [];
  for (const face of arrange(segments)) {
    const [, z] = face.sample;
    // What lies beyond is probed from the middle of the face across, at the sample's height: a
    // sample near one end of a narrow face, such as a short facet of a curved wall, would probe
    // past that end, into whatever meets the face there.
    const u = middleAcross(face.triangles, face.sample);
    const at = onPlane(plane, u);
    const backing = (facing: number) =>
      pointInRegionBeside(context, at, scale(l, -facing), z, baysAt(bays, z));
    const here = pointBox(face.sample);
    let holding = facesNear(here).flatMap((f) => {
      if (!inRing(face.sample, f.ring)) return [];
      const { cut } = f.maker;
      if (cut === undefined) {
        if (!context.bodies.plan.masses.length || f.maker.part === "earth")
          return [f];
        const p = backing(f.facing);
        const carved =
          f.maker.part === "mass"
            ? !massHolds(context, f.maker.mass, p, z, at) ||
              (f.maker.mass && clearedAt(bays, f.maker.mass, p, z))
            : massCutAt(context, p, z, undefined, at) !== undefined;
        return carved ? [] : [f];
      }
      if (!context.bodies.plan.masses.length && !cut.space.inWall) return [];
      const p = backing(f.facing);
      const mass = massAt(context, p, z, at);
      if (f.maker.bay !== undefined)
        return mass !== undefined && f.maker.bay.cleared.has(mass.id)
          ? [{ ...f, maker: massMaker(mass) }]
          : [];
      if (z >= topAt(plan, cut, at)) return [];
      if (mass !== undefined && clearedAt(bays, mass, p, z)) return [];
      const wall =
        cut.space.inWall && mass === undefined
          ? partsNear(context, piecesOf(context.bodies), pointBox(p)).find(
              (piece) =>
                piece.base < z &&
                z < piece.top &&
                inRing(p, outlinePoints(piece.outline, context.lod)),
            )
          : undefined;
      if (wall !== undefined)
        return [
          {
            ...f,
            maker: {
              feature: wall.body.name,
              buffer: `construction:${wall.body.construction}`,
            },
          },
        ];
      // Where the earth is beside the space instead, `makeGroundSides` makes its side.
      return mass === undefined ? [] : [{ ...f, maker: massMaker(mass) }];
    });
    const cuts = holesNear(here).filter((h) => inRing(face.sample, h.ring));
    // The bay of an arcade takes the wall's face away and leaves that of a mass in the bay.
    if (cuts.some((h) => h.bay) && holding.some((f) => f.maker.part === "mass"))
      holding = holding.filter(
        (f) =>
          f.maker.part === "mass" ||
          !cuts.some((h) => h.bay && h.facing === f.facing),
      );
    // A face of masonry stands for the side of the earth that lies in it.
    const first =
      holding.find(
        (f) => f.maker.part !== "earth" && f.maker.part !== "mass",
      ) ??
      preferredMass(
        holding,
        () => true,
        (f) => f.maker.mass,
      ) ??
      holding[0];
    if (first === undefined) continue;
    for (const { facing, take } of cuts)
      if (holding.some((f) => f.facing === facing)) take(face.triangles);
    if (holding.some((f) => f.facing !== first.facing)) continue;
    if (
      cuts.some(
        (h) =>
          h.facing === first.facing && !(h.bay && first.maker.part === "mass"),
      )
    )
      continue;
    const normal: Point = [l[0] * first.facing, l[1] * first.facing];
    const to3 = (p: Point): Vec3 => {
      const q = onPlane(plane, p[0]);
      return [q[0], q[1], p[1]];
    };
    const triangles = face.triangles.map(
      (t) => [to3(t[0]), to3(t[1]), to3(t[2])] as [Vec3, Vec3, Vec3],
    );
    if (first.maker.part === "earth") {
      writeEarth(context, shell, first.maker, at, normal, z, triangles);
      continue;
    }
    const mark =
      markBeyondBoundary(context, at, normal, z, at, undefined, at) ??
      (first.maker.part === "mass" ? markInBay(at, normal, z) : undefined);
    if (mark === undefined) continue;
    const n3: Vec3 = [normal[0], normal[1], 0];
    const owner = solidOwner(first.maker, mark);
    const body = first.maker.body;
    let region: VisibleFace | undefined;
    if (body !== undefined && owner.wallPart === undefined) {
      region = {
        face,
        body,
        owner,
        facing: first.facing,
        bands: first.maker.bands,
        facet: first.maker.facet,
      };
      visible.push(region);
    }
    const eligible = region;
    const boundary =
      eligible === undefined || wallFaces.described === undefined
        ? undefined
        : sourceBoundary(face);
    writes.push((faceAt) =>
      writeConstruction(
        shell,
        owner,
        first.maker.bands,
        triangles,
        n3,
        false,
        eligible === undefined
          ? undefined
          : (buffer, points) =>
              faceAt(
                eligible,
                buffer,
                points.map((p): Point => [uOf(plane, [p[0], p[1]]), p[2]]),
              ),
        boundary === undefined
          ? undefined
          : (triangle, i) =>
              triangleSeams(
                triangle,
                face.triangles[i] as [Point, Point, Point],
                boundary,
              ),
      ),
    );
  }
  const faceAt = describeFaces(
    context,
    plane.direction,
    plane.offset,
    plane.holes,
    visible,
    wallFaces,
  );
  for (const write of writes) write(faceAt);
  shell.closeWallFaces();
}

/**
 * Writes a face of a side of the earth, at a point `at` on it with its outward normal, where the
 * earth lies inside it. Across a space's open edge on the plot's outline it writes two faces back to
 * back: the side, and a face towards the space, marked by the space, which closes the edge.
 */
function writeEarth(
  context: Context,
  shell: Shell,
  maker: Maker,
  at: Point,
  normal: Point,
  z: number,
  triangles: [Vec3, Vec3, Vec3][],
): void {
  const inward: Point = [-normal[0], -normal[1]];
  const inner = pointInRegionBeside(context, at, inward, z);
  const owner = (side: Side): Owner => ({
    buffer: maker.buffer,
    feature: maker.feature,
    part: "earth",
    side,
  });
  const out: Vec3 = [normal[0], normal[1], 0];
  if (inEarth(context, inner, z)) {
    shell.triangles(owner("outside"), triangles, out, mappingFor(out));
    return;
  }
  if (!(z < 0)) return;
  const found = beyondBoundary(context, at, inward, z);
  if (found.is !== "space" || found.space.ofPlot) return;
  shell.triangles(owner("outside"), triangles, out, mappingFor(out));
  const back: Vec3 = [-normal[0], -normal[1], 0];
  shell.triangles(owner(found.side), triangles, back, mappingFor(back));
}

/** The outline that a space's vault covers, or that of the space under any other ceiling. */
function vaultOutline(context: Context, space: PlanSpace): Edge[] {
  const { ceiling } = space.space;
  const vaulted = typeof ceiling === "object" && ceiling.vault;
  return (
    (vaulted ? ceilingSlice(context, space)?.outline : undefined) ??
    space.outline
  );
}

/** Divides the tops and feet at one height and writes what shows. */
function writeLevel(
  context: Context,
  shell: Shell,
  level: Level,
  bays: readonly OpenBay[],
): void {
  const { z } = level;
  const rings = [...level.up, ...level.down].map((f) => f.ring);
  rings.push(...level.open, ...level.through);
  const { plan } = context.bodies;
  const masses = plan.masses.filter(
    (m) => m.bottom <= z + 1e-6 && z <= m.top + 1e-6,
  );
  const atMass = masses.length > 0;
  if (atMass) {
    rings.push(...regionRings(context, z, true));
    for (const { box } of masses)
      rings.push(...cavityRoofRings(context.cavityPlan, box, z, context.lod));
    // The top of a mass divides where the sloping top or foot of a wall passes through it.
    for (const {
      body,
      base,
      top,
      outline,
      box,
    } of context.bodies.pieces.flat()) {
      const edge = context.bodies.walls.stretches[body.stretch]?.edge;
      if (
        edge?.shape !== "segment" ||
        !body.top ||
        z <= base ||
        z >= top ||
        !masses.some((mass) => boxesMeet(mass.box, box))
      )
        continue;
      const ring = outlinePoints(outline, context.lod);
      const profiles = { base: body.base, top: body.top };
      rings.push(...standing(edge, ring, profiles, { base: z, top: z }));
    }
  }
  const ofMass = (faces: LevelFace[]) =>
    faces.some((f) => f.maker.part === "mass");
  if (ofMass(level.up)) rings.push(...baysAt(bays, z + 1e-4));
  if (ofMass(level.down)) rings.push(...baysAt(bays, z - 1e-4));
  const openContext: Context = { ...context, bays };
  /** Whether a mass's face is in the opening of a bay, which the arcade's body holds. */
  const inOpening = (maker: Maker, p: Point, direction: 1 | -1) =>
    maker.part === "mass" &&
    inBay(bays, p, z + direction * 1e-4) &&
    !besideBay(bays, p, z - direction * 1e-4);
  // Where a slab steps at a support, a wall cap can be exposed on just one side.
  if (level.up.length > 0) {
    for (const lower of plan.spaces) {
      if (Math.abs((lower.ceilingTop ?? Infinity) - z) > 1e-6) continue;
      if (
        planSpacesNear(plan, lower.box).some(
          (upper) =>
            !upper.ofPlot &&
            upper.floor > z &&
            unsupportedUnderside(upper) > z + 1e-6 &&
            !within(upper.outline, lower.outline) &&
            overlap(upper.outline, lower.outline),
        )
      )
        rings.push(outlinePoints(lower.outline, context.lod));
    }
    // A floor slab that rests on a wall's top covers it as far as the edge of the slab.
    for (const space of plan.spaces)
      if (
        !space.ofPlot &&
        hasFloor(space) &&
        Math.abs((context.undersides.get(space.id) ?? Infinity) - z) <= 1e-6
      )
        rings.push(outlinePoints(space.outline, context.lod));
  }
  // A foot over an open edge rests on the ceiling to one side and shows on the other.
  if (level.down.length > 0) {
    for (const space of plan.spaces)
      if (Math.abs((space.ceilingTop ?? Infinity) - z) <= 1e-6)
        rings.push(outlinePoints(vaultOutline(context, space), context.lod));
    // A foot at the height of a floor shows past the edge of the slab, and over an area sunk in it.
    for (const space of plan.spaces) {
      if (space.ofPlot || !hasFloor(space) || Math.abs(space.floor - z) > 1e-6)
        continue;
      rings.push(outlinePoints(space.outline, context.lod));
      for (const { ring, floor } of areasIn(space, context.lod))
        if (floor < z - 1e-6) rings.push(ring);
    }
  }
  // At and below the ground, a foot divides at the plot's outline, where the earth gives way to the
  // open air.
  if (z <= 1e-6) rings.push(context.plot);
  // It divides at the outline of a mass it meets, since what lies beyond is masonry within it.
  for (const mass of masses)
    rings.push(outlinePoints(mass.outline, context.lod));
  const segments: [Point, Point][] = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      segments.push([ring[i] as Point, ring[(i + 1) % ring.length] as Point]);
    }
  }
  const upNear = finderOf(level.up, (f) => boxOfPoints(f.ring));
  const downNear = finderOf(level.down, (f) => boxOfPoints(f.ring));
  const openNear = finderOf(level.open, boxOfPoints);
  const throughNear = finderOf(level.through, boxOfPoints);
  for (const face of arrange(segments)) {
    const p = face.sample;
    const here = pointBox(p);
    const visible = (f: LevelFace, inward: 1 | -1) =>
      inRing(p, f.ring) &&
      (f.maker.part !== "mass" ||
        massHolds(
          context,
          f.maker.mass,
          p,
          heightBeside(context, p, z, inward),
        )) &&
      !(f.maker.mass && clearedAt(bays, f.maker.mass, p, z + inward * 1e-4));
    const cap = (faces: LevelFace[], inward: 1 | -1) =>
      faces.find((f) => f.maker.part !== "mass" && visible(f, inward)) ??
      preferredMass(
        faces,
        (f) => visible(f, inward),
        (f) => f.maker.mass,
      );
    const up = cap(upNear(here), -1);
    const down = cap(downNear(here), 1);
    if ((up === undefined) === (down === undefined)) continue;
    if (up !== undefined && openNear(here).some((r) => inRing(p, r))) continue;
    if (throughNear(here).some((r) => inRing(p, r))) continue;
    let side: Side;
    let maker: Maker;
    if (up !== undefined) {
      const above = beyondVertical(
        inOpening(up.maker, p, 1) ? openContext : context,
        p,
        z,
        1,
      );
      if (above.is === "hidden") continue;
      if (
        (up.maker.part === "mass" ||
          (atMass && massAt(context, p, heightBeside(context, p, z, -1)))) &&
        spacesNear(context, here).some((s) => {
          const slice = sliceAt(context.bodies.interiors.get(s.id), z + 1e-5);
          return (
            !s.ofPlot &&
            hasFloor(s) &&
            Math.abs(s.floor - z) <= 1e-6 &&
            slice !== undefined &&
            holdsAt(context, slice.outline, p)
          );
        })
      )
        continue;
      side =
        up.maker.part === "mass" && above.is === "space"
          ? above.side
          : "outside";
      maker = up.maker;
    } else {
      maker = (down as LevelFace).maker;
      const resting = spacesNear(context, here).some(
        (s) =>
          s.ceilingTop !== undefined &&
          Math.abs(s.ceilingTop - z) <= 1e-6 &&
          holdsAt(context, vaultOutline(context, s), p),
      );
      if (resting) continue;
      const mark = down?.overVault
        ? besideVault(context, p, z)
        : markBeyondVertical(
            inOpening(maker, p, -1) ? openContext : context,
            p,
            z,
            -1,
          );
      if (mark === undefined) continue;
      side = mark;
    }
    const normal: Vec3 = [0, 0, up !== undefined ? 1 : -1];
    writeConstruction(
      shell,
      solidOwner(maker, side, up !== undefined ? "top" : "foot"),
      maker.bands,
      face.triangles.map(
        (t) =>
          [
            [t[0][0], t[0][1], z],
            [t[1][0], t[1][1], z],
            [t[2][0], t[2][1], z],
          ] as [Vec3, Vec3, Vec3],
      ),
      normal,
      up !== undefined,
    );
  }
}

type RevealPatch = {
  triangles: [Vec3, Vec3, Vec3][];
  backing:
    { is: "wall"; body: Body } | { is: "mass"; mass: PlanMass } | undefined;
};

/** Divides a lining into patches whose backing can be sampled independently. */
function revealBacking(context: Context, frame: HoleFrame) {
  const { placed } = frame;
  const points = holeFaces(frame).flatMap((face) => face.points);
  points.push(...frame.filling.map((p) => holePoint(frame, p, frame.inset)));
  if (!frame.through)
    points.push(...frame.front.map((p) => holePoint(frame, p, frame.depth)));
  const box = {
    min: [
      Math.min(...points.map((p) => p[0])),
      Math.min(...points.map((p) => p[1])),
    ] as Point,
    max: [
      Math.max(...points.map((p) => p[0])),
      Math.max(...points.map((p) => p[1])),
    ] as Point,
  };
  const { low, high } = placed;
  const plan = context.cavityPlan;
  const masses = plan.masses.filter(
    (m) => boxesMeet(box, m.box) && m.bottom <= high && m.top >= low,
  );
  if (!masses.length) return undefined;
  const walls = partsNear(context, piecesOf(context.bodies), box).flatMap(
    (piece) => {
      if (piece.base > high || piece.top < low || !boxesMeet(box, piece.box))
        return [];
      const edge = context.bodies.walls.stretches[piece.body.stretch]?.edge;
      return wallCells(roofWallBody(piece, edge, context.lod, high + 1)).map(
        (planes) => ({ planes, body: piece.body }),
      );
    },
  );
  const cells = walls.map(({ planes }) => planes);
  const prism = (outline: readonly Edge[], bottom: number, top: number) =>
    penetrationCells({
      outline: outlinePoints(outline, context.lod),
      bottom,
      top,
    });
  for (const mass of masses)
    cells.push(...prism(mass.outline, mass.bottom, mass.top));
  for (const space of plan.spaces) {
    if (!masses.some((m) => cutsMass(space, m) && boxesMeet(space.box, m.box)))
      continue;
    for (const slice of context.bodies.interiors.get(space.id)?.slices ?? []) {
      if (slice.base > high || topOf(slice) < low) continue;
      cells.push(...prism(slice.outline, slice.base, topOf(slice)));
    }
    if (space.space.ceiling !== "roof") continue;
    for (const roof of plan.roofs) {
      if (!boxesMeet(box, roof.box)) continue;
      const footprint = prism(roof.outline, low - 1, high + 1);
      cells.push(...footprint);
      for (const roofPlane of roof.planes ?? []) {
        const height = ([x, y]: Vec3) => planeHeight(roofPlane, [x, y]);
        const boundary = (distance: PlaneDistance) =>
          cells.push(...footprint.map((cell) => [...cell, distance]));
        boundary((p) => p[2] - height(p));
        for (const limit of cavityRoofLimits(plan, space))
          boundary((p) => limit - height(p));
      }
    }
  }
  return (triangle: [Vec3, Vec3, Vec3], normal: Vec3): RevealPatch[] => {
    const [origin, end] = triangle;
    const along = vector3.sub(end, origin);
    const length = Math.hypot(...along);
    const u: Vec3 = [along[0] / length, along[1] / length, along[2] / length];
    const v = vector3.cross(normal, u);
    const project = (p: Vec3): Point => {
      const local = vector3.sub(p, origin);
      return [vector3.dot(local, u), vector3.dot(local, v)];
    };
    const lift = ([x, y]: Point): Vec3 => [
      origin[0] + u[0] * x + v[0] * y,
      origin[1] + u[1] * x + v[1] * y,
      origin[2] + u[2] * x + v[2] * y,
    ];
    const perimeter = triangle.map(project);
    // A cell contributes only where its bounded section meets the lining.
    const sections = cells.flatMap((cell) => {
      const section = cell.reduce(
        (face, plane) => clipFace(face, plane),
        triangle.slice(),
      );
      return section.length < 3 ? [] : [section.map(project)];
    });
    return arrange(ringSegments([perimeter, ...sections])).map(
      (patch): RevealPatch => {
        // The normal points into the hole. Sample just inside the material across the lining.
        const sample = vector3.sub(lift(patch.sample), [
          normal[0] * 1e-8,
          normal[1] * 1e-8,
          normal[2] * 1e-8,
        ]);
        const triangles = patch.triangles.map(
          ([a, b, c]): [Vec3, Vec3, Vec3] => [lift(a), lift(b), lift(c)],
        );
        const wall = walls.find(({ planes }) =>
          planes.every((plane) => plane(sample) >= -1e-9),
        );
        if (wall !== undefined)
          return { triangles, backing: { is: "wall", body: wall.body } };
        const mass = preferredMass(
          masses,
          (m) => massHolds(context, m, [sample[0], sample[1]], sample[2]),
          (m) => m,
        );
        return {
          triangles,
          backing: mass === undefined ? undefined : { is: "mass", mass },
        };
      },
    );
  };
}

/** The reveals of a hole: the lining from each face to the filling, or the back and sides of a recess. */
function makeReveals(context: Context, shell: Shell, frame: HoleFrame): void {
  const { placed } = frame;
  const standing = wallAtSill(frame)?.stands;
  const wall = standing?.is === "wall" ? standing : undefined;
  const fallback = {
    construction:
      (standing?.is === "arcade" ? standing.arcade.wall : wall?.wall)
        ?.construction ?? "masonry",
    bands: wall?.bands,
  };
  const backing = revealBacking(context, frame);
  if (backing !== undefined) shell.shareRevealEdges(placed.opening.id);
  const writeLining = (
    triangle: [Vec3, Vec3, Vec3],
    normal: Vec3,
    side: Side,
    wallPart: WallPart,
  ) => {
    const patches = backing?.(triangle, normal) ?? [
      { triangles: [triangle], backing: undefined },
    ];
    for (const { triangles, backing } of patches) {
      const { construction, bands } =
        backing?.is === "mass"
          ? { construction: backing.mass.construction, bands: undefined }
          : (backing?.body ?? fallback);
      const owner: Owner = {
        buffer: `construction:${construction}`,
        feature: placed.opening.id,
        part: "reveal",
        side,
        ...(backing?.is === "mass" ? {} : { wallPart }),
      };
      writeConstruction(
        shell,
        owner,
        bands,
        triangles,
        normal,
        wallPart === "sill",
      );
    }
  };
  // An edge of the profile at or above the wall's top at the hole lines nothing: the hole is open
  // to the sky there, as a gateway in a free-standing wall is.
  const top = wallTopAt(frame);
  const open = (p: Point, q: Point) =>
    frame.origin[2] + Math.min(p[1], q[1]) >= top - 1e-6;
  const lining = (reveal: Reveal, side: Side) => {
    const { from, fromY, toY } = reveal;
    if (toY - fromY <= 1e-9) return;
    const n = from.length;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      if (open(from[i] as Point, from[j] as Point)) continue;
      const wallPart: WallPart =
        placed.opening.head === "circle"
          ? "head"
          : i === 0
            ? "sill"
            : i === 1 || j === 0
              ? "reveal"
              : "head";
      for (const local of liningTriangles(frame, reveal, i)) {
        const triangle = local.map(([x, y, z]) =>
          holePoint(frame, [x, z], y),
        ) as [Vec3, Vec3, Vec3];
        const own = newell(triangle);
        const length = Math.hypot(own[0], own[1], own[2]);
        if (!(length > 1e-12)) continue;
        // The profile runs anticlockwise seen from the front, so the lining is wound towards the
        // hole's axis. Each triangle has its own normal, which leans with the splay of the hole.
        const normal: Vec3 = [
          own[0] / length,
          own[1] / length,
          own[2] / length,
        ];
        writeLining(triangle, normal, side, wallPart);
      }
    }
  };
  const [near, far] = revealsOf(frame);
  if (!frame.through) {
    lining(near, frame.frontMark);
    for (const face of recessFaces(frame)) {
      if (face.length < 3) continue;
      const indices = triangulate(face.map(([x, , z]): Point => [x, z]));
      const points = face.map(([x, y, z]) => holePoint(frame, [x, z], y));
      const [lo, hi] = [
        face.reduce((a, b) => (b[0] < a[0] ? b : a)),
        face.reduce((a, b) => (b[0] > a[0] ? b : a)),
      ];
      const slope = (hi[1] - lo[1]) / (hi[0] - lo[0]);
      const towards = normalise(sub(scale(frame.x, slope), frame.y));
      const normal: Vec3 = [towards[0], towards[1], 0];
      for (let i = 0; i + 2 < indices.length; i += 3)
        writeLining(
          [0, 1, 2].map((k) => points[indices[i + k] as number]) as [
            Vec3,
            Vec3,
            Vec3,
          ],
          normal,
          frame.frontMark,
          "recess-back",
        );
    }
    return;
  }
  // The two faces of a curved wall divide the lining at different points along the
  // filling. If the profile stays the same, draw across it so the coplanar triangles
  // share edges and can be simplified together.
  if (
    context.lod.level === "reduced" &&
    frame.mouths?.back &&
    frame.frontMark === "outside" &&
    frame.backMark === "outside" &&
    hasUniformProfile(frame)
  ) {
    lining({ ...near, toY: frame.depth }, "outside");
    return;
  }
  const filled = placed.opening.kind !== undefined;
  const either: Side =
    frame.frontMark === "outside" || frame.backMark === "outside"
      ? "outside"
      : "inside";
  lining(near, filled ? frame.frontMark : either);
  if (far !== undefined) lining(far, filled ? frame.backMark : either);
}

/** The top of the wall a hole is cut through, at the hole. */
function wallTopAt(frame: HoleFrame): number {
  const { stretch, spot } = frame.placed;
  const first = wallAtSill(frame);
  if (first?.top === undefined || first.stands.is !== "wall") return Infinity;
  let top = heightAt(first.top, spot.at);
  for (const band of stretch.bands.slice(stretch.bands.indexOf(first) + 1)) {
    if (
      band.stands.is !== "wall" ||
      band.stands.wall.thickness !== first.stands.wall.thickness ||
      Math.abs(heightAt(band.base, spot.at) - top) > 1e-6
    )
      break;
    if (band.top === undefined) return Infinity;
    top = heightAt(band.top, spot.at);
  }
  return top;
}

/** The physical wall at the hole's sill, independent of its construction changes. */
function wallAtSill(frame: HoleFrame) {
  const { stretch, spot, sill } = frame.placed;
  return stretch.bands.find(
    (b) =>
      b.stands.is !== "open" &&
      heightAt(b.base, spot.at) <= sill + 1e-6 &&
      (b.top === undefined || sill < heightAt(b.top, spot.at) - 1e-6),
  );
}

/**
 * The middle of the span of a face, given as triangles in a plane's (u, z), along the line through
 * a point inside it at the point's height: the middle of the run of the face that holds the point.
 */
function middleAcross(triangles: [Point, Point, Point][], p: Point): number {
  const [u, z] = p;
  const spans: [number, number][] = [];
  for (const t of triangles) {
    const cuts: number[] = [];
    for (let k = 0; k < 3; k++) {
      const a = t[k] as Point;
      const b = t[(k + 1) % 3] as Point;
      if ((a[1] - z) * (b[1] - z) > 0 || a[1] === b[1]) continue;
      cuts.push(a[0] + ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]));
    }
    if (cuts.length >= 2) spans.push([Math.min(...cuts), Math.max(...cuts)]);
  }
  spans.sort((x, y) => x[0] - y[0]);
  let from = u;
  let to = u;
  let grew = true;
  while (grew) {
    grew = false;
    for (const [lo, hi] of spans) {
      if (lo <= to + 1e-9 && hi >= from - 1e-9 && (lo < from || hi > to)) {
        from = Math.min(from, lo);
        to = Math.max(to, hi);
        grew = true;
      }
    }
  }
  return (from + to) / 2;
}
