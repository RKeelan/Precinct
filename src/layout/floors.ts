/**
 * The horizontal parts of the shell: floors with their areas and risers, flat ceilings, the cuts
 * a shaft makes through floor slabs and the ground, the undersides and edges of slabs that overhang,
 * and the ground. The undersides of masses that stand through a roof are here too, though they slope.
 */

import { writeBare } from "./uprights.ts";
import type { ShellPart, Side, Vec3 } from "../look.ts";
import { topAt } from "../bodies/interiors.ts";
import { sliceAt, topOf } from "../bodies/layout.ts";
import { across } from "../bodies/spots.ts";
import { type Edge, stationAt } from "../model/edges.ts";
import { lowest } from "../walls/profiles.ts";
import { edgeToPlot, heightOut } from "../model/frames.ts";
import { distanceAlong, distanceTo, overlap } from "../model/region.ts";
import type { Area, Id, Shaft } from "../model/types.ts";
import { allHolders } from "../model/queries.ts";
import {
  cross,
  add,
  distance,
  dot,
  left,
  normalise,
  type Point,
  right,
  scale,
  sub,
} from "../model/vector.ts";
import { type Box, boxesMeet, boxOfPoints, pointBox } from "../walls/box.ts";
import { type Extent, finderOf } from "../walls/extent-index.ts";
import {
  cutsMass,
  hasFloor,
  type PlanSpace,
  shaftCuts,
} from "../walls/plan.ts";
import { unsupportedUnderside } from "../walls/slabs.ts";
import { covers, type Plane, planeHeight } from "../walls/roofs.ts";
import {
  pointBeside,
  adjoiningCells,
  arrange,
  boundaryStations,
  inFace,
  inRing,
  isSliverThroughout,
  type Ring,
  type RegionSample,
  type Face,
  ringArea,
  ringSegments,
} from "./arrangement.ts";
import {
  besideVault,
  ceilingSlice,
  beyondVertical,
  type Context,
  displacesGround,
  floorOnGround,
  groundAt,
  clearOfGround,
  displacingRings,
  floorAt,
  holdsAt,
  roomBeneath,
  markOf,
  massAt,
  massHolds,
  solidAt,
  slabBearing,
  slabSupportRings,
  partsNear,
  piecesOf,
  pointInRegionBeside,
  spacesNear,
  markBeyondBoundary,
  heightBeside,
  spacesAt,
  clearedSolidAt,
  onSegment,
} from "./context.ts";
import { outlinePoints } from "./facet.ts";
import { bends } from "./openness.ts";
import { byPlan, type Owner, type Shell, type Uprights } from "./shell.ts";
import { mappingFor } from "./walls.ts";

/** A shaft in the plot's frame and z. */
export interface PlanShaft {
  shaft: Shaft;
  ring: Ring;
  from: number;
  to: number;
}

/** Every shaft, in the plot's frame and z. */
export function planShafts(context: Context): PlanShaft[] {
  return allHolders(context.model).flatMap((holder) =>
    [...holder.shafts.values()].map((shaft) => ({
      shaft,
      ring: outlinePoints(
        shaft.outline.edges.map((e) => edgeToPlot(holder.frame, e)),
        context.lod,
      ),
      from: heightOut(holder.frame, shaft.from),
      to: heightOut(holder.frame, shaft.to),
    })),
  );
}

/** Whether a shaft cuts the floor of a space: its floor lies above the shaft's foot and no higher than its head. */
export function cutsFloor(shaft: PlanShaft, space: PlanSpace): boolean {
  if (space.ofPlot) return false;
  if (!shaftCuts(shaft, space.floor)) return false;
  return (
    shaft.ring.some((p) => inRing(p, outlinePoints(space.outline, "full"))) ||
    overlap(space.outline, ringEdges(shaft.ring))
  );
}

function ringEdges(ring: Ring) {
  return ring.map((p, i) => {
    const q = ring[(i + 1) % ring.length] as Point;
    return {
      shape: "segment" as const,
      start: p,
      end: q,
      length: Math.hypot(q[0] - p[0], q[1] - p[1]),
    };
  });
}

/** The surface of a space's floor: its own, or the default of its holder. */
export function surfaceOf(space: PlanSpace): string {
  return space.space.surface ?? space.holder.defaults.surface;
}

/** Writes faces of a plan region at a height. */
function writeFlat(
  shell: Shell,
  owner: Owner,
  triangles: [Point, Point, Point][],
  z: number | Plane,
  up: boolean,
): void {
  const height = (p: Point) => (typeof z === "number" ? z : planeHeight(z, p));
  const [x, y] = typeof z === "number" ? [0, 0] : z.gradient;
  shell.triangles(
    owner,
    triangles.map(
      (t) =>
        [
          [...t[0], height(t[0])],
          [...t[1], height(t[1])],
          [...t[2], height(t[2])],
        ] as [Vec3, Vec3, Vec3],
    ),
    up ? [-x, -y, 1] : [x, y, -1],
    byPlan,
  );
}

/** Writes a vertical face from `a` to `b` between two heights, facing along `normal`. */
function writeUpright(
  shell: Shell,
  owner: Owner,
  a: Point,
  b: Point,
  low: number | Plane,
  high: number | Plane,
  normal: Point,
): void {
  const height = (z: number | Plane, p: Point) =>
    typeof z === "number" ? z : planeHeight(z, p);
  const al = height(low, a);
  const bl = height(low, b);
  const ah = Math.max(al, height(high, a));
  const bh = Math.max(bl, height(high, b));
  if (Math.max(ah - al, bh - bl) <= 1e-9) return;
  const n: Vec3 = [normal[0], normal[1], 0];
  shell.polygon(
    owner,
    [
      [...a, al],
      [...b, bl],
      [...b, bh],
      [...a, ah],
    ],
    n,
    mappingFor(n),
  );
}

/** An area of a space in the plot's frame and z. */
interface PlanArea {
  area: Area;
  ring: Ring;
  floor: number;
  size: number;
}

function areasOf(space: PlanSpace, lod: Context["lod"]): PlanArea[] {
  return [...space.space.areas.values()].map((area) => {
    const ring = outlinePoints(
      area.outline.edges.map((e) => edgeToPlot(space.holder.frame, e)),
      lod,
    );
    return {
      area,
      ring,
      floor: area.floor + space.datum,
      size: Math.abs(ringArea(ring)),
    };
  });
}

