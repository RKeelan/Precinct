/** The types, and the plot, buildings and wings with their frames, levels and defaults. */

import type * as File from "../format/building.ts";
import type { Finding } from "../findings.ts";
import type { FeatureIndex } from "./identifiers.ts";
import { type HolderContext, Scope } from "./context.ts";
import { outlineEdges } from "./edges.ts";
import {
  compose,
  directionOut,
  type Frame,
  frameFrom,
  normaliseDegrees,
  PLOT_FRAME,
} from "./frames.ts";
import { pointer } from "./pointer.ts";
import type {
  Building,
  Defaults,
  FixtureForm,
  Hole,
  Holder,
  Id,
  Level,
  Plot,
  Types,
  WallType,
  Wing,
} from "./types.ts";
import { degreesOf, direction } from "./vector.ts";

/** The base names of the fixture kinds that give light unless a fixture says otherwise. */
const lightKinds = new Set(["hearth", "fire", "oven", "brazier", "lamp"]);

/** The base name of a kind: the part before any full stop. */
export function baseKind(kind: string): string {
  const stop = kind.indexOf(".");
  return stop < 0 ? kind : kind.slice(0, stop);
}

/** The base kind of the filling across an opening, if any. */
export function openingFillingKind(hole: Hole): string | undefined {
  if (hole.kind === undefined) return undefined;
  const kind = baseKind(hole.kind);
  return kind === "niche" || kind === "fireplace" ? undefined : kind;
}

/** Whether a fixture of a kind gives light, unless it says. */
export function givesLight(kind: string): boolean {
  return lightKinds.has(baseKind(kind));
}

/** The rise a head's shape fixes, where its `rise` is not stated. */
export function defaultRise(
  head: File.Head,
  width: number,
): number | undefined {
  if (head === "round") return width / 2;
  if (head === "pointed") return 0.866 * width;
  return undefined;
}

/** The arch has the same shape at each face as at the filling. */
export function riseAtWidth(hole: Hole, width: number): number {
  if (hole.head === "flat" || hole.head === "circle") return 0;
  return (hole.rise ?? 0) * (width / hole.width);
}

/** A hole with its defaults applied. */
export function resolveHole(hole: File.Hole): Hole {
  const head = hole.head ?? "flat";
  const resolved: Hole = {
    width: hole.width,
    height: hole.height,
    head,
  };
  const rise = hole.rise ?? defaultRise(head, hole.width);
  if (rise !== undefined) resolved.rise = rise;
  if (hole.front !== undefined) {
    resolved.front = { drop: 0, ...hole.front };
  }
  if (hole.back !== undefined) resolved.back = { drop: 0, ...hole.back };
  const optional = [
    "inset",
    "depth",
    "kind",
    "leaves",
    "wicket",
    "lights",
    "length",
  ] as const;
  for (const key of optional) {
    if (hole[key] !== undefined) Object.assign(resolved, { [key]: hole[key] });
  }
  return resolved;
}

/** A fixture kind and dimensions, from a type or written in place. */
export function resolveFixtureForm(
  form: File.FixtureType | (File.FixtureForm & { light?: boolean }),
  light?: boolean,
): FixtureForm {
  const resolved: FixtureForm = {
    kind: form.kind,
    height: form.height,
    light: light ?? form.light ?? givesLight(form.kind),
  };
  if ("diameter" in form) resolved.diameter = form.diameter;
  if ("width" in form) {
    resolved.width = form.width;
    if (form.depth !== undefined) resolved.depth = form.depth;
  }
  return resolved;
}

/** The file's types. */
export function resolveTypes(file: File.BuildingFile): Types {
  const types: Types = {
    walls: new Map(),
    openings: new Map(),
    fixtures: new Map(),
  };
  for (const [id, wall] of Object.entries(file.types?.walls ?? {})) {
    types.walls.set(id, {
      type: id,
      construction: wall.construction,
      thickness: wall.thickness,
      party: wall.party ?? false,
    });
  }
  for (const [id, hole] of Object.entries(file.types?.openings ?? {})) {
    types.openings.set(id, resolveHole(hole));
  }
  for (const [id, form] of Object.entries(file.types?.fixtures ?? {})) {
    types.fixtures.set(id, resolveFixtureForm(form));
  }
  return types;
}

/** A holder with no features yet. */
function emptyHolder(
  id: Id,
  frame: Frame,
  name: string | undefined,
): Omit<Holder, "sort" | "levels" | "defaults"> {
  const holder: Omit<Holder, "sort" | "levels" | "defaults"> = {
    id,
    frame,
    divisions: new Map(),
    spaces: new Map(),
    walls: new Map(),
    masses: new Map(),
    openings: new Map(),
    courses: new Map(),
    supports: new Map(),
    roofs: new Map(),
    shafts: new Map(),
    stairs: new Map(),
    fixtures: new Map(),
  };
  if (name !== undefined) holder.name = name;
  return holder;
}

/** Levels with their heights; a solid level's `from` is resolved later, once all levels exist. */
function levelsOf(
  holder: Id,
  levels: File.Features["levels"],
): Map<string, Level> {
  const resolved = new Map<string, Level>();
  for (const [name, level] of Object.entries(levels ?? {})) {
    if (typeof level === "number") {
      resolved.set(name, { name, holder, height: level, solid: false });
      continue;
    }
    const entry: Level = {
      name,
      holder,
      height: level.height,
      solid: level.solid ?? false,
    };
    if (level.name !== undefined) entry.displayName = level.name;
    if (level.as !== undefined) entry.as = level.as;
    if (level.construction !== undefined)
      entry.construction = level.construction;
    resolved.set(name, entry);
  }
  return resolved;
}

