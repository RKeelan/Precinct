/**
 * What the layout works from: the derived walls, their bodies and junctions, the clear interiors
 * of the spaces and the openings placed on the walls, all in the plot's frame and z, with the
 * marks of the spaces and a way to tell what lies beyond a face.
 */

import type { Placement, Side, Vec3 } from "../look.ts";
import { layoutOf } from "../bodies/derive.ts";
import { type Layout as Bodies, sliceAt } from "../bodies/layout.ts";
import { type Placed, placeAll } from "../bodies/opening-checks.ts";
import { cavityAt, topAt } from "../bodies/interiors.ts";
import { heightAt, highest, lowest } from "../walls/profiles.ts";
import { distanceAlong, overlap } from "../model/region.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import { type Edge, stationAt } from "../model/edges.ts";
import { edgeToPlot, heightOut } from "../model/frames.ts";
import { holderById } from "../model/queries.ts";
import type { BuildingModel, Holder, Id, Wing } from "../model/types.ts";
import {
  add,
  left,
  normalise,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";
import { boxesMeet } from "../walls/box.ts";
import { deriveWalls } from "../walls/derive.ts";
import { thicknessOf } from "../walls/extensions.ts";
import {
  compareMasses,
  cutsMass,
  type Plan,
  type PlanMass,
  type PlanSpace,
} from "../walls/plan.ts";
import {
  affectsSlabBearing,
  ceilingBeneath,
  unsupportedUnderside,
} from "../walls/slabs.ts";
import { type Plane, highestAt, planeHeight } from "../walls/roofs.ts";
import { type Lod, outlinePoints } from "./facet.ts";
import {
  pointBeside,
  adjacentStation,
  boundaryStations,
  inRing,
  type Ring,
  type RegionSample,
  ringArea,
  SNAP,
} from "./arrangement.ts";
import { clipCover, facetPlane, roofPointToPlot } from "./roof-geometry.ts";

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
  lod: Lod;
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
  /** The spaces that are enclosed: roofed, with no chain of joined spaces to the open air. */
  enclosed: Set<Id>;
  /** Notes something the file uses that is not built, once for each feature and description. */
  unbuilt(feature: Id, what: string): void;
  unbuilts: Unbuilt[];
}

/** The context of a model's layout at a level of detail. */
export function contextOf(model: BuildingModel, lod: Lod): Context {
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
  context.enclosed = enclosedSpaces(context);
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
): number | Plane {
  return bearingAt(context, space, p);
}

