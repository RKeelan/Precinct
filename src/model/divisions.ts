/** Bay divisions: patterns resolved to bay lengths, and division lines found along an edge. */

import type * as File from "../format/building.ts";
import type { Edge } from "./edges.ts";
import { above, near, TOLERANCE } from "./tolerance.ts";
import { dot, sub } from "./vector.ts";

/** A pattern resolved against the length it divides, or why it does not fit. */
export type Fit =
  | { ok: true; bays: number[]; lines: number[] }
  | { ok: false; message: string };

/**
 * The bays of a pattern that divides `total`, and its division lines as distances from the start.
 * Shared bays take an equal part of what the other entries leave.
 */
export function fitPattern(pattern: File.Pattern, total: number): Fit {
  let fixed = 0;
  let shared = 0;
  for (const entry of pattern) {
    if (typeof entry === "number") fixed += entry;
    else if (entry.length === undefined) shared += entry.count;
    else fixed += entry.count * entry.length;
  }
  let sharedLength = 0;
  if (shared > 0) {
    sharedLength = (total - fixed) / shared;
    if (!above(sharedLength, 0)) {
      return {
        ok: false,
        message: `the bays of fixed length add up to ${round(fixed)}, which leaves no length for the shared bays of the ${round(total)} to divide`,
      };
    }
  } else if (!near(fixed, total)) {
    return {
      ok: false,
      message: `the bays add up to ${round(fixed)}, but the length to divide is ${round(total)}`,
    };
  }
  const bays: number[] = [];
  for (const entry of pattern) {
    if (typeof entry === "number") bays.push(entry);
    else {
      for (let i = 0; i < entry.count; i++) {
        bays.push(entry.length ?? sharedLength);
      }
    }
  }
  const lines = [0];
  for (const bay of bays) lines.push((lines.at(-1) ?? 0) + bay);
  return { ok: true, bays, lines };
}

/**
 * Where a division line, at distance `s` along a division's axis, crosses a straight edge: the
 * distance from the start of the edge, or `undefined` where it does not cross it exactly once. The
 * axis runs from `from` along the unit vector `axis`.
 */
export function crossing(
  edge: Edge,
  from: [number, number],
  axis: [number, number],
  s: number,
): number | undefined {
  if (edge.shape !== "segment" || edge.length === 0) return undefined;
  const along = dot(sub(edge.end, edge.start), axis) / edge.length;
  if (Math.abs(along) * edge.length <= TOLERANCE) return undefined;
  const t = (s - dot(sub(edge.start, from), axis)) / along;
  if (t < -TOLERANCE || t > edge.length + TOLERANCE) return undefined;
  return Math.min(Math.max(t, 0), edge.length);
}

/** A length rounded to the millimetre, for a message. */
export function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
