import { describe, expect, test } from "bun:test";
import {
  allHolders,
  defaultsFor,
  feature,
  isBuilt,
  heightToPlot,
  holderById,
  holderOf,
  spaceById,
  toPlot,
} from "./queries.ts";
import { changed, findingsOf, resolved, testFile } from "./test-file.ts";
import type { BuildingModel } from "./types.ts";

/** The model of a file that must resolve with no findings. */
function modelOf(file: ReturnType<typeof testFile>): BuildingModel {
  const result = resolved(file);
  if (!result.ok) throw new Error(JSON.stringify(result.findings));
  return result.building;
}

function house(model: BuildingModel) {
  const building = model.buildings.get("house");
  if (building === undefined) throw new Error("no house");
  return building;
}

const round = (value: number) => Math.round(value * 1e6) / 1e6;

test("the test file resolves with no findings", () => {
  expect(findingsOf(testFile())).toEqual([]);
});

describe("frames", () => {
  const model = modelOf(
    changed((_, h) => {
      h.origin = [10, 5];
      h.rotation = 90;
      h.datum = 0.4;
      h.wings = { tower: { origin: [4, 0], rotation: 90 } };
    }),
  );

  test("a building's frame and facing in the plot's", () => {
    const building = house(model);
    expect(building.frame).toEqual({
      origin: [10, 5],
      axis: [0, 1],
      rotation: 90,
      datum: 0.4,
    });
    // Facing −y in its own frame, turned by 90 degrees, faces +x.
    expect(building.plotFacing).toBe(0);
    expect(toPlot(building, [2, 0])).toEqual([10, 7]);
    expect(heightToPlot(building, 3)).toBeCloseTo(3.4, 9);
  });

  test("a wing's frame is its placement in its building's, carried into the plot's", () => {
    const wing = house(model).wings.get("tower");
    if (wing === undefined) throw new Error("no wing");
    expect(wing.placement).toMatchObject({ origin: [4, 0], rotation: 90 });
    expect(wing.frame.origin).toEqual([10, 9]);
    expect(wing.frame.rotation).toBe(180);
    expect(wing.frame.datum).toBe(0.4);
    expect(toPlot(wing, [1, 0])).toEqual([9, 9]);
    expect(holderById(model, "tower")).toBe(wing);
  });
});

describe("heights", () => {
  test("levels, offsets and a wing's use of its building's levels", () => {
    const model = modelOf(
      changed((_, h) => {
        h.levels = {
          ground: 0.15,
          first: 3,
          podium: {
            height: 1.2,
            solid: true,
            from: { level: "ground", offset: -1 },
          },
        };
        const hall = h.spaces?.hall;
        if (hall !== undefined) hall.floor = { level: "ground", offset: 0.3 };
        h.wings = {
          tower: {
            levels: { belfry: 9 },
            spaces: {
              stage: {
                level: "belfry",
                outline: { rect: [20, 0, 4, 4] },
                ceiling: { kind: "flat", top: { level: "first", offset: 8 } },
              },
            },
          },
        };
      }),
    );
    const building = house(model);
    expect(building.levels.get("podium")).toMatchObject({
      height: 1.2,
      solid: true,
      from: -0.85,
    });
    expect(round(building.spaces.get("hall")?.floor ?? 0)).toBe(0.45);
    const stage = spaceById(model, "stage");
    expect(stage?.floor).toBe(9);
    expect(stage?.ceiling).toEqual({ kind: "flat", vault: false, top: 11 });
  });
});

