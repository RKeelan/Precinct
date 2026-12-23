import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { checkBuilding } from "../check.ts";
import { checkRange, misjudged, type Range } from "./test-range-checks.ts";
import { randomRange } from "./test-ranges.ts";

// Building both drawings and following the sightlines can take several seconds on a busy machine.
setDefaultTimeout(60_000);

/** The first seeds in a series that give valid buildings. */
function validSeeds(first: number, step: number, count: number): number[] {
  const seeds: number[] = [];
  for (let seed = first; seeds.length < count; seed += step) {
    if (seed >= first + 50 * step)
      throw new Error(`Too few valid ranges from ${first}`);
    const { file } = randomRange(seed);
    if (checkBuilding(JSON.stringify(file)).length === 0) seeds.push(seed);
  }
  return seeds;
}

describe("the rooms of random ranges are enclosed where the flood does not reach them", () => {
  const judge = (range: Range) =>
    expect(misjudged(range), JSON.stringify(range.file)).toEqual([]);

  // Every third range is walled, where one gap decides whether the rooms are open. Every tenth is a
  // round building.
  for (const [name, first, step, count] of [
    ["in a range that is mostly walled", 5001, 3, 16],
    ["in a round building", 26, 10, 10],
  ] as const)
    test.each(validSeeds(first, step, count))(`${name}, %i`, (seed) => {
      judge(randomRange(seed));
    });
});

describe("random ranges look right from outdoors", () => {
  // Each of the first two pairs has a range with narrow gaps and a round building. The rest have rare
  // combinations: an upper wall's foot over a vault, a riser along part of a room's
  // side, a sliver of a wall top, a loft that opens over a low wall beside a vault, rooms seen only
  // through a loft, a slab over such a wall, a loft beneath the foot of an upper wall, a vault that
  // opens to a room within a mass, a mass over a low wall beside a vault, a wall top with slivers
  // of no area, and masses through a roof, over the heads of walls, thin above them, and beside a
  // gable.
  for (const seed of [
    ...validSeeds(5, 1, 2),
    ...validSeeds(1005, 1, 2),
    104,
    617,
    688,
    833,
    5394,
    805000,
    868000,
    94002,
    3084,
    441,
    579,
    1239,
    7,
    1007,
  ])
    test(`range ${seed}`, () => {
      expect(checkRange(randomRange(seed))).toBe(true);
    });
});
