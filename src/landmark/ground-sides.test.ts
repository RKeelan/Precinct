/** The sides of the ground in the exterior drawings and the full model, round pools and banks. */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BuildingFile } from "../format/building.ts";
import { inRing } from "../layout/arrangement.ts";
import { build } from "../layout/build.ts";
import { buildExteriors } from "../layout/exterior.ts";
import { changesOutside } from "../layout/test-changes.ts";
import { shellGaps, trianglesOf } from "../layout/test-closure.ts";
import { randomOf } from "../layout/test-coverage.ts";
import { overlaps } from "../layout/test-outdoor.ts";
import { randomPlot } from "../layout/test-plots.ts";
import { misplacedReveals } from "../layout/test-range-checks.ts";
import { range } from "../layout/test-ranges.ts";
import { at, caster } from "../layout/test-rays.ts";
import type { Model, Vec3 } from "../look.ts";
import plain from "../looks/plain/index.ts";
import { cross, dot, sub } from "../mesh/vec3.ts";
import type { BuildingModel } from "../model/types.ts";
import type { Point } from "../model/vector.ts";
import { checkBuilding } from "../check.ts";
import { contextOf } from "../layout/context.ts";
import { coverageFaults, coverageOf, drawnGround } from "./coverage.ts";
import { siteOf } from "./site.ts";
import { modelOf, quadrangle } from "./test-landmarks.ts";

/**
 * The sightlines that slant down to a point of the coverage at ground level and pass under the
 * ground, where they meet nothing, or the back of a face. With `past`, a sightline runs on past the
 * backs that it meets, as it does where backs aren't drawn, and leaks only where nothing is seen.
 */
function slantedLeaks(
  model: BuildingModel,
  drawing: Model,
  count = 400,
  past = false,
) {
  const entries = coverageOf(siteOf(model), new Set());
  const cast = caster(drawing, 100);
  const random = randomOf(1);
  const between = (values: number[]) => {
    const [low, high] = [Math.min(...values), Math.max(...values)];
    return low + random() * (high - low);
  };
  const within = (p: Point, ring: Vec3[]) =>
    inRing(
      p,
      ring.map(([x, y]) => [x, y]),
    );
  const leaks: string[] = [];
  let cases = 0;
  while (cases < count) {
    const { outer, holes } = entries[
      cases % entries.length
    ] as (typeof entries)[0];
    const p: Point = [
      between(outer.map(([x]) => x)),
      between(outer.map(([, y]) => y)),
    ];
    if (!within(p, outer) || holes.some((ring) => within(p, ring))) continue;
    const pitch =
      ([75, 50, 30, 15, 6][cases++ % 5] as number) * (Math.PI / 180);
    const yaw = random() * 2 * Math.PI;
    const direction: Vec3 = [
      Math.cos(pitch) * Math.cos(yaw),
      Math.cos(pitch) * Math.sin(yaw),
      -Math.sin(pitch),
    ];
    const from: Vec3 = [
      p[0] - 70 * direction[0],
      p[1] - 70 * direction[1],
      -70 * direction[2],
    ];
    let hit = cast(from, direction);
    for (
      let start = from;
      past && hit !== undefined && dot(hit.normal, direction) >= 0;
      hit = cast(start, direction)
    )
      start = at(start, direction, hit.distance + 1e-4);
    if (hit === undefined || dot(hit.normal, direction) >= 0)
      leaks.push(
        `through ${p.map((v) => v.toFixed(2))} to ${hit ? `the back of ${hit.piece.part} ${hit.piece.feature}` : "nothing"}`,
      );
  }
  return leaks;
}

type Rect = [number, number, number, number];
type Areas = Record<string, object>;

const area = (outline: Rect | { circle: number[] }, rise: number) => ({
  outline: Array.isArray(outline) ? { rect: outline } : outline,
  rise,
  surface: "water",
});

const ground = { level: "ground", ceiling: "none", surface: "stone" };
const yardOf = (rect: Rect, areas: Areas = {}) => ({
  ...ground,
  outline: { rect },
  areas,
});

/** A range of rooms with a passage through it, in a plot with spaces of its own. */
function plotOf(
  yard: object,
  { plot = {}, spaces = {}, buildings = {} }: Record<string, object> = {},
): BuildingFile {
  const file = range();
  return {
    ...file,
    plot: {
      ...file.plot,
      levels: { ground: 0 },
      spaces: { yard, ...spaces },
      ...plot,
    },
    buildings: { ...file.buildings, ...buildings },
  } as unknown as BuildingFile;
}

const square = (size: number) => ({ width: size, depth: size });

/** An arcade or a colonnade along one edge of a room. */
const bays = (kind: string) => ({
  arcade: {
    kind,
    pattern: [{ count: 2 }],
    support: { kind: "pier", width: 0.5, depth: 0.5 },
    height: 2.4,
    ...(kind === "arcade"
      ? { wall: { construction: "masonry", thickness: 0.4 } }
      : {}),
  },
});

/** A room under a flat roof, between two walls. */
const loggia = (
  floor: number,
  front: unknown,
  back = front,
  more: object = {},
) => ({
  house: {
    origin: [22, 5],
    levels: { floor },
    spaces: {
      loggia: {
        ...ground,
        level: "floor",
        outline: { rect: [0, 0, 6, 4] },
        edges: [front, null, back, null],
        ceiling: "roof",
      },
    },
    roofs: { top: { kind: "flat", over: "loggia", eaves: 3.4 } },
    ...more,
  },
});

const low = { wall: { construction: "masonry", thickness: 0.4 }, top: 0.6 };

/** Two rooms under flat roofs, side by side, each with its own floor and edges. */
const pair = (
  rooms: [
    { floor: number; edges: unknown[] },
    { floor: number; edges: unknown[] },
  ],
) => ({
  house: {
    origin: [22, 9],
    levels: { a: rooms[0].floor, b: rooms[1].floor },
    spaces: Object.fromEntries(
      rooms.map(({ edges }, i) => [
        `room-${i}`,
        {
          level: "ab"[i],
          outline: { rect: [3 * i, 0, 3, 4] },
          edges,
          ceiling: "roof",
          surface: ["timber", "stone"][i],
        },
      ]),
    ),
    roofs: Object.fromEntries(
      rooms.map((_, i) => [
        `top-${i}`,
        { kind: "flat", over: `room-${i}`, eaves: 3.4 },
      ]),
    ),
  },
});

/** A loggia at the height of the ground, with an area in its floor that reaches one of its edges. */
const loggiaWith = (rise: number, front: unknown, more: object = {}) => {
  const house = loggia(0, front, front, more).house;
  Object.assign(house.spaces.loggia, {
    edges: [front, "open", front, "open"],
    areas: { sump: area([1, 0, 3, 3], rise) },
  });
  return { house };
};
const way = { on: "loggia", edge: 0, at: 2.5, width: 1.5, height: 2 };

const columns = {
  arcade: {
    ...bays("colonnade").arcade,
    support: { kind: "column", diameter: 0.3 },
  },
};

