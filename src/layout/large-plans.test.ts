import { describe, expect, spyOn, test } from "bun:test";
import * as bodies from "../bodies/layout.ts";
import { checkBuilding } from "../check.ts";
import type { BuildingFile, Opening, Space } from "../format/building.ts";
import plain from "../looks/plain/index.ts";
import { resolve } from "../model/resolve.ts";
import * as vector from "../model/vector.ts";
import * as box from "../walls/box.ts";
import * as arrangement from "./arrangement.ts";
import { build, buildLayout } from "./build.ts";
import { layOut, layOutFor } from "./index.ts";

/** A house two storeys high with rooms in a row, each with a door to the street. */
function terrace(rooms: number): BuildingFile {
  const places = [0, 1].flatMap((storey) =>
    Array.from({ length: rooms }, (_, i) => ({ storey, i })),
  );
  return {
    version: 1,
    id: "terrace",
    types: { walls: { stone: { construction: "masonry", thickness: 0.4 } } },
    defaults: { wall: "stone" },
    plot: {
      outline: { rect: [-5, -5, 4 * rooms + 10, 15] },
      frontage: [0],
      levels: { yard: 0 },
    },
    buildings: {
      house: {
        origin: [0, 0],
        levels: { lower: 0, upper: 3 },
        spaces: Object.fromEntries(
          places.map(({ storey, i }): [string, Space] => [
            `room-${storey}-${i}`,
            {
              level: storey === 0 ? "lower" : "upper",
              outline: { rect: [4 * i, 0, 4, 5] },
              ceiling: { kind: "flat", top: 3 * storey + 2.7 },
            },
          ]),
        ),
        roofs: {
          roof: {
            kind: "flat",
            outline: { rect: [0, 0, 4 * rooms, 5] },
            eaves: 6,
          },
        },
        openings: Object.fromEntries(
          places.map(({ storey, i }): [string, Opening] => [
            `door-${storey}-${i}`,
            {
              on: `room-${storey}-${i}`,
              edge: 0,
              at: 2,
              width: 1,
              height: 2,
              kind: "door",
              ...(storey === 0 ? { entrance: true } : {}),
            },
          ]),
        ),
      },
    },
  };
}

/** How many times some work compares two boxes or two ranges of heights, or a point and a ring. */
function comparisons(work: () => unknown): number {
  const spies = [
    spyOn(bodies, "shared"),
    spyOn(box, "boxesMeet"),
    spyOn(box, "inBox"),
    spyOn(vector, "dot"),
    spyOn(arrangement, "inRing"),
    spyOn(arrangement, "boundaryStations"),
  ];
  try {
    work();
    return spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

describe("a long row of rooms", () => {
  test("has no findings", () => {
    expect(checkBuilding(JSON.stringify(terrace(3)))).toEqual([]);
  });

  test.each([
    [
      "check",
      (rooms: number) =>
        comparisons(() => checkBuilding(JSON.stringify(terrace(rooms)))),
    ],
    [
      "build",
      (rooms: number) => {
        const { building } = resolve(terrace(rooms));
        return comparisons(() => build(building, plain, "full"));
      },
    ],
  ])("takes work in step with its size to %s", (_, measure) => {
    const [small, large] = [20, 40].map(measure) as [number, number];
    expect(small).toBeGreaterThan(1000);
    expect(large / small).toBeLessThan(2.2);
  });
});

test("a look that dresses no walls builds the same model with and without their descriptions", () => {
  const { building } = resolve(terrace(3));
  const layout = layOut(building, "full");
  expect(layout.wallFaces.length).toBeGreaterThan(0);
  expect(layOutFor(building, "full", plain)).toEqual({
    ...layout,
    wallFaces: [],
  });
  expect(build(building, plain, "full")).toEqual(buildLayout(layout, plain));

  const dressed = {
    ...plain,
    constructions: {
      ...plain.constructions,
      masonry: { material: "masonry", dress: () => undefined },
    },
  };
  expect(layOutFor(building, "full", dressed)).toEqual(layout);
});
