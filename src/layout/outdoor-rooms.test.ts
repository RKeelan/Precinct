import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { validateBytes } from "gltf-validator";
import priory from "../../examples/priory.building.json";
import { checkBuilding } from "../check.ts";
import { writeGltf } from "../gltf/write.ts";
import type { Model, Vec3 } from "../look.ts";
import plain from "../looks/plain/index.ts";
import type { BuildingModel, Id } from "../model/types.ts";
import type { Point } from "../model/vector.ts";
import { covers } from "../walls/roofs.ts";
import { cross, sub } from "../mesh/vec3.ts";
import { clearedSolidAt, contextOf, holdsAt } from "./context.ts";
import { buildExteriors } from "./exterior.ts";
import { layOut, UnbuiltError } from "./index.ts";
import { build } from "./build.ts";
import { trianglesOf } from "./test-closure.ts";
import {
  type Corner,
  randomCorners,
  randomRoofs,
  randomTent,
  range,
  stacked,
  tent,
} from "./test-ranges.ts";
import {
  describeProblems,
  sightlineProblems,
  sightlinesThrough,
} from "./test-sightlines.ts";
import {
  buriedFaces,
  missingUndersides,
  modelOf,
  overlaps,
} from "./test-outdoor.ts";

// Building both drawings and following the sightlines can take several seconds on a busy machine.
setDefaultTimeout(60_000);

/** Builds both drawings and checks what can be seen of them from outdoors, their files and sizes. */
async function check(
  file: unknown,
  options?: Parameters<typeof sightlineProblems>[2],
) {
  const model = modelOf(file);
  const pair = buildExteriors(model, plain);
  const problems = ({ near, mid }: typeof pair) =>
    [near, mid].map((drawing) =>
      describeProblems(sightlineProblems(model, drawing, options)),
    );
  expect(problems(pair)).toEqual([[], []]);
  expect(overlaps(pair)).toEqual([[], []]);
  for (const drawing of [pair.near, pair.mid]) {
    const report = await validateBytes(await writeGltf(drawing, {}));
    expect(report.issues.numErrors).toBe(0);
  }
  const triangles = ({ buffers }: Model) =>
    Object.values(buffers).reduce((n, b) => n + b.indices.length / 3, 0);
  expect(triangles(pair.mid)).toBeLessThan(triangles(pair.near));
}

describe("the exterior drawings of the example", () => {
  const folder = new URL("../../examples/", import.meta.url);
  const examples = [
    ...new Bun.Glob("*.building.json").scanSync(fileURLToPath(folder)),
  ].sort();
  // These have features that no exterior drawing can have yet.
  const unbuilt = ["house", "roof-abutments"];
  for (const path of examples) {
    const name = path.replace(".building.json", "");
    test(name, async () => {
      const file: unknown = await Bun.file(new URL(path, folder)).json();
      if (unbuilt.includes(name))
        expect(() => buildExteriors(modelOf(file), plain)).toThrow(
          UnbuiltError,
        );
      else await check(file, { rays: 30 });
    });
  }
});

type Ceiling = Record<string, unknown> | "roof";
const walks = ["north-walk", "east-walk", "south-walk", "west-walk"] as const;

/** The precinct with one of its two buildings, which is quicker to build. */
function only(kept: keyof typeof priory.buildings) {
  const file = structuredClone(priory);
  for (const id of Object.keys(file.buildings))
    if (id !== kept) Reflect.deleteProperty(file.buildings, id);
  return file;
}

function withGate(ceiling: Ceiling, change?: (file: typeof priory) => void) {
  const file = only("gatehouse");
  Object.assign(file.buildings.gatehouse.spaces["gate-passage"], { ceiling });
  change?.(file);
  return file;
}

function withWalks(ceilings: Partial<Record<(typeof walks)[number], Ceiling>>) {
  const file = only("monastery");
  for (const [walk, ceiling] of Object.entries(ceilings))
    Object.assign(file.buildings.monastery.spaces[walk as "north-walk"], {
      ceiling,
    });
  return file;
}

/** Takes the chamber off the gatehouse, so that one roof covers the passage and both rooms. */
function withoutChamber(file: typeof priory) {
  const { gatehouse } = file.buildings;
  const without = (record: object, prefix: string) =>
    Object.fromEntries(
      Object.entries(record).filter(([id]) => !id.startsWith(prefix)),
    );
  gatehouse.roofs["gate-roof"].eaves = 5;
  Object.assign(gatehouse, {
    spaces: without(gatehouse.spaces, "gate-chamber"),
    openings: without(gatehouse.openings, "gate-light"),
    fixtures: without(gatehouse.fixtures, "guest-"),
    stairs: {},
    shafts: {},
  });
}

const barrel = { kind: "barrel", springing: 2.35, top: 4.35, axis: 0 };
const groin = { kind: "groin", springing: 2.35, top: 4.35 };

describe("the priory with", () => {
  const gates = {
    "a barrel-vaulted gate passage": withGate(barrel),
    "a groin-vaulted gate passage": withGate(groin),
    "a gate passage open to the roof between two rooms with ceilings": withGate(
      "roof",
      withoutChamber,
    ),
    "a vaulted gate passage beneath a loft": withGate(barrel, withoutChamber),
  };
  for (const [name, file] of Object.entries(gates))
    test(name, async () => {
      await check(file);
    });
  test("three groin-vaulted cloister walks and one open to the roof", async () => {
    const vault = { kind: "groin", springing: 2.1, top: 4.27 };
    const file = withWalks({
      "north-walk": vault,
      "east-walk": "roof",
      "south-walk": vault,
      "west-walk": vault,
    });
    await check(file, { rays: 30 });
  });
});

describe("a passage in a range", () => {
  const low = {
    wall: { construction: "masonry", thickness: 0.4 },
    top: 1,
  };
  const cases = {
    "open to the roof": range(),
    "with a flat ceiling below the eaves": range({
      ceiling: { kind: "flat", top: 3 },
    }),
    "with a barrel vault below the eaves": range({
      ceiling: { kind: "barrel", springing: 2, top: 3.4, axis: 90 },
    }),
    "with a rib vault that meets the eaves": range({
      ceiling: { kind: "rib", springing: 2, top: 3.6 },
    }),
    "with a groin vault": range({
      ceiling: { kind: "groin", springing: 1.8, top: 3.3 },
    }),
    "with a dome": range({
      ceiling: { kind: "dome", springing: 2.4, top: 3.5 },
    }),
    "with a half-dome": range({
      ceiling: { kind: "half-dome", springing: 2.4, top: 3.5 },
    }),
    "with a low wall at one end": range({ edges: [low, null, "open", null] }),
  };
  for (const [name, file] of Object.entries(cases))
    test(name, async () => {
      await check(file);
    });
});

