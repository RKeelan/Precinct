/**
 * The builder's first step: the layout of a building model, made without a look. See "The layout"
 * in `docs/specs/look.md`.
 *
 * This layout builds the shell of walls, holes, floors, flat ceilings, the undersides of slabs that
 * overhang, floor areas, risers, shaft cuts, the ground and the earth, and every placement. It does
 * not yet build curved arcades, the cutting of roofs where they overlap or where a shaft passes through them, a shaft into the solid ground, a shaft's barrier of any
 * construction but `railing`, lowered or raised ground, or the caps of the reduced level of detail.
 * Where a file uses one of these, `layOut` throws an `UnbuiltError` that names each feature and
 * what of it is not built.
 */

import { allHolders } from "../model/queries.ts";
import type { Layout, Look } from "../look.ts";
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
import type { BuildingModel, Id } from "../model/types.ts";
import {
  type Context,
  contextOf,
  setSlabRoofs,
  type Unbuilt,
} from "./context.ts";
import { outlinePoints, type Lod } from "./facet.ts";
import {
  makeCeilingTops,
  makeFloors,
  makeMassUndersides,
  makeGround,
  planShafts,
  type VisitFloor,
} from "./floors.ts";
import { makeGroundSides } from "./ground-sides.ts";
import {
  type HoleFrame,
  holeFrame,
  holePoint,
  hasUniformProfile,
  onStraight,
  simplifiedArch,
} from "./holes.ts";
import { cavityPlanOf, makePlacements } from "./placements.ts";
import { Shell } from "./shell.ts";
import { makeWalls } from "./walls.ts";
import type { OpenBay } from "./bays.ts";
import { reserveWallFaces } from "./wall-faces.ts";
import { regionRings } from "./context.ts";
import { boundaryStations } from "./arrangement.ts";
import {
  encloseLofts,
  type OpenAir,
  openAirOf,
  showFromOutdoors,
} from "./open-air.ts";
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
  return makeLayout(building, lod, false, undefined, visitFloor);
}

/**
 * Lays a building model out for a look. Where the look dresses no walls, the layout has no
 * `wallFaces`, which take much of the time and memory that a large building needs.
 */
export function layOutFor(
  building: BuildingModel,
  lod: Lod,
  look: Look,
): Layout {
  const { layout, unbuilt } = makeLayout(building, lod, false, look);
  if (unbuilt.length > 0) throw new UnbuiltError(unbuilt);
  return layout;
}

/** Whether a look dresses the walls of any construction. */
function dressesWalls({ constructions }: Look): boolean {
  for (const kind in constructions) {
    const entry = constructions[kind];
    if (typeof entry === "object" && entry?.dress !== undefined) return true;
  }
  return false;
}

/**
 * The layout of an exterior drawing for a look, with the open air beneath its roofs and ceilings.
 * An exterior can keep the wall intact behind surface representations of enclosed openings.
 */
export function exteriorLayout(
  building: BuildingModel,
  lod: Lod,
  look?: Look,
): { layout: Layout; openAir: OpenAir } {
  const { layout, unbuilt, openAir } = makeLayout(building, lod, true, look);
  if (unbuilt.length) throw new UnbuiltError(unbuilt);
  if (openAir === undefined) throw new Error("The exterior has no open air");
  return { layout: { ...layout, exterior: true }, openAir };
}

