/** The walls of a round room where a neighbour shares part of its circle. */

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { checkBuilding } from "../check.ts";
import type { Space, WallSpec } from "../format/building.ts";
import type { Point } from "../model/vector.ts";
import { layOut, layOutAsFarAsBuilt } from "./index.ts";
import { shellGaps } from "./test-closure.ts";
import { modelOf } from "./test-outdoor.ts";
import { onPlot } from "./test-ranges.ts";
import { besideTower, randomRound, randomTower } from "./test-rounds.ts";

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

describe("where a house touches a round tower to within a millimetre", () => {
  // The tower's eaves reach over the house's roof, and overlapping roofs are not cut.
  const built = (seed: number) => {
    const { layout, unbuilt } = layOutAsFarAsBuilt(
      modelOf(randomTower(seed)),
      "full",
    );
    return { layout, unbuilt: unbuilt.map(({ feature }) => feature) };
  };

  test.each([3, 10, 15, 17, 108])("no gap shows in building %d", (seed) => {
    expect(shellGaps(built(seed).layout)).toEqual([]);
  });

  test.each([0, 5, 20, 38, 75])("the tower is built in building %d", (seed) => {
    expect(built(seed).unbuilt).toEqual(["house-roof"]);
  });
});

describe("where a neighbour touches a round tower", () => {
  const mm = (x: number) => Number(x.toFixed(3));
  const room = (outline: Space["outline"], top: number): Space => ({
    level: "ground",
    outline,
    ceiling: { kind: "flat", top },
  });
  const towerBeside = (radius: number, outline: Space["outline"], top = 3) => ({
    ...onPlot({
      origin: [16, 16],
      rotation: 0,
      levels: { ground: 0 },
      spaces: {
        tower: room({ circle: [0, 0, radius] }, top),
        beside: room(outline, 3),
      },
      roofs: {
        "tower-roof": { kind: "flat", over: "tower", eaves: top + 0.4 },
        "beside-roof": { kind: "flat", over: "beside", eaves: 3.4 },
      },
    }),
    defaults: { wall: stone(0.4), partition: stone(0.4), surface: "stone" },
  });

  // Rounding decides whether a line and a circle that touch are found to meet once, twice or not at
  // all, so each side is tried with towers of many sizes.
  test.each<[string, (radius: number) => Space["outline"]]>([
    ["a house to the east", (r) => ({ rect: [r, -2, 4, 4] })],
    ["a house to the north", (r) => ({ rect: [-2, r, 4, 4] })],
    ["a house to the west", (r) => ({ rect: [mm(-r - 4), -2, 4, 4] })],
    ["a house to the south", (r) => ({ rect: [-2, mm(-r - 4), 4, 4] })],
    ["a tower to the east", (r) => ({ circle: [mm(r + 1.5), 0, 1.5] })],
    ["a tower to the north", (r) => ({ circle: [0, mm(r + 1.5), 1.5] })],
    ["a tower to the west", (r) => ({ circle: [mm(-r - 1.5), 0, 1.5] })],
    ["a tower to the south", (r) => ({ circle: [0, mm(-r - 1.5), 1.5] })],
  ])("%s that touches it exactly is accepted", (_, outline) => {
    const refused = Array.from({ length: 16 }, (_, k) => mm(1.2 + 0.107 * k))
      .map((radius) => {
        const file = towerBeside(radius, outline(radius));
        const findings = checkBuilding(JSON.stringify(file));
        return { radius, findings: findings.map(({ message }) => message) };
      })
      .filter(({ findings }) => findings.length > 0);
    expect(refused).toEqual([]);
  });

  /** A house to the north-west whose corner is a millimetre inside the circle each way. */
  const cornerInside = (radius: number): Space["outline"] => {
    const [east, south] = [-0.001, mm(radius - 0.001)];
    return {
      points: [
        [east, south],
        [east, mm(south + 3.3)],
        [mm(east - 5), mm(south + 3.3)],
        [mm(east - 5), south],
      ],
    };
  };

  test.each([2.07, 2.157, 2.244, 2.331])(
    "no wall is missing above a house a millimetre inside a taller tower of radius %d",
    (radius) => {
      const file = towerBeside(radius, cornerInside(radius), 4.6);
      const { layout } = layOutAsFarAsBuilt(modelOf(file), "full");
      expect(shellGaps(layout)).toEqual([]);
    },
  );

  test.each([1.327, 1.962])(
    "no gap shows by a house whose corner lies a millimetre inside a circle of radius %d",
    (radius) => {
      const east = mm(0.001 - radius);
      const points: Point[] = [
        [east, 0],
        [east, 6],
        [mm(east - 4), 6],
        [mm(east - 4), 0],
      ];
      expect(gaps(towerBeside(radius, { points }))).toEqual([]);
    },
  );
});