describe("other outdoor places beneath a roof", () => {
  const { spaces } = range().buildings.range;
  const wall = { construction: "masonry", thickness: 0.4 };
  const flat = { kind: "flat", top: 3 };
  const high = {
    roof: { ...range().buildings.range.roofs.roof, eaves: 6 },
  };
  test("a loggia above enclosed rooms", async () => {
    await check(
      range(
        {},
        {
          spaces: {
            store: spaces.store,
            passage: { ...spaces.passage, edges: undefined, ceiling: flat },
            hall: { ...spaces.hall, ceiling: flat },
            loggia: {
              level: "upper",
              outline: { rect: [0, 0, 9, 6] },
              ceiling: "roof",
              edges: [{ wall, top: 4.2 }, null, null, null],
            },
            solar: {
              level: "upper",
              outline: { rect: [9, 0, 5, 6] },
              ceiling: "roof",
            },
          },
          roofs: high,
        },
      ),
    );
  });
  for (const [name, floor] of Object.entries({
    "level with its ceiling": 3,
    "above its ceiling": 3.2,
  }))
    test(`a passage beneath a floor ${name}`, async () => {
      await check({
        ...range(),
        buildings: {
          range: {
            ...range({ ceiling: flat }).buildings.range,
            levels: { ground: 0, upper: floor },
            spaces: {
              store: spaces.store,
              passage: { ...spaces.passage, ceiling: flat },
              hall: { ...spaces.hall, ceiling: flat },
              chamber: {
                level: "upper",
                outline: { rect: [0, 0, 14, 6] },
                ceiling: "roof",
              },
            },
            roofs: high,
          },
        },
      });
    });
  test("a loggia with an arcade", async () => {
    const arcade = {
      kind: "arcade",
      pattern: [{ count: 3 }],
      support: { kind: "column", diameter: 0.4 },
      height: 2.2,
      wall,
    };
    await check(
      range(
        {},
        {
          spaces: {
            store: { ...spaces.store, outline: { rect: [0, 0, 14, 6] } },
            loggia: {
              level: "upper",
              outline: { rect: [0, 0, 14, 6] },
              ceiling: "roof",
              edges: [{ arcade }, null, null, null],
            },
          },
          roofs: high,
        },
      ),
    );
  });
  test("a roof on two walls over open ground", async () => {
    await check(
      range(
        {},
        {
          spaces: { store: spaces.store },
          walls: {
            left: {
              path: [
                [9, 0],
                [9, 6],
              ],
              ...wall,
            },
            right: {
              path: [
                [14, 0],
                [14, 6],
              ],
              ...wall,
            },
          },
        },
      ),
      {
        also: [
          [17.5, 11, 1.6],
          [17.5, 5, 1.6],
          [13, 11, 1.6],
        ],
      },
    );
  });
  const vaults = {
    barrel: { kind: "barrel", springing: 2, top: 3.4, axis: 90 },
    dome: { kind: "dome", springing: 2, top: 3.4 },
  };
  for (const [name, ceiling] of Object.entries(vaults))
    test(`an archway above the springing of a ${name}`, async () => {
      const file = range(
        {},
        {
          spaces: {
            ...spaces,
            passage: {
              ...spaces.passage,
              edges: ["open", null, { wall }, null],
              ceiling,
            },
          },
          openings: {
            ...range().buildings.range.openings,
            archway: {
              on: "passage",
              edge: 2,
              at: 2,
              width: 2.4,
              height: 2.9,
              head: "round",
            },
          },
        },
      );
      await check(file);
    });
  test("a passage under the end of a facet", async () => {
    await check(
      range(
        {},
        {
          spaces: {
            store: { ...spaces.store, outline: { rect: [0, 0, 9, 6] } },
            passage: { ...spaces.passage, outline: { rect: [9, 0, 5, 6] } },
          },
        },
      ),
    );
  });
});