/** A place open to the sky, with floors side by side at heights of their own. */
const basin = (
  origin: Point,
  floors: { floor: number; edges?: unknown; areas?: Areas }[],
) => ({
  tank: {
    origin,
    levels: Object.fromEntries(floors.map(({ floor }, i) => [`l${i}`, floor])),
    spaces: Object.fromEntries(
      floors.map(({ edges = "open", areas = {} }, i) => [
        `basin-${i}`,
        {
          ...ground,
          level: `l${i}`,
          outline: { rect: [2 * i, 0, 2, 4] },
          edges,
          areas,
        },
      ]),
    ),
  },
});

const yard = yardOf([21, 1, 8, 6]);
const deep = yardOf([21, 1, 8, 6], { pool: area([22, 2, 6.5, 4], -0.6) });
const pier = (outline: object, bottom: number, top = 1) => ({
  masses: { pier: { construction: "masonry", outline, bottom, top } },
});
const bank = (base: number | [number, number]) => ({
  walls: {
    bank: {
      path: [
        [23, 4],
        [28, 4],
      ],
      construction: "masonry",
      thickness: 0.4,
      base,
      top: 1.2,
    },
  },
});

/** A room at a height of its own, with masonry over the pool in its floor. */
const pooledRoom = (
  floor: number,
  rise: number,
  edges: unknown,
  masonry: { house?: object; plot?: object },
) =>
  plotOf(yard, {
    buildings: {
      house: {
        origin: [22, 9],
        levels: { floor },
        spaces: {
          room: {
            level: "floor",
            outline: { rect: [0, 0, 6, 4] },
            edges,
            ceiling: "roof",
            surface: "stone",
            areas: { pool: area([2, 0.5, 2.5, 3.5], rise) },
          },
        },
        roofs: { top: { kind: "flat", over: "room", eaves: 3.6 } },
        ...masonry.house,
      },
    },
    plot: masonry.plot ?? {},
  });
const walled = ["open", null, null, null];

/** A free-standing wall on the far edge of a room, which stands on the room's floor. */
const screen = (from: number, to: number) => ({
  walls: {
    screen: {
      path: [
        [from, 4],
        [to, 4],
      ],
      construction: "masonry",
      thickness: 0.2,
      top: 1.2,
    },
  },
});

const inCourt = structuredClone(quadrangle);
Object.assign(inCourt.buildings?.quad?.spaces?.court ?? {}, {
  areas: { pool: area([5, 5, 2, 2], -0.4) },
});

const moated = plotOf(
  yardOf([2, 4, 22, 14], { moat: area([2, 4, 22, 14], -0.8) }),
);

const sunkThrough = plotOf(yardOf([20, 1, 9, 22]), {
  buildings: basin(
    [22, 5],
    [{ floor: 0.8, areas: { sump: area([0.5, 1, 1, 2], -1.2) } }],
  ),
});