/** The smallest area that holds a point, if any. */
function areaAt(
  areas: PlanArea[],
  p: Point,
  except?: PlanArea,
): PlanArea | undefined {
  let best: PlanArea | undefined;
  for (const a of areas) {
    if (a === except || !inRing(p, a.ring)) continue;
    if (best === undefined || a.size < best.size) best = a;
  }
  return best;
}

/** The area whose floor is that of a space at a point, if any. */
export function areaOver(
  context: Context,
  space: PlanSpace,
  p: Point,
): Area | undefined {
  return areaAt(areasOf(space, context.lod), p)?.area;
}

/** What the faces of a floor outside its areas belong to: the space's floor, or the ground. */
interface FloorBase {
  surface: string;
  feature: string;
  part: ShellPart;
}

/** A level patch of a space's finished floor, in the plot's frame. */
export type FloorRegion = Pick<Face, "outer" | "holes" | "sample"> & {
  space: string;
  /** The feature that supplies this patch's geometry. */
  feature: string;
  height: number;
  /** The patch is drawn as part of the plot's shared ground. */
  onGround: boolean;
};
export type VisitFloor = (region: FloorRegion) => void;

/**
 * Writes a floor over a region: the floor outside the areas, each area's floor, and the faces round
 * each area where it stands above or below what surrounds it. `keep` says which faces of the
 * arrangement are in the region.
 */
function writeFloor(
  context: Context,
  shell: Shell,
  space: PlanSpace,
  rings: Ring[],
  keep: (p: Point) => boolean,
  visit: VisitFloor | undefined,
  base: FloorBase = {
    surface: surfaceOf(space),
    feature: space.id,
    part: "floor",
  },
): void {
  const areas = areasOf(space, context.lod);
  const side = markOf(context, space.id);
  const heights = [space.floor, ...areas.map((area) => area.floor)];
  const masses = context.bodies.plan.masses.filter((mass) =>
    heights.some((z) => mass.bottom <= z && z < mass.top),
  );
  const boundaries = [
    ...rings,
    ...areas.map((a) => a.ring),
    ...masses.map((mass) => outlinePoints(mass.outline, context.lod)),
  ];
  const segments = ringSegments(boundaries);
  const vertices: Point[] = [];
  for (const face of arrange(segments)) {
    vertices.push(...face.outer, ...face.holes.flat());
    if (!keep(face.sample)) continue;
    const area = areaAt(areas, face.sample);
    const height = area?.floor ?? space.floor;
    if (
      massAt(
        context,
        face.sample,
        heightBeside(context, face.sample, height, 1),
      )
    )
      continue;
    const feature = area?.area.id ?? base.feature;
    visit?.({
      space: space.id,
      feature,
      height,
      onGround: area === undefined && base.part === "ground",
      outer: face.outer,
      holes: face.holes,
      sample: face.sample,
    });
    writeFlat(
      shell,
      {
        buffer: `surface:${area?.area.surface ?? base.surface}`,
        feature,
        part: area === undefined ? base.part : "floor",
        side,
      },
      face.triangles,
      height,
      true,
    );
  }
  // The side of a mass can lie in the plane of an area's side.
  const made = shell.uprights();
  for (const area of areas) {
    const n = area.ring.length;
    for (let i = 0; i < n; i++) {
      const a = area.ring[i] as Point;
      const b = area.ring[(i + 1) % n] as Point;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length <= 1e-9) continue;
      const along: Point = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
      const unit: Point = [along[1], -along[0]];
      // The side divides where the arrangement does, and stands only where the region is kept on
      // both of its faces.
      const stops = [0, length];
      for (const v of vertices) {
        const t = dot(sub(v, a), along);
        if (t <= 1e-9 || t >= length - 1e-9) continue;
        const off = Math.abs(dot(sub(v, a), unit));
        if (off <= 1e-7) stops.push(t);
      }
      stops.sort((x, y) => x - y);
      for (let k = 0; k + 1 < stops.length; k++) {
        const t0 = stops[k] as number;
        const t1 = stops[k + 1] as number;
        if (t1 - t0 <= 1e-9) continue;
        const middle = add(a, scale(along, (t0 + t1) / 2));
        const out = pointBeside(middle, unit, boundaries);
        const inside = pointBeside(middle, scale(unit, -1), boundaries);
        if (!keep(out) || !keep(inside)) continue;
        const around = areaAt(areas, out, area);
        const outer = around?.floor ?? space.floor;
        if (Math.abs(outer - area.floor) <= 1e-9) continue;
        const higher = area.floor > outer;
        const surface = higher
          ? (area.area.surface ?? base.surface)
          : (around?.area.surface ?? base.surface);
        const normal: Point = higher ? unit : [-unit[0], -unit[1]];
        const [low, high] = higher ? [outer, area.floor] : [area.floor, outer];
        writeBare(
          shell,
          made,
          {
            buffer: `surface:${surface}`,
            feature: area.area.id,
            part: "area",
            side,
          },
          [add(a, scale(along, t0)), add(a, scale(along, t1))],
          normal,
          [
            [0, low],
            [t1 - t0, low],
            [t1 - t0, high],
            [0, high],
          ],
          mappingFor([...normal, 0]),
        );
      }
    }
  }
}

/**
 * The sides of the areas sunk in a floor slab that is clear of the ground, under the walls round the
 * room, up to the feet of the walls' own faces in `made`. `makeGroundSides` makes the sides of those
 * that stand in the earth.
 */
