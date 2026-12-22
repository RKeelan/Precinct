/** The occupied plan divided into members, and the floors, datum and storeys of each. */

import { highestTop } from "../bodies/interiors.ts";
import type { MemberRequest } from "../format/landmark.ts";
import {
  arrange,
  type Face,
  inRing,
  type Ring,
  ringSegments,
} from "../layout/arrangement.ts";
import { outlinePoints } from "../layout/facet.ts";
import { pointer } from "../model/pointer.ts";
import { overlap } from "../model/region.ts";
import { near, TOLERANCE } from "../model/tolerance.ts";
import type { Id } from "../model/types.ts";
import { distance, type Point } from "../model/vector.ts";
import type { PlanSpace } from "../walls/plan.ts";
import {
  absorbSlivers,
  areaOf,
  footOn,
  isSliver,
  offRing,
  type Polygon,
  polygonsOf,
  ringFault,
  show,
} from "./rings.ts";
import {
  layerOf,
  type Part,
  type Report,
  type Site,
  surfaceOf,
} from "./site.ts";

/** A member as the building alone gives it, without the finished height of its roofs. */
export interface MemberPlan {
  ring: Ring;
  datum: number;
  storeys: number;
  floorArea: number;
  /** The highest point of its masonry. */
  structure: number;
  /** The roofs over its spaces and masses. */
  roofs: ReadonlySet<Id>;
}

/** The share of a mass that makes it a member's own. A mass may be shared by several. */
const OWN_SHARE = 0.25;

/** Usable floors further apart than this are not taken for one storey unless the request says so. */
const SPLIT_LEVEL = 1.5;

/**
 * Divides the occupied plan, which is what `parts` cover, and works out each member. Leaves out the
 * members it reports something wrong with.
 */
export function membersOf(
  site: Site,
  parts: Part[],
  requests: Readonly<Record<Id, MemberRequest>>,
  report: Report,
): Map<Id, MemberPlan> {
  const members = new Map<Id, MemberPlan>();
  for (const [key, { ring, structure, roofs }] of divide(
    site,
    parts,
    requests,
    report,
  )) {
    const request = requests[key] ?? {};
    const path = pointer("/members", key);
    const inside = (p: Point) => inRing(p, ring);
    const spaces = site.context.bodies.plan.spaces.filter((space) =>
      site.floors.some((f) => f.space === space.id && inside(f.sample)),
    );
    const rooms = spaces.filter((space) => space.roofed);
    const usable = usableFloors(
      site,
      { key, path, spaces, rooms, ring },
      request,
      report,
    );
    if (usable === undefined) continue;
    const floors = storeyFloors(site, usable);
    const datum = datumOf(path, floors, request, report);
    if (datum === undefined) continue;
    const storeys = storeysOf(path, floors, request, report);
    if (storeys === undefined) continue;
    const floorArea = site.floors
      .filter(
        (f) =>
          usable.some((space) => space.id === f.space) &&
          layerOf(surfaceOf(site.context, f.feature)) !== "water",
      )
      .reduce((sum, f) => sum + areaOf(f), 0);
    members.set(key, { ring, datum, storeys, floorArea, structure, roofs });
  }
  return members;
}

/** The occupied plan, as the polygons that enclose what the parts cover. */
export function occupiedPlan(parts: readonly Part[]): Polygon[] {
  const faces = cellsOf(parts, []);
  const occupied = absorbSlivers(
    faces,
    faces.map((face) => partsAt(parts, face.sample).length > 0),
    false,
  );
  return polygonsOf([faces.filter((_, i) => occupied[i])])[0] as Polygon[];
}

function cellsOf(parts: readonly Part[], regions: readonly Ring[]): Face[] {
  return arrange(ringSegments([...parts.map((part) => part.ring), ...regions]));
}

function partsAt(parts: readonly Part[], p: Point): Part[] {
  return parts.filter((part) => inRing(p, part.ring));
}

type Claims = (face: Face, parts: Part[]) => boolean;

type Division = Pick<MemberPlan, "ring" | "structure" | "roofs">;