const cases: Record<string, BuildingFile> = {
  "a pool under a wall that stands on the edge of a sunken room": pooledRoom(
    -0.5,
    -0.3,
    walled,
    { house: screen(0, 6) },
  ),
  "a pool under part of a wall that stands on the edge of a sunken room":
    pooledRoom(-0.5, -1.2, walled, { house: screen(1.5, 5) }),
  "a pool in a raised floor, under a wall that stands on the room's edge":
    pooledRoom(0.35, -0.6, walled, { house: screen(1.5, 5) }),
  "a pool in a floor that rests on the ground, under a wall that stands on the room's edge":
    pooledRoom(0.2, -0.3, walled, { house: screen(1.5, 5) }),
  "a pool that ends in the slab of a raised floor, beside the room's wall":
    pooledRoom(0.8, -0.2, walled, {}),
  "a pool that hangs below the slab of a raised floor, beside the room's wall":
    pooledRoom(0.8, -0.6, walled, {}),
  "a raised bed at the open edge of a raised floor": pooledRoom(
    0.35,
    0.4,
    [null, null, "open", null],
    {},
  ),
  "a pool at the edge between two raised decks": plotOf(
    yardOf([20, 1, 9, 22]),
    {
      buildings: basin(
        [22, 5],
        [
          { floor: 0.8, areas: { sump: area([0.5, 1, 1.5, 2], -1.2) } },
          { floor: 0.8 },
        ],
      ),
    },
  ),
  "a pier whose side is in the plane of a raised bed's side": plotOf(
    yardOf([21, 1, 8, 6], { bed: area([22, 2, 6.5, 4], 0.4) }),
    { plot: pier({ rect: [22, 3, 1, 1.5] }, -0.2, 0.3) },
  ),
  "a pool at the edge of its yard": plotOf(
    yardOf([21, 1, 8, 6], { pool: area([21, 1, 4, 3], -0.6) }),
  ),
  "a pool at a corner of the plot": plotOf(
    yardOf([21, 0, 9, 6], { pool: area([26, 0, 4, 3], -0.6) }),
  ),
  "a round pool that fills its yard": plotOf({
    ...ground,
    outline: { circle: [25, 4, 2] },
    areas: { pool: area({ circle: [25, 4, 2] }, -0.6) },
  }),
  "a raised bed at the edge of the plot and of its yard": plotOf(
    yardOf([21, 0, 9, 6], { bed: area([26, 0, 4, 6], 0.4) }),
  ),
  "a pool deeper than the foot of the wall over it": plotOf(
    yardOf([18, 8, 8, 6], { pool: area([18, 9, 5, 3], -2) }),
  ),
  "a moat round a building": moated,
  "a pool in a court": inCourt,
  "a pool and a bank in yards side by side": plotOf(
    yardOf([21, 1, 4, 6], { pool: area([23, 2, 2, 3], -0.6) }),
    {
      spaces: {
        other: yardOf([25, 1, 5, 6], { bank: area([25, 3, 5, 3], 0.3) }),
      },
    },
  ),
  "a wall that stands in a pool": plotOf(deep, { plot: bank(0) }),
  "a round mass that stands in a pool": plotOf(deep, {
    plot: pier({ circle: [25, 4, 0.8] }, 0),
  }),
  "a mass that a raised bed covers in part": plotOf(
    yardOf([21, 1, 8, 6], { bed: area([22, 2, 3, 4], 0.2) }),
    { plot: pier({ rect: [24, 3, 2, 1] }, -1, 0) },
  ),
  "a mass that stands in a pool away from the wall beside it": plotOf(
    yardOf([19, 1, 11, 22], { pool: area([19, 1, 9, 22], -0.6) }),
    { plot: pier({ rect: [23.2, 8, 1.8, 6] }, 0) },
  ),
  "a wall across the edge of a pool at the edge of the plot": plotOf(
    yardOf([21, 0, 3.5, 8], { pool: area([22, 0, 2.5, 8], -0.6) }),
    {
      plot: {
        walls: {
          bank: {
            ...bank(0).walls.bank,
            path: [
              [23, 4],
              [26, 7],
            ],
          },
        },
      },
    },
  ),
  "a sunken arcaded room": plotOf(yardOf([20, 1, 9, 22]), {
    buildings: loggia(-0.5, bays("arcade")),
  }),
  "a sunken colonnaded room against a room without a floor of its own": plotOf(
    yardOf([20.2, 1, 8, 6]),
    {
      buildings: loggia(-0.5, null, null, {
        origin: [20, 8.5],
        spaces: {
          loggia: {
            ...ground,
            level: "floor",
            outline: { rect: [0, 0, 4, 5] },
            edges: [null, null, null, bays("colonnade")],
            ceiling: "roof",
          },
        },
      }),
    },
  ),
  "a sunken room with colonnades": plotOf(yardOf([20, 1, 9, 22]), {
    buildings: loggia(-0.2, bays("colonnade")),
  }),
  "a sunken room with an opening in its wall": plotOf(yardOf([20, 1, 9, 22]), {
    buildings: loggia(-0.5, null, "open", {
      openings: {
        way: { on: "loggia", edge: 0, at: 3, width: 1.5, height: 2 },
      },
    }),
  }),
  "a sunken arcaded room in a pool": plotOf(
    yardOf([20, 1, 9, 22], { pool: area([20, 1, 9, 14], -0.4) }),
    { buildings: loggia(-0.5, bays("arcade")) },
  ),
  "a sunken basin with a mass across its edge": plotOf(
    yardOf([19, 1, 11, 22]),
    {
      buildings: basin([23, 9], [{ floor: -0.2 }]),
      plot: pier({ rect: [22.5, 10, 1, 1] }, -0.2),
    },
  ),
  "a flat bridge over a pool": plotOf(
    yardOf([20, 1, 9, 22], { pool: area([20, 6, 9, 4], -0.9) }),
    { buildings: basin([23, 6], [{ floor: 0 }]) },
  ),
  "a sunken arcaded room beside a higher one": plotOf(yardOf([20, 1, 9, 22]), {
    buildings: pair([
      { floor: -1, edges: [bays("arcade"), "open", null, null] },
      { floor: 0, edges: [null, null, null, "open"] },
    ]),
  }),
  "a wall that holds the ground beside a sunken room, under a floor's slab":
    plotOf(yardOf([20, 1, 9, 22]), {
      buildings: pair([
        { floor: 0.2, edges: [null, "open", "open", "open"] },
        { floor: -0.8, edges: [low, null, null, null] },
      ]),
    }),
  "a sunken room beside a higher one, with a wall that ends between them":
    plotOf(yardOf([20, 1, 9, 6]), {
      buildings: pair([
        { floor: -0.5, edges: ["open", "open", "open", null] },
        { floor: -0.4, edges: [null, null, null, null] },
      ]),
    }),
  "a pool deeper than the foot of an arcade": plotOf(yardOf([20, 1, 9, 22]), {
    buildings: loggiaWith(-0.6, bays("arcade")),
  }),
  "a pool deeper than the foot of a wall with an opening": plotOf(
    yardOf([20, 1, 9, 22]),
    { buildings: loggiaWith(-0.6, null, { openings: { way } }) },
  ),
  "a raised bed across the bays of an arcade": plotOf(yardOf([20, 1, 9, 22]), {
    buildings: loggiaWith(0.4, bays("arcade")),
  }),
  "a sunken room with colonnades that meet at a round column": plotOf(
    yardOf([20, 1, 9, 22]),
    {
      buildings: (() => {
        const { house } = loggia(-0.8, columns);
        Object.assign(house.spaces.loggia, {
          edges: [columns, columns, null, null],
        });
        return { house };
      })(),
    },
  ),
  "a pool sunk through a raised deck into the ground": sunkThrough,
  "an area sunk in the floor of a cellar": plotOf(yardOf([20, 1, 9, 6]), {
    buildings: {
      vault: {
        origin: [22, 9],
        levels: { cellar: -3 },
        spaces: {
          cellar: {
            level: "cellar",
            outline: { rect: [0, 0, 5, 5] },
            edges: { ...low, top: -0.5 },
            ceiling: { kind: "flat", top: -0.5 },
            areas: { sump: area([1, 1, 2, 2], -0.3) },
          },
        },
      },
    },
  }),
  "a round pool sunk through a raised deck that the edge of a yard crosses":
    plotOf(yardOf([20, 8.5, 9, 6]), {
      buildings: (() => {
        const { house } = loggia(0.35, "open");
        const thick = { wall: { construction: "masonry", thickness: 0.6 } };
        Object.assign(house.spaces.loggia, {
          edges: ["open", null, thick, { ...thick, top: 0.6 }],
          areas: { sump: area({ circle: [2, 2, 2] }, -1.2) },
        });
        Object.assign(house, { origin: [28, 9], rotation: 180 });
        return { house };
      })(),
    }),
  "a low terrace over the edge of a pool": plotOf(deep, {
    buildings: basin([24, 5], [{ floor: 0.1 }]),
  }),
  "a sunken basin with open edges": plotOf(yard, {
    buildings: basin([23, 10], [{ floor: -1 }]),
  }),
  "a sunken basin at the edge of the plot": plotOf(yard, {
    buildings: basin([28, 10], [{ floor: -1, edges: [low, "open", low, low] }]),
  }),
  "a deeper pool in a sunken basin": plotOf(yard, {
    buildings: basin(
      [23, 10],
      [{ floor: -0.5, areas: { pool: area([0, 1, 2, 2], -0.7) } }],
    ),
  }),
  "a pool in a terrace above the ground": plotOf(yard, {
    buildings: basin(
      [23, 10],
      [{ floor: 0.2, areas: { pool: area([0, 0, 2, 3], -0.6) } }],
    ),
  }),
  "a mass over a pool in a room": pooledRoom(0, -0.6, "open", {
    house: pier({ rect: [2.5, 1.5, 1, 1] }, 0),
  }),
  "a mass that ends within the slab over a pool in a room": pooledRoom(
    0,
    -0.6,
    "open",
    {
      house: {
        masses: {
          pier: {
            ...pier({ rect: [2.5, 1.5, 1, 1] }, -0.1).masses.pier,
            mode: "additive",
          },
        },
      },
    },
  ),
  "a wall over a pool in a room": pooledRoom(0, -0.6, "open", {
    house: {
      walls: {
        screen: {
          path: [
            [2.5, 1.5],
            [4, 3],
          ],
          construction: "masonry",
          thickness: 0.3,
          top: 1,
        },
      },
    },
  }),
  "a mass against the wall of a room, over a pool": pooledRoom(
    0,
    -0.6,
    walled,
    { house: pier({ rect: [2.5, 3, 1, 1] }, 0) },
  ),
  "a mass across the open edge of a sunken room, over a pool": pooledRoom(
    -1,
    -0.2,
    "open",
    { plot: pier({ rect: [24.5, 12, 1, 1.5] }, -1, 0.5) },
  ),
  "a mass of the plot against the wall of a room, over a shallow pool":
    pooledRoom(0, -0.2, walled, {
      plot: pier({ rect: [24.5, 12, 1, 1.5] }, 0),
    }),
  "basins side by side at different depths": plotOf(yard, {
    buildings: basin(
      [23, 10],
      [{ floor: 0.2 }, { floor: -1, edges: [low, "open", "open", "open"] }],
    ),
  }),
};

