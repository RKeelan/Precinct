/**
 * The check that every length, coordinate and height is a whole number of millimetres, and every
 * angle a whole number of thousandths of a degree.
 */

import type * as File from "../format/building.ts";
import type { Finding } from "../findings.ts";
import { pointer } from "./pointer.ts";

/** Members whose numbers are angles in degrees. A `rotation` written as a direction is not. */
const angles = new Set([
  "rotation",
  "north",
  "facing",
  "axis",
  "exits",
  "pitch",
  "slopes",
]);

/** Members whose numbers are counts, numbers of edges, bays or lines, or the version. */
const counts = new Set([
  "version",
  "edge",
  "edges",
  "frontage",
  "bay",
  "bays",
  "line",
  "lines",
  "leaves",
  "lights",
  "count",
]);

/** How the numbers of a member are measured. */
type Measure = "count" | "angle" | "length";

/**
 * How the numbers of `key` are measured, in an object held by the member `member`. A `span` is a
 * count of bays in a ceiling, and a length on a flying buttress.
 */
function measureOf(key: string, member: string): Measure {
  if (counts.has(key) || (key === "span" && member === "ceiling"))
    return "count";
  return angles.has(key) ? "angle" : "length";
}

/** The members whose values are objects keyed by a feature's identifier. */
const keyed = new Set([
  "buildings",
  "wings",
  "divisions",
  "spaces",
  "areas",
  "walls",
  "masses",
  "openings",
  "courses",
  "supports",
  "roofs",
  "dormers",
  "shafts",
  "stairs",
  "fixtures",
]);

/** Whether `value` is a whole number of thousandths. */
function inThousandths(value: number): boolean {
  return Math.abs(value * 1000 - Math.round(value * 1000)) < 1e-6;
}

/** Reports each number in the file finer than its resolution. */
export function checkResolution(
  file: File.BuildingFile,
  findings: Finding[],
): void {
  // `member` is the member that holds `value`, and `measure` how its numbers are measured.
  const visit = (
    value: unknown,
    path: string,
    member: string,
    measure: Measure,
    feature: string,
  ): void => {
    if (typeof value === "number") {
      if (measure === "count" || inThousandths(value)) return;
      findings.push({
        category: "consistency",
        message:
          measure === "angle"
            ? "must be a whole number of thousandths of a degree"
            : "must be a whole number of millimetres",
        feature,
        path,
      });
      return;
    }
    if (Array.isArray(value)) {
      // A rotation written as a direction [dx, dy] is a pair of lengths.
      const inner = member === "rotation" ? "length" : measure;
      for (const [i, item] of value.entries()) {
        visit(item, pointer(path, i), member, inner, feature);
      }
      return;
    }
    if (typeof value !== "object" || value === null) return;
    for (const [key, item] of Object.entries(value)) {
      const here = pointer(path, key);
      if (keyed.has(key) && typeof item === "object" && item !== null) {
        for (const [id, child] of Object.entries(item)) {
          visit(child, pointer(here, id), key, "length", id);
        }
      } else {
        visit(item, here, key, measureOf(key, member), feature);
      }
    }
  };
  visit(file, "", "", "length", file.id);
}
