/**
 * The checks of entrances: a building's entrance whose inward side is not a space of the building
 * or whose outward side is, and a precinct with no entrance.
 *
 * What lies on each side of an opening is found at the centre of its hole, just beyond each face
 * of the wall: the clear interior of a space, or the outside (building.md, The two sides). The
 * outward side of an entrance is the side its `face` names.
 */

import type { Holder, Id, Wing } from "../model/types.ts";
import { add, scale } from "../model/vector.ts";
import type { PlanSpace } from "../walls/plan.ts";
import type { Stretch } from "../walls/types.ts";
import type { Layout } from "./layout.ts";
import type { Placed } from "./opening-checks.ts";
import { across, opposite, spacesAt } from "./spots.ts";

/** How far beyond a face of the wall the side of an opening is looked for. */
const BEYOND = 0.05;

/** The building a plot, building or wing belongs to, or none for the plot. */
function buildingOf(holder: Holder): Id | undefined {
  if (holder.sort === "building") return holder.id;
  if (holder.sort === "wing") return (holder as Wing).building;
  return undefined;
}

/** The spaces on one side of an opening. */
function sideSpaces(layout: Layout, p: Placed, outward: boolean): PlanSpace[] {
  const side = outward ? p.front : opposite(p.front);
  const direction = across(p.stretch, p.spot.at, side);
  const z = p.sill + p.opening.height / 2;
  // On an open edge the edge is the inside face, and the masonry runs outward from it.
  const reach = !p.masonry
    ? p.thickness / 2 + BEYOND
    : side === p.spot.near
      ? BEYOND
      : p.thickness + BEYOND;
  return spacesAt(layout, add(p.centre, scale(direction, reach)), z);
}

/**
 * Whether a space of the plot has a wall along the whole of its outline, apart from the stretch
 * `way`, where one is given.
 */
export function walledRound(
  layout: Layout,
  space: PlanSpace,
  way?: Stretch,
): boolean {
  return space.outline.every((_, edge) => {
    const stretches = layout.walls.stretches.filter((s) =>
      s.edges.some((e) => e.space === space.id && e.edge === edge),
    );
    return (
      stretches.length > 0 &&
      stretches.every(
        (s) => s === way || s.bands.some((b) => b.stands.is === "wall"),
      )
    );
  });
}

/**
 * The entrances of the precinct: those the plot holds or, where it holds none, those of its
 * buildings that do not lead into a walled space of the plot.
 */
export function publicEntrances(layout: Layout, placed: Placed[]): Placed[] {
  const entrances = placed.filter((p) => p.opening.entrance);
  const ofPlot = entrances.filter((p) => p.holder.sort === "plot");
  if (ofPlot.length > 0) return ofPlot;
  return entrances.filter(
    (p) =>
      !sideSpaces(layout, p, true).some(
        (s) => s.ofPlot && walledRound(layout, s),
      ),
  );
}

/** Reports wrong sides of buildings' entrances, and a precinct with no entrance. */
export function checkEntrances(layout: Layout, placed: Placed[]): void {
  for (const p of placed) {
    const { opening } = p;
    if (!opening.entrance) continue;
    const building = buildingOf(p.holder);
    if (building === undefined) continue;
    const ofBuilding = (s: PlanSpace) => buildingOf(s.holder) === building;
    const inward = sideSpaces(layout, p, false);
    const outward = sideSpaces(layout, p, true);
    const path = `${opening.path}/entrance`;
    if (!inward.some(ofBuilding)) {
      layout.report(
        opening.id,
        path,
        `the entrance's inward side is not a space of building "${building}"`,
      );
    }
    if (outward.some(ofBuilding)) {
      layout.report(
        opening.id,
        path,
        `the entrance's outward side is a space of building "${building}"`,
      );
    }
  }
  if (publicEntrances(layout, placed).length === 0) {
    layout.report(layout.model.id, "/plot", "the precinct has no entrance");
  }
}
