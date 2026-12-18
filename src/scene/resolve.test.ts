import { describe, expect, test } from "bun:test";
import house from "../../examples/house.building.json";
import houseScene from "../../examples/house.scene.json";
import { parseBuilding, parseScene } from "../format/parse.ts";
import type * as File from "../format/scene.ts";
import { resolve } from "../model/resolve.ts";
import {
  faultyBuilding,
  resolveScene,
  type SceneResult,
  unreadBuilding,
} from "./resolve.ts";
import type { BuildingEntry, BuildingFile } from "../format/building.ts";
import { testModel } from "./test-building.ts";
import type { Camera, Figure } from "./types.ts";

const model = testModel();

/** A scene file of the test building with these figures and cameras. */
function sceneOf(
  figures: Record<string, File.Figure> = {},
  cameras: Record<string, File.Camera> = {},
): File.SceneFile {
  return {
    version: 1,
    id: "test-scene",
    building: "test.building.json",
    figures,
    cameras,
  };
}

function resolved(file: File.SceneFile, building = model): SceneResult {
  const parsed = parseScene(file);
  if (!parsed.ok) {
    throw new Error(
      `the scene does not parse: ${JSON.stringify(parsed.findings)}`,
    );
  }
  return resolveScene(parsed.file, building);
}

/** The messages of the findings of a scene, against the model of the test building changed. */
function findingsIn(
  change: (file: BuildingFile) => void,
  figures: Record<string, File.Figure>,
): string[] {
  return resolved(sceneOf(figures), testModel(change)).findings.map(
    (f) => `${f.path}: ${f.message}`,
  );
}

/** The house of the test building at the plot's height, with a floor of its own. */
const grounded = (file: BuildingFile) => {
  const house = file.buildings?.house as BuildingEntry;
  house.datum = 0;
  (house.spaces?.hall as { surface?: string; ceiling?: unknown }).surface =
    "timber";
};

/** The hall of the test building open to its roof, which slopes up from y 0 and y 5 to a ridge. */
const roofed = (file: BuildingFile) => {
  const hall = file.buildings?.house?.spaces?.hall as {
    surface?: string;
    ceiling?: unknown;
  };
  hall.ceiling = "roof";
};

function figure(entry: File.Figure): Figure {
  const result = resolved(sceneOf({ it: entry }));
  expect(result.findings).toEqual([]);
  return result.scene.figures[0] as Figure;
}

function camera(entry: File.Camera): Camera {
  const result = resolved(sceneOf({}, { it: entry }));
  expect(result.findings).toEqual([]);
  return result.scene.cameras[0] as Camera;
}

/** The messages of the findings of a scene with one figure or camera, which is left out. */
function messages(file: File.SceneFile): string[] {
  const result = resolved(file);
  expect(result.ok).toBe(false);
  expect(result.scene.figures.length + result.scene.cameras.length).toBe(0);
  return result.findings.map((f) => `${f.path}: ${f.message}`);
}

const close = (actual: number[], expected: number[]) => {
  expect(actual.length).toBe(expected.length);
  actual.forEach((value, i) => {
    expect(value).toBeCloseTo(expected[i] as number, 9);
  });
};

// The house's frame is turned 90 degrees about [20, 5] and raised 0.4: its [x, y] is the plot's
// [20 − y, 5 + x]. Its wing's origin is [0, 6] in the house's frame.

describe("a figure", () => {
  test("placed by a space alone stands at the centroid of its outline, on its floor", () => {
    const placed = figure({ in: "hall" });
    close(placed.foot, [17.5, 9, 0.4]);
    expect(placed).toMatchObject({
      id: "it",
      label: "it",
      height: 1.7,
      facing: 90,
      owner: "house",
    });
  });

  test("takes its name, height and facing, its facing turned into the plot's frame", () => {
    const placed = figure({
      name: "Reeve",
      in: "hall",
      height: 1.8,
      facing: 30,
    });
    expect(placed).toMatchObject({ label: "Reeve", height: 1.8, facing: 120 });
  });

  test("placed in a space stands on the floor of the innermost area it lies in", () => {
    close(figure({ in: "hall", position: [2, 2] }).foot, [18, 7, 0.4]);
    close(figure({ in: "hall", position: [5.5, 1.5] }).foot, [18.5, 10.5, 0.6]);
    close(figure({ in: "hall", position: [6.5, 2.5] }).foot, [17.5, 11.5, 0.8]);
  });

  test("placed in a space with a base stands at the base, in the space's frame", () => {
    close(
      figure({
        in: "hall",
        position: [2, 2],
        base: { level: "ground", offset: 1 },
      }).foot,
      [18, 7, 1.4],
    );
  });

  test("placed by a position alone stands on the ground or on a space of the plot", () => {
    close(figure({ position: [5, 15] }).foot, [5, 15, 0]);
    close(figure({ position: [5, 30] }).foot, [5, 30, 0.3]);
  });

  test("placed in a building's frame takes its directions and heights from it", () => {
    const placed = figure({ frame: "house", position: [2, -3], facing: 0 });
    close(placed.foot, [23, 7, 0]);
    expect(placed.facing).toBe(90);
    close(
      figure({ frame: "house", position: [2, 2], base: 3 }).foot,
      [18, 7, 3.4],
    );
  });

  test("placed in a wing's frame names the wing's levels or its building's", () => {
    close(
      figure({ frame: "tower", position: [1, 1], base: "stage" }).foot,
      [13, 6, 0.9],
    );
    close(
      figure({ frame: "tower", position: [1, 1], base: "first" }).foot,
      [13, 6, 3.4],
    );
  });

  test("on a roof, with a base, may stand where the ground has no surface", () => {
    close(figure({ position: [17.5, 9], base: 6 }).foot, [17.5, 9, 6]);
  });
});

