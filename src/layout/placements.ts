/**
 * The placements: one for each kind the file places, with its frame, dimensions, bounds and marks
 * as `docs/specs/look.md` gives them for its group.
 */

import type {
  ArcadePlacement,
  CoursePlacement,
  Facet,
  FacetEdge,
  FixturePlacement,
  FlatCeilingPlacement,
  FlightPlacement,
  Group,
  NewelPlacement,
  OpeningPlacement,
  Placement,
  PlacementBase,
  RailingPlacement,
  RoofPlacement,
  RoofWallBody,
  ShaftPlacement,
  Side,
  SupportPlacement,
  Vec2,
  Vec3,
  VaultPlacement,
  DormerPlacement,
} from "../look.ts";
import type { EndSupport } from "../bodies/types.ts";
import type { Layout as Bodies } from "../bodies/layout.ts";
import { sliceAt } from "../bodies/layout.ts";
import { type RoofCut, roofCuts } from "../bodies/roof-abutments.ts";
import { fixtureEdge } from "../bodies/placement-checks.ts";
import {
  across,
  covers,
  sideOf,
  spotOf,
  thicknessAt,
} from "../bodies/spots.ts";
import {
  type Edge,
  pathEdges,
  segment,
  stationAt,
  withinSweep,
} from "../model/edges.ts";
import {
  edgeToPlot,
  frameFrom,
  heightIn,
  heightOut,
  normaliseDegrees,
  pointIn,
  pointOut,
} from "../model/frames.ts";
import { baseKind } from "../model/holders.ts";
import { allHolders } from "../model/queries.ts";
import { distanceAlong, distanceTo, within } from "../model/region.ts";
import { sharedLength } from "../model/shape.ts";
import { exitOf, flightEnd, HALF_EXIT } from "../model/stairs.ts";
import { near, TOLERANCE } from "../model/tolerance.ts";
import type {
  Ceiling,
  Course,
  Fixture,
  Holder,
  Id,
  Roof,
  Space,
  Stair,
  Support,
} from "../model/types.ts";
import {
  add,
  cross,
  degreesOf,
  distance,
  dot,
  left,
  normalise,
  polar,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";
import { thicknessOf } from "../walls/extensions.ts";
import { boxesMeet } from "../walls/box.ts";
import type { Plan, PlanSpace } from "../walls/plan.ts";
import { heightAt } from "../walls/profiles.ts";
import { planeHeight, type RoofSurface } from "../walls/roofs.ts";
import type { Side as StretchSide, Stretch } from "../walls/types.ts";
import {
  arrange,
  pointBeside,
  boundaryStations,
  inRing,
  type Ring,
  ringArea,
  ringSegments,
  SNAP,
  triangulate,
} from "./arrangement.ts";
import {
  beyondVertical,
  type Context,
  buildingFor,
  holderFor,
  markOf,
  clearedSolidAt,
  facetedRoofs,
  partsAlong,
  heightBeside,
  regionRings,
  markBeyondBoundary,
} from "./context.ts";
import { stepsOf, windingOf } from "../model/newel.ts";
import { outlinePoints, pathPoints, stepOf } from "./facet.ts";
import { cutsFloor, type PlanShaft } from "./floors.ts";
import { type HoleFrame, holePoint, profile, recessFaces } from "./holes.ts";
import { needsCavityFacets } from "./cavity-geometry.ts";
import { between } from "./walls.ts";
import {
  eavesOf,
  clipFace,
  curvedFacets,
  facetPlane,
  overhangEdge,
  ROOF_COVER_HEIGHT,
  roofWallBody,
} from "./roof-geometry.ts";

/** The 32-bit FNV-1a hash of a string's UTF-8 bytes. */
export function seedOf(text: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** A kind's base name and its variant. */
function named(kind: string): { kind: string; variant?: string } {
  const base = baseKind(kind);
  return base === kind
    ? { kind: base }
    : { kind: base, variant: kind.slice(base.length + 1) };
}

/** The members every placement has. */
function common<G extends Group>(
  context: Context,
  group: G,
  kind: string,
  feature: Id,
  frame: { origin: Vec3; rotation: number },
  dimensions: Record<string, number>,
  bounds: { min: Vec3; max: Vec3 },
  side: Side,
  back?: Side,
): Omit<PlacementBase, "group"> & { group: G; kind: string } {
  const building = buildingFor(context, feature);
  const base: Omit<PlacementBase, "group"> & { group: G; kind: string } = {
    group,
    ...named(kind),
    feature,
    seed: seedOf(feature),
    building,
    buildingSeed: seedOf(building),
    frame: { origin: frame.origin, rotation: normaliseDegrees(frame.rotation) },
    dimensions,
    bounds,
    side,
  };
  if (base.variant === undefined) delete base.variant;
  if (back !== undefined) base.back = back;
  return base;
}

/** The frame of a holder, as a placement's frame. */
function holderFrame(holder: Holder): { origin: Vec3; rotation: number } {
  const { origin, datum, rotation } = holder.frame;
  return { origin: [origin[0], origin[1], datum], rotation };
}

/** The box round points. */
function boxOf3(
  points: readonly Vec3[],
  grow: Vec3 = [0, 0, 0],
): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
  ];
  const max: Vec3 = [
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  for (const p of points) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(
        min[k] as number,
        (p[k] as number) - (grow[k] as number),
      );
      max[k] = Math.max(
        max[k] as number,
        (p[k] as number) + (grow[k] as number),
      );
    }
  }
  return { min, max };
}

/** A box about the origin: `width` along x, `depth` along y, from 0 up by `height`. */
function centred(
  width: number,
  depth: number,
  height: number,
): { min: Vec3; max: Vec3 } {
  return {
    min: [-width / 2, -depth / 2, 0],
    max: [width / 2, depth / 2, height],
  };
}

/** A point in plan in the plot's frame, moved into a holder's frame. */
function inHolder(holder: Holder, p: Point): Point {
  return pointIn(holder.frame, p);
}

/** The mark of whatever space holds a point at a height, or `outside` where none does. */
function markAt(
  context: Context,
  point: Point,
  height: number,
  direction: 1 | -1,
): Side {
  const found = beyondVertical(context, point, height, direction);
  return found.is === "space" ? found.side : "outside";
}

/** Makes every placement. */
export function makePlacements(
  context: Context,
  frames: HoleFrame[],
  shafts: PlanShaft[],
): Placement[] {
  const placements: Placement[] = [];
  for (const frame of frames) {
    const opening = openingPlacement(context, frame);
    if (opening !== undefined) placements.push(opening);
  }
  placements.push(...arcadePlacements(context));
  /** Whether a feature is in or on a space the layout leaves out, which it then reports. */
  const leftOut = (feature: Id, what: string, space: Id | undefined) => {
    if (space === undefined || !context.leftOut.has(space)) return false;
    context.unbuilt(feature, `${what} a space within a wall`);
    return true;
  };
  for (const holder of allHolders(context.model)) {
    for (const support of holder.supports.values()) {
      const space = support.placing === "free" ? support.in : support.on;
      if (leftOut(support.id, "a support in", space)) continue;
      const placement = supportPlacement(context, holder, support);
      if (placement !== undefined) placements.push(placement);
    }
    for (const fixture of holder.fixtures.values()) {
      const { placing } = fixture;
      const space = placing.by === "edge" ? placing.on : fixture.in;
      if (leftOut(fixture.id, "a fixture in", space)) continue;
      const placement = fixturePlacement(context, holder, fixture, frames);
      if (placement !== undefined) placements.push(placement);
    }
    for (const stair of holder.stairs.values()) {
      if (leftOut(stair.id, "a stair in", stair.in)) continue;
      placements.push(stairPlacement(context, holder, stair));
    }
    for (const course of holder.courses.values()) {
      if (leftOut(course.id, "a course on", course.on)) continue;
      const placement = coursePlacement(context, holder, course);
      if (placement !== undefined) placements.push(placement);
    }
    for (const space of holder.spaces.values()) {
      const placement = ceilingPlacement(context, holder, space, shafts);
      if (placement !== undefined) placements.push(placement);
    }
    for (const roof of holder.roofs.values()) {
      if (leftOut(roof.id, "a roof over", roof.over)) continue;
      placements.push(...roofPlacements(context, holder, roof));
    }
    for (const wall of holder.walls.values()) {
      if (wall.parapet !== undefined)
        context.unbuilt(wall.id, "a parapet on a wall");
    }
  }
  for (const shaft of shafts) {
    placements.push(...shaftPlacements(context, shaft));
    if (throughRoof(context, shaft)) {
      context.unbuilt(shaft.shaft.id, "the cut for a shaft through a roof");
    }
  }
  return placements;
}

/** Whether a shaft passes through the surface of a roof. */
function throughRoof(context: Context, shaft: PlanShaft): boolean {
  return context.bodies.plan.roofs.some((roof) => {
    const outline = outlinePoints(roof.outline, context.lod);
    return [...shaft.ring, centroidOf(shaft.ring)].some((p) => {
      if (!inRing(p, outline)) return false;
      const z = roof.heightAt(p);
      return shaft.from < z - 1e-6 && shaft.to > z + 1e-6;
    });
  });
}

// Openings.

