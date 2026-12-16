/**
 * The state shared while a file is resolved, and the scope in which one feature is resolved: its
 * findings, its heights and its references.
 */

import type * as File from "../format/building.ts";
import type { Finding } from "../findings.ts";
import type { FeatureIndex } from "./identifiers.ts";
import { pointer } from "./pointer.ts";
import type {
  BuildingModel,
  Holder,
  Id,
  Level,
  Sort,
  WallType,
} from "./types.ts";

/** The resolution of one file. */
export interface Resolution {
  file: File.BuildingFile;
  model: BuildingModel;
  index: FeatureIndex;
  findings: Finding[];
}

/** The resolution of the features of one plot, building or wing. */
export interface HolderContext extends Resolution {
  holder: Holder;
  /** The holder's entry in the file. */
  entry: File.Features;
  /** The JSON Pointer of the holder in the file. */
  path: string;
  /** For a wing, its building, whose levels its features may name. */
  building?: Holder;
}

/** How a holder is named in a message. */
export function describeHolder(holder: Holder): string {
  return holder.sort === "plot" ? "the plot" : `${holder.sort} "${holder.id}"`;
}

const nouns: Record<Sort, string> = {
  file: "file",
  building: "building",
  wing: "wing",
  space: "space",
  area: "floor area",
  wall: "wall",
  mass: "mass",
  opening: "opening",
  course: "course",
  support: "support",
  roof: "roof",
  dormer: "dormer",
  shaft: "shaft",
  stair: "stair",
  fixture: "fixture",
  division: "division",
  "wall-type": "wall type",
  "opening-type": "opening type",
  "fixture-type": "fixture type",
};

/**
 * The resolution of one feature. A finding made with `fail` means the feature cannot be resolved
 * and is left out of the model; one made with `report` leaves it in.
 */
export class Scope {
  /** Whether a finding has stopped the feature from resolving. */
  failed = false;

  constructor(
    readonly context: HolderContext,
    /** The feature the findings name. */
    readonly feature: Id,
    /** The JSON Pointer of the feature in the file. */
    readonly path: string,
  ) {}

  /** Reports a problem at the member `at`, a pointer relative to the feature. */
  report(at: string, message: string): void {
    this.context.findings.push({
      category: "consistency",
      message,
      feature: this.feature,
      path: this.path + at,
    });
  }

  /**
   * A scope for one part of the feature, such as an edge entry or a ceiling, whose findings name
   * the feature but whose failure leaves the rest of the feature in the model.
   */
  part(): Scope {
    return new Scope(this.context, this.feature, this.path);
  }

  /** Reports a problem that stops the feature from resolving. */
  fail(at: string, message: string): void {
    this.report(at, message);
    this.failed = true;
  }

  /** The level a feature of this holder names, or `undefined` after a finding. */
  level(name: string, at: string): Level | undefined {
    const { holder, building } = this.context;
    const level = holder.levels.get(name) ?? building?.levels.get(name);
    if (level !== undefined) return level;
    const elsewhere = this.levelElsewhere(name);
    this.fail(
      at,
      elsewhere === undefined
        ? `unknown level "${name}"`
        : `level "${name}" is held by ${elsewhere}, not ${describeHolder(holder)}`,
    );
    return undefined;
  }

  /** A description of another holder of the model with a level of that name. */
  private levelElsewhere(name: string): string | undefined {
    const { model } = this.context;
    const holders: Holder[] = [model.plot];
    for (const building of model.buildings.values()) {
      holders.push(building, ...building.wings.values());
    }
    const other = holders.find((h) => h.levels.has(name));
    return other === undefined ? undefined : describeHolder(other);
  }

  /** A height as a number in the holder's z. After a finding, 0, and the scope has failed. */
  height(height: File.Height, at: string): number {
    if (typeof height === "number") return height;
    if (typeof height === "string") return this.level(height, at)?.height ?? 0;
    const level = this.level(height.level, pointer(at, "level"));
    return (level?.height ?? 0) + (height.offset ?? 0);
  }

  /** An optional height. */
  optionalHeight(
    height: File.Height | undefined,
    at: string,
  ): number | undefined {
    return height === undefined ? undefined : this.height(height, at);
  }

  /**
   * Checks that `id` names a feature of one of `sorts` held by this holder, and returns its
   * identifier. A reference to a feature that exists but did not resolve fails silently, since
   * its own finding has been made.
   */
  reference(id: Id, sorts: Sort[], at: string): Id | undefined {
    const entry = this.context.index.entries.get(id);
    const noun = sorts.map((s) => nouns[s]).join(" or ");
    if (entry === undefined || !sorts.includes(entry.sort)) {
      this.fail(
        at,
        entry === undefined
          ? `unknown ${noun} "${id}"`
          : `"${id}" is a ${nouns[entry.sort]}, not a ${noun}`,
      );
      return undefined;
    }
    if (entry.holder !== this.context.holder.id) {
      const holder = this.holderOf(entry.holder);
      this.fail(
        at,
        `${nouns[entry.sort]} "${id}" is held by ${holder}, not ${describeHolder(this.context.holder)}`,
      );
      return undefined;
    }
    return id;
  }

  private holderOf(id: Id): string {
    const entry = this.context.index.entries.get(id);
    if (entry === undefined || entry.sort === "file") return "the plot";
    return `${entry.sort} "${id}"`;
  }

  /** A wall type, named or written in place. */
  wallType(type: File.WallType, at: string): WallType | undefined {
    if (typeof type !== "string") {
      return {
        construction: type.construction,
        thickness: type.thickness,
        party: false,
      };
    }
    const found = this.context.model.types.walls.get(type);
    if (found === undefined) this.fail(at, `unknown wall type "${type}"`);
    return found;
  }
}
