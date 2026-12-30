import { describe, expect, test } from "bun:test";
import type {
  BuildingEntry,
  BuildingFile,
  Outline,
  PathPoint,
  Plot,
  Shaft,
  Stair,
} from "../format/building.ts";
import { inRing } from "../layout/arrangement.ts";
import { layOut } from "../layout/index.ts";
import { resolved } from "../model/test-file.ts";
import type { Point } from "../model/vector.ts";
import { fileWith } from "../walls/test-walls.ts";
import { bodyFindings } from "./test-bodies.ts";

const AT = "/buildings/house/stairs/stair";
const noArrival = (index: number, end: string, z: number, at = AT) =>
  `${at}/serves/${index}: the stair's ${end} at ${z} m does not arrive at a floor or an opening (stair)`;
const notOpen = (floor: string, z: number, member = "path", at = AT) =>
  `${at}/${member}: ${floor} at ${z} m is not open over the whole of the stair's footprint (stair)`;

const door = {
  door: {
    on: "hall",
    edge: 0,
    at: 1,
    width: 0.8,
    height: 2,
    entrance: true,
  },
};
const room = (level: string, top: number, outline: Outline) => ({
  level,
  outline,
  ceiling: { kind: "flat" as const, top },
});
const TEN: Outline = { rect: [0, 0, 10, 10] };

/** Three storeys of one room each, 3 m apart, with what the test adds. */
function storeys(
  stairs: Record<string, Stair>,
  shafts: Record<string, Shaft> = {},
  house: Partial<BuildingEntry> = {},
  plot: Partial<Plot> = {},
): BuildingFile {
  return fileWith(
    {
      levels: { ground: 0, first: 3, second: 6 },
      shafts,
      stairs,
      ...house,
      spaces: {
        hall: room("ground", 2.8, TEN),
        chamber: room("first", 5.8, TEN),
        attic: room("second", 8.8, TEN),
        ...house.spaces,
      },
      openings: { ...door, ...house.openings },
      roofs: {
        roof: { kind: "flat", over: "attic", eaves: 9 },
        ...house.roofs,
      },
    },
    plot,
  );
}

const flight = (
  path: PathPoint[],
  serves: [string | number, string | number] = ["ground", "first"],
  kind: "flight" | "ladder" = "flight",
): Stair => ({ kind, path, width: 1, serves });

const well = (outline: Outline, from = "ground", to = "first"): Shaft => ({
  outline,
  from,
  to,
});

const newel = (
  exits: number[],
  serves: (string | number)[],
  position: [number, number] = [5, 5],
): Stair => ({ kind: "newel", position, diameter: 2, exits, serves });

/** A flight from x = 3 to x = 7, and the shaft that opens the floors over it. */
const RUN: PathPoint[] = [
  [3, 4.5],
  [7, 4.5],
];
const RUN_WELL: Outline = { rect: [3, 4, 4, 1] };
const ROUND: Outline = { circle: [5, 5, 1] };