function makeSidesUnderWalls(
  context: Context,
  shell: Shell,
  made: Uprights,
  space: PlanSpace,
  clear: Ring,
): void {
  const areas = areasOf(space, context.lod);
  const { plan } = context.bodies;
  const box = boxOfRing(clear);
  const [x0, y0, x1, y1] = box;
  const near: Box = { min: [x0, y0], max: [x1, y1] };
  const masonry = [
    ...partsNear(context, piecesOf(context.bodies), near),
    ...partsNear(context, plan.masses, near),
  ]
    .map(({ outline }) => outlinePoints(outline, context.lod))
    .filter((ring) => boxesOverlap(box, boxOfRing(ring)));
  const boundaries = [clear, ...areas.map(({ ring }) => ring), ...masonry];
  const cells = arrange(ringSegments(boundaries));
  for (const cell of cells) {
    const area = areaAt(areas, cell.sample);
    if (
      area === undefined ||
      area.floor >= space.floor - 1e-6 ||
      !inRing(cell.sample, clear)
    )
      continue;
    // Masonry over the area hides what is behind it.
    const top = Math.min(
      space.floor,
      ...solidAt(context, cell.sample)
        .filter(([, high]) => high > area.floor + 1e-6)
        .map(([low]) => low),
    );
    if (top <= area.floor + 1e-6) continue;
    for (const ring of [cell.outer, ...cell.holes])
      for (const [i, a] of ring.entries()) {
        const b = ring[(i + 1) % ring.length] as Point;
        const length = distance(a, b);
        if (length <= 1e-9) continue;
        const inward = scale(right(sub(b, a)), -1 / length);
        const beside = pointInRegionBeside(
          context,
          scale(add(a, b), 0.5),
          scale(inward, -1),
          space.floor,
        );
        if (inRing(beside, clear)) continue;
        const underWall = solidAt(context, beside).some(
          ([base, top]) =>
            base <= space.floor + 1e-6 && space.floor + 1e-6 < top,
        );
        if (!underWall) continue;
        writeBare(
          shell,
          made,
          {
            buffer: `surface:${surfaceOf(space)}`,
            feature: area.area.id,
            part: "area",
            side: markOf(context, space.id),
          },
          [a, b],
          inward,
          [
            [0, area.floor],
            [length, area.floor],
            [length, top],
            [0, top],
          ],
          mappingFor([...inward, 0]),
        );
      }
  }
}

type ExposedCeiling = [owner: Owner, face: Face, top: number];

/** Draw the tops exposed by wall openings once all floors, thresholds and ground are in place. */
export function makeCeilingTops(shell: Shell, exposed: ExposedCeiling[]): void {
  const byHeight = new Map<number, Ring[]>();
  for (const [owner, face, top] of exposed) {
    const surfaces = byHeight.get(top) ?? shell.upwardAt(top);
    byHeight.set(top, surfaces);
    const box = boxOfRing(face.outer);
    const covering = surfaces.filter((ring) =>
      boxesOverlap(box, boxOfRing(ring)),
    );
    const triangles =
      covering.length === 0
        ? face.triangles
        : arrange(ringSegments([face.outer, ...face.holes, ...covering]))
            .filter(
              ({ sample }) =>
                inFace(sample, face) &&
                !covering.some((ring) => inRing(sample, ring)),
            )
            .flatMap((cell) => cell.triangles);
    if (triangles.length > 0) writeFlat(shell, owner, triangles, top, true);
  }
}

/** Makes the floors, flat ceilings, risers, shaft cuts and slab undersides of the buildings' spaces. */
export function makeFloors(
  context: Context,
  shell: Shell,
  shafts: PlanShaft[],
  visit?: VisitFloor,
  tops?: { spaces: ReadonlySet<Id>; part: "ceiling" | "cap" },
): ExposedCeiling[] {
  const { plan } = context.bodies;
  const undersides: [PlanSpace, PlanShaft[], number][] = [];
  const decks: [PlanSpace, Ring][] = [];
  const exposed: ExposedCeiling[] = [];
  for (const space of plan.spaces) {
    if (space.ofPlot) continue;
    const interior = context.bodies.interiors.get(space.id);
    const side = markOf(context, space.id);
    const cutting = shafts.filter((s) => cutsFloor(s, space));
    const floorSlice = sliceAt(interior, space.floor + 1e-4);
    if (floorSlice !== undefined && hasFloor(space)) {
      const ring = outlinePoints(floorSlice.outline, context.lod);
      writeFloor(
        context,
        shell,
        space,
        [ring, ...cutting.map((s) => s.ring)],
        (p) => inRing(p, ring) && !cutting.some((s) => inRing(p, s.ring)),
        visit,
      );
      if (clearOfGround(context, space)) decks.push([space, ring]);
    }
    const { ceiling } = space.space;
    const flat = typeof ceiling === "object" && !ceiling.vault;
    const upper = tops?.spaces.has(space.id) ? tops.part : undefined;
    if ((flat || upper !== undefined) && space.ceilingTop !== undefined) {
      const top = space.ceilingTop;
      const slice = ceilingSlice(context, space);
      if (slice !== undefined) {
        const ring = outlinePoints(slice.outline, context.lod);
        const through = shafts.filter(
          (s) =>
            s.from < top - 1e-6 &&
            s.to > top + 1e-6 &&
            s.ring.some((p) => inRing(p, ring)),
        );
        for (const face of arrange(
          ringSegments([
            ring,
            ...through.map((s) => s.ring),
            ...plan.masses
              .filter((mass) => mass.bottom < top && top <= mass.top)
              .map((mass) => outlinePoints(mass.outline, context.lod)),
          ]),
        )) {
          if (!inRing(face.sample, ring)) continue;
          if (through.some((s) => inRing(face.sample, s.ring))) continue;
          if (
            massAt(
              context,
              face.sample,
              heightBeside(context, face.sample, top, -1),
            )
          )
            continue;
          const owner = { buffer: "ceiling", feature: space.id, side };
          if (flat)
            writeFlat(
              shell,
              { ...owner, part: "ceiling" },
              face.triangles,
              top,
              false,
            );
          if (upper !== undefined) {
            const above: Owner = { ...owner, part: upper, side: "outside" };
            if (upper === "ceiling") exposed.push([above, face, top]);
            else writeFlat(shell, above, face.triangles, top, true);
          }
        }
      }
    }
    const underside = context.undersides.get(space.id) ?? space.floor;
    // `makeGround` cuts the shafts through a floor that the ground carries.
    for (const shaft of hasFloor(space) ? cutting : []) {
      const centre = shaft.ring.reduce<Point>(
        (sum, p) => [
          sum[0] + p[0] / shaft.ring.length,
          sum[1] + p[1] / shaft.ring.length,
        ],
        [0, 0],
      );
      const below = beyondVertical(context, centre, underside, -1);
      const outside =
        side === "outside" ||
        (below.is === "space" ? below.side === "outside" : below.is === "air");
      const n = shaft.ring.length;
      const anticlockwise = ringArea(shaft.ring) > 0;
      for (let i = 0; i < n; i++) {
        const a = shaft.ring[i] as Point;
        const b = shaft.ring[(i + 1) % n] as Point;
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (length <= 1e-9) continue;
        // Into the shaft: to the left of each edge of an anticlockwise outline.
        const inward: Point = anticlockwise
          ? [-(b[1] - a[1]) / length, (b[0] - a[0]) / length]
          : [(b[1] - a[1]) / length, -(b[0] - a[0]) / length];
        writeUpright(
          shell,
          {
            buffer: "ceiling",
            feature: shaft.shaft.id,
            part: "cut",
            side: outside ? "outside" : "inside",
          },
          a,
          b,
          underside,
          space.floor,
          inward,
        );
      }
    }
    if (hasFloor(space)) {
      undersides.push([space, cutting, underside]);
    }
  }
  if (decks.some(([space]) => space.space.areas.size > 0)) {
    const walls = shell.uprights();
    for (const deck of decks)
      makeSidesUnderWalls(context, shell, walls, ...deck);
  }
  makeRisers(context, shell);
  // A riser stands for the edge of the slab behind it.
  const made = shell.uprights();
  for (const slab of undersides) makeUnderside(context, shell, made, ...slab);
  return exposed;
}

