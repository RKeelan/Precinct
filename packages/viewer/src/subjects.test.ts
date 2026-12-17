import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  type BuildingFile,
  build,
  checkBuilding,
  parseBuilding,
  plainLook,
  resolve,
  walls,
} from "precinct";
import { aloneFile } from "./build.ts";
import { hiddenBy } from "./page/cut.ts";
import { ownerOf, spaceSubjectOf, subjectOf } from "./subjects.ts";

const examples = join(import.meta.dir, "..", "..", "..", "examples");

const fileOf = async (name: string) =>
  (await Bun.file(join(examples, name)).json()) as BuildingFile;

function modelOf(file: BuildingFile) {
  const text = JSON.stringify(file);
  expect(checkBuilding(text)).toEqual([]);
  const parsed = parseBuilding(text);
  if (!parsed.ok) throw new Error("The file does not parse");
  return resolve(parsed.file).building;
}

const subjectFor = (file: BuildingFile, id: string | null) => {
  const model = modelOf(file);
  return subjectOf(model, id, walls.deriveWalls(model).walls);
};

const houseFile = await fileOf("house.building.json");
const house = modelOf(houseFile);
const precinct = subjectFor(houseFile, null);
const alone = subjectFor(aloneFile(houseFile, "house"), "house");
const church = modelOf(await fileOf("parish-church.building.json"));
const tower = subjectOf(church, "church", walls.deriveWalls(church).walls);

const hidden = (back: readonly [number, number]) =>
  hiddenBy(alone.edges, "house", back);

describe("subjectOf", () => {
  test("takes the whole precinct at the plot's levels", () => {
    expect(precinct).toMatchObject({ id: null, label: "Precinct" });
    expect(precinct.levels.map((l) => l.name)).toEqual(["street"]);
    expect(precinct.owners).toBeUndefined();
  });

  test("takes a building at its own levels, lowest first", () => {
    expect(alone).toMatchObject({ id: "house", label: "house", rotation: 0 });
    expect(alone.levels.map((l) => l.name)).toEqual([
      "basement",
      "ground",
      "first",
      "eaves",
    ]);
    expect(alone.levels[1]?.height).toBeCloseTo(0.2);
  });

  test("lists a building's wings' levels with its own, labelled with the wing", () => {
    const heights = tower.levels.map((l) => l.height);
    expect(heights).toEqual([...heights].sort((a, b) => a - b));
    expect(tower.levels).toContainEqual({
      holder: "tower",
      name: "belfry-floor",
      label: "belfry-floor (tower)",
      height: 14.2,
    });
  });

  test("gives the building each feature belongs to where it is drawn from the precinct's model", () => {
    const pieces = build(house, plainLook, "full").pieces;
    const filtered = subjectOf(
      house,
      "house",
      walls.deriveWalls(house).walls,
      pieces,
    );
    expect(filtered.owners?.hall).toBe("house");
    expect(filtered.owners?.["hall:0"]).toBe("house");
    expect(filtered.owners?.yard).toBeNull();
  });

  test("gives the top of the floor slab over each ceiling", () => {
    expect(alone.slabTops.hall).toBeCloseTo(3);
    expect(alone.slabTops.cellar).toBeCloseTo(0.2);
  });
});

describe("the entrances a walk starts at", () => {
  test("are a building's own, at the centre of the hole's sill, facing out through the front", () => {
    // The front door is 2 m along the hall's front edge, from the building's origin at
    // (0.25, 0.25), and the hall's floor is at the ground level of 0.2.
    expect(alone.entrances).toHaveLength(1);
    const [door] = alone.entrances;
    expect(door?.opening).toBe("front-door");
    expect(door?.at[0]).toBeCloseTo(2.25);
    expect(door?.at[1]).toBeCloseTo(0.25);
    expect(door?.at[2]).toBeCloseTo(0.2);
    expect(door?.out).toEqual([0, -1]);
  });

  test("are the buildings' for a precinct whose plot holds none", () => {
    expect(precinct.entrances.map((e) => e.opening)).toEqual(["front-door"]);
  });

  test("are the plot's for a precinct whose plot holds one, on a path facing its front", () => {
    const subject = subjectOf(church, null, walls.deriveWalls(church).walls);
    expect(subject.entrances.map((e) => e.opening)).toEqual([
      "churchyard-gate",
    ]);
    // The gate is on the west side of the churchyard wall, with its front, on the right of the
    // wall's path, to the west.
    const [gate] = subject.entrances;
    expect(gate?.out[0]).toBeCloseTo(-1);
    expect(gate?.out[1]).toBeCloseTo(0);
  });
});

