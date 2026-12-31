/**
 * The consistency checks of spaces and masses against roofs, slabs and the plot:
 *
 * - a space with `"ceiling": "roof"` not wholly under roofs, or whose roof is not above its floor;
 * - a roof that passes between a space's floor and its ceiling's top;
 * - a floor slab that reaches below a roof beneath it;
 * - a part of a space or a mass on the ground that lies outside the plot's outline. A part of a
 *   space is on the ground where nothing lies beneath it, and a mass where its bottom is at the
 *   ground or below.
 *
 * Roof surfaces and outlines are tested at points: the corners of each outline and the middles of
 * its edges, each moved a little inward, and the centroids. Where an outline's edges meet a roof's
 * outline, the edges are tested between the meetings too.
 */

import { type Edge, stationAt } from "../model/edges.ts";
import { distanceAlong, placePoint, within } from "../model/region.ts";
import { centroid, meetings } from "../model/shape.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import { add, distance, type Point, scale, sub } from "../model/vector.ts";
import { type Box, holds, pointBox } from "./box.ts";
import {
  type Plan,
  type PlanMass,
  type PlanSpace,
  spacesNear,
} from "./plan.ts";
import type { Report } from "./report.ts";
import { ceilingBeneath } from "./slabs.ts";

/** How far a test point is moved inward from an outline's corner or edge. */
const INSET = 0.01;

export function checkSpaces(plan: Plan, report: Report): void {
  for (const space of plan.spaces) {
    if (space.space.ceiling === "roof") checkUnderRoofs(plan, space, report);
    if (space.ceilingTop !== undefined) checkRoofsWithin(plan, space, report);
    if (!space.ofPlot) checkSlab(plan, space, report);
  }
  checkOnPlot(plan, report);
}

function boxesMeet(a: Box, b: Box): boolean {
  return (
    a.min[0] <= b.max[0] + TOLERANCE &&
    b.min[0] <= a.max[0] + TOLERANCE &&
    a.min[1] <= b.max[1] + TOLERANCE &&
    b.min[1] <= a.max[1] + TOLERANCE
  );
}

/** Points just inside an outline: its corners and the middles of its edges, moved towards its centroid, and the centroid. */
function pointsWithin(outline: readonly Edge[]): Point[] {
  const middle = centroid(outline);
  const inward = (p: Point): Point => {
    const gap = distance(p, middle);
    return gap <= INSET ? middle : add(p, scale(sub(middle, p), INSET / gap));
  };
  return [
    middle,
    ...outline.map((e) => inward(e.start)),
    ...outline.map((e) => inward(stationAt(e, e.length / 2).point)),
  ];
}

/** Points that lie inside both outlines, away from their edges. */
function pointsInsideBoth(a: Edge[], b: Edge[]): Point[] {
  return [...pointsWithin(a), ...pointsWithin(b)].filter(
    (p) => placePoint(p, a) === "inside" && placePoint(p, b) === "inside",
  );
}

/** Points along an outline's edges: its corners, and the middle of each length between where the other outlines meet it. */
function pointsAlong(
  outline: readonly Edge[],
  others: readonly (readonly Edge[])[],
): Point[] {
  const points: Point[] = [];
  for (const edge of outline) {
    const cuts = [0, edge.length];
    for (const other of others) {
      for (const r of other) {
        for (const p of meetings(edge, r)) cuts.push(distanceAlong(edge, p));
      }
    }
    cuts.sort((a, b) => a - b);
    points.push(edge.start);
    for (let i = 1; i < cuts.length; i++) {
      const from = cuts[i - 1] ?? 0;
      const to = cuts[i] ?? 0;
      if (to - from > TOLERANCE)
        points.push(stationAt(edge, (from + to) / 2).point);
    }
  }
  return points;
}