describe("lofts, masses and storeys beside an outdoor room", () => {
  const { spaces, openings, roofs } = range().buildings.range;
  const wall = { construction: "masonry", thickness: 0.4 };
  const flat = (top: number) => ({ kind: "flat", top });
  const room = (
    rect: number[],
    ceiling: Ceiling,
    edges?: unknown[],
    level = "ground",
  ) => ({ level, outline: { rect }, ceiling, ...(edges ? { edges } : {}) });
  const mass = {
    outline: { rect: [9, 0, 5, 6] },
    bottom: 0,
    top: 3.6,
    construction: "masonry",
  };
  const { store, passage, hall } = spaces;
  const high = { roof: { ...roofs.roof, eaves: 6 } };
  const through = ["open", null, "open", null];
  const arcade = (count: number, height: number) => ({
    arcade: {
      kind: "arcade",
      pattern: [{ count }],
      support: { kind: "pier", width: 0.5, depth: 0.5 },
      height,
      wall,
    },
  });
  const cases: Record<string, unknown> = {
    "a lower loft that opens into a higher one": range(
      {},
      {
        spaces: {
          store: room([0, 0, 4, 6], flat(3)),
          low: room([4, 0, 5, 6], flat(2.4), ["open", "open", null, null]),
          high: room([9, 0, 5, 6], flat(3.2), [null, null, null, null]),
        },
      },
    ),
    "a mass beneath an open gable": range(
      {},
      { spaces: { store }, masses: { mass } },
    ),
    "a mass that shuts off the end of a loft": range(
      { ceiling: flat(3) },
      {
        spaces: { store, passage: { ...passage, ceiling: flat(3) } },
        masses: { mass },
      },
    ),
    "an arcade that ends beside a low wall": range(
      {},
      {
        spaces: {
          store: { ...store, outline: { rect: [0, 0, 9, 6] } },
          porch: room([9, 0, 5, 3], "roof", [
            null,
            arcade(2, 2.2),
            "open",
            null,
          ]),
          yard: room([9, 3, 5, 3], "roof", [
            "open",
            { wall, top: 1 },
            null,
            null,
          ]),
        },
      },
    ),
    "a loft that opens only above a low wall beside a vault": range({
      edges: [{ wall, top: 2.6 }, null, null, null],
      ceiling: { kind: "groin", springing: 1.9, top: 3.6 },
    }),
    "a flat roof": range(
      { ceiling: flat(3) },
      {
        roofs: {
          roof: { kind: "flat", outline: { rect: [0, 0, 14, 6] }, eaves: 3.6 },
        },
      },
    ),
    "a room over half of a passage": range(
      {},
      {
        spaces: {
          store,
          hall,
          low: room([5, 0, 4, 3], flat(3), through),
          tall: room([5, 3, 4, 3], "roof", through),
          over: room([5, 0, 4, 3], "roof", undefined, "upper"),
        },
        roofs: high,
      },
    ),
    "a room beside the high ceiling of a passage": range(
      {},
      {
        spaces: {
          store,
          hall: { ...hall, ceiling: flat(3) },
          low: room([5, 0, 4, 3], flat(3), through),
          tall: room([5, 3, 4, 3], flat(5), through),
          over: room([5, 0, 4, 3], flat(5.5), undefined, "upper"),
        },
        roofs: high,
      },
    ),
    "an arcade across from an open edge": range({
      edges: [arcade(2, 2.4), null, "open", null],
    }),
    "arcades on two sides that meet": range(
      {},
      {
        spaces: {
          store: { ...store, outline: { rect: [0, 0, 9, 6] } },
          porch: room([9, 0, 5, 6], flat(3), [
            arcade(2, 2.4),
            arcade(3, 2.4),
            "open",
            null,
          ]),
        },
      },
    ),
    "an arcade with a room over half of it": range(
      {},
      {
        spaces: {
          store: { ...store, outline: { rect: [0, 0, 9, 6] } },
          porch: room([9, 0, 5, 6], flat(3), [
            null,
            arcade(3, 2.4),
            null,
            null,
          ]),
          over: room([9, 0, 5, 3], "roof", undefined, "upper"),
        },
        roofs: high,
      },
    ),
    "a low wall under the wall of a room above a vault": range(
      {
        edges: [{ wall, top: 2.6 }, null, "open", null],
        ceiling: { kind: "groin", springing: 1.9, top: 3 },
      },
      {
        spaces: {
          store,
          hall: { ...hall, ceiling: flat(3) },
          passage: {
            ...passage,
            edges: [{ wall, top: 2.6 }, null, "open", null],
            ceiling: { kind: "groin", springing: 1.9, top: 3 },
          },
          over: room([5, 0, 4, 6], "roof", undefined, "upper"),
        },
        roofs: high,
      },
    ),
    "a round porch beneath a cone": range(
      {},
      {
        spaces: {
          store,
          porch: {
            level: "ground",
            ceiling: "roof",
            outline: { circle: [10, 3, 3] },
            edges: ["open"],
          },
        },
        roofs: {
          roof: { ...roofs.roof, outline: { rect: [0, 0, 5, 6] } },
          cone: {
            kind: "cone",
            outline: { circle: [10, 3, 3] },
            eaves: 3,
            rise: 2,
          },
        },
      },
    ),
  };
  for (const kind of ["window", "gate"])
    cases[`a ${kind} into a closed loft`] = range(
      {},
      {
        openings: {
          ...openings,
          hatch: {
            on: "store",
            edge: 1,
            at: 3,
            sill: 3.4,
            width: 1,
            height: 1,
            kind,
          },
        },
      },
    );
  for (const kind of ["barrel", "groin", "rib", "dome"])
    cases[`a wall that ends within the height of a ${kind}`] = range({
      edges: [{ wall, top: 2.6 }, null, "open", null],
      ceiling: {
        kind,
        springing: 1.9,
        top: 3.3,
        ...(kind === "barrel" ? { axis: 90 } : {}),
      },
    });
  for (const [name, file] of Object.entries(cases))
    test(name, async () => {
      // The two points face the gable at the end of the range.
      const also: Vec3[] = [
        [23, 11, 4.3],
        [25, 9.5, 1.6],
      ];
      await check(file, { rays: 60, also });
    });
  test("an arcade has a support where it ends beside a low wall", () => {
    const file = cases["an arcade that ends beside a low wall"];
    const { near } = buildExteriors(modelOf(file), plain);
    const supports = near.pieces.filter((p) => p.part === "support");
    expect(new Set(supports.map((p) => p.feature))).toEqual(
      new Set(["porch:1:line-1", "porch:1:line-2"]),
    );
  });
  test("a loft seen through another has a floor", () => {
    const file = cases["a lower loft that opens into a higher one"];
    const { near, mid } = buildExteriors(modelOf(file), plain);
    for (const { pieces } of [near, mid]) {
      const caps = pieces.filter((p) => p.part === "cap");
      expect(new Set(caps.map((p) => p.feature))).toEqual(
        new Set(["low", "high"]),
      );
    }
  });
  test("the filling of an opening into a closed loft has a backing", () => {
    const { near } = buildExteriors(
      modelOf(cases["a gate into a closed loft"]),
      plain,
    );
    expect(
      near.pieces.some((p) => p.part === "cap" && p.feature === "hatch"),
    ).toBe(true);
  });
});

test("an unfilled opening into a closed loft is reported", () => {
  const { openings } = range().buildings.range;
  const file = range(
    {},
    {
      openings: {
        ...openings,
        hatch: { on: "store", edge: 1, at: 3, sill: 3.4, width: 1, height: 1 },
      },
    },
  );
  expect(() => buildExteriors(modelOf(file), plain)).toThrow(
    "hatch: an exterior opening without a straight, outward-facing filling",
  );
});

test("a window between two outdoor places is reported", () => {
  const { openings, spaces } = range().buildings.range;
  const porch = {
    ...spaces.hall,
    ceiling: { kind: "flat", top: 3 },
    edges: ["open", null, "open", null],
  };
  const withOpening = (kind?: string) =>
    range(
      {},
      {
        spaces: { store: spaces.store, passage: spaces.passage, porch },
        openings: {
          ...openings,
          light: {
            on: "porch",
            edge: 1,
            at: 3,
            sill: 1,
            width: 1,
            height: 1,
            kind,
          },
        },
      },
    );
  expect(() => buildExteriors(modelOf(withOpening("window")), plain)).toThrow(
    "light: an exterior opening between two outdoor places with a filling that is not opaque",
  );
  expect(() => buildExteriors(modelOf(withOpening()), plain)).not.toThrow();
});

