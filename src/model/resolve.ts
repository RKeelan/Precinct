/**
 * Resolving a building file, which has passed its schema, into the building model, with the
 * consistency findings that need no wall geometry.
 *
 * No finding stops the whole file from resolving. A finding that leaves a feature without a
 * meaning, such as a reference to a level that does not exist or a position off its edge, leaves
 * that feature out of the model, and features that depend on it are left out without a finding
 * of their own. Every other finding leaves the feature in. So one run reports as much as it can,
 * and the model is complete only when no finding is an error. A warning, such as a newel whose
 * treads are shallow, leaves the model complete.
 */

import type * as File from "../format/building.ts";
import { type Finding, isError } from "../findings.ts";
import { checkModel } from "./checks.ts";
import type { HolderContext } from "./context.ts";
import { resolveFeatures } from "./features.ts";
import { resolveHolders, resolveLevelFroms, resolveTypes } from "./holders.ts";
import { indexFeatures, writtenHolders } from "./identifiers.ts";
import { resolvePlacements } from "./placements.ts";
import { checkResolution } from "./resolution.ts";
import { allHolders } from "./queries.ts";
import type { BuildingModel, Holder, Id } from "./types.ts";

/**
 * The model, complete where no finding is an error, with its findings. Where one is, it holds
 * every feature that resolved, so later checks can report on them too.
 */
export type ResolveResult =
  | { ok: true; building: BuildingModel; findings: Finding[] }
  | { ok: false; building: BuildingModel; findings: Finding[] };

/** Resolves a building file that matches its schema. */
export function resolve(file: File.BuildingFile): ResolveResult {
  const findings: Finding[] = [];
  checkResolution(file, findings);
  const index = indexFeatures(file, findings);
  const types = resolveTypes(file);
  const { plot, buildings } = resolveHolders(file, types, index, findings);
  const model: BuildingModel = {
    id: file.id,
    plot,
    buildings,
    types,
    features: index.entries,
  };
  if (file.name !== undefined) model.name = file.name;
  if (file.title !== undefined) model.title = file.title;

  const contexts: HolderContext[] = writtenHolders(file).flatMap((written) => {
    const building =
      written.sort === "wing" && written.building !== undefined
        ? buildings.get(written.building)
        : undefined;
    const holder: Holder | undefined =
      written.sort === "plot"
        ? plot
        : written.sort === "building"
          ? buildings.get(written.id)
          : building?.wings.get(written.id);
    if (holder === undefined) return [];
    const context: HolderContext = {
      file,
      model,
      index,
      findings,
      holder,
      entry: written.entry,
      path: written.path,
    };
    if (building !== undefined) context.building = building;
    return [context];
  });
  for (const context of contexts) {
    resolveLevelFroms(context, context.entry.levels);
  }
  for (const context of contexts) resolveFeatures(context);
  for (const context of contexts) resolvePlacements(context);
  checkModel(model, file, findings);
  markResolved(model);
  return { ok: !findings.some(isError), building: model, findings };
}

/** Marks in the index each feature that is in the model, with the feature each copy copies. */
function markResolved(model: BuildingModel): void {
  const mark = (id: Id) => {
    const entry = model.features.get(id);
    if (entry === undefined) return;
    entry.resolved = true;
    const written = entry.copyOf && model.features.get(entry.copyOf.id);
    if (written) written.resolved = true;
  };
  mark(model.id);
  for (const types of Object.values(model.types)) {
    for (const id of types.keys()) mark(id);
  }
  for (const holder of allHolders(model)) {
    mark(holder.id);
    const members = [
      holder.divisions,
      holder.spaces,
      holder.walls,
      holder.masses,
      holder.openings,
      holder.courses,
      holder.supports,
      holder.roofs,
      holder.shafts,
      holder.stairs,
      holder.fixtures,
    ];
    for (const member of members) {
      for (const id of member.keys()) mark(id);
    }
    for (const space of holder.spaces.values()) {
      for (const id of space.areas.keys()) mark(id);
    }
    for (const roof of holder.roofs.values()) {
      for (const id of roof.dormers.keys()) mark(id);
    }
  }
}