function openingPlacement(
  context: Context,
  frame: HoleFrame,
): OpeningPlacement | undefined {
  const { opening } = frame.placed;
  if (opening.kind === undefined) return undefined;
  const all = [...frame.front, ...frame.filling, ...(frame.back ?? [])];
  const xs = all.map((p) => p[0]);
  const zs = all.map((p) => p[1]);
  const dimensions: Record<string, number> = {
    width: opening.width,
    height: opening.height,
  };
  const base = baseKind(opening.kind);
  if (base === "door" || base === "gate")
    dimensions.leaves = opening.leaves ?? 1;
  if (base === "window") dimensions.lights = opening.lights ?? 1;
  if (opening.length !== undefined) dimensions.length = opening.length;
  const placement: OpeningPlacement = {
    ...common(
      context,
      "opening",
      opening.kind,
      opening.id,
      { origin: frame.origin, rotation: frame.rotation },
      dimensions,
      {
        min: [Math.min(...xs), 0, Math.min(...zs)],
        max: [Math.max(...xs), frame.depth, Math.max(...zs)],
      },
      frame.frontMark,
      frame.through ? frame.backMark : undefined,
    ),
    kind: base as OpeningPlacement["kind"],
    hole: {
      front: frame.front,
      filling: frame.filling,
      head: opening.head,
      inset: frame.inset,
      depth: frame.depth,
      through: frame.through,
    },
  };
  if (frame.back !== undefined) placement.hole.back = frame.back;
  if (opening.wicket !== undefined) placement.wicket = { ...opening.wicket };
  return placement;
}

// Arcades: the dressing of each bay, the supports on its lines and the responds at its ends.

function arcadePlacements(context: Context): Placement[] {
  const { bodies } = context;
  const placements: Placement[] = [];
  for (const bays of bodies.arcades) {
    if (context.leftOut.has(bays.space)) {
      context.unbuilt(bays.name, "an arcade on a space within a wall");
      continue;
    }
    const space = bodies.plan.spaceById.get(bays.space);
    const edge = space?.outline[bays.edge];
    const found = arcadeStanding(bodies, bays.space, bays.edge);
    if (space === undefined || edge === undefined || found === undefined)
      continue;
    const { stands, band } = found;
    const { arcade } = stands;
    const thickness = thicknessOf(band);
    const sill = stands.sill;
    const springing = bays.springing;
    const here = markOf(context, space.id);
    const other = band.left === space.id ? band.right : band.left;
    const there = other === undefined ? "outside" : markOf(context, other);
    const either: Side =
      here === "outside" || there === "outside" ? "outside" : "inside";
    const at = (d: number) => stationAt(edge, d);
    for (const bay of bays.bays) {
      const span = bay.to - bay.from;
      if (span <= 1e-6) continue;
      const middle = at((bay.from + bay.to) / 2);
      const shape = profile(
        arcade.head,
        span,
        bay.crown - sill,
        bay.crown - springing,
        0,
        context.lod.level,
      );
      const xs = shape.map((p) => p[0]);
      const zs = shape.map((p) => p[1]);
      placements.push({
        ...common(
          context,
          "arcade",
          arcade.kind,
          bay.name,
          {
            origin: [middle.point[0], middle.point[1], sill],
            rotation: degreesOf(middle.tangent),
          },
          { width: span, height: bay.crown - sill },
          {
            min: [Math.min(...xs), -thickness / 2, Math.min(...zs)],
            max: [Math.max(...xs), thickness / 2, Math.max(...zs)],
          },
          here,
          there,
        ),
        kind: baseKind(arcade.kind) as ArcadePlacement["kind"],
        profile: shape,
        springing: springing - sill,
        thickness,
      });
    }
    // Where an arch springs from the sill, there is nothing for it to stand on.
    const height = springing - sill;
    const { respond } = arcade;
    const free = (
      d: number,
      number: number,
      { size, base, top }: EndSupport,
    ) => {
      const s = at(d);
      const { kind } = arcade.support;
      const height = top - base;
      placements.push({
        ...common(
          context,
          "support",
          kind,
          `${bays.name}:line-${number}`,
          {
            origin: [s.point[0], s.point[1], base],
            rotation: degreesOf(s.tangent),
          },
          { ...size, height },
          "diameter" in size
            ? centred(size.diameter, size.diameter, height)
            : centred(size.width, size.depth, height),
          either,
        ),
        kind: baseKind(kind) as SupportPlacement["kind"],
      });
    };
    const { kind: _, ...size } = arcade.support;
    const lines = arcade.division.lines;
    const first = bays.bays[0];
    const last = bays.bays[bays.bays.length - 1];
    lines.forEach((line, k) => {
      if (k > 0 && k < lines.length - 1) {
        if (height > 1e-6)
          free(line.at, line.number, { size, base: sill, top: springing });
        return;
      }
      const atStart = k === 0;
      const end = atStart ? bays.start : bays.end;
      if (end.support) free(line.at, line.number, end.support);
      const bay = atStart ? first : last;
      if (bay === undefined || end.is !== "wall") return;
      if (respond === undefined || height <= 1e-6) return;
      // A respond stands against the face of the wall the edge ends at, projecting along the edge.
      const d = atStart
        ? bay.from - respond.projection
        : bay.to + respond.projection;
      const s = at(d);
      const y = atStart ? scale(s.tangent, -1) : s.tangent;
      const x: Point = [y[1], -y[0]];
      placements.push({
        ...common(
          context,
          "support",
          respond.kind,
          `${bays.name}:line-${line.number}`,
          { origin: [s.point[0], s.point[1], sill], rotation: degreesOf(x) },
          { width: respond.width, projection: respond.projection, height },
          {
            min: [-respond.width / 2, -respond.projection, 0],
            max: [respond.width / 2, 0, height],
          },
          either,
        ),
        kind: baseKind(respond.kind) as SupportPlacement["kind"],
      });
    });
  }
  return placements;
}

/** The stretch and band on which the arcade of a space's edge stands. */
function arcadeStanding(bodies: Bodies, space: Id, edge: number) {
  for (const stretch of bodies.walls.stretches) {
    for (const band of stretch.bands) {
      const { stands } = band;
      if (
        stands.is === "arcade" &&
        stands.source.space === space &&
        stands.source.edge === edge
      ) {
        return { stands, band };
      }
    }
  }
  return undefined;
}

// Supports.

/** The foot of the walls on a stretch at a distance along it: the lowest base of what stands there. */
function footOf(stretch: Stretch, at: number): number {
  const bases = stretch.bands
    .filter((b) => b.stands.is !== "open")
    .map((b) => heightAt(b.base, at));
  return bases.length > 0 ? Math.min(...bases) : 0;
}

/** The floor on one side of a stretch: the lowest floor of the spaces with an edge there, or the ground. */
function groundOn(bodies: Bodies, stretch: Stretch, side: StretchSide): number {
  const floors = stretch.edges
    .filter((e) => e.side === side)
    .map((e) => bodies.plan.spaceById.get(e.space)?.floor ?? 0);
  return floors.length > 0 ? Math.min(...floors) : 0;
}

/** The floor at a point: of an area or space that holds it, or of the ground. */
function floorAt(context: Context, p: Point, within?: Id): number {
  const { plan } = context.bodies;
  const spaces =
    within === undefined
      ? plan.spaces.filter((s) =>
          inRing(p, outlinePoints(s.outline, context.lod)),
        )
      : [plan.spaceById.get(within)].filter((s) => s !== undefined);
  const building = spaces.find((s) => !s.ofPlot) ?? spaces[0];
  if (building === undefined) return 0;
  let floor = building.floor;
  let size = Number.POSITIVE_INFINITY;
  for (const area of building.space.areas.values()) {
    const ring = outlinePoints(
      area.outline.edges.map((e) => edgeToPlot(building.holder.frame, e)),
      context.lod,
    );
    const a = Math.abs(ringArea(ring));
    if (inRing(p, ring) && a < size) {
      size = a;
      floor = area.floor + building.datum;
    }
  }
  return floor;
}

function supportPlacement(
  context: Context,
  holder: Holder,
  support: Support,
): SupportPlacement | undefined {
  const kind = baseKind(support.kind) as SupportPlacement["kind"];
  if (support.placing === "free") {
    const centre = pointOut(holder.frame, support.position);
    const foot =
      support.base !== undefined
        ? heightOut(holder.frame, support.base)
        : floorAt(context, centre, support.in);
    const round = support.diameter !== undefined;
    const width = support.diameter ?? support.width ?? 0;
    const depth = support.diameter ?? support.depth ?? 0;
    const dimensions: Record<string, number> = round
      ? { diameter: width, height: support.height }
      : { width, depth, height: support.height };
    return {
      ...common(
        context,
        "support",
        support.kind,
        support.id,
        {
          origin: [centre[0], centre[1], foot],
          rotation: holder.frame.rotation + support.rotation,
        },
        dimensions,
        centred(width, depth, support.height),
        support.in !== undefined
          ? markOf(context, support.in)
          : markAt(context, centre, foot, 1),
      ),
      kind,
    };
  }
  const { bodies } = context;
  const place = attachedPlace(context, support);
  if (place === undefined) {
    context.unbuilt(support.id, "a support that is not on a wall");
    return undefined;
  }
  const projection = support.projection ?? support.span ?? 0;
  const dimensions: Record<string, number> = {
    width: support.width,
    height: support.height,
  };
  if (support.span !== undefined) dimensions.span = support.span;
  else dimensions.projection = projection;
  const foot =
    support.base !== undefined
      ? heightOut(holder.frame, support.base)
      : Math.max(
          footOf(place.stretch, place.at),
          groundOn(bodies, place.stretch, place.side),
        );
  const y = scale(place.outward, -1);
  const x: Point = [y[1], -y[0]];
  return {
    ...common(
      context,
      "support",
      support.kind,
      support.id,
      { origin: [place.face[0], place.face[1], foot], rotation: degreesOf(x) },
      dimensions,
      {
        min: [-support.width / 2, -projection, 0],
        max: [support.width / 2, 0, support.height],
      },
      markBeyondBoundary(
        context,
        place.face,
        place.outward,
        foot + support.height / 2,
      ) ?? "outside",
    ),
    kind,
  };
}