describe("types and defaults", () => {
  test("the nearest defaults that state each property", () => {
    const model = modelOf(
      changed((file, h) => {
        file.defaults = { wall: "stone", floor: 0.25 };
        h.defaults = {
          partition: { construction: "timber-frame", thickness: 0.15 },
        };
        h.wings = {
          tower: {
            defaults: {
              wall: { construction: "masonry.ashlar", thickness: 1 },
            },
          },
        };
      }),
    );
    expect(model.plot.defaults).toMatchObject({
      wall: { type: "stone", thickness: 0.5 },
      partition: { type: "stone" },
      surface: "earth",
      floor: 0.25,
    });
    expect(defaultsFor(model, "hall")).toMatchObject({
      wall: { type: "stone" },
      partition: { construction: "timber-frame", thickness: 0.15 },
    });
    expect(house(model).wings.get("tower")?.defaults).toMatchObject({
      wall: { construction: "masonry.ashlar", thickness: 1 },
      partition: { construction: "timber-frame" },
      floor: 0.25,
    });
  });

  test("types expanded into the features that name them", () => {
    const model = modelOf(
      changed((file, h) => {
        if (file.types?.openings !== undefined) {
          file.types.openings.lancet = {
            width: 0.6,
            height: 2,
            head: "pointed",
          };
        }
        h.openings = {
          "front-door": { on: "hall", edge: 0, at: 2, type: "door" },
          slit: { on: "hall", edge: 1, at: 2.5, type: "lancet", sill: "first" },
        };
        h.fixtures = {
          "hall-stool": { type: "stool", in: "hall", position: [2, 2] },
          fire: {
            kind: "fire",
            in: "hall",
            position: [4, 4],
            width: 0.6,
            depth: 0.4,
            height: 0.3,
          },
        };
      }),
    );
    const building = house(model);
    expect(building.openings.get("front-door")).toMatchObject({
      type: "door",
      width: 1,
      height: 2,
      head: "flat",
      kind: "door",
      face: "outside",
      sill: 0,
      at: 2,
    });
    expect(building.openings.get("slit")).toMatchObject({ sill: 3 });
    expect(building.openings.get("slit")?.rise).toBeCloseTo(0.5196, 9);
    expect(building.fixtures.get("hall-stool")).toMatchObject({
      type: "stool",
      kind: "seat",
      diameter: 0.4,
      light: false,
    });
    expect(building.fixtures.get("fire")?.light).toBe(true);
    expect(building.spaces.get("hall")?.edges).toEqual(
      Array(4).fill({
        entry: "wall",
        wall: {
          type: "stone",
          construction: "masonry",
          thickness: 0.5,
          party: false,
        },
        party: false,
      }),
    );
  });

  test("an edge entry with heights and a party wall type", () => {
    const model = modelOf(
      changed((_, h) => {
        const hall = h.spaces?.hall;
        if (hall === undefined) return;
        hall.edges = [
          { wall: "stone", base: 0.5, top: "first" },
          "neighbour",
          null,
          "open",
        ];
      }),
    );
    const edges = house(model).spaces.get("hall")?.edges;
    expect(edges?.[0]).toMatchObject({
      entry: "wall",
      base: 0.5,
      top: 3,
      party: false,
    });
    expect(edges?.[1]).toMatchObject({ entry: "wall", party: true });
    expect(edges?.slice(2)).toEqual([null, "open"]);
  });
});

describe("positions and copies", () => {
  const model = modelOf(
    changed((_, h) => {
      h.openings = {
        window: {
          on: "hall",
          edge: 0,
          division: "bays",
          bays: [1, 2],
          type: "door",
        },
        "back-window": {
          on: "hall",
          edge: 2,
          division: "bays",
          bay: 0,
          type: "door",
        },
        "wide-window": {
          on: "hall",
          edge: 0,
          division: "bays",
          bay: [0, 1],
          offset: 0.5,
          type: "door",
        },
      };
      h.supports = {
        buttress: {
          kind: "buttress",
          on: "hall",
          edge: 0,
          division: "bays",
          lines: [0, 4],
          width: 0.5,
          projection: 0.6,
          height: 2,
        },
        corner: {
          kind: "buttress",
          on: "hall",
          edge: 1,
          vertex: true,
          width: 0.5,
          projection: 0.6,
          height: 2,
        },
      };
    }),
  );
  const building = house(model);

  test("each copy is a feature of its own, at the centre of its bay", () => {
    expect([...building.openings.keys()]).toEqual([
      "window-1",
      "window-2",
      "back-window",
      "wide-window",
    ]);
    expect(building.openings.get("window-1")).toMatchObject({
      at: 3,
      copyOf: "window",
    });
    expect(building.openings.get("window-2")?.at).toBe(5);
    expect(model.features.get("window-2")).toEqual({
      id: "window-2",
      sort: "opening",
      holder: "house",
      path: "/buildings/house/openings/window",
      copyOf: { id: "window", number: 2 },
      resolved: true,
    });
    expect(model.features.get("window")?.copies).toEqual([
      "window-1",
      "window-2",
    ]);
  });

  test("a bay on an edge that runs against the division's axis", () => {
    // Edge 2 runs from [8, 5] to [0, 5]; bay 0's centre, x = 1, is 7 along it.
    expect(building.openings.get("back-window")?.at).toBe(7);
  });

  test("a run of bays, with an offset towards the edge's end", () => {
    // Bays 0 and 1 run from line 0 at 0 to line 2 at 4: centre 2, then 0.5 on.
    expect(building.openings.get("wide-window")?.at).toBe(2.5);
  });

  test("copies on division lines, and a support on a vertex", () => {
    expect(
      [0, 1, 2, 3, 4].map((n) => building.supports.get(`buttress-${n}`)),
    ).toMatchObject([{ at: 0 }, { at: 2 }, { at: 4 }, { at: 6 }, { at: 8 }]);
    expect(building.supports.get("corner")).toMatchObject({
      placing: "attached",
      at: 0,
      vertex: true,
      face: "outside",
    });
  });
});