describe("a mass against the open edge of a porch", () => {
  const { store } = range().buildings.range.spaces;
  const porchBeside = (ceiling: Ceiling, rect: number[], top: number) =>
    range(
      {},
      {
        spaces: {
          store: { ...store, outline: { rect: [0, 0, 9, 6] } },
          porch: {
            level: "ground",
            outline: { rect: [9, 0, 5, 6] },
            ceiling,
            edges: [null, "open", null, null],
          },
        },
        masses: {
          mass: {
            outline: { rect },
            bottom: 0,
            top,
            construction: "masonry",
          },
        },
      },
    );
  const enclosed = (file: unknown) =>
    contextOf(modelOf(file), "full").enclosed.has("porch");
  const flat = { kind: "flat", top: 3 };
  const vault = { springing: 1.9, top: 2.6 };
  const cases: [string, Ceiling, number[], number][] = [
    ["in the middle, with a roof", "roof", [14, 2.5, 1, 1], 1],
    ["in the middle, with a ceiling", flat, [14, 2.5, 1, 1], 1],
    ["as high as the gable, in the middle", flat, [14, 2.5, 1, 1], 8],
    ["to one side", "roof", [14, 1, 1, 1], 1],
    ["against a dome", { ...vault, kind: "dome" }, [14, 2.5, 1, 1], 2.8],
    ["along the whole edge, with a roof", "roof", [14, 0, 0.5, 6], 1],
    ["along the whole edge, with a ceiling", flat, [14, 0, 0.5, 6], 1],
  ];
  test.each(cases)("%s leaves it open", async (_, ceiling, rect, top) => {
    const file = porchBeside(ceiling, rect, top);
    expect(enclosed(file)).toBe(false);
    await check(file, { rays: 60, also: [[23, 11, 2.2]] });
  });
  test("higher than the ceiling, along the whole edge, leaves only the loft open", async () => {
    const file = porchBeside(flat, [14, -0.5, 0.5, 7], 3.2);
    expect(enclosed(file)).toBe(true);
    await check(file, { also: [[23, 11, 4.2]] });
  });
  test("as high as the gable, along the whole edge, closes it", () => {
    expect(enclosed(porchBeside(flat, [14, -0.5, 0.5, 7], 8))).toBe(true);
  });
});

describe("an open room in a yard of the plot", () => {
  /** A yard with a pool in it, round a range that has a passage or a loggia at a height. */
  const inYard = (rise: number, floor?: number) => {
    const { plot, ...rest } = range(
      {},
      floor === undefined ? {} : { levels: { ground: floor } },
    );
    const surface = floor === undefined ? undefined : "stone";
    Object.assign(rest.buildings.range.spaces.passage, { surface });
    return {
      ...rest,
      plot: {
        ...plot,
        levels: { ground: 0 },
        spaces: {
          yard: {
            level: "ground",
            ceiling: "none",
            outline: { rect: [2, 4, 22, 14] },
            areas: {
              pool: {
                outline: { rect: [2, 4, 22, 14] },
                rise,
                surface: "water",
              },
            },
          },
        },
      },
    };
  };
  test.each([
    ["at the height of the yard", inYard(0)],
    ["below the yard, above the pool in it", inYard(-0.6, -0.3)],
    ["at the height of the pool", inYard(-0.3, -0.3)],
  ])("%s, is not enclosed", (_, file) => {
    const { enclosed } = contextOf(modelOf(file), "full");
    expect(enclosed.has("passage")).toBe(false);
    expect(enclosed.has("store")).toBe(true);
  });
});

describe("a low wall between a store and an open porch", () => {
  const wall = { construction: "masonry", thickness: 0.4 };
  const { spaces, openings } = range().buildings.range;
  const flat = (top: number) => ({ kind: "flat", top });
  const vault = { kind: "barrel", springing: 1.9, top: 3, axis: 0 };
  const beside = (
    ceilings: [Ceiling, Ceiling],
    top: number,
    on: "store" | "porch",
    edge: unknown,
  ) => {
    const low = { wall, top };
    return range(
      {},
      {
        spaces: {
          store: {
            ...spaces.store,
            outline: { rect: [0, 0, 9, 6] },
            ceiling: ceilings[0],
            edges: [null, on === "store" ? low : null, null, null],
          },
          porch: {
            ...spaces.store,
            outline: { rect: [9, 0, 5, 6] },
            ceiling: ceilings[1],
            edges: [null, edge, null, on === "porch" ? low : null],
          },
        },
        openings: {
          ...openings,
          light: {
            on: "store",
            edge: 0,
            at: 3,
            sill: 1,
            width: 1,
            height: 1,
            kind: "window",
          },
        },
      },
    );
  };
  // Its arches stop below the ceiling, so the loft above is closed.
  const arches = {
    arcade: {
      kind: "arcade",
      pattern: [{ count: 3 }],
      support: { kind: "pier", width: 0.5, depth: 0.5 },
      height: 2.2,
      wall,
    },
  };
  /**
   * The ceilings of the store and the porch, the least height of a wall that parts them, and the
   * porch's edge, whose loft is open beneath the gable unless arches close it.
   */
  const cases: [string, [Ceiling, Ceiling], number, unknown?][] = [
    ["two flat ceilings", [flat(3), flat(3)], 3],
    ["a lower ceiling in the store", [flat(2.6), flat(3)], 2.6],
    ["a lower ceiling in the porch", [flat(3), flat(2.6)], 3],
    [
      "a lower ceiling and arches in the porch",
      [flat(3), flat(2.6)],
      2.6,
      arches,
    ],
    ["a vault in the store", [vault, flat(3.4)], 3],
    ["a vault in the porch", [flat(3.4), vault], 3.4],
    ["a vault and arches in the porch", [flat(3.4), vault], 3, arches],
    ["a roof over the porch", [flat(3), "roof"], 3],
    // The ridge, 3 m in from the eaves.
    ["a roof over the store", ["roof", flat(3)], 6.118],
    [
      "a roof over the store and arches in the porch",
      ["roof", flat(3)],
      3,
      arches,
    ],
    ["one roof over both", ["roof", "roof"], 6.118],
  ];
  for (const [name, ceilings, height, edge = "open"] of cases)
    for (const on of ["store", "porch"] as const)
      test.each([
        ["just below", -0.1, false],
        ["level with", 0, true],
        ["just above", 0.1, true],
      ] as const)(
        `under ${name}, on the ${on}'s edge, %s them`,
        async (_, rise, parts) => {
          const file = beside(
            ceilings,
            Number((height + rise).toFixed(3)),
            on,
            edge,
          );
          const { enclosed } = contextOf(modelOf(file), "full");
          expect([enclosed.has("store"), enclosed.has("porch")]).toEqual([
            parts,
            false,
          ]);
          if (rise !== 0) return;
          await check(file, { rays: 30, also: [[23, 11, 4.2]] });
        },
      );
});

