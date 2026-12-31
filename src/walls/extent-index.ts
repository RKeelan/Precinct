/** Finds the parts of a building that stand near a place in plan and in height, without looking at them all. */

import type { Box } from "./box.ts";

/** A box in plan with the heights it reaches between, unlimited where they are left out. */
export interface Extent extends Box {
  readonly low?: number;
  readonly high?: number;
}

/** How far apart two extents are before they count as apart, in metres: more than any tolerance. */
const CLEARANCE = 0.005;

/** How many extents a node of the tree holds before it is divided. */
const LEAF = 4;

/** The least x, y and z and the greatest x, y and z of an extent. */
const boundsOf = ({ min, max, low, high }: Extent) =>
  [
    ...min,
    low ?? Number.NEGATIVE_INFINITY,
    ...max,
    high ?? Number.POSITIVE_INFINITY,
  ] as const;

/**
 * A tree over the extents of a list. Each node holds the bounds of a run of them, and its two
 * children hold the halves of the run, divided across the direction in which it is longest.
 */
export class ExtentIndex {
  /** Six bounds for each extent of the list. */
  readonly #bounds: Float64Array;
  /** Places in the list, in the order of the tree's leaves. */
  readonly #order: Uint32Array;
  /** Six bounds for each node. The children of node `i` are `2i + 1` and `2i + 2`. */
  readonly #nodes: Float64Array;

  /** Indexes a list of `count` extents, each of which `extentAt` gives by its place in the list. */
  constructor(count: number, extentAt: (place: number) => Extent) {
    this.#bounds = new Float64Array(6 * count);
    const places: number[] = [];
    for (let i = 0; i < count; i++) {
      const bounds = boundsOf(extentAt(i));
      this.#bounds.set(bounds, 6 * i);
      // The box of an empty outline meets nothing.
      if (bounds[0] <= bounds[3] && bounds[1] <= bounds[4]) places.push(i);
    }
    this.#order = Uint32Array.from(places);
    const depth = Math.ceil(Math.log2(Math.max(1, places.length / LEAF)));
    this.#nodes = new Float64Array(6 * 2 ** (depth + 1));
    if (places.length > 0) this.#divide(0, 0, places.length);
  }

  /** Indexes a list of extents. */
  static of(extents: readonly Extent[]): ExtentIndex {
    return new ExtentIndex(extents.length, (i) => extents[i] as Extent);
  }

  #divide(node: number, from: number, to: number): void {
    const bounds = this.#bounds;
    const order = this.#order;
    for (let k = 0; k < 6; k++) {
      let bound = bounds[6 * (order[from] as number) + k] as number;
      for (let i = from + 1; i < to; i++) {
        const other = bounds[6 * (order[i] as number) + k] as number;
        if (k < 3 ? other < bound : other > bound) bound = other;
      }
      this.#nodes[6 * node + k] = bound;
    }
    if (to - from <= LEAF) return;
    const middleOf = (i: number, axis: number) => {
      const low = bounds[6 * i + axis] as number;
      const high = bounds[6 * i + axis + 3] as number;
      if (low === Number.NEGATIVE_INFINITY)
        return high === Number.POSITIVE_INFINITY ? 0 : high;
      return high === Number.POSITIVE_INFINITY ? low : (low + high) / 2;
    };
    let axis = 0;
    let longest = -1;
    for (let k = 0; k < 3; k++) {
      let least = Number.POSITIVE_INFINITY;
      let greatest = Number.NEGATIVE_INFINITY;
      for (let i = from; i < to; i++) {
        const middle = middleOf(order[i] as number, k);
        least = Math.min(least, middle);
        greatest = Math.max(greatest, middle);
      }
      if (greatest - least > longest) {
        longest = greatest - least;
        axis = k;
      }
    }
    order
      .subarray(from, to)
      .sort((a, b) => middleOf(a, axis) - middleOf(b, axis) || a - b);
    const half = halfOf(from, to);
    this.#divide(2 * node + 1, from, half);
    this.#divide(2 * node + 2, half, to);
  }

  /**
   * The places in the list, in order, of the extents that meet another or come within a few
   * millimetres of it.
   */
  meeting(extent: Extent): number[] {
    const found: number[] = [];
    if (this.#order.length === 0) return found;
    const [x0, y0, z0, x1, y1, z1] = boundsOf(extent);
    const apart = (bounds: ArrayLike<number>, at: number) =>
      (bounds[at] as number) > x1 + CLEARANCE ||
      (bounds[at + 1] as number) > y1 + CLEARANCE ||
      (bounds[at + 2] as number) > z1 + CLEARANCE ||
      (bounds[at + 3] as number) < x0 - CLEARANCE ||
      (bounds[at + 4] as number) < y0 - CLEARANCE ||
      (bounds[at + 5] as number) < z0 - CLEARANCE;
    const visit = (node: number, from: number, to: number): void => {
      if (apart(this.#nodes, 6 * node)) return;
      if (to - from <= LEAF) {
        for (let i = from; i < to; i++) {
          const place = this.#order[i] as number;
          if (!apart(this.#bounds, 6 * place)) found.push(place);
        }
        return;
      }
      const half = halfOf(from, to);
      visit(2 * node + 1, from, half);
      visit(2 * node + 2, half, to);
    };
    visit(0, 0, this.#order.length);
    return found.sort((a, b) => a - b);
  }
}

/**
 * Finds the things of a list that meet an extent, in order, with perhaps a few that come within a
 * few millimetres of it.
 */
export function finderOf<T>(
  list: readonly T[],
  extentOf: (thing: T) => Extent,
): (extent: Extent) => T[] {
  const index = new ExtentIndex(list.length, (i) => extentOf(list[i] as T));
  return (extent) => index.meeting(extent).map((i) => list[i] as T);
}

/** Where a run of extents is divided. */
const halfOf = (from: number, to: number) => (from + to) >> 1;
