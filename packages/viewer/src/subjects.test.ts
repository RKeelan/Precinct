import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  type BuildingFile,
  build,
  checkBuilding,
  model as m,
  parseBuilding,
  plainLook,
  resolve,
  UnbuiltError,
  walls,
  writeGltf,
} from "precinct";
import type { Material, Mesh } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { aloneFile } from "./build.ts";
import { type Choice, cutsOf, hiddenBy, levelKey } from "./page/cut.ts";
import { Cut, LoadedModel } from "./page/model.ts";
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
  test("takes the whole precinct at its combined levels", () => {
    expect(precinct).toMatchObject({ id: null, label: "Precinct" });
    expect(precinct.levels.map((l) => l.name)).toEqual([
      "basement",
      "street",
      "ground",
      "first",
      "eaves",
    ]);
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

const fixtureFiles = new Bun.Glob("**/*.building.json");
const fixtures = [
  examples,
  join(examples, "..", "src", "test-fixtures"),
].flatMap((cwd) => [...fixtureFiles.scanSync({ cwd, absolute: true })]);
for (const path of fixtures) {
  const file = (await Bun.file(path).json()) as BuildingFile;
  test(`${file.id}: exported pieces and their back faces use their owner's plane`, async () => {
    const model = modelOf(file);
    let built: ReturnType<typeof build>;
    try {
      built = build(model, plainLook, "full");
    } catch (error) {
      // Files with unsupported construction still take part in the level checks.
      if (error instanceof UnbuiltError) return;
      throw error;
    }
    const subject = subjectOf(
      model,
      null,
      walls.deriveWalls(model).walls,
      built.pieces,
    );
    // Parse the real export without textures so GLTFLoader needs no browser image APIs.
    const materials = Object.fromEntries(
      Object.entries(built.materials).map(
        ([name, { texture: _, ...material }]) => [name, material],
      ),
    );
    const glb = await writeGltf({ ...built, materials });
    const { scene } = await new GLTFLoader().parseAsync(
      Uint8Array.from(glb).buffer,
      "",
    );
    const loaded = new LoadedModel(
      scene,
      (feature) => subject.precinct?.owners[feature] ?? null,
    );
    const cut = new Cut(loaded);
    const heightOf = (owner: string | null) => (owner === null ? 0 : 5);
    cut.set(heightOf, false);
    const counts = (
      pieces: readonly { feature: string; part: string; count: number }[],
      owner: (index: number) => string | null,
    ) => {
      const sums = new Map<string, number>();
      pieces.forEach(({ feature, part, count }, index) => {
        const key = JSON.stringify([feature, part, owner(index)]);
        sums.set(key, (sums.get(key) ?? 0) + count);
      });
      return sums;
    };
    expect(
      counts(loaded.pieces, (i) => loaded.pieces[i]?.owner ?? null),
    ).toEqual(
      counts(built.pieces, (i) => {
        const piece = built.pieces[i];
        if (piece === undefined) throw new Error("Missing exported piece");
        return ownerOf(model, piece.facingSpace ?? piece.feature);
      }),
    );
    for (const piece of loaded.pieces) {
      const plane = (piece.mesh.material as Material).clippingPlanes?.[0];
      expect(plane?.constant).toBeCloseTo(heightOf(piece.owner));
      const remnant = loaded.remnants.get(piece.mesh);
      if (remnant === undefined) throw new Error("Missing remnant");
      for (const surface of [piece.mesh, remnant]) {
        const material = surface.material as Material;
        expect(material.clippingPlanes?.[0]).toBe(plane);
        if (!material.transparent) {
          const back = surface.children[0] as Mesh;
          expect((back.material as Material).clippingPlanes?.[0]).toBe(plane);
        }
      }
    }
    cut.dispose();
    loaded.dispose();
  });

  test(`${file.id}: precinct names and planes follow all local heights`, () => {
    const model = modelOf({
      ...file,
      plot: { ...file.plot, levels: { ...file.plot.levels, "cut-shared": 15 } },
      buildings: {
        ...file.buildings,
        "cut-low": {
          origin: [0, 0],
          levels: { "cut-shared": 10, "cut-tie": 10, "cut-upper": 12 },
        },
        "cut-high": {
          origin: [0, 0],
          datum: 2,
          levels: { "cut-local": { as: "cut-shared", height: 9 } },
        },
        "cut-fallback": {
          origin: [0, 0],
          levels: { "cut-base": 9, "cut-next": 13 },
        },
        "cut-above": { origin: [0, 0], levels: { "cut-above-base": 14 } },
        "cut-equal": { origin: [0, 0], levels: { "cut-equal-base": 10 } },
        "cut-empty": { origin: [0, 0] },
      },
    });
    const subject = subjectOf(model, null, walls.deriveWalls(model).walls);
    const expected = new Map<string, number>();
    const choice: Choice = {
      view: "cutaway",
      subject: null,
      level: "/cut-shared",
      cut: 0.5,
    };
    for (const holder of m.allHolders(model)) {
      for (const local of holder.levels.values()) {
        const name = local.as ?? local.name;
        const height = m.heightToPlot(holder, local.height);
        expected.set(name, Math.min(height, expected.get(name) ?? Infinity));
        const owner =
          holder.sort === "plot"
            ? null
            : holder.sort === "wing"
              ? (holder as m.Wing).building
              : holder.id;
        if (owner !== null)
          expect(
            cutsOf({ ...choice, level: `/${name}` }, subject)(owner),
          ).toBeCloseTo(height + 0.5);
      }
    }
    expect(subject.levels.map((level) => [level.name, level.height])).toEqual(
      [...expected].sort(([a, x], [b, y]) => x - y || (a < b ? -1 : 1)),
    );
    expect(subject.levels.map(levelKey)).not.toContain("/cut-local");
    const cut = cutsOf(choice, subject);
    expect(cut("cut-low")).toBe(10.5);
    expect(cut("cut-high")).toBe(11.5);
    expect(cut("cut-fallback")).toBe(9.5);
    expect(cut("cut-equal")).toBe(10.5);
    expect(cut("cut-above")).toBe(cut(null));
    expect(cut("cut-empty")).toBe(cut(null));
    expect(cutsOf({ ...choice, cut: null }, subject)("cut-high")).toBe(12.2);
    const quarters = cutsOf(
      { ...choice, view: "three-quarters", cut: null },
      subject,
    );
    expect(quarters("cut-low")).toBe(12);
    expect(quarters("cut-fallback")).toBe(13);
    expect(quarters("cut-high")).toBeUndefined();
    expect(quarters("cut-above")).toBe(quarters(null));
    expect(
      cutsOf({ ...choice, view: "whole" }, subject)("cut-above"),
    ).toBeUndefined();
    for (const level of subject.levels) {
      for (const view of ["cutaway", "three-quarters"] as const) {
        for (const offset of [null, 0.5, 3]) {
          const plane = cutsOf(
            { ...choice, view, cut: offset, level: levelKey(level) },
            subject,
          );
          for (const owner of model.buildings.keys()) {
            const height = plane(owner);
            if (height !== undefined)
              expect(plane(null) ?? Infinity).toBeLessThanOrEqual(height);
            const qualifies = subject.precinct?.levels.some((local) =>
              local.heights.some(
                (entry) =>
                  entry.owner === owner &&
                  (local.name === level.name || entry.height <= level.height),
              ),
            );
            if (!qualifies) expect(height).toBe(plane(null));
          }
        }
      }
    }
  });

  test(`${file.id}: precinct aliases must be unique within each cut group`, () => {
    const duplicate = { height: 3, as: "cut-base" };
    const changed: BuildingFile = {
      ...file,
      plot: {
        ...file.plot,
        levels: { ...file.plot.levels, "cut-base": 1, "cut-other": duplicate },
      },
      buildings: {
        ...file.buildings,
        "cut-building": {
          origin: [0, 0],
          levels: { "cut-base": 1 },
          wings: {
            "cut-wing": { origin: [0, 0], levels: { "cut-other": duplicate } },
          },
        },
      },
    };
    expect(
      checkBuilding(JSON.stringify(changed))
        .filter((finding) => finding.message.includes("both map"))
        .map((finding) => finding.path),
    ).toEqual([
      "/plot/levels/cut-other/as",
      "/buildings/cut-building/wings/cut-wing/levels/cut-other/as",
    ]);
  });
}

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
    const fire = houseFile.buildings?.house?.fixtures?.["kitchen-fire"];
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