describe("a place that cannot be taken", () => {
  test("names a space that does not exist", () => {
    expect(messages(sceneOf({ it: { in: "attic" } }))).toEqual([
      '/figures/it/in: unknown space "attic"',
    ]);
    expect(messages(sceneOf({ it: { in: "house" } }))).toEqual([
      '/figures/it/in: unknown space "house"',
    ]);
  });

  test("lies outside the space's clear interior", () => {
    expect(
      messages(sceneOf({ it: { in: "hall", position: [0.1, 2] } })),
    ).toEqual([
      '/figures/it/position: the position lies outside the clear interior of space "hall"',
    ]);
  });

  test("has a base outside the space's extent", () => {
    expect(messages(sceneOf({ it: { in: "hall", base: 3 } }))).toEqual([
      '/figures/it/base: the base lies outside the extent of space "hall"',
    ]);
  });

  test("has a base outside the space's extent at its position: below a raised area, or above a sloping roof", () => {
    const outside = [
      '/figures/it/base: the base lies outside the extent of space "hall"',
    ];
    // The dais rises 0.2 from the floor.
    expect(
      messages(sceneOf({ it: { in: "hall", position: [6, 1.5], base: 0.1 } })),
    ).toEqual(outside);
    expect(
      resolved(sceneOf({ it: { in: "hall", position: [2, 1.5], base: 0.1 } }))
        .findings,
    ).toEqual([]);
    // The roof rises from 3 at the eaves at y 0 to about 5.1 at the ridge at y 2.5.
    const under = (position: [number, number]) =>
      findingsIn(roofed, { it: { in: "hall", position, base: 4 } });
    expect(under([4, 0.5])).toEqual(outside);
    expect(under([4, 2.5])).toEqual([]);
  });

  test("lies outside the plot's outline", () => {
    expect(messages(sceneOf({ it: { position: [41, 5] } }))).toEqual([
      "/figures/it/position: the position lies outside the plot's outline",
    ]);
  });

  test("lies where the ground has no surface: in a space with a floor of its own, or where a mass, a wall or a shaft passes through it", () => {
    const at = (position: [number, number], frame = "house") =>
      findingsIn(
        (file) => {
          grounded(file);
          file.plot.shafts = {
            well: {
              outline: { circle: [5, 15, 0.5] },
              from: { level: "yard", offset: -3 },
              to: "yard",
            },
          };
        },
        { it: frame === "plot" ? { position } : { frame, position } },
      );
    const none = [
      "/figures/it/position: the ground has no surface at the position",
    ];
    expect(at([2, 2])).toEqual(none);
    expect(at([11, 1])).toEqual(none);
    expect(at([2, -0.1])).toEqual(none);
    expect(at([5, 15], "plot")).toEqual(none);
    expect(at([5, 16], "plot")).toEqual([]);
  });

  test("has a surface where the ground runs on under a space with no floor of its own", () => {
    const bare = (file: BuildingFile) => {
      grounded(file);
      const hall = file.buildings?.house?.spaces?.hall;
      if (hall !== undefined) delete hall.surface;
    };
    expect(
      findingsIn(bare, { it: { frame: "house", position: [2, 2] } }),
    ).toEqual([]);
  });

  test("has a surface under a building raised clear of the ground, and under a floor that oversails it", () => {
    // The test building's house stands 0.4 above the plot, on slabs thinner than that.
    close(figure({ frame: "house", position: [2, 2] }).foot, [18, 7, 0]);
    close(figure({ frame: "house", position: [11, 1] }).foot, [19, 16, 0]);
  });

  test("names a frame that is not a building or a wing", () => {
    expect(
      messages(sceneOf({ it: { frame: "test", position: [1, 1] } })),
    ).toEqual(['/figures/it/frame: unknown building or wing "test"']);
  });

  test("names a level its frame does not have", () => {
    expect(
      messages(sceneOf({ it: { position: [5, 15], base: "ground" } })),
    ).toEqual(['/figures/it/base: unknown level "ground"']);
    expect(
      messages(
        sceneOf({ it: { position: [5, 15], base: { level: "attic" } } }),
      ),
    ).toEqual(['/figures/it/base/level: unknown level "attic"']);
  });
});

