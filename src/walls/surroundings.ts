/**
 * What lies along a stretch, and on which side: the spaces with an edge on it, the spaces whose
 * outline contains it, and the masses and roofs beside or over it.
 *
 * A stretch is cut where space and roof outlines meet it, and at mass edges where slab bearing
 * can change. The surroundings that govern it are found at its middle.
 */

import { type Edge, stationAt } from "../model/edges.ts";
import { distanceAlong, distanceTo, placePoint } from "../model/region.ts";
import { dot, type Point } from "../model/vector.ts";
import { type Box, inBox } from "./box.ts";
import {
  type Plan,
  type PlanMass,
  type PlanSpace,
  spacesNear,
} from "./plan.ts";
import type { Profile } from "./profiles.ts";
import { type RoofSurface, surfaceAlong } from "./roofs.ts";
import type { Side, StretchEdge } from "./types.ts";

/** Where an outline lies against a stretch: to one side, with an edge along it, or over it. */
export type Placement = Side | "both";

export interface EdgeSpace {
  space: PlanSpace;
  side: Side;
  edge: StretchEdge;
}

export interface Surroundings {
  edge: Edge;
  length: number;
  /** The spaces with an edge on the stretch. */
  edgeSpaces: EdgeSpace[];
  /** The spaces of buildings whose outline contains the stretch, which have no edge on it. */
  containing: PlanSpace[];
  masses: { mass: PlanMass; on: Placement }[];
  /** The roofs whose outline has an edge on the stretch or contains it, with their surface along it. */
  roofs: { roof: RoofSurface; on: Placement; surface: Profile }[];
}

/** Whether something placed so lies on `side` of a stretch. */
export function lies(on: Placement, side: Side): boolean {
  return on === "both" || on === side;
}

/**
 * Where an outline lies against a stretch whose middle and tangent there are given: `"both"` where
 * it contains the stretch, the side it lies on where it has an edge along it, and `undefined`
 * where it lies apart. An outline lies to the left of each of its edges.
 */
export function placementOf(
  outline: readonly Edge[],
  box: Box,
  middle: Point,
  tangent: Point,
): Placement | undefined {
  if (!inBox(box, middle)) return undefined;
  const placing = placePoint(middle, outline);
  if (placing === "inside") return "both";
  if (placing === "outside") return undefined;
  let nearest: Edge | undefined;
  let gap = Number.POSITIVE_INFINITY;
  for (const e of outline) {
    const d = distanceTo(e, middle);
    if (d < gap) {
      gap = d;
      nearest = e;
    }
  }
  if (nearest === undefined) return undefined;
  const along = stationAt(nearest, distanceAlong(nearest, middle)).tangent;
  return dot(along, tangent) > 0 ? "left" : "right";
}

/** What lies along a stretch. */
export function surroundingsOf(
  plan: Plan,
  edge: Edge,
  edgeSpaces: EdgeSpace[],
): Surroundings {
  const { point: middle, tangent } = stationAt(edge, edge.length / 2);
  const onEdge = new Set(edgeSpaces.map((e) => e.space.id));
  const containing = spacesNear(plan, { min: middle, max: middle }).filter(
    (s) =>
      !s.ofPlot &&
      !onEdge.has(s.id) &&
      placementOf(s.outline, s.box, middle, tangent) === "both",
  );
  const masses = plan.masses.flatMap((mass) => {
    const on = placementOf(mass.outline, mass.box, middle, tangent);
    return on === undefined ? [] : [{ mass, on }];
  });
  const roofs = plan.roofs.flatMap((roof) => {
    const on = placementOf(roof.outline, roof.box, middle, tangent);
    return on === undefined
      ? []
      : [{ roof, on, surface: surfaceAlong(roof, edge) }];
  });
  return { edge, length: edge.length, edgeSpaces, containing, masses, roofs };
}