function makeLayout(
  building: BuildingModel,
  lod: Lod,
  exterior: boolean,
  look?: Look,
  visitFloor?: VisitFloor,
) {
  const context = contextOf(building, lod, exterior);
  context.cavityPlan = cavityPlanOf(context);
  if (lod === "reduced" && !exterior) {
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
  if (exterior) {
    for (const h of allHolders(building)) {
      for (const r of h.roofs.values())
        if (r.oculus || r.overhang || r.walkable || r.dormers.size)
          context.unbuilt(
            r.id,
            "an exterior roof with an oculus, overhang, walkable surface or dormer",
          );
      for (const s of h.spaces.values()) {
        if (
          typeof s.ceiling === "object" &&
          s.ceiling.vault &&
          s.ceiling.oculus
        )
          context.unbuilt(s.id, "an exterior oculus");
      }
    }
    for (const { shaft } of shafts) {
      if (
        !placements.some(
          (p) =>
            p.feature === shaft.id &&
            p.group === "shaft" &&
            p.side === "inside" &&
            p.back === "inside",
        )
      )
        context.unbuilt(shaft.id, "an exterior or unfilled shaft");
    }
    // Both the shell cut and the dressing use the same simplified arch.
    if (lod === "reduced") {
      for (const p of placements) {
        if (p.group === "arcade" && p.side === "outside")
          p.profile = simplifiedArch(p.profile);
      }
    }
  }
  const openAir = exterior ? openAirOf(context, placements) : undefined;
  if (openAir) encloseLofts(frames, placements, openAir);
  const cuts = cutFrames(context, frames).filter((f) => {
    if (!exterior || f.frontMark === f.backMark || !f.through) return true;
    if (
      f.frontMark !== "outside" ||
      !onStraight(f.placed) ||
      !f.placed.opening.kind
    ) {
      context.unbuilt(
        f.placed.opening.id,
        "an exterior opening without a straight, outward-facing filling",
      );
    }
    return lod === "full";
  });
  if (openAir) showFromOutdoors(placements, cuts, openAir);
  setSlabRoofs(context, placements);
  const { faces, bays } = makeWalls(
    context,
    shell,
    cuts,
    placements.filter((p) => p.group === "arcade"),
    look === undefined || dressesWalls(look),
  );
  const exposed = makeFloors(
    context,
    shell,
    shafts,
    visitFloor,
    openAir
      ? { spaces: openAir.lofts, part: "cap" }
      : { spaces: ceilingsAtOpenings(context, cuts), part: "ceiling" },
  );
  makeMassUndersides(context, shell);
  const ground = makeGround(context, shell, shafts, visitFloor);
  makeCeilingTops(shell, exposed);
  makeGroundSides(
    context,
    shell,
    ground,
    [...bays, ...unfilledOf(context, cuts)],
    exterior,
  );
  const finished = shell.finish();
  if (faces.length > 0) reserveWallFaces(context, faces, placements, finished);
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
    openAir,
  };
}

/** A hole across a flat ceiling exposes its upper face from the loft. */
function ceilingsAtOpenings(
  context: Context,
  cuts: readonly HoleFrame[],
): Set<Id> {
  const { spaceById } = context.bodies.plan;
  const ceilings = new Set<Id>();
  for (const { placed, front, back } of cuts) {
    for (const band of placed.stretch.bands) {
      for (const side of ["left", "right"] as const) {
        const id = band[side];
        if (id === undefined || ceilings.has(id)) continue;
        const space = spaceById.get(id);
        if (space?.ceilingTop === undefined) continue;
        const { ceiling } = space.space;
        if (typeof ceiling !== "object" || ceiling.vault) continue;
        const profile = side === placed.front ? front : back;
        const z = space.ceilingTop - placed.sill;
        if (
          profile?.some(([, h]) => h < z - 1e-6) &&
          profile.some(([, h]) => h > z + 1e-6)
        )
          ceilings.add(id);
      }
    }
  }
  return ceilings;
}

/** The openings through walls that nothing fills. */
function unfilledOf(context: Context, frames: HoleFrame[]): OpenBay[] {
  const { spaceById } = context.bodies.plan;
  return frames
    .filter((frame) => frame.through && !frame.placed.opening.kind)
    .flatMap((frame) => {
      const bay: OpenBay = {
        of: "wall",
        space: spaceById.get(frame.placed.opening.on),
        frame,
        cleared: new Set(),
      };
      if (!frame.back || hasUniformProfile(frame)) return [bay];
      // Earth can meet either face of a splayed opening. Give each face its own profile.
      const depth = frame.depth / 2;
      const origin = holePoint(frame, [0, 0], depth);
      return [
        { ...bay, frame: { ...frame, depth } },
        { ...bay, frame: { ...frame, depth, origin, front: frame.back } },
      ];
    });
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

/** Only cut holes that have a supporting wall or masonry on an open edge. */
function cutFrames(context: Context, frames: HoleFrame[]): HoleFrame[] {
  return frames.filter((frame) => {
    const { placed } = frame;
    const id = placed.opening.id;
    if (placed.masonry && frame.depth <= 0) {
      context.unbuilt(id, "a hole cut into masonry on an open edge");
      return false;
    }
    if (!onStraight(placed) && !frame.mouths) return false;
    if (placed.masonry) return true;
    const band = standingAt(placed.stretch, placed.spot.at, placed.sill + 1e-3);
    return band?.stands.is === "wall" || band?.stands.is === "arcade";
  });
}

export type { Unbuilt };