describe("a camera", () => {
  test("at eye height stands at its place, with the defaults", () => {
    const placed = camera({
      view: "eye",
      in: "hall",
      position: [2, 2],
      facing: 10,
    });
    expect(placed).toMatchObject({
      view: "eye",
      eyeHeight: 1.6,
      facing: 100,
      pitch: 0,
      fov: 50,
    });
    if (placed.view === "eye") close(placed.foot, [18, 7, 0.4]);
  });

  test("in a floor plan is cut above a level of its building or a wing, facing +y by default", () => {
    expect(
      camera({ view: "floor-plan", of: "house", level: "first" }),
    ).toMatchObject({
      of: "house",
      level: { holder: "house", name: "first", height: 3.4 },
      facing: 180,
    });
    expect(
      camera({ view: "floor-plan", of: "house", level: "stage", cut: 1.5 }),
    ).toMatchObject({
      level: { holder: "tower", name: "stage", height: 0.9 },
      cut: 1.5,
    });
    expect(
      camera({ view: "floor-plan", level: "terrace", facing: 0 }),
    ).toMatchObject({
      of: null,
      level: { holder: "", name: "terrace", height: 0.3 },
      facing: 0,
    });
    expect(camera({ view: "floor-plan", level: "stage" })).toMatchObject({
      of: null,
      level: { holder: "", name: "stage", height: 0.9 },
    });
  });

  test("in a three-quarters view of a building is cut where it names a level", () => {
    expect(camera({ view: "three-quarters", of: "house" })).toEqual({
      id: "it",
      label: "it",
      view: "three-quarters",
      of: "house",
      facing: 135,
      pitch: -45,
    });
    expect(
      camera({
        view: "three-quarters",
        level: "yard",
        cut: 2,
        facing: 10,
        pitch: -30,
      }),
    ).toMatchObject({
      of: null,
      level: { holder: "", name: "yard" },
      cut: 2,
      facing: 10,
      pitch: -30,
    });
  });

  test("in a three-quarters view of a space shows the space, in its holder's frame", () => {
    expect(
      camera({ view: "three-quarters", of: "stair", facing: 0 }),
    ).toMatchObject({
      of: "house",
      space: "stair",
      facing: 90,
    });
    expect(camera({ view: "three-quarters", of: "court" })).toMatchObject({
      of: null,
      space: "court",
      facing: 45,
    });
  });

  test("from outside takes the defaults of a whole view", () => {
    expect(camera({ view: "whole" })).toMatchObject({
      of: null,
      facing: 45,
      pitch: -30,
    });
    expect(
      camera({ view: "whole", of: "house", facing: 0, pitch: -10 }),
    ).toMatchObject({
      of: "house",
      facing: 90,
      pitch: -10,
    });
  });

  test("that is free stands at its position and looks at its target", () => {
    const placed = camera({
      view: "free",
      frame: "house",
      position: [2, -5],
      height: { level: "first", offset: 1 },
      target: [2, 2],
      targetHeight: "ground",
      fov: 70,
    });
    expect(placed).toMatchObject({ view: "free", fov: 70 });
    if (placed.view !== "free") return;
    close(placed.position, [25, 7, 4.4]);
    close(placed.target, [18, 7, 0.4]);
  });
});

