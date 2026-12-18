/** Questions a later stage asks of the building model. */

import { heightOut, pointOut } from "./frames.ts";
import type {
  BuildingModel,
  Defaults,
  FeatureEntry,
  Holder,
  Id,
  Space,
  ArcadeEntry,
  EdgeEntry,
  WallEntry,
  Wing,
} from "./types.ts";
import type { Point } from "./vector.ts";

/** The plot, building or wing with this identifier. */
export function holderById(model: BuildingModel, id: Id): Holder | undefined {
  if (id === model.id) return model.plot;
  const building = model.buildings.get(id);
  if (building !== undefined) return building;
  for (const b of model.buildings.values()) {
    const wing = b.wings.get(id);
    if (wing !== undefined) return wing;
  }
  return undefined;
}

/** The index entry of a feature. */
export function feature(
  model: BuildingModel,
  id: Id,
): FeatureEntry | undefined {
  return model.features.get(id);
}

/** The plot, building or wing that holds a feature. */
export function holderOf(model: BuildingModel, id: Id): Holder | undefined {
  const entry = model.features.get(id);
  return entry === undefined ? undefined : holderById(model, entry.holder);
}

/** The space with this identifier, wherever it is held. */
export function spaceById(model: BuildingModel, id: Id): Space | undefined {
  return holderOf(model, id)?.spaces.get(id);
}

/** The defaults that apply to a feature: those of the holder nearest it that states each one. */
export function defaultsFor(
  model: BuildingModel,
  id: Id,
): Defaults | undefined {
  return holderOf(model, id)?.defaults;
}

/** A plan position in a holder's frame, in the plot's. */
export function toPlot(holder: Holder, point: Point): Point {
  return pointOut(holder.frame, point);
}

/** A height in a holder's z, in the plot's. */
export function heightToPlot(holder: Holder, z: number): number {
  return heightOut(holder.frame, z);
}

/** Precinct level names and their heights in each building (or the plot). */
export function precinctLevels(model: BuildingModel) {
  const names = new Map<string, { owner: Id | null; height: number }[]>();
  for (const holder of allHolders(model)) {
    const owner =
      holder.sort === "plot"
        ? null
        : holder.sort === "wing"
          ? (holder as Wing).building
          : holder.id;
    for (const level of holder.levels.values()) {
      const name = level.as ?? level.name;
      const heights = names.get(name) ?? [];
      heights.push({ owner, height: heightToPlot(holder, level.height) });
      names.set(name, heights);
    }
  }
  return [...names]
    .map(([name, heights]) => ({
      name,
      heights,
      height: Math.min(...heights.map((entry) => entry.height)),
    }))
    .sort((a, b) => a.height - b.height || (a.name < b.name ? -1 : 1));
}

/** Whether an edge entry states a wall or an arcade. */
export function isBuilt(
  entry: EdgeEntry | undefined,
): entry is WallEntry | ArcadeEntry {
  return typeof entry === "object" && entry !== null;
}

/** The plot, then each building followed by its wings. */
export function allHolders(model: BuildingModel): Holder[] {
  const holders: Holder[] = [model.plot];
  for (const building of model.buildings.values()) {
    holders.push(building, ...building.wings.values());
  }
  return holders;
}