describe("a stair that arrives through open floors", () => {
  const cases: Record<string, BuildingFile> = {
    "a flight": storeys({ stair: flight(RUN) }, { well: well(RUN_WELL) }),
    "a flight in a well wider and longer at its foot": storeys(
      { stair: flight(RUN) },
      { well: well({ rect: [2, 3, 5, 4] }) },
    ),
    "a ladder": storeys(
      { stair: flight(RUN, undefined, "ladder") },
      { well: well(RUN_WELL) },
    ),
    "flights over one another in one shaft": storeys(
      {
        stair: flight(RUN),
        upper: flight(RUN, ["first", "second"]),
      },
      { well: well(RUN_WELL, "ground", "second") },
    ),
    "flights over one another in a shaft each": storeys(
      {
        stair: flight(RUN),
        upper: flight(RUN, ["first", "second"]),
      },
      { lower: well(RUN_WELL), upper2: well(RUN_WELL, "first", "second") },
    ),
    "a flight whose floor two shafts open between them": storeys(
      { stair: flight(RUN) },
      {
        west: well({ rect: [3, 4, 2, 1] }),
        east: well({ rect: [5, 4, 2, 1] }),
      },
    ),
    "a flight with a landing at its turn": storeys(
      {
        stair: flight([
          [2, 2],
          [6, 2],
          [6, 6],
        ]),
      },
      {
        well: well({
          points: [
            [2, 1.5],
            [6.5, 1.5],
            [6.5, 6],
            [5.5, 6],
            [5.5, 2.5],
            [2, 2.5],
          ],
        }),
      },
    ),
    "a newel": storeys(
      { stair: newel([0, 90, 200], ["ground", "first", "second"]) },
      { well: well(ROUND, "ground", "second") },
    ),
    "a flight whose head is on a floor area": storeys(
      { stair: flight(RUN, ["ground", 3.4]) },
      { well: well(RUN_WELL) },
      {
        spaces: {
          chamber: {
            ...room("first", 5.8, TEN),
            areas: { dais: { outline: { rect: [7, 3, 2, 3] }, rise: 0.4 } },
          },
        },
      },
    ),
  };
  for (const [name, file] of Object.entries(cases))
    test(`${name} has no findings`, () => {
      expect(bodyFindings(file)).toEqual([]);
    });
});

describe("a stair that does not arrive", () => {
  test("a flight whose head stops short of the edge of its shaft", () => {
    const file = storeys(
      { stair: flight(RUN) },
      { well: well({ rect: [3, 4, 4.3, 1] }) },
    );
    expect(bodyFindings(file)).toEqual([noArrival(1, "head", 3)]);
  });

  test("a flight within the tolerance of the edge arrives, and one 2 mm off does not", () => {
    const short = (gap: number) =>
      bodyFindings(
        storeys(
          { stair: flight(RUN) },
          { well: well({ rect: [3, 4, 4 + gap, 1] }) },
        ),
      );
    expect(short(0.001)).toEqual([]);
    expect(short(0.002)).toEqual([noArrival(1, "head", 3)]);
  });

  test("a flight wider than the floor at its head", () => {
    // The shaft reaches further beside half of the head than beside the other half.
    const file = storeys(
      { stair: flight(RUN) },
      { well: well(RUN_WELL), more: well({ rect: [6.9, 4.5, 1, 1] }) },
    );
    expect(bodyFindings(file)).toEqual([noArrival(1, "head", 3)]);
  });

  test("a flight whose head is at the edge of a shaft that runs to a wall", () => {
    // The room's clear floor ends at x = 9.75, where the shaft and the flight do.
    const file = storeys(
      {
        stair: flight([
          [5.75, 4.5],
          [9.75, 4.5],
        ]),
      },
      { well: well({ rect: [5.75, 4, 4, 1] }) },
    );
    expect(bodyFindings(file)).toEqual([noArrival(1, "head", 3)]);
  });

  test("a flight whose foot is over an open shaft", () => {
    const file = storeys(
      { stair: flight(RUN, ["first", "second"]) },
      {
        lower: well({ rect: [2, 3, 6, 3] }),
        well: well(RUN_WELL, "first", "second"),
      },
    );
    expect(bodyFindings(file)).toEqual([noArrival(0, "foot", 3)]);
  });

  test("a ladder that stops between floors", () => {
    const file = storeys(
      { stair: flight(RUN, ["ground", 2], "ladder") },
      { well: well(RUN_WELL) },
    );
    expect(bodyFindings(file)).toEqual([noArrival(1, "head", 2)]);
  });

  test("a newel in a shaft wider than it is", () => {
    const file = storeys(
      { stair: newel([0, 90], ["ground", "first"]) },
      { well: well({ circle: [5, 5, 1.2] }) },
    );
    expect(bodyFindings(file)).toEqual([noArrival(1, "exit", 3)]);
  });

  test("a newel with part of its exit against a wall", () => {
    // The clear floor ends at x = 9.75, 0.75 m from the centre.
    const file = (exit: number) =>
      storeys(
        { stair: newel([180, exit], ["ground", "first"], [8.75, 5]) },
        { well: well({ circle: [8.75, 5, 1] }) },
      );
    expect(bodyFindings(file(180))).toEqual([]);
    expect(bodyFindings(file(0))).toEqual([]);
    const beside = storeys(
      { stair: newel([180, 0], ["ground", "first"], [8.75, 5]) },
      { well: well({ rect: [7.75, 4, 2, 2] }) },
    );
    expect(bodyFindings(beside)).toEqual([noArrival(1, "exit", 3)]);
  });
});

