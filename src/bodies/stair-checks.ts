/**
 * The consistency checks of stairs (building.md, Stairs):
 *
 * - a stair that does not arrive at a height it serves;
 * - a floor that is not open over the whole footprint of a stair that rises through it.
 *
 * Floors, shafts and stairs are compared in the plot's frame, whichever of the plot, the buildings
 * and their wings holds each, as the builder cuts them. A floor is the clear floor of a space, a
 * floor area, a walkable roof, the top of a free-standing wall with a walk, or the ground.
 */

import { type Edge, segment, stationAt } from "../model/edges.ts";
import { edgeToPlot, heightIn, heightOut } from "../model/frames.ts";
import { round } from "../model/divisions.ts";
import { pointer } from "../model/pointer.ts";
import { allHolders } from "../model/queries.ts";
import { baseKind } from "../model/holders.ts";
import {
  distanceAlong,
  distanceTo,
  overlap,
  pieceStations,
  placePoint,
  type Placing,
  within,
} from "../model/region.ts";
import { meetings, signedArea } from "../model/shape.ts";
import { exitOf, flightEnd, footprintOfStair } from "../model/stairs.ts";
import { above, near, TOLERANCE } from "../model/tolerance.ts";
import type { Holder, Stair } from "../model/types.ts";
import {
  add,
  direction,
  dot,
  left,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";
import { type Box, boxesMeet, boxOf, holds } from "../walls/box.ts";
import { hasFloor, type PlanSpace, shaftCuts } from "../walls/plan.ts";
import { heightAt, highest, lowest } from "../walls/profiles.ts";
import { covers, type RoofSurface } from "../walls/roofs.ts";
import { unsupportedUnderside } from "../walls/slabs.ts";
import { type Layout, sliceAt, topOf } from "./layout.ts";
import { openingFace, type Placed } from "./opening-checks.ts";
import type { Stretch } from "../walls/types.ts";
import { ofPlot } from "./space-checks.ts";
import { across, boxed, spotOf, thicknessAt } from "./spots.ts";

interface Boxed {
  readonly outline: readonly Edge[];
  readonly box: Box;
}

/** A shaft in the plot's frame and z. */
interface PlanShaft extends Boxed {
  from: number;
  to: number;
}

/** A floor in the plot's frame and z. */
interface Floor {
  /** What a finding calls the floor. */
  name: string;
  box: Box;
  /** The outlines the floor lies within, every one of them. */
  within: Boxed[];
  /** The outlines the floor stops at, other than those of shafts. */
  without: Boxed[];
  /** The shafts whose outlines may meet it. */
  shafts: PlanShaft[];
  /** The height that decides which shafts the builder cuts from it, where not that of its surface. */
  cutBy?: number;
  /** The least and greatest height of its surface. */
  low: number;
  high: number;
  heightAt(p: Point): number;
  /** Whether a roof is cut away at a point under a higher one. */
  isCutAway?(p: Point): boolean;
  /** Whether a stair can arrive here but rise through it, as at the edge of a roof. */
  onlyArrivals?: boolean;
}

/** A hole through a wall that a stair can arrive at. */
interface Way {
  /** Where the hole's centre lies on the wall's centreline. */
  centre: Point;
  /** The unit vector across the wall, and the distances along it from `centre` to its two faces. */
  out: Point;
  faces: [low: number, high: number];
  half: number;
  /** The radius of a curved wall's centreline. */
  radius?: number;
}

/** How far from the edge of a stair's footprint, or of a floor, the ground beside it is tested. */
const BESIDE = 1.5 * TOLERANCE;

/** How far from a point on the edge of a floor, within the tolerance, the floor is looked for. */
const REACH = 3 * TOLERANCE;

const DIRECTIONS = Array.from({ length: 8 }, (_, i) => direction(45 * i));

/** Reports each stair that does not arrive, and each floor that is not open where one rises. */
export function checkStairs(layout: Layout, placed: Placed[]): void {
  const holders = allHolders(layout.model);
  if (holders.every(({ stairs }) => stairs.size === 0)) return;
  const floors = floorsOf(layout);
  for (const holder of holders)
    for (const stair of holder.stairs.values()) {
      if (!isInOrder(stair)) continue;
      checkArrivals(layout, placed, floors, holder, stair);
      checkOpen(layout, floors, holder, stair);
    }
}

/** Whether a stair's heights are in order and match its exits, which are checked with the model. */
function isInOrder(stair: Stair): boolean {
  const { serves } = stair;
  return (
    serves.length >= 2 &&
    serves.every((z, i) => i === 0 || above(z, serves[i - 1] as number)) &&
    (!("exits" in stair) || stair.exits.length === serves.length)
  );
}

function checkArrivals(
  layout: Layout,
  placed: Placed[],
  floors: Floor[],
  holder: Holder,
  stair: Stair,
): void {
  for (const [i, height] of stair.serves.entries()) {
    const own = "exits" in stair ? exitOf(stair, i) : flightEnd(stair, i);
    if (own === undefined) continue;
    const end = edgeToPlot(holder.frame, own);
    const z = heightOut(holder.frame, height);
    if (
      isAlongFloors(floors, end, z) ||
      waysAt(layout, placed, z).some((way) => isAtWay(end, way))
    )
      continue;
    const what = "exits" in stair ? "exit" : i === 0 ? "foot" : "head";
    layout.report(
      stair.id,
      pointer(stair.path, "serves", i),
      `the stair's ${what} at ${round(height)} m does not arrive at a floor or an opening`,
    );
  }
}

/** Whether the whole of a stair's end lies within or along the edge of floors at a height. */
function isAlongFloors(floors: Floor[], end: Edge, z: number): boolean {
  const box = boxOf([end]);
  const candidates = floors.filter(
    (f) => !above(f.low, z) && !above(z, f.high) && boxesMeet(f.box, box),
  );
  const cutters = candidates.flatMap((f) =>
    outlinesOf(f)
      .filter((o) => boxesMeet(o.box, box))
      .flatMap(({ outline }) => outline),
  );
  return pieceStations([end], cutters).every(({ point }) =>
    candidates.some(
      (f) =>
        near(f.heightAt(point), z) &&
        touches(f, point) &&
        DIRECTIONS.some((d) =>
          isInside(f, add(point, scale(d, REACH)), cutsAt),
        ),
    ),
  );
}

const outlinesOf = (f: Floor): Boxed[] => [
  ...f.within,
  ...f.without,
  ...f.shafts,
];

/** The shafts that the builder cuts from a floor at a point. */
const cutsAt = (f: Floor, p: Point): Boxed[] =>
  f.shafts.filter((shaft) => shaftCuts(shaft, f.cutBy ?? f.heightAt(p)));

/** The shafts that the builder cuts from a floor at a point, and any others that pass its height. */
const passesAt = (f: Floor, p: Point): Boxed[] =>
  f.shafts.filter(
    (shaft) =>
      shaftCuts(shaft, f.heightAt(p)) ||
      (f.cutBy !== undefined && shaftCuts(shaft, f.cutBy)),
  );

/** The tolerance, with room for the rounding of coordinates that are whole millimetres. */
const ON = TOLERANCE + 1e-6;

/** Where a point lies relative to an outline: a point 1 mm from its edges is on them. */
function placeIn({ outline, box }: Boxed, p: Point): Placing {
  const gap = 2 * TOLERANCE;
  if (
    p[0] < box.min[0] - gap ||
    p[0] > box.max[0] + gap ||
    p[1] < box.min[1] - gap ||
    p[1] > box.max[1] + gap
  )
    return "outside";
  return outline.some((edge) => distanceTo(edge, p) <= ON)
    ? "on"
    : placePoint(p, outline);
}

/** Whether a point lies on a floor or on its edge. */
function touches(f: Floor, p: Point): boolean {
  return (
    f.within.every((o) => placeIn(o, p) !== "outside") &&
    ![...f.without, ...cutsAt(f, p)].some((o) => placeIn(o, p) === "inside")
  );
}

/** Whether a point lies on a floor clear of its edges, with the shafts that `removed` gives cut. */
function isInside(
  f: Floor,
  p: Point,
  removed: (f: Floor, p: Point) => Boxed[],
): boolean {
  return (
    f.within.every((o) => placeIn(o, p) === "inside") &&
    ![...f.without, ...removed(f, p)].some(
      (o) => placeIn(o, p) !== "outside",
    ) &&
    !f.isCutAway?.(p)
  );
}

/** The openings, and the bays of arcades, whose sills are at a height. */
function waysAt(layout: Layout, placed: Placed[], z: number): Way[] {
  const ways: Way[] = [];
  for (const p of placed) {
    const { opening, stretch, spot } = p;
    // A recess leads nowhere.
    if (opening.depth !== undefined) continue;
    const sills = [opening.front, opening.back].map(
      (face) => p.sill - (face?.drop ?? 0),
    );
    if (![p.sill, ...sills].some((sill) => near(sill, z))) continue;
    const side = p.front === "left" ? 1 : -1;
    const front = side * openingFace(p);
    const back = front - side * p.thickness;
    ways.push({
      centre: p.centre,
      out: across(stretch, spot.at, "left"),
      faces: [Math.min(front, back), Math.max(front, back)],
      half: p.half,
      ...radiusOf(stretch.edge),
    });
  }
  for (const { space: id, edge, bays } of layout.arcades) {
    const space = layout.plan.spaceById.get(id);
    const entry = space?.space.edges[edge];
    if (space === undefined || entry === null || typeof entry !== "object")
      continue;
    if (entry.entry !== "arcade") continue;
    const { sill } = entry.arcade;
    const foot = sill === undefined ? space.floor : sill + space.datum;
    if (!near(foot, z)) continue;
    for (const { from, to } of bays) {
      const spot = spotOf(layout, id, edge, (from + to) / 2);
      const stretch = spot && layout.walls.stretches[spot.stretch];
      if (spot === undefined || stretch === undefined) continue;
      const half = thicknessAt(stretch, spot.at, z + TOLERANCE) / 2;
      ways.push({
        centre: stationAt(stretch.edge, spot.at).point,
        out: across(stretch, spot.at, "left"),
        faces: [-half, half],
        half: (to - from) / 2,
        ...radiusOf(stretch.edge),
      });
    }
  }
  return ways;
}

const radiusOf = (edge: Edge) =>
  edge.shape === "arc" ? { radius: edge.radius } : {};

/**
 * Whether a stair's end is at a hole. The centre of the hole lies on a newel's exit. The whole of a
 * flight's end lies against the wall or within its thickness, and either the hole's centre lies on
 * the end or the middle of the end lies in the hole.
 */
function isAtWay(
  end: Edge,
  { centre, out, faces, half, radius }: Way,
): boolean {
  const [low, high] = faces;
  const at = (v: number) => add(centre, scale(out, v));
  const axis = segment(at(low - TOLERANCE), at(high + TOLERANCE));
  const isCentred = meetings(end, axis).length > 0;
  if (end.shape === "arc") return isCentred;
  // A straight end stands off the middle or the ends of a curved wall's face.
  const reach = end.length / 2;
  const bow =
    radius === undefined
      ? 0
      : radius - Math.sqrt(Math.max(0, radius ** 2 - reach ** 2));
  const isAgainst = [end.start, end.end].every((p) => {
    const v = dot(sub(p, centre), out);
    return v >= low - bow - TOLERANCE && v <= high + bow + TOLERANCE;
  });
  const middle = stationAt(end, reach).point;
  return (
    isAgainst &&
    (isCentred ||
      Math.abs(dot(sub(middle, centre), left(out))) <= half + TOLERANCE)
  );
}

function checkOpen(
  layout: Layout,
  floors: Floor[],
  holder: Holder,
  stair: Stair,
): void {
  const heights = stair.serves.map((z) => heightOut(holder.frame, z));
  const from = heights[0] as number;
  const to = heights[heights.length - 1] as number;
  const parts = footprintOfStair(stair).map((part) =>
    part.map((outline) =>
      boxed(outline.map((edge) => edgeToPlot(holder.frame, edge))),
    ),
  );
  for (const floor of floors) {
    if (floor.onlyArrivals) continue;
    if (!above(floor.high, from) || above(floor.low, to)) continue;
    for (const part of parts) {
      const z = heightWithin(floor, part, from, to);
      if (z === undefined) continue;
      layout.report(
        stair.id,
        `${stair.path}/${"exits" in stair ? "position" : "path"}`,
        `${floor.name} at ${round(heightIn(holder.frame, z))} m is not open over the whole of the stair's footprint`,
      );
      break;
    }
  }
}

/**
 * The height of a floor somewhere within a part of a stair's footprint, where it lies above `from`
 * and no higher than `to`. Wherever the floor and the part share ground, it is bounded by lengths of
 * their edges and of the outlines the floor stops at, with the ground on one side of each.
 */
function heightWithin(
  floor: Floor,
  part: Boxed[],
  from: number,
  to: number,
): number | undefined {
  const meets = (o: Boxed) => part.every(({ box }) => boxesMeet(o.box, box));
  if (!floor.within.every(meets)) return undefined;
  const outlines = [...part, ...outlinesOf(floor).filter(meets)];
  for (const { outline } of outlines) {
    const others = outlines.flatMap((o) =>
      o.outline === outline ? [] : o.outline,
    );
    for (const { point, tangent } of pieceStations(outline, others))
      for (const side of [BESIDE, -BESIDE]) {
        const p = add(point, scale(left(tangent), side));
        if (!part.every((o) => placeIn(o, p) === "inside")) continue;
        if (!isInside(floor, p, passesAt)) continue;
        const z = floor.heightAt(p);
        if (above(z, from) && !above(z, to)) return z;
      }
  }
  return undefined;
}

/** Every floor of the model. */
function floorsOf(layout: Layout): Floor[] {
  const shafts = allHolders(layout.model).flatMap(({ frame, shafts }) =>
    [...shafts.values()].map(({ outline, from, to }): PlanShaft => ({
      ...boxed(outline.edges.map((edge) => edgeToPlot(frame, edge))),
      from: heightOut(frame, from),
      to: heightOut(frame, to),
    })),
  );
  return [
    ...layout.plan.spaces.flatMap((space) => spaceFloors(layout, space)),
    groundOf(layout),
    ...roofFloors(layout),
    ...walksOf(layout),
  ].map((floor) => {
    const { box } = floor.within[0] as Boxed;
    return {
      ...floor,
      box,
      shafts: shafts.filter((shaft) => boxesMeet(shaft.box, box)),
    };
  });
}

type Bare = Omit<Floor, "box" | "shafts">;

const levelAt = (z: number) => ({ low: z, high: z, heightAt: () => z });

/** The clear floor of a space, and its areas. */
function spaceFloors(layout: Layout, space: PlanSpace): Bare[] {
  const slice = sliceAt(layout.interiors.get(space.id), space.floor + 1e-4);
  if (slice === undefined) return [];
  const clear = boxed(slice.outline);
  const { frame } = space.holder;
  const areas = [...space.space.areas.values()].map((area) => ({
    area,
    size: Math.abs(signedArea(area.outline.edges)),
    ...boxed(area.outline.edges.map((edge) => edgeToPlot(frame, edge))),
  }));
  /** What takes the place of the floor at a height. */
  const displacing = (z: number) => [
    ...layout.plan.masses.filter(
      ({ mode, bottom, top }) =>
        mode === "additive" && !above(bottom, z) && above(top, z),
    ),
    ...(space.ofPlot ? groundDisplacers(layout, z) : []),
  ];
  return [
    {
      name: `the floor of space "${space.id}"`,
      within: [clear],
      without: [...areas, ...displacing(space.floor)],
      ...levelAt(space.floor),
    },
    ...areas.map((own) => {
      const z = own.area.floor + space.datum;
      return {
        name: `the floor area "${own.area.id}"`,
        within: [own, clear],
        without: [
          ...areas.filter(
            ({ outline, size }) =>
              size < own.size && within(outline, own.outline),
          ),
          ...displacing(z),
        ],
        // The builder cuts an area with the floor of the space it is in.
        cutBy: space.floor,
        ...levelAt(z),
      };
    }),
  ];
}

/** The ground, but for the spaces of the plot, which have floors of their own. */
function groundOf(layout: Layout): Bare {
  return {
    name: "the ground",
    within: [boxed(layout.model.plot.outline.edges)],
    without: [
      ...layout.plan.spaces.filter(({ ofPlot }) => ofPlot),
      ...groundDisplacers(layout, 0),
    ],
    ...levelAt(0),
  };
}

/** The buildings' spaces with floors of their own, their derived walls and the masses at a height. */
function groundDisplacers(layout: Layout, z: number): Boxed[] {
  const passes = (base: number, top: number) =>
    !above(base, z) && above(top, z);
  const isBuildings = (stretch: number) => !ofPlot(layout, stretch);
  return [
    ...layout.plan.spaces.filter(
      (space) =>
        !space.ofPlot &&
        hasFloor(space) &&
        passes(
          space.podium ? Math.min(0, space.floor) : unsupportedUnderside(space),
          space.ceilingTop ?? Number.POSITIVE_INFINITY,
        ),
    ),
    ...layout.pieces
      .flat()
      .filter(
        ({ body, base, top }) =>
          body.derived && passes(base, top) && isBuildings(body.stretch),
      ),
    ...layout.fills.filter(
      (fill) =>
        fill.derived &&
        passes(fill.base, topOf(fill)) &&
        fill.stretches.some(isBuildings),
    ),
    ...layout.plan.masses.filter(({ bottom, top }) => passes(bottom, top)),
  ];
}

/** The walkable roofs, with the tops of the walls under the edges of the flat ones. */
function roofFloors(layout: Layout): Bare[] {
  const { model, plan, pieces } = layout;
  return allHolders(model).flatMap(({ roofs, frame }) =>
    [...roofs.values()].flatMap((roof): Bare[] => {
      const surface = plan.roofs.find(({ id }) => id === roof.id);
      if (!roof.walkable || surface === undefined) return [];
      const name = `roof "${roof.id}"`;
      const { heightAt } = surface;
      if (baseKind(roof.kind) !== "flat")
        return [
          {
            name,
            within: [surface],
            without: [],
            low: Number.NEGATIVE_INFINITY,
            high: Number.POSITIVE_INFINITY,
            heightAt,
            isCutAway: (p) => isUnderRoof(layout, surface, p),
          },
        ];
      const eaves = heightOut(frame, roof.eaves);
      const tops = pieces
        .flat()
        .filter(
          (piece) =>
            near(piece.top, eaves) &&
            boxesMeet(piece.box, surface.box) &&
            overlap(piece.outline, surface.outline),
        );
      return [
        {
          name,
          within: [surface],
          without: [],
          ...levelAt(eaves),
          isCutAway: (p) => isUnderRoof(layout, surface, p),
        },
        ...tops.map((piece) => ({
          name,
          within: [piece],
          without: [],
          ...levelAt(eaves),
          onlyArrivals: true,
        })),
      ];
    }),
  );
}

/** Whether a higher roof covers a roof at a point with no floor between their surfaces. */
function isUnderRoof(layout: Layout, roof: RoofSurface, p: Point): boolean {
  const z = roof.heightAt(p);
  return layout.plan.roofs.some((other) => {
    if (other === roof || !covers(other, p)) return false;
    const higher = other.heightAt(p);
    return (
      above(higher, z) &&
      !layout.plan.spaces.some(
        ({ ofPlot, floor, outline, box }) =>
          !ofPlot &&
          !above(z, floor) &&
          above(higher, floor) &&
          holds(outline, box, p),
      )
    );
  });
}

/** The tops of the free-standing walls with a walk. */
function walksOf(layout: Layout): Bare[] {
  const { stretches } = layout.walls;
  const walks = new Set(
    layout.plan.walls.filter(({ wall }) => wall.walk).map(({ id }) => id),
  );
  const isWalk = (stretch: number) =>
    walks.has(stretches[stretch]?.freeWall?.wall ?? "");
  const tops = layout.pieces.flat().flatMap(({ body, top, ...piece }) => {
    const { edge } = stretches[body.stretch] as Stretch;
    if (body.top === undefined || !isWalk(body.stretch) || body.derived)
      return [];
    const profile = body.top;
    if (!near(top, highest(profile))) return [];
    return [
      {
        name: `the top of wall "${body.name}"`,
        within: [piece],
        without: [],
        low: lowest(profile),
        high: highest(profile),
        heightAt: (p: Point) => heightAt(profile, distanceAlong(edge, p)),
      },
    ];
  });
  const corners = layout.fills
    .filter(
      (fill) =>
        fill.top !== undefined && !fill.derived && fill.stretches.every(isWalk),
    )
    .map((fill) => ({
      name: `the top of wall "${fill.name}"`,
      within: [fill],
      without: [],
      ...levelAt(topOf(fill)),
    }));
  return [...tops, ...corners];
}