/** Where an attached support stands: the point on the wall's face, and the face's outward normal. */
function attachedPlace(
  context: Context,
  support: Extract<Support, { placing: "attached" }>,
):
  | {
      face: Point;
      outward: Point;
      stretch: Stretch;
      at: number;
      side: StretchSide;
    }
  | undefined {
  const { bodies } = context;
  const faceOf = (edge: number, at: number) => {
    const spot = spotOf(bodies, support.on, edge, at);
    const stretch = spot && bodies.walls.stretches[spot.stretch];
    if (spot === undefined || stretch === undefined) return undefined;
    const side = sideOf(spot, support.face);
    const outward = across(stretch, spot.at, side);
    const z =
      Math.max(footOf(stretch, spot.at), groundOn(bodies, stretch, side)) +
      0.01;
    const half = thicknessAt(stretch, spot.at, z) / 2;
    const { point, tangent } = stationAt(stretch.edge, spot.at);
    return {
      face: add(point, scale(outward, half)),
      outward,
      tangent,
      stretch,
      at: spot.at,
      side,
    };
  };
  if (!support.vertex) return faceOf(support.edge, support.at);
  const space = bodies.plan.spaceById.get(support.on);
  const wall = bodies.plan.walls.find((w) => w.id === support.on);
  const edges = space?.outline ?? wall?.edges ?? [];
  const before = (support.edge - 1 + edges.length) % edges.length;
  const beforeEdge = edges[before];
  if (beforeEdge === undefined) return undefined;
  const a = faceOf(before, Math.max(0, beforeEdge.length - 0.01));
  const b = faceOf(support.edge, 0.01);
  if (a === undefined || b === undefined) return undefined;
  // The corner where the two faces meet, and the line that bisects it.
  const denominator = cross(a.tangent, b.tangent);
  let corner = b.face;
  if (Math.abs(denominator) > 1e-9) {
    const t = cross(sub(b.face, a.face), b.tangent) / denominator;
    corner = add(a.face, scale(a.tangent, t));
  }
  const outward = normalise(add(a.outward, b.outward));
  return { face: corner, outward, stretch: b.stretch, at: b.at, side: b.side };
}

// Fixtures.

/**
 * How far out from the seat in plan the fixture's centre must stand to touch
 * the drawn back of the recess. The back can span several wall facets.
 */
function recessOffset(
  frame: HoleFrame,
  seat: NonNullable<ReturnType<typeof fixtureEdge>>,
  fixture: Fixture,
): number {
  const half = (fixture.diameter ?? fixture.width ?? 0) / 2;
  const depth = (fixture.diameter ?? fixture.depth ?? 0) / 2;
  let offset = -Infinity;
  for (const face of recessFaces(frame)) {
    if (face.length < 3) continue;
    // Measure x along the wall and y out from the nominal back.
    let part = face.map(([x, y, z]): Vec3 => {
      const [u, v, h] = holePoint(frame, [x, z], y);
      const p = sub([u, v], seat.back);
      return [dot(p, seat.tangent), dot(p, seat.out), h - seat.foot];
    });
    part = clipFace(part, ([, , z]) => z);
    part = clipFace(part, ([, , z]) => fixture.height - z);
    part = clipFace(part, ([x]) => x + half);
    part = clipFace(part, ([x]) => half - x);
    if (!part.length) continue;
    if (fixture.diameter === undefined) {
      for (const [, y] of part) offset = Math.max(offset, y + depth);
      continue;
    }
    // A cylinder touches a facet at the tangent or at one of its ends.
    const [lo, a] = part.reduce((p, q) => (p[0] < q[0] ? p : q));
    const [hi, b] = part.reduce((p, q) => (p[0] > q[0] ? p : q));
    const slope = hi > lo ? (b - a) / (hi - lo) : 0;
    const tangent = (half * slope) / Math.hypot(1, slope);
    const x = Math.max(lo, Math.min(hi, tangent));
    const y = a + slope * (x - lo);
    offset = Math.max(offset, y + Math.sqrt(Math.max(0, half ** 2 - x ** 2)));
  }
  return offset === -Infinity ? depth : offset;
}

function fixturePlacement(
  context: Context,
  holder: Holder,
  fixture: Fixture,
  frames: HoleFrame[],
): FixturePlacement | undefined {
  const { placing } = fixture;
  const kind = baseKind(fixture.kind) as FixturePlacement["kind"];
  const round = fixture.diameter !== undefined;
  const width = fixture.diameter ?? fixture.width ?? 0;
  const depth = fixture.diameter ?? fixture.depth ?? 0;
  const dimensions: Record<string, number> = round
    ? { diameter: width, height: fixture.height }
    : { width, depth, height: fixture.height };
  if (placing.by === "path") {
    const frame = holderFrame(holder);
    const base = fixture.base ?? 0;
    const path: Vec3[] = pathPoints(
      holder.frame,
      placing.path.edges,
      context.lod,
    ).map((p) => [p[0], p[1], base]);
    const plotStart = pointOut(holder.frame, [
      path[0]?.[0] ?? 0,
      path[0]?.[1] ?? 0,
    ]);
    const pathDimensions: Record<string, number> = {
      width,
      height: fixture.height,
    };
    return {
      ...common(
        context,
        "fixture",
        fixture.kind,
        fixture.id,
        frame,
        pathDimensions,
        boxOf3(
          path.flatMap((p): Vec3[] => [p, [p[0], p[1], p[2] + fixture.height]]),
          [width / 2, width / 2, 0],
        ),
        fixture.in !== undefined
          ? markOf(context, fixture.in)
          : markAt(context, plotStart, heightOut(holder.frame, base), 1),
      ),
      kind,
      path,
      light: fixture.light,
    };
  }
  let centre: Point;
  let foot: number;
  let rotation: number;
  let side: Side;
  let roofSurface: FixturePlacement["roofSurface"];
  if (placing.by === "position") {
    centre = pointOut(holder.frame, placing.position);
    rotation = holder.frame.rotation + placing.rotation + 90;
    if (fixture.base !== undefined)
      foot = heightOut(holder.frame, fixture.base);
    else if (placing.roof !== undefined) {
      const surface = context.bodies.plan.roofs.find(
        (r) => r.id === placing.roof,
      );
      foot = surface?.heightAt(centre) ?? 0;
      if (surface !== undefined) {
        const roof = holderFor(context, surface.id).roofs.get(surface.id);
        if (roof !== undefined) {
          const sides = context.lod.level === "full" ? 16 : 6;
          const footprint: Vec2[] = round
            ? Array.from({ length: sides }, (_, i) =>
                scale(polar((2 * Math.PI * i) / sides), width / 2),
              )
            : [
                [-width / 2, -depth / 2],
                [width / 2, -depth / 2],
                [width / 2, depth / 2],
                [-width / 2, depth / 2],
              ];
          const { outline } = roofFootprint(context, roof, surface);
          const frame = frameFrom(centre, rotation, foot);
          if (
            !within(
              pathEdges(
                footprint.map((p) => pointOut(frame, p)),
                true,
              ),
              pathEdges(outline, true),
            )
          ) {
            context.unbuilt(
              fixture.id,
              `a fixture whose footprint crosses the faceted outline of roof "${roof.id}"`,
            );
            return undefined;
          }
          roofSurface = fixtureRoof(
            context,
            roof,
            surface,
            outline,
            footprint,
            frame,
          );
        }
      }
    } else foot = floorAt(context, centre, fixture.in);
    side =
      placing.roof !== undefined
        ? "outside"
        : fixture.in !== undefined
          ? markOf(context, fixture.in)
          : markAt(context, centre, foot, 1);
  } else {
    const seat = fixtureEdge(context.bodies, context.placed, holder, fixture);
    if (seat === undefined) {
      context.unbuilt(fixture.id, "a fixture that is not on a wall");
      return undefined;
    }
    const { face, out } = seat;
    foot = seat.foot;
    const recess =
      seat.recess?.stretch.edge.shape === "arc"
        ? frames.find((f) => f.placed === seat.recess)
        : undefined;
    const offset = recess ? recessOffset(recess, seat, fixture) : depth / 2;
    centre = add(seat.back, scale(out, offset));
    const y = scale(out, -1);
    rotation = degreesOf([y[1], -y[0]]);
    const z = heightBeside(context, face, foot, 1);
    side =
      fixture.in !== undefined
        ? markOf(context, fixture.in)
        : (markBeyondBoundary(context, face, out, z) ?? "outside");
  }
  const bounds = centred(width, depth, fixture.height);
  if (roofSurface !== undefined) {
    bounds.min[2] = Math.min(
      0,
      ...roofSurface.flatMap(({ points }) => points.map((p) => p[2])),
    );
  }
  return {
    ...common(
      context,
      "fixture",
      fixture.kind,
      fixture.id,
      { origin: [centre[0], centre[1], foot], rotation },
      dimensions,
      bounds,
      side,
    ),
    kind,
    light: fixture.light,
    ...(roofSurface === undefined ? {} : { roofSurface }),
  };
}