/** The distances along a segment, from `a` in direction `along`, at which a ring meets it. */
function crossings(
  a: Point,
  along: Point,
  length: number,
  ring: Ring,
): number[] {
  return boundaryStations(a, along, [ring]).filter(
    (t) => t > 1e-9 && t < length - 1e-9,
  );
}

/**
 * The underside of a space's floor slab and the edge of the slab, where the open air or a space that
 * does not close it lies beneath, as under a jettied storey. Where a wall's body stands through the
 * slab, the wall's foot closes it instead.
 */
function makeUnderside(
  context: Context,
  shell: Shell,
  made: Uprights,
  space: PlanSpace,
  cutting: PlanShaft[],
  underside: number,
): void {
  const { lod } = context;
  const { plan } = context.bodies;
  const lowest = Math.min(underside, unsupportedUnderside(space));
  if (!(space.floor - lowest > 1e-6)) return;
  const ring = outlinePoints(space.outline, lod);
  const box = boxOfRing(ring);
  const [x0, y0, x1, y1] = box;
  const around: Box = { min: [x0, y0], max: [x1, y1] };
  const near: Extent = { ...around, low: lowest - 0.02, high: space.floor };
  const meets = (other: Ring) => boxesOverlap(box, boxOfRing(other));
  const rings: Ring[] = [
    ring,
    ...cutting.map((s) => s.ring),
    ...slabSupportRings(context, space, around).filter(meets),
  ];
  // The areas that are sunk through the slab, or into the part of it that is deeper than the rest.
  const highest = Math.max(underside, unsupportedUnderside(space));
  const sunken = areasOf(space, lod).filter(
    ({ floor }) => floor < highest - 1e-6,
  );
  if (sunken.length > 0) {
    rings.push(...sunken.map(({ ring }) => ring));
    const clear = sliceAt(
      context.bodies.interiors.get(space.id),
      space.floor + 1e-4,
    );
    if (clear !== undefined) rings.push(outlinePoints(clear.outline, lod));
  }
  for (const other of spacesNear(context, around)) {
    if (other === space) continue;
    const r = outlinePoints(other.outline, lod);
    if (!meets(r)) continue;
    rings.push(r);
    if (typeof other.space.ceiling !== "object" || !other.space.ceiling.vault)
      continue;
    const vault = ceilingSlice(context, other);
    if (vault !== undefined) rings.push(outlinePoints(vault.outline, lod));
  }
  // An area that sinks into the ground through the slab has outer sides down to the ground round it.
  const sinks = highest > 1e-6 && sunken.some(({ floor }) => floor <= 1e-6);
  if (sinks) {
    for (const other of plan.spaces)
      if (other === space || other.ofPlot || !hasFloor(other))
        rings.push(
          ...areasOf(other, lod)
            .map(({ ring }) => ring)
            .filter(meets),
        );
  }
  const spans = (base: number, top: number) =>
    base < space.floor - 1e-6 && top > lowest - 0.02;
  for (const piece of partsNear(context, piecesOf(context.bodies), near)) {
    if (!spans(piece.base, piece.top)) continue;
    const r = outlinePoints(piece.outline, lod);
    if (meets(r)) rings.push(r);
  }
  for (const fill of partsNear(context, context.bodies.fills, near)) {
    if (!spans(fill.base, fill.top ?? Number.POSITIVE_INFINITY)) continue;
    const r = outlinePoints(fill.outline, lod);
    if (meets(r)) rings.push(r);
  }
  for (const mass of plan.masses) {
    if (!spans(mass.bottom, mass.top)) continue;
    const r = outlinePoints(mass.outline, lod);
    if (meets(r)) rings.push(r);
  }
  const bearingAt = (p: RegionSample) => slabBearing(context, space, p);
  /**
   * Which side of the underside shows and whether the slab can have an exposed edge.
   * A support that ends at the underside hides that face but leaves the edge above it.
   */
  const seenBelow = (
    p: RegionSample,
    underside: number,
  ): { edge?: "open" | "supported"; seen?: Side } => {
    const below = beyondVertical(context, p, underside, -1);
    let open: Side | undefined;
    if (below.is === "air") open = "outside";
    else if (below.is === "space") {
      const { ceilingTop } = below.space;
      const closes = ceilingTop !== undefined && ceilingTop >= underside - 1e-6;
      if (!closes) open = below.side;
    }
    const seen = open ?? besideVault(context, p, underside, below);
    // A slab at or below ground level has its sides made with the earth.
    if (seen === undefined && underside <= 1e-6) return {};
    const solids = solidAt(context, p);
    const supported =
      underside > 1e-6 &&
      solids.some(([, top]) => Math.abs(top - underside) <= 1e-6);
    if (seen === undefined && !supported) return {};
    // A wall or a mass that stands on the underside, or through it, has a foot of its own.
    const inSlab = heightBeside(context, p, underside, 1);
    return solids.some(([a, b]) => a <= inSlab && inSlab <= b)
      ? {}
      : {
          edge:
            open !== undefined ? "open" : supported ? "supported" : undefined,
          seen,
        };
  };
  /** The ground beside an area. There is none beneath the rest of a floor that takes its place. */
  const groundBeside = (p: Point) =>
    displacesGround(context, p) ? -Infinity : groundAt(context, p);
  /** The slab of another space beside this one. */
  const deckAt = (middle: Point, out: Point) => {
    const p = pointBeside(middle, out, rings) as RegionSample;
    const other = spacesNear(context, pointBox(p)).find(
      (s) =>
        s !== space &&
        !s.ofPlot &&
        hasFloor(s) &&
        holdsAt(context, s.outline, p),
    );
    return (
      other && {
        underside: slabBearing(context, other, p),
        floor: floorAt(context, other, p),
      }
    );
  };
  const cells = arrange(ringSegments(rings));
  const adjoining = adjoiningCells(cells);
  for (const face of cells) {
    if (
      !inRing(face.sample, ring) ||
      cutting.some((s) => inRing(face.sample, s.ring))
    )
      continue;
    const bearing = bearingAt(face.sample);
    const underside =
      typeof bearing === "number" ? bearing : planeHeight(bearing, face.sample);
    if (space.floor - underside <= 1e-6) continue;
    // An area sunk through the slab and into the ground has a floor and sides of its own. Over one
    // that ends in the open air, the slab keeps its underside.
    const surface = floorAt(context, space, face.sample);
    const inSlab = surface > underside + 1e-6;
    const through =
      !inSlab &&
      beyondVertical(context, face.sample, surface, -1).is === "hidden";
    const inGround = surface <= 1e-6;
    const sunk = !inSlab && underside > 1e-6 && inGround;
    const { edge, seen } = through ? {} : seenBelow(face.sample, underside);
    if (seen !== undefined)
      writeFlat(
        shell,
        { buffer: "ceiling", feature: space.id, part: "slab", side: seen },
        face.triangles,
        bearing,
        false,
      );
    // The edge of the slab, wherever the face's boundary meets what the slab does not hide.
    for (const boundary of [face.outer, ...face.holes]) {
      const n = boundary.length;
      for (let i = 0; i < n; i++) {
        const a = boundary[i] as Point;
        const b = boundary[(i + 1) % n] as Point;
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (length <= 1e-9) continue;
        // The cell lies to the left of both its outer ring and its holes.
        const out = scale(right(sub(b, a)), 1 / length);
        const middle = scale(add(a, b), 0.5);
        const next = adjoining(a, b);
        const beside =
          next !== undefined &&
          inRing(next.sample, ring) &&
          !cutting.some((s) => inRing(next.sample, s.ring));
        // Across an open edge, the slab of another deck is over the outer side of a sunken area.
        const past = sunk && !beside ? deckAt(middle, out) : undefined;
        if (!beside && (sunk ? past === undefined : !edge)) continue;
        if (through && !sunk) continue;
        if (!beside && !sunk && edge === "supported") {
          writeSupportedEdge(
            context,
            shell,
            made,
            space,
            a,
            b,
            out,
            underside,
            rings,
          );
          continue;
        }
        const upper = beside
          ? bearingAt(next.sample)
          : (past?.underside ?? space.floor);
        // Beside or beneath an area sunk into the slab, the edge stops at the area's floor.
        const limit = beside
          ? Math.min(
              floorAt(context, space, next.sample),
              inSlab && !inGround ? surface : Infinity,
            )
          : (past?.floor ?? Infinity);
        const foot = sunk
          ? Math.max(groundBeside(pointBeside(middle, out, rings)), surface)
          : bearing;
        const bottom =
          typeof foot === "number" ? foot : planeHeight(foot, middle);
        const top = Math.min(
          typeof upper === "number" ? upper : planeHeight(upper, middle),
          limit,
        );
        if (top - bottom <= 1e-6) continue;
        // Above the ground, what lies beside a sunken area decides whether its outer side shows.
        const from = inGround && top > 1e-6 ? Math.max(bottom, 0) : bottom;
        const z = (from + top) / 2;
        const mark = markBeyondBoundary(context, middle, out, z, middle, rings);
        if (mark === undefined) continue;
        const ends = (height: number | Plane): [number, number] =>
          typeof height === "number"
            ? [height, height]
            : [planeHeight(height, a), planeHeight(height, b)];
        const low = ends(foot);
        const high = ends(upper).map((z) => Math.min(z, limit)) as [
          number,
          number,
        ];
        writeBare(
          shell,
          made,
          { buffer: "ceiling", feature: space.id, part: "slab", side: mark },
          [a, b],
          out,
          [
            [0, low[0]],
            [length, low[1]],
            [length, Math.max(low[1], high[1])],
            [0, Math.max(low[0], high[0])],
          ],
          mappingFor([...out, 0]),
        );
      }
    }
  }
}

