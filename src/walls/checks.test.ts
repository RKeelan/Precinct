import { describe, expect, test } from "bun:test";
import type { BuildingFile } from "../format/building.ts";
import { changed, resolved, testFile } from "../model/test-file.ts";
import { checkWalls } from "./derive.ts";

/** The wall findings of a file that resolves with no findings, each as `path: message (feature)`. */
function findingsOf(file: BuildingFile): string[] {
  const result = resolved(file);
  if (!result.ok) {
    throw new Error(
      `the file does not resolve: ${JSON.stringify(result.findings)}`,
    );
  }
  return checkWalls(result.building).map(
    (f) => `${f.path}: ${f.message} (${f.feature})`,
  );
}

const hall = "/buildings/house/spaces/hall";

/** A room east of the hall, sharing its edge 1, under a roof of its own. */
function withStore(file: BuildingFile, edges: (string | null)[]): void {
  const house = file.buildings?.house;
  if (house === undefined) return;
  house.spaces = {
    ...house.spaces,
    store: {
      level: "ground",
      outline: { rect: [8, 0, 3, 5] },
      edges,
      ceiling: { kind: "flat", top: 2.8 },
    },
  };
  house.roofs = {
    ...house.roofs,
    "store-roof": { kind: "flat", over: "store", eaves: 3 },
  };
}

