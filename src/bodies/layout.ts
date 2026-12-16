/** What the checks of bodies, junctions and clear interiors work from. */

import type { BuildingModel, Id } from "../model/types.ts";
import type { Box } from "../walls/box.ts";
import type { Plan } from "../walls/plan.ts";
import type { Report } from "../walls/report.ts";
import type { Stretch, Walls } from "../walls/types.ts";
import type { JoinedFill, NodeSlice } from "./junctions.ts";
import type { BodyPiece } from "./outlines.ts";
import type {
  ArcadeBays,
  Body,
  ClearInterior,
  InteriorSlice,
} from "./types.ts";

export interface Layout {
  model: BuildingModel;
  plan: Plan;
  walls: Walls;
  bodies: Body[];
  /** Each body's outlines, by the index of the body. */
  pieces: BodyPiece[][];
  fills: (JoinedFill & { box: Box })[];
  interiors: Map<Id, ClearInterior>;
  arcades: ArcadeBays[];
  slices: NodeSlice[];
  report: Report;
}

export { boxesMeet } from "../walls/box.ts";

/** How far two ranges of heights overlap: positive where they share a range. */
export function shared(a0: number, a1: number, b0: number, b1: number): number {
  return Math.min(a1, b1) - Math.max(a0, b0);
}

/** The top of a slice, unlimited where it states none. */
export function topOf(slice: { top?: number }): number {
  return slice.top ?? Number.POSITIVE_INFINITY;
}

/** The slice of a clear interior that holds a height. */
export function sliceAt(
  interior: ClearInterior | undefined,
  z: number,
): InteriorSlice | undefined {
  return interior?.slices.find((s) => s.base <= z && z < topOf(s));
}

/**
 * The JSON Pointer of what states a body's wall: its edge entry, the edge of the space whose
 * defaults give it, or the free-standing wall.
 */
export function wallPath(layout: Layout, body: Body): string {
  const stretch = layout.walls.stretches[body.stretch] as Stretch;
  const stands = stretch.bands[body.band]?.stands;
  if (stands === undefined || stands.is === "open") return "";
  const { source } = stands;
  if (source.by === "free-wall") {
    return layout.plan.walls.find((w) => w.id === source.wall)?.wall.path ?? "";
  }
  const space = layout.plan.spaceById.get(source.space)?.space;
  const edge =
    source.by === "entry"
      ? source.edge
      : stretch.edges.find((e) => e.space === source.space)?.edge;
  if (space === undefined || edge === undefined) return "";
  return space.entryPaths[edge] ?? space.path;
}