/** The exposed parts of a slab edge above a wall or a pier, up to the local floor. */
function writeSupportedEdge(
  context: Context,
  shell: Shell,
  made: Uprights,
  space: PlanSpace,
  a: Point,
  b: Point,
  out: Point,
  bottom: number,
  rings: Ring[],
): void {
  const length = distance(a, b);
  const along = scale(sub(b, a), 1 / length);
  // A neighbouring slab changes depth at its supports, even at heights
  // above the masonry. Keep the samples beside the edge on the near side
  // of those outlines at every height.
  const boundaries = [...rings];
  const stops = [0, length];
  for (const other of spacesNear(context, boxOfPoints([a, b]))) {
    if (other !== space && !other.ofPlot && hasFloor(other)) {
      for (const ring of slabSupportRings(context, other, other.box)) {
        boundaries.push(ring);
        stops.push(...crossings(a, along, length, ring));
      }
    }
    for (const { ring } of areasOf(other, context.lod))
      stops.push(...crossings(a, along, length, ring));
  }
  stops.sort((l, r) => l - r);
  for (let i = 1; i < stops.length; i++) {
    const from = stops[i - 1] as number;
    const to = stops[i] as number;
    if (to - from <= 1e-6) continue;
    const p = add(a, scale(along, (from + to) / 2));
    const inside = pointInRegionBeside(
      context,
      p,
      scale(out, -1),
      space.floor,
      rings,
    );
    const top = Math.min(space.floor, floorAt(context, space, inside));
    if (top - bottom <= 1e-6) continue;
    // In the edge's vertical plane, divide the slab at the adjacent floor
    // levels and the feet and tops of masonry, which may slope across it.
    const outside = pointInRegionBeside(
      context,
      p,
      out,
      bottom,
      boundaries,
    ) as RegionSample;
    const divisions = ringSegments([
      [
        [from, bottom],
        [to, bottom],
        [to, top],
        [from, top],
      ],
    ]);
    const divide = (left: number, right = left) => {
      if (Math.max(left, right) > bottom && Math.min(left, right) < top)
        divisions.push([
          [from, left],
          [to, right],
        ]);
    };
    const at = (u: number) => add(a, scale(along, u));
    const neighbours = spacesAt(context, outside);
    for (const other of neighbours) {
      divide(floorAt(context, other, outside));
      divide(other.floor);
      if (other.ceilingTop !== undefined) divide(other.ceilingTop);
      if (!other.ofPlot && hasFloor(other)) {
        const base = slabBearing(context, other, outside, neighbours);
        if (typeof base === "number") divide(base);
        else divide(planeHeight(base, at(from)), planeHeight(base, at(to)));
      }
    }
    const heights = (u: number) =>
      clearedSolidAt(context, outside, at(u)).flat();
    const end = heights(to);
    for (const [i, z] of heights(from).entries()) divide(z, end[i]);
    for (const {
      sample: [u, z],
      outer,
    } of arrange(divisions)) {
      if (z <= bottom || z >= top) continue;
      const point = at(u);
      const side = markBeyondBoundary(
        context,
        point,
        out,
        z,
        point,
        boundaries,
        point,
      );
      if (side)
        writeBare(
          shell,
          made,
          { buffer: "ceiling", feature: space.id, part: "slab", side },
          [a, b],
          out,
          outer,
          mappingFor([...out, 0]),
        );
    }
  }
}