describe("arcades and vaults", () => {
  const model = modelOf(
    changed((_, h) => {
      const hall = h.spaces?.hall;
      if (hall === undefined) return;
      hall.edges = [
        {
          arcade: {
            kind: "arcade",
            pattern: [2, { count: 3 }],
            support: { kind: "column", diameter: 0.4 },
            height: 2,
          },
        },
        "stone",
        "stone",
        "stone",
      ];
      hall.ceiling = {
        kind: "groin",
        springing: 2,
        top: 2.8,
        division: "bays",
        span: 2,
      };
      h.openings = {
        light: { on: "hall", edge: 0, bay: 1, type: "door", sill: 1 },
      };
    }),
  );
  const hall = house(model).spaces.get("hall");

  test("an arcade's pattern divides its own edge", () => {
    const entry = hall?.edges[0];
    if (!isBuilt(entry) || entry.entry !== "arcade") {
      throw new Error("edge 0 is not an arcade");
    }
    expect(entry.arcade.division.lines).toEqual([
      { number: 0, at: 0 },
      { number: 1, at: 2 },
      { number: 2, at: 4 },
      { number: 3, at: 6 },
      { number: 4, at: 8 },
    ]);
    expect(entry.arcade).toMatchObject({ head: "round", sill: 0 });
    expect(house(model).openings.get("light")?.at).toBe(3);
  });

  test("a vault records the bays its space covers", () => {
    expect(hall?.ceiling).toMatchObject({
      vault: true,
      springing: 2,
      top: 2.8,
      division: "bays",
      bays: [0, 3],
      span: 2,
    });
  });
});

describe("roofs", () => {
  test("slopes take the roof's eaves, and a pyramid's apex its outline's centroid", () => {
    const model = modelOf(
      changed((_, h) => {
        h.roofs = {
          roof: {
            kind: "pitched",
            over: "hall",
            eaves: 3,
            slopes: [40, null, { pitch: 30, eaves: "first" }, null],
          },
          cap: {
            kind: "pyramid",
            outline: { rect: [20, 0, 4, 2] },
            eaves: 3,
            rise: 2,
          },
        };
      }),
    );
    const roofs = house(model).roofs;
    expect(roofs.get("roof")?.slopes).toEqual([
      { pitch: 40, eaves: 3 },
      null,
      { pitch: 30, eaves: 3 },
      null,
    ]);
    const apex = roofs.get("cap")?.apex ?? [0, 0];
    expect(apex[0]).toBeCloseTo(22, 9);
    expect(apex[1]).toBeCloseTo(1, 9);
  });
});

describe("the index", () => {
  test("holds every feature with its sort and holder", () => {
    const model = modelOf(
      changed((_, h) => {
        const hall = h.spaces?.hall;
        if (hall !== undefined) {
          hall.areas = { dais: { outline: { rect: [1, 1, 2, 2] }, rise: 0.2 } };
        }
      }),
    );
    expect(model.features.get("test")).toMatchObject({
      sort: "file",
      holder: "test",
    });
    expect(model.features.get("house")).toMatchObject({
      sort: "building",
      holder: "test",
    });
    expect(model.features.get("stone")).toMatchObject({ sort: "wall-type" });
    expect(model.features.get("dais")).toMatchObject({
      sort: "area",
      holder: "house",
      parent: "hall",
      path: "/buildings/house/spaces/hall/areas/dais",
    });
    expect(holderOf(model, "dais")?.id).toBe("house");
    expect(house(model).spaces.get("hall")?.areas.get("dais")?.floor).toBe(0.2);
  });
});

describe("partial resolution", () => {
  test("a feature that does not resolve is left out, and what depends on it is left out without a finding", () => {
    const file = changed((_, h) => {
      const hall = h.spaces?.hall;
      if (hall !== undefined) hall.level = "attic";
      h.openings = {
        "front-door": { on: "hall", edge: 0, at: 2, type: "door" },
      };
      h.roofs = {};
    });
    expect(findingsOf(file)).toEqual([
      '/buildings/house/spaces/hall/level: unknown level "attic" (hall)',
    ]);
    const result = resolved(file);
    expect(result.building.buildings.get("house")?.spaces.size).toBe(0);
    expect(result.building.buildings.get("house")?.openings.size).toBe(0);
  });
});