function bearingAt(
  context: Context,
  space: PlanSpace,
  p: Point,
): number | Plane {
  if (space.ofPlot) return space.floor;
  const support = slabSupportAt(context, space, p);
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
    slabSupportRings(context, space),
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

/** Plan boundaries that can change which support carries a slab. */
export function slabSupportRings(context: Context, space: PlanSpace): Ring[] {
  const { spaces, masses } = context.bodies.plan;
  return [
    ...spaces
      .filter((other) => affectsSlabBearing(space, other))
      .map((other) => facetedOutline(context, other.outline).ring),
    ...masses
      .filter((mass) => mass.top <= space.floor + TOLERANCE)
      .map((mass) => facetedOutline(context, mass.outline).ring),
    ...(context.slabRoofs.get(space) ?? []).map(({ ring }) => ring),
  ];
}

/** Plan boundaries of the regions that can be found beside a shell edge. */
export function regionRings(
  context: Context,
  z: number,
  atLevel = false,
): Ring[] {
  const { plan, pieces, fills, interiors } = context.bodies;
  const rings = [context.plot];
  const include = (outline: readonly Edge[]) =>
    rings.push(facetedOutline(context, outline).ring);
  for (const space of plan.spaces) {
    include(space.outline);
    const interior = interiors.get(space.id);
    const slice = atLevel
      ? (sliceAt(interior, z) ?? sliceAt(interior, z - 1e-5))
      : (sliceAt(interior, z) ?? sliceAt(interior, space.floor + 1e-4));
    if (slice !== undefined) include(slice.outline);
    for (const { ring } of areasIn(space, context.lod)) rings.push(ring);
  }
  for (const piece of pieces.flat())
    if (piece.base <= z && z <= piece.top) include(piece.outline);
  for (const fill of fills)
    if (fill.base <= z && z <= (fill.top ?? Infinity)) include(fill.outline);
  for (const mass of plan.masses)
    if (mass.bottom <= z && z <= mass.top) include(mass.outline);
  return rings;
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
  const { plan } = context.bodies;
  const boundaries = [0, ...solidAtPoint(context, p).flat()];
  for (const space of plan.spaces) {
    if (!holdsAt(context, space.outline, p)) continue;
    boundaries.push(
      space.floor,
      floorAt(context, space, p),
      undersideAt(context, space, p),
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
function onSegment(p: Point, a: Point, b: Point): boolean {
  const d: Point = [b[0] - a[0], b[1] - a[1]];
  const length = Math.hypot(d[0], d[1]);
  if (length <= 1e-9) return false;
  const t = ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / length;
  const off = Math.abs((p[0] - a[0]) * d[1] - (p[1] - a[1]) * d[0]) / length;
  return off <= 1e-6 && t >= -1e-6 && t <= length + 1e-6;
}

/** The plot's outline in its frame, anticlockwise. */
function plotRing(model: BuildingModel, lod: Lod): Ring {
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
    const beneath = spaces.filter(
      (s) =>
        s !== space &&
        boxesMeet(s.box, space.box) &&
        overlap(s.outline, space.outline),
    );
    const under = masses.filter(
      (m) => boxesMeet(m.box, space.box) && overlap(m.outline, space.outline),
    );
    undersides.set(
      space.id,
      ceilingBeneath(space, beneath, under) ?? unsupportedUnderside(space),
    );
  }
  return undersides;
}

/** The local underside of a slab at a point within its outline. */
function undersideAt(context: Context, space: PlanSpace, p: Point): number {
  if (space.ofPlot) return space.floor;
  return (
    slabSupportAt(context, space, p) ??
    Math.max(
      unsupportedUnderside(space),
      highestAt(context.bodies.plan.roofs, p, space.floor) ?? -Infinity,
    )
  );
}

/** The ceiling or mass bearing a slab at a point within its outline. */
function slabSupportAt(
  context: Context,
  space: PlanSpace,
  p: Point,
): number | undefined {
  const { spaces, masses } = context.bodies.plan;
  return ceilingBeneath(
    space,
    spaces.filter((s) => holdsAt(context, s.outline, p)),
    masses.filter((m) => holdsAt(context, m.outline, p)),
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

/** The mark of a space: `inside` where it is enclosed. */
export function markOf(context: Context, space: Id): Side {
  return context.enclosed.has(space) ? "inside" : "outside";
}

/**
 * The enclosed spaces. Spaces are joined across the bays of arcades, and across open edges with no
 * masonry against them; a space open to the sky is the open air, as is the far side of an arcade or
 * an open edge where no space lies.
 */
function enclosedSpaces(context: Context): Set<Id> {
  const { plan, walls } = context.bodies;
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let root = x;
    while (parent.has(root) && parent.get(root) !== root) {
      root = parent.get(root) as string;
    }
    parent.set(x, root);
    return root;
  };
  const join = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  const air = "\u0000air";
  for (const space of plan.spaces) {
    if (!space.roofed) join(space.id, air);
  }
  for (const stretch of walls.stretches) {
    for (const band of stretch.bands) {
      const { stands } = band;
      if (stands.is === "wall") continue;
      const base = lowest(band.base);
      // An arcade joins its sides only up to the crowns of its bays; above them it is a wall.
      if (stands.is === "arcade") {
        const bays = context.bodies.arcades.find(
          (a) =>
            a.space === stands.source.space && a.edge === stands.source.edge,
        );
        const crown = Math.max(...(bays?.bays.map((b) => b.crown) ?? []));
        if (!(base < crown - 1e-6)) continue;
      }
      const { left: l, right: r } = band;
      if (l !== undefined && r !== undefined) {
        join(l, r);
        continue;
      }
      const one = l ?? r;
      if (one === undefined) continue;
      const { point, tangent } = stationAt(
        stretch.edge,
        stretch.edge.length / 2,
      );
      const away = scale(left(tangent), l === undefined ? 1 : -1);
      // Probe beyond the outer face and above the sill. At the centreline
      // the uncut arcade is masonry, and below the floor it can meet earth.
      const face = add(point, scale(away, thicknessOf(band) / 2));
      const foot =
        stands.is === "arcade"
          ? stands.sill
          : (plan.spaceById.get(one)?.floor ?? base);
      const z = heightBeside(context, face, Math.max(base, foot), 1);
      // A sample set back from the eaves can lie under a sloping roof
      // even though the open band starts above the roof at the boundary.
      const found = beyondBoundary(context, face, away, z, point, z, [], face);
      if (found.is === "hidden") continue;
      join(one, found.is === "space" ? found.space.id : air);
    }
  }
  const enclosed = new Set<Id>();
  for (const space of plan.spaces) {
    if (space.roofed && find(space.id) !== find(air)) enclosed.add(space.id);
  }
  return enclosed;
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
  const rings = [...extra, ...regionRings(context, boundaryHeight)];
  return classifyRegion(
    context,
    pointBeside(origin, axis, rings),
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
  const faceted = from !== undefined || plan.masses.length > 0;
  for (const range of masonryAtPoint(
    context,
    p,
    faceted,
    cut,
    z,
    heightPoint,
  )) {
    if (range[0] < z - 1e-6 && z < range[1] - 1e-6) return { is: "hidden" };
  }
  /** What lies at the point in a space that holds it, if anything. */
  const inSpace = (space: PlanSpace): Beyond | undefined => {
    const underside =
      z < space.floor ? undersideAt(context, space, p) : space.floor;
    const floor = floorAt(context, space, p);
    const lowest = Math.min(space.floor, floor);
    if (z >= Math.min(underside, lowest) - 1e-6 && z < floor) {
      return { is: "hidden" };
    }
    // An area sunk below the space's floor reaches only under its clear floor, not under the walls.
    if (
      z >= lowest &&
      z < space.floor - 1e-6 &&
      inSolid(context, p, space.floor + 1e-4)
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
  for (const space of plan.spaces) {
    if (space.ofPlot || !inInterior(space)) continue;
    const found = inSpace(space);
    if (found !== undefined) return found;
  }
  let open: PlanSpace | undefined;
  for (const space of plan.spaces) {
    if (!holdsAt(context, space.outline, p)) continue;
    if (space.ofPlot) {
      open ??= space;
      continue;
    }
    const found = inSpace(space);
    if (found !== undefined) return found;
  }
  if (open !== undefined) {
    return z < floorAt(context, open, p)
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
    const inward = pointBeside(
      from,
      left(normalise(sub(b, a))),
      regionRings(context, z),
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
interface Faceted {
  ring: Ring;
  min: Point;
  max: Point;
}

const faceted: Record<Lod, WeakMap<readonly Edge[], Faceted>> = {
  full: new WeakMap(),
  reduced: new WeakMap(),
};

function facetedOutline(context: Context, outline: readonly Edge[]): Faceted {
  const cache = faceted[context.lod];
  let found = cache.get(outline);
  if (found === undefined) {
    const ring = outlinePoints(outline, context.lod);
    const xs = ring.map((q) => q[0]);
    const ys = ring.map((q) => q[1]);
    found = {
      ring,
      min: [Math.min(...xs), Math.min(...ys)],
      max: [Math.max(...xs), Math.max(...ys)],
    };
    cache.set(outline, found);
  }
  return found;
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
 * The heights through which masonry stands at a point, as the shell facets it: the bodies of walls
 * and masses, without the fills of junctions.
 */
export function masonryAt(context: Context, p: Point): [number, number][] {
  return masonryAtPoint(context, p);
}

function masonryAtPoint(
  context: Context,
  p: Point,
  oneSided = false,
  cut?: PlanSpace,
  z?: number,
  heightPoint = p,
): [number, number][] {
  const ranges: [number, number][] = [];
  const holds = (outline: readonly Edge[]) =>
    oneSided
      ? inRing(p, facetedOutline(context, outline).ring)
      : holdsAt(context, outline, p);
  for (const pieces of cut?.space.inWall ? [] : context.bodies.pieces) {
    for (const piece of pieces) {
      if (holds(piece.outline)) {
        // A piece's bounds span its whole length. At a sloping junction the
        // shorter wall hides its neighbour only up to the local roof line.
        const { body } = piece;
        const edge = context.bodies.walls.stretches[body.stretch]?.edge;
        if (edge?.shape === "segment" && body.top) {
          const at = distanceAlong(edge, heightPoint);
          ranges.push([
            Math.max(piece.base, heightAt(body.base, at)),
            Math.min(piece.top, heightAt(body.top, at)),
          ]);
        } else ranges.push([piece.base, piece.top]);
      }
    }
  }
  for (const mass of context.bodies.plan.masses) {
    if (
      holds(mass.outline) &&
      (z === undefined || !massCutAt(context, p, z, mass, heightPoint))
    ) {
      ranges.push([mass.bottom, mass.top]);
    }
  }
  return ranges;
}

/** The heights through which masonry stands at a point: the bodies of walls, junction fills and masses. */
export function solidAt(context: Context, p: Point): [number, number][] {
  return solidAtPoint(context, p);
}

function solidAtPoint(context: Context, p: Point): [number, number][] {
  const ranges = masonryAtPoint(context, p);
  for (const fill of context.bodies.fills) {
    if (holdsAt(context, fill.outline, p)) {
      ranges.push([fill.base, fill.top ?? Number.POSITIVE_INFINITY]);
    }
  }
  return ranges;
}

/** Whether a space has a floor of its own, rather than the plot's floor running on under it. */
export function hasFloor(space: PlanSpace): boolean {
  if (space.ofPlot) return true;
  return !(Math.abs(space.floor) <= 1e-6 && space.space.surface === undefined);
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

const areaOutlines: Record<Lod, WeakMap<PlanSpace, AreaOutline[]>> = {
  full: new WeakMap(),
  reduced: new WeakMap(),
};

/** The floor areas of a space, in the plot's frame and z, faceted at a level of detail. */
export function areasIn(space: PlanSpace, lod: Lod): AreaOutline[] {
  const cache = areaOutlines[lod];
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
 * them at the context's level of detail, or its own.
 */
export function floorAt(context: Context, space: PlanSpace, p: Point): number {
  let found: AreaOutline | undefined;
  for (const area of areasIn(space, context.lod)) {
    if (!inRing(p, area.ring) || onRing(area.ring, p)) continue;
    if (found === undefined || area.size < found.size) found = area;
  }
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

/** The heights at which what lies beyond a face may change: floors, slabs, ceilings and the ground. */
export function heightsOfChange(context: Context): number[] {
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
  return [...heights].sort((a, b) => a - b);
}