/** The polygons of the supporting roof clipped to the fixture's footprint. */
function fixtureRoof(
  context: Context,
  roof: Roof,
  surface: RoofSurface,
  outline: Ring,
  footprint: Vec2[],
  frame: ReturnType<typeof frameFrom>,
): NonNullable<FixturePlacement["roofSurface"]> {
  const clips = footprint.map((p, i) => {
    const q = footprint[(i + 1) % footprint.length] as Vec2;
    const gradient = scale(left(normalise(sub(q, p))), -1);
    return { gradient, constant: -dot(gradient, p) };
  });
  const result: NonNullable<FixturePlacement["roofSurface"]> = [];
  for (const facet of facetsOf(context, roof, surface, outline)) {
    const points = facet.points.map(([x, y, z]): Vec3 => [
      ...pointIn(frame, [x, y]),
      heightIn(frame, z),
    ]);
    const plane = facetPlane(points);
    if (plane === undefined) continue;
    const ring = points.map(([x, y]): Vec2 => [x, y]);
    const triangles = triangulate(ring);
    for (let i = 0; i < triangles.length; i += 3) {
      const triangle = triangles
        .slice(i, i + 3)
        .map((index) => ring[index] as Vec2);
      const clipped = clips.reduce(
        (polygon, { gradient, constant }) =>
          clipBelow(polygon, gradient, constant),
        triangle,
      );
      if (clipped.length < 3 || Math.abs(ringArea(clipped)) <= 1e-12) continue;
      if (ringArea(clipped) < 0) clipped.reverse();
      result.push({
        points: clipped.map((p): Vec3 => [...p, planeHeight(plane, p)]),
        perimeter: clipped.map((p, j) => {
          const q = clipped[(j + 1) % clipped.length] as Vec2;
          return clips.some(
            (clip) =>
              Math.abs(planeHeight(clip, p)) < 1e-8 &&
              Math.abs(planeHeight(clip, q)) < 1e-8,
          );
        }),
      });
    }
  }
  return result;
}

// Stairs.

function stairPlacement(
  context: Context,
  holder: Holder,
  stair: Holder["stairs"] extends Map<Id, infer S> ? S : never,
): FlightPlacement | NewelPlacement {
  const plotFloor = heightOut(holder.frame, stair.serves[0] ?? 0);
  if (stair.kind === "newel" || baseKind(stair.kind) === "newel") {
    const newel = stair as Extract<typeof stair, { position: Point }>;
    const centre = pointOut(holder.frame, newel.position);
    const lowest = newel.serves[0] ?? 0;
    const first = newel.exits[0] ?? 0;
    const top = (newel.serves[newel.serves.length - 1] ?? lowest) - lowest;
    const r = newel.diameter / 2;
    const { sweeps } = windingOf(newel.serves, newel.exits, newel.clockwise);
    return {
      ...common(
        context,
        "stair",
        newel.kind,
        newel.id,
        {
          origin: [centre[0], centre[1], plotFloor],
          rotation: holder.frame.rotation + first,
        },
        { diameter: newel.diameter },
        { min: [-r, -r, 0], max: [r, r, top] },
        newel.in !== undefined
          ? markOf(context, newel.in)
          : markAt(context, centre, plotFloor, 1),
      ),
      kind: "newel",
      stops: newel.serves.map((height, i) => ({
        height: height - lowest,
        direction: normaliseDegrees((newel.exits[i] ?? first) - first),
        sweep: i === 0 ? 0 : (sweeps[i - 1] ?? 0),
        steps: i === 0 ? 0 : stepsOf(height - (newel.serves[i - 1] ?? height)),
      })),
      clockwise: newel.clockwise,
    };
  }
  const flight = stair as Extract<typeof stair, { centreline: unknown }>;
  const points = pathPoints(holder.frame, flight.centreline.edges, context.lod);
  const [from, to] = [flight.serves[0] ?? 0, flight.serves[1] ?? 0];
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Point;
    const b = points[i] as Point;
    lengths.push(
      (lengths[i - 1] as number) + Math.hypot(b[0] - a[0], b[1] - a[1]),
    );
  }
  const total = lengths[lengths.length - 1] || 1;
  const path: Vec3[] = points.map((p, i) => [
    p[0],
    p[1],
    from + ((to - from) * (lengths[i] as number)) / total,
  ]);
  const start = pointOut(holder.frame, points[0] ?? [0, 0]);
  const half = flight.width / 2;
  return {
    ...common(
      context,
      "stair",
      flight.kind,
      flight.id,
      holderFrame(holder),
      { width: flight.width },
      boxOf3(
        path.flatMap((p): Vec3[] => [
          [p[0], p[1], from],
          [p[0], p[1], to],
        ]),
        [half, half, 0],
      ),
      flight.in !== undefined
        ? markOf(context, flight.in)
        : markAt(context, start, plotFloor, 1),
    ),
    kind: baseKind(flight.kind) as FlightPlacement["kind"],
    path,
  };
}

// Courses.

function coursePlacement(
  context: Context,
  holder: Holder,
  course: Course,
): CoursePlacement | undefined {
  const { bodies } = context;
  const z = heightOut(holder.frame, course.height);
  const space = bodies.plan.spaceById.get(course.on);
  const wall = bodies.plan.walls.find((w) => w.id === course.on);
  const edges = space?.outline ?? wall?.edges ?? [];
  const closed = space !== undefined || (wall?.wall.centreline.closed ?? false);
  // Each edge's face line at the course's height, running from the edge's start to its end.
  interface Line {
    edge: number;
    a: Point;
    b: Point;
    side: Side;
    cuts: [number, number][];
    foot: number;
  }
  // Whether the face lies to the left of the edges, so that runs go against them.
  let againstEdges = false;
  const lines: (Line | undefined)[] = edges.map((edge, n) => {
    if (!course.edges.includes(n)) return undefined;
    if (edge.shape !== "segment") {
      context.unbuilt(course.id, "a course on a curved wall");
      return undefined;
    }
    const spot = spotOf(bodies, course.on, n, edge.length / 2);
    const stretch = spot && bodies.walls.stretches[spot.stretch];
    if (spot === undefined || stretch === undefined) return undefined;
    const side = sideOf(spot, course.face);
    const outward = across(stretch, spot.at, side);
    const half = thicknessAt(stretch, spot.at, z) / 2;
    const shift = scale(outward, half);
    const face = add(stationAt(edge, edge.length / 2).point, shift);
    const above = heightBeside(context, face, z, 1);
    if (cross(sub(edge.end, edge.start), outward) > 0) againstEdges = true;
    const [a, b] = [edge.start, edge.end];
    const line: Line = {
      edge: n,
      a: add(a, shift),
      b: add(b, shift),
      side: markBeyondBoundary(context, face, outward, above) ?? "outside",
      cuts: [],
      foot: Math.max(footOf(stretch, spot.at), groundOn(bodies, stretch, side)),
    };
    // The holes on this face that the course crosses, as distances along the line.
    const dir = normalise(sub(line.b, line.a));
    for (const placed of context.placed) {
      if (placed.spot.stretch !== spot.stretch) continue;
      const opening = placed.opening;
      const through = opening.depth === undefined;
      if (!through && placed.front !== side) continue;
      if (z < placed.low - 1e-6 || z > placed.high + 1e-6) continue;
      const along = dot(sub(placed.centre, line.a), dir);
      line.cuts.push([along - placed.half, along + placed.half]);
    }
    return line;
  });
  const runs: Vec3[][] = [];
  let side: Side = "outside";
  let base = Number.POSITIVE_INFINITY;
  const n = edges.length;
  // Chains of consecutive edges, joined where their face lines meet.
  const visited = new Set<number>();
  for (let start = 0; start < n; start++) {
    if (lines[start] === undefined || visited.has(start)) continue;
    let first = start;
    if (closed) {
      while (
        lines[(first - 1 + n) % n] !== undefined &&
        (first - 1 + n) % n !== start
      ) {
        first = (first - 1 + n) % n;
      }
    }
    const chain: Line[] = [];
    for (
      let k = first;
      lines[k % n] !== undefined && !visited.has(k % n);
      k++
    ) {
      visited.add(k % n);
      chain.push(lines[k % n] as Line);
      if (!closed && k + 1 >= n) break;
    }
    const loop = chain.length === n && closed;
    const meet = (p: Line, q: Line): Point => {
      const d1 = sub(p.b, p.a);
      const d2 = sub(q.b, q.a);
      const denominator = cross(d1, d2);
      if (Math.abs(denominator) <= 1e-12) return p.b;
      const t = cross(sub(q.a, p.a), d2) / denominator;
      return add(p.a, scale(d1, t));
    };
    const ordered = chain;
    const points: Point[] = [];
    ordered.forEach((line, i) => {
      const previous =
        ordered[i - 1] ?? (loop ? ordered[ordered.length - 1] : undefined);
      points.push(previous === undefined ? line.a : meet(previous, line));
    });
    const lastLine = ordered[ordered.length - 1] as Line;
    points.push(loop ? (points[0] as Point) : lastLine.b);
    for (const line of ordered) {
      side = line.side;
      base = Math.min(base, line.foot);
    }
    // Cut the polyline at the holes it crosses.
    let current: Vec3[] = [];
    const toRun = (p: Point): Vec3 => {
      const q = inHolder(holder, p);
      return [q[0], q[1], course.height];
    };
    for (let i = 0; i + 1 < points.length; i++) {
      const a = points[i] as Point;
      const b = points[i + 1] as Point;
      const line = ordered[i] as Line;
      const dir = normalise(sub(line.b, line.a));
      const from = dot(sub(a, line.a), dir);
      const to = dot(sub(b, line.a), dir);
      if (current.length === 0) current.push(toRun(a));
      for (const [c0, c1] of [...line.cuts].sort((x, y) => x[0] - y[0])) {
        if (c1 <= from || c0 >= to) continue;
        if (c0 > from) current.push(toRun(add(line.a, scale(dir, c0))));
        if (current.length > 1) runs.push(current);
        current = c1 < to ? [toRun(add(line.a, scale(dir, c1)))] : [];
      }
      if (current.length === 0) continue;
      current.push(toRun(b));
    }
    if (current.length > 1) runs.push(current);
  }
  if (runs.length === 0) return undefined;
  // A run has the wall on its left.
  if (againstEdges) {
    runs.reverse();
    for (const run of runs) run.reverse();
  }
  const plinth = baseKind(course.kind) === "plinth";
  const baseHolder = heightIn(holder.frame, Number.isFinite(base) ? base : z);
  const low = plinth ? baseHolder : course.height;
  const high = plinth ? course.height : course.height + 0.5;
  const placement: CoursePlacement = {
    ...common(
      context,
      "course",
      course.kind,
      course.id,
      holderFrame(holder),
      {},
      boxOf3(
        runs.flat().flatMap((p): Vec3[] => [
          [p[0], p[1], low],
          [p[0], p[1], high],
        ]),
        [0.3, 0.3, 0],
      ),
      side,
    ),
    kind: baseKind(course.kind) as CoursePlacement["kind"],
    runs,
  };
  if (plinth) placement.base = baseHolder;
  return placement;
}

