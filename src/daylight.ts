/**
 * The daylight report: which rooms of a building file daylight reaches, how far each reaches from
 * its light, and the openings something stands in front of. It is worked out in plan from the walls,
 * openings, roofs and fixtures, needs no look, and is a guide to the layout and not a simulation
 * of light. docs/specs/building.md, Daylight, states its rules.
 */

import { layoutOf } from "./bodies/derive.ts";
import { type Layout, sliceAt } from "./bodies/layout.ts";
import { type Placed, placeAll } from "./bodies/opening-checks.ts";
import {
  fixtureFootprint,
  supportFootprint,
} from "./bodies/placement-checks.ts";
import { across, spacesAt } from "./bodies/spots.ts";
import { type Edge, segment, stationAt } from "./model/edges.ts";
import { edgeToPlot, heightOut } from "./model/frames.ts";
import { baseKind } from "./model/holders.ts";
import { allHolders } from "./model/queries.ts";
import { distanceTo, placePoint } from "./model/region.ts";
import { centroid, meetings } from "./model/shape.ts";
import { TOLERANCE } from "./model/tolerance.ts";
import type {
  BuildingModel,
  Feature,
  Holder,
  Id,
  Roof,
} from "./model/types.ts";
import { add, left, type Point, scale } from "./model/vector.ts";
import { type Box, boxesMeet, boxOf, holds } from "./walls/box.ts";
import { deriveWalls } from "./walls/derive.ts";
import { thicknessOf } from "./walls/extensions.ts";
import type { PlanSpace } from "./walls/plan.ts";
import { heightAt } from "./walls/profiles.ts";
import type { RoofSurface } from "./walls/roofs.ts";
import type { Side, Stretch } from "./walls/types.ts";

/** How daylight reaches a room. */
export type Daylight = "direct" | "borrowed" | "none";

/** A building's space with a ceiling, and the daylight that reaches it. */
export interface RoomDaylight {
  space: Id;
  name?: string;
  daylight: Daylight;
  /** For borrowed daylight, the rooms it comes through, in order of their identifiers. */
  from: Id[];
  /**
   * For direct daylight, the greatest distance in plan from a point of the floor to the nearest
   * place where daylight enters the room or one joined to it.
   */
  farthest?: number;
}

/** What stands in front of an opening. */
export interface Blocker {
  /** The base kind of a fixture or a support, or `roof`, `masonry` or `ground`. */
  kind: string;
  /** The identifier of the fixture, support or roof. */
  id?: Id;
}

/** An opening that lets light through, and that something stands in front of. */
export interface BlockedOpening {
  opening: Id;
  /** The space or free-standing wall the opening is on. */
  on: Id;
  by: Blocker[];
}

export interface DaylightReport {
  /** Every building's space with a ceiling, in the order the model holds them. */
  rooms: RoomDaylight[];
  blocked: BlockedOpening[];
}

/** The base kinds of filling that let light through. An opening with no filling does too. */
const CLEAR = new Set([
  "window",
  "louvre",
  "grille",
  "gate",
  "loop",
  "portcullis",
]);
/** How far in front of each face of an opening is looked over for what stands there. */
const REACH = 0.75;
/** How far beyond a face of the wall the look over starts, and the side of an opening is found. */
const BEYOND = 0.05;
/** The least height of an open edge that joins two rooms or lets daylight in. */
const OPEN = 0.3;
/** The spacing of the points of a floor whose distance from daylight is measured. */
const SPACING = 0.5;
/** The most steps between those points along either axis. Over 200 m, the points are further apart. */
const MOST_STEPS = 400;
/** Where an opening is looked through: shares of its width from its centre, and of its height. */
const ACROSS = [-0.4, -0.2, 0, 0.2, 0.4];
const UP = [0.15, 0.4, 0.65];

/** What lies beyond a face at a point: the open air, a room, or what stands there. */
type Beyond =
  { is: "sky" } | { is: "room"; space: Id } | { is: "blocked"; by: Blocker };

/** A support or a fixture, through the heights it stands. */
interface Obstacle {
  by: Blocker;
  outline: Edge[];
  box: Box;
  low: number;
  high: number;
}