describe("a floor that is not open over a stair", () => {
  test("a flight, a ladder and a newel with no shaft", () => {
    const chamber = 'the floor of space "chamber"';
    expect(bodyFindings(storeys({ stair: flight(RUN) }))).toEqual([
      notOpen(chamber, 3),
    ]);
    expect(
      bodyFindings(storeys({ stair: flight(RUN, undefined, "ladder") })),
    ).toEqual([notOpen(chamber, 3)]);
    expect(
      bodyFindings(storeys({ stair: newel([0, 90], ["ground", "first"]) })),
    ).toEqual([notOpen(chamber, 3, "position")]);
  });

  test("a flight that passes under part of a floor", () => {
    const file = storeys(
      { stair: flight(RUN) },
      { well: well({ rect: [4, 4, 3, 1] }) },
    );
    expect(bodyFindings(file)).toEqual([
      notOpen('the floor of space "chamber"', 3),
    ]);
  });

  test("a landing outside the shaft", () => {
    const file = storeys(
      {
        stair: flight([
          [2, 2],
          [6, 2],
          [6, 6],
        ]),
      },
      {
        // The corner of the landing is left under the floor.
        well: well({
          points: [
            [2, 1.5],
            [6, 1.5],
            [6.5, 2],
            [6.5, 6],
            [5.5, 6],
            [5.5, 2.5],
            [2, 2.5],
          ],
        }),
      },
    );
    expect(bodyFindings(file)).toEqual([
      notOpen('the floor of space "chamber"', 3),
    ]);
  });

  test("a newel through two storeys whose shaft stops at the first", () => {
    const file = storeys(
      { stair: newel([0, 90, 200], ["ground", "first", "second"]) },
      { well: well(ROUND) },
    );
    expect(bodyFindings(file)).toEqual([
      notOpen('the floor of space "attic"', 6, "position"),
    ]);
  });

  test("a floor the shape of the stair, between walls", () => {
    // The closet's clear interior is the flight's own footprint.
    const closet: Outline = { rect: [0, 12, 4.5, 1.5] };
    const file = (shafts: Record<string, Shaft>) =>
      storeys(
        {
          stair: flight([
            [0.25, 12.75],
            [4.25, 12.75],
          ]),
        },
        shafts,
        {
          spaces: {
            closet: room("ground", 2.8, closet),
            over: room("first", 5.8, closet),
          },
          roofs: { cap: { kind: "flat", over: "over", eaves: 6 } },
        },
      );
    expect(bodyFindings(file({}))).toEqual([
      notOpen('the floor of space "over"', 3),
    ]);
  });
});

/**
 * A house 3 m high with another on top of it, which has an origin, a turn and heights of its own. The
 * plot, the lower house or the upper one holds the stair, and the shaft where there is one.
 */
