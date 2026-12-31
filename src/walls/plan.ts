/**
 * The spaces, masses, roofs and free-standing walls of a model in the plot's frame and z, which is
 * where the walls are worked out: features of the plot, of every building and of every wing meet
 * there.
 */

import type { Edge } from "../model/edges.ts";
import { edgeToPlot, heightOut } from "../model/frames.ts";
import { allHolders, holderById } from "../model/queries.ts";
import type {
  BuildingModel,
  FreeWall,
  Holder,
  Id,
  Mass,
  Space,
} from "../model/types.ts";
import { type Box, boxOf } from "./box.ts";
import { ExtentIndex } from "./extent-index.ts";
import { type RoofSurface, roofSurfaces } from "./roofs.ts";

export interface PlanSpace {
  id: Id;
  space: Space;
  holder: Holder;
  /** Whether the plot holds the space, which then has no floor slab. */
  ofPlot: boolean;
  /** The outline in the plot's frame. */
  outline: Edge[];
  box: Box;
  /** The floor, in the plot's z. */
  floor: number;
  /** The `top` of a flat ceiling or a vault, in the plot's z. */
  ceilingTop?: number;
  /** Whether the space belongs to a solid level, and so stands on its podium. */
  podium: boolean;
  /** Whether the space has any ceiling but `"none"`. */
  roofed: boolean;
  /** The height of the holder's zero in the plot's z, which turns its heights into the plot's. */
  datum: number;
}

export interface PlanMass {
  readonly id: Id;
  readonly path: string;
  readonly construction: Mass["construction"];
  readonly outline: readonly Edge[];
  readonly box: Box;
  readonly bottom: number;
  readonly top: number;
  readonly mode: Mass["mode"];
}

/** Overlapping masses give precedence to the lexicographically smallest feature id. */
export function compareMasses(a: PlanMass, b: PlanMass): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Whether the mass gives way to this space's clear interior. */
export function cutsMass(space: PlanSpace, mass: PlanMass): boolean {
  return !space.ofPlot && mass.mode === "subtractive";
}

/** Whether a space has a floor of its own, rather than the plot's floor running on under it. */
export function hasFloor(space: PlanSpace): boolean {
  if (space.ofPlot) return true;
  return !(Math.abs(space.floor) <= 1e-6 && space.space.surface === undefined);
}

/** Whether a shaft cuts a floor by its height: above the shaft's foot and no higher than its head. */
export function shaftCuts(
  { from, to }: { from: number; to: number },
  z: number,
): boolean {
  return z > from + 1e-6 && z <= to + 1e-6;
}

export interface PlanWall {
  id: Id;
  wall: FreeWall;
  holder: Holder;
  /** The path's edges in the plot's frame. */
  edges: Edge[];
  /** The distance along the path to the start of each edge. */
  offsets: number[];
  /** The length of the whole path. */
  length: number;
  datum: number;
}

export interface Plan {
  model: BuildingModel;
  spaces: PlanSpace[];
  spaceById: Map<Id, PlanSpace>;
  masses: PlanMass[];
  roofs: RoofSurface[];
  walls: PlanWall[];
}

const spaceIndexes = new WeakMap<PlanSpace[], ExtentIndex>();

/** The spaces whose boxes meet a box or come within a few millimetres of it, in order. */
export function spacesNear(
  { spaces }: Pick<Plan, "spaces">,
  box: Box,
): PlanSpace[] {
  let index = spaceIndexes.get(spaces);
  if (index === undefined) {
    index = ExtentIndex.of(spaces.map(({ box }) => box));
    spaceIndexes.set(spaces, index);
  }
  return index.meeting(box).map((i) => spaces[i] as PlanSpace);
}

/** The model in the plot's frame and z. */
export function planOf(model: BuildingModel): Plan {
  const spaces: PlanSpace[] = [];
  const masses: PlanMass[] = [];
  const walls: PlanWall[] = [];
  for (const holder of allHolders(model)) {
    const datum = heightOut(holder.frame, 0);
    const toPlot = (edges: Edge[]) =>
      edges.map((e) => edgeToPlot(holder.frame, e));
    for (const space of holder.spaces.values()) {
      if (space.outline.edges.length === 0) continue;
      const outline = toPlot(space.outline.edges);
      const planSpace: PlanSpace = {
        id: space.id,
        space,
        holder,
        ofPlot: holder.sort === "plot",
        outline,
        box: boxOf(outline),
        floor: space.floor + datum,
        podium:
          holderById(model, space.levelHolder)?.levels.get(space.level)
            ?.solid ?? false,
        roofed: space.ceiling !== "none",
        datum,
      };
      if (typeof space.ceiling === "object") {
        planSpace.ceilingTop = space.ceiling.top + datum;
      }
      spaces.push(planSpace);
    }
    for (const mass of holder.masses.values()) {
      if (mass.outline.edges.length === 0) continue;
      const outline = toPlot(mass.outline.edges);
      masses.push({
        id: mass.id,
        path: mass.path,
        construction: mass.construction,
        mode: mass.mode,
        outline,
        box: boxOf(outline),
        bottom: mass.bottom + datum,
        top: mass.top + datum,
      });
    }
    for (const wall of holder.walls.values()) {
      const edges = toPlot(wall.centreline.edges);
      if (edges.length === 0) continue;
      const offsets: number[] = [];
      let length = 0;
      for (const edge of edges) {
        offsets.push(length);
        length += edge.length;
      }
      walls.push({ id: wall.id, wall, holder, edges, offsets, length, datum });
    }
  }
  return {
    model,
    spaces,
    spaceById: new Map(spaces.map((s) => [s.id, s])),
    masses: masses.sort(compareMasses),
    roofs: roofSurfaces(model),
    walls,
  };
}