/** Works out the daylight in each room of a building that has no errors. */
export function daylightReport(model: BuildingModel): DaylightReport {
  const { layout } = layoutOf(model, deriveWalls(model).walls, () => {});
  const placed = placeAll(layout);
  const obstacles = obstaclesOf(layout, placed);
  const rooms = layout.plan.spaces.filter(isRoom);

  const joined = new Joined(rooms.map((r) => r.id));
  /** Where daylight enters each room, in plan. */
  const lights = new Map<Id, Edge[]>(rooms.map((r) => [r.id, []]));
  const borrows: [Id, Id][] = [];
  const blocked: BlockedOpening[] = [];

  /** Records light passing between what lies on the two sides of a place in plan. */
  const pass = (a: Beyond, b: Beyond, place: Edge) => {
    if (a.is === "room" && b.is === "room") {
      if (a.space !== b.space) borrows.push([a.space, b.space]);
    } else if (a.is === "room" && b.is === "sky") {
      lights.get(a.space)?.push(place);
    } else if (a.is === "sky" && b.is === "room") {
      lights.get(b.space)?.push(place);
    }
  };

  for (const p of placed) {
    const { kind, depth } = p.opening;
    if (depth !== undefined) continue;
    if (kind !== undefined && !CLEAR.has(baseKind(kind))) continue;
    const seen = through(layout, obstacles, p);
    if (seen.by.length > 0) {
      const { id: opening, on } = p.opening;
      blocked.push({ opening, on, by: seen.by });
      continue;
    }
    pass(seen.left, seen.right, holeInPlan(p));
  }
  for (const stretch of layout.walls.stretches) {
    for (const [a, b] of openSides(layout, stretch)) {
      if (a.is === "room" && b.is === "room") joined.join(a.space, b.space);
      else pass(a, b, stretch.edge);
    }
  }
  for (const room of rooms) {
    const { ceiling } = room.space;
    if (typeof ceiling === "object" && ceiling.vault && ceiling.oculus)
      lights.get(room.id)?.push(spot(centroid(room.outline)));
  }
  for (const place of roofLights(layout)) {
    for (const space of spacesAt(layout, place.at, place.z))
      lights.get(space.id)?.push(place.edge);
  }

  const groupLights = new Map<Id, Edge[]>();
  for (const room of rooms) {
    const group = joined.of(room.id);
    groupLights.set(group, [
      ...(groupLights.get(group) ?? []),
      ...(lights.get(room.id) ?? []),
    ]);
  }
  const lit = (id: Id) => (groupLights.get(joined.of(id)) ?? []).length > 0;
  const lenders = new Map<Id, Set<Id>>();
  for (const [a, b] of borrows) {
    for (const [to, from] of [
      [a, b],
      [b, a],
    ] as const) {
      if (lit(to) || !lit(from)) continue;
      const group = joined.of(to);
      lenders.set(group, (lenders.get(group) ?? new Set()).add(from));
    }
  }
  return {
    rooms: rooms.map((room) => {
      const group = joined.of(room.id);
      const places = groupLights.get(group) ?? [];
      const from = [...(lenders.get(group) ?? [])].sort();
      const result: RoomDaylight = {
        space: room.id,
        daylight:
          places.length > 0 ? "direct" : from.length > 0 ? "borrowed" : "none",
        from,
      };
      if (room.space.name !== undefined) result.name = room.space.name;
      if (places.length > 0) result.farthest = farthest(layout, room, places);
      return result;
    }),
    blocked,
  };
}

/** The report as lines of text, as `precinct daylight` prints it. */
export function formatDaylight({ rooms, blocked }: DaylightReport): string[] {
  const names = new Map(rooms.map((r) => [r.space, r.name]));
  const label = (id: Id) => {
    const name = names.get(id);
    return name === undefined ? id : `${name} (${id})`;
  };
  const lines: string[] = [];
  const section = (title: string, entries: string[]) => {
    if (entries.length > 0) lines.push(title, ...entries.map((e) => `  ${e}`));
  };
  const of = (daylight: Daylight) =>
    rooms.filter((r) => r.daylight === daylight);
  section(
    "No daylight:",
    of("none").map((r) => label(r.space)),
  );
  section(
    "Borrowed daylight:",
    of("borrowed").map(
      (r) => `${label(r.space)}, from ${r.from.map(label).join(" and ")}`,
    ),
  );
  section(
    "Blocked openings:",
    blocked.map(({ opening, on, by }) => {
      const blockers = by.map(({ kind, id }) =>
        id === undefined ? kind : `${kind} (${id})`,
      );
      return `${opening} in ${label(on)}, by ${blockers.join(" and ")}`;
    }),
  );
  section(
    "Farthest from daylight:",
    of("direct")
      .sort((a, b) => (b.farthest ?? 0) - (a.farthest ?? 0))
      .map((r) => `${(r.farthest ?? 0).toFixed(1)} m  ${label(r.space)}`),
  );
  const { length } = of("direct");
  lines.push(
    `${length} of ${rooms.length} rooms have daylight of their own, ${of("borrowed").length} borrow it and ${of("none").length} have none`,
  );
  return lines;
}

