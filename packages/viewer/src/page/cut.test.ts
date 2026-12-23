import { describe, expect, test } from "bun:test";
import type { HideableEdge, Subject } from "../report.ts";
import {
  buttonOf,
  FLOOR_PLAN_CUT,
  defaultCut,
  defaultLevel,
  cutByRegions,
  drawsFeature,
  drawsPiece,
  hiddenBy,
  inSubject,
  levelKey,
  nextLevel,
  planeOf,
  modelKey,
  removedByCut,
  settle,
} from "./cut.ts";

const level = (name: string, height: number, holder = "house") => ({
  holder,
  name,
  label: name,
  height,
});

const house: Subject = {
  id: "house",
  label: "House",
  rotation: 0,
  levels: [
    level("basement", -2.3),
    level("ground", 0.2),
    level("tower", 0.2, "tower"),
    level("first", 3),
    level("eaves", 5.4),
  ],
  edges: [],
  entrances: [],
  slabTops: {},
  spaceLabels: [],
};

const levelOf = (name: string) =>
  house.levels.find((l) => l.name === name) as Subject["levels"][number];

describe("levelKey", () => {
  test("tells apart levels of one name in a building and its wings", () => {
    expect(levelKey(level("ground", 0))).toBe("house/ground");
    expect(levelKey(level("ground", 0, "tower"))).toBe("tower/ground");
  });
});

describe("defaultLevel", () => {
  test("is the lowest level at or above the plot's zero", () => {
    expect(defaultLevel(house)?.name).toBe("ground");
  });

  test("is the lowest level where none is above the plot's zero", () => {
    const sunk = { ...house, levels: [level("a", -5), level("b", -2)] };
    expect(defaultLevel(sunk)?.name).toBe("a");
  });

  test("is undefined for a subject without levels", () => {
    expect(defaultLevel({ ...house, levels: [] })).toBeUndefined();
  });
});

describe("nextLevel", () => {
  test("is the lowest level higher than this one, skipping levels at its height", () => {
    expect(nextLevel(house, levelOf("ground"))?.name).toBe("first");
    expect(nextLevel(house, levelOf("tower"))?.name).toBe("first");
  });

  test("is undefined at the top", () => {
    expect(nextLevel(house, levelOf("eaves"))).toBeUndefined();
  });
});

describe("defaultCut", () => {
  test("is 1.2 in a floor plan", () => {
    expect(defaultCut("floor-plan", house, levelOf("first"))).toBe(
      FLOOR_PLAN_CUT,
    );
  });

  test("reaches the next level in a three-quarters view", () => {
    expect(defaultCut("three-quarters", house, levelOf("ground"))).toBeCloseTo(
      2.8,
    );
  });

  test("is none in a three-quarters view at the top level", () => {
    expect(
      defaultCut("three-quarters", house, levelOf("eaves")),
    ).toBeUndefined();
  });

  test("opens a masonry chamber at the floor plan height", () => {
    expect(
      defaultCut(
        "three-quarters",
        { ...house, cavity: true },
        levelOf("eaves"),
      ),
    ).toBe(FLOOR_PLAN_CUT);
  });

  test("is none in Free", () => {
    expect(defaultCut("free", house, levelOf("ground"))).toBeUndefined();
  });
});

describe("planeOf", () => {
  const choice = {
    view: "floor-plan" as const,
    subject: "house",
    level: "house/first",
    cut: null,
  };

  test("lies the default cut above the level", () => {
    expect(planeOf(choice, house)).toBeCloseTo(4.2);
    expect(planeOf({ ...choice, view: "three-quarters" }, house)).toBeCloseTo(
      5.4,
    );
  });

  test("lies a chosen cut above the level", () => {
    expect(planeOf({ ...choice, cut: 0.5 }, house)).toBeCloseTo(3.5);
  });

  test("is undefined for a saved free camera, which is not cut", () => {
    const free = {
      view: "saved-free" as const,
      subject: "house",
      level: "house/ground",
      cut: 1,
    };
    expect(planeOf(free, house)).toBeUndefined();
    expect(defaultCut("saved-free", house, levelOf("ground"))).toBeUndefined();
  });

  test("is undefined where the view is not cut", () => {
    expect(planeOf({ ...choice, view: "free" }, house)).toBeUndefined();
    expect(planeOf({ ...choice, level: null }, house)).toBeUndefined();
    expect(planeOf({ ...choice, level: "house/attic" }, house)).toBeUndefined();
    expect(
      planeOf(
        { ...choice, view: "three-quarters", level: "house/eaves" },
        house,
      ),
    ).toBeUndefined();
  });
});