// Ceilings.

function ceilingPlacement(
  context: Context,
  holder: Holder,
  space: Space,
  shafts: PlanShaft[],
): FlatCeilingPlacement | VaultPlacement | undefined {
  const { ceiling } = space;
  if (typeof ceiling !== "object") return undefined;
  const plan = context.bodies.plan.spaceById.get(space.id);
  if (plan === undefined) return undefined;
  const side = markOf(context, space.id);
  const interior = context.bodies.interiors.get(space.id);
  const toHolder = (ring: Ring): Vec2[] => ring.map((p) => inHolder(holder, p));
  const masonry = context.bodies.plan.masses
    .filter((mass) => mass.mode === "additive" && boxesMeet(mass.box, plan.box))
    .map((mass) => ({
      outline: toHolder(outlinePoints(mass.outline, context.lod)),
      bottom: heightIn(holder.frame, mass.bottom),
      top: heightIn(holder.frame, mass.top),
    }));
  const cuts = masonry.length ? { masonry } : {};
  if (!ceiling.vault) {
    const { variant } = named(ceiling.kind);
    if (variant === undefined) return undefined;
    const top = heightOut(holder.frame, ceiling.top);
    const slice = sliceAt(interior, top - 1e-4);
    if (slice === undefined) return undefined;
    const ring = outlinePoints(slice.outline, context.lod);
    const outline = toHolder(ring);
    return {
      ...common(
        context,
        "ceiling",
        ceiling.kind,
        space.id,
        holderFrame(holder),
        { top: ceiling.top },
        boxOf3(
          outline.flatMap((p): Vec3[] => [
            [p[0], p[1], ceiling.top - 0.5],
            [p[0], p[1], ceiling.top],
          ]),
        ),
        side,
      ),
      kind: "flat",
      ...cuts,
      outline,
      top: ceiling.top,
      // As the builder leaves them out of the ceiling: those that reach above it from below it.
      holes: shafts
        .filter(
          (s) =>
            s.from < top - 1e-6 &&
            s.to > top + 1e-6 &&
            s.ring.some((q) => inRing(q, ring)),
        )
        .map((s) => toHolder(s.ring)),
    };
  }
  const springing = heightOut(holder.frame, ceiling.springing);
  const top = heightOut(holder.frame, ceiling.top);
  const slice = sliceAt(interior, springing + 1e-4);
  if (slice === undefined) return undefined;
  const ring = outlinePoints(slice.outline, context.lod);
  const outline = toHolder(ring);
  const open: { edge: number; side: Side }[] = [];
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length] as Point;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length <= 1e-9) return;
    const outward: Point = [(b[1] - a[1]) / length, -(b[0] - a[0]) / length];
    const z = (springing + top) / 2;
    const rings = regionRings(context, z);
    const sides = partsAlong(a, b, [0, 0], rings).flatMap((middle) => {
      const masonry = clearedSolidAt(
        context,
        pointBeside(middle, outward, rings),
      );
      if (covers(masonry, springing, top)) return [];
      return [markBeyondBoundary(context, middle, outward, z) ?? "outside"];
    });
    if (sides.length === 0) return;
    open.push({
      edge: i,
      side: sides.includes("outside") ? "outside" : "inside",
    });
  });
  const kind = baseKind(ceiling.kind) as VaultPlacement["kind"];
  const placement: VaultPlacement = {
    ...common(
      context,
      "ceiling",
      ceiling.kind,
      space.id,
      holderFrame(holder),
      ceiling.oculus === undefined
        ? { springing: ceiling.springing, top: ceiling.top }
        : {
            springing: ceiling.springing,
            top: ceiling.top,
            oculus: ceiling.oculus,
          },
      boxOf3(
        outline.flatMap((p): Vec3[] => [
          [p[0], p[1], ceiling.springing],
          [p[0], p[1], ceiling.top],
        ]),
      ),
      side,
    ),
    kind,
    ...cuts,
    outline,
    springing: ceiling.springing,
    top: ceiling.top,
    open,
  };
  if (kind === "barrel")
    placement.axis = ceiling.axis ?? longestDirection(space);
  if (kind === "half-dome") placement.openSide = openSide(space, outline);
  if (ceiling.division !== undefined && ceiling.bays !== undefined) {
    placement.compartments = compartments(holder, ceiling, outline);
  }
  if (ceiling.oculus !== undefined) {
    context.unbuilt(space.id, "the cut for an oculus");
    const centre = centroidOf(outline);
    const r = ceiling.oculus / 2;
    placement.oculus = Array.from({ length: 24 }, (_, k): Vec2 => {
      const a = (2 * Math.PI * k) / 24;
      return [centre[0] + r * Math.cos(a), centre[1] + r * Math.sin(a)];
    });
  }
  return placement;
}

function centroidOf(ring: readonly Vec2[]): Vec2 {
  let x = 0;
  let y = 0;
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i] as Vec2;
    const q = ring[(i + 1) % ring.length] as Vec2;
    const c = p[0] * q[1] - q[0] * p[1];
    a += c;
    x += (p[0] + q[0]) * c;
    y += (p[1] + q[1]) * c;
  }
  return Math.abs(a) <= 1e-12
    ? (ring[0] ?? [0, 0])
    : [x / (3 * a), y / (3 * a)];
}

/** The longest straight edge of a space's outline. */
function longestEdge(space: Space): Edge | undefined {
  let best: Edge | undefined;
  for (const edge of space.outline.edges) {
    if (edge.shape !== "segment") continue;
    if (best === undefined || edge.length > best.length) best = edge;
  }
  return best;
}

function longestDirection(space: Space): number {
  const edge = longestEdge(space);
  return edge === undefined
    ? 0
    : normaliseDegrees(degreesOf(sub(edge.end, edge.start)));
}

/** The edges of a clear interior that lie along the outline's longest straight edge. */
function openSide(space: Space, outline: Vec2[]): number[] {
  const edge = longestEdge(space);
  if (edge === undefined) return [];
  const along = normalise(sub(edge.end, edge.start));
  const normal = left(along);
  const offsets = outline.map((p) => dot(sub(p, edge.start), normal));
  const nearest = Math.min(...offsets);
  const sides: number[] = [];
  outline.forEach((p, i) => {
    const q = outline[(i + 1) % outline.length] as Vec2;
    const a = offsets[i] as number;
    const b = offsets[(i + 1) % outline.length] as number;
    if (Math.abs(a - nearest) < 1e-6 && Math.abs(b - nearest) < 1e-6) {
      if (Math.abs(dot(sub(q, p), along)) > 1e-9) sides.push(i);
    }
  });
  return sides;
}

/** A vault's compartments: the clear interior between the division lines of each run of bays. */
function compartments(
  holder: Holder,
  ceiling: Extract<Ceiling, { vault: true }>,
  outline: Vec2[],
): Vec2[][] {
  const division = holder.divisions.get(ceiling.division as Id);
  if (division === undefined || ceiling.bays === undefined) return [];
  const [firstBay, lastBay] = ceiling.bays;
  const origin = dot(division.from, division.axis);
  const result: Vec2[][] = [];
  for (let bay = firstBay; bay <= lastBay; bay += ceiling.span) {
    const from = division.lines[bay];
    const to =
      division.lines[Math.min(bay + ceiling.span, division.lines.length - 1)];
    if (from === undefined || to === undefined) continue;
    const part = between(outline, division.axis, origin + from, origin + to);
    if (part.length >= 3 && Math.abs(ringArea(part)) > 1e-9) result.push(part);
  }
  return result;
}

// Roofs.