function isRoom(space: PlanSpace): boolean {
  return !space.ofPlot && space.roofed;
}

/** Rooms with no wall between them, which share their daylight. */
class Joined {
  private readonly parent: Map<Id, Id>;

  constructor(ids: Id[]) {
    this.parent = new Map(ids.map((id) => [id, id]));
  }

  /** The room that stands for all those joined to this one. */
  of(id: Id): Id {
    let at = id;
    for (;;) {
      const next = this.parent.get(at);
      if (next === undefined || next === at) return at;
      at = next;
    }
  }

  join(a: Id, b: Id): void {
    this.parent.set(this.of(a), this.of(b));
  }
}

/** What lies at a point beyond a face of a wall. */
function beyondAt(layout: Layout, p: Point, z: number): Beyond {
  const spaces = spacesAt(layout, p, z);
  const room = spaces.find(isRoom);
  if (room !== undefined) return { is: "room", space: room.id };
  if (masonry(layout, segment(p, add(p, [0.01, 0])), z))
    return { is: "blocked", by: { kind: "masonry" } };
  const roof = roofOver(layout, p, z);
  if (roof !== undefined)
    return { is: "blocked", by: { kind: "roof", id: roof } };
  return underground(layout, p, z, spaces)
    ? { is: "blocked", by: { kind: "ground" } }
    : { is: "sky" };
}

/** The roof whose hollow, above the ceiling of a room beneath it, holds a point. */
function roofOver(layout: Layout, p: Point, z: number): Id | undefined {
  const { spaces, roofs } = layout.plan;
  const ceiled = spaces.some(
    (s) =>
      isRoom(s) &&
      s.ceilingTop !== undefined &&
      s.ceilingTop <= z + TOLERANCE &&
      holds(s.outline, s.box, p),
  );
  if (!ceiled) return undefined;
  return roofs.find(
    (r) => holds(r.outline, r.box, p) && r.heightAt(p) > z + TOLERANCE,
  )?.id;
}

/** Whether a point lies in the ground: below it, in no space and no shaft. */
function underground(
  layout: Layout,
  p: Point,
  z: number,
  spaces: PlanSpace[],
): boolean {
  if (z >= 0 || spaces.length > 0) return false;
  return !allHolders(layout.model).some((holder) =>
    [...holder.shafts.values()].some((shaft) => {
      const outline = shaft.outline.edges.map((e) =>
        edgeToPlot(holder.frame, e),
      );
      return (
        heightOut(holder.frame, shaft.from) <= z &&
        z <= heightOut(holder.frame, shaft.to) &&
        holds(outline, boxOf(outline), p)
      );
    }),
  );
}

/** Whether a short line in plan meets an outline or lies inside it. */
function meets(line: Edge, lineBox: Box, outline: readonly Edge[], box: Box) {
  return (
    boxesMeet(lineBox, box) &&
    (placePoint(line.start, outline) !== "outside" ||
      outline.some((edge) => meetings(line, edge).length > 0))
  );
}

/**
 * Whether the body of a wall, or a mass, stands on a line in plan at a height. A line in a room is
 * clear of the masses the room is hollowed from.
 */
function masonry(
  layout: Layout,
  line: Edge,
  z: number,
  inRoom = false,
): boolean {
  const box = boxOf([line]);
  return (
    layout.pieces.some((pieces) =>
      pieces.some(
        (piece) =>
          piece.base <= z &&
          z <= piece.top &&
          meets(line, box, piece.outline, piece.box),
      ),
    ) ||
    layout.plan.masses.some(
      (mass) =>
        !(inRoom && mass.mode === "subtractive") &&
        mass.bottom <= z &&
        z <= mass.top &&
        meets(line, box, mass.outline, mass.box),
    )
  );
}

