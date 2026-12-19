/**
 * The builder's first step: the layout of a building model, made without a look. See "The layout"
 * in `docs/specs/look.md`.
 *
 * This layout builds the shell of walls, holes, floors, flat ceilings, the undersides of slabs that
 * overhang, floor areas, risers, shaft cuts, the ground and the earth, and every placement. It does
 * not yet build the openings of arcades and the wall above them, holes in curved
 * walls, the cutting of roofs where they overlap, at walls away from stated
 * abutments or where a shaft passes through them, a shaft into the solid ground, a shaft's barrier of any
 * construction but `railing`, lowered or raised ground, or the caps of the reduced level of detail.
 * Where a file uses one of these, `layOut` throws an `UnbuiltError` that names each feature and
 * what of it is not built.
 */

import type { Layout } from "../look.ts";
import {
  masonryFace,
  masonryReach,
  opposite,
  across,
  standingAt,
  thicknessAt,
} from "../bodies/spots.ts";
import { stationAt } from "../model/edges.ts";
import { add, dot, scale, sub } from "../model/vector.ts";
import type { BuildingModel } from "../model/types.ts";
import {
  type Context,
  contextOf,
  setSlabRoofs,
  type Unbuilt,
} from "./context.ts";
import { outlinePoints, type Lod } from "./facet.ts";
import {
  makeFloors,
  makeGround,
  planShafts,
  type VisitFloor,
} from "./floors.ts";
import { type HoleFrame, holeFrame, onStraight } from "./holes.ts";
import { cavityPlanOf, makePlacements } from "./placements.ts";
import { Shell } from "./shell.ts";
import { makeWalls } from "./walls.ts";
import { reserveWallFaces } from "./wall-faces.ts";
import { regionRings } from "./context.ts";
import { boundaryStations } from "./arrangement.ts";
import { wallFaceRecord } from "./wall-perimeter.ts";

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
  context.cavityPlan = cavityPlanOf(context);
  if (lod === "reduced") {
    context.unbuilt(building.id, "the caps of the reduced level of detail");
  }
  const shell = new Shell();
  const frames = context.placed
    .map((p) => holeFrame(context, p))
    .filter((frame) => {
      if (!onStraight(frame.placed) || !varyingMasonry(context, frame))
        return true;
      context.unbuilt(
        frame.placed.opening.id,
        "an opening through a varying masonry face",
      );
      return false;
    });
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
    return pieces === undefined
      ? []
      : [wallFaceRecord(finished, face, pieces, shell.wallPerimeter(i))];
  });
  return {
    layout: { lod, buffers, pieces, placements, wallFaces },
    unbuilt: context.unbuilts,
  };
}

/** The reveal builder needs one parallel plane at each end of its cut. */
function varyingMasonry(context: Context, frame: HoleFrame): boolean {
  const { placed } = frame;
  const { stretch, spot, low, high, half, front, centre } = placed;
  const masses = context.bodies.plan.masses.filter(
    (m) => m.bottom < high && m.top > low,
  );
  if (!masses.length) return false;
  const near = spot.near;
  const { tangent } = stationAt(stretch.edge, spot.at);
  const heights = [low, high];
  const rings = masses.map((mass) => outlinePoints(mass.outline, context.lod));
  const stations = rings.flatMap((ring) =>
    ring.map((p) => dot(sub(p, centre), tangent)),
  );
  for (const mass of masses) {
    for (const z of [mass.bottom, mass.top])
      if (z > low && z < high) heights.push(z);
  }
  const within = (cuts: number[]) =>
    cuts
      .sort((a, b) => a - b)
      .slice(1)
      .flatMap((b, i) => {
        const a = cuts[i] as number;
        return b - a < 1e-7 ? [] : [(3 * a + b) / 4, (a + 3 * b) / 4];
      });
  const sides = frame.through ? [front, opposite(front)] : [front];
  const expectedFace = (side: typeof front) =>
    side === "left"
      ? (placed.extent?.[1] ?? placed.thickness / 2)
      : -(placed.extent?.[0] ?? -placed.thickness / 2);
  return within(heights).some((z) => {
    const nominal = thicknessAt(stretch, spot.at, z) / 2;
    const active = regionRings(context, z, true);
    const breaks = sides.flatMap((side) => {
      const direction = across(stretch, spot.at, side);
      return [nominal, expectedFace(side)].flatMap((d) =>
        boundaryStations(add(centre, scale(direction, d)), tangent, active),
      );
    });
    const offsets = [
      -half,
      half,
      ...[...stations, ...breaks].filter((u) => u > -half && u < half),
    ];
    return within(offsets).some((u) => {
      const at = spot.at + u;
      if (placed.masonry) {
        if (placed.thickness <= 0) return false;
        const start = stationAt(stretch.edge, at).point;
        return (
          Math.abs(
            masonryReach(
              context.bodies,
              start,
              across(stretch, at, opposite(near)),
              z,
            ) - placed.thickness,
          ) > 1e-4
        );
      }
      return sides.some((side) => {
        const nominal = thicknessAt(stretch, at, z) / 2;
        const reach = masonryFace(
          context.bodies,
          stretch,
          at,
          side,
          z,
          nominal,
        );
        return (
          (reach > nominal + 1e-5 || placed.extent !== undefined) &&
          Math.abs(reach - expectedFace(side)) > 1e-4
        );
      });
    });
  });
}

/** The holes the shell cuts: those through straight walls whose bodies are built. */
function cutFrames(context: Context, frames: HoleFrame[]): HoleFrame[] {
  return frames.filter((frame) => {
    const { placed } = frame;
    const id = placed.opening.id;
    if (placed.masonry && frame.depth <= 0) {
      context.unbuilt(id, "a hole cut into masonry on an open edge");
      return false;
    }
    if (!onStraight(placed)) {
      context.unbuilt(id, "a hole in a curved wall");
      return false;
    }
    if (placed.masonry) return true;
    const band = standingAt(placed.stretch, placed.spot.at, placed.sill + 1e-3);
    if (band?.stands.is === "arcade") {
      context.unbuilt(id, "a hole in the wall above an arcade");
    }
    return band?.stands.is === "wall";
  });
}

export type { Unbuilt };