describe("the walls a subject may hide", () => {
  test("hide an outer wall with what stands on it, and never a wall between two rooms", () => {
    const front = hidden([0, -1]).features;
    expect(front.has("hall:0")).toBe(true);
    expect(front.has("front-door")).toBe(true);
    expect(front.has("hall-window")).toBe(true);
    for (const back of [
      [0, -1],
      [0, 1],
      [1, 0],
      [-1, 0],
    ] as const) {
      expect(hidden(back).features.has("hall:2")).toBe(false);
    }
  });

  test("hide a fixture placed on the far side of a hidden wall", () => {
    const fire = (houseFile.buildings?.house?.fixtures ?? {})["kitchen-fire"];
    const withBench: BuildingFile = {
      ...houseFile,
      plot: {
        ...houseFile.plot,
        fixtures: {
          ...houseFile.plot.fixtures,
          "yard-fire": { ...fire, in: "yard", on: "yard", edge: 0, at: 2 },
        } as BuildingFile["plot"]["fixtures"],
      },
    };
    const subject = subjectFor(withBench, null);
    expect(hiddenBy(subject.edges, null, [0, 1]).features).toContain(
      "yard-fire",
    );
  });

  test("give a hidden wall's region, run on through the walls that turn from it", () => {
    const west = alone.edges.find((e) => e.features.includes("hall:3"));
    const xs = west?.region?.map((p) => p[0]) ?? [];
    const ys = west?.region?.map((p) => p[1]) ?? [];
    // The wall is 0.5 thick on x = 0.25, from the front wall's centreline at y = 0.25 to the
    // partition at y = 5.25, which carries it straight on.
    expect(Math.min(...xs)).toBeCloseTo(-0.001);
    expect(Math.max(...xs)).toBeCloseTo(0.501);
    expect(Math.min(...ys)).toBeCloseTo(-0.001);
    expect(Math.max(...ys)).toBeCloseTo(5.25);
  });

  test("give a hidden wall's region the heights of its band", () => {
    // A cellar under the kitchen only: its south wall stands under the partition between the hall
    // and the kitchen, which a view that hides the cellar's wall keeps.
    const building = houseFile.buildings?.house;
    const halfCellar: BuildingFile = {
      ...houseFile,
      buildings: {
        house: {
          ...building,
          spaces: {
            ...building?.spaces,
            cellar: {
              ...building?.spaces?.cellar,
              outline: { rect: [0, 5, 5.5, 3.5] },
            },
          },
          stairs: {
            ...building?.stairs,
            "cellar-stair": {
              ...building?.stairs?.["cellar-stair"],
              path: [
                [4.4, 5.2],
                [4.4, 8.2],
              ],
            },
          },
        } as NonNullable<BuildingFile["buildings"]>[string],
      },
    };
    const subject = subjectFor(aloneFile(halfCellar, "house"), "house");
    const south = subject.edges.find((e) => e.features.includes("cellar:0"));
    expect(south?.base).toBeCloseTo(-2.601);
    expect(south?.top).toBeCloseTo(-0.099);
    // Run on at each end through the cellar's side walls only, not the ground floor's walls,
    // which stand above it.
    const xs = south?.region?.map((p) => p[0]) ?? [];
    expect(Math.min(...xs)).toBeCloseTo(-0.001);
    expect(Math.max(...xs)).toBeCloseTo(6.001);
    const kept = hiddenBy(subject.edges, "house", [
      -Math.SQRT1_2,
      -Math.SQRT1_2,
    ]);
    expect(kept.features.has("hall:2")).toBe(false);
    expect(kept.regions.some((r) => r.top === south?.top)).toBe(true);
    // The ground floor's west wall carries on straight past the cellar's corner.
    const west = subject.edges.find((e) => e.features.includes("hall:3"));
    expect(Math.max(...(west?.region?.map((p) => p[1]) ?? []))).toBeCloseTo(
      5.25,
    );
    expect(west?.base).toBeCloseTo(-0.101);
  });

  test("never include a free-standing wall", () => {
    const features = new Set(tower.edges.flatMap((e) => e.features));
    expect(features.has("churchyard-wall")).toBe(false);
  });

  test("never include a circle, though nodes cut it into stretches", () => {
    const features = tower.edges.flatMap((e) => e.features);
    expect(features.filter((f) => f.startsWith("tower-stair:"))).toEqual([]);
  });
});

describe("ownerOf", () => {
  test("gives a wing's features to its building and the plot's to none", () => {
    expect(ownerOf(church, "tower-stair")).toBe("church");
    expect(ownerOf(church, "church")).toBe("church");
    expect(ownerOf(church, "churchyard")).toBeNull();
    expect(ownerOf(church, "nowhere")).toBeNull();
  });
});

describe("a space as a subject", () => {
  const kitchen = spaceSubjectOf(
    house,
    "kitchen",
    walls.deriveWalls(house).walls,
    "house",
  );

  test("draws the space, what stands on its edges and what is placed in it", () => {
    expect(kitchen).toMatchObject({
      id: "kitchen",
      label: "kitchen",
      rotation: 0,
      levels: [],
      entrances: [],
    });
    expect(kitchen.space?.building).toBe("house");
    expect(kitchen.space?.model).toBe("house");
    expect(new Set(kitchen.space?.features)).toEqual(
      new Set([
        "kitchen",
        "hall:2",
        "kitchen-door",
        "kitchen:1",
        "kitchen-fireplace",
        "kitchen-fire",
        "kitchen:2",
        "back-door",
        "kitchen-window",
        "kitchen:3",
        "kitchen-table",
      ]),
    );
  });

  test("may hide the wall on each of its edges, whatever lies beyond it", () => {
    expect(
      kitchen.edges.every((e) => e.owner === "kitchen" && e.far === undefined),
    ).toBe(true);
    const hidden = hiddenBy(kitchen.edges, "kitchen", [0, -1]);
    expect(hidden.features).toEqual(new Set(["hall:2", "kitchen-door"]));
  });

  test("of the plot belongs to no building, and is drawn from the precinct's model", () => {
    const yard = spaceSubjectOf(
      house,
      "yard",
      walls.deriveWalls(house).walls,
      "",
    );
    expect(yard.space?.building).toBeNull();
    expect(yard.space?.features).toContain("yard-well");
  });
});
