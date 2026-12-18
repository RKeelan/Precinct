/** The index of every feature a file writes, and the checks that identifiers are unique. */

import type * as File from "../format/building.ts";
import type { Finding } from "../findings.ts";
import { pointer } from "./pointer.ts";
import type { FeatureEntry, Id, Sort } from "./types.ts";

/** The plot, a building or a wing as the file writes it. */
export interface WrittenHolder {
  sort: "plot" | "building" | "wing";
  id: Id;
  /** For a wing, its building. */
  building?: Id;
  entry: File.Features;
  path: string;
}

/** The plot, then each building followed by its wings, in the file's order. */
export function writtenHolders(file: File.BuildingFile): WrittenHolder[] {
  const holders: WrittenHolder[] = [
    { sort: "plot", id: file.id, entry: file.plot, path: "/plot" },
  ];
  for (const [id, building] of Object.entries(file.buildings ?? {})) {
    const path = pointer("/buildings", id);
    holders.push({ sort: "building", id, entry: building, path });
    for (const [wingId, wing] of Object.entries(building.wings ?? {})) {
      holders.push({
        sort: "wing",
        id: wingId,
        building: id,
        entry: wing,
        path: pointer(path, "wings", wingId),
      });
    }
  }
  return holders;
}

/** The members of a holder that hold features, with the sort of feature each holds. */
export const featureMembers = [
  ["divisions", "division"],
  ["spaces", "space"],
  ["walls", "wall"],
  ["masses", "mass"],
  ["openings", "opening"],
  ["courses", "course"],
  ["supports", "support"],
  ["roofs", "roof"],
  ["shafts", "shaft"],
  ["stairs", "stair"],
  ["fixtures", "fixture"],
] as const satisfies readonly (readonly [keyof File.Features, Sort])[];

/** An index of features that reports an identifier used twice. */
export class FeatureIndex {
  readonly entries = new Map<Id, FeatureEntry>();

  /**
   * Whether the feature written at `path` is the one the index holds for `id`. A feature whose
   * identifier was already used is not, and is left out of the model.
   */
  owns(id: Id, path: string): boolean {
    return this.entries.get(id)?.path === path;
  }

  constructor(private readonly findings: Finding[]) {}

  /** Adds a feature, or reports its identifier as already used. Returns whether it was added. */
  add(entry: Omit<FeatureEntry, "resolved">): boolean {
    const earlier = this.entries.get(entry.id);
    if (earlier !== undefined) {
      this.findings.push({
        category: "consistency",
        message: `identifier "${entry.id}" is already used at ${earlier.path === "" ? "/" : earlier.path}`,
        feature: entry.id,
        path: entry.path,
      });
      return false;
    }
    this.entries.set(entry.id, { ...entry, resolved: false });
    return true;
  }
}

/** Indexes every feature the file writes, and reports identifiers and level names used twice. */
export function indexFeatures(
  file: File.BuildingFile,
  findings: Finding[],
): FeatureIndex {
  const index = new FeatureIndex(findings);
  const plot = file.id;
  index.add({ id: file.id, sort: "file", holder: plot, path: "" });
  const typeMembers = [
    ["walls", "wall-type"],
    ["openings", "opening-type"],
    ["fixtures", "fixture-type"],
  ] as const;
  for (const [member, sort] of typeMembers) {
    for (const id of Object.keys(file.types?.[member] ?? {})) {
      index.add({
        id,
        sort,
        holder: plot,
        path: pointer("/types", member, id),
      });
    }
  }
  for (const holder of writtenHolders(file)) {
    if (holder.sort !== "plot") {
      index.add({
        id: holder.id,
        sort: holder.sort,
        holder: holder.building ?? plot,
        path: holder.path,
      });
    }
    for (const [member, sort] of featureMembers) {
      for (const [id, feature] of Object.entries(holder.entry[member] ?? {})) {
        const path = pointer(holder.path, member, id);
        index.add({ id, sort, holder: holder.id, path });
        const children =
          sort === "space"
            ? (["areas", "area", (feature as File.Space).areas] as const)
            : sort === "roof"
              ? ([
                  "dormers",
                  "dormer",
                  "dormers" in feature ? feature.dormers : undefined,
                ] as const)
              : undefined;
        if (children === undefined) continue;
        const [childMember, childSort, items] = children;
        for (const child of Object.keys(items ?? {})) {
          index.add({
            id: child,
            sort: childSort,
            holder: holder.id,
            parent: id,
            path: pointer(path, childMember, child),
          });
        }
      }
    }
  }
  checkLevelNames(file, findings);
  return index;
}

/** Reports a level name used twice among a building and its wings. */
function checkLevelNames(file: File.BuildingFile, findings: Finding[]): void {
  checkPrecinctNames([["/plot", file.plot]], findings);
  for (const [id, building] of Object.entries(file.buildings ?? {})) {
    const seen = new Map<string, string>();
    const holders: [string, string, File.Features][] = [
      [`building "${id}"`, pointer("/buildings", id), building],
      ...Object.entries(building.wings ?? {}).map(
        ([wingId, wing]): [string, string, File.Features] => [
          `wing "${wingId}"`,
          pointer("/buildings", id, "wings", wingId),
          wing,
        ],
      ),
    ];
    checkPrecinctNames(
      holders.map(([, path, holder]) => [path, holder]),
      findings,
    );
    for (const [where, path, holder] of holders) {
      for (const name of Object.keys(holder.levels ?? {})) {
        const earlier = seen.get(name);
        if (earlier !== undefined) {
          findings.push({
            category: "consistency",
            message: `level "${name}" is also a level of ${earlier}`,
            path: pointer(path, "levels", name),
          });
        } else {
          seen.set(name, where);
        }
      }
    }
  }
}

/** Reports ambiguous precinct cuts within the plot or a building with its wings. */
function checkPrecinctNames(
  holders: [string, File.Features][],
  findings: Finding[],
): void {
  const seen = new Map<string, string>();
  for (const [path, holder] of holders) {
    for (const [name, level] of Object.entries(holder.levels ?? {})) {
      const as = typeof level === "number" ? undefined : level.as;
      const precinct = as ?? name;
      const earlier = seen.get(precinct);
      // Duplicate local names are reported by checkLevelNames.
      if (earlier !== undefined && earlier !== name) {
        findings.push({
          category: "consistency",
          message: `levels "${earlier}" and "${name}" both map to precinct level "${precinct}"`,
          path:
            as === undefined
              ? pointer(path, "levels", name)
              : pointer(path, "levels", name, "as"),
        });
      }
      seen.set(precinct, name);
    }
  }
}