/** The written defaults of one holder, with their wall types resolved. */
type WrittenDefaults = Partial<Defaults>;

/** The plot, the buildings and the wings, with frames, levels and defaults and no features. */
export function resolveHolders(
  file: File.BuildingFile,
  types: Types,
  index: FeatureIndex,
  findings: Finding[],
): { plot: Plot; buildings: Map<Id, Building> } {
  const written = (
    defaults: File.Defaults | undefined,
    path: string,
    feature: Id,
  ): WrittenDefaults =>
    resolveDefaults(defaults, path, feature, types, findings);
  const fileDefaults = written(file.defaults, "/defaults", file.id);

  const plot: Plot = {
    ...emptyHolder(file.id, PLOT_FRAME, file.plot.name),
    sort: "plot",
    levels: levelsOf(file.id, file.plot.levels),
    defaults: merge([fileDefaults]),
    outline: { edges: outlineEdges(file.plot.outline) },
    frontage: file.plot.frontage,
    north: file.plot.north ?? 90,
    surface: file.plot.surface ?? "earth",
  };

  const buildings = new Map<Id, Building>();
  for (const [id, entry] of Object.entries(file.buildings ?? {})) {
    const path = pointer("/buildings", id);
    // A building or wing whose identifier is already used is left out, with its features.
    if (!index.owns(id, path)) continue;
    const placement = frameFrom(entry.origin, entry.rotation, entry.datum ?? 0);
    const facing = normaliseDegrees(entry.facing ?? 270);
    const buildingDefaults = written(
      entry.defaults,
      pointer(path, "defaults"),
      id,
    );
    const building: Building = {
      ...emptyHolder(id, placement, entry.name),
      sort: "building",
      levels: levelsOf(id, entry.levels),
      defaults: merge([buildingDefaults, fileDefaults]),
      placement,
      facing,
      plotFacing: degreesOf(directionOut(placement, direction(facing))),
      wings: new Map(),
    };
    for (const [wingId, wingEntry] of Object.entries(entry.wings ?? {})) {
      const wingPath = pointer(path, "wings", wingId);
      if (!index.owns(wingId, wingPath)) continue;
      const local = frameFrom(
        wingEntry.origin ?? [0, 0],
        wingEntry.rotation,
        0,
      );
      const wing: Wing = {
        ...emptyHolder(wingId, compose(placement, local), wingEntry.name),
        sort: "wing",
        levels: levelsOf(wingId, wingEntry.levels),
        defaults: merge([
          written(wingEntry.defaults, pointer(wingPath, "defaults"), wingId),
          buildingDefaults,
          fileDefaults,
        ]),
        building: id,
        placement: local,
      };
      building.wings.set(wingId, wing);
    }
    buildings.set(id, building);
  }
  return { plot, buildings };
}

/** Resolves the `from` of each solid level, which may name another level. */
export function resolveLevelFroms(
  context: HolderContext,
  levels: File.Features["levels"],
): void {
  for (const [name, level] of Object.entries(levels ?? {})) {
    if (typeof level === "number" || level.from === undefined) continue;
    const scope = new Scope(
      context,
      context.holder.id,
      pointer(context.path, "levels", name),
    );
    const from = scope.height(level.from, "/from");
    const resolved = context.holder.levels.get(name);
    if (resolved !== undefined && !scope.failed) resolved.from = from;
  }
}

/** For each property, the first of a chain of written defaults, nearest first, that states it. */
function merge(chain: WrittenDefaults[]): Defaults {
  const first = <K extends keyof Defaults>(key: K): Defaults[K] | undefined =>
    chain.find((d) => d[key] !== undefined)?.[key];
  const defaults: Defaults = {
    surface: first("surface") ?? "earth",
    floor: first("floor") ?? 0.3,
  };
  const wall = first("wall");
  const partition = first("partition") ?? wall;
  if (wall !== undefined) defaults.wall = wall;
  if (partition !== undefined) defaults.partition = partition;
  return defaults;
}

function resolveDefaults(
  defaults: File.Defaults | undefined,
  path: string,
  feature: Id,
  types: Types,
  findings: Finding[],
): WrittenDefaults {
  if (defaults === undefined) return {};
  const resolved: WrittenDefaults = {};
  if (defaults.surface !== undefined) resolved.surface = defaults.surface;
  if (defaults.floor !== undefined) resolved.floor = defaults.floor;
  for (const key of ["wall", "partition"] as const) {
    const type = defaults[key];
    if (type === undefined) continue;
    const at = pointer(path, key);
    const wall: WallType | undefined =
      typeof type === "string"
        ? types.walls.get(type)
        : {
            construction: type.construction,
            thickness: type.thickness,
            party: false,
          };
    if (wall === undefined) {
      findings.push({
        category: "consistency",
        message: `unknown wall type "${type}"`,
        feature,
        path: at,
      });
    } else if (wall.party) {
      findings.push({
        category: "consistency",
        message: `wall type "${type}" is a party wall, which only an edge entry may name`,
        feature,
        path: at,
      });
    } else {
      resolved[key] = wall;
    }
  }
  return resolved;
}