/** The distance from an opening's centre to the face of its wall on a side. */
function faceOn(p: Placed, side: Side): number {
  if (p.masonry) return side === p.spot.near ? 0 : p.thickness;
  if (p.extent === undefined) return p.thickness / 2;
  return side === "left" ? p.extent[1] : -p.extent[0];
}

/**
 * What lies on each side of an opening, and what blocks it, where something stands close in front
 * of more than half of it on one side or the other.
 */
function through(
  layout: Layout,
  obstacles: Obstacle[],
  p: Placed,
): { left: Beyond; right: Beyond; by: Blocker[] } {
  const { tangent } = stationAt(p.stretch.edge, p.spot.at);
  const { width, height } = p.opening;
  const look = (side: Side) => {
    const out = across(p.stretch, p.spot.at, side);
    const face = faceOn(p, side);
    return ACROSS.flatMap((u) =>
      UP.map((v): Beyond => {
        const z = p.sill + v * height;
        const from = add(
          add(p.centre, scale(tangent, u * width)),
          scale(out, face + BEYOND),
        );
        const beyond = beyondAt(layout, from, z);
        if (beyond.is === "blocked") return beyond;
        const line = segment(from, add(from, scale(out, REACH - BEYOND)));
        const box = boxOf([line]);
        const obstacle = obstacles.find(
          (o) =>
            o.low <= z && z <= o.high && meets(line, box, o.outline, o.box),
        );
        if (obstacle !== undefined) return { is: "blocked", by: obstacle.by };
        if (masonry(layout, line, z, beyond.is === "room"))
          return { is: "blocked", by: { kind: "masonry" } };
        return beyond;
      }),
    );
  };
  const onLeft = look("left");
  const onRight = look("right");
  const by = new Map<string, Blocker>();
  let stopped = 0;
  for (const [i, l] of onLeft.entries()) {
    const stops = [l, onRight[i] as Beyond].filter((s) => s.is === "blocked");
    if (stops.length > 0) stopped++;
    for (const { by: blocker } of stops)
      by.set(blocker.id ?? blocker.kind, blocker);
  }
  const first = (side: Beyond[]) =>
    side.find((s) => s.is === "sky") ??
    side.find((s) => s.is === "room") ??
    (side[0] as Beyond);
  return {
    left: first(onLeft),
    right: first(onRight),
    by: stopped > onLeft.length / 2 ? [...by.values()] : [],
  };
}

/** An opening's width along its wall, in plan. */
function holeInPlan(p: Placed): Edge {
  const { tangent } = stationAt(p.stretch.edge, p.spot.at);
  const half = scale(tangent, p.opening.width / 2);
  return segment(add(p.centre, scale(half, -1)), add(p.centre, half));
}

/** What lies on the two sides of each length of a stretch that no wall stands on. */
function openSides(layout: Layout, stretch: Stretch): [Beyond, Beyond][] {
  const { length } = stretch.edge;
  return stretch.bands.flatMap((band) => {
    if (band.stands.is === "wall") return [];
    return [1 / 6, 1 / 2, 5 / 6].flatMap((share): [Beyond, Beyond][] => {
      const at = share * length;
      const base = heightAt(band.base, at);
      const top = band.top === undefined ? base + 2 : heightAt(band.top, at);
      if (top - base < OPEN) return [];
      const z =
        band.stands.is === "arcade"
          ? (band.stands.sill + band.stands.crown) / 2
          : base + Math.min((top - base) / 2, 1);
      const { point } = stationAt(stretch.edge, at);
      const reach = thicknessOf(band) / 2 + BEYOND;
      const side = (s: Side) =>
        beyondAt(layout, add(point, scale(across(stretch, at, s), reach)), z);
      return [[side("left"), side("right")]];
    });
  });
}

/** A point as a place where daylight enters. */
function spot(p: Point): Edge {
  return segment(p, add(p, [0.001, 0]));
}

/** The dormers and oculi of the roofs, each with a point of the room beneath it. */
function roofLights(layout: Layout): { at: Point; z: number; edge: Edge }[] {
  const surfaces = new Map(layout.plan.roofs.map((r) => [r.id, r]));
  return allHolders(layout.model).flatMap((holder) =>
    [...holder.roofs.values()].flatMap((roof) => {
      const surface = surfaces.get(roof.id);
      return surface === undefined ? [] : lightsOf(holder, roof, surface);
    }),
  );
}

