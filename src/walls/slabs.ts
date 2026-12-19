/**
 * The undersides of floor slabs, as building.md's Floors section fixes them. At each point, a
 * space's slab reaches down to the `top` of the ceiling kind of the space beneath, or to the top of
 * the mass beneath, which for a space on a solid level is its podium. Where neither lies beneath,
 * it is `defaults.floor` thick, and its underside is no lower than any roof beneath it. A space of
 * the plot has no slab: its floor is the ground's.
 */

import { TOLERANCE } from "../model/tolerance.ts";
import { placePoint } from "../model/region.ts";
import type { Point } from "../model/vector.ts";
import { inBox } from "./box.ts";
import type { Plan, PlanMass, PlanSpace } from "./plan.ts";
import { highest, level, type Profile, upper } from "./profiles.ts";
import { lies, placementOf, type Surroundings } from "./surroundings.ts";
import type { Side } from "./types.ts";

/** Whether the space can supply a ceiling or interrupt a lower ceiling's bearing. */
export function affectsSlabBearing(
  space: PlanSpace,
  other: PlanSpace,
): boolean {
  return (
    !other.ofPlot &&
    other.floor < space.floor - TOLERANCE &&
    (other.ceilingTop === undefined ||
      other.ceilingTop <= space.floor + TOLERANCE)
  );
}

/**
 * The height a space's slab reaches down to over a ceiling or a mass, from the spaces and masses
 * that lie at a point, or `undefined` where neither lies beneath. The space beneath is the
 * nearest below the floor: a ceiling further down, under a space open to its roof or the sky,
 * does not carry the slab.
 */
export function ceilingBeneath(
  space: PlanSpace,
  spaces: PlanSpace[],
  masses: PlanMass[],
): number | undefined {
  // A space on a solid level stands on the mass of its podium, whose top is its floor.
  let top = space.podium ? space.floor : Number.NEGATIVE_INFINITY;
  let open = Number.NEGATIVE_INFINITY;
  for (const other of spaces) {
    if (!affectsSlabBearing(space, other)) continue;
    if (other.ceilingTop === undefined) open = Math.max(open, other.floor);
    else {
      top = Math.max(top, other.ceilingTop);
    }
  }
  for (const mass of masses) {
    if (mass.top <= space.floor + TOLERANCE) top = Math.max(top, mass.top);
  }
  return top > Number.NEGATIVE_INFINITY && top >= open ? top : undefined;
}

export function unsupportedUnderside(space: PlanSpace): number {
  return space.floor - space.holder.defaults.floor;
}

/** Whether a mass can change the height of a slab edge at this point. */
export function changesBearing(
  plan: Plan,
  mass: PlanMass,
  p: Point,
  tangent: Point,
): boolean {
  const masses = plan.masses.filter(
    (m) =>
      m !== mass && inBox(m.box, p) && placePoint(p, m.outline) === "inside",
  );
  return (["left", "right"] as const).some((side) => {
    const spaces = plan.spaces.filter(({ outline, box }) => {
      const on = placementOf(outline, box, p, tangent);
      return on !== undefined && lies(on, side);
    });
    return spaces.some((space) => {
      if (space.ofPlot || mass.top > space.floor + TOLERANCE) return false;
      const before = ceilingBeneath(space, spaces, masses);
      const after = ceilingBeneath(space, spaces, [...masses, mass]);
      if (before === after) return false;
      const fallback = unsupportedUnderside(space);
      if (Math.abs((before ?? fallback) - (after ?? fallback)) > 1e-9)
        return true;
      // A roof can raise the unsupported underside above its default height.
      return (
        before === undefined &&
        plan.roofs.some((roof) => {
          const on = placementOf(roof.outline, roof.box, p, tangent);
          const height = roof.heightAt(p);
          return (
            on !== undefined &&
            lies(on, side) &&
            height > fallback + 1e-9 &&
            height <= space.floor + TOLERANCE
          );
        })
      );
    });
  });
}

/** The underside of a space's slab along a stretch, on the side of it that `side` names. */
export function slabUnderside(
  around: Surroundings,
  space: PlanSpace,
  side: Side,
): Profile {
  if (space.ofPlot) return level(around.length, space.floor);
  const spaces = [
    ...around.edgeSpaces.filter((e) => e.side === side).map((e) => e.space),
    ...around.containing,
  ];
  const masses = around.masses
    .filter((m) => lies(m.on, side))
    .map((m) => m.mass);
  const top = ceilingBeneath(space, spaces, masses);
  if (top !== undefined) return level(around.length, top);
  let underside = level(around.length, unsupportedUnderside(space));
  for (const roof of around.roofs) {
    if (
      lies(roof.on, side) &&
      highest(roof.surface) <= space.floor + TOLERANCE
    ) {
      underside = upper(underside, roof.surface);
    }
  }
  return underside;
}
