/**
 * The heights each space governs on a stretch, and the bands they make, as building.md's
 * Stretches section fixes them.
 *
 * A space with an edge on a stretch governs it from the underside of its own slab up to the lowest
 * of these that lies above its floor: the slab of the next space up with an edge on the stretch on
 * the same side; the slab of a space whose outline contains the stretch; and the highest surface
 * of the roofs over the stretch. Roofs are taken on the space's side: a roof whose outline has an
 * edge on the stretch counts for the side its outline lies on, so a lean-to limits the space under
 * it and not the room beside it whose wall rises above it.
 *
 * At each height, at most one space governs on each side. A band is a range of heights through
 * which the same space, or none, governs on each side.
 */

import { TOLERANCE } from "../model/tolerance.ts";
import {
  heightAt,
  highest,
  lower,
  lowerOf,
  lowest,
  type Profile,
  somewhereAbove,
  upper,
  upperOf,
} from "./profiles.ts";
import { slabUnderside } from "./slabs.ts";
import { type EdgeSpace, lies, type Surroundings } from "./surroundings.ts";
import type { Side } from "./types.ts";

/**
 * A range of heights that may vary along a stretch. An absent `base` is unlimited below, and an
 * absent `top` unlimited above.
 */
export interface Range {
  base?: Profile;
  top?: Profile;
}

/** The heights one space governs on a stretch. */
export interface Governed extends EdgeSpace {
  base: Profile;
  top?: Profile;
}

/** A band before what stands in it is worked out: the spaces that govern it on each side. */
export interface RawBand extends Range {
  left?: Governed;
  right?: Governed;
}

/** The higher of two bases, where an absent base is unlimited below. */
export function higherBase(a?: Profile, b?: Profile): Profile | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return upper(a, b);
}

/** The lower of two tops, where an absent top is unlimited above. */
export function lowerTop(a?: Profile, b?: Profile): Profile | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return lower(a, b);
}

/** Whether a range holds any heights, anywhere along the stretch. */
export function holdsHeights(range: Range, clearance = TOLERANCE): boolean {
  if (range.base === undefined || range.top === undefined) return true;
  return somewhereAbove(range.top, range.base, clearance);
}

/**
 * The heights two ranges share, or `undefined` where they share none. Where the shared range
 * holds heights along part of the stretch only, its top is raised to its base elsewhere.
 */
export function intersect(
  a: Range,
  b: Range,
  clearance = TOLERANCE,
): Range | undefined {
  const base = higherBase(a.base, b.base);
  const top = lowerTop(a.top, b.top);
  const range: Range = {};
  if (base !== undefined) range.base = base;
  if (top !== undefined)
    range.top = base === undefined ? top : upper(top, base);
  return holdsHeights({ base, top }, clearance) ? range : undefined;
}

/** The parts of `range` below, within and above `within`. */
export function split(
  range: Range,
  within: Range,
): { below?: Range; inside?: Range; above?: Range } {
  const parts: { below?: Range; inside?: Range; above?: Range } = {};
  const inside = intersect(range, within);
  if (inside !== undefined) parts.inside = inside;
  if (within.base !== undefined) {
    const below = intersect(range, { top: within.base });
    if (below !== undefined) parts.below = below;
  }
  if (within.top !== undefined) {
    const above = intersect(range, { base: within.top });
    if (above !== undefined) parts.above = above;
  }
  return parts;
}

/** Keeps only the candidates for a limit that lie above `floor` somewhere, and takes the lowest. */
function lowestAbove(
  candidates: Profile[],
  floor: number,
): Profile | undefined {
  return lowerOf(candidates.filter((c) => highest(c) > floor + TOLERANCE));
}

/** The highest surface of the roofs over the stretch on `side`. */
function roofOver(around: Surroundings, side?: Side): Profile | undefined {
  return upperOf(
    around.roofs
      .filter((r) => side === undefined || lies(r.on, side))
      .map((r) => r.surface),
  );
}

/** The heights a space with an edge on a stretch governs. */
export function governed(around: Surroundings, space: EdgeSpace): Governed {
  const { side } = space;
  const floor = space.space.floor;
  const candidates: Profile[] = [];
  const next = around.edgeSpaces
    .filter((e) => e.side === side && e.space.floor > floor + TOLERANCE)
    .sort((a, b) => a.space.floor - b.space.floor)[0];
  if (next !== undefined)
    candidates.push(slabUnderside(around, next.space, side));
  for (const over of around.containing) {
    if (over.floor > floor + TOLERANCE) {
      candidates.push(slabUnderside(around, over, side));
    }
  }
  const roof = roofOver(around, side);
  if (roof !== undefined) candidates.push(roof);
  const result: Governed = {
    ...space,
    base: slabUnderside(around, space.space, side),
  };
  const top = lowestAbove(candidates, floor);
  if (top !== undefined) result.top = top;
  return result;
}

