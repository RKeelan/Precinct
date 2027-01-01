/**
 * What the layout works from: the derived walls, their bodies and junctions, the clear interiors
 * of the spaces and the openings placed on the walls, all in the plot's frame and z, with the
 * marks of the spaces and a way to tell what lies beyond a face.
 */

import { layoutOf } from "../bodies/derive.ts";
import { cavityAt, topAt } from "../bodies/interiors.ts";
import { type Layout as Bodies, sliceAt, topOf } from "../bodies/layout.ts";
import { type Placed, placeAll } from "../bodies/opening-checks.ts";
import type { BodyPiece } from "../bodies/outlines.ts";
import type { Body } from "../bodies/types.ts";
import type { Placement, Side, Vec3 } from "../look.ts";
import { type Edge, pathEdges } from "../model/edges.ts";
import { edgeToPlot, heightOut } from "../model/frames.ts";
import { holderById } from "../model/queries.ts";
import { distanceAlong, overlap } from "../model/region.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import type { BuildingModel, Holder, Id, Wing } from "../model/types.ts";
import {
  add,
  distance,
  left,
  normalise,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";
import {
  type Box,
  boxesMeet,
  boxOf,
  boxOfPoints,
  pointBox,
} from "../walls/box.ts";
import { deriveWalls } from "../walls/derive.ts";
import { type Extent, ExtentIndex } from "../walls/extent-index.ts";
import {
  compareMasses,
  cutsMass,
  hasFloor,
  type Plan,
  type PlanMass,
  type PlanSpace,
  spacesNear as planSpacesNear,
} from "../walls/plan.ts";
import { heightAt, highest, lowest } from "../walls/profiles.ts";
import {
  highestAt,
  type Plane,
  planeHeight,
  type RoofSurface,
} from "../walls/roofs.ts";
import {
  affectsSlabBearing,
  ceilingBeneath,
  unsupportedUnderside,
} from "../walls/slabs.ts";
import type { ArcadeStanding } from "../walls/types.ts";
import {
  type RegionSample,
  type Ring,
  SNAP,
  adjacentStation,
  nextStation,
  boundaryStations,
  inRing,
  ringArea,
} from "./arrangement.ts";
import { inBay, type OpenBay, openHeights } from "./bays.ts";
import { type Detail, type Lod, outlinePoints, uniform } from "./facet.ts";
import { leastGap, type Openness, opennessOf } from "./openness.ts";
import { exteriorDetail } from "./plot-curves.ts";
import {
  clipCover,
  curvedFacets,
  facetPlane,
  roofPointToPlot,
} from "./roof-geometry.ts";

/** Something the file uses that this layout does not build yet. */
export interface Unbuilt {
  feature: Id;
  what: string;
}

/** What lies beyond a face at a point: a space, the open air, or something that hides the face. */
export type Beyond =
  | { is: "space"; space: PlanSpace; side: Side }
  | { is: "air" }
  | { is: "hidden" };

export interface Context {
  model: BuildingModel;
  /** The level of detail, with the curves that the layout divides more finely than the level does. */
  lod: Detail;
  bodies: Bodies;
  cavityPlan: Plan;
  /** The spaces within walls, which the layout leaves out with everything in or on them. */
  leftOut: ReadonlySet<Id>;
  placed: Placed[];
  /** The plot's outline in its frame, anticlockwise, at the level of detail. */
  plot: Ring;
  /** The open edges of spaces that lie along the plot's outline below the ground. */
  openSpans: OpenSpan[];
  /** The height of the earth's bottom. */
  bottom: number;
  /** A representative slab underside for each building space, used to bound shell cuts. */
  undersides: Map<Id, number>;
  slabRoofs: Map<PlanSpace, { ring: Ring; plane: Plane }[]>;
  openness: Openness;
  /** The spaces that are enclosed: roofed, and not open to the outdoors. */
  enclosed: Set<Id>;
  /**
   * The bays and openings to leave out of the bodies that they are cut from, for what lies beside a
   * mass or the earth that shows through one. Without them, a body is the whole of its wall.
   */
  bays?: readonly OpenBay[];
  /** Notes something the file uses that is not built, once for each feature and description. */
  unbuilt(feature: Id, what: string): void;
  unbuilts: Unbuilt[];
}

/** The context of a model's layout at a level of detail, or of that of an exterior drawing. */
export function contextOf(
  model: BuildingModel,
  level: Lod,
  exterior = false,
): Context {
  const walls = deriveWalls(model).walls;
  const { layout: derived } = layoutOf(model, walls, () => {});
  // The masonry cavity builder handles spaces that meet a subtractive mass. Wall-only passages are omitted
  // together with their faces and placements.
  const within = derived.plan.spaces.filter(
    (s) => s.space.inWall && !meetsMass(derived, s),
  );
  const leftOut = new Set(within.map((s) => s.id));
  const placed = placeAll(derived);
  const spaces = derived.plan.spaces.filter((s) => !leftOut.has(s.id));
  const bodies: Bodies =
    within.length === 0
      ? derived
      : {
          ...derived,
          plan: {
            ...derived.plan,
            spaces,
            spaceById: new Map(spaces.map((s) => [s.id, s])),
          },
        };
  const lod =
    exterior && level === "reduced"
      ? exteriorDetail(model, bodies)
      : uniform[level];
  const unbuilts: Unbuilt[] = [];
  const seen = new Set<string>();
  const context: Context = {
    model,
    lod,
    bodies,
    cavityPlan: bodies.plan,
    leftOut,
    placed: placed.filter((p) => !leftOut.has(p.opening.on)),
    plot: plotRing(model, lod),
    openSpans: [],
    bottom: 0,
    undersides: undersidesOf(bodies),
    slabRoofs: new Map(),
    openness: { rooms: new Set(), lofts: new Set(), at: () => false },
    enclosed: new Set(),
    unbuilt(feature, what) {
      const key = `${feature}\u0000${what}`;
      if (seen.has(key)) return;
      seen.add(key);
      unbuilts.push({ feature, what });
    },
    unbuilts,
  };
  for (const space of within)
    context.unbuilt(space.id, "a space within a wall");
  for (const { opening } of placed) {
    if (leftOut.has(opening.on)) {
      context.unbuilt(opening.id, "an opening on a space within a wall");
    }
  }
  context.bottom = earthBottom(context);
  context.openSpans = openSpansOf(context);
  context.openness = opennessOf(context);
  for (const { id, roofed } of context.bodies.plan.spaces)
    if (roofed && !context.openness.rooms.has(id)) context.enclosed.add(id);
  return context;
}

/** The roof facets clipped to the heights at which they can carry each slab. */
export function setSlabRoofs(context: Context, placements: Placement[]): void {
  const facets = placements.flatMap((p) =>
    p.group === "roof" && "facets" in p
      ? p.facets.map(({ points }) => points.map(roofPointToPlot(p)))
      : [],
  );
  for (const space of context.bodies.plan.spaces) {
    if (space.ofPlot) continue;
    const fallback = unsupportedUnderside(space);
    const roofs = facets.flatMap((points: Vec3[]) => {
      if (
        !points.some(([, , z]) => z > fallback + 1e-6) ||
        !points.some(([, , z]) => z <= space.floor + 1e-6)
      )
        return [];
      const plane = facetPlane(points);
      if (plane === undefined) return [];
      const band = clipCover(
        clipCover(points, 2, fallback, 1),
        2,
        space.floor,
        -1,
      );
      const ring = band.map(([x, y]): Point => [x, y]);
      return Math.abs(ringArea(ring)) > 1e-12 ? [{ ring, plane }] : [];
    });
    context.slabRoofs.set(space, roofs);
  }
}

/** The surface carrying the slab around the given point. */
export function slabBearing(
  context: Context,
  space: PlanSpace,
  p: RegionSample,
  spaces?: PlanSpace[],
): number | Plane {
  return bearingAt(context, space, p, spaces);
}

function bearingAt(
  context: Context,
  space: PlanSpace,
  p: Point,
  spaces = spacesAt(context, p),
): number | Plane {
  if (space.ofPlot) return space.floor;
  const support = slabSupportAt(context, space, p, spaces);
  if (support !== undefined) return support;
  let height = unsupportedUnderside(space);
  let bearing: number | Plane = height;
  for (const roof of context.slabRoofs.get(space) ?? []) {
    if (!inRing(p, roof.ring)) continue;
    const z = planeHeight(roof.plane, p);
    if (z <= height) continue;
    height = z;
    bearing = roof.plane;
  }
  return bearing;
}

/** Bearing on each interval of a slab section split at its support boundaries. */
export function slabBearingAlong(
  context: Context,
  space: PlanSpace,
  origin: Point,
  axis: Point,
  from: number,
  to: number,
  breaks: readonly number[],
): { from: number; to: number; bearing: number | Plane }[] {
  const boundaries = boundaryStations(
    origin,
    axis,
    slabSupportRings(
      context,
      space,
      boxOfPoints([
        add(origin, scale(axis, from)),
        add(origin, scale(axis, to)),
      ]),
    ),
  );
  const stations = [...new Set([...boundaries, ...breaks])]
    .filter((x) => x > from + SNAP && x < to - SNAP)
    .sort((a, b) => a - b);
  const cuts = [from, ...stations, to];
  return cuts.slice(1).flatMap((end, i) => {
    const start = cuts[i] as number;
    if (end - start <= SNAP) return [];
    const point = add(origin, scale(axis, (start + end) / 2));
    return [
      { from: start, to: end, bearing: bearingAt(context, space, point) },
    ];
  });
}

/** Plan boundaries near `box` that can change which support carries a slab. */
export function slabSupportRings(
  context: Context,
  space: PlanSpace,
  box: Box,
): Ring[] {
  return [
    ...spacesNear(context, box)
      .filter((other) => affectsSlabBearing(space, other))
      .map((other) => facetedOutline(context, other.outline).ring),
    ...partsNear(context, context.bodies.plan.masses, box)
      .filter((mass) => mass.top <= space.floor + TOLERANCE)
      .map((mass) => facetedOutline(context, mass.outline).ring),
    ...(context.slabRoofs.get(space) ?? []).map(({ ring }) => ring),
  ];
}

/** A box that holds the whole plan. */
const EVERYWHERE: Box = {
  min: [-Infinity, -Infinity],
  max: [Infinity, Infinity],
};

const extents = new WeakMap<Detail, WeakMap<Bodies["pieces"], Box>>();

/** A box round the plot and everything on it, with a metre to spare. */
function extentOf(context: Context): Box {
  const { plan, pieces, fills } = context.bodies;
  const cache = cacheOf(extents, context.lod);
  let extent = cache.get(pieces);
  if (extent === undefined) {
    const parts = [...piecesOf(context.bodies), ...fills, ...plan.masses];
    const boxes = [
      ...parts.map(({ outline }) => facetedOutline(context, outline)),
      ...plan.spaces.map((space) => boundsOf(context, space)),
    ];
    const { min, max } = boxOfPoints([
      ...context.plot,
      ...boxes.flatMap((box) => [box.min, box.max]),
    ]);
    extent = {
      min: [min[0] - 1, min[1] - 1],
      max: [max[0] + 1, max[1] + 1],
    };
    cache.set(pieces, extent);
  }
  return extent;
}

/**
 * Plan boundaries of the regions that can be found beside a shell edge: all of those that reach
 * into `box`, and perhaps others.
 */
export function regionRings(
  context: Context,
  z: number,
  atLevel = false,
  box = EVERYWHERE,
): Ring[] {
  const { bodies } = context;
  const { plan, interiors } = bodies;
  const rings = [context.plot];
  const include = (outline: readonly Edge[]) =>
    rings.push(facetedOutline(context, outline).ring);
  const near = { ...box, low: z, high: z };
  for (const space of spacesNear(context, box)) {
    include(space.outline);
    const interior = interiors.get(space.id);
    if (atLevel) {
      // A room can widen above a wall top. Divide the level along both
      // outlines even when the adjoining slices round to different heights.
      for (const slice of interior?.slices ?? [])
        if (slice.base <= z + SNAP && topOf(slice) >= z - SNAP)
          include(slice.outline);
    } else {
      const slice =
        sliceAt(interior, z) ?? sliceAt(interior, space.floor + 1e-4);
      if (slice !== undefined) include(slice.outline);
    }
    for (const { ring } of areasIn(space, context.lod)) rings.push(ring);
  }
  for (const piece of partsNear(context, piecesOf(bodies), near))
    if (piece.base <= z && z <= piece.top) include(piece.outline);
  for (const fill of partsNear(context, bodies.fills, near))
    if (fill.base <= z && z <= (fill.top ?? Infinity)) include(fill.outline);
  for (const mass of partsNear(context, plan.masses, near))
    if (mass.bottom <= z && z <= mass.top) include(mass.outline);
  // Below the ground, a pool stops where a building takes the ground's place.
  if (z < 0) rings.push(...displacingRings(context, box));
  return rings;
}

/**
 * A point beside a boundary, in the first region along a ray from it at a height. The plan
 * boundaries are looked up near the origin first, and then farther along the ray until one is met.
 */
export function pointInRegionBeside(
  context: Context,
  origin: Point,
  axis: Point,
  z: number,
  extra: Ring[] = [],
  displaced = false,
): Point {
  // Nothing stands beyond the place where the ray leaves the plan.
  const { min, max } = extentOf(context);
  const leaves = ([0, 1] as const).map((k) =>
    axis[k] === 0
      ? Infinity
      : ((axis[k] > 0 ? max[k] : min[k]) - origin[k]) / axis[k],
  );
  const farthest = Math.min(...leaves);
  for (let reach = 1; ; reach *= 4) {
    const box = boxOfPoints([origin, add(origin, scale(axis, reach))]);
    const rings = regionRings(context, z, false, box);
    if (displaced) rings.push(...displacingRings(context, box));
    const next = [...extra, ...rings].reduce(
      (least, ring) => Math.min(least, nextStation(origin, axis, ring, box)),
      Infinity,
    );
    if (reach > farthest || next <= reach)
      return add(origin, scale(axis, adjacentStation([next])));
  }
}

declare const verticalRegion: unique symbol;
type VerticalSample = {
  readonly point: Point;
  readonly height: number;
  readonly [verticalRegion]: true;
};
type RegionQuery = [VerticalSample] | [RegionSample, number, Point?];

/** The height of a point in the first region above or below a shell surface. */
export function heightBeside(
  context: Context,
  p: Point,
  z: number,
  direction: 1 | -1,
): number {
  const boundaries = [0, ...solidAtPoint(context, p).flat()];
  const spaces = spacesAt(context, p);
  for (const space of spaces) {
    boundaries.push(
      space.floor,
      floorAt(context, space, p),
      undersideAt(context, space, p, spaces),
      topAt(context.cavityPlan, space, p),
    );
  }
  return (
    z +
    direction *
      adjacentStation(boundaries.map((height) => direction * (height - z)))
  );
}

function verticalSample(
  context: Context,
  point: Point,
  z: number,
  direction: 1 | -1,
): VerticalSample {
  return {
    point,
    height: heightBeside(context, point, z, direction),
  } as VerticalSample;
}

/**
 * An open edge of a space that lies along the plot's outline below the ground: from `a` to `b`, with
 * the plot to its left, between the heights `low` and `high`. Beyond it, the earth closes the space.
 */
interface OpenSpan {
  a: Point;
  b: Point;
  low: number;
  high: number;
}

/**
 * The open edges of spaces that lie along a straight part of the plot's outline below the ground,
 * with a space on one side and none on the other.
 */
function openSpansOf(context: Context): OpenSpan[] {
  const { plot } = context;
  const spans: OpenSpan[] = [];
  for (const stretch of context.bodies.walls.stretches) {
    const { edge } = stretch;
    if (edge.shape !== "segment") continue;
    const side = plot.findIndex((a, i) => {
      const b = plot[(i + 1) % plot.length] as Point;
      return onSegment(edge.start, a, b) && onSegment(edge.end, a, b);
    });
    if (side < 0) continue;
    const a = plot[side] as Point;
    const b = plot[(side + 1) % plot.length] as Point;
    // Run the span as the outline runs, with the plot to its left.
    const forward =
      (b[0] - a[0]) * (edge.end[0] - edge.start[0]) +
        (b[1] - a[1]) * (edge.end[1] - edge.start[1]) >
      0;
    for (const band of stretch.bands) {
      if (band.stands.is !== "open") continue;
      if ((band.left === undefined) === (band.right === undefined)) continue;
      const low = lowest(band.base);
      const high = Math.min(band.top === undefined ? 0 : highest(band.top), 0);
      if (!(high - low > 1e-6)) continue;
      spans.push({
        a: forward ? edge.start : edge.end,
        b: forward ? edge.end : edge.start,
        low,
        high,
      });
    }
  }
  return spans;
}

/** Whether a point lies on the segment from `a` to `b`. */
export function onSegment(p: Point, a: Point, b: Point): boolean {
  const d: Point = [b[0] - a[0], b[1] - a[1]];
  const length = Math.hypot(d[0], d[1]);
  if (length <= 1e-9) return false;
  const t = ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / length;
  const off = Math.abs((p[0] - a[0]) * d[1] - (p[1] - a[1]) * d[0]) / length;
  return off <= 1e-6 && t >= -1e-6 && t <= length + 1e-6;
}

/** The plot's outline in its frame, anticlockwise. */
function plotRing(model: BuildingModel, lod: Detail): Ring {
  const ring = outlinePoints(
    model.plot.outline.edges.map((e) => edgeToPlot(model.plot.frame, e)),
    lod,
  );
  return ringArea(ring) < 0 ? ring.reverse() : ring;
}

/** The underside of the floor slab of each space of a building. */
function undersidesOf(bodies: Bodies): Map<Id, number> {
  const { spaces, masses } = bodies.plan;
  const undersides = new Map<Id, number>();
  for (const space of spaces) {
    if (space.ofPlot) continue;
    const overlaps = (part: PlanSpace | PlanMass) =>
      boxesMeet(part.box, space.box) && overlap(part.outline, space.outline);
    // Only the highest ceiling and the highest floor of a space with none count.
    const lower = planSpacesNear(bodies.plan, space.box).filter(
      (s) => s !== space && affectsSlabBearing(space, s),
    );
    const beneath = [
      lower
        .filter((s) => s.ceilingTop !== undefined)
        .sort((a, b) => (b.ceilingTop as number) - (a.ceilingTop as number))
        .find(overlaps),
      lower
        .filter((s) => s.ceilingTop === undefined)
        .sort((a, b) => b.floor - a.floor)
        .find(overlaps),
    ].filter((s) => s !== undefined);
    const under = masses.filter(overlaps);
    undersides.set(
      space.id,
      ceilingBeneath(space, beneath, under) ?? unsupportedUnderside(space),
    );
  }
  return undersides;
}

/** The local underside of a slab at a point that `spaces` hold. */
function undersideAt(
  context: Context,
  space: PlanSpace,
  p: Point,
  spaces: PlanSpace[],
): number {
  if (space.ofPlot) return space.floor;
  return (
    slabSupportAt(context, space, p, spaces) ??
    Math.max(
      unsupportedUnderside(space),
      highestAt(context.bodies.plan.roofs, p, space.floor) ?? -Infinity,
    )
  );
}

/** The spaces whose outlines hold a point, in order. */
export function spacesAt(context: Context, p: Point): PlanSpace[] {
  // Several things are often looked up at one point in turn.
  const { spaces } = context.bodies.plan;
  const last = lastFound.get(spaces);
  if (last?.lod === context.lod && last.x === p[0] && last.y === p[1])
    return last.found;
  const found = spacesNear(context, pointBox(p)).filter((space) =>
    holdsAt(context, space.outline, p),
  );
  lastFound.set(spaces, { lod: context.lod, x: p[0], y: p[1], found });
  return found;
}

/** The spaces found at the last point, for each list of spaces. */
const lastFound = new WeakMap<
  readonly PlanSpace[],
  { lod: Detail; x: number; y: number; found: PlanSpace[] }
>();

/** The ceiling or mass bearing a slab at a point that `spaces` hold. */
function slabSupportAt(
  context: Context,
  space: PlanSpace,
  p: Point,
  spaces: PlanSpace[],
): number | undefined {
  return ceilingBeneath(
    space,
    spaces,
    partsNear(context, context.bodies.plan.masses, pointBox(p)).filter((m) =>
      holdsAt(context, m.outline, p),
    ),
  );
}

/** The holder of a feature. */
export function holderFor(context: Context, id: Id): Holder {
  const entry = context.model.features.get(id);
  const holder =
    entry === undefined ? undefined : holderById(context.model, entry.holder);
  return holder ?? context.model.plot;
}

/** The building that owns a feature, including derived features and those in wings. */
export function buildingFor(context: Context, feature: Id): Id {
  const holder = holderFor(context, feature.split(":")[0] ?? feature);
  return holder.sort === "wing" ? (holder as Wing).building : holder.id;
}

/**
 * The surfaces of roofs, with each curved one resolved to the planes of its mesh. `closed` covers
 * an oculus as well.
 */
export function facetedRoofs(
  context: Context,
  roofs: readonly RoofSurface[],
  closed = false,
): RoofSurface[] {
  return roofs.flatMap((surface): RoofSurface[] => {
    if (surface.planes !== undefined) return [surface];
    const holder = holderFor(context, surface.id);
    const roof = holder.roofs.get(surface.id);
    if (roof === undefined) return [surface];
    return curvedFacets(
      closed ? { ...roof, oculus: undefined } : roof,
      holder,
      surface,
      outlinePoints(surface.outline, context.lod),
      context.lod,
    ).flatMap(({ points }) => {
      const ring = points.map(([x, y]): Point => [x, y]);
      const plane = facetPlane(points);
      // A facet over an edge that the apex stands on is upright.
      if (plane === undefined || ringArea(ring) <= 1e-9) return [];
      const outline = pathEdges(ring, true);
      return [
        {
          id: surface.id,
          outline,
          box: boxOf(outline),
          planes: [plane],
          heightAt: (p: Point) => planeHeight(plane, p),
        },
      ];
    });
  });
}

/** The mark of a space: `inside` where it is enclosed. */
export function markOf(context: Context, space: Id): Side {
  return context.enclosed.has(space) ? "inside" : "outside";
}

/**
 * The part of a space's clear interior that its ceiling covers. A vault keeps the plan that it has
 * at its springing, so it stops at the face of a wall that ends beside it. A flat ceiling has the
 * plan at its own height, and runs over such a wall.
 */
export function ceilingSlice(
  context: Context,
  { id, space, holder, ceilingTop }: PlanSpace,
) {
  const { ceiling } = space;
  const z =
    typeof ceiling === "object" && ceiling.vault
      ? heightOut(holder.frame, ceiling.springing) + 1e-4
      : (ceilingTop ?? Infinity) - 1e-4;
  return sliceAt(context.bodies.interiors.get(id), z);
}

/** The height of the highest crown among the bays of an arcade. */
export function crownOf(context: Context, { source }: ArcadeStanding): number {
  const bays = context.bodies.arcades.find(
    (a) => a.space === source.space && a.edge === source.edge,
  );
  return Math.max(...(bays?.bays.map((b) => b.crown) ?? []));
}

/**
 * The middle of each part of a line from `a` to `b` that the rings divide it into, where they meet
 * a face at an offset from the line. Different things can stand against each part.
 */
export function partsAlong(
  a: Point,
  b: Point,
  offset: Point,
  rings: Ring[],
): Point[] {
  const length = distance(a, b);
  const along = scale(sub(b, a), 1 / length);
  const stations = [
    0,
    length,
    ...boundaryStations(add(a, offset), along, rings),
  ]
    .filter((at) => at >= 0 && at <= length)
    .sort((x, y) => x - y);
  return stations.flatMap((from, i) => {
    const to = stations[i + 1];
    if (to === undefined || to - from < Math.min(leastGap, length / 2))
      return [];
    return [add(a, scale(along, (from + to) / 2))];
  });
}

/**
 * What lies at a point and height, seen from a face: a space whose extent holds it, the open air,
 * or something that hides the face there, such as a slab, masonry or the earth. Beyond the plot's
 * outline is the open air, but for the earth that closes a space's open edge on the outline below
 * the ground, which a vertical face meets where `from`, the point on the face that `p` is probed
 * from, lies on the edge.
 */
export function beyond(context: Context, ...sample: RegionQuery): Beyond {
  if (sample.length === 1)
    return classifyRegion(context, sample[0].point, sample[0].height);
  return classifyRegion(context, ...sample);
}

/** What lies in the first region above or below a shell surface. */
export function beyondVertical(
  context: Context,
  point: Point,
  z: number,
  direction: 1 | -1,
): Beyond {
  return beyond(context, verticalSample(context, point, z, direction));
}

/** What lies beside a shell edge, in the first region along its outward ray. */
export function beyondBoundary(
  context: Context,
  origin: Point,
  axis: Point,
  z: number,
  from?: Point,
  boundaryHeight = z,
  extra: Ring[] = [],
  heightPoint?: Point,
): Beyond {
  return classifyRegion(
    context,
    pointInRegionBeside(
      context,
      origin,
      axis,
      boundaryHeight,
      extra,
      z < 0 && boundaryHeight >= 0,
    ),
    z,
    from,
    heightPoint,
  );
}

function classifyRegion(
  context: Context,
  p: Point,
  z: number,
  from?: Point,
  heightPoint = p,
): Beyond {
  const { plan, interiors } = context.bodies;
  // A side sample lies in the adjoining cell. Expanding masonry by the plan tolerance can
  // let the wall occupy that cell when another boundary lies close to its face.
  const cut = massCutAt(context, p, z, undefined, heightPoint);
  const contains =
    from !== undefined || plan.masses.length > 0 ? insideAt : holdsAt;
  for (const range of solidAtPoint(context, p, heightPoint, contains, cut, z)) {
    if (range[0] < z - 1e-6 && z < range[1] - 1e-6) return { is: "hidden" };
  }
  let found: PlanSpace[] | undefined;
  const holding = () => (found ??= spacesAt(context, p));
  /** What lies at the point in a space that holds it, if anything. */
  const inSpace = (space: PlanSpace): Beyond | undefined => {
    if (isBeneath(space, z)) return undefined;
    const underside =
      z < space.floor ? undersideAt(context, space, p, holding()) : space.floor;
    const floor = floorAt(context, space, p);
    const lowest = Math.min(space.floor, floor);
    if (z >= Math.min(underside, lowest) - 1e-6 && z < floor) {
      return { is: "hidden" };
    }
    // An area sunk below the space's floor reaches under the whole of its clear floor, and so under
    // the foot of a mass or a free-standing wall there, but not under the walls round the space.
    if (
      z >= lowest &&
      z < space.floor - 1e-6 &&
      !onClearFloor(context, space, p)
    ) {
      return undefined;
    }
    if (
      z >= lowest &&
      z <= topAt(context.cavityPlan, space, heightPoint) + 1e-6
    ) {
      return { is: "space", space, side: markOf(context, space.id) };
    }
    return undefined;
  };
  /** Whether the point lies in a space's clear interior, at its height or else at its floor. */
  const inInterior = (space: PlanSpace): boolean => {
    const interior = interiors.get(space.id);
    const slice = sliceAt(interior, z) ?? sliceAt(interior, space.floor + 1e-4);
    return slice !== undefined && holdsAt(context, slice.outline, p);
  };
  // A space's clear interior holds the point first, as the floors and ceilings are drawn within
  // it: across a curved open edge, the interiors either side are faceted where they meet the
  // walls' faces, not as the outlines are. Elsewhere, as within a hole through a wall, the
  // outline that holds the point decides.
  for (const space of spacesNear(context, pointBox(p))) {
    if (space.ofPlot || isBeneath(space, z) || !inInterior(space)) continue;
    const found = inSpace(space);
    if (found !== undefined) return found;
  }
  let open: PlanSpace | undefined;
  for (const space of holding()) {
    if (space.ofPlot) {
      open ??= space;
      continue;
    }
    const found = inSpace(space);
    if (found !== undefined) return found;
  }
  // The bay of a sunken arcade is open below the ground through the whole of its wall.
  const bay =
    z < 0 ? context.bays?.find((each) => inBay([each], p, z)) : undefined;
  if (bay !== undefined)
    return bay.space === undefined
      ? { is: "air" }
      : { is: "space", space: bay.space, side: markOf(context, bay.space.id) };
  if (open !== undefined) {
    // An area sunk below the ground stops where a building takes the ground's place.
    return z < floorAt(context, open, p) ||
      (z < 0 && displacesGround(context, p))
      ? { is: "hidden" }
      : { is: "space", space: open, side: markOf(context, open.id) };
  }
  if (!(z < 0)) return { is: "air" };
  if (inRing(p, context.plot)) return { is: "hidden" };
  // Beyond the plot's outline, the earth closes a space's open edge on the outline.
  if (from !== undefined && acrossOpenSpan(context, p, z, from)) {
    return { is: "hidden" };
  }
  return { is: "air" };
}

/** Whether a height is above the ceiling of a space with an even floor. */
const isBeneath = (
  { space, ofPlot, floor, ceilingTop }: PlanSpace,
  z: number,
) =>
  !ofPlot &&
  space.areas.size === 0 &&
  space.ceiling !== "none" &&
  ceilingTop !== undefined &&
  z >= floor &&
  z > ceilingTop + 1e-6;

function meetsMass(bodies: Bodies, space: PlanSpace): boolean {
  return bodies.plan.masses.some(
    (mass) =>
      cutsMass(space, mass) &&
      mass.top > space.floor &&
      mass.bottom < (space.ceilingTop ?? Infinity) &&
      boxesMeet(mass.box, space.box) &&
      overlap(mass.outline, space.outline),
  );
}

export function massCutAt(
  context: Context,
  p: Point,
  z: number,
  mass?: PlanMass,
  heightPoint = p,
): PlanSpace | undefined {
  return cavityAt(
    context.cavityPlan,
    context.bodies.interiors,
    p,
    z,
    mass,
    (outline, point) => inRing(point, facetedOutline(context, outline).ring),
    heightPoint,
  );
}

/** The mass on the solid side of a surface, before taking the union with walls. */
export function massAt(
  context: Context,
  p: Point,
  z: number,
  heightPoint = p,
): PlanMass | undefined {
  return preferredMass(
    context.bodies.plan.masses,
    (mass) => massHolds(context, mass, p, z, heightPoint),
    (mass) => mass,
  );
}

/** Finds the surface owner among eligible masses. */
export function preferredMass<T>(
  candidates: readonly T[],
  eligible: (candidate: T) => boolean,
  massOf: (candidate: T) => PlanMass | undefined,
): T | undefined {
  let best: { candidate: T; mass: PlanMass } | undefined;
  for (const candidate of candidates) {
    const mass = massOf(candidate);
    if (
      mass !== undefined &&
      (best === undefined || compareMasses(mass, best.mass) < 0) &&
      eligible(candidate)
    )
      best = { candidate, mass };
  }
  return best?.candidate;
}

/** Whether this particular mass survives at the sample on the solid side. */
export function massHolds(
  context: Context,
  mass: PlanMass,
  p: Point,
  z: number,
  heightPoint = p,
): boolean {
  return (
    mass.bottom < z &&
    z < mass.top &&
    inRing(p, facetedOutline(context, mass.outline).ring) &&
    massCutAt(context, p, z, mass, heightPoint) === undefined
  );
}

/**
 * Whether a face at `from` looks across one of the open edges along the plot's outline to `p`
 * beyond it. The earth that closes the edge is a face on the outline, so only a face that lies on
 * the edge meets it; anything further out, such as the foot of masonry beyond the plot, sees the
 * open air.
 */
function acrossOpenSpan(
  context: Context,
  p: Point,
  z: number,
  from: Point,
): boolean {
  return context.openSpans.some(({ a, b, low, high }) => {
    const d: Point = [b[0] - a[0], b[1] - a[1]];
    const length = Math.hypot(d[0], d[1]);
    const t = ((from[0] - a[0]) * d[0] + (from[1] - a[1]) * d[1]) / length;
    const off = ((from[0] - a[0]) * d[1] - (from[1] - a[1]) * d[0]) / length;
    // Beyond the plot is to the right of the span.
    const out = ((p[0] - a[0]) * d[1] - (p[1] - a[1]) * d[0]) / length;
    if (!(
      Math.abs(off) <= 1e-6 &&
      t > 1e-6 &&
      t < length - 1e-6 &&
      out > 0 &&
      z > low - 1e-6 &&
      z < high + 1e-6
    )) {
      return false;
    }
    // The earth closes the edge only where it is open: not across the walls at its ends.
    const inward = pointInRegionBeside(
      context,
      from,
      left(normalise(sub(b, a))),
      z,
    );
    return !inSolid(context, inward, z);
  });
}

/** Whether a point lies in masonry: the body of a wall, the fill of a junction or a mass. */
function inSolid(context: Context, p: Point, z: number): boolean {
  return solidAtPoint(context, p).some(
    ([a, b]) => a <= z + 1e-6 && z <= b + 1e-6,
  );
}

/** An outline as the shell facets it, with its bounding box. */
interface Faceted extends Box {
  ring: Ring;
}

const faceted = new WeakMap<Detail, WeakMap<readonly Edge[], Faceted>>();

/** What is kept for one way of dividing curves. */
function cacheOf<K extends object, V>(
  caches: WeakMap<Detail, WeakMap<K, V>>,
  lod: Detail,
): WeakMap<K, V> {
  let cache = caches.get(lod);
  if (cache === undefined) {
    cache = new WeakMap();
    caches.set(lod, cache);
  }
  return cache;
}

function facetedOutline(context: Context, outline: readonly Edge[]): Faceted {
  const cache = cacheOf(faceted, context.lod);
  let found = cache.get(outline);
  if (found === undefined) {
    const ring = outlinePoints(outline, context.lod);
    found = { ring, ...boxOfPoints(ring) };
    cache.set(outline, found);
  }
  return found;
}

/** Part of a building: its outline in plan and, where they are limited, its heights. */
interface Part {
  readonly outline: readonly Edge[];
  readonly base?: number;
  readonly bottom?: number;
  readonly top?: number;
}

const partIndexes = new WeakMap<Detail, WeakMap<object, ExtentIndex>>();

/**
 * The parts of a list near an extent, in order: all of those whose outlines, as the shell facets
 * them, meet it, and perhaps others. The list is indexed once, so it must not change.
 */
export function partsNear<T extends Part>(
  context: Context,
  parts: readonly T[],
  extent: Extent,
): T[] {
  if (parts.length === 0) return [];
  const cache = cacheOf(partIndexes, context.lod);
  let index = cache.get(parts);
  if (index === undefined) {
    index = ExtentIndex.of(
      parts.map(({ outline, base, bottom = base, top }) => {
        const { min, max } = facetedOutline(context, outline);
        return { min, max, low: bottom, high: top };
      }),
    );
    cache.set(parts, index);
  }
  return index.meeting(extent).map((i) => parts[i] as T);
}

const allPieces = new WeakMap<Bodies["pieces"], BodyPiece[]>();

/** The pieces of every body, in one list. */
export function piecesOf({ pieces }: Pick<Bodies, "pieces">): BodyPiece[] {
  let all = allPieces.get(pieces);
  if (all === undefined) {
    all = pieces.flat();
    allPieces.set(pieces, all);
  }
  return all;
}

/** The box round the outline, the clear interior and the floor areas of a space. */
function boundsOf({ bodies, lod }: Context, space: PlanSpace): Box {
  const { slices = [] } = bodies.interiors.get(space.id) ?? {};
  return boxOfPoints([
    ...[space.outline, ...slices.map(({ outline }) => outline)].flatMap(
      (outline) => outlinePoints(outline, lod),
    ),
    ...areasIn(space, lod).flatMap(({ ring }) => ring),
  ]);
}

const spaceIndexes = new WeakMap<Detail, WeakMap<PlanSpace[], ExtentIndex>>();

/**
 * The spaces near a box, in order: all of those whose outlines, clear interiors or floor areas
 * reach into it, and perhaps others.
 */
export function spacesNear(context: Context, box: Box): PlanSpace[] {
  const { spaces } = context.bodies.plan;
  const cache = cacheOf(spaceIndexes, context.lod);
  let index = cache.get(spaces);
  if (index === undefined) {
    index = ExtentIndex.of(spaces.map((space) => boundsOf(context, space)));
    cache.set(spaces, index);
  }
  return index.meeting(box).map((i) => spaces[i] as PlanSpace);
}

/** Whether a sample is inside the outline as drawn, without extending its edges by the plan tolerance. */
function insideAt(
  context: Context,
  outline: readonly Edge[],
  p: Point,
): boolean {
  return inRing(p, facetedOutline(context, outline).ring);
}

/**
 * Whether an outline holds a point, inside it or within the tolerance of its edge, as the shell
 * facets it at the context's level of detail. The faces of a curved wall are its facets, so what
 * lies beyond one is found against the facets, not the true curve, which lies outside them.
 */
export function holdsAt(
  context: Context,
  outline: readonly Edge[],
  p: Point,
): boolean {
  const { ring, min, max } = facetedOutline(context, outline);
  if (
    p[0] < min[0] - TOLERANCE ||
    p[0] > max[0] + TOLERANCE ||
    p[1] < min[1] - TOLERANCE ||
    p[1] > max[1] + TOLERANCE
  ) {
    return false;
  }
  return inRing(p, ring) || onRing(ring, p);
}

/** Whether a point lies within the tolerance of a ring's edge. */
function onRing(ring: Ring, p: Point): boolean {
  return ring.some((a, i) => {
    const b = ring[(i + 1) % ring.length] as Point;
    // Most edges are nowhere near the point.
    if (
      Math.min(a[0], b[0]) > p[0] + 2 * TOLERANCE ||
      Math.max(a[0], b[0]) < p[0] - 2 * TOLERANCE ||
      Math.min(a[1], b[1]) > p[1] + 2 * TOLERANCE ||
      Math.max(a[1], b[1]) < p[1] - 2 * TOLERANCE
    )
      return false;
    const d: Point = [b[0] - a[0], b[1] - a[1]];
    const length2 = d[0] * d[0] + d[1] * d[1];
    const t =
      length2 <= 0
        ? 0
        : Math.max(
            0,
            Math.min(
              1,
              ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / length2,
            ),
          );
    return (
      Math.hypot(p[0] - a[0] - d[0] * t, p[1] - a[1] - d[1] * t) <= TOLERANCE
    );
  });
}

/**
 * The heights through which masonry stands at a point, as the shell facets it. A passage cut
 * through a wall also cuts the fill between that wall and the next. With a height, only masonry that
 * reaches it is certain to be found.
 */
function solidAtPoint(
  context: Context,
  p: Point,
  heightPoint = p,
  contains = holdsAt,
  cut?: PlanSpace,
  z?: number,
): [number, number][] {
  const ranges: [number, number][] = [];
  const near = { ...pointBox(p), low: z, high: z };
  if (!cut?.space.inWall) {
    for (const piece of partsNear(context, piecesOf(context.bodies), near)) {
      if (!contains(context, piece.outline, p)) continue;
      // A piece's bounds span its whole length. At a sloping junction the
      // shorter wall hides its neighbour only up to the local roof line.
      const { body } = piece;
      const edge = context.bodies.walls.stretches[body.stretch]?.edge;
      const range: [number, number] = [piece.base, piece.top];
      if (edge?.shape === "segment" && body.top) {
        const at = distanceAlong(edge, heightPoint);
        range[0] = Math.max(piece.base, heightAt(body.base, at));
        range[1] = Math.min(piece.top, heightAt(body.top, at));
      }
      ranges.push(...outsideBays(context, p, heightPoint, range, body));
    }
  }
  for (const mass of partsNear(context, context.bodies.plan.masses, near)) {
    if (
      contains(context, mass.outline, p) &&
      (z === undefined || !massCutAt(context, p, z, mass, heightPoint))
    ) {
      ranges.push(
        ...outsideBays(context, p, heightPoint, [mass.bottom, mass.top], mass),
      );
    }
  }
  for (const fill of cut?.space.inWall
    ? []
    : partsNear(context, context.bodies.fills, near)) {
    if (contains(context, fill.outline, p)) {
      const top = fill.top ?? Number.POSITIVE_INFINITY;
      ranges.push(...outsideBays(context, p, heightPoint, [fill.base, top]));
    }
  }
  return ranges;
}

/** The parts of a range of masonry at a point that the context's bays leave standing. */
function outsideBays(
  { bays = [] }: Context,
  p: Point,
  heightPoint: Point,
  range: [number, number],
  of?: Body | PlanMass,
): [number, number][] {
  // The bays of two arcades that meet at a corner cut the fill of the junction between them.
  const cleared = bays.filter(
    (bay) =>
      of === undefined ||
      ("is" in of ? of.is === bay.of : bay.cleared.has(of.id)),
  );
  let parts = [range];
  for (const bay of cleared) {
    const open = openHeights(bay, p, heightPoint);
    if (open === undefined) continue;
    parts = parts.flatMap(([low, high]): [number, number][] =>
      open[1] <= low || open[0] >= high
        ? [[low, high]]
        : [
            ...(open[0] > low ? [[low, open[0]] as [number, number]] : []),
            ...(open[1] < high ? [[open[1], high] as [number, number]] : []),
          ],
    );
  }
  return parts;
}

/** The heights through which masonry stands at a point: the bodies of walls, junction fills and masses. */
export function solidAt(context: Context, p: Point): [number, number][] {
  return solidAtPoint(context, p);
}

/** The heights at which spaces keep clear of a mass that gives way to them. */
export function cutsAt(
  context: Context,
  mass: PlanMass,
  p: Point,
): [number, number][] {
  const { plan, interiors } = context.bodies;
  return plan.spaces
    .filter((space) => cutsMass(space, mass))
    .flatMap((space) =>
      (interiors.get(space.id)?.slices ?? [])
        .filter(({ outline }) => inRing(p, outlinePoints(outline, context.lod)))
        .map(({ base, top = Infinity }): [number, number] => [
          base,
          Math.min(top, topAt(plan, space, p)),
        ]),
    );
}

/**
 * The heights through which masonry stands at a point, without the rooms cut from the masses. The
 * foot or the top of a wall that slopes is as high as it is beside `heightPoint`.
 */
export function clearedSolidAt(
  context: Context,
  p: Point,
  heightPoint = p,
  contains = holdsAt,
): [number, number][] {
  const { bodies } = context;
  const { plan } = bodies;
  const walls = {
    ...context,
    bodies: { ...bodies, plan: { ...plan, masses: [] } },
  };
  const parts = solidAtPoint(walls, p, heightPoint, contains);
  for (const mass of plan.masses) {
    if (!contains(context, mass.outline, p)) continue;
    let from = mass.bottom;
    for (const [low, high] of cutsAt(context, mass, p).sort(
      (a, b) => a[0] - b[0],
    )) {
      const to = Math.min(low, mass.top);
      if (to > from) parts.push([from, to]);
      from = Math.max(from, high);
    }
    if (mass.top > from) parts.push([from, mass.top]);
  }
  return parts;
}

/**
 * Masonry at an interior sample of a face. Even a strip narrower than the plan tolerance can
 * have an exposed underside beside a wall or a pier.
 */
export function solidInRegion(context: Context, p: Point) {
  return clearedSolidAt(context, p, p, insideAt);
}

/**
 * The side of the underside of a slab or a mass over a wall beside a vault. A vault stops at the
 * face of a wall that ends below its top, so what lies above closes the space over that wall.
 * Undefined where the vault covers the point or masonry stands right beneath it. `below` is what
 * lies beneath the underside.
 */
export function besideVault(
  context: Context,
  p: RegionSample,
  underside: number,
  below = beyondVertical(context, p, underside, -1),
): Side | undefined {
  if (below.is !== "space") return;
  const covered = ceilingSlice(context, below.space);
  if (!covered || holdsAt(context, covered.outline, p)) return;
  if (!isOverMasonry(context, p, underside)) return below.side;
}

/** Whether masonry stands right beneath an underside. */
function isOverMasonry(context: Context, p: RegionSample, underside: number) {
  const z = heightBeside(context, p, underside, -1);
  return solidInRegion(context, p).some(([a, b]) => a <= z && z <= b);
}

/** The room right beneath an underside. Undefined where masonry or the open air is there. */
export function roomBeneath(
  context: Context,
  p: RegionSample,
  underside: number,
) {
  if (isOverMasonry(context, p, underside)) return;
  const below = beyondVertical(context, p, underside, -1);
  return below.is === "space" ? below : undefined;
}

/** Whether something between two heights takes the place of the surface of the ground. */
export function meetsGround(base: number, top: number): boolean {
  return base <= 1e-6 && top >= -1e-6;
}

/** Whether masonry takes the place of the surface of the ground: at its top, or by passing through. */
export function passesGround(base: number, top: number): boolean {
  return meetsGround(base, top) && top - base > 1e-6;
}

/** Something of a building that takes the place of the ground. */
interface Displacer {
  outline: readonly Edge[];
  /** For masonry, its top. */
  top?: number;
  mass?: PlanMass;
  /** For an area sunk into the ground through a slab clear of it, the space that it is in. */
  sunkIn?: PlanSpace;
}

/** The clear floor of a room at its floor's height. */
const clearFloor = (context: Context, space: PlanSpace) =>
  sliceAt(context.bodies.interiors.get(space.id), space.floor + 1e-4)?.outline;

/** Whether a point is on the clear floor of a room, within the walls round it. */
function onClearFloor(context: Context, space: PlanSpace, p: Point): boolean {
  const clear = clearFloor(context, space);
  return clear !== undefined && inRing(p, facetedOutline(context, clear).ring);
}

/** Whether an area of a room reaches down to the ground or into it at a point. */
function sinksThrough(context: Context, space: PlanSpace, p: Point): boolean {
  return floorAt(context, space, p) <= 1e-6;
}

/** Whether a room's floor slab is wholly above the surface of the ground, as a raised deck's is. */
export function clearOfGround(context: Context, space: PlanSpace): boolean {
  return (
    !space.ofPlot &&
    hasFloor(space) &&
    (context.undersides.get(space.id) ?? space.floor) > 1e-6
  );
}

/** The areas that reach the ground through a floor slab that is clear of it. */
function sunkAreas(context: Context): (AreaOutline & { space: PlanSpace })[] {
  return context.bodies.plan.spaces
    .filter((space) => clearOfGround(context, space))
    .flatMap((space) =>
      areasIn(space, context.lod).map((area) => ({ ...area, space })),
    )
    .filter(({ floor }) => floor <= 1e-6);
}

const displacers = new WeakMap<Detail, WeakMap<Plan, Displacer[]>>();

/** The rooms with floors of their own, their areas, and the masonry that take the place of the ground. */
function displacersOf(context: Context): Displacer[] {
  const { plan, fills } = context.bodies;
  const cache = cacheOf(displacers, context.lod);
  let found = cache.get(plan);
  if (found !== undefined) return found;
  found = [
    ...plan.spaces
      .filter((space) => displacingFloor(context, space))
      .map(({ outline }) => ({ outline })),
    ...sunkAreas(context).map(({ outline, space }) => ({
      outline,
      sunkIn: space,
    })),
    ...piecesOf(context.bodies)
      .filter(({ base, top }) => passesGround(base, top))
      .map(({ outline, top }) => ({ outline, top })),
    ...fills
      .filter(({ base, top = Infinity }) => passesGround(base, top))
      .map(({ outline, top }) => ({ outline, top })),
    ...plan.masses
      .filter(({ bottom, top }) => passesGround(bottom, top))
      .map((mass) => ({ outline: mass.outline, top: mass.top, mass })),
  ];
  cache.set(plan, found);
  return found;
}

/**
 * The outlines near `box` at which `displacesGround` changes, other than those of the areas of the
 * spaces that the ground carries. A point for it is found beside these.
 */
export function displacingRings(context: Context, box = EVERYWHERE): Ring[] {
  return partsNear(context, displacingOutlines(context), box).map(
    ({ outline }) => facetedOutline(context, outline).ring,
  );
}

const displacing = new WeakMap<Detail, WeakMap<Plan, Part[]>>();

function displacingOutlines(context: Context): Part[] {
  const { plan, interiors } = context.bodies;
  const cache = cacheOf(displacing, context.lod);
  const known = cache.get(plan);
  if (known !== undefined) return known;
  const displacers = displacersOf(context);
  const cut = displacers.flatMap(({ mass }) => (mass ? [mass] : []));
  const sunkIn = new Set(
    displacers.flatMap(({ sunkIn }) => (sunkIn ? [sunkIn] : [])),
  );
  const outlines = [
    ...displacers.map(({ outline }) => outline),
    ...[...sunkIn].flatMap((space) => {
      const clear = clearFloor(context, space);
      const areas = areasIn(space, context.lod).map(({ outline }) => outline);
      return clear === undefined ? areas : [clear, ...areas];
    }),
    // The rooms cut from a mass that reaches the ground.
    ...plan.spaces
      .filter((space) => cut.some((mass) => cutsMass(space, mass)))
      .flatMap((space) => interiors.get(space.id)?.slices ?? [])
      .filter(({ base, top = Infinity }) => meetsGround(base, top))
      .map(({ outline }) => outline),
  ].map((outline) => ({ outline }));
  cache.set(plan, outlines);
  return outlines;
}

const displacersNear = (context: Context, box: Box) =>
  partsNear(context, displacersOf(context), box);

/**
 * Whether a building takes the place of the ground at a point, with the floor of a room or with
 * masonry. Neither the ground nor the floor of a space of the plot is there.
 */
export function displacesGround(context: Context, p: Point): boolean {
  const box = pointBox(p);
  const within = (outline: readonly Edge[]) =>
    inRing(p, facetedOutline(context, outline).ring);
  // Masonry that ends beneath an area raised above the ground is buried in it.
  const raised = Math.max(
    0,
    ...spacesNear(context, box).flatMap((space) =>
      (space.ofPlot || !hasFloor(space)) && within(space.outline)
        ? [floorAt(context, space, p)]
        : [],
    ),
  );
  return displacersNear(context, box).some(
    ({ outline, top = Infinity, mass, sunkIn }) =>
      top >= raised - 1e-6 &&
      within(outline) &&
      (sunkIn === undefined || sinksThrough(context, sunkIn, p)) &&
      (mass === undefined ||
        massCutAt(
          context,
          p,
          heightBeside(context, p, 0, mass.top > 0 ? 1 : -1),
          mass,
        ) === undefined),
  );
}

/** Whether a room of a building has a floor of its own that takes the place of the ground. */
export function displacingFloor(context: Context, space: PlanSpace): boolean {
  return (
    !space.ofPlot &&
    hasFloor(space) &&
    meetsGround(
      context.undersides.get(space.id) ?? space.floor,
      space.ceilingTop ?? Number.POSITIVE_INFINITY,
    )
  );
}

/** The height of the surface of the ground at a point that no building takes the place of. */
export function groundAt(context: Context, p: Point): number {
  const carried = spacesNear(context, pointBox(p)).filter(
    (space) =>
      (space.ofPlot || !hasFloor(space)) && holdsAt(context, space.outline, p),
  );
  // A building's space stands over the plot's spaces around it.
  const space = carried.find(({ ofPlot }) => !ofPlot) ?? carried[0];
  return space === undefined ? 0 : floorAt(context, space, p);
}

/**
 * Whether the floor of a space is the surface of the ground or rests on it. `makeGroundSides` makes
 * the sides below such a floor, and `makeRisers` those below any other.
 */
export function floorOnGround(context: Context, space: PlanSpace): boolean {
  return space.ofPlot || !hasFloor(space) || displacingFloor(context, space);
}

/**
 * Whether a point lies in the earth, or in a floor slab, which the earth meets with no face between
 * them: below the ground and within the plot's outline, and in no masonry and no space.
 */
export function inEarth(context: Context, p: Point, z: number): boolean {
  if (!(z < -1e-6) || !inRing(p, context.plot)) return false;
  return (
    !inSolid(context, p, z) && classifyRegion(context, p, z).is === "hidden"
  );
}

/** How far the earth's bottom lies below the lowest thing the buildings put below the ground. */
export const EARTH_BELOW = 1;

/**
 * The height of the earth's bottom: `EARTH_BELOW` under the lowest foot of masonry, underside of a
 * slab or floor below the ground, or under the ground where nothing lies below it.
 */
export function earthBottom(context: Context): number {
  const { pieces, fills, plan } = context.bodies;
  let lowest = 0;
  for (const list of pieces) {
    for (const piece of list) lowest = Math.min(lowest, piece.base);
  }
  for (const fill of fills) lowest = Math.min(lowest, fill.base);
  for (const mass of plan.masses) lowest = Math.min(lowest, mass.bottom);
  for (const space of plan.spaces) {
    lowest = Math.min(lowest, space.floor);
    for (const area of areasIn(space, context.lod)) {
      lowest = Math.min(lowest, area.floor);
    }
  }
  for (const underside of context.undersides.values()) {
    lowest = Math.min(lowest, underside);
  }
  return lowest - EARTH_BELOW;
}

/** A floor area of a space, in the plot's frame and z. */
interface AreaOutline {
  outline: Edge[];
  ring: Point[];
  floor: number;
  size: number;
}

const areaOutlines = new WeakMap<Detail, WeakMap<PlanSpace, AreaOutline[]>>();

/** The floor areas of a space, in the plot's frame and z, faceted at a level of detail. */
export function areasIn(space: PlanSpace, lod: Detail): AreaOutline[] {
  const cache = cacheOf(areaOutlines, lod);
  let areas = cache.get(space);
  if (areas === undefined) {
    areas = [...space.space.areas.values()].map((area) => {
      const outline = area.outline.edges.map((e) =>
        edgeToPlot(space.holder.frame, e),
      );
      const ring = outlinePoints(outline, lod);
      return {
        outline,
        ring,
        floor: area.floor + space.datum,
        size: Math.abs(ringArea(ring)),
      };
    });
    cache.set(space, areas);
  }
  return areas;
}

/**
 * The floor of a space at a point: that of the smallest of its areas there, as the shell facets
 * them at the context's level of detail, or its own. An area sunk in a room stops at the walls round
 * it, even where its outline runs on under them.
 */
export function floorAt(context: Context, space: PlanSpace, p: Point): number {
  let found: AreaOutline | undefined;
  for (const area of areasIn(space, context.lod)) {
    if (!inRing(p, area.ring) || onRing(area.ring, p)) continue;
    if (found === undefined || area.size < found.size) found = area;
  }
  if (
    found &&
    found.floor < space.floor &&
    !space.ofPlot &&
    !onClearFloor(context, space, p)
  )
    return space.floor;
  return found?.floor ?? space.floor;
}

/** The mark a face takes from what lies beyond it, or `undefined` where it is hidden. */
export function markBeyond(
  context: Context,
  ...sample: RegionQuery
): Side | undefined {
  return markOfRegion(beyond(context, ...sample));
}

/** The mark of the first region above or below a shell surface. */
export function markBeyondVertical(
  context: Context,
  point: Point,
  z: number,
  direction: 1 | -1,
): Side | undefined {
  return markBeyond(context, verticalSample(context, point, z, direction));
}

/** The mark of the first region beside a shell edge. */
export function markBeyondBoundary(
  context: Context,
  origin: Point,
  axis: Point,
  z: number,
  from?: Point,
  extra?: Ring[],
  heightPoint?: Point,
): Side | undefined {
  return markOfRegion(
    beyondBoundary(context, origin, axis, z, from, z, extra, heightPoint),
  );
}

function markOfRegion(found: Beyond): Side | undefined {
  if (found.is === "hidden") return undefined;
  return found.is === "space" ? found.side : "outside";
}

const changes = new WeakMap<Context["undersides"], number[]>();

/** The heights at which what lies beyond a face may change: floors, slabs, ceilings and the ground. */
export function heightsOfChange(context: Context): readonly number[] {
  const known = changes.get(context.undersides);
  if (known !== undefined) return known;
  const heights = new Set<number>([0]);
  for (const mass of context.bodies.plan.masses) {
    heights.add(mass.bottom);
    heights.add(mass.top);
  }
  for (const space of context.bodies.plan.spaces) {
    heights.add(space.floor);
    for (const area of areasIn(space, context.lod)) heights.add(area.floor);
    if (space.ceilingTop !== undefined) heights.add(space.ceilingTop);
    const underside = context.undersides.get(space.id);
    if (underside !== undefined) heights.add(underside);
  }
  const found = [...heights].sort((a, b) => a - b);
  changes.set(context.undersides, found);
  return found;
}