test("a sunken basin has a side under the wall of a raised floor beside it", () => {
  const model = modelOf(
    plotOf(yard, {
      buildings: basin(
        [23, 10],
        [{ floor: -0.4 }, { floor: 0.4, edges: ["open", low, low, "open"] }],
      ),
    }),
  );
  const { near, mid } = buildExteriors(model, plain);
  for (const drawing of [near, mid])
    expect(slantedLeaks(model, drawing, 2000)).toEqual([]);
});

test("the side under a wall in a pool follows the slope of its foot", () => {
  const model = modelOf(plotOf(deep, { plot: bank([0, -1]) }));
  const pair = buildExteriors(model, plain);
  expect(slantedLeaks(model, pair.near)).toEqual([]);
  expect(slantedLeaks(model, pair.mid)).toEqual([]);
  expect(overlaps(pair)).toEqual([[], []]);
});

test.each([
  ["round", { head: "round" }],
  ["pointed", { head: "pointed", rise: 1.2 }],
  ["segmental", { head: "segmental", rise: 0.3 }],
  ["circular", { head: "circle", height: 1.5 }],
  [
    "splayed",
    { head: "round", face: "inside", back: { width: 1.9, height: 2.05 } },
  ],
] as const)("the earth closes a %s opening up to its crown", (_, shape) => {
  const opening = { ...way, at: 3, ...shape };
  const file = plotOf(yardOf([20, 1, 9, 22]), {
    buildings: loggia(-2.1, null, "open", { openings: { way: opening } }),
  });
  const model = modelOf(file);
  const pair = buildExteriors(model, plain);
  // Look through the opening from the room, 10 mm below the crown on the room side.
  for (const drawing of [pair.near, pair.mid]) {
    const hit = caster(drawing)(
      [25, 5.6, -2.1 + opening.height - 0.01],
      [0, -1, 0],
    );
    expect(hit?.piece.part).toBe("riser");
    expect(hit?.distance).toBeCloseTo(0.8, 5);
  }
  expect(overlaps(pair)).toEqual([[], []]);
  expect(openings(model)).toEqual([]);
});

test("the earth meets an arch where its crown touches the wall top", () => {
  const opening = { ...way, at: 3, head: "round" };
  const model = modelOf(
    plotOf(yardOf([20, 1, 9, 22]), {
      buildings: loggia(-2.5, { ...low, top: -0.5 }, "open", {
        openings: { way: opening },
      }),
    }),
  );
  const { near, mid } = buildExteriors(model, plain);
  for (const drawing of [near, mid])
    expect(
      caster(drawing)([25, 5.6, -0.501], [0, -1, 0])?.distance,
    ).toBeCloseTo(0.8, 5);
});

test("the earth meets a circular opening tangent to the foot of the wall", () => {
  const opening = { ...way, at: 3, head: "circle", height: 1.5 };
  const model = modelOf(
    plotOf(yardOf([20, 1, 9, 22]), {
      buildings: loggia(-2.5, { wall: low.wall, base: -2.5 }, "open", {
        openings: { way: opening },
      }),
    }),
  );
  expect(openings(model)).toEqual([]);
});

test.each([-2.5, -2.17])(
  "the earth follows the arches of an arcade with its floor at %s m",
  (floor) => {
    const model = modelOf(
      plotOf(yardOf([20, 1, 9, 22]), {
        buildings: loggia(floor, bays("arcade"), "open"),
      }),
    );
    const pair = buildExteriors(model, plain);
    // Start behind the dressing, just below the first crown or the ground, whichever is lower.
    const z = Math.min(floor + 2.4, 0) - 0.01;
    for (const drawing of [pair.near, pair.mid]) {
      const hit = caster(drawing)([23.475, 4.81, z], [0, -1, 0]);
      expect(hit?.piece.part).toBe("riser");
      expect(hit?.distance).toBeCloseTo(0.01, 5);
    }
    expect(overlaps(pair)).toEqual([[], []]);
    expect(openings(model)).toEqual([]);
  },
);

test("a side has the surface of the floor above it, or below masonry that of its yard", () => {
  const { near } = buildExteriors(modelOf(moated), plain);
  /** The materials of the sides that stand along the front of the range, at a given y. */
  const at = (y: number) =>
    new Set(
      trianglesOf(near.buffers, near.pieces)
        .filter(
          ({ corners, piece }) =>
            piece.part === "area" &&
            corners.every((corner) => Math.abs(corner[1] - y) < 1e-4),
        )
        .map(({ piece }) => piece.material),
    );
  // The passage has no floor of its own, so the grass of the plot runs through it.
  expect(at(8)).toEqual(new Set(["grass"]));
  expect(at(7.8)).toEqual(new Set(["paving"]));
});

test("a side below a building's floor has the surface of the yard it faces", () => {
  const file = structuredClone(cases["a flat bridge over a pool"]);
  Object.assign(file?.buildings?.tank?.spaces?.["basin-0"] ?? {}, {
    surface: "timber",
  });
  const { near } = buildExteriors(modelOf(file as BuildingFile), plain);
  const under = trianglesOf(near.buffers, near.pieces).filter(
    ({ corners, piece }) =>
      piece.feature === "pool" && corners.every(([x]) => x === 23),
  );
  expect(new Set(under.map(({ piece }) => piece.material))).toEqual(
    new Set(["paving"]),
  );
});

test("the slab edge reaches the end of the lower room's wall", () => {
  const buildings = pair([
    { floor: 0.8, edges: ["open", "open", null, null] },
    { floor: -0.4, edges: ["open", null, null, null] },
  ]);
  const file = plotOf(yard, { buildings });
  expect(checkBuilding(JSON.stringify(file))).toEqual([]);
  const model = modelOf(file);
  const drawings = buildExteriors(model, plain);
  expect(overlaps(drawings)).toEqual([[], []]);
  for (const drawing of [
    build(model, plain, "full"),
    drawings.near,
    drawings.mid,
  ]) {
    const cast = caster(drawing);
    // Half of the 400 mm wall carries the slab. The other half is a ledge.
    for (const z of [0.51, 0.65, 0.79]) {
      const hit = cast([24.9, 8.8, z], [0, 1, 0]);
      expect(hit?.distance).toBeCloseTo(0.2, 5);
      expect(hit?.piece.part).toBe("slab");
      expect(hit?.normal[1]).toBeLessThan(0);
      expect(
        cast([25.1, 8.8, z], [0, 1, 0])?.distance ?? Infinity,
      ).toBeGreaterThan(0.2);
    }
    expect(cast([24.9, 8.8, 0.49], [0, 1, 0])?.piece.part).toBe("wall");
  }
});

