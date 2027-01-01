/**
 * What a placement record is worked out from: the masonry and roofed spaces of the buildings, their
 * floors, the open ground and the public entrances, in the plot's frame and z at full detail.
 */

import { publicEntrances } from "../bodies/entrance-checks.ts";
import { highestTop } from "../bodies/interiors.ts";
import type { Placed } from "../bodies/opening-checks.ts";
import type { Finding } from "../findings.ts";
import type { Ring } from "../layout/arrangement.ts";
import {
  buildingFor,
  type Context,
  contextOf,
  holderFor,
} from "../layout/context.ts";
import { outlinePoints } from "../layout/facet.ts";
import {
  type FloorRegion,
  makeFloors,
  makeGround,
  planShafts,
  type VisitFloor,
} from "../layout/floors.ts";
import { cavityPlanOf } from "../layout/placements.ts";
import { type Mapping, type Owner, Shell } from "../layout/shell.ts";
import type { Side, Vec3 } from "../look.ts";
import type { Edge } from "../model/edges.ts";
import { baseKind } from "../model/holders.ts";
import { coincide, TOLERANCE } from "../model/tolerance.ts";
import type { BuildingModel, Id } from "../model/types.ts";
import type { Point } from "../model/vector.ts";
import type { CoverageLayer } from "./types.ts";

/** Notes something the request must state, or states wrongly, at a JSON Pointer in it. */
export type Report = (path: string, message: string, feature?: string) => void;

/** A report that adds to a list of findings. */
export function reportTo(findings: Finding[]): Report {
  return (path, message, feature) => {
    findings.push({
      category: "consistency",
      path,
      message,
      ...(feature === undefined ? {} : { feature }),
    });
  };
}

/** A piece of a building's masonry, or one of its roofed spaces, that rises above the ground. */
export interface Part {
  building: Id;
  ring: Ring;
  /** The heights the masonry stands between. A space has none of its own. */
  base?: number;
  top?: number;
  what: Matter;
}

/** What a part is. A wall has the buildings' spaces on either side of it, at any height. */
export type Matter =
  | { is: "wall"; between: Id[] }
  | { is: "fill" }
  | { is: "mass"; id: Id }
  | { is: "space"; id: Id; floor: number };

/** A triangle of the open ground, or of an outdoor floor no higher than it. */
export interface GroundFace {
  /** The space or area it is the floor of, or the plot. */
  feature: string;
  layer: CoverageLayer;
  points: [Vec3, Vec3, Vec3];
}

export interface Site {
  context: Context;
  parts: Part[];
  /** Every level patch of a building's floors. */
  floors: FloorRegion[];
  ground: GroundFace[];
  entrances: Placed[];
}

/** Keeps the upward faces of the shell as they are written, before they are rounded for a mesh. */
class Upward extends Shell {
  readonly faces: { owner: Owner; points: [Vec3, Vec3, Vec3] }[] = [];

  override triangles(
    owner: Owner,
    triangles: readonly (readonly [Vec3, Vec3, Vec3])[],
    normal: Vec3,
    _mapping: Mapping,
  ): void {
    if (normal[2] <= 0) return;
    for (const [a, b, c] of triangles)
      this.faces.push({ owner, points: [a, b, c] });
  }
}

export function siteOf(model: BuildingModel): Site {
  const context = contextOf(model, "full");
  const floors: FloorRegion[] = [];
  const ground = groundOf(context, (region) => {
    if (context.bodies.plan.spaceById.get(region.space)?.ofPlot === false)
      floors.push(region);
  });
  return {
    context,
    parts: partsOf(context),
    floors,
    ground,
    entrances: publicEntrances(context.bodies, context.placed),
  };
}

/** The ground the plan supplies with the interior curves divided into longer chords. */
export function reducedGround(model: BuildingModel): GroundFace[] {
  return groundOf(contextOf(model, "reduced", true));
}

function groundOf(context: Context, visit?: VisitFloor): GroundFace[] {
  context.cavityPlan = cavityPlanOf(context);
  const shell = new Upward();
  const shafts = planShafts(context);
  makeFloors(context, shell, shafts, visit);
  makeGround(context, shell, shafts, visit);
  return shell.faces.flatMap(({ owner, points }) =>
    isGround(context, owner, points[0][2])
      ? [
          {
            feature: owner.feature,
            layer: layerOf(surfaceOf(context, owner.feature)),
            points,
          },
        ]
      : [],
  );
}

function partsOf(context: Context): Part[] {
  const { model, bodies } = context;
  const parts: Part[] = [];
  const add = (
    feature: string,
    outline: readonly Edge[],
    [base, top]: [number, number],
    what: Matter,
  ) => {
    const building = buildingFor(context, feature);
    if (building === model.id || top <= TOLERANCE) return;
    parts.push({
      building,
      ring: outlinePoints(outline, "full"),
      ...(what.is === "space" ? {} : { base, top }),
      what,
    });
  };
  const { plan, walls } = bodies;
  for (const { body, outline, base, top } of bodies.pieces.flat()) {
    const edges = walls.stretches[body.stretch]?.edges ?? [];
    const between = edges.flatMap(({ space }) =>
      plan.spaceById.get(space)?.ofPlot === false ? [space] : [],
    );
    add(body.name, outline, [base, top], { is: "wall", between });
  }
  for (const { name, outline, base, top } of bodies.fills)
    add(name, outline, [base, top ?? Number.POSITIVE_INFINITY], { is: "fill" });
  for (const { id, outline, bottom, top } of plan.masses)
    add(id, outline, [bottom, top], { is: "mass", id });
  for (const space of plan.spaces) {
    const { id, floor, outline } = space;
    if (space.roofed)
      add(id, outline, [floor, highestTop(plan, space)], {
        is: "space",
        id,
        floor,
      });
  }
  return weld(parts);
}

/**
 * The parts with one point for the corners that coincide, so that members share it exactly. Two
 * walls that meet almost in line work out the corner between them a little apart.
 */
function weld(parts: Part[]): Part[] {
  const corners: Point[] = [];
  return parts.map((part) => {
    const ring = part.ring.map((p) => {
      const known = corners.find((q) => coincide(p, q));
      if (known === undefined) corners.push(p);
      return known ?? p;
    });
    return { ...part, ring: ring.filter((p, i) => p !== ring.at(i - 1)) };
  });
}

/**
 * Whether an upward face of the shell is open ground: the plot's own surface and the floors of its
 * spaces, and the floor of a building's outdoor space where it is no higher than the ground.
 */
export function isGround(
  context: Context,
  { feature, part, side }: { feature: string; part: string; side: Side },
  z: number,
): boolean {
  if (part !== "ground" && part !== "floor") return false;
  if (side === "inside") return false;
  return holderFor(context, feature).sort === "plot" || z <= TOLERANCE;
}

/** The layer of the receiver's surfaces that a surface kind belongs to. */
export function layerOf(surface: string): CoverageLayer {
  switch (baseKind(surface)) {
    case "water":
      return "water";
    case "stone":
    case "tile":
    case "timber":
      return "paving";
    default:
      return "ground";
  }
}

/** The surface kind of the ground or floor a feature supplies. */
export function surfaceOf(context: Context, feature: Id): string {
  const { model } = context;
  const holder = holderFor(context, feature);
  const entry = model.features.get(feature);
  const space = holder.spaces.get(entry?.parent ?? feature);
  if (space === undefined) return model.plot.surface;
  return (
    space.areas.get(feature)?.surface ??
    space.surface ??
    holder.defaults.surface
  );
}