function divide(
  site: Site,
  parts: Part[],
  requests: Readonly<Record<Id, MemberRequest>>,
  report: Report,
): Map<Id, Division> {
  let faulty = false;
  const fail: Report = (...finding) => {
    faulty = true;
    report(...finding);
  };
  const buildings = new Set(parts.map((part) => part.building));
  const claims = new Map<Id, Claims>();
  const ofBuilding =
    (building: Id): Claims =>
    (_, at) =>
      at.some((part) => part.building === building);
  const corners = Object.values(requests).some((m) => m.region !== undefined)
    ? cellsOf(parts, []).flatMap((face) => [face.outer, ...face.holes])
    : [];
  const regions: Ring[] = [];
  for (const [key, { region }] of Object.entries(requests)) {
    const path = pointer("/members", key);
    if (region === undefined) {
      if (buildings.has(key)) claims.set(key, ofBuilding(key));
      else
        fail(
          path,
          `state "region": no building "${key}" gives the member its ring`,
        );
      continue;
    }
    const fault =
      ringFault(region, "anticlockwise") && ringFault(region, "clockwise");
    if (fault !== undefined) {
      fail(pointer(path, "region"), fault);
      continue;
    }
    const ring = region.map((p) => snap(p, corners));
    regions.push(ring);
    claims.set(key, (face) => inRing(face.sample, ring));
  }
  if (faulty) return new Map();

  const faces = cellsOf(parts, regions);
  const at = faces.map((face) => partsAt(parts, face.sample));
  const wide = faces.map((face) => !isSliver(face));
  const claimants = (i: number): Id[] =>
    at[i]?.length
      ? [...claims].flatMap(([key, claim]) =>
          claim(faces[i] as Face, at[i] as Part[]) ? [key] : [],
        )
      : [];
  // A building no member of the request reaches is a member of its own.
  const reached = new Set(
    faces.flatMap((_, i) =>
      wide[i] && claimants(i).length > 0
        ? (at[i] as Part[]).map((part) => part.building)
        : [],
    ),
  );
  for (const building of buildings)
    if (!reached.has(building) && !claims.has(building))
      claims.set(building, ofBuilding(building));

  const reported = new Set<string>();
  const labels = faces.map((face, i) => {
    const keys = claimants(i);
    if (!wide[i] || !at[i]?.length || keys.length === 1) return keys[0];
    const near = show(face.sample);
    const subject = keys.join();
    if (!reported.has(subject)) {
      reported.add(subject);
      if (keys.length === 0)
        fail(
          "/members",
          `the regions leave out part of building "${at[i]?.[0]?.building}", near ${near}`,
        );
      else
        fail(
          pointer("/members", keys[0] as Id, "region"),
          `members ${keys.map((k) => `"${k}"`).join(" and ")} both cover the plan near ${near}; state a region for each that leaves out the other`,
        );
    }
    return undefined;
  });
  if (faulty) return new Map();

  const owners = absorbSlivers(faces, labels, undefined);
  const keys = [...claims.keys()];
  const polygons = polygonsOf(
    keys.map((key) => faces.filter((_, i) => owners[i] === key)),
  );
  const members = new Map<Id, Division>();
  const massArea = new Map<Id, number>();
  const cells = faces.flatMap((face, i): Cell[] =>
    wide[i] ? [{ face, parts: at[i] as Part[], owner: owners[i] }] : [],
  );
  for (const { face, parts } of cells)
    for (const { what } of parts)
      if (what.is === "mass")
        massArea.set(what.id, (massArea.get(what.id) ?? 0) + areaOf(face));
  keys.forEach((key, k) => {
    const [polygon, ...others] = polygons[k] as Polygon[];
    const path = pointer("/members", key, "region");
    if (polygon === undefined) {
      fail(path, "holds no part of the occupied plan");
    } else if (others.length > 0) {
      fail(
        path,
        `the member stands in ${others.length + 1} separate parts, near ${[polygon, ...others].map((p) => show(p.outer[0] as Point)).join(" and ")}; make each a member with a region`,
      );
    } else if (polygon.holes.length > 0) {
      fail(
        path,
        `the member encloses an open court near ${show(polygon.holes[0]?.[0] as Point)}; divide the ranges round it into members, each with a region`,
      );
    } else {
      members.set(key, {
        ring: polygon.outer,
        ...builtOn(
          site,
          cells.filter((cell) => cell.owner === key),
          massArea,
        ),
      });
    }
  });
  return members;
}

interface Cell {
  face: Face;
  parts: Part[];
  owner: Id | undefined;
}

/**
 * What a member that holds `cells` has of its own, whichever side of a shared wall its boundary
 * runs along: its masses, its walls to the height its own spaces need, and the roofs over those
 * spaces and masses.
 */