describe("a store open to a gabled roof, beside a porch with a ceiling", () => {
  const wall = { construction: "masonry", thickness: 0.4 };
  const { store } = range().buildings.range.spaces;
  const beside = (between: unknown, top: number) =>
    range(
      {},
      {
        spaces: {
          store: {
            ...store,
            outline: { rect: [0, 0, 9, 6] },
            ceiling: "roof",
            edges: [null, between, null, null],
          },
          porch: {
            ...store,
            outline: { rect: [9, 0, 5, 6] },
            ceiling: { kind: "flat", top: 2.6 },
            edges: [null, { wall, top }, null, null],
          },
        },
      },
    );
  const between = { "an open edge": "open", "a low wall": { wall, top: 1 } };
  for (const [name, edge] of Object.entries(between)) {
    // The ceiling is at 2.6 m and the peak of the gable at 6.118 m.
    test.each([2.7, 3, 3.6, 5.9])(
      `is seen past ${name} and over an outer wall %d m high`,
      async (top) => {
        const file = beside(edge, top);
        expect(contextOf(modelOf(file), "full").enclosed.has("store")).toBe(
          false,
        );
        await check(file, { rays: 60, also: [[23, 11, 4.2]] });
      },
    );
    test(`is shut past ${name} where the outer wall reaches the peak`, () => {
      const { enclosed } = contextOf(modelOf(beside(edge, 6.2)), "full");
      expect([...enclosed].sort()).toEqual(["porch", "store"]);
    });
  }
});

/** Compares what is seen of both drawings and the full model, from some eyes through a gap. */
function lookThrough(file: unknown, open: Id, eyes: Vec3[], gap: [Vec3, Vec3]) {
  const model = modelOf(file);
  const full = build(model, plain, "full");
  const { near, mid } = buildExteriors(model, plain);
  const seen = [near, mid].flatMap((drawing) =>
    sightlinesThrough(full, drawing, eyes, gap),
  );
  expect(seen).toEqual([]);
  expect(contextOf(model, "full").enclosed.has(open)).toBe(false);
  expect(contextOf(model, "reduced").enclosed.has(open)).toBe(false);
}

// A gap of less than 5 mm can come from the rounding of the file's numbers. The room behind it is shut,
// so an exterior drawing leaves the inside of the room out, and the gap shows as a hairline.
describe.each([4, 6, 20, 40])(
  "a gap of %d mm shows the room if it is not less than 5 mm",
  (millimetres) => {
    const look = (...of: Parameters<typeof lookThrough>) => {
      if (millimetres > 5) return lookThrough(...of);
      const model = modelOf(of[0]);
      for (const lod of ["full", "reduced"] as const)
        expect(contextOf(model, lod).enclosed.has(of[1])).toBe(true);
    };
    const gap = millimetres / 1000;
    const wall = { construction: "masonry", thickness: 0.4 };
    const { store } = range().buildings.range.spaces;
    const flat = { kind: "flat", top: 3 };
    const beneath = (porch: object, more: object = {}) =>
      range(
        {},
        {
          spaces: {
            store: { ...store, outline: { rect: [0, 0, 9, 6] } },
            porch: {
              level: "ground",
              outline: { rect: [9, 0, 5, 6] },
              ...porch,
            },
          },
          ...more,
        },
      );
    const top = Number((3 - gap).toFixed(3));
    // The end of the building is at 20 m, and the gap runs along it.
    const eyes = [9.5, 11, 12.5].map((y): Vec3 => [25, y, 3 - gap / 2]);
    const slot: [Vec3, Vec3] = [
      [20.2, 9, 3 - 0.7 * gap],
      [20.2, 13, 3 - 0.3 * gap],
    ];

    test("between a wall and a ceiling", () => {
      const edges = [null, { wall, top }, null, null];
      look(beneath({ ceiling: flat, edges }), "porch", eyes, slot);
    });

    test("between a mass and a ceiling", () => {
      const block = {
        construction: "masonry",
        outline: { rect: [14, -0.5, 0.5, 7] },
        bottom: 0,
        top,
      };
      const edges = [null, "open", null, null];
      const file = beneath({ ceiling: flat, edges }, { masses: { block } });
      look(file, "porch", eyes, slot);
    });

    test("between a vault and a roof", () => {
      // The roof rises by the gap from the outline of the wall to its inner face, 0.2 m in.
      const pitch = Number(((Math.atan(gap / 0.2) * 180) / Math.PI).toFixed(3));
      const { roof } = range().buildings.range.roofs;
      const file = beneath(
        {
          ceiling: { kind: "groin", springing: 1.9, top: 3.6 },
          edges: [{ wall, top: 3 }, null, null, { wall, top: 3.6 }],
        },
        { roofs: { roof: { ...roof, slopes: [pitch, null, pitch, null] } } },
      );
      Object.assign(file.buildings.range.spaces.store, { ceiling: "roof" });
      // Each eye looks up beneath the eaves, at 8 m, and over the edge of the vault.
      const looks = [3, 6].flatMap((back) =>
        [16, 17, 18].map((x): Vec3 => [
          x,
          8.2 - back,
          3.6 + gap / 2 - 4 * gap * back,
        ]),
      );
      look(file, "store", looks, [
        [15.6, 8.2, 3.6 + 0.4 * gap],
        [18.4, 8.2, 3.6 + 0.6 * gap],
      ]);
    });
  },
);

/** The faces that look into a shut room, but are not marked `inside`. */
function wronglyMarked(full: Model, model: BuildingModel, id: Id): string[] {
  const context = contextOf(model, "full");
  const { spaces, roofs } = context.bodies.plan;
  const room = spaces.find((space) => space.id === id);
  if (room === undefined) throw new Error(`there is no room ${id}`);
  const seen = trianglesOf(full.buffers, full.pieces).flatMap(
    ({ corners: [a, b, c], piece }) => {
      const across = cross(sub(b, a), sub(c, a));
      const area = Math.hypot(...across);
      if (area < 1e-6) return [];
      // The top of a wall lies against the roof, and so do the edges of the roof's covering.
      const up = (across[2] as number) / area;
      if (piece.part === "roof" ? up > -0.1 : piece.part === "wall" && up > 0.5)
        return [];
      // A point 10 mm in front of the middle of the face.
      const [x, y, z] = [0, 1, 2].map(
        (i) =>
          ((a[i] as number) + (b[i] as number) + (c[i] as number)) / 3 +
          (0.01 * (across[i] as number)) / area,
      ) as Vec3;
      const p: Point = [x, y];
      const top =
        room.ceilingTop ??
        Math.min(
          ...roofs
            .filter((roof) => covers(roof, p))
            .map((roof) => roof.heightAt(p)),
        );
      const within =
        holdsAt(context, room.outline, p) &&
        room.floor < z &&
        z < top &&
        !clearedSolidAt(context, p).some(([low, high]) => low < z && z < high);
      return within ? [{ piece, p: [x, y, z] }] : [];
    },
  );
  expect(seen.length).toBeGreaterThan(0);
  return seen
    .filter(({ piece }) => piece.side !== "inside")
    .map(({ piece, p }) => `${piece.part}/${piece.feature} near ${p}`);
}