function stacked(
  stairAt: "lower" | "upper" | "plot",
  shaftAt: "lower" | "upper" | "plot" | undefined,
): BuildingFile {
  const file = storeys({});
  const stairs = { stair: flight([[2, 4.5] as PathPoint, [6, 4.5]], [0, 3]) };
  const shafts = {
    well: { outline: { rect: [2, 4, 4, 1] } as Outline, from: 0, to: 3 },
  };
  const upperStair: Record<string, Stair> = {
    stair: flight(
      [
        [4.5, 8],
        [4.5, 4],
      ],
      [-3, 0],
    ),
  };
  const upperShaft = {
    well: { outline: { rect: [4, 4, 1, 4] } as Outline, from: -3, to: 0 },
  };
  file.buildings = {
    lower: {
      origin: [0, 0],
      spaces: { hall: { ...room("ground", 2.8, TEN) } },
      levels: { ground: 0 },
      openings: door,
      stairs: stairAt === "lower" ? stairs : {},
      shafts: shaftAt === "lower" ? shafts : {},
    },
    upper: {
      origin: [10, 0],
      rotation: 90,
      datum: 3,
      levels: { deck: 0 },
      spaces: { chamber: room("deck", 2.8, TEN) },
      roofs: { roof: { kind: "flat", over: "chamber", eaves: 3 } },
      stairs: stairAt === "upper" ? upperStair : {},
      shafts: shaftAt === "upper" ? upperShaft : {},
    },
  };
  if (stairAt === "plot") file.plot.stairs = stairs;
  if (shaftAt === "plot") file.plot.shafts = shafts;
  return file;
}

describe("a stair between two buildings", () => {
  const holders = ["lower", "upper", "plot"] as const;
  const at = (holder: string) =>
    holder === "plot"
      ? "/plot/stairs/stair"
      : `/buildings/${holder}/stairs/stair`;
  for (const stairAt of holders) {
    for (const shaftAt of holders)
      test(`held by ${stairAt} arrives through a shaft held by ${shaftAt}`, () => {
        expect(bodyFindings(stacked(stairAt, shaftAt))).toEqual([]);
      });
    test(`held by ${stairAt} needs a shaft`, () => {
      expect(bodyFindings(stacked(stairAt, undefined))).toEqual([
        notOpen(
          'the floor of space "chamber"',
          stairAt === "upper" ? 0 : 3,
          "path",
          at(stairAt),
        ),
      ]);
    });
  }

  /** The spaces whose floors the builder makes over the middle of the flight. */
  const madeOver = (file: BuildingFile): string[] => {
    const result = resolved(file);
    if (!result.ok) throw new Error("the file does not resolve");
    const over: string[] = [];
    const p: Point = [4, 4.5];
    layOut(result.building, "full", ({ space, outer, holes }) => {
      if (inRing(p, outer) && !holes.some((hole) => inRing(p, hole)))
        over.push(space);
    });
    return over;
  };

  test("the builder cuts the floor with a shaft that any of them holds", () => {
    expect(madeOver(stacked("lower", undefined))).toContain("chamber");
    for (const shaftAt of holders)
      expect(madeOver(stacked("lower", shaftAt))).not.toContain("chamber");
  });
});