function builtOn(
  site: Site,
  cells: Cell[],
  massArea: ReadonlyMap<Id, number>,
): Pick<MemberPlan, "structure" | "roofs"> {
  const { plan } = site.context.bodies;
  const held = new Map<Id, number>();
  for (const { face, parts } of cells)
    for (const { what } of parts)
      if (what.is === "mass")
        held.set(what.id, (held.get(what.id) ?? 0) + areaOf(face));
  const isOwn = (id: Id) =>
    (held.get(id) ?? 0) >= OWN_SHARE * (massArea.get(id) as number);
  const spaces = new Set<Id>();
  const covered: Face[] = [];
  for (const { face, parts } of cells) {
    const of = { wall: -Infinity, mass: -Infinity, space: -Infinity };
    for (const { what, top = 0 } of parts) {
      if (what.is === "space") of.space = Math.max(of.space, what.floor);
      else if (what.is !== "mass") of.wall = Math.max(of.wall, top);
      else if (isOwn(what.id)) of.mass = Math.max(of.mass, top);
    }
    // Within the thickness of a wall, a space's outline is not the space itself.
    if (Math.max(of.space, of.mass) < of.wall - TOLERANCE) continue;
    if (Math.max(of.space, of.mass) === -Infinity) continue;
    covered.push(face);
    for (const { what } of parts) if (what.is === "space") spaces.add(what.id);
  }
  const reach = (part: Part): number[] => {
    const { what, top } = part;
    if (top === undefined || !Number.isFinite(top) || what.is === "fill")
      return [];
    if (what.is === "mass") return isOwn(what.id) ? [top] : [];
    if (what.is !== "wall" || what.between.every((id) => spaces.has(id)))
      return [top];
    const own = what.between.filter((id) => spaces.has(id));
    return own.map((id) =>
      Math.min(top, highestTop(plan, plan.spaceById.get(id) as PlanSpace)),
    );
  };
  return {
    structure: cells
      .flatMap(({ parts }) => parts.flatMap(reach))
      .reduce((a, b) => Math.max(a, b), 0),
    roofs: new Set(
      plan.roofs.flatMap(({ id, outline }) => {
        const ring = outlinePoints(outline, "full");
        return covered.some((face) => meet(face, ring)) ? [id] : [];
      }),
    ),
  };
}

/** Whether a cell and a ring have some of the plan in common. */
function meet(cell: Face, ring: Ring): boolean {
  return arrange(ringSegments([cell.outer, ...cell.holes, ring])).some(
    (face) =>
      !isSliver(face) &&
      inRing(face.sample, ring) &&
      inRing(face.sample, cell.outer) &&
      !cell.holes.some((hole) => inRing(face.sample, hole)),
  );
}

/** A point of a region, moved to a corner or a face of the plan that lies within the tolerance. */
function snap(p: Point, rings: Ring[]): Point {
  let corner: Point | undefined;
  let face: Point | undefined;
  for (const ring of rings)
    for (const [i, a] of ring.entries()) {
      if (distance(a, p) <= distance(corner ?? [Infinity, 0], p)) corner = a;
      const foot = footOn(p, a, ring[(i + 1) % ring.length] as Point);
      if (distance(foot, p) <= distance(face ?? [Infinity, 0], p)) face = foot;
    }
  for (const q of [corner, face])
    if (q !== undefined && distance(q, p) <= TOLERANCE) return q;
  return p;
}

interface Place {
  key: Id;
  path: string;
  /** The buildings' spaces with a floor in the member. */
  spaces: PlanSpace[];
  /** Those of them with a ceiling. */
  rooms: PlanSpace[];
  ring: Ring;
}