describe("a room under roofs that meet", () => {
  const under = (rect: number[], roofs: object) =>
    range(
      {},
      {
        spaces: {
          store: {
            level: "ground",
            outline: { rect },
            ceiling: "roof",
          },
        },
        openings: {
          door: {
            on: "store",
            edge: 0,
            at: 1,
            width: 0.8,
            height: 2,
            kind: "door",
            entrance: true,
          },
        },
        roofs,
      },
    );
  const pitched = (points: Corner[], slopes: unknown[], eaves = 3) => ({
    kind: "pitched",
    outline: { points },
    slopes,
    eaves,
  });
  const isShut = (file: unknown) => {
    const model = modelOf(file);
    const [full, reduced] = (["full", "reduced"] as const).map((lod) =>
      contextOf(model, lod).enclosed.has("store"),
    );
    expect(reduced).toBe(full as boolean);
    return full;
  };

  test("is shut where the corners of a valley are rounded to a millimetre", () => {
    // The slopes miss each other by 1.7 mm in height at the top of the valley.
    const file = under([0, 0, 3.177, 1.25], {
      one: pitched(
        [
          [0, 0],
          [0.5, 0],
          [3.177, 1.25],
          [0, 1.25],
        ],
        [67.38, null, null, null],
      ),
      other: pitched(
        [
          [0.5, -0.7],
          [3.177, -0.7],
          [3.177, 1.25],
          [0.5, 0],
        ],
        [null, null, null, 48.24],
      ),
    });
    expect(isShut(file)).toBe(true);
    const model = modelOf(file);
    const full = build(model, plain, "full");
    // The other roof runs on over the ground in front, so its underside is not all in the room.
    const wrong = wronglyMarked(full, model, "store");
    expect(wrong.filter((face) => !face.startsWith("roof/other"))).toEqual([]);
  });

  /** Two gabled roofs in a line. The second starts at `from`, with its eaves at a height. */
  const inLine = (from: number, eaves = 3) => {
    const slopes = [30, null, 30, null];
    return under([0, 0, 11, 6], {
      one: { ...pitched([], slopes), outline: { rect: [0, 0, 5, 6] } },
      other: pitched(
        [
          [from, 0],
          [11, 0],
          [11, 6],
          [from, 6],
        ],
        slopes,
        eaves,
      ),
    });
  };

  test.each([
    ["a sliver 1 mm wide", inLine(5.001), true],
    ["a sliver 2 mm wide", inLine(5.002), true],
    ["an overlap 2 mm wide", inLine(4.998), true],
    ["a sliver, and a step of 4 mm", inLine(5.001, 3.004), true],
    ["a sliver, and a step of 20 mm", inLine(5.001, 3.02), false],
    ["a step of 20 mm", inLine(5, 3.02), false],
  ])("with %s between them", (_, file, shut) => {
    expect(isShut(file)).toBe(shut);
  });

  test.each([
    [1, true],
    [4, true],
    [6, false],
    [20, false],
  ])("with a gap that widens to %d mm in its middle", (millimetres, shut) => {
    const x = Number((5 - millimetres / 1000).toFixed(3));
    const slope = [null, null, null, 30];
    const file = under([0, 0, 11, 6], {
      front: pitched(
        [
          [0, 0],
          [5, 0],
          [x, 3],
          [0, 3],
        ],
        slope,
      ),
      back: pitched(
        [
          [0, 3],
          [x, 3],
          [5, 6],
          [0, 6],
        ],
        slope,
      ),
      // It meets the others at a ridge.
      other: pitched(
        [
          [5, 0],
          [11, 0],
          [11, 6],
          [5, 6],
        ],
        [null, 31.306, null, null],
        2.238,
      ),
    });
    expect(isShut(file)).toBe(shut);
  });

  test("is shut whatever the roofs, where only rounding parts them", () => {
    let built = 0;
    for (let seed = 0; built < 20; seed++) {
      const file = randomRoofs(seed);
      if (checkBuilding(JSON.stringify(file)).length > 0) continue;
      built++;
      const model = modelOf(file);
      const about = `Roofs ${seed}: ${JSON.stringify(file)}`;
      for (const lod of ["full", "reduced"] as const) {
        const { enclosed, openness } = contextOf(model, lod);
        expect(enclosed.has("garret"), about).toBe(true);
        expect([...openness.lofts], about).toEqual([]);
      }
      const full = build(model, plain, "full");
      expect(wronglyMarked(full, model, "garret"), about).toEqual([]);
    }
  });
});

describe("a shut room under a roof that rises from every side", () => {
  // The lines where the roof meets the tops of the walls nearly coincide with the roof's outline.
  const points: Corner[] = [
    [8.354, 7.859],
    [4.959, 8.814],
    [3.002, 5.88],
    [5.188, 3.112],
    [8.496, 4.335],
  ];
  const flat = { kind: "flat", top: 2.9 };

  test.each([
    ["open to the roof", "roof" as const, false, [60, 18]],
    ["open to the roof, with a window", "roof" as const, true, [94, 20]],
    ["with a flat ceiling", flat, false, [70, 18]],
    ["with a flat ceiling and a window", flat, true, [104, 20]],
  ])("%s", async (_, ceiling, window, expected) => {
    const file = tent(points, { kind: "pyramid", rise: 4.943 }, ceiling, {
      thickness: 0.15,
      window,
    });
    const model = modelOf(file);
    for (const lod of ["full", "reduced"] as const) {
      const { enclosed, openness } = contextOf(model, lod);
      expect(enclosed.has("tent")).toBe(true);
      expect([...openness.lofts]).toEqual([]);
    }
    const { near, mid } = buildExteriors(model, plain);
    // The room and its roof take no more triangles than what is seen from outdoors needs.
    const counts = [near, mid].map(
      ({ buffers, pieces }) =>
        trianglesOf(buffers, pieces).filter(({ piece }) =>
          /^(tent|roof|light)/.test(piece.feature),
        ).length,
    );
    expect(counts).toEqual(expected);
    await check(file, { rays: 30 });
  });

  test("whatever its outline", () => {
    let built = 0;
    for (let seed = 0; built < 60; seed++) {
      const file = randomTent(seed);
      if (checkBuilding(JSON.stringify(file)).length > 0) continue;
      built++;
      const model = modelOf(file);
      const about = `Tent ${seed}: ${JSON.stringify(file)}`;
      for (const lod of ["full", "reduced"] as const) {
        const { enclosed, openness } = contextOf(model, lod);
        expect(enclosed.has("tent"), about).toBe(true);
        expect([...openness.lofts], about).toEqual([]);
      }
    }
  });
});

