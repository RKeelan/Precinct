/** The walls of a round room where a neighbour shares part of its circle. */

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { checkBuilding } from "../check.ts";
import type { WallSpec } from "../format/building.ts";
import { layOut } from "./index.ts";
import { shellGaps } from "./test-closure.ts";
import { modelOf } from "./test-outdoor.ts";
import { besideTower, randomRound } from "./test-rounds.ts";

// Each building can take several seconds on a busy machine.
setDefaultTimeout(20_000);

const stone = (thickness: number): WallSpec => ({
  construction: "masonry",
  thickness,
});

/** The edges that nothing meets. */
function gaps(file: unknown) {
  return shellGaps(layOut(modelOf(file), "full"));
}

describe("no gap shows where the walls of a round room and its neighbour meet", () => {
  test.each([
    1, 15, 16, 23, 31, 36, 42, 61, 77, 84, 87, 89, 92, 100, 103, 110, 242, 268,
    281,
  ])("in building %d", (seed) => {
    expect(gaps(randomRound(seed))).toEqual([]);
  });

  test("where the neighbour's walls start a millimetre from the circle's seam", () => {
    const file = besideTower({
      radius: 1.6,
      points: [
        [1.6, -0.001],
        [3.5, 0.001],
        [3.5, 3.6],
        [0, 3.6],
        [0, 1.6, -0.469],
      ],
      edges: [null, null, null, { wall: stone(0.36) }, null],
      shared: stone(0.3),
      wall: stone(0.67),
      origin: [10, 14],
      rotation: 270,
    });
    expect(gaps(file)).toEqual([]);
  });
});

describe("where a side wall's corner reaches through the thin wall between the rooms", () => {
  // The side wall leans, so the corner of its square end passes further through the curved wall the
  // thicker it is.
  const poking = (thickness: number, tower: number) =>
    besideTower({
      radius: 3.039,
      points: [
        [0, -3.039],
        [1.823, -7.231],
        [7.224, -1.108],
        [3.039, 0, -0.89],
      ],
      edges: [{ wall: stone(thickness) }, null, null, null],
      shared: stone(0.202),
      wall: stone(tower),
      origin: [19.712, 14.217],
      rotation: 0,
    });

  test.each([
    [0.57, 0.324],
    [0.57, 0.202],
    [0.574, 0.324],
  ])("by under two millimetres, no gap shows (%d, %d)", (thickness, tower) => {
    expect(gaps(poking(thickness, tower))).toEqual([]);
  });

  test("by more, the overlap is reported", () => {
    const findings = checkBuilding(JSON.stringify(poking(0.593, 0.324)));
    expect(findings.map((f) => f.message)).toEqual([
      'the space\'s clear interior overlaps wall "hall:3"',
    ]);
  });
});