describe("what stays in the model", () => {
  test("an unresolved edge entry and ceiling are marked, and the space stays", () => {
    const result = resolved(
      changed((_, h) => {
        const hall = h.spaces?.hall;
        if (hall === undefined) return;
        hall.edges = ["brick", "stone", "stone", "stone"];
        hall.ceiling = { kind: "barrel", springing: "attic", top: 2.8 };
      }),
    );
    const hall = result.building.buildings.get("house")?.spaces.get("hall");
    expect(hall?.edges[0]).toBe("unresolved");
    expect(hall?.ceiling).toBe("unresolved");
    expect(result.building.features.get("hall")?.resolved).toBe(true);
  });

  test("a feature whose identifier is already used is left out, and the index keeps the first", () => {
    const result = resolved(
      changed((_, h) => {
        h.walls = {
          hall: {
            path: [
              [0, -2],
              [8, -2],
            ],
            type: "stone",
            top: 2,
          },
        };
      }),
    );
    const building = result.building.buildings.get("house");
    expect(building?.walls.size).toBe(0);
    expect(building?.spaces.has("hall")).toBe(true);
    expect(result.building.features.get("hall")?.path).toBe(
      "/buildings/house/spaces/hall",
    );
  });

  test("the index marks what did not resolve", () => {
    const result = resolved(
      changed((_, h) => {
        h.openings = {
          light: { on: "hall", edge: 0, at: 2, type: "door" },
          lost: { on: "hall", edge: 9, at: 2, type: "door" },
          row: {
            on: "hall",
            edge: 0,
            division: "bays",
            bays: [0, 1],
            type: "door",
          },
        };
      }),
    );
    const { features } = result.building;
    expect(features.get("light")?.resolved).toBe(true);
    expect(features.get("lost")?.resolved).toBe(false);
    expect(features.get("row")?.resolved).toBe(true);
    expect(features.get("row-0")?.resolved).toBe(true);
    expect(features.get("stone")?.resolved).toBe(true);
    expect(features.get("test")?.resolved).toBe(true);
  });

  test("a space records the holder of the level it names", () => {
    const model = modelOf(
      changed((_, h) => {
        h.wings = {
          tower: {
            spaces: {
              stage: {
                level: "first",
                outline: { rect: [20, 0, 4, 4] },
                ceiling: "none",
              },
            },
          },
        };
      }),
    );
    expect(spaceById(model, "stage")?.levelHolder).toBe("house");
    expect(spaceById(model, "hall")?.levelHolder).toBe("house");
  });

  test("a free-standing support in a space", () => {
    const model = modelOf(
      changed((_, h) => {
        h.supports = {
          pier: {
            kind: "pier",
            in: "hall",
            position: [4, 2],
            width: 0.6,
            depth: 0.4,
            rotation: 90,
            height: 2.8,
          },
        };
      }),
    );
    expect(house(model).supports.get("pier")).toMatchObject({
      placing: "free",
      in: "hall",
      position: [4, 2],
      rotation: 90,
      width: 0.6,
      depth: 0.4,
    });
  });
});

describe("queries", () => {
  const model = modelOf(
    changed((_, h) => {
      h.wings = { tower: { origin: [20, 0] } };
    }),
  );

  test("holders by identifier, and of a feature", () => {
    expect(holderById(model, "test")).toBe(model.plot);
    expect(holderById(model, "tower")?.sort).toBe("wing");
    expect(holderById(model, "nowhere")).toBeUndefined();
    expect(holderOf(model, "hall")?.id).toBe("house");
    expect(holderOf(model, "nowhere")).toBeUndefined();
    expect(feature(model, "roof")?.sort).toBe("roof");
    expect(allHolders(model).map((h) => h.id)).toEqual([
      "test",
      "house",
      "tower",
    ]);
  });

  test("a rotation and a facing are brought into [0, 360)", () => {
    const turned = modelOf(
      changed((_, h) => {
        h.rotation = -90;
        h.facing = 450;
      }),
    );
    expect(house(turned).frame.rotation).toBe(270);
    expect(house(turned).facing).toBe(90);
    expect(house(turned).plotFacing).toBe(0);
  });
});

describe("holders whose identifiers are already used", () => {
  test("a building or wing whose identifier is already used is left out, with its features", () => {
    const result = resolved(
      changed((file, h) => {
        h.wings = {
          hall: {
            spaces: {
              stage: {
                level: "ground",
                outline: { rect: [20, 0, 4, 4] },
                ceiling: "none",
              },
            },
          },
        };
        file.buildings = {
          ...file.buildings,
          stone: { origin: [30, 30], levels: { yard: 0 } },
        };
      }),
    );
    expect(result.ok).toBe(false);
    const model = result.building;
    expect([...model.buildings.keys()]).toEqual(["house"]);
    expect(model.buildings.get("house")?.wings.size).toBe(0);
    expect(spaceById(model, "stage")).toBeUndefined();
    expect(model.features.get("hall")).toMatchObject({
      sort: "space",
      resolved: true,
    });
    expect(model.features.get("stone")).toMatchObject({ sort: "wall-type" });
    expect(model.features.get("stage")?.resolved).toBe(false);
    expect(result.ok ? [] : result.findings.map((f) => f.path)).toEqual([
      "/buildings/house/wings/hall",
      "/buildings/stone",
    ]);
  });
});