describe("a shut room that is round", () => {
  const { spaces, openings } = range().buildings.range;
  const { store } = spaces;
  const wall = { construction: "masonry", thickness: 0.4 };
  const beneath = (roof: object, ceiling: Ceiling, more: object = {}) =>
    range(
      {},
      {
        spaces: {
          store,
          tower: {
            level: "ground",
            outline: { circle: [10, 3, 3] },
            ceiling,
            ...more,
          },
        },
        roofs: {
          roof: {
            kind: "flat",
            outline: { rect: [0, 0, 5, 6] },
            eaves: 3.6,
          },
          cap: { outline: { circle: [10, 3, 3] }, eaves: 3, ...roof },
        },
      },
    );
  const enclosed = (file: unknown) =>
    (["full", "reduced"] as const).map((lod) =>
      contextOf(modelOf(file), lod).enclosed.has("tower"),
    );
  const ceilings: [string, Ceiling][] = [
    ["a roof", "roof"],
    ["a flat ceiling", { kind: "flat", top: 3 }],
    ["a vault", { kind: "groin", springing: 1.5, top: 2.6 }],
  ];
  // Reduced, a curve has 16 sides: two triangles each for the outside of the wall, one each for a
  // cone or five for the three rings of a dome, and 14 for the top of the wall.
  const roofs: [object, number][] = [
    [{ kind: "cone", rise: 3 }, 62],
    [{ kind: "spire", rise: 8 }, 62],
    [{ kind: "dome", rise: 1.5 }, 126],
  ];

  describe.each(roofs)("beneath %j", (roof, count) => {
    test.each(ceilings)("is enclosed with %s", (_, ceiling) => {
      const file = beneath(roof, ceiling);
      expect(enclosed(file)).toEqual([true, true]);
      const { mid } = buildExteriors(modelOf(file), plain);
      const triangles = mid.pieces
        .filter(({ feature }) => /^(tower|cap)/.test(feature))
        .reduce((sum, { count }) => sum + count / 3, 0);
      expect(triangles).toBe(count);
    });
    test("is open where its wall stops 20 mm below the eaves", () => {
      const edges = [{ wall, top: 2.98 }];
      expect(enclosed(beneath(roof, "roof", { edges }))).toEqual([
        false,
        false,
      ]);
    });
  });

  test("is enclosed beneath a hemisphere", () => {
    const file = beneath({ kind: "dome", rise: 3 }, "roof");
    expect(enclosed(file)).toEqual([true, true]);
  });

  test("is enclosed with the hall that it opens to", () => {
    const arch = {
      arcade: {
        kind: "arcade",
        pattern: [{ count: 1 }],
        support: { kind: "pier", width: 0.5, depth: 0.5 },
        height: 2.6,
        wall,
      },
    };
    const file = range(
      {},
      {
        spaces: {
          store: {
            ...store,
            outline: {
              points: [
                [0, 0],
                [8, 0],
                [8, 2],
                [8, 6],
                [8, 8],
                [0, 8],
              ],
            },
            edges: [null, null, arch, null, null, null],
          },
          tower: {
            level: "ground",
            ceiling: "roof",
            outline: {
              points: [
                [8, 2, 2],
                [8, 6],
              ],
            },
          },
        },
        roofs: {
          roof: { kind: "flat", outline: { rect: [0, 0, 8, 8] }, eaves: 3 },
          cone: {
            kind: "cone",
            outline: { circle: [8, 4, 2] },
            eaves: 3,
            rise: 3,
          },
        },
        openings: { door: { ...openings.door, edge: 0 } },
      },
    );
    expect(enclosed(file)).toEqual([true, true]);
  });

  test("is enclosed where almost nothing separates two lines of its plan", () => {
    // The corners of sixteen sides, to the nearest millimetre.
    const points = Array.from({ length: 16 }, (_, i) =>
      [Math.cos((i * Math.PI) / 8), Math.sin((i * Math.PI) / 8)].map((x) =>
        Number((10 + 2 * x).toFixed(3)),
      ),
    );
    const apex = [10, 10];
    const spire = { kind: "spire", outline: { points }, rise: 6, apex };
    const file = beneath(spire, "roof", { outline: { points } });
    expect(enclosed(file)).toEqual([true, true]);
  });

  test("has a covering with an edge all round where its roof is flat", () => {
    const file = beneath({ kind: "flat" }, { kind: "flat", top: 2.6 });
    const edges = layOut(modelOf(file), "full").placements.flatMap((p) =>
      p.group === "roof" && p.feature === "cap" && "facets" in p
        ? p.facets.flatMap((facet) => facet.edges)
        : [],
    );
    expect(new Set(edges)).toEqual(new Set(["verge"]));
  });
});

describe("a room open to a gabled roof, seen through the loft beside it", () => {
  const thickness = 0.4;
  const low = (top: number) => ({
    wall: { construction: "masonry", thickness },
    top,
  });
  const { spaces, openings } = range().buildings.range;

  test.each([
    ["groin vault", { kind: "groin" }],
    ["dome", { kind: "dome" }],
    ["barrel vault along the wall", { kind: "barrel", axis: 0 }],
    ["barrel vault across the wall", { kind: "barrel", axis: 90 }],
  ])("over a %s that stops at a low wall", async (_, vault) => {
    const file = range(
      {},
      {
        spaces: {
          store: {
            ...spaces.store,
            outline: { rect: [0, 0, 7, 6] },
            ceiling: "roof",
          },
          porch: {
            level: "ground",
            outline: { rect: [7, 0, 7, 6] },
            ceiling: { ...vault, springing: 1.9, top: 3.6 },
            edges: [low(3), null, null, low(3.7)],
          },
        },
        openings,
      },
    );
    // The slot lies between the top of the vault and the roof, at the inner face of the front wall.
    lookThrough(
      file,
      "store",
      [2, 4, 7].flatMap((y) => [15, 17, 20].map((x): Vec3 => [x, 8 - y, 1.6])),
      [
        [13.3, 8.2, 3.62],
        [16, 8.2, 3.75],
      ],
    );
    await check(file, { rays: 60 });
  });

  test("over a mass that fills the porch", async () => {
    const file = range(
      {},
      {
        spaces: {
          store: {
            ...spaces.store,
            outline: { rect: [0, 0, 9, 6] },
            ceiling: "roof",
          },
          porch: {
            level: "ground",
            outline: { rect: [9, 0, 5, 6] },
            ceiling: { kind: "flat", top: 2.6 },
            edges: [null, low(3.2), null, low(3.2)],
          },
        },
        masses: {
          block: {
            construction: "masonry",
            outline: { rect: [9, 0, 5, 6] },
            bottom: 0,
            top: 3,
          },
        },
        openings,
      },
    );
    lookThrough(
      file,
      "store",
      [2, 4, 7].flatMap((x) => [9, 11, 13].map((y): Vec3 => [20 + x, y, 2.4])),
      [
        [20, 9.5, 3.3],
        [20, 12.5, 4.4],
      ],
    );
    await check(file, { rays: 60 });
  });
});