function roofPlacements(
  context: Context,
  holder: Holder,
  roof: Roof,
): Placement[] {
  const surface = context.bodies.plan.roofs.find((r) => r.id === roof.id);
  if (surface === undefined) return [];
  const placements: Placement[] = [];
  const { outline, base, cuts } = roofFootprint(context, roof, surface);
  const facets = facetsOf(context, roof, surface, base, cuts, outline);
  checkCuts(context, roof, surface, outline);
  const toHolder = (p: Vec3): Vec3 => {
    const q = inHolder(holder, [p[0], p[1]]);
    return [q[0], q[1], heightIn(holder.frame, p[2])];
  };
  const placedFacets: Facet[] = facets.map((f) => ({
    points: f.points.map(toHolder),
    edges: f.edges,
    below: f.below,
  }));
  const outlineHolder = outline.map((p) => inHolder(holder, p));
  const dimensions: Record<string, number> = { overhang: roof.overhang };
  if (roof.rise !== undefined) dimensions.rise = roof.rise;
  if (roof.oculus !== undefined) {
    dimensions.oculus = roof.oculus;
    context.unbuilt(roof.id, "the cut for an oculus");
  }
  const eaves = roof.overhang > 0 ? eavesOf(placedFacets) : [];
  const surfacePoints = placedFacets.flatMap((facet) => {
    const points = [...facet.points];
    if (eaves.length === 0) return points;
    const plane = facetPlane(facet.points);
    if (plane === undefined) return points;
    facet.edges.forEach((edge, i) => {
      if (edge !== "eaves") return;
      const [ax, ay] = facet.points[i] as Vec3;
      const [bx, by] = facet.points[(i + 1) % facet.points.length] as Vec3;
      const { a2, b2 } = overhangEdge([ax, ay], [bx, by], eaves, roof.overhang);
      points.push(...[a2, b2].map((p): Vec3 => [...p, planeHeight(plane, p)]));
    });
    return points;
  });
  const cover = boxOf3(surfacePoints);
  const low = surfacePoints.length === 0 ? roof.eaves : cover.min[2];
  const high = surfacePoints.length === 0 ? roof.eaves : cover.max[2];
  const box = boxOf3(
    outlineHolder.flatMap((p): Vec3[] => [
      [...p, low],
      [...p, high + ROOF_COVER_HEIGHT],
    ]),
    [roof.overhang + 0.5, roof.overhang + 0.5, 0],
  );
  for (const axis of [0, 1] as const) {
    box.min[axis] = Math.min(box.min[axis], cover.min[axis]);
    box.max[axis] = Math.max(box.max[axis], cover.max[axis]);
  }
  const placement: RoofPlacement = {
    ...common(
      context,
      "roof",
      roof.kind,
      roof.id,
      holderFrame(holder),
      dimensions,
      box,
      "outside",
    ),
    kind: baseKind(roof.kind) as RoofPlacement["kind"],
    facets: placedFacets,
    outline: outlineHolder,
  };
  const solids = (items: RoofWallBody[]) =>
    items.flatMap((solid): RoofWallBody[] => {
      const bottom = heightIn(holder.frame, solid.bottom);
      const top = heightIn(holder.frame, solid.top);
      if (top <= bottom + SNAP) return [];
      if (top <= low || bottom >= high + ROOF_COVER_HEIGHT) return [];
      const ring = solid.outline.map((p) => inHolder(holder, p));
      if (
        [0, 1].some(
          (axis) =>
            ring.every(
              (p) => (p[axis] as number) < (box.min[axis] as number),
            ) ||
            ring.every((p) => (p[axis] as number) > (box.max[axis] as number)),
        )
      )
        return [];
      const { run } = solid;
      if (run === undefined) return [{ outline: ring, bottom, top }];
      const start = inHolder(holder, run.start);
      const localHeight = ({ at, z }: { at: number; z: number }) => ({
        at,
        z: heightIn(holder.frame, z),
      });
      return [
        {
          outline: ring,
          bottom,
          top,
          run: {
            start,
            direction: sub(
              inHolder(holder, add(run.start, run.direction)),
              start,
            ),
            base: run.base.map(localHeight),
            head: run.head.map(localHeight),
          },
        },
      ];
    });
  const penetrations = solids(
    context.bodies.plan.masses.map((mass) => ({
      ...mass,
      outline: outlinePoints(mass.outline, context.lod),
    })),
  );
  if (penetrations.length) placement.penetrations = penetrations;
  // Junctions follow the order of the incident walls in the file. Clip in
  // geometric order so that reordering the rooms preserves the roof mesh.
  const junctions = context.bodies.fills.toSorted(
    (a, b) =>
      a.box.min[0] - b.box.min[0] ||
      a.box.min[1] - b.box.min[1] ||
      a.box.max[0] - b.box.max[0] ||
      a.box.max[1] - b.box.max[1] ||
      a.base - b.base,
  );
  const wallBodies = solids([
    ...context.bodies.pieces.flatMap((pieces) =>
      pieces.map((piece) =>
        roofWallBody(
          piece,
          context.bodies.walls.stretches[piece.body.stretch]?.edge,
          context.lod,
          heightOut(holder.frame, high + ROOF_COVER_HEIGHT),
        ),
      ),
    ),
    ...junctions.flatMap(({ outline, base, top }) =>
      top === undefined
        ? []
        : [{ outline: outlinePoints(outline, context.lod), bottom: base, top }],
    ),
  ]);
  if (wallBodies.length) placement.wallBodies = wallBodies;
  if (cuts.length > 0)
    placement.abutments = cuts.map(
      ({ at, end, limitStart, limitEnd, clearance, flashing }) => ({
        start: inHolder(holder, at),
        end: inHolder(holder, end),
        limitStart,
        limitEnd,
        clearance,
        flashing: [
          inHolder(holder, flashing[0]),
          inHolder(holder, flashing[1]),
        ],
      }),
    );
  const kind = baseKind(roof.kind);
  if (
    roof.apex !== undefined &&
    (kind === "pyramid" || kind === "cone" || kind === "spire")
  ) {
    placement.apex = [
      roof.apex[0],
      roof.apex[1],
      roof.eaves + (roof.rise ?? 0),
    ];
  }
  placements.push(placement);
  for (const dormer of roof.dormers.values()) {
    const placed = dormerPlacement(context, holder, roof, surface, dormer);
    if (placed !== undefined) placements.push(placed);
  }
  if (roof.parapet !== undefined)
    context.unbuilt(roof.id, "a parapet on a roof");
  return placements;
}

/** Wall intersections are cut by the roof kind using wallBodies. Overlapping roofs need separate cuts. */
function checkCuts(
  context: Context,
  roof: Roof,
  surface: RoofSurface,
  outline: Ring,
): void {
  const { plan } = context.bodies;
  for (const other of plan.roofs) {
    if (other === surface) continue;
    const shared = outline.filter((p) =>
      inRing(p, outlinePoints(other.outline, context.lod)),
    );
    const inner = shared.some(
      (p) => other.heightAt(p) > surface.heightAt(p) + 1e-3,
    );
    if (
      inner &&
      overlapsInside(outline, outlinePoints(other.outline, context.lod))
    ) {
      context.unbuilt(roof.id, "the cutting of roofs where they overlap");
    }
  }
}

function distanceToRing(p: Point, ring: Ring): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i] as Point;
    const b = ring[(i + 1) % ring.length] as Point;
    best = Math.min(
      best,
      distanceTo(
        {
          shape: "segment",
          start: a,
          end: b,
          length: Math.hypot(b[0] - a[0], b[1] - a[1]),
        },
        p,
      ),
    );
  }
  return best;
}

/** Whether two rings share area: a point of one lies inside the other. */
function overlapsInside(a: Ring, b: Ring): boolean {
  const inside = (p: Point, ring: Ring) =>
    inRing(p, ring) && distanceToRing(p, ring) > 1e-3;
  const middles = (ring: Ring) =>
    ring.map((p, i) => {
      const q = ring[(i + 1) % ring.length] as Point;
      return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] as Point;
    });
  return (
    [...a, ...middles(a)].some((p) => inside(p, b)) ||
    [...b, ...middles(b)].some((p) => inside(p, a))
  );
}

/** The mark of what a roof's underside faces at a point below its surface, or `null` where nothing is open to it. */
function belowAt(context: Context, p: Point, z: number): Side | null {
  const { plan } = context.bodies;
  let covered = false;
  for (const space of plan.spaces) {
    if (space.ofPlot || !inRing(p, outlinePoints(space.outline, context.lod)))
      continue;
    if (space.floor > z) continue;
    covered = true;
    if (space.space.ceiling === "roof") {
      const found = beyondVertical(context, p, z, -1);
      if (found.is === "space" && found.space === space) return found.side;
    }
  }
  return covered ? null : "outside";
}

/** Curved roof surfaces resolved to the same planes as the roof mesh. */
export function cavityPlanOf(
  context: Context,
  plan = context.bodies.plan,
): Plan {
  if (!needsCavityFacets(plan)) return plan;
  return { ...plan, roofs: facetedRoofs(context, plan.roofs) };
}