test.each([
  [0.8, 0.6],
  [0.5, 0.45],
] as const)(
  "the sides of a pier meet the underside of a deck at %p m",
  (floor, top) => {
    const buildings = basin([22, 5], [{ floor }]);
    Object.assign(buildings.tank, pier({ rect: [0.5, 0, 1, 4] }, -1, top));
    const file = plotOf(yard, { buildings });
    expect(checkBuilding(JSON.stringify(file))).toEqual([]);
    const model = modelOf(file);
    const drawings = buildExteriors(model, plain);
    expect(overlaps(drawings)).toEqual([[], []]);
    const underside = floor - 0.3;
    for (const drawing of [
      build(model, plain, "full"),
      drawings.near,
      drawings.mid,
    ]) {
      const cast = caster(drawing);
      for (const d of [1, -1]) {
        for (const y of [6, 8]) {
          const side = (z: number) => cast([23 - 0.7 * d, y, z], [d, 0, 0]);
          const hit = side(underside - 0.01);
          expect(hit?.distance).toBeCloseTo(0.2, 5);
          expect(hit?.piece.part).toBe("mass");
          expect((hit?.normal[0] ?? 0) * d).toBeLessThan(0);
          // Inside the slab there is no face between the pier and the deck.
          expect(side(underside + 0.01)?.distance ?? Infinity).toBeGreaterThan(
            0.21,
          );
        }
      }
    }
    expect(openings(model)).toEqual([]);
  },
);

test.each([0, 0.5])(
  "the edge of a deck closes above a pier projecting %p m",
  (overhang) => {
    const buildings = basin([22, 5], [{ floor: 0.8 }]);
    Object.assign(
      buildings.tank,
      pier({ rect: [0.5, -overhang, 1, 4 + 2 * overhang] }, -1, 0.5),
    );
    const file = plotOf(yard, { buildings });
    expect(checkBuilding(JSON.stringify(file))).toEqual([]);
    const model = modelOf(file);
    const drawings = buildExteriors(model, plain);
    expect(overlaps(drawings)).toEqual([[], []]);
    for (const drawing of [
      build(model, plain, "full"),
      drawings.near,
      drawings.mid,
    ]) {
      const cast = caster(drawing);
      for (const direction of [-1, 1]) {
        const hit = cast([23, 7 - 2.2 * direction, 0.65], [0, direction, 0]);
        expect(hit?.distance).toBeCloseTo(0.2, 5);
        expect(hit?.piece.part).toBe("slab");
      }
      expect(
        cast([23, 7, 0.6], [0, 0, -1])?.distance ?? Infinity,
      ).toBeGreaterThan(0.1 + 1e-5);
    }
    expect(openings(model)).toEqual([]);
  },
);

test("a slab resting in the ground over a pier has no buried edge", () => {
  const buildings = basin([22, 5], [{ floor: 0.2 }]);
  Object.assign(buildings.tank, pier({ rect: [0.5, 0, 1, 4] }, -1, -0.1));
  const file = plotOf(yard, { buildings });
  expect(checkBuilding(JSON.stringify(file))).toEqual([]);
  const model = modelOf(file);
  const full = build(model, plain, "full");
  const cast = caster(full);
  expect(
    cast([23, 4.8, -0.05], [0, 1, 0])?.distance ?? Infinity,
  ).toBeGreaterThan(0.21);
  expect(cast([23, 4.8, 0.05], [0, 1, 0])?.piece.part).toBe("riser");
  expect(openings(model)).toEqual([]);
});

test.each([0.6, 0.7])(
  "a step %p m high covers only the foot of the slab edge",
  (top) => {
    const buildings = basin([22, 5], [{ floor: 0.8 }]);
    Object.assign(buildings.tank, {
      masses: {
        ...pier({ rect: [0.5, -0.5, 1, 5] }, -1, 0.5).masses,
        step: {
          construction: "masonry",
          outline: { rect: [0.5, -0.5, 1, 0.5] },
          bottom: 0.5,
          top,
        },
      },
    });
    const file = plotOf(yard, { buildings });
    expect(checkBuilding(JSON.stringify(file))).toEqual([]);
    const model = modelOf(file);
    const { near, mid } = buildExteriors(model, plain);
    for (const drawing of [build(model, plain, "full"), near, mid]) {
      const cast = caster(drawing);
      const at = (z: number) =>
        cast([23, 4.8, z], [0, 1, 0])?.distance ?? Infinity;
      expect(at(top - 0.01)).toBeGreaterThan(0.21);
      expect(at(top + 0.01)).toBeCloseTo(0.2, 5);
    }
  },
);

test.each([0.2, 0.4, 0.7])(
  "the edge over a pier meets the local underside of the next deck with a distant pier at %p m",
  (top) => {
    const buildings = basin([22, 5], [{ floor: 0.8 }, { floor: 0.8 }]);
    Object.assign(buildings.tank, {
      masses: {
        ...pier({ rect: [1, 1, 1, 2] }, -1, 0.3).masses,
        other: {
          construction: "masonry",
          outline: { rect: [3, 1, 0.5, 2] },
          bottom: -1,
          top,
        },
      },
    });
    const file = plotOf(yard, { buildings });
    expect(checkBuilding(JSON.stringify(file))).toEqual([]);
    const model = modelOf(file);
    const { near, mid } = buildExteriors(model, plain);
    for (const drawing of [build(model, plain, "full"), near, mid]) {
      const cast = caster(drawing);
      const at = (z: number) =>
        cast([24.2, 7, z], [-1, 0, 0])?.distance ?? Infinity;
      // Beside the joint, the second slab rests on no pier and is 0.3 m thick.
      expect(at(0.49)).toBeCloseTo(0.2, 5);
      expect(at(0.51)).toBeGreaterThan(0.21);
    }
  },
);

test("the slab edge follows a sloping wall on the pier", () => {
  const buildings = basin([22, 5], [{ floor: 0.8 }]);
  Object.assign(buildings.tank, pier({ rect: [0.5, -0.5, 1, 5] }, -1, 0.5), {
    walls: {
      step: {
        path: [
          [0.5, -0.2],
          [1.5, -0.2],
        ],
        construction: "masonry",
        thickness: 0.4,
        base: 0.5,
        top: [0.55, 0.75],
      },
    },
  });
  const file = plotOf(yard, { buildings });
  expect(checkBuilding(JSON.stringify(file))).toEqual([]);
  const model = modelOf(file);
  const { near, mid } = buildExteriors(model, plain);
  for (const drawing of [build(model, plain, "full"), near, mid]) {
    const cast = caster(drawing);
    for (const u of [0.25, 0.75]) {
      const height = 0.55 + 0.2 * u;
      const at = (z: number) =>
        cast([22.5 + u, 4.8, z], [0, 1, 0])?.distance ?? Infinity;
      expect(at(height + 0.025)).toBeCloseTo(0.2, 5);
      expect(at(height - 0.025)).toBeGreaterThan(0.21);
    }
  }
  expect(openings(model)).toEqual([]);
});

