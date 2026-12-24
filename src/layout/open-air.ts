/**
 * The space beneath the roofs and ceilings of an exterior drawing that can be seen from outdoors.
 *
 * A roof covers outdoor rooms, enclosed rooms and the lofts above ceilings. The faces in an
 * outdoor room line a place that a person can see or walk into, and the faces in a loft or an
 * enclosed room do not. The heights of the spaces decide which is which, so a face of the shell
 * and a face that a look makes are tested in the same way.
 */

import type { Placement, RoofPlacement, Vec2, Vec3 } from "../look.ts";
import { turn } from "../mesh/data.ts";
import { holds } from "../walls/box.ts";
import type { PlanSpace } from "../walls/plan.ts";
import { type Plane, planeHeight } from "../walls/roofs.ts";
import type { Id } from "../model/types.ts";
import { cross, dot, type Point, scale, sub } from "../model/vector.ts";
import {
  arrange,
  inRing,
  type RegionSample,
  ringSegments,
} from "./arrangement.ts";
import {
  ceilingSlice,
  areasIn,
  clearOfGround,
  type Context,
  holdsAt,
  markOf,
  solidAt,
} from "./context.ts";
import { outlinePoints } from "./facet.ts";
import { boxesOverlap, boxOfRing } from "./floors.ts";
import type { HoleFrame } from "./holes.ts";
import {
  crossesMasonry,
  facetPlane,
  type PlaneDistance,
  roofPointToPlot,
} from "./roof-geometry.ts";

/** How far in front of a face to look for the air it faces, in metres. */
const clearance = 0.001;

export interface OpenAir {
  /** The spaces whose ceilings have a loft above them that is open to an outdoor room or the sky. */
  lofts: ReadonlySet<Id>;
  /** Whether any part of a flat face looks into the open air beneath a roof or a ceiling. */
  faces(polygon: Vec3[], normal: Vec3): boolean;
  /** Whether a point is in a loft that nothing opens to an outdoor room or the sky. */
  inClosedLoft(p: Point, z: number): boolean;
}

/** Finds the open air beneath the roofs and ceilings, in the plot's frame. */
export function openAirOf(
  context: Context,
  placements: readonly Placement[],
): OpenAir {
  const { lofts } = context.openness;
  const cells = [
    ...ceiledRooms(context),
    ...underRoofs(
      context,
      placements.flatMap((p) =>
        p.group === "roof" && "facets" in p ? [p] : [],
      ),
    ),
  ];
  return {
    lofts,
    faces: (polygon, normal) =>
      crossesMasonry(
        polygon.map(
          (p) => p.map((x, i) => x + clearance * (normal[i] as number)) as Vec3,
        ),
        cells,
        clearance / 10,
      ),
    inClosedLoft: (p, z) => {
      const roofed = context.bodies.plan.roofs.some(
        (roof) => holds(roof.outline, roof.box, p) && roof.heightAt(p) > z,
      );
      const beneath = highestBelow(context, p, z);
      return (
        roofed &&
        beneath?.ceilingTop !== undefined &&
        beneath.ceilingTop < z &&
        !lofts.has(beneath.id)
      );
    },
  };
}

/**
 * Marks the side of each opening that is in a closed loft as `inside`. An exterior drawing then
 * treats an opening into a loft as it does one into an enclosed room.
 */
export function encloseLofts(
  frames: readonly HoleFrame[],
  placements: readonly Placement[],
  openAir: OpenAir,
): void {
  for (const frame of frames) {
    if (!frame.through) continue;
    const { origin, y, depth, placed } = frame;
    const z = (placed.low + placed.high) / 2;
    const enclosed = (v: number) =>
      openAir.inClosedLoft([origin[0] + v * y[0], origin[1] + v * y[1]], z);
    if (enclosed(-clearance)) frame.frontMark = "inside";
    if (enclosed(depth + clearance)) frame.backMark = "inside";
    for (const p of placements)
      if (p.group === "opening" && p.feature === placed.opening.id) {
        p.side = frame.frontMark;
        p.back = frame.backMark;
      }
  }
}

/**
 * Marks what an exterior drawing shows of the roofs and vaults, for the look to make.
 *
 * - A facet can cover an outdoor room beside an enclosed one or a loft. Its underside is seen from
 *   outdoors if any part of it is.
 * - An arch or a doorway that stands open can rise above the edge of a vault behind it. The vault
 *   closes the space above it there, as it does over an open edge.
 */
