/**
 * What the layout works from: the derived walls, their bodies and junctions, the clear interiors
 * of the spaces and the openings placed on the walls, all in the plot's frame and z, with the
 * marks of the spaces and a way to tell what lies beyond a face.
 */

import type { Side } from "../look.ts";
import { layoutOf } from "../bodies/derive.ts";
import type { Layout as Bodies } from "../bodies/layout.ts";
import { type Placed, placeAll } from "../bodies/opening-checks.ts";
import { topAt } from "../bodies/interiors.ts";
import { masonryAt } from "../bodies/spots.ts";
import { lowest } from "../walls/profiles.ts";
import { overlap, placePoint } from "../model/region.ts";
import { type Edge, stationAt } from "../model/edges.ts";
import { edgeToPlot } from "../model/frames.ts";
import { holderById } from "../model/queries.ts";
import type { BuildingModel, Holder, Id } from "../model/types.ts";
import { add, left, type Point, scale } from "../model/vector.ts";
import { boxesMeet, holds } from "../walls/box.ts";
import { deriveWalls } from "../walls/derive.ts";
import type { PlanSpace } from "../walls/plan.ts";
import { ceilingBeneath } from "../walls/slabs.ts";
import { type Lod, outlinePoints } from "./facet.ts";
import { ringArea } from "./arrangement.ts";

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
  placed: Placed[];
  /** The underside of each space's floor slab, in the plot's z. A space of the plot has none. */
  undersides: Map<Id, number>;
  /** The spaces that are enclosed: roofed, with no chain of joined spaces to the open air. */
  enclosed: Set<Id>;
  /** Notes something the file uses that is not built, once for each feature and description. */
  unbuilt(feature: Id, what: string): void;
  unbuilts: Unbuilt[];
}

/** The context of a model's layout at a level of detail. */
export function contextOf(model: BuildingModel, lod: Lod): Context {
  const walls = deriveWalls(model).walls;
  const { layout: bodies } = layoutOf(model, walls, () => {});
  const placed = placeAll(bodies);
  const unbuilts: Unbuilt[] = [];
  const seen = new Set<string>();
  const context: Context = {
    model,
    lod,
    bodies,
    placed,
    undersides: undersidesOf(bodies),
    enclosed: new Set(),
    unbuilt(feature, what) {
      const key = `${feature}\u0000${what}`;
      if (seen.has(key)) return;
      seen.add(key);
      unbuilts.push({ feature, what });
    },
    unbuilts,
  };
  context.enclosed = enclosedSpaces(context);
  return context;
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
      ceilingBeneath(space, beneath, under) ??
        space.floor - space.holder.defaults.floor,
    );
  }
  return undersides;
}

/** The holder of a feature. */
export function holderFor(context: Context, id: Id): Holder {
  const entry = context.model.features.get(id);
  const holder =
    entry === undefined ? undefined : holderById(context.model, entry.holder);
  return holder ?? context.model.plot;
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
      const away = scale(left(tangent), l === undefined ? 0.01 : -0.01);
      const found = beyond(context, add(point, away), base + 0.01);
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
 * What lies at a point and height, seen from a face: a space whose extent holds it, the open air,
 * or something that hides the face there, such as a slab, masonry or the ground.
 */
export function beyond(context: Context, p: Point, z: number): Beyond {
  const { plan } = context.bodies;
  for (const range of masonryAt(context.bodies, p)) {
    if (range[0] < z - 1e-6 && z < range[1] - 1e-6) return { is: "hidden" };
  }
  let open: PlanSpace | undefined;
  for (const space of plan.spaces) {
    if (!holds(space.outline, space.box, p)) continue;
    if (space.ofPlot) {
      open ??= space;
      continue;
    }
    const underside = context.undersides.get(space.id) ?? space.floor;
    const floor = floorAt(space, p);
    const lowest = Math.min(space.floor, floor);
    if (z >= Math.min(underside, lowest) - 1e-6 && z < floor) {
      return { is: "hidden" };
    }
    if (z >= lowest && z <= topAt(plan, space, p) + 1e-6) {
      return { is: "space", space, side: markOf(context, space.id) };
    }
  }
  if (open !== undefined) {
    return z < floorAt(open, p)
      ? { is: "hidden" }
      : { is: "space", space: open, side: markOf(context, open.id) };
  }
  return z < 0 ? { is: "hidden" } : { is: "air" };
}

/** A floor area of a space, in the plot's frame and z. */
interface AreaOutline {
  outline: Edge[];
  ring: Point[];
  floor: number;
  size: number;
}

const areaOutlines = new WeakMap<PlanSpace, AreaOutline[]>();

/** The floor areas of a space, in the plot's frame and z. */
export function areasIn(space: PlanSpace): AreaOutline[] {
  let areas = areaOutlines.get(space);
  if (areas === undefined) {
    areas = [...space.space.areas.values()].map((area) => {
      const outline = area.outline.edges.map((e) =>
        edgeToPlot(space.holder.frame, e),
      );
      const ring = outlinePoints(outline, "full");
      return {
        outline,
        ring,
        floor: area.floor + space.datum,
        size: Math.abs(ringArea(ring)),
      };
    });
    areaOutlines.set(space, areas);
  }
  return areas;
}

/** The floor of a space at a point: that of the smallest of its areas there, or its own. */
export function floorAt(space: PlanSpace, p: Point): number {
  let found: AreaOutline | undefined;
  for (const area of areasIn(space)) {
    if (placePoint(p, area.outline) !== "inside") continue;
    if (found === undefined || area.size < found.size) found = area;
  }
  return found?.floor ?? space.floor;
}

/** The mark a face takes from what lies beyond it, or `undefined` where it is hidden. */
export function markBeyond(
  context: Context,
  p: Point,
  z: number,
): Side | undefined {
  const found = beyond(context, p, z);
  if (found.is === "hidden") return undefined;
  return found.is === "space" ? found.side : "outside";
}

/** The heights at which what lies beyond a face may change: floors, slabs, ceilings and the ground. */
export function heightsOfChange(context: Context): number[] {
  const heights = new Set<number>([0]);
  for (const space of context.bodies.plan.spaces) {
    heights.add(space.floor);
    for (const area of areasIn(space)) heights.add(area.floor);
    if (space.ceilingTop !== undefined) heights.add(space.ceilingTop);
    const underside = context.undersides.get(space.id);
    if (underside !== undefined) heights.add(underside);
  }
  return [...heights].sort((a, b) => a - b);
}