/**
 * The undersides of masses over rooms open to the roof. A roof is cut away where a mass stands
 * through it, so the mass closes the room there, along the roof's surface.
 */
export function makeMassUndersides(context: Context, shell: Shell): void {
  const { bodies, cavityPlan: plan, lod } = context;
  const level = (outline: readonly Edge[], top: number) => {
    const ring = outlinePoints(outline, lod);
    return { ring, box: boxOfRing(ring), top };
  };
  for (const space of plan.spaces) {
    if (space.space.ceiling !== "roof") continue;
    const masses = plan.masses.filter((mass) => boxesMeet(mass.box, space.box));
    if (!masses.some((mass) => cutsMass(space, mass))) continue;
    const roofs = plan.roofs.filter((roof) => boxesMeet(roof.box, space.box));
    // An additive mass can hide part of the underside. Divide it at the mass's sides
    // and where the roof crosses its top or bottom before sampling each part.
    const levels = [
      ...masses.flatMap(({ outline, bottom, top }) =>
        [bottom, top].map((z) => level(outline, z)),
      ),
      ...(bodies.interiors.get(space.id)?.slices ?? []).flatMap((slice) =>
        [slice.base, topOf(slice)].map((z) => level(slice.outline, z)),
      ),
    ];
    const cells = arrange([
      ...ringSegments([
        ...levels.map(({ ring }) => ring),
        ...roofs.map(({ outline }) => outlinePoints(outline, lod)),
      ]),
      ...bends(context, roofs, levels),
    ]);
    for (const { sample: p, triangles } of cells) {
      const z = topAt(plan, space, p);
      const plane = roofs
        .filter((roof) => covers(roof, p))
        .flatMap(({ planes = [] }) => planes)
        .find((of) => Math.abs(planeHeight(of, p) - z) <= 1e-6);
      if (plane === undefined) continue;
      const above = heightBeside(context, p, z, 1);
      const mass = massAt(context, p, above);
      if (!mass || !cutsMass(space, mass)) continue;
      // writeLevel draws the foot of a mass that starts at the roof, even
      // where another mass extends through it.
      if (
        masses.some(
          (other) =>
            Math.abs(other.bottom - z) <= 1e-6 &&
            massHolds(context, other, p, above),
        )
      )
        continue;
      const below = roomBeneath(context, p, z);
      if (below?.space.id !== space.id) continue;
      writeFlat(
        shell,
        {
          buffer: `construction:${mass.construction}`,
          feature: mass.id,
          part: "mass",
          side: below.side,
        },
        triangles,
        plane,
        false,
      );
    }
  }
}