test.each([
  ["over a pier", pier({ rect: [0.5, 0, 1, 4] }, -1, 0.5), 0.5, {}],
  ["over open air", {}, 0.5, {}],
  [
    "around a step",
    {},
    1,
    { step: { outline: { rect: [1.1, 0, 0.3, 0.5] }, rise: 0 } },
  ],
] as const)(
  "the deck edge follows a shallow recess %s",
  (_, support, width, steps) => {
    const areas = { sump: area([0.5, 0, width, 1], -0.1), ...steps };
    const buildings = basin([22, 5], [{ floor: 0.8, areas }]);
    Object.assign(buildings.tank, support);
    const file = plotOf(yard, { buildings });
    expect(checkBuilding(JSON.stringify(file))).toEqual([]);
    const model = modelOf(file);
    const { near, mid } = buildExteriors(model, plain);
    for (const drawing of [build(model, plain, "full"), near, mid]) {
      const cast = caster(drawing);
      const at = (x: number, z: number) =>
        cast([x, 4.8, z], [0, 1, 0])?.distance ?? Infinity;
      expect(at(22.75, 0.65)).toBeCloseTo(0.2, 5);
      expect(at(22.75, 0.75)).toBeCloseTo(1.2, 5);
      expect(at(23.25, 0.75)).toBeCloseTo(0.2, 5);
    }
    expect(openings(model)).toEqual([]);
  },
);

test("the edge of a slab that masonry holds clear of the ground is made once", () => {
  const buildings = basin([22, 5], [{ floor: 0.4 }]);
  Object.assign(buildings.tank, {
    masses: {
      pier: {
        construction: "masonry",
        outline: { rect: [0.5, 1, 1, 2] },
        bottom: -1,
        top: 0,
      },
    },
  });
  const model = modelOf(plotOf(yard, { buildings }));
  expect(overlaps(buildExteriors(model, plain))).toEqual([[], []]);
});

test("a riser stands for the edge of a slab that is clear of the ground", () => {
  const buildings = basin([22, 5], [{ floor: 0.4 }, { floor: -0.3 }]);
  const model = modelOf(plotOf(yard, { buildings }));
  expect(overlaps(buildExteriors(model, plain))).toEqual([[], []]);
});

test("a riser along a curved open edge is the only face there", () => {
  const { house } = pair([
    { floor: 0.8, edges: [null, "open", null, null] },
    { floor: -0.5, edges: [null, null, null, "open"] },
  ]);
  const outlines = [
    [
      [0, 0],
      [3, 0, 1],
      [3, 4],
      [0, 4],
    ],
    [
      [3, 0],
      [6, 0],
      [6, 4],
      [3, 4, -1],
    ],
  ];
  Object.values(house.spaces).forEach((space, i) => {
    Object.assign(space, { outline: { points: outlines[i] } });
  });
  const file = plotOf(yardOf([20, 1, 9, 22]), { buildings: { house } });
  const { pieces } = build(modelOf(file), plain, "full");
  const risers = pieces.filter(({ part }) => part === "riser");
  expect(new Set(risers.map(({ feature }) => feature))).toEqual(
    new Set(["room-0"]),
  );
});

test("a raised deck over a smaller cellar has no risers beneath it", () => {
  const { cellar } = hatch(2).vault.spaces;
  const { tank } = basin([25, 10], [{ floor: 0.8 }]);
  Object.assign(tank.levels, { cellar: -3 });
  Object.assign(tank.spaces, {
    cellar: { ...cellar, outline: { rect: [0.5, 1, 1, 2] } },
  });
  const file = plotOf(yard, { buildings: { tank } });
  const { pieces } = build(modelOf(file), plain, "full");
  expect(pieces.filter(({ part }) => part === "riser")).toEqual([]);
});

/** A raised deck with a pool sunk through its slab, over a cellar smaller than the deck. */
const overCellar = (floor: number, sump: object, more: object = {}) => {
  const { cellar } = hatch(2).vault.spaces;
  const { tank } = basin([22, 9], [{ floor, areas: { sump } }]);
  Object.assign(tank.levels, { cellar: -4 });
  Object.assign(tank.spaces["basin-0"] as object, {
    outline: { rect: [0, 0, 6, 4] },
  });
  Object.assign(tank.spaces, {
    cellar: {
      ...cellar,
      outline: { rect: [1, 1, 1.5, 2] },
      edges: { ...low, top: -1.5 },
      ceiling: { kind: "flat", top: -1.5 },
    },
  });
  return plotOf(yardOf([20, 1, 9, 22]), {
    buildings: { tank: { ...tank, ...more } },
  });
};

/** The total area of the faces of slabs that `keep` accepts, by their corners and normal. */
const slabArea = (
  file: BuildingFile,
  keep: (corners: readonly Vec3[], normal: Vec3) => boolean,
) => {
  const { buffers, pieces } = build(modelOf(file), plain, "full");
  return trianglesOf(buffers, pieces)
    .filter(({ piece }) => piece.part === "slab")
    .map(({ corners: [a, b, c] }) => {
      const n = cross(sub(b, a), sub(c, a));
      const size = Math.hypot(...n);
      return {
        corners: [a, b, c],
        normal: n.map((v) => v / size) as Vec3,
        size,
      };
    })
    .filter(({ corners, normal }) => keep(corners, normal))
    .reduce((total, { size }) => total + size / 2, 0);
};

test("a raised deck keeps its underside and edges where a pool is sunk through it, over a smaller cellar", () => {
  const file = overCellar(0.8, area([3.2, 0.2, 2, 2], -1.2));
  expect(slabArea(file, (_, [, , z]) => z < -0.9)).toBeGreaterThan(15);
  const onEdge = (corners: readonly Vec3[]) =>
    corners.every(([, y]) => Math.abs(y - 9) < 1e-6);
  expect(slabArea(file, onEdge)).toBeGreaterThan(1.5);
});

test("a mass over a pool and the edge of a cellar has no side of a slab in the water beneath it", () => {
  const file = overCellar(0.2, area([0.5, 0, 5, 1.5], -1.2), {
    masses: {
      pier: {
        construction: "masonry",
        outline: { rect: [2.2, 0.6, 0.8, 0.8] },
        bottom: -0.2,
        top: 1.2,
      },
    },
  });
  const inWater = (corners: readonly Vec3[], [, , z]: Vec3) =>
    Math.abs(z) < 0.1 &&
    corners.every(
      ([x, y, z]) => x > 22.6 && x < 27.4 && y > 9.1 && y < 10.45 && z < 0.2,
    );
  expect(slabArea(file, inWater)).toBeCloseTo(0, 6);
});

test("a face at the end of a colonnade on the edge of a yard is made once", () => {
  const { house } = loggia(-0.5, columns);
  Object.assign(house.spaces.loggia, {
    edges: ["open", "open", null, columns],
  });
  const file = plotOf(yardOf([22, 4, 7, 8]), { buildings: { house } });
  expect(overlaps(buildExteriors(modelOf(file), plain))).toEqual([[], []]);
});