describe("a mass closes the space over a low wall beside", () => {
  const { store } = range().buildings.range.spaces;
  const low = { wall: { construction: "masonry", thickness: 0.4 }, top: 2.4 };

  test.each([
    ["a groin vault", { kind: "groin" }],
    ["a dome", { kind: "dome" }],
    ["a barrel vault along the wall", { kind: "barrel", axis: 0 }],
    ["a barrel vault across the wall", { kind: "barrel", axis: 90 }],
  ])("%s", async (_, vault) => {
    const outline = { rect: [9, 0, 5, 6] };
    const file = range(
      {},
      {
        spaces: {
          store: { ...store, outline: { rect: [0, 0, 9, 6] } },
          porch: {
            level: "ground",
            outline,
            ceiling: { ...vault, springing: 1.9, top: 3 },
            edges: [low, null, null, null],
          },
        },
        masses: {
          block: { construction: "masonry", outline, bottom: 0, top: 3.4 },
        },
      },
    );
    const model = modelOf(file);
    const full = build(model, plain, "full");
    expect(buriedFaces(full, model)).toEqual([]);
    expect(missingUndersides(full, model)).toEqual([]);
    // The underside lies over the inner half of the wall, between the two walls that it meets.
    const { near, mid } = buildExteriors(model, plain);
    for (const { buffers, pieces } of [full, near, mid]) {
      const undersides = trianglesOf(buffers, pieces).filter(
        ({ corners, piece }) =>
          piece.part === "mass" &&
          corners.every((corner) => Math.abs(corner[2] - 3) < 1e-4),
      );
      const area = undersides.reduce(
        (sum, { corners: [a, b, c] }) =>
          sum + cross(sub(b, a), sub(c, a))[2] / 2,
        0,
      );
      expect(area).toBeCloseTo(-4.6 * 0.2, 3);
    }
    await check(file, { rays: 60 });
  });
});

describe("a mass through the roof of a room that is open at one end", () => {
  const { store } = range().buildings.range.spaces;
  const wall = { construction: "masonry", thickness: 0.4 };
  const under = (ceiling: Ceiling, top: number, sides: object | null = null) =>
    range(
      {},
      {
        spaces: {
          store: {
            ...store,
            outline: { rect: [0, 0, 14, 6] },
            ceiling,
            edges: [sides, "open", sides, null],
          },
        },
        masses: {
          block: {
            construction: "masonry",
            outline: { rect: [4, -0.5, 6, 7] },
            bottom: 0,
            top,
          },
        },
      },
    );
  const low = { wall, top: 3 };

  test.each([
    ["that is open to the roof", under("roof", 4)],
    ["that is open to the roof, with low walls", under("roof", 4, low)],
    ["that is open to the roof, up to the eaves", under("roof", 3.6)],
    ["that is open to the roof, past the ridge", under("roof", 7)],
    ["with a flat ceiling", under({ kind: "flat", top: 3 }, 4)],
    [
      "with a vault and low walls",
      under({ kind: "barrel", springing: 2, top: 3.4, axis: 0 }, 4, {
        wall,
        top: 2.6,
      }),
    ],
  ])("%s", async (_, file) => {
    const model = modelOf(file);
    const full = build(model, plain, "full");
    expect(buriedFaces(full, model)).toEqual([]);
    expect(missingUndersides(full, model)).toEqual([]);
    await check(file, { rays: 200 });
  });
});

test("walls of two materials share the lid of the loft within them", async () => {
  const thickness = 0.4;
  const timber = { wall: { construction: "timber-frame", thickness } };
  const { spaces, roofs } = range().buildings.range;
  const file = range(
    {},
    {
      spaces: {
        store: {
          ...spaces.store,
          outline: { rect: [0, 0, 14, 6] },
          edges: [timber, timber, null, null],
        },
      },
      roofs: { roof: { ...roofs.roof, slopes: [40, 40, 40, 40] } },
    },
  );
  await check(file, { rays: 60 });
});

describe("in an ordinary build", () => {
  const points: [number, number][] = [
    [0, 0],
    [6, 0],
    [6, 3],
    [3, 3],
    [3, 6],
    [0, 6],
  ];
  const walls = (construction: string, thickness: number) =>
    points.map(() => ({ wall: { construction, thickness } }));
  const vault = (kind: string) => ({ kind, springing: 1.9, top: 3 });

  test.each([{ kind: "flat", top: 3 }, vault("groin"), vault("dome")])(
    "a slab is not drawn against the thicker walls at the corner of a room below: $kind",
    (ceiling) => {
      const model = modelOf(
        stacked(points, ceiling, {
          lower: walls("masonry", 0.6),
          upper: walls("timber-frame", 0.2),
        }),
      );
      expect(buriedFaces(build(model, plain, "full"), model)).toEqual([]);
    },
  );

  test.each(["barrel", "groin", "rib", "dome"])(
    "a %s vault is closed by the walls at the inside corner of a room",
    (kind) => {
      const ceiling = { ...vault(kind), ...(kind === "barrel" && { axis: 0 }) };
      const model = modelOf(
        stacked(points, ceiling, { lower: walls("masonry", 0.6) }),
      );
      const vaults = layOut(model, "full").placements.flatMap((p) =>
        p.group === "ceiling" && p.kind !== "flat" ? [p.open] : [],
      );
      expect(vaults).toEqual([[]]);
      expect(buriedFaces(build(model, plain, "full"), model)).toEqual([]);
    },
  );

  test("slabs, masses and vaults close L and cross-shaped rooms, with no face against masonry", () => {
    for (let seed = 0; seed < 15; seed++) {
      const file = randomCorners(seed);
      const model = modelOf(file);
      const full = build(model, plain, "full");
      expect(
        [...buriedFaces(full, model), ...missingUndersides(full, model)],
        `Corners ${seed}: ${JSON.stringify(file)}`,
      ).toEqual([]);
    }
  });
});