describe("a stair that arrives at an opening", () => {
  /** An outside stair to a door in the first floor's south wall, whose outer face is at y = -0.25. */
  const outside = (
    stair: Stair,
    opening: {
      at?: number;
      width?: number;
      sill?: number;
      depth?: number;
    } = {},
  ) =>
    storeys(
      { stair },
      {},
      {
        openings: {
          upper: {
            on: "chamber",
            edge: 0,
            at: 5,
            width: 1.2,
            height: 2,
            ...opening,
          },
        },
      },
    );
  const up = (x: number, y = -0.25) =>
    flight([
      [x, -4],
      [x, y],
    ]);

  test("a flight against the wall, or in the hole", () => {
    expect(bodyFindings(outside(up(5)))).toEqual([]);
    expect(bodyFindings(outside(up(5, 0)))).toEqual([]);
    expect(bodyFindings(outside(up(5, 0.25)))).toEqual([]);
  });

  test("a flight wider than the hole, and one beside the middle of a wider hole", () => {
    expect(bodyFindings(outside(up(5), { width: 0.8 }))).toEqual([]);
    expect(bodyFindings(outside(up(6.5), { width: 5 }))).toEqual([]);
  });

  test("a flight beside the hole, short of the wall, or at another height", () => {
    const missed = [noArrival(1, "head", 3)];
    expect(bodyFindings(outside(up(7)))).toEqual(missed);
    expect(bodyFindings(outside(up(5, -0.3)))).toEqual(missed);
    expect(bodyFindings(outside(up(5), { sill: 3.2 }))).toEqual(missed);
  });

  test("a flight at a recess", () => {
    expect(bodyFindings(outside(up(5), { depth: 0.2 }))).toEqual([
      noArrival(1, "head", 3),
    ]);
  });

  test("a flight that runs on past the hole into the floor", () => {
    expect(bodyFindings(outside(up(5, 1)))).toEqual([
      notOpen('the floor of space "chamber"', 3),
    ]);
  });

  test("a newel whose exit faces the hole", () => {
    const round = (exit: number, y = -1.25) =>
      outside(newel([270, exit], ["ground", "first"], [5, y]));
    expect(bodyFindings(round(90))).toEqual([]);
    expect(bodyFindings(round(115))).toEqual([]);
    expect(bodyFindings(round(125))).toEqual([noArrival(1, "exit", 3)]);
    expect(bodyFindings(round(90, -1.35))).toEqual([noArrival(1, "exit", 3)]);
  });

  test("a flight at a bay of an arcade", () => {
    const arcaded = (x: number) => {
      const file = storeys(
        { stair: up(x) },
        {},
        { openings: { door: { ...door.door, edge: 2 } } },
      );
      const chamber = file.buildings?.house?.spaces?.chamber;
      if (chamber === undefined) throw new Error("no chamber");
      chamber.edges = [
        {
          arcade: {
            kind: "colonnade",
            pattern: [{ count: 2 }],
            support: { kind: "column", diameter: 0.5 },
            height: 2.4,
            wall: "stone",
          },
        },
        null,
        null,
        null,
      ];
      return file;
    };
    expect(bodyFindings(arcaded(2.5))).toEqual([]);
    expect(bodyFindings(arcaded(5))).toEqual([noArrival(1, "head", 3)]);
  });
});

describe("a stair on the ground", () => {
  const steps = (path: PathPoint[], serves: [number, number]) =>
    flight(path, serves);

  test("has its foot within the plot, outside the walls", () => {
    // A deck with no walls, 1 m up, at the plot's edge.
    const deck = (y: number) =>
      storeys(
        {
          stair: steps(
            [
              [20, y - 2],
              [20, y],
            ],
            [0, 1],
          ),
        },
        {},
        {
          spaces: {
            deck: {
              level: "ground",
              floor: 1,
              outline: { rect: [18, y, 4, 4] },
              edges: "open",
              ceiling: "none",
            },
          },
        },
      );
    expect(bodyFindings(deck(0))).toEqual([]);
    // The plot ends at y = -20.
    expect(bodyFindings(deck(-18))).toEqual([]);
    expect(bodyFindings(deck(-19))).toEqual([noArrival(0, "foot", 0)]);
  });

  /** A cellar in the yard, with a stair up to the ground. */
  const cellar = (shafts: Record<string, Shaft>) =>
    storeys(
      {
        stair: steps(
          [
            [15, 2],
            [19, 2],
          ],
          [-3, 0],
        ),
      },
      shafts,
      {
        spaces: {
          cellar: {
            level: "ground",
            floor: -3,
            outline: { rect: [14, 0, 8, 4] },
            ceiling: { kind: "flat", top: -0.3 },
          },
        },
      },
    );

  test("needs a shaft through the ground", () => {
    expect(bodyFindings(cellar({}))).toEqual([notOpen("the ground", 0)]);
    expect(
      bodyFindings(
        cellar({
          well: { outline: { rect: [15, 1.5, 4, 1] }, from: -3, to: 0 },
        }),
      ),
    ).toEqual([]);
  });

  test("arrives at the floor of a space of the plot, not the ground beside it", () => {
    const sunken = (serves: [number, number]) =>
      storeys(
        {},
        {},
        {},
        {
          spaces: {
            pit: {
              level: "yard",
              floor: -1,
              outline: { rect: [15, 0, 6, 6] },
              ceiling: "none",
            },
          },
          stairs: {
            stair: steps(
              [
                [17, 3],
                [15, 3],
              ],
              serves,
            ),
          },
        },
      );
    expect(bodyFindings(sunken([-1, 0]))).toEqual([]);
    expect(bodyFindings(sunken([-0.5, 0]))).toEqual([
      noArrival(0, "foot", -0.5, "/plot/stairs/stair"),
    ]);
  });
});