describe("a sunken arcade beside a pool, between a low wall and a thinner one", () => {
  const { arcade } = bays("arcade");
  const { house } = pair([
    {
      floor: -0.5,
      edges: [
        { arcade: { ...arcade, support: { kind: "pier", ...square(0.3) } } },
        "open",
        null,
        low,
      ],
    },
    {
      floor: -0.5,
      edges: [
        { wall: { construction: "masonry", thickness: 0.2 } },
        null,
        null,
        null,
      ],
    },
  ]);
  // The mass hides the middle of the arcade's side at the low wall.
  const { pier: stub } = pier({ rect: [0, -0.1, 0.5, 0.2] }, -0.5, 0.4).masses;
  const masses = { stub: { ...stub, mode: "additive" } };
  const besidePool = (spaces: object) =>
    modelOf(
      plotOf(yardOf([21, 1, 8, 8], { pool: area([21, 5, 8, 4], -0.7) }), {
        spaces,
        buildings: { house: { ...house, masses } },
      }),
    );
  const hidden = (model: BuildingModel) =>
    misplacedReveals(model).filter((found) => found.includes("hidden"));

  test("is closed, with each face made once where it shows", () => {
    const model = besidePool({});
    expect(openings(model)).toEqual([]);
    expect(misplacedReveals(model)).toEqual([]);
    expect(overlaps(buildExteriors(model, plain))).toEqual([[], []]);
  });

  test("has a side less both the wall's face in its plane and a mass that hides it", () => {
    // The face of the low wall shows in the arcade where a yard ends on the arcade's line.
    const model = besidePool({ court: yardOf([21, 9, 8, 8]) });
    expect(hidden(model)).toEqual([]);
    expect(overlaps(buildExteriors(model, plain))).toEqual([[], []]);
  });
});

const besideBed = plotOf(
  yardOf([1, 16, 28, 7], {
    bed: { outline: { circle: [6, 19.5, 3] }, surface: "grass", rise: 0.1 },
    pool: area([18, 19, 0.2, 0.2], -0.2),
  }),
);

// The pool lies between the fine and coarse chords of a mass 5 m above it.
const underMass = plotOf(
  yardOf([1, 16, 28, 7], {
    pool: area([8.903, 20.069, 0.02, 0.02], -0.2),
  }),
  {
    plot: {
      masses: {
        over: {
          outline: { circle: [6, 19.5, 3] },
          construction: "masonry",
          bottom: 5,
          top: 6,
          mode: "additive",
        },
      },
    },
  },
);

test.each([
  ["beside a round bed", besideBed],
  ["under a round mass", underMass],
] as const)("the coverage check detects a missing pool %s", (_, file) => {
  expect(checkBuilding(JSON.stringify(file))).toEqual([]);
  const model = modelOf(file);
  const site = siteOf(model);
  const coverage = coverageOf(site, new Set());
  const { near, mid } = buildExteriors(model, plain);
  for (const drawing of [near, mid]) {
    const ground = drawnGround(site.context, drawing, new Set());
    expect(coverageFaults(site.context, coverage, ground, drawing)).toEqual([]);
    const missing = {
      ...drawing,
      pieces: drawing.pieces.filter((p) => p.feature !== "pool"),
    };
    const faults = coverageFaults(
      site.context,
      coverage,
      drawnGround(site.context, missing, new Set()),
      missing,
    );
    expect(faults).toContainEqual(expect.stringContaining("missing water"));
  }
});

test("a wall clipping a round deck leaves the water beside it in the coverage", () => {
  const pool = {
    ...yardOf([1.5, 15.5, 7, 8], {
      deck: { outline: { circle: [5, 19, 3.5] }, rise: 0.4, surface: "timber" },
    }),
    surface: "water",
  };
  const file = plotOf(pool, {
    plot: {
      walls: {
        bank: {
          path: [
            [5, 22.5],
            [14, 22.5],
          ],
          construction: "masonry",
          thickness: 0.4,
          top: 1.2,
          base: -1,
        },
      },
    },
  });
  expect(checkBuilding(JSON.stringify(file))).toEqual([]);
  const model = modelOf(file);
  const site = siteOf(model);
  const coverage = coverageOf(site, new Set());
  for (const drawing of Object.values(buildExteriors(model, plain))) {
    const ground = drawnGround(site.context, drawing, new Set());
    expect(coverageFaults(site.context, coverage, ground, drawing)).toEqual([]);
    const water = ground.filter((f) => f.layer === "water");
    const stray = {
      feature: "yard",
      layer: "water" as const,
      points: [
        [-1, 1, 0],
        [-0.5, 1, 0],
        [-1, 1.0002, 0],
      ] as [Vec3, Vec3, Vec3],
    };
    expect(
      coverageFaults(site.context, coverage, [...ground, stray], drawing),
    ).toContainEqual(expect.stringContaining("is not in the coverage"));
    expect(
      coverageFaults(site.context, coverage, [...ground, ...water], drawing),
    ).toContainEqual(expect.stringContaining("overlapping ground"));
    const raised = structuredClone(ground);
    for (const face of raised)
      if (face.layer === "water") face.points[2][2] += 0.1;
    expect(
      coverageFaults(site.context, coverage, raised, drawing),
    ).toContainEqual(expect.stringContaining("is not in the coverage"));
  }
});

test("a pool sunk through a raised deck is in the coverage, and the ground is not over it", () => {
  const model = modelOf(sunkThrough);
  const coverage = coverageOf(siteOf(model), new Set());
  expect(coverage.filter(({ layer }) => layer === "water")).toHaveLength(1);
  for (const drawing of Object.values(buildExteriors(model, plain))) {
    const context = contextOf(model, drawing.lod);
    const ground = drawnGround(context, drawing, new Set());
    expect(coverageFaults(context, coverage, ground, drawing)).toEqual([]);
  }
});

test("a wall that stands in a pool under a raised deck is in both drawings", () => {
  const buildings = pair([
    { floor: 0.8, edges: ["open", "open", null, null] },
    { floor: -0.4, edges: ["open", null, null, null] },
  ]);
  const pool = area([21, 5, 8, 6], -0.3);
  const file = plotOf(yardOf([20, 1, 9, 22], { pool }), { buildings });
  for (const drawing of Object.values(buildExteriors(modelOf(file), plain))) {
    const hit = caster(drawing)([24, 10, 0.2], [1, 0, 0]);
    expect(hit?.piece.part).toBe("wall");
    expect(hit?.normal[0]).toBeLessThan(0);
  }
});

const batches = Array.from({ length: 24 }, (_, i) => i);

describe("in random plots", () => {
  /** Exterior drawings of the plots of one batch that are sound and that the exteriors can draw. */
  const drawn = (batch: number) =>
    Array.from({ length: 4 }, (_, i) => 4 * batch + i).flatMap((seed) => {
      const file = randomPlot(seed);
      const faults = checkBuilding(JSON.stringify(file)).filter(
        ({ message }) => message !== "the precinct has no entrance",
      );
      if (faults.length > 0) return [];
      const model = modelOf(file);
      return [{ seed, model, pair: buildExteriors(model, plain) }];
    });

  describe.each(batches)("batch %d", (batch) => {
    let plots: ReturnType<typeof drawn> = [];
    beforeAll(() => {
      plots = drawn(batch);
    });
    afterAll(() => {
      plots = [];
    });

    test("no face lies over another", () => {
      expect(plots.length).toBeGreaterThan(2);
      for (const { seed, pair } of plots)
        expect([seed, overlaps(pair)]).toEqual([seed, [[], []]]);
    });

    test("both drawings agree with the coverage", () => {
      for (const { seed, model, pair } of plots) {
        const site = siteOf(model);
        const coverage = coverageOf(site, new Set());
        for (const drawing of [pair.near, pair.mid]) {
          const ground = drawnGround(site.context, drawing, new Set());
          expect([
            seed,
            drawing.lod,
            coverageFaults(site.context, coverage, ground, drawing),
          ]).toEqual([seed, drawing.lod, []]);
        }
      }
    });

    test("no view passes under the ground", () => {
      expect(plots.length).toBeGreaterThan(2);
      for (const { seed, model, pair } of plots)
        for (const drawing of Object.values(pair))
          expect([seed, slantedLeaks(model, drawing, 300, true)]).toEqual([
            seed,
            [],
          ]);
    });
  });
});

