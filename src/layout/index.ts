/**
 * The builder's first step: the layout of a building model, made without a look. See "The layout"
 * in `docs/specs/look.md`.
 *
 * This layout builds the shell of walls, holes, floors, flat ceilings, the undersides of slabs that
 * overhang, floor areas, risers, shaft cuts, the ground and the earth, and every placement. It does
 * not yet build masses and podiums, the openings of arcades and the wall above them, holes in curved
 * walls or cut into masonry, the cutting of roofs where they overlap, at walls away from stated
 * abutments or where a shaft passes through them, a shaft into the solid ground, a shaft's barrier of any
 * construction but `railing`, lowered or raised ground, or the caps of the reduced level of detail.
 * Where a file uses one of these, `layOut` throws an `UnbuiltError` that names each feature and
 * what of it is not built.
 */

import type { Layout } from "../look.ts";
import { standingAt } from "../bodies/spots.ts";
import type { BuildingModel } from "../model/types.ts";
import {
  type Context,
  contextOf,
  setSlabRoofs,
  type Unbuilt,
} from "./context.ts";
import type { Lod } from "./facet.ts";
import {
  makeFloors,
  makeGround,
  planShafts,
  type VisitFloor,
} from "./floors.ts";
import { type HoleFrame, holeFrame, onStraight } from "./holes.ts";
import { makePlacements } from "./placements.ts";
import { Shell } from "./shell.ts";
import { makeWalls } from "./walls.ts";
import { reserveWallFaces } from "./wall-faces.ts";

/** Thrown where a file uses something the layout does not build yet. */
export class UnbuiltError extends Error {
  readonly unbuilt: Unbuilt[];

  constructor(unbuilt: Unbuilt[]) {
    const lines = unbuilt.map((u) => `${u.feature}: ${u.what}`);
    super(`The layout does not build these yet:\n${lines.join("\n")}`);
    this.name = "UnbuiltError";
    this.unbuilt = unbuilt;
  }
}

/**
 * Lays a building model out at a level of detail, without a look: the shell, and every placement
 * `build` would pass to a look. Throws an `UnbuiltError` where the model uses something not built
 * yet.
 */
export function layOut(
  building: BuildingModel,
  lod: Lod,
  visitFloor?: VisitFloor,
): Layout {
  const { layout, unbuilt } = layOutAsFarAsBuilt(building, lod, visitFloor);
  if (unbuilt.length > 0) throw new UnbuiltError(unbuilt);
  return layout;
}

/**
 * Lays a building model out, leaving out what is not built yet, and lists what was left out. The
 * layout is not a whole one where the list is not empty.
 */
export function layOutAsFarAsBuilt(
  building: BuildingModel,
  lod: Lod,
  visitFloor?: VisitFloor,
): { layout: Layout; unbuilt: Unbuilt[] } {
  const context = contextOf(building, lod);
  if (lod === "reduced") {
    context.unbuilt(building.id, "the caps of the reduced level of detail");
  }
  const { plan } = context.bodies;
  for (const mass of plan.masses) context.unbuilt(mass.id, "a mass");
  for (const space of plan.spaces) {
    if (space.podium) context.unbuilt(space.id, "the podium of a solid level");
  }
  const shell = new Shell();
  const frames = context.placed.map((p) => holeFrame(context, p));
  const shafts = planShafts(context);
  const placements = makePlacements(context, frames, shafts);
  setSlabRoofs(context, placements);
  const faces = makeWalls(context, shell, cutFrames(context, frames));
  makeFloors(context, shell, shafts, visitFloor);
  makeGround(context, shell, shafts, visitFloor);
  const finished = shell.finish();
  reserveWallFaces(context, faces, placements, finished);
  const { buffers, pieces, facePieces } = finished;
  const wallFaces = faces.flatMap((face, i) => {
    const pieces = facePieces.get(i);
    return pieces === undefined ? [] : [{ face, pieces }];
  });
  return {
    layout: { lod, buffers, pieces, placements, wallFaces },
    unbuilt: context.unbuilts,
  };
}

/** The holes the shell cuts: those through straight walls whose bodies are built. */
function cutFrames(context: Context, frames: HoleFrame[]): HoleFrame[] {
  return frames.filter((frame) => {
    const { placed } = frame;
    const id = placed.opening.id;
    if (placed.masonry) {
      context.unbuilt(id, "a hole cut into masonry on an open edge");
      return false;
    }
    if (!onStraight(placed)) {
      context.unbuilt(id, "a hole in a curved wall");
      return false;
    }
    const band = standingAt(placed.stretch, placed.spot.at, placed.sill + 1e-3);
    if (band?.stands.is === "arcade") {
      context.unbuilt(id, "a hole in the wall above an arcade");
    }
    return band?.stands.is === "wall";
  });
}

export type { Unbuilt };