describe("a stair to a roof or the top of a wall", () => {
  test("arrives at a walkable roof through a shaft, or at its edge", () => {
    const roof = { kind: "flat" as const, over: "attic", eaves: 9 };
    const up = flight(RUN, ["second", 9]);
    const leads = (walkable: boolean, shafts: Record<string, Shaft>) =>
      storeys({ stair: up }, shafts, {
        roofs: { roof: { ...roof, walkable } },
      });
    const shaft = { well: { outline: RUN_WELL, from: "second", to: 9 } };
    expect(bodyFindings(leads(true, shaft))).toEqual([]);
    expect(bodyFindings(leads(false, shaft))).toEqual([
      noArrival(1, "head", 9),
    ]);
    expect(bodyFindings(leads(true, {}))).toEqual([notOpen('roof "roof"', 9)]);
    const outside = (y: number) =>
      storeys(
        {
          stair: flight(
            [
              [5, -14],
              [5, y],
            ],
            [0, 9],
          ),
        },
        {},
        { roofs: { roof: { ...roof, walkable: true } } },
      );
    // The roof's outline is the walls' centreline, 0.25 m inside their outer face.
    expect(bodyFindings(outside(-0.25))).toEqual([]);
    expect(bodyFindings(outside(-0.3))).toEqual([noArrival(1, "head", 9)]);
  });

  test("rises through a walkable roof where a higher one cuts it away", () => {
    const under = (outline: Outline) =>
      storeys(
        { stair: flight(RUN, ["second", 9]) },
        {},
        {
          roofs: {
            roof: { kind: "flat", over: "attic", eaves: 9, walkable: true },
            cap: { kind: "flat", outline, eaves: 11 },
          },
        },
      );
    expect(bodyFindings(under({ rect: [2, 3, 5, 3] }))).toEqual([]);
    expect(bodyFindings(under({ rect: [2, 3, 4, 3] }))).toEqual([
      notOpen('roof "roof"', 9),
    ]);
  });

  test("arrives at the top of a wall with a walk", () => {
    const wall = (walk: boolean) =>
      storeys(
        {},
        {},
        {},
        {
          walls: {
            curtain: {
              path: [
                [15, 0],
                [35, 0],
              ],
              construction: "masonry",
              thickness: 2,
              top: 4,
              walk,
            },
          },
          stairs: {
            stair: flight(
              [
                [20, -8],
                [20, -1],
              ],
              [0, 4],
            ),
          },
        },
      );
    expect(bodyFindings(wall(true))).toEqual([]);
    expect(bodyFindings(wall(false))).toEqual([
      noArrival(1, "head", 4, "/plot/stairs/stair"),
    ]);
  });
});

describe("a floor area in a stair's way", () => {
  const dais = (shafts: Record<string, Shaft>) =>
    storeys(
      { stair: flight(RUN) },
      { well: well(RUN_WELL), ...shafts },
      {
        spaces: {
          hall: {
            ...room("ground", 2.8, TEN),
            areas: { step: { outline: { rect: [5, 3, 2, 3] }, rise: 0.2 } },
          },
          chamber: {
            ...room("first", 5.8, TEN),
            areas: { sump: { outline: { rect: [4, 3, 2, 3] }, rise: -0.2 } },
          },
        },
      },
    );

  test("is open where a shaft passes its height, or where it is cut with the floor round it", () => {
    expect(bodyFindings(dais({}))).toEqual([]);
  });

  test("is not open where a stair rises over it with no shaft", () => {
    const file = dais({});
    const house = file.buildings?.house;
    if (house === undefined) throw new Error("no house");
    house.shafts = { well: { outline: RUN_WELL, from: 1, to: "first" } };
    expect(bodyFindings(file)).toEqual([notOpen('the floor area "step"', 0.2)]);
  });
});