/** Reports a space open to its roofs that is not wholly under roofs, or whose roofs are not above its floor. */
function checkUnderRoofs(plan: Plan, space: PlanSpace, report: Report): void {
  const roofs = plan.roofs.filter((r) => boxesMeet(r.box, space.box));
  const points = [
    ...pointsAlong(
      space.outline,
      roofs.map((r) => r.outline),
    ),
    ...pointsWithin(space.outline),
    ...roofs.flatMap((r) => pointsWithin(r.outline)),
  ].filter((p) => placePoint(p, space.outline) !== "outside");
  let uncovered = false;
  let low = false;
  for (const p of points) {
    const over = roofs.filter((r) => holds(r.outline, r.box, p));
    if (over.length === 0) uncovered = true;
    else if (over.every((r) => r.heightAt(p) <= space.floor + TOLERANCE))
      low = true;
  }
  const path = `${space.space.path}/ceiling`;
  if (uncovered) {
    report(
      space.id,
      path,
      'the ceiling is "roof", but part of the space is not under a roof',
    );
  }
  if (low)
    report(space.id, path, "the roof over the space is not above its floor");
}

/** Reports each roof that passes between a space's floor and its ceiling's top. */
function checkRoofsWithin(plan: Plan, space: PlanSpace, report: Report): void {
  const top = space.ceilingTop;
  if (top === undefined) return;
  for (const roof of plan.roofs) {
    if (!boxesMeet(roof.box, space.box)) continue;
    const passes = pointsInsideBoth(space.outline, roof.outline).some((p) => {
      const z = roof.heightAt(p);
      return z > space.floor + TOLERANCE && z < top - TOLERANCE;
    });
    if (passes) {
      report(
        space.id,
        `${space.space.path}/ceiling/top`,
        `roof "${roof.id}" passes between the floor and the ceiling's top`,
      );
    }
  }
}

/** Reports each roof that a space's slab reaches below, where the slab rests on a ceiling or a mass. */
function checkSlab(plan: Plan, space: PlanSpace, report: Report): void {
  for (const roof of plan.roofs) {
    if (!boxesMeet(roof.box, space.box)) continue;
    const below = pointsInsideBoth(space.outline, roof.outline).some((p) => {
      const underside = ceilingBeneath(
        space,
        spacesNear(plan, pointBox(p)).filter((s) => holds(s.outline, s.box, p)),
        plan.masses.filter((m) => holds(m.outline, m.box, p)),
      );
      if (underside === undefined) return false;
      const z = roof.heightAt(p);
      return z > underside + TOLERANCE && z < space.floor - TOLERANCE;
    });
    if (below) {
      report(
        space.id,
        space.space.path,
        `the floor slab reaches below roof "${roof.id}"`,
      );
    }
  }
}

/**
 * Whether part of a space that stands on the ground lies outside the plot's outline. A part of a
 * space stands on the ground where no space or mass of a building lies beneath it.
 */
function groundOutsidePlot(
  plan: Plan,
  space: PlanSpace,
  plot: Edge[],
): boolean {
  if (within(space.outline, plot)) return false;
  if (space.ofPlot) return true;
  const beneath: { outline: readonly Edge[]; box: Box }[] = [
    ...plan.spaces.filter(
      (other) => !other.ofPlot && other.floor < space.floor - TOLERANCE,
    ),
    ...plan.masses.filter((mass) => mass.top <= space.floor + TOLERANCE),
  ].filter((under) => boxesMeet(under.box, space.box));
  const points = [
    ...pointsAlong(space.outline, [plot, ...beneath.map((u) => u.outline)]),
    ...pointsWithin(space.outline),
    ...beneath.flatMap((u) => pointsWithin(u.outline)),
  ].filter((p) => placePoint(p, space.outline) !== "outside");
  return points.some(
    (p) =>
      placePoint(p, plot) === "outside" &&
      !beneath.some((u) => holds(u.outline, u.box, p)),
  );
}

/** Whether a mass stands on the ground: its bottom is at the ground or below it. */
function massOnGround(mass: PlanMass): boolean {
  return mass.bottom <= TOLERANCE;
}

/** Reports a space or mass on the ground that lies outside the plot's outline. */
function checkOnPlot(plan: Plan, report: Report): void {
  const plot = plan.model.plot.outline.edges;
  if (plot.length === 0) return;
  for (const space of plan.spaces) {
    if (groundOutsidePlot(plan, space, plot)) {
      report(
        space.id,
        `${space.space.path}/outline`,
        "the space lies outside the plot's outline",
      );
    }
  }
  for (const mass of plan.masses) {
    if (massOnGround(mass) && !within(mass.outline, plot)) {
      report(
        mass.id,
        `${mass.path}/outline`,
        "the mass lies outside the plot's outline",
      );
    }
  }
}