describe("the walls' consistency checks", () => {
  test("the test file has no wall findings", () => {
    expect(findingsOf(testFile())).toEqual([]);
  });

  test("two entries on one stretch that differ", () => {
    const file = changed((f) => {
      f.types = {
        ...f.types,
        walls: {
          ...f.types?.walls,
          board: { construction: "timber", thickness: 0.2 },
        },
      };
      withStore(f, [null, null, null, "board"]);
    });
    expect(findingsOf(file)).toEqual([
      `/buildings/house/spaces/store/edges/3: the entry differs from the one space "hall" states for the same stretch (store:3)`,
    ]);
  });

  test("a stretch that needs a default wall type where none is stated", () => {
    const file = changed((f, house) => {
      delete f.defaults;
      const space = house.spaces?.hall;
      if (space !== undefined) delete space.edges;
    });
    expect(findingsOf(file)).toEqual([
      `${hall}: the wall needs a default "wall" wall type, and none is stated (hall)`,
    ]);
  });

  test("a wall whose top nothing sets", () => {
    const file = changed((_, house) => {
      delete house.roofs;
    });
    expect(findingsOf(file)).toEqual([
      `${hall}/edges: nothing sets the top of the wall (hall)`,
    ]);
  });

  test("a wall whose top is not above its base", () => {
    const file = changed((_, house) => {
      const space = house.spaces?.hall;
      if (space !== undefined) {
        space.edges = [
          { wall: "stone", base: 2, top: 1 },
          "stone",
          "stone",
          "stone",
        ];
      }
    });
    expect(findingsOf(file)).toEqual([
      `${hall}/edges/0: the wall's top is not above its base (hall:0)`,
    ]);
  });

  test("a party wall with a space on its far side", () => {
    const file = changed((f, house) => {
      const space = house.spaces?.hall;
      if (space !== undefined)
        space.edges = ["stone", "neighbour", "stone", "stone"];
      withStore(f, [null, null, null, null]);
    });
    expect(findingsOf(file)).toEqual([
      `${hall}/edges/1: a party wall cannot have a space on its far side, but space "store" lies there (hall:1)`,
    ]);
  });

  test('a space with "ceiling": "roof" that is not wholly under roofs', () => {
    const file = changed((_, house) => {
      const space = house.spaces?.hall;
      if (space !== undefined) space.ceiling = "roof";
      house.roofs = {
        roof: {
          kind: "pitched",
          outline: { rect: [0, 0, 4, 5] },
          eaves: 3,
          slopes: [40, null, 40, null],
        },
      };
    });
    expect(findingsOf(file)).toContain(
      `${hall}/ceiling: the ceiling is "roof", but part of the space is not under a roof (hall)`,
    );
  });

  test("a space whose roof is not above its floor", () => {
    const file = changed((_, house) => {
      const space = house.spaces?.hall;
      if (space !== undefined) space.ceiling = "roof";
      house.roofs = { roof: { kind: "flat", over: "hall", eaves: -0.5 } };
    });
    expect(findingsOf(file)).toContain(
      `${hall}/ceiling: the roof over the space is not above its floor (hall)`,
    );
  });

  test("a roof that passes between a space's floor and its ceiling's top", () => {
    const file = changed((_, house) => {
      const space = house.spaces?.hall;
      if (space !== undefined) space.ceiling = { kind: "flat", top: 4 };
    });
    expect(findingsOf(file)).toEqual([
      `${hall}/ceiling/top: roof "roof" passes between the floor and the ceiling's top (hall)`,
    ]);
  });

  test("a floor slab that reaches below a roof beneath it", () => {
    const file = changed((_, house) => {
      house.spaces = {
        ...house.spaces,
        loft: {
          level: "first",
          floor: 3.2,
          outline: { rect: [0, 0, 8, 5] },
          edges: "stone",
          ceiling: { kind: "flat", top: 5 },
        },
      };
      house.roofs = {
        roof: { kind: "flat", over: "hall", eaves: 2.9 },
        "loft-roof": { kind: "flat", over: "loft", eaves: 5.5 },
      };
    });
    expect(findingsOf(file)).toEqual([
      `/buildings/house/spaces/loft: the floor slab reaches below roof "roof" (loft)`,
    ]);
  });

  test("a space on the ground that lies outside the plot's outline", () => {
    const file = changed((_, house) => {
      house.origin = [35, 10];
    });
    expect(findingsOf(file)).toEqual([
      `${hall}/outline: the space lies outside the plot's outline (hall)`,
    ]);
  });

  test("a mass on the ground that lies outside the plot's outline", () => {
    const file = changed((_, __, plot) => {
      plot.masses = {
        block: { outline: { rect: [38, 0, 4, 4] }, bottom: 0, top: 2 },
      };
    });
    expect(findingsOf(file)).toEqual([
      "/plot/masses/block/outline: the mass lies outside the plot's outline (block)",
    ]);
  });

  test.each([
    [2.5, "the opening rises above the top of its wall"],
    [-1, "the opening's sill is below the foot of its wall"],
  ])("an opening with its sill at %p that is off its wall", (sill, message) => {
    const file = changed((_, house) => {
      house.openings = {
        "front-door": { on: "hall", edge: 0, at: 4, type: "door", sill },
      };
    });
    expect(findingsOf(file)).toEqual([
      `/buildings/house/openings/front-door/sill: ${message} (front-door)`,
    ]);
  });

  test("an opening that rises above a gable's slope at a jamb", () => {
    const file = changed((_, house) => {
      house.openings = {
        window: {
          on: "hall",
          edge: 1,
          at: 0.6,
          width: 1,
          height: 3.2,
          sill: 0,
        },
      };
    });
    expect(findingsOf(file)).toEqual([
      "/buildings/house/openings/window/sill: the opening rises above the top of its wall (window)",
    ]);
  });

  test("an opening off its wall at the default sill is found at the opening", () => {
    const file = changed((_, house) => {
      house.openings = {
        tall: { on: "hall", edge: 0, at: 4, width: 1, height: 3.5 },
      };
    });
    expect(findingsOf(file)).toEqual([
      "/buildings/house/openings/tall: the opening rises above the top of its wall (tall)",
    ]);
  });

  test("a space partly over a cellar whose part on the ground lies outside the plot's outline", () => {
    const file = changed((_, house, plot) => {
      plot.outline = { rect: [0, 0, 16, 40] };
      house.levels = { cellar: -2.5, ground: 0, first: 3 };
      house.spaces = {
        ...house.spaces,
        cellar: {
          level: "cellar",
          outline: { rect: [0, 0, 4, 5] },
          edges: "stone",
          ceiling: { kind: "flat", top: -0.3 },
        },
      };
    });
    expect(
      findingsOf(file).filter((f) => f.includes("outside the plot")),
    ).toEqual([
      `${hall}/outline: the space lies outside the plot's outline (hall)`,
    ]);
  });

  test("a free-standing wall that starts in a hall over a cellar, with no base or top", () => {
    const file = changed((_, house) => {
      house.levels = { cellar: -2.5, ground: 0, first: 3 };
      house.spaces = {
        ...house.spaces,
        cellar: {
          level: "cellar",
          outline: { rect: [0, 0, 8, 5] },
          edges: "stone",
          ceiling: { kind: "flat", top: -0.3 },
        },
      };
      house.walls = {
        screen: {
          path: [
            [2, 1],
            [2, 4],
          ],
          construction: "masonry",
          thickness: 0.2,
        },
      };
    });
    expect(findingsOf(file)).toEqual([
      "/buildings/house/walls/screen: the wall's path starts in more than one space, so the wall must state its base (screen)",
    ]);
  });

  test("an opening within its wall, at the default sill, is no finding", () => {
    const file = changed((_, house) => {
      house.openings = {
        "front-door": { on: "hall", edge: 0, at: 4, type: "door" },
      };
    });
    expect(findingsOf(file)).toEqual([]);
  });

  test("a free-standing wall whose top nothing sets, and one whose top is below its base", () => {
    const file = changed((_, __, plot) => {
      plot.walls = {
        fence: {
          path: [
            [0, 30],
            [10, 30],
          ],
          construction: "timber",
          thickness: 0.1,
        },
        kerb: {
          path: [
            [0, 35],
            [10, 35],
          ],
          construction: "masonry",
          thickness: 0.3,
          base: 1,
          top: 0.5,
        },
      };
    });
    expect(findingsOf(file)).toEqual([
      "/plot/walls/fence: nothing sets the top of the wall (fence)",
      "/plot/walls/kerb/top: the wall's top is not above its base (kerb)",
    ]);
  });

  test("no findings where a feature the walls come from did not resolve", () => {
    const file = changed((_, house) => {
      house.roofs = { roof: { kind: "flat", over: "nowhere", eaves: 3 } };
    });
    const result = resolved(file);
    expect(result.ok).toBe(false);
    expect(checkWalls(result.building)).toEqual([]);
  });
});