/** The spaces whose floors are usable, as the request states them or as the geometry makes plain. */
function usableFloors(
  site: Site,
  { key, path, spaces, rooms, ring }: Place,
  request: MemberRequest,
  report: Report,
): PlanSpace[] | undefined {
  const { plan } = site.context.bodies;
  const { floors } = request;
  let faulty = false;
  const fail: Report = (...finding) => {
    faulty = true;
    report(...finding);
  };
  if (floors === undefined) {
    const why = (space: PlanSpace) =>
      !site.context.enclosed.has(space.id)
        ? "is open to the air"
        : space.floor < -TOLERANCE
          ? "is below the ground"
          : undefined;
    const doubtful = rooms.flatMap((space) => {
      const reason = why(space);
      return reason === undefined ? [] : [`"${space.id}" ${reason}`];
    });
    if (doubtful.length > 0)
      fail(
        path,
        `state "floors", the spaces whose floors are usable: ${doubtful.join(", ")}`,
      );
  }
  const usable =
    floors?.flatMap((id, i): PlanSpace[] => {
      const at = pointer(path, "floors", i);
      const space = plan.spaceById.get(id);
      if (space === undefined) fail(at, `there is no space "${id}"`);
      else if (space.ofPlot)
        fail(at, `"${id}" is a space of the plot, not of a building`);
      else if (!spaces.includes(space))
        fail(at, `the floor of "${id}" is not in member "${key}"`);
      else return [space];
      return [];
    }) ?? rooms;
  for (const space of usable) {
    const across = site.floors.find(
      (f) =>
        f.space === space.id &&
        f.outer.some((p) => !inRing(p, ring) && offRing(p, ring) > TOLERANCE),
    );
    if (across !== undefined)
      fail(
        pointer(path, "region"),
        `the floor of "${space.id}" lies partly outside the member`,
      );
  }
  return faulty ? undefined : usable;
}

/**
 * The usable floors of the storeys above the ground, from the lowest up. A storey is above the
 * ground if most of its height is, though its floor may be below.
 */
function storeyFloors(site: Site, usable: PlanSpace[]): PlanSpace[] {
  const { plan } = site.context.bodies;
  return usable
    .filter((space) => space.floor + highestTop(plan, space) > 0)
    .sort((a, b) => a.floor - b.floor);
}

/** The height of floor zero: the lowest of `floors` or, where there are none, what is stated. */
function datumOf(
  path: string,
  floors: PlanSpace[],
  { datum }: MemberRequest,
  report: Report,
): number | undefined {
  const lowest = floors[0]?.floor;
  if (lowest === undefined) {
    if (datum === undefined)
      report(
        path,
        'state "datum": the member has no usable floor above the ground',
      );
    return datum;
  }
  if (datum === undefined || near(datum, lowest)) return lowest;
  report(
    pointer(path, "datum"),
    `floor zero is at ${Math.round(lowest * 1000) / 1000} m, the lowest usable floor above the ground`,
  );
  return undefined;
}

/** How many storeys `floors` make, from the lowest up. */
function storeysOf(
  path: string,
  floors: PlanSpace[],
  { storeys }: MemberRequest,
  report: Report,
): number | undefined {
  if (floors.length === 0) {
    if (storeys === undefined)
      report(
        path,
        'state "storeys": the member has no usable floor above the ground',
      );
    return storeys;
  }
  const { counts, rank } = stacks(floors);
  const most = Math.max(...counts);
  const least = Math.min(...counts);
  const split = floors.some((a, i) =>
    floors.some(
      (b, j) => rank[i] === rank[j] && b.floor - a.floor > SPLIT_LEVEL,
    ),
  );
  if (storeys === undefined) {
    if (least === most && !split) return most;
    report(
      path,
      least === most
        ? 'state "storeys": usable floors that do not stand over one another are at different levels'
        : `state "storeys": the usable floors stand ${least} deep in one place and ${most} in another`,
    );
    return undefined;
  }
  const heights = floors.filter(
    (space, i) =>
      i === 0 || !near(space.floor, (floors[i - 1] as PlanSpace).floor),
  ).length;
  if (storeys >= most && storeys <= heights) return storeys;
  report(
    pointer(path, "storeys"),
    storeys < most
      ? `the usable floors stand ${most} deep, more than ${storeys}`
      : `the usable floors are at ${heights} ${heights === 1 ? "height" : "different heights"}, fewer than ${storeys}`,
  );
  return undefined;
}

/**
 * For floors from the lowest up, how many of them stand over one another where each lies, and its
 * place from the bottom among those.
 */
function stacks(floors: PlanSpace[]): { counts: number[]; rank: number[] } {
  const over = floors.map((upper) =>
    floors.flatMap((lower, j) =>
      upper.floor > lower.floor + TOLERANCE &&
      overlap(upper.outline, lower.outline)
        ? [j]
        : [],
    ),
  );
  const rank: number[] = [];
  over.forEach((lower, i) => {
    rank[i] = 1 + Math.max(0, ...lower.map((j) => rank[j] as number));
  });
  const above = floors.map(() => 1);
  for (let i = floors.length - 1; i >= 0; i--)
    for (const j of over[i] as number[])
      above[j] = Math.max(above[j] as number, 1 + (above[i] as number));
  return {
    counts: rank.map((r, i) => r + (above[i] as number) - 1),
    rank,
  };
}