/** The facets of a roof's surface, in the plot's frame and z. */
function facetsOf(
  context: Context,
  roof: Roof,
  surface: RoofSurface,
  outline: Ring,
  cuts: RoofCut[] = [],
  cutOutline = outline,
): Facet[] {
  const kind = baseKind(roof.kind);
  const below = (points: Vec3[]): Side | null => {
    const c = points.reduce<Vec3>(
      (s, q) => [
        s[0] + q[0] / points.length,
        s[1] + q[1] / points.length,
        s[2] + q[2] / points.length,
      ],
      [0, 0, 0],
    );
    return belowAt(context, [c[0], c[1]], c[2]);
  };
  if (surface.planes !== undefined) {
    const planes = surface.planes;
    const boundary = cuts.some(
      ({ limitStart, limitEnd, offset }) =>
        (limitStart || limitEnd) && offset > SNAP,
    )
      ? pathEdges(cutOutline, true)
      : [];
    // The outline edge each plane rises from, where it rises from one.
    const owners: (number | undefined)[] =
      kind === "pitched"
        ? (roof.slopes ?? []).flatMap((slope, i) => {
            const edge = surface.outline[i];
            return slope === null ||
              edge?.shape !== "segment" ||
              edge.length === 0
              ? []
              : [i];
          })
        : kind === "flat"
          ? [undefined]
          : surface.outline.map((_, i) => i);
    const facets: Facet[] = [];
    planes.forEach((plane, i) => {
      let facetOutline: Ring = outline;
      planes.forEach((other, j) => {
        if (j === i || facetOutline.length < 3) return;
        const gradient = sub(plane.gradient, other.gradient);
        const constant = plane.constant - other.constant;
        facetOutline = clipBelow(facetOutline, gradient, constant);
      });
      if (facetOutline.length < 3 || Math.abs(ringArea(facetOutline)) <= 1e-9)
        return;
      for (const ring of trimPartialRuns(facetOutline, cuts)) {
        const points: Vec3[] = ring.map((p) => [
          p[0],
          p[1],
          planeHeight(plane, p),
        ]);
        const owner = owners[i];
        const edges: FacetEdge[] = ring.map((p, k) => {
          const q = ring[(k + 1) % ring.length] as Point;
          if (cuts.some((cut) => onWallRun(cut, p) && onWallRun(cut, q)))
            return "wall";
          const on = outlineEdgeOf(surface.outline, p, q);
          if (on !== undefined) return on === owner ? "eaves" : "verge";
          if (outlineEdgeOf(boundary, p, q) !== undefined) return "wall-return";
          const za = planeHeight(plane, p);
          const zb = planeHeight(plane, q);
          return Math.abs(za - zb) <= 1e-6 ? "ridge" : "hip";
        });
        facets.push({ points, edges, below: below(points) });
      }
    });
    return facets;
  }
  return curvedFacets(
    roof,
    holderFor(context, roof.id),
    surface,
    outline,
    context.lod,
  ).map((facet) => ({ ...facet, below: below(facet.points) }));
}

function roofFootprint(context: Context, roof: Roof, surface: RoofSurface) {
  const cuts = roofCuts(context.bodies, roof, surface, context.placed);
  let outline = outlinePoints(surface.outline, context.lod);
  for (const { at, inward, limitStart, limitEnd } of cuts) {
    if (limitStart || limitEnd) continue;
    outline = clipBelow(outline, scale(inward, -1), dot(at, inward));
  }
  const base = outline;
  const trimmed = trimPartialRuns(base, cuts);
  outline = trimmed[0] ?? [];
  if (
    trimmed.length !== 1 ||
    cuts.length !== (roof.abutments?.length ?? 0) ||
    (cuts.length > 0 &&
      cuts.some(
        (cut) =>
          !outline.some((p, i) => {
            const q = outline[(i + 1) % outline.length] as Point;
            return onWallRun(cut, p) && onWallRun(cut, q);
          }),
      ))
  )
    context.unbuilt(roof.id, "an abutment without a continuous wall cut");
  return { outline, base, cuts };
}

/** Removes the strip under each wall without trimming adjoining unmarked edges. */
function trimPartialRuns(outline: Ring, cuts: RoofCut[]): Ring[] {
  let rings = [outline];
  for (const { at, end, inward, limitStart, limitEnd, offset } of cuts) {
    if (!(limitStart || limitEnd) || offset <= SNAP) continue;
    const along = normalise(sub(end, at));
    const stations = outline.map((p) => dot(sub(p, at), along));
    const start = limitStart
      ? at
      : add(at, scale(along, Math.min(...stations) - TOLERANCE));
    const finish = limitEnd
      ? end
      : add(at, scale(along, Math.max(...stations) + TOLERANCE));
    // Extend slightly past the authored line to let the arrangement separate the notch.
    const outside = scale(inward, -offset - TOLERANCE);
    const notch = [start, finish, add(finish, outside), add(start, outside)];
    rings = rings.flatMap((ring) =>
      arrange(ringSegments([ring, notch])).flatMap(({ outer, sample }) =>
        inRing(sample, ring) && !inRing(sample, notch) ? [outer] : [],
      ),
    );
  }
  return rings;
}

function onWallRun(
  { at, end, inward, limitStart, limitEnd }: RoofCut,
  p: Point,
): boolean {
  if (Math.abs(dot(sub(p, at), inward)) >= 1e-6) return false;
  const along = normalise(sub(end, at));
  return (
    (!limitStart || dot(sub(p, at), along) >= -1e-6) &&
    (!limitEnd || dot(sub(end, p), along) >= -1e-6)
  );
}

