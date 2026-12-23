import { TOLERANCE } from "../model/tolerance.ts";
import type { Vec3 } from "../look.ts";
import { boxesMeet, type Box } from "../walls/box.ts";
import type { Plan, PlanSpace } from "../walls/plan.ts";
import { planeHeight } from "../walls/roofs.ts";
import type { Ring } from "./arrangement.ts";
import { type Detail, type Lod, outlinePoints } from "./facet.ts";
import { clipFace } from "./roof-geometry.ts";

/** Whether a roof-bounded cavity needs the same tessellation as the roof mesh. */
export function needsCavityFacets(plan: Plan): boolean {
  return plan.spaces.some(
    (space) =>
      space.space.ceiling === "roof" &&
      plan.masses.some(
        (mass) => mass.mode === "subtractive" && boxesMeet(space.box, mass.box),
      ) &&
      plan.roofs.some(
        (roof) => roof.planes === undefined && boxesMeet(space.box, roof.box),
      ),
  );
}

/** The elevations where a roof starts or ceases to bound the space below it. */
export function cavityRoofLimits(plan: Plan, space: PlanSpace): number[] {
  return [
    space.floor + TOLERANCE,
    ...plan.spaces
      .filter(
        (upper) =>
          !upper.ofPlot &&
          upper.floor > space.floor + TOLERANCE &&
          boxesMeet(space.box, upper.box),
      )
      .map((upper) => upper.floor + TOLERANCE),
  ];
}

/** Plan boundaries at which a roof-bounded cavity may change at the section height. */
export function cavityRoofRings(
  plan: Plan,
  box: Box,
  z: number,
  lod: Lod | Detail,
  space?: PlanSpace,
): Ring[] {
  const spaces = space === undefined ? plan.spaces : [space];
  const roofed = spaces.filter(
    (s) => s.space.ceiling === "roof" && boxesMeet(s.box, box),
  );
  if (!roofed.length) return [];
  const levels = new Set([
    z,
    ...roofed.flatMap((s) => cavityRoofLimits(plan, s)),
  ]);
  return plan.roofs
    .filter((roof) => boxesMeet(roof.box, box))
    .flatMap((roof) => {
      const ring = outlinePoints(roof.outline, lod);
      const bounds = ring.map(([x, y]): Vec3 => [x, y, 0]);
      return [
        ring,
        ...(roof.planes ?? []).flatMap((plane) =>
          [...levels].flatMap((level) => {
            const heights = bounds.map(([x, y]) => planeHeight(plane, [x, y]));
            if (Math.min(...heights) >= level || Math.max(...heights) <= level)
              return [];
            return [
              clipFace(
                bounds,
                ([x, y]) => planeHeight(plane, [x, y]) - level,
              ).map(([x, y]): [number, number] => [x, y]),
            ];
          }),
        ),
      ];
    });
}