function lightsOf(holder: Holder, roof: Roof, surface: RoofSurface) {
  const lights: { at: Point; z: number; edge: Edge }[] = [];
  if (roof.oculus !== undefined) {
    const at = centroid(surface.outline);
    lights.push({ at, z: surface.heightAt(at) - 0.1, edge: spot(at) });
  }
  for (const dormer of roof.dormers.values()) {
    const edge = surface.outline[dormer.edge];
    const slope = roof.slopes?.[dormer.edge];
    if (edge === undefined || !slope) continue;
    const { point, tangent } = stationAt(edge, dormer.at);
    const inward = left(tangent);
    const run =
      (dormer.sill - slope.eaves) / Math.tan((slope.pitch * Math.PI) / 180);
    const front = add(point, scale(inward, run));
    const half = scale(tangent, dormer.width / 2);
    const at = add(front, scale(inward, 0.3));
    lights.push({
      at,
      z: heightOut(holder.frame, dormer.sill) - 0.05,
      edge: segment(add(front, scale(half, -1)), add(front, half)),
    });
  }
  return lights;
}

/** The supports and fixtures that can stand in front of an opening. A barrier is a rail. */
function obstaclesOf(layout: Layout, placed: Placed[]): Obstacle[] {
  const obstacles: Obstacle[] = [];
  const push = (
    { id, kind }: Feature & { kind: string },
    outline: Edge[],
    low: number,
    height: number,
  ) =>
    obstacles.push({
      by: { kind: baseKind(kind), id },
      outline,
      box: boxOf(outline),
      low,
      high: low + height,
    });
  const { spaceById, roofs } = layout.plan;
  for (const holder of allHolders(layout.model)) {
    const foot = (base: number | undefined, space: Id | undefined) =>
      base !== undefined
        ? heightOut(holder.frame, base)
        : ((space === undefined ? undefined : spaceById.get(space)?.floor) ??
          heightOut(holder.frame, 0));
    for (const support of holder.supports.values()) {
      if (support.placing !== "free") continue;
      const outline = supportFootprint(support);
      if (outline === undefined) continue;
      push(
        support,
        outline.map((e) => edgeToPlot(holder.frame, e)),
        foot(support.base, support.in),
        support.height,
      );
    }
    for (const fixture of holder.fixtures.values()) {
      if (baseKind(fixture.kind) === "barrier") continue;
      const outline = fixtureFootprint(layout, placed, holder, fixture);
      if (outline === undefined) continue;
      const { placing } = fixture;
      const roof =
        placing.by === "position" && placing.roof !== undefined
          ? roofs.find((r) => r.id === placing.roof)
          : undefined;
      const low =
        roof !== undefined && fixture.base === undefined
          ? roof.heightAt(centroid(outline))
          : foot(fixture.base, placing.by === "edge" ? placing.on : fixture.in);
      push(fixture, outline, low, fixture.height);
    }
  }
  return obstacles;
}

/** The greatest distance from a point of a room's floor to the nearest of its lights. */
function farthest(layout: Layout, room: PlanSpace, lights: Edge[]): number {
  const interior = layout.interiors.get(room.id);
  const outline =
    sliceAt(interior, room.floor + TOLERANCE)?.outline ?? room.outline;
  const { min, max } = boxOf(outline);
  const steps = [0, 1].map((k) =>
    Math.min(
      MOST_STEPS,
      Math.max(
        1,
        Math.ceil(((max[k] as number) - (min[k] as number)) / SPACING),
      ),
    ),
  ) as [number, number];
  let most = 0;
  const measure = (p: Point) => {
    most = Math.max(most, Math.min(...lights.map((e) => distanceTo(e, p))));
  };
  for (const edge of outline) measure(edge.start);
  for (let i = 1; i < steps[0]; i++) {
    for (let j = 1; j < steps[1]; j++) {
      const p: Point = [
        min[0] + ((max[0] - min[0]) * i) / steps[0],
        min[1] + ((max[1] - min[1]) * j) / steps[1],
      ];
      if (placePoint(p, outline) !== "outside") measure(p);
    }
  }
  return most;
}