/** The part of a ring where `constant + dot(gradient, p) <= 0`. */
function clipBelow(ring: Ring, gradient: Point, constant: number): Ring {
  const value = (p: Point) => constant + dot(gradient, p);
  const out: Ring = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i] as Point;
    const q = ring[(i + 1) % ring.length] as Point;
    const vp = value(p);
    const vq = value(q);
    if (vp <= 1e-12) out.push(p);
    if (vp <= 1e-12 !== vq <= 1e-12) {
      const t = vp / (vp - vq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  const clean: Ring = [];
  for (const p of out) {
    const last = clean[clean.length - 1];
    if (last === undefined || Math.hypot(last[0] - p[0], last[1] - p[1]) > 1e-9)
      clean.push(p);
  }
  const first = clean[0];
  const last = clean[clean.length - 1];
  if (
    clean.length > 1 &&
    first !== undefined &&
    last !== undefined &&
    Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-9
  ) {
    clean.pop();
  }
  return clean;
}

/** The number of the outline's edge on which a segment lies, or of the arc that it is a facet of. */
function outlineEdgeOf(
  outline: Edge[],
  a: Point,
  b: Point,
): number | undefined {
  for (const [i, edge] of outline.entries()) {
    if (distanceTo(edge, a) <= 1e-6 && distanceTo(edge, b) <= 1e-6) {
      if (edge.shape === "segment") return i;
      const middle: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const rise = edge.radius * (1 - Math.cos(stepOf("reduced") / 2));
      if (distanceTo(edge, middle) <= rise + 1e-6) return i;
    }
  }
  return undefined;
}

function dormerPlacement(
  context: Context,
  holder: Holder,
  roof: Roof,
  surface: RoofSurface,
  dormer: Roof["dormers"] extends Map<Id, infer D> ? D : never,
): DormerPlacement | undefined {
  const edge = surface.outline[dormer.edge];
  const slope = roof.slopes?.[dormer.edge];
  if (
    edge === undefined ||
    slope === null ||
    slope === undefined ||
    edge.shape !== "segment"
  ) {
    context.unbuilt(dormer.id, "a dormer that is not on a slope");
    return undefined;
  }
  const { point, tangent } = stationAt(edge, dormer.at);
  const inward = left(tangent);
  const run = 1 / Math.tan((slope.pitch * Math.PI) / 180);
  const sill = heightOut(holder.frame, dormer.sill);
  const eaves = heightOut(holder.frame, slope.eaves);
  const front = add(point, scale(inward, (sill - eaves) * run));
  const x: Point = [inward[1], -inward[0]];
  const back = dormer.height * run;
  return {
    ...common(
      context,
      "roof",
      dormer.kind,
      dormer.id,
      { origin: [front[0], front[1], sill], rotation: degreesOf(x) },
      { width: dormer.width, height: dormer.height },
      {
        min: [-dormer.width / 2, 0, 0],
        max: [dormer.width / 2, back, dormer.height],
      },
      "outside",
    ),
    kind: "dormer",
    pitch: slope.pitch,
  };
}

// Shafts: the filling at each one's head, and the railings round it.

function shaftPlacements(context: Context, shaft: PlanShaft): Placement[] {
  const placements: Placement[] = [];
  const holder = holderFor(context, shaft.shaft.id);
  const { plan } = context.bodies;
  const cut = plan.spaces.filter((s) => cutsFloor(shaft, s));
  if (shaft.shaft.kind !== undefined) {
    const closes = cut.find((s) => Math.abs(s.floor - shaft.to) <= 1e-6);
    // With no floor at its head, the filling takes the holder's default thickness of a floor.
    const underside =
      closes === undefined
        ? shaft.to - holder.defaults.floor
        : (context.undersides.get(closes.id) ?? shaft.to);
    const centre = centroidOf(shaft.ring);
    const above = closes === undefined ? "outside" : markOf(context, closes.id);
    const below = markAt(context, centre, underside, -1);
    const outline = shaft.ring.map((p) => inHolder(holder, p));
    const placement: ShaftPlacement = {
      ...common(
        context,
        "shaft",
        shaft.shaft.kind,
        shaft.shaft.id,
        holderFrame(holder),
        {},
        boxOf3(
          outline.flatMap((p): Vec3[] => [
            [p[0], p[1], heightIn(holder.frame, underside)],
            [p[0], p[1], shaft.shaft.to],
          ]),
        ),
        above,
        below,
      ),
      kind: baseKind(shaft.shaft.kind) as ShaftPlacement["kind"],
      outline,
      top: shaft.shaft.to,
      back: below,
    };
    placements.push(placement);
  }
  const barrier = shaft.shaft.barrier;
  if (barrier === undefined) return placements;
  if (baseKind(barrier.construction) !== "railing") {
    context.unbuilt(
      shaft.shaft.id,
      "a shaft's barrier of a construction other than railing",
    );
    return placements;
  }
  for (const space of cut) {
    const runs = barrierRuns(context, shaft, space, barrier.thickness);
    if (runs.length === 0) continue;
    const toHolder = (p: Point, z: number): Vec3 => {
      const q = inHolder(holder, p);
      return [q[0], q[1], heightIn(holder.frame, z)];
    };
    const placedRuns = runs.map((run) => ({
      foot: run.map((p) => toHolder(p, space.floor)),
      top: run.map((p) => toHolder(p, space.floor + barrier.height)),
    }));
    const side = markOf(context, space.id);
    const placement: RailingPlacement = {
      ...common(
        context,
        "construction",
        barrier.construction,
        shaft.shaft.id,
        holderFrame(holder),
        {},
        boxOf3(
          placedRuns.flatMap((r) => [...r.foot, ...r.top]),
          [barrier.thickness / 2, barrier.thickness / 2, 0],
        ),
        side,
        side,
      ),
      kind: "railing",
      runs: placedRuns,
      thickness: barrier.thickness,
    };
    placements.push(placement);
  }
  return placements;
}

/**
 * The centrelines of a shaft's barrier at one floor: along each part of the shaft's outline that
 * the floor meets, clear of the faces of walls and of the ends of stairs that arrive there, set
 * out from the outline by half the barrier's thickness, and directed with the shaft on the right.
 */
function barrierRuns(
  context: Context,
  shaft: PlanShaft,
  space: PlanSpace,
  thickness: number,
): Point[][] {
  const slice = sliceAt(
    context.bodies.interiors.get(space.id),
    space.floor + 1e-4,
  );
  if (slice === undefined) return [];
  const floor = outlinePoints(slice.outline, context.lod);
  const ring =
    ringArea(shaft.ring) > 0 ? shaft.ring : [...shaft.ring].reverse();
  const ends = stairEnds(context, space.floor);
  const n = ring.length;
  // Each edge of the shaft's outline, as the ranges along it where the barrier stands.
  const kept: [number, number][][] = ring.map((a, i) => {
    const b = ring[(i + 1) % n] as Point;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const dir: Point = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const outward: Point = [dir[1], -dir[0]];
    const arrivals = ends.flatMap((end) => arrivalOn(end, a, b) ?? []);
    const meetsAt = (t: number) => {
      const on = add(a, scale(dir, t));
      // The barrier stands where the floor is under the whole of its thickness, so that it keeps
      // clear of a wall's face that the outline runs close to.
      return (
        inRing(on, floor) &&
        !boundaryStations(on, outward, [floor]).some(
          (at) => at > SNAP && at <= thickness,
        ) &&
        distanceToRing(on, floor) > 1e-6 &&
        !arrivals.some((isAcross) => isAcross(on))
      );
    };
    // Where the barrier starts or stops between two samples, found by halving the interval.
    const change = (from: number, to: number) => {
      const was = meetsAt(from);
      let [lo, hi] = [from, to];
      for (let k = 0; k < 40; k++) {
        const middle = (lo + hi) / 2;
        if (meetsAt(middle) === was) lo = middle;
        else hi = middle;
      }
      return (lo + hi) / 2;
    };
    const steps = Math.max(2, Math.ceil(length / 0.05));
    const ranges: [number, number][] = [];
    let open: number | undefined;
    let previous = 0;
    for (let k = 0; k <= steps; k++) {
      const t = (length * k) / steps;
      const meets = meetsAt(t);
      if (meets && open === undefined) open = k === 0 ? 0 : change(previous, t);
      if (!meets && open !== undefined) {
        ranges.push([open, change(previous, t)]);
        open = undefined;
      }
      previous = t;
    }
    if (open !== undefined) ranges.push([open, length]);
    return ranges.filter(([s, e]) => e - s > 1e-6);
  });
  // Chains of whole or partial edges, joined where one runs to the end of its edge and the next
  // starts at the start of the next edge.
  const lengthOf = (i: number) => {
    const a = ring[i] as Point;
    const b = ring[(i + 1) % n] as Point;
    return Math.hypot(b[0] - a[0], b[1] - a[1]);
  };
  const pointAt = (i: number, t: number): Point => {
    const a = ring[i] as Point;
    const b = ring[(i + 1) % n] as Point;
    return add(a, scale(sub(b, a), t / lengthOf(i)));
  };
  const half = thickness / 2;
  const whole = kept.every(
    (ranges, i) =>
      ranges.length === 1 &&
      (ranges[0] as [number, number])[0] <= 1e-6 &&
      Math.abs((ranges[0] as [number, number])[1] - lengthOf(i)) <= 1e-6,
  );
  if (whole) {
    // The barrier closes round the shaft: one run that ends where it starts.
    const run = offsetPath(ring, half, true).reverse();
    return [[...run, run[0] as Point]];
  }
  interface Part {
    i: number;
    from: number;
    to: number;
  }
  const parts: Part[] = kept.flatMap((ranges, i) =>
    ranges.map(([from, to]) => ({ i, from, to })),
  );
  const next = (part: Part) =>
    Math.abs(part.to - lengthOf(part.i)) > 1e-6
      ? undefined
      : parts.find((o) => o.i === (part.i + 1) % n && o.from <= 1e-6);
  const followed = new Set(
    parts.map(next).filter((o): o is Part => o !== undefined),
  );
  const runs: Point[][] = [];
  for (const first of parts) {
    if (followed.has(first)) continue;
    const points: Point[] = [pointAt(first.i, first.from)];
    for (
      let part: Part | undefined = first;
      part !== undefined;
      part = next(part)
    ) {
      points.push(pointAt(part.i, part.to));
    }
    // Two stairs that arrive side by side can leave a sliver between them, by rounding.
    const length = points.reduce(
      (sum, p, i) => sum + distance(p, points[i - 1] ?? p),
      0,
    );
    if (length <= TOLERANCE) continue;
    // Offset outward, then reversed so that the shaft is on the right.
    runs.push(offsetPath(points, half, false).reverse());
  }
  return runs;
}

/** A path moved to the right of its direction by `d`, mitred at each turn, and closed if `closed`. */
function offsetPath(points: Point[], d: number, closed: boolean): Point[] {
  const n = points.length;
  const rightOf = (v: Point): Point => [v[1], -v[0]];
  return points.map((p, i) => {
    const previous = i > 0 ? points[i - 1] : closed ? points[n - 1] : undefined;
    const following =
      i < n - 1 ? points[i + 1] : closed ? points[0] : undefined;
    const before =
      previous === undefined ? undefined : normalise(sub(p, previous));
    const after =
      following === undefined ? undefined : normalise(sub(following, p));
    if (before === undefined) return add(p, scale(rightOf(after as Point), d));
    if (after === undefined) return add(p, scale(rightOf(before), d));
    const bisector = normalise(add(rightOf(before), rightOf(after)));
    const cos = dot(bisector, rightOf(after));
    return add(p, scale(bisector, d / Math.max(cos, 1e-6)));
  });
}

/**
 * Where stairs arrive at a height, in the plot's frame: the line across the end of each flight or
 * ladder, square to its path there, and the part of each newel's exit that its treads reach.
 */
function stairEnds(context: Context, z: number): Edge[] {
  return allHolders(context.model).flatMap((holder) =>
    [...holder.stairs.values()].flatMap((stair) =>
      stair.serves.flatMap((height, i) =>
        near(heightOut(holder.frame, height), z)
          ? stairEnd(stair, i).map((edge) => edgeToPlot(holder.frame, edge))
          : [],
      ),
    ),
  );
}

/**
 * Where a stair arrives at the height it serves at `index`, in its holder's frame. A newel's treads
 * start at the middle of its lowest exit and end at the middle of its highest, with the open well
 * beyond, so at each of those it arrives only over the half of the exit that has treads.
 */
function stairEnd(stair: Stair, index: number): Edge[] {
  const end =
    "exits" in stair
      ? exitOf(
          stair,
          index,
          index === 0 ? 0 : HALF_EXIT,
          index === stair.exits.length - 1 ? 0 : HALF_EXIT,
        )
      : flightEnd(stair, index);
  return end === undefined ? [] : [end];
}

/**
 * The limits of a stair's end on a shaft's edge from `a` to `b`, as whether a point on the edge lies
 * between them: the length that the two share, or, where the end is an arc and the edge a chord of
 * its circle, the arc's sweep. `undefined` where the end doesn't lie along the edge.
 */
function arrivalOn(
  end: Edge,
  a: Point,
  b: Point,
): ((p: Point) => boolean) | undefined {
  if (end.shape === "arc") {
    if (![a, b].every((p) => near(distance(p, end.centre), end.radius)))
      return undefined;
    return (p) => {
      const [x, y] = sub(p, end.centre);
      return withinSweep(end, Math.atan2(y, x));
    };
  }
  const edge = segment(a, b);
  const shared = sharedLength(end, edge)?.map((p) => distanceAlong(edge, p));
  if (shared === undefined) return undefined;
  const from = Math.min(...shared) - 1e-6;
  const to = Math.max(...shared) + 1e-6;
  return (p) => {
    const at = distanceAlong(edge, p);
    return at >= from && at <= to;
  };
}