describe("removedByCut", () => {
  const none = {};

  test("removes a floor whose top is at the plane, and keeps one below it", () => {
    const floor = { feature: "hall", part: "floor" };
    expect(removedByCut(floor, 3, 3, none)).toBe(true);
    expect(removedByCut(floor, 3, 3.1, none)).toBe(false);
  });

  test("removes a roof above the plane", () => {
    expect(removedByCut({ feature: "roof", part: "roof" }, 8, 4, none)).toBe(
      true,
    );
  });

  test("cuts a wall off at the plane rather than removing it", () => {
    expect(removedByCut({ feature: "hall:0", part: "wall" }, 9, 1, none)).toBe(
      false,
    );
  });

  test("removes a ceiling whose slab reaches the plane, though the ceiling lies below it", () => {
    const ceiling = { feature: "hall", part: "ceiling" };
    expect(removedByCut(ceiling, 2.75, 3, { hall: 3 })).toBe(true);
    expect(removedByCut(ceiling, 2.75, 3, none)).toBe(false);
  });
});

describe("cutByRegions", () => {
  test("takes the walls' own faces, but not the look's kinds or anything else", () => {
    expect(cutByRegions({ part: "wall" })).toBe(true);
    expect(cutByRegions({ part: "mass" })).toBe(true);
    expect(cutByRegions({ part: "reveal" })).toBe(true);
    expect(cutByRegions({ part: "party" })).toBe(false);
    expect(cutByRegions({ part: "earth" })).toBe(false);
    expect(cutByRegions({ part: "wall", kind: "plain/door" })).toBe(false);
  });
});

describe("settle", () => {
  const precinct: Subject = {
    id: null,
    label: "Precinct",
    rotation: 0,
    levels: [level("street", 0, "lot")],
    edges: [],
    entrances: [],
    slabTops: {},
    spaceLabels: [],
  };
  const subjects = [precinct, house];
  const start = {
    view: "free" as const,
    subject: null,
    level: null,
    cut: null,
  };

  test("chooses the whole precinct at its default level until a subject is chosen", () => {
    expect(settle(start, subjects, false)).toEqual({
      ...start,
      level: "lot/street",
    });
    expect(
      settle({ ...start, subject: "house" }, subjects, false).subject,
    ).toBeNull();
  });

  test("keeps a chosen subject and level, or a three-quarters view without a level", () => {
    const chosen = { ...start, level: "lot/street", cut: 2 };
    expect(settle(chosen, subjects, true)).toEqual(chosen);
    const none = {
      ...start,
      view: "three-quarters" as const,
      subject: "house",
    };
    expect(settle(none, subjects, true)).toEqual(none);
  });

  test("chooses again where the subject or level chosen is gone", () => {
    const gone = { ...start, subject: "shed", level: "shed/loft", cut: 1 };
    expect(settle(gone, subjects, true)).toEqual({
      ...start,
      subject: null,
      level: "lot/street",
    });
    const lost = { ...start, subject: "house", level: "house/attic", cut: 1 };
    expect(settle(lost, subjects, true)).toEqual({
      ...start,
      subject: "house",
      level: "house/ground",
    });
  });

  test("keeps a space only in a three-quarters view, turning to its building in another", () => {
    const kitchen: Subject = {
      ...house,
      id: "kitchen",
      levels: [],
      space: { building: "house", model: "house", features: ["kitchen"] },
    };
    const all = [precinct, house, kitchen];
    const chosen = {
      ...start,
      view: "three-quarters" as const,
      subject: "kitchen",
    };
    expect(settle(chosen, all, true)).toEqual(chosen);
    expect(settle({ ...chosen, view: "floor-plan" }, all, true)).toEqual({
      view: "floor-plan",
      subject: "house",
      level: "house/ground",
      cut: null,
    });
  });

  test("leaves the subject without a level where it has none", () => {
    const bare = { ...precinct, levels: [] };
    expect(settle(start, [bare], false).level).toBeNull();
    expect(settle(start, [], false).subject).toBeNull();
  });
});

describe("modelKey and drawsFeature", () => {
  const filtered = { ...house, owners: { hall: "house", yard: null } };

  test("draw a building from its own model, all of it", () => {
    expect(modelKey(house)).toBe("house");
    expect(drawsFeature(house, "yard")).toBe(true);
  });

  test("draw the whole precinct from its own model", () => {
    expect(modelKey({ ...house, id: null })).toBe("");
  });

  test("draw a space from its building's model, without its own ceiling", () => {
    const kitchen: Subject = {
      ...house,
      id: "kitchen",
      space: { building: "house", model: "", features: ["kitchen", "table"] },
    };
    expect(modelKey(kitchen)).toBe("");
    expect(drawsFeature(kitchen, "table")).toBe(true);
    expect(drawsFeature(kitchen, "hall")).toBe(false);
    expect(drawsPiece(kitchen, { feature: "kitchen", part: "floor" })).toBe(
      true,
    );
    expect(drawsPiece(kitchen, { feature: "kitchen", part: "ceiling" })).toBe(
      false,
    );
    expect(drawsPiece(kitchen, { feature: "table", part: "ceiling" })).toBe(
      true,
    );
    expect(drawsPiece(house, { feature: "house", part: "ceiling" })).toBe(true);
  });

  test("draw a building that does not build alone from the precinct's, its own features only", () => {
    expect(modelKey(filtered)).toBe("");
    expect(drawsFeature(filtered, "hall")).toBe(true);
    expect(drawsFeature(filtered, "yard")).toBe(false);
    expect(drawsFeature(filtered, "nowhere")).toBe(false);
  });
});

