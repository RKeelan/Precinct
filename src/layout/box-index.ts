/** Finds the boxes of a list that meet another box in plan, without comparing it with them all. */

import type { Box } from "../walls/box.ts";

/** How far apart two boxes are before they count as apart, in metres. */
const CLEARANCE = 0.005;

/**
 * Boxes that keep their order. Each node of a binary tree holds the box round the two beneath it,
 * and the leaves are the boxes themselves, so a list whose neighbours stand near each other, as the
 * parts of a wall do, is searched quickly.
 */
export class BoxIndex {
  readonly #count: number;
  /** The number of leaves, a power of two. The children of node `i` are `2i` and `2i + 1`. */
  readonly #leaves: number;
  /** The least x and y and the greatest x and y of each node, from node 1. */
  readonly #bounds: Float64Array;

  constructor(boxes: readonly Box[]) {
    this.#count = boxes.length;
    this.#leaves = 2 ** Math.ceil(Math.log2(Math.max(1, boxes.length)));
    const bounds = new Float64Array(8 * this.#leaves);
    this.#bounds = bounds;
    for (let i = 0; i < bounds.length; i++)
      bounds[i] = i % 4 < 2 ? Infinity : -Infinity;
    boxes.forEach(({ min, max }, k) => {
      bounds.set([...min, ...max], 4 * (this.#leaves + k));
    });
    for (let i = this.#leaves - 1; i > 0; i--)
      for (let k = 0; k < 4; k++) {
        const a = bounds[8 * i + k] as number;
        const b = bounds[8 * i + 4 + k] as number;
        bounds[4 * i + k] = k < 2 ? Math.min(a, b) : Math.max(a, b);
      }
  }

  /**
   * The place in the list of the first box at `from` or after it that meets `box`, or comes within
   * a few millimetres of it. The length of the list where there is none.
   */
  next({ min, max }: Box, from: number): number {
    if (from >= this.#count) return this.#count;
    const bounds = this.#bounds;
    const [x0, y0] = [min[0] - CLEARANCE, min[1] - CLEARANCE];
    const [x1, y1] = [max[0] + CLEARANCE, max[1] + CLEARANCE];
    let node = this.#leaves + from;
    while (node > 0) {
      const meets =
        (bounds[4 * node] as number) <= x1 &&
        (bounds[4 * node + 1] as number) <= y1 &&
        (bounds[4 * node + 2] as number) >= x0 &&
        (bounds[4 * node + 3] as number) >= y0;
      if (meets) {
        if (node >= this.#leaves) return node - this.#leaves;
        node *= 2;
        continue;
      }
      // On to the next part of the tree: beside this one, or beside the nearest one above it.
      while (node % 2 === 1) node = (node - 1) / 2;
      if (node > 0) node++;
    }
    return this.#count;
  }

  /** The places in the list of the boxes at `from` or after it that meet `box`, in order. */
  *meeting(box: Box, from = 0): Generator<number> {
    for (
      let at = this.next(box, from);
      at < this.#count;
      at = this.next(box, at + 1)
    )
      yield at;
  }
}