export function showFromOutdoors(
  placements: readonly Placement[],
  cuts: readonly HoleFrame[],
  openAir: OpenAir,
): void {
  const holes = [
    ...placements.flatMap((p) => {
      if (p.group !== "arcade") return [];
      const half = p.thickness / 2;
      const axis = turn(p.frame.rotation);
      return [holeAt(p.frame.origin, axis, p.profile, [-half, half])];
    }),
    ...cuts
      .filter(
        (cut) =>
          cut.through &&
          cut.frontMark === "outside" &&
          cut.backMark === "outside",
      )
      .map((cut) =>
        holeAt(
          cut.origin,
          cut.x,
          [...cut.front, ...(cut.back ?? [])],
          [0, cut.depth],
        ),
      ),
  ];
  for (const p of placements) {
    if (p.group === "roof" && "facets" in p) {
      const toPlot = roofPointToPlot(p);
      for (const facet of p.facets)
        if (openAir.faces(facet.points.map(toPlot), [0, 0, -1]))
          facet.below = "outside";
    }
    if (p.group !== "ceiling" || p.kind === "flat" || p.side === "inside")
      continue;
    const [c, s] = turn(p.frame.rotation);
    const [x, y, z] = p.frame.origin;
    const ring = p.outline.map(([u, v]): Point => [
      x + u * c - v * s,
      y + u * s + v * c,
    ]);
    ring.forEach((a, edge) => {
      if (p.open.some((o) => o.edge === edge)) return;
      const b = ring[(edge + 1) % ring.length] as Point;
      const pierced = holes.some(
        ({ top, sides }) =>
          top > z + p.springing + clearance &&
          sides.some((side) => meetsEdge(side, a, b)),
      );
      if (pierced) p.open.push({ edge, side: "outside" });
    });
  }
}

/** A hole that stays open: its height, and the line of its opening in the plan of each wall face. */
interface Hole {
  top: number;
  sides: [Point, Point][];
}

function holeAt(
  [x, y, z]: Vec3,
  axis: Point,
  profile: Vec2[],
  faces: [number, number],
): Hole {
  const along = profile.map(([u]) => u);
  const ends = [Math.min(...along), Math.max(...along)];
  const point = (u: number, v: number): Point => [
    x + u * axis[0] - v * axis[1],
    y + u * axis[1] + v * axis[0],
  ];
  return {
    top: z + Math.max(...profile.map(([, h]) => h)),
    sides: faces.map((v) => ends.map((u) => point(u, v)) as [Point, Point]),
  };
}

/** Whether a line in plan runs along part of an edge. */
function meetsEdge([p, q]: [Point, Point], a: Point, b: Point): boolean {
  const length = Math.hypot(...sub(b, a));
  if (length <= clearance) return false;
  const along = scale(sub(b, a), 1 / length);
  const stations = [p, q].map((point) => dot(sub(point, a), along));
  return (
    [p, q].every(
      (point) => Math.abs(cross(sub(point, a), along)) < clearance,
    ) &&
    Math.max(...stations) > clearance &&
    Math.min(...stations) < length - clearance
  );
}

/** The outdoor rooms with ceilings, up to the tops of their ceilings. */
function ceiledRooms(context: Context): PlaneDistance[][] {
  return context.bodies.plan.spaces.flatMap((space) => {
    const top = space.ceilingTop;
    if (top === undefined || markOf(context, space.id) === "inside") return [];
    return arrange(
      ringSegments([outlinePoints(space.outline, context.lod)]),
    ).flatMap(({ sample, triangles }) => {
      const foot = openFootOf(context, space, sample);
      return triangles.map((t) => prism(t, foot, level(top)));
    });
  });
}

/**
 * The open air directly beneath the roofs' surfaces. Each part of a roof lies over the highest
 * space beneath it. Where there is none, the roof shelters open ground, or a mass that stops short
 * of it.
 */