describe("inSubject", () => {
  test("draws everything for the whole precinct, and a building's own for a building", () => {
    expect(inSubject(null, null)).toBe(true);
    expect(inSubject("house", null)).toBe(true);
    expect(inSubject("house", "house")).toBe(true);
    expect(inSubject(null, "house")).toBe(false);
    expect(inSubject("shed", "house")).toBe(false);
  });
});

describe("hiddenBy", () => {
  // A room 0–6 by 0–11, its front edge facing −y and its east edge +x, with a wall to a room of
  // another building on its west edge and an interior wall that has a room of its own on its far
  // side.
  const edges: HideableEdge[] = [
    {
      features: ["hall:0", "front-door"],
      normal: [0, -1],
      owner: "house",
    },
    {
      features: ["hall:1"],
      normal: [1, 0],
      owner: "house",
      region: [
        [5.9, 0],
        [6.1, 0],
        [6.1, 11],
        [5.9, 11],
      ],
      base: -0.1,
      top: 2.8,
    },
    { features: ["hall:2"], normal: [0, 1], owner: "house", far: "house" },
    { features: ["hall:3"], normal: [-1, 0], owner: "house", far: "shed" },
    { features: ["shed:1"], normal: [1, 0], owner: "shed", far: "house" },
  ];
  const towards = (x: number, y: number) => {
    const length = Math.hypot(x, y);
    return [x / length, y / length] as const;
  };

  test("hides two walls when the camera looks across a corner", () => {
    expect([...hiddenBy(edges, "house", towards(-1, -1)).features]).toEqual([
      "hall:0",
      "front-door",
      "hall:3",
    ]);
  });

  test("gives the regions of the hidden walls that have them", () => {
    expect(hiddenBy(edges, "house", towards(1, 0)).regions).toEqual([
      { plan: edges[1]?.region ?? [], base: -0.1, top: 2.8 },
    ]);
    const open = edges.map(({ base: _, top: __, ...edge }) => edge);
    expect(hiddenBy(open, "house", towards(1, 0)).regions).toEqual([
      { plan: edges[1]?.region ?? [] },
    ]);
    expect(hiddenBy(edges, "house", towards(-1, 0)).regions).toEqual([]);
  });

  test("hides one wall when the camera looks square at it", () => {
    expect([...hiddenBy(edges, "house", towards(1, 0)).features]).toEqual([
      "hall:1",
    ]);
  });

  test("never hides a wall between two rooms of the subject", () => {
    expect([...hiddenBy(edges, "house", towards(0, 1)).features]).toEqual([]);
    expect([...hiddenBy(edges, null, towards(-1, 0)).features]).toEqual([]);
  });

  test("hides only the subject's walls", () => {
    expect([...hiddenBy(edges, "shed", towards(1, 0)).features]).toEqual([
      "shed:1",
    ]);
  });

  test("hides exactly the part of a shared band that survives on the camera-facing side alone", () => {
    for (const base of [-3, 0, 3]) {
      for (const span of [1, 2, 5]) {
        const top = base + span;
        const edge: HideableEdge = {
          features: ["shared"],
          normal: [-1, 0],
          owner: "hall",
          far: "shed",
          base,
          top,
        };
        const other: HideableEdge = {
          ...edge,
          owner: "shed",
          far: "hall",
          normal: [1, 0],
        };
        const planes = [
          base - 1,
          base,
          base + span / 2,
          top,
          top + 1,
          undefined,
        ];
        for (const near of planes) {
          for (const far of planes) {
            for (const sign of [-1, 1]) {
              const hidden = hiddenBy(
                [edge, other],
                null,
                towards(sign, 0),
                (owner) => ((owner === "hall") === sign < 0 ? near : far),
              );
              for (const z of [base + span / 4, base + span * 0.75]) {
                expect(
                  hidden.regions.some(
                    (region) =>
                      region.features?.includes("shared") &&
                      z > (region.base ?? -Infinity) &&
                      z < (region.top ?? Infinity),
                  ),
                ).toBe(z < (near ?? Infinity) && z >= (far ?? Infinity));
              }
            }
          }
        }
      }
    }
  });
});

test("Free's button stands for both kinds of saved camera that look from outside", () => {
  const views = [
    "free",
    "saved-whole",
    "saved-free",
    "three-quarters",
    "walk",
  ] as const;
  expect(views.map(buttonOf)).toEqual([
    "free",
    "free",
    "free",
    "three-quarters",
    "walk",
  ]);
});