/**
 * The top of a free-standing wall that states none, standing from `base`: on each side, it rises
 * as a derived wall does, to the lowest slab above it of a space on that side or over it, or to
 * the highest roof over that side. The wall stops at the lower of its two sides' tops.
 */
export function freeWallTop(
  around: Surroundings,
  base: number,
): Profile | undefined {
  const tops = (["left", "right"] as const)
    .map((side) => freeWallTopOn(around, base, side))
    .filter((top): top is Profile => top !== undefined);
  return lowerOf(tops);
}

/** The top of a free-standing wall that states none on one side of its stretch. */
export function freeWallTopOn(
  around: Surroundings,
  base: number,
  side: Side,
): Profile | undefined {
  const candidates: Profile[] = [];
  for (const e of around.edgeSpaces) {
    if (e.side === side && e.space.floor > base + TOLERANCE) {
      candidates.push(slabUnderside(around, e.space, side));
    }
  }
  for (const over of around.containing) {
    if (over.floor > base + TOLERANCE) {
      candidates.push(slabUnderside(around, over, side));
    }
  }
  const roof = roofOver(around, side);
  if (roof !== undefined) candidates.push(roof);
  return lowestAbove(candidates, base);
}

/** A side's ranges from bottom to top: each space's, and the gaps where none governs. */
function sideRanges(spaces: Governed[]): { range: Range; space?: Governed }[] {
  const sorted = [...spaces].sort((a, b) => a.space.floor - b.space.floor);
  const ranges: { range: Range; space?: Governed }[] = [];
  let below: Profile | undefined;
  let started = false;
  for (const space of sorted) {
    const gap: Range = { top: space.base };
    if (started && below !== undefined) gap.base = below;
    ranges.push({ range: gap });
    const range: Range = { base: space.base };
    if (space.top !== undefined) range.top = space.top;
    ranges.push({ range, space });
    started = true;
    below = space.top;
    if (below === undefined) return ranges;
  }
  ranges.push({ range: below === undefined ? {} : { base: below } });
  return ranges;
}

/**
 * The bands of a stretch, from the bottom up. With `all`, bands where no space governs on either
 * side are kept too, for a free-standing wall to stand in.
 */
export function bandsOf(
  spaces: Governed[],
  length: number,
  all: boolean,
): RawBand[] {
  const left = sideRanges(spaces.filter((s) => s.side === "left"));
  const right = sideRanges(spaces.filter((s) => s.side === "right"));
  const bands: RawBand[] = [];
  const spanOf = ({ range: { base, top } }: { range: Range }) => ({
    low: base === undefined ? Number.NEGATIVE_INFINITY : lowest(base),
    high: top === undefined ? Number.POSITIVE_INFINITY : highest(top),
  });
  const rightSpans = right.map(spanOf);
  for (const l of left) {
    const { low: from, high: to } = spanOf(l);
    for (const [i, r] of right.entries()) {
      if (!all && l.space === undefined && r.space === undefined) continue;
      const span = rightSpans[i] as { low: number; high: number };
      if (from >= span.high || span.low >= to) continue;
      const range = intersect(l.range, r.range);
      if (range === undefined) continue;
      const band: RawBand = { ...range };
      if (l.space !== undefined) band.left = l.space;
      if (r.space !== undefined) band.right = r.space;
      bands.push(band);
    }
  }
  const middle = length / 2;
  const at = (p: Profile | undefined, unlimited: number) =>
    p === undefined ? unlimited : heightAt(p, middle);
  const low = Number.NEGATIVE_INFINITY;
  const high = Number.POSITIVE_INFINITY;
  return bands.sort(
    (a, b) =>
      at(a.base, low) - at(b.base, low) || at(a.top, high) - at(b.top, high),
  );
}

/** The spaces that govern a band, in the order of their identifiers. */
export function governors(band: RawBand): Governed[] {
  return [band.left, band.right]
    .filter((g): g is Governed => g !== undefined)
    .sort((a, b) =>
      a.space.id < b.space.id ? -1 : a.space.id > b.space.id ? 1 : 0,
    );
}