function underRoofs(
  context: Context,
  roofs: readonly RoofPlacement[],
): PlaneDistance[][] {
  const { plan, pieces, fills } = context.bodies;
  const facets = roofs.flatMap((roof) =>
    roof.facets.flatMap((f) => {
      const points = f.points.map(roofPointToPlot(roof));
      const plane = facetPlane(points);
      if (plane === undefined) return [];
      const ring = points.map(([x, y]): Point => [x, y]);
      return [{ plane, ring, box: boxOfRing(ring) }];
    }),
  );
  const spaces = plan.spaces.filter((s) => !s.ofPlot);
  const beside = [
    ...spaces,
    ...spaces.flatMap((s) => ceilingSlice(context, s) ?? []),
    ...pieces.flat(),
    ...fills,
    ...plan.masses,
  ]
    .map((of) => outlinePoints(of.outline, context.lod))
    .filter((ring) => {
      const box = boxOfRing(ring);
      return facets.some((facet) => boxesOverlap(facet.box, box));
    });
  const faces = arrange(
    ringSegments([...facets.map(({ ring }) => ring), ...beside]),
  );
  return faces.flatMap((face) =>
    facets
      .filter(({ ring }) => inRing(face.sample, ring))
      .flatMap(({ plane }) => voidBeneath(context, plane, face.sample) ?? [])
      .flatMap(({ foot, plane }) =>
        face.triangles.map((t) => prism(t, foot, plane)),
      ),
  );
}

/** The open air beneath one part of a roof, down to the floor or ceiling beneath it. */
function voidBeneath(
  context: Context,
  plane: Plane,
  sample: RegionSample,
): { plane: Plane; foot: number } | undefined {
  const { lofts, at } = context.openness;
  const z = planeHeight(plane, sample);
  const solid = topOfSolid(context, sample, z);
  // Whether a wall rises to the roof, and fills the space beneath it.
  const filled = z - solid <= clearance;
  const beneath = highestBelow(context, sample, z);
  if (beneath === undefined)
    return !filled && at(sample, (Math.max(solid, 0) + z) / 2)
      ? { plane, foot: solid }
      : undefined;
  const { id, ceilingTop: top } = beneath;
  // The vault stops at the face of a low wall beside it, so the room is open to the roof there.
  const covered = ceilingSlice(context, beneath);
  if (
    top === undefined ||
    (solid < top - clearance &&
      covered !== undefined &&
      !holdsAt(context, covered.outline, sample))
  )
    return markOf(context, id) === "inside"
      ? undefined
      : { plane, foot: openFootOf(context, beneath, sample) };
  if (!lofts.has(id)) return undefined;
  if (!filled) return { plane, foot: top };
  // The loft can run on beneath the foot of a wall of the storey above.
  const head = footOfSolid(context, sample, z);
  return head - top > clearance ? { plane: level(head), foot: top } : undefined;
}

/** The top of the highest masonry that starts below a height. */
function topOfSolid(context: Context, p: RegionSample, below: number): number {
  return Math.max(
    -Infinity,
    ...solidAt(context, p)
      .filter(([low]) => low < below)
      .map(([, top]) => top),
  );
}

/** The foot of the masonry that stands without a gap up to a height. */
function footOfSolid(context: Context, p: RegionSample, top: number): number {
  return solidAt(context, p)
    .sort(([, a], [, b]) => b - a)
    .reduce(
      (foot, [low, high]) =>
        high >= foot - clearance ? Math.min(foot, low) : foot,
      top,
    );
}

/** The space of a building with the highest floor beneath a point. */
function highestBelow(
  context: Context,
  p: Point,
  z: number,
): PlanSpace | undefined {
  return context.bodies.plan.spaces
    .filter((s) => !s.ofPlot && s.floor < z && holdsAt(context, s.outline, p))
    .sort((a, b) => b.floor - a.floor)[0];
}

/** The lowest floor of a space. */
function footOf(context: Context, space: PlanSpace): number {
  const areas = areasIn(space, context.lod).map((area) => area.floor);
  return Math.min(space.floor, ...areas);
}

/**
 * How far down the open air of an outdoor room runs at a point: to its lowest floor or, where the
 * slab is clear of the ground and no other room is beneath, on under the slab.
 */
function openFootOf(context: Context, space: PlanSpace, p: Point): number {
  return clearOfGround(context, space) &&
    highestBelow(context, p, space.floor) === undefined
    ? -Infinity
    : footOf(context, space);
}

function level(z: number): Plane {
  return { gradient: [0, 0], constant: z };
}

/** The inward distances from the sides, foot and top of a volume over an anticlockwise triangle. */
function prism(
  triangle: readonly Point[],
  foot: number,
  top: Plane,
): PlaneDistance[] {
  return [
    ...triangle.map((a, i): PlaneDistance => {
      const along = sub(triangle[(i + 1) % 3] as Point, a);
      const length = Math.hypot(...along);
      return ([x, y]) => cross(along, sub([x, y], a)) / length;
    }),
    ...(foot === -Infinity ? [] : [(p: Vec3) => p[2] - foot]),
    ([x, y, z]) => planeHeight(top, [x, y]) - z,
  ];
}