/** A cellar with a shaft up through the ground, at the edge of a yard. */
const hatch = (x: number) => ({
  vault: {
    origin: [22, 9],
    levels: { cellar: -3, up: 0.6 },
    spaces: {
      cellar: {
        level: "cellar",
        outline: { rect: [0, 0, 5, 5] },
        edges: { ...low, top: -0.5 },
        ceiling: { kind: "flat", top: -0.5 },
      },
    },
    shafts: {
      hatch: { outline: { rect: [x, 2, 1, 1] }, from: "cellar", to: "up" },
    },
  },
});

test("a round shaft through a porch leaves the floor in the coverage", () => {
  const { cellar } = hatch(2).vault.spaces;
  const { outline } = cellar;
  const vault = {
    origin: [22, 9],
    levels: { cellar: -3, porch: 0, middle: 3, upper: 6 },
    spaces: {
      cellar,
      porch: {
        level: "porch",
        outline,
        edges: ["open", null, null, null],
        ceiling: { kind: "flat", top: 2.7 },
      },
      middle: { level: "middle", outline, ceiling: { kind: "flat", top: 5.7 } },
      upper: { level: "upper", outline, ceiling: "roof" },
    },
    roofs: { top: { kind: "flat", over: "upper", eaves: 9 } },
    shafts: {
      hatch: {
        outline: { circle: [2.5, 2.5, 0.5] },
        from: "cellar",
        to: "upper",
        kind: "hatch",
      },
    },
  };
  const file = plotOf(yardOf([1, 16, 28, 7]), { buildings: { vault } });
  expect(checkBuilding(JSON.stringify(file))).toEqual([]);
  const model = modelOf(file);
  const site = siteOf(model);
  const coverage = coverageOf(site, new Set());
  for (const drawing of Object.values(buildExteriors(model, plain))) {
    const ground = drawnGround(site.context, drawing, new Set());
    expect(coverageFaults(site.context, coverage, ground, drawing)).toEqual([]);
  }
});

test.each([-0.3, 0.3])(
  "the ground is closed where a shaft stands beside a pool at %d",
  (rise) => {
    const file = plotOf(
      yardOf([25, 1, 4, 22], { pool: area([25, 10, 2, 3], rise) }),
      { buildings: hatch(2) },
    );
    expect(openings(modelOf(file))).toEqual([]);
  },
);

describe("the rest of the building is unchanged by", () => {
  const pooled = yardOf([19, 1, 11, 22], { pool: area([19, 1, 9, 22], -0.6) });
  const withBank = {
    walls: {
      bank: {
        ...bank(0).walls.bank,
        path: [
          [23, 16],
          [26, 19],
        ],
      },
    },
  };
  const terrace = (areas: Areas) =>
    plotOf(yardOf([20, 1, 9, 22]), {
      buildings: basin([22, 5], [{ floor: 1.5, areas }]),
    });
  const added: [string, BuildingFile, BuildingFile, Rect, boolean?][] = [
    [
      "a mass in a pool",
      plotOf(pooled),
      plotOf(pooled, { plot: pier({ rect: [23.2, 8, 1.8, 6] }, 0) }),
      [23.2, 8, 1.8, 6],
    ],
    [
      "a mass that reaches the bottom of a pool",
      plotOf(pooled),
      plotOf(pooled, { plot: pier({ circle: [24, 11, 1] }, -0.6) }),
      [23, 10, 2, 2],
    ],
    [
      "a wall in a pool",
      plotOf(pooled),
      plotOf(pooled, { plot: withBank }),
      [22.8, 15.8, 3.4, 3.4],
    ],
    [
      "a terrace in a pool",
      plotOf(pooled),
      plotOf(pooled, { buildings: basin([23, 15], [{ floor: 0.1 }]) }),
      [23, 15, 2, 4],
    ],
    [
      "a mass across the edge of a sunken basin",
      plotOf(yardOf([19, 1, 11, 22]), {
        buildings: basin([23, 9], [{ floor: -0.2 }]),
      }),
      plotOf(yardOf([19, 1, 11, 22]), {
        buildings: basin([23, 9], [{ floor: -0.2 }]),
        plot: pier({ rect: [22.5, 10, 1, 1] }, -0.2),
      }),
      [22.5, 10, 1, 1],
    ],
    [
      "a second pool",
      plotOf(yardOf([19, 1, 11, 22], { pool: area([19, 1, 9, 9], -0.6) })),
      plotOf(
        yardOf([19, 1, 11, 22], {
          pool: area([19, 1, 9, 9], -0.6),
          other: area([22, 14, 3, 3], -0.4),
        }),
      ),
      [22, 14, 3, 3],
    ],
    [
      "a pool through the slab of a terrace",
      terrace({}),
      terrace({ sump: area([0.5, 1, 1, 2], -0.4) }),
      [22.5, 6, 1, 2],
    ],
    [
      "a shaft through a pool",
      plotOf(pooled, {
        buildings: { vault: { ...hatch(2).vault, shafts: {} } },
      }),
      plotOf(pooled, { buildings: hatch(2) }),
      [24, 11, 1, 1],
      true,
    ],
  ];

  test.each(added)("%s", (_, before, after, place, fullOnly = false) => {
    const [a, b] = [modelOf(before), modelOf(after)];
    const models = (model: BuildingModel) => [
      build(model, plain, "full"),
      ...(fullOnly ? [] : Object.values(buildExteriors(model, plain))),
    ];
    const others = models(b);
    for (const [i, model] of models(a).entries())
      expect(changesOutside(model, others[i] as Model, place)).toEqual([]);
  });
});

/** The edges that no other face meets in the full model, other than those of roofs and fittings. */
function openings(model: BuildingModel) {
  const outdoors =
    /^(area|cut|floor|ground|riser|wall|mass|slab|earth|reveal)$/;
  return shellGaps(build(model, plain, "full"), 1e-4, ({ part }) =>
    outdoors.test(part),
  );
}

describe.each(Object.entries(cases))("the ground round %s", (_, file) => {
  const model = modelOf(file);

  test("has a side wherever a slanted view would pass under it", () => {
    const pair = buildExteriors(model, plain);
    expect(slantedLeaks(model, pair.near)).toEqual([]);
    expect(slantedLeaks(model, pair.mid)).toEqual([]);
    expect(overlaps(pair)).toEqual([[], []]);
  });

  test("is closed in the full model", () => {
    expect(openings(model)).toEqual([]);
  });
});