describe("a camera that cannot be placed", () => {
  const one = (entry: File.Camera) => messages(sceneOf({}, { it: entry }));

  test("names what its view does not take", () => {
    expect(one({ view: "whole", of: "hall" })).toEqual([
      '/cameras/it/of: "hall" is a space, not a building',
    ]);
    expect(one({ view: "floor-plan", of: "barn", level: "ground" })).toEqual([
      '/cameras/it/of: unknown building "barn"',
    ]);
    expect(one({ view: "three-quarters", of: "door" })).toEqual([
      '/cameras/it/of: "door" is a opening, not a building or space',
    ]);
  });

  test("names a level its subject does not have", () => {
    expect(one({ view: "floor-plan", of: "house", level: "yard" })).toEqual([
      '/cameras/it/level: unknown level "yard" of building "house"',
    ]);
    expect(one({ view: "three-quarters", level: "missing" })).toEqual([
      '/cameras/it/level: unknown level "missing" of the precinct',
    ]);
  });

  test("names a level for a space", () => {
    expect(
      one({ view: "three-quarters", of: "hall", level: "ground" }),
    ).toEqual([
      '/cameras/it/level: a three-quarters camera of space "hall" takes no level',
    ]);
  });

  test("is free, with its target over its position", () => {
    const free: File.FreeCamera = {
      view: "free",
      position: [5, 5],
      height: 3,
      target: [5.001, 5],
      targetHeight: 0,
    };
    expect(one(free)).toEqual([
      "/cameras/it/target: the camera's position and its target lie within 1 mm of each other in plan",
    ]);
    expect(one({ ...free, frame: "barn" })).toEqual([
      '/cameras/it/frame: unknown building or wing "barn"',
    ]);
    expect(one({ ...free, target: [8, 5], height: "attic" })).toEqual([
      '/cameras/it/height: unknown level "attic"',
    ]);
  });

  test("at eye height, stands where it cannot", () => {
    expect(one({ view: "eye", in: "kitchen" })).toEqual([
      '/cameras/it/in: unknown space "kitchen"',
    ]);
  });
});

describe("a scene", () => {
  test("uses each identifier once", () => {
    const file = sceneOf(
      { hall: { in: "hall" }, "test-scene": { in: "hall" } },
      {
        hall: { view: "whole" },
      },
    );
    expect(
      resolved(file).findings.map((f) => `${f.path}: ${f.message}`),
    ).toEqual([
      '/figures/test-scene: identifier "test-scene" is already used at /id',
      '/cameras/hall: identifier "hall" is already used at /figures/hall',
    ]);
  });

  test("writes lengths to the millimetre and angles to the thousandth of a degree", () => {
    const file = sceneOf(
      { it: { in: "hall", position: [2.0004, 2], facing: 10.0004 } },
      {
        eye: {
          view: "free",
          position: [5, 5],
          height: { level: "yard", offset: 0.0001 },
          target: [6, 5],
          targetHeight: 0,
          fov: 50.0001,
        },
      },
    );
    expect(resolved(file).findings).toEqual([
      {
        category: "consistency",
        message: "must be a whole number of millimetres",
        feature: "it",
        path: "/figures/it/position/0",
      },
      {
        category: "consistency",
        message: "must be a whole number of thousandths of a degree",
        feature: "it",
        path: "/figures/it/facing",
      },
      {
        category: "consistency",
        message: "must be a whole number of millimetres",
        feature: "eye",
        path: "/cameras/eye/height/offset",
      },
      {
        category: "consistency",
        message: "must be a whole number of thousandths of a degree",
        feature: "eye",
        path: "/cameras/eye/fov",
      },
    ]);
  });

  test("whose building cannot be read, or has errors, has one finding and nothing placed", () => {
    for (const reason of [
      unreadBuilding("a.building.json"),
      faultyBuilding("a.building.json"),
    ]) {
      const result = resolveScene(sceneOf({ it: { in: "hall" } }), reason);
      expect(result.ok).toBe(false);
      expect(result.findings).toEqual([
        { category: "consistency", message: reason, path: "/building" },
      ]);
      expect(result.scene.figures).toEqual([]);
    }
  });

  test("keeps its name and its time of day", () => {
    const file = { ...sceneOf(), name: "Dusk", light: { time: "19:05" } };
    expect(resolved(file).scene).toEqual({
      id: "test-scene",
      name: "Dusk",
      figures: [],
      cameras: [],
      time: "19:05",
    });
  });

  test("of the example house places every figure and camera with no findings", () => {
    const parsed = parseBuilding(house);
    const scene = parseScene(houseScene);
    if (!parsed.ok || !scene.ok) throw new Error("the example does not parse");
    const result = resolveScene(scene.file, resolve(parsed.file).building);
    expect(result.findings).toEqual([]);
    expect(result.scene.figures.map((f) => f.id)).toEqual(["visitor", "cook"]);
    expect(result.scene.cameras.map((c) => c.view)).toEqual([
      "eye",
      "floor-plan",
      "three-quarters",
      "three-quarters",
      "whole",
      "free",
    ]);
  });
});
