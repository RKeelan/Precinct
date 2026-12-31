import { describe, expect, test } from "bun:test";
import { type Extent, ExtentIndex } from "./extent-index.ts";

/** Numbers from 0 to 1 that are the same each time. */
function numbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

/** Boxes of many sizes over a plan 40 m across, some of them with no foot or no top. */
function extents(count: number, seed: number): Extent[] {
  const next = numbers(seed);
  return Array.from({ length: count }, () => {
    const [x, y, z] = [40 * next(), 40 * next(), 12 * next()];
    const size = next() < 0.1 ? 30 : 2;
    return {
      min: [x, y],
      max: [x + size * next(), y + size * next()],
      low: next() < 0.1 ? undefined : z,
      high: next() < 0.1 ? undefined : z + 3 * next(),
    };
  });
}

const meet = (a: Extent, b: Extent, gap: number) =>
  ([0, 1] as const).every(
    (k) => a.min[k] <= b.max[k] + gap && b.min[k] <= a.max[k] + gap,
  ) &&
  (a.low ?? -Infinity) <= (b.high ?? Infinity) + gap &&
  (b.low ?? -Infinity) <= (a.high ?? Infinity) + gap;

describe("the extents that an index finds near another", () => {
  test.each([4, 5, 17, 300])(
    "are those that comparing it with all %d finds, in order",
    (count) => {
      const list = extents(count, 7);
      const index = ExtentIndex.of(list);
      let some = 0;
      for (const extent of extents(200, 11)) {
        const found = index.meeting(extent);
        const near = (gap: number) =>
          list.flatMap((other, i) => (meet(extent, other, gap) ? [i] : []));
        expect(found).toEqual(near(0.005));
        // Every tolerance of the format is within the gap.
        expect(found).toEqual(expect.arrayContaining(near(0.001)));
        some += found.length;
      }
      expect(some).toBeGreaterThan(0);
    },
  );

  test("leave out those of empty outlines", () => {
    const empty: Extent = {
      min: [Infinity, Infinity],
      max: [-Infinity, -Infinity],
    };
    const everywhere: Extent = {
      min: [-Infinity, -Infinity],
      max: [Infinity, Infinity],
    };
    const room: Extent = { min: [0, 0], max: [4, 4], low: 0, high: 3 };
    expect(ExtentIndex.of([]).meeting(everywhere)).toEqual([]);
    expect(ExtentIndex.of([empty, room]).meeting(everywhere)).toEqual([1]);
    expect(ExtentIndex.of([room]).meeting(empty)).toEqual([]);
  });

  test("are few where the list is long", () => {
    const row = Array.from({ length: 10000 }, (_, i): Extent => ({
      min: [4 * i, 0],
      max: [4 * i + 3, 3],
    }));
    let looked = 0;
    const index = new ExtentIndex(row.length, (i) => row[i] as Extent);
    for (const extent of row) looked += index.meeting(extent).length;
    expect(looked).toBe(row.length);
  });
});