export function boxOfRing(ring: Ring): [number, number, number, number] {
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function boxesOverlap(
  a: [number, number, number, number],
  b: [number, number, number, number],
): boolean {
  return (
    a[0] <= b[2] + 1e-6 &&
    b[0] <= a[2] + 1e-6 &&
    a[1] <= b[3] + 1e-6 &&
    b[1] <= a[3] + 1e-6
  );
}

/**
 * The part of a side of an outline that lies along a stretch. A straight side can run on past the
 * end of the stretch, where the rooms on its other side change.
 */
function alongStretch(
  edge: Edge,
  a: Point,
  b: Point,
): [Point, Point] | undefined {
  const on = (p: Point) => distanceTo(edge, p) <= 1e-4;
  if (on(a) && on(b)) return [a, b];
  if (edge.shape !== "segment") return undefined;
  const length = distance(a, b);
  const unit = scale(sub(b, a), 1 / length);
  const ends = [0, edge.length].map((d) => {
    const from = sub(stationAt(edge, d).point, a);
    return { at: dot(from, unit), off: Math.abs(cross(unit, from)) };
  });
  if (ends.some(({ off }) => off > 1e-4)) return undefined;
  const [from, to] = [
    Math.max(0, Math.min(...ends.map(({ at }) => at))),
    Math.min(length, Math.max(...ends.map(({ at }) => at))),
  ];
  return to - from > 1e-4
    ? [add(a, scale(unit, from)), add(a, scale(unit, to))]
    : undefined;
}

/**
 * The riser on each open edge between two floors of the buildings at different heights, where the
 * higher one does not rest on the ground, and the side of each area raised above such a floor on an
 * open edge beside the plot. The edge is divided where the floor areas either side meet
 * it, and each part runs between the floors beside it there.
 */
function makeRisers(context: Context, shell: Shell): void {
  const made = shell.uprights();
  const { plan, walls, interiors } = context.bodies;
  const spaceOf = (id: Id | undefined) =>
    id === undefined ? undefined : plan.spaceById.get(id);
  for (const stretch of walls.stretches) {
    for (const band of stretch.bands) {
      if (band.stands.is !== "open") continue;
      // The ground, at height 0, is beside an edge with a space on one side only.
      const l = spaceOf(band.left);
      const r = spaceOf(band.right);
      const lAreas = l ? areasOf(l, context.lod) : [];
      const rAreas = r ? areasOf(r, context.lod) : [];
      const lFloor = l?.floor ?? 0;
      const rFloor = r?.floor ?? 0;
      if (
        Math.abs(lFloor - rFloor) <= 1e-6 &&
        lAreas.length === 0 &&
        rAreas.length === 0
      ) {
        continue;
      }
      const high = lFloor >= rFloor ? (l ?? r) : (r ?? l);
      if (high === undefined) continue;
      // Where a room on the storey below is beside the edge, a riser stops at the band's foot.
      const base = lowest(band.base);
      const foot = stretch.bands.some(
        (b) =>
          lowest(b.base) < base - 1e-6 &&
          [b.left, b.right].some(
            (id) => id !== undefined && id !== band.left && id !== band.right,
          ),
      )
        ? base
        : -Infinity;
      const slice = sliceAt(interiors.get(high.id), high.floor + 1e-4);
      if (slice === undefined) continue;
      const ring = outlinePoints(slice.outline, context.lod);
      // The floor on one side of the edge at a point on it, `toward` that side: that of an area
      // there, or the space's.
      const floorBeside = (
        space: PlanSpace | undefined,
        areas: PlanArea[],
        toward: Point,
        p: Point,
      ) => {
        if (space === undefined)
          return { floor: 0, area: undefined, surface: "", space };
        const area = areaAt(
          areas,
          pointBeside(
            p,
            toward,
            areas.map((a) => a.ring),
          ),
        );
        return {
          floor: area?.floor ?? space.floor,
          area,
          surface: area?.area.surface ?? surfaceOf(space),
          space,
        };
      };
      for (let i = 0; i < ring.length; i++) {
        const shared = alongStretch(
          stretch.edge,
          ring[i] as Point,
          ring[(i + 1) % ring.length] as Point,
        );
        if (shared === undefined) continue;
        const [a, b] = shared;
        // Each facet of the ring along the edge faces square to itself, on the side the edge's
        // left lies at that point along it.
        const at = distanceAlong(stretch.edge, scale(add(a, b), 0.5));
        const { tangent } = stationAt(stretch.edge, at);
        if (Math.abs(dot(sub(b, a), tangent)) <= 1e-9) continue;
        const square = left(normalise(sub(b, a)));
        const toLeft =
          dot(square, across(stretch, at, "left")) >= 0
            ? square
            : scale(square, -1);
        const toward = { left: toLeft, right: scale(toLeft, -1) };
        // The edge divides wherever an area's outline on either side meets it.
        const length = distance(a, b);
        const unit = scale(sub(b, a), 1 / length);
        const stops = [0, length];
        for (const area of [...lAreas, ...rAreas]) {
          stops.push(...crossings(a, unit, length, area.ring));
        }
        stops.sort((x, y) => x - y);
        for (let k = 0; k + 1 < stops.length; k++) {
          const t0 = stops[k] as number;
          const t1 = stops[k + 1] as number;
          if (t1 - t0 <= 1e-9) continue;
          const p = add(a, scale(unit, (t0 + t1) / 2));
          const left = floorBeside(l, lAreas, toward.left, p);
          const right = floorBeside(r, rAreas, toward.right, p);
          if (Math.abs(left.floor - right.floor) <= 1e-6) continue;
          const [upper, lower, lowerSide] =
            left.floor > right.floor
              ? [left, right, "right" as const]
              : [right, left, "left" as const];
          // `makeGroundSides` makes the sides of the ground, and of the floors that rest on it.
          if (!upper.space || floorOnGround(context, upper.space)) continue;
          // A riser takes the surface of the higher floor. Where an area sinks below the lower floor
          // beside it, the face is that area's side, as a sump's is.
          const sunk =
            lower.area !== undefined && lower.floor < lower.space.floor - 1e-6;
          // Beside the ground or a space of the plot, `makeUnderside` makes the edge of the slab, and the riser is
          // the side of an area raised above it.
          const low = Math.max(
            lower.floor,
            foot,
            !lower.space || lower.space.ofPlot ? upper.space.floor : -Infinity,
          );
          if (upper.floor - low <= 1e-9) continue;
          writeBare(
            shell,
            made,
            {
              buffer: `surface:${upper.surface}`,
              feature: sunk
                ? (lower.area as PlanArea).area.id
                : (upper.area?.area.id ?? upper.space.id),
              part: sunk || upper.area !== undefined ? "area" : "riser",
              side: lower.space ? markOf(context, lower.space.id) : "outside",
            },
            [add(a, scale(unit, t0)), add(a, scale(unit, t1))],
            toward[lowerSide],
            [
              [0, low],
              [t1 - t0, low],
              [t1 - t0, upper.floor],
              [0, upper.floor],
            ],
            mappingFor([...toward[lowerSide], 0]),
          );
        }
      }
    }
  }
}

/** Where the ground is drawn, and the spaces whose floors it carries. */
export interface Ground {
  /** The outlines at which the ground changes, except those of the areas of the spaces. */
  rings: Ring[];
  /** The space whose floor the ground carries at a point, if any. */
  carrierOf(p: Point): PlanSpace | undefined;
}

/**
 * The ground: flat at height 0 over the plot's outline, giving way to whatever of the buildings
 * stands in it or passes through it. It carries the floors of the plot's spaces, and those of the
 * buildings' spaces that have no floor of their own, with their areas. Below it is the earth, whose
 * bottom is made here.
 */
export function makeGround(
  context: Context,
  shell: Shell,
  shafts: PlanShaft[],
  visit?: VisitFloor,
): Ground {
  const { model, lod, plot } = context;
  const { plan } = context.bodies;
  for (const space of plan.spaces) {
    if (space.ofPlot && Math.abs(space.floor) > 1e-6) {
      context.unbuilt(
        space.id,
        "ground lowered or raised by a space of the plot",
      );
    }
  }
  // The floors the ground carries: of the plot's spaces, and of the buildings' spaces with none of
  // their own, each within its clear interior.
  const carried = plan.spaces
    .filter((s) => s.ofPlot || !hasFloor(s))
    .map((space) => {
      const slice = space.ofPlot
        ? undefined
        : sliceAt(context.bodies.interiors.get(space.id), space.floor + 1e-4);
      const ring = outlinePoints(slice?.outline ?? space.outline, lod);
      return { space, ring, size: Math.abs(ringArea(ring)) };
    });
  const covered = (p: Point) => displacesGround(context, p);
  const holes = groundShafts(context, shell, shafts, covered);
  const inPlot = (p: Point) =>
    inRing(p, plot) && !covered(p) && !holes.some((r) => inRing(p, r));
  const carriedNear = finderOf(carried, ({ ring }) => boxOfPoints(ring));
  const carrierOf = (p: Point) => {
    let best: (typeof carried)[number] | undefined;
    for (const c of carriedNear(pointBox(p))) {
      if (!inRing(p, c.ring)) continue;
      // A building's space stands over the plot's spaces around it.
      if (
        best === undefined ||
        (best.space.ofPlot && !c.space.ofPlot) ||
        (best.space.ofPlot === c.space.ofPlot && c.size < best.size)
      ) {
        best = c;
      }
    }
    return best;
  };
  const ground: FloorBase = {
    surface: model.plot.surface,
    feature: model.id,
    part: "ground",
  };
  const rings = [
    plot,
    ...displacingRings(context),
    ...holes,
    ...carried.map((c) => c.ring),
  ];
  for (const face of arrange(ringSegments(rings))) {
    if (!inPlot(face.sample) || carrierOf(face.sample) !== undefined) continue;
    // A wall along the plot's edge can leave a strip of ground too narrow to see. The two drawings of
    // an exterior have the same points there, so both leave it out.
    if (isSliverThroughout(face) && isAlong(face.outer, plot)) continue;
    writeFlat(
      shell,
      {
        buffer: `surface:${ground.surface}`,
        feature: ground.feature,
        part: ground.part,
        side: "outside",
      },
      face.triangles,
      0,
      true,
    );
  }
  for (const c of carried) {
    writeFloor(
      context,
      shell,
      c.space,
      rings,
      (p) => inPlot(p) && carrierOf(p) === c,
      visit,
      c.space.ofPlot ? undefined : ground,
    );
  }
  // The earth's bottom, under the whole plot. Its sides stand with the walls, in `makeWalls`.
  for (const face of arrange(ringSegments([plot]))) {
    if (!inRing(face.sample, plot)) continue;
    writeFlat(
      shell,
      { buffer: "earth", feature: model.id, part: "earth", side: "outside" },
      face.triangles,
      context.bottom,
      false,
    );
  }
  return {
    rings,
    carrierOf: (p) => carrierOf(p)?.space,
  };
}

/** Whether a side of one ring lies along a side of another. */
function isAlong(ring: Ring, other: Ring): boolean {
  return ring.some((a, i) => {
    const b = ring[(i + 1) % ring.length] as Point;
    return other.some((from, j) => {
      const to = other[(j + 1) % other.length] as Point;
      return onSegment(a, from, to) && onSegment(b, from, to);
    });
  });
}

/**
 * The holes in the ground for shafts that pass down through it into a space below, with the faces
 * cut round each. A shaft that runs down into the solid ground is not built.
 */
function groundShafts(
  context: Context,
  shell: Shell,
  shafts: PlanShaft[],
  covered: (p: Point) => boolean,
): Ring[] {
  const { plan } = context.bodies;
  const holes: Ring[] = [];
  for (const shaft of shafts) {
    if (!shaftCuts(shaft, 0)) continue;
    const centre = shaft.ring.reduce<Point>(
      (sum, p) => [
        sum[0] + p[0] / shaft.ring.length,
        sum[1] + p[1] / shaft.ring.length,
      ],
      [0, 0],
    );
    // Where a building's floor is cut instead, the ground is not met.
    if (covered(centre)) continue;
    const below = plan.spaces
      .filter(
        (s) =>
          !s.ofPlot &&
          s.ceilingTop !== undefined &&
          s.ceilingTop <= 1e-6 &&
          s.ceilingTop > shaft.from + 1e-6 &&
          inRing(centre, outlinePoints(s.outline, context.lod)),
      )
      .sort((a, b) => (b.ceilingTop ?? 0) - (a.ceilingTop ?? 0))[0];
    if (below?.ceilingTop === undefined) {
      context.unbuilt(shaft.shaft.id, "a shaft through the solid ground");
      continue;
    }
    holes.push(shaft.ring);
    const above = beyondVertical(context, centre, 0, 1);
    const side: Side =
      above.is === "space" &&
      above.side === "inside" &&
      markOf(context, below.id) === "inside"
        ? "inside"
        : "outside";
    const anticlockwise = ringArea(shaft.ring) > 0;
    const n = shaft.ring.length;
    for (let i = 0; i < n; i++) {
      const a = shaft.ring[i] as Point;
      const b = shaft.ring[(i + 1) % n] as Point;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length <= 1e-9) continue;
      const inward: Point = anticlockwise
        ? [-(b[1] - a[1]) / length, (b[0] - a[0]) / length]
        : [(b[1] - a[1]) / length, -(b[0] - a[0]) / length];
      writeUpright(
        shell,
        { buffer: "ceiling", feature: shaft.shaft.id, part: "cut", side },
        a,
        b,
        below.ceilingTop,
        0,
        inward,
      );
    }
  }
  return holes;
}
