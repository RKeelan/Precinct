/** Arcades, open edges and floors where the rooms beside or above them change along an edge. */

import { describe, expect, test } from "bun:test";
import { checkBuilding } from "../check.ts";
import { parseBuilding } from "../format/parse.ts";
import type { Look, Model, SupportPlacement, Vec3 } from "../look.ts";
import plain from "../looks/plain/index.ts";
import { dot } from "../mesh/vec3.ts";
import { resolve } from "../model/resolve.ts";
import type { BuildingModel } from "../model/types.ts";
import { add, type Point, scale } from "../model/vector.ts";
import { inRing } from "./arrangement.ts";
import { buildLayout } from "./build.ts";
import { contextOf, solidAt } from "./context.ts";
import { buildExteriors } from "./exterior.ts";
import { layOutAsFarAsBuilt } from "./index.ts";

import { shellGaps, trianglesOf } from "./test-closure.ts";
import { randomOf } from "./test-coverage.ts";
import { modelOf } from "./test-outdoor.ts";
import { describeOverlaps, overlappingFaces } from "./test-overlaps.ts";
import { misplacedReveals } from "./test-range-checks.ts";
import { at, caster } from "./test-rays.ts";
import { layOut } from "./test-wall-faces.ts";

const wall = { construction: "masonry", thickness: 0.4 };
const flat = (top: number) => ({ kind: "flat", top });

const room = (
  rect: number[],
  ceiling: unknown,
  edges?: unknown[],
  more: object = {},
) => ({
  level: "ground",
  outline: { rect },
  ceiling,
  ...(edges ? { edges } : {}),
  ...more,
});

const arcade = (count: number, height: number, more: object = {}) => ({
  arcade: {
    kind: "arcade",
    pattern: [{ count }],
    support: { kind: "pier", width: 0.5, depth: 0.5 },
    height,
    wall,
    ...more,
  },
});

/** A building 14 m by 6 m, under a flat roof, whose first room has a door. */
function fileOf(spaces: Record<string, object>, eaves = 6.4) {
  return {
    version: 1,
    id: "plot",
    name: "Range",
    title: "Range",
    defaults: { wall, partition: wall, surface: "stone" },
    plot: {
      outline: { rect: [0, 0, 30, 24] },
      frontage: [0],
      surface: "grass",
    },
    buildings: {
      range: {
        origin: [6, 8],
        levels: { ground: 0, upper: 3.2 },
        spaces,
        openings: {
          door: {
            on: Object.keys(spaces)[0],
            edge: 3,
            at: 3,
            width: 1,
            height: 2,
            kind: "door",
            entrance: true,
          },
        },
        roofs: {
          roof: { kind: "flat", outline: { rect: [0, 0, 14, 6] }, eaves },
        },
      },
    },
  };
}

/** The full layout of a building that has no findings. */
function laidOut(spaces: Record<string, object>, eaves?: number) {
  const file = fileOf(spaces, eaves);
  expect(checkBuilding(JSON.stringify(file))).toEqual([]);
  const parsed = parseBuilding(file);
  if (!parsed.ok) throw new Error("the building does not parse");
  return layOut(resolve(parsed.file).building, "full");
}

type Laid = ReturnType<typeof laidOut>;

/** Each support's name, plan position and height. */
const supportsOf = (layout: Laid) =>
  layout.placements
    .filter((p): p is SupportPlacement => p.group === "support")
    .map(({ feature, frame: { origin }, dimensions }) => ({
      feature,
      at: origin.slice(0, 2).map((x) => Math.round(x * 1e3) / 1e3),
      height: dimensions.height ?? 0,
    }));

const overlaps = (layout: Laid) =>
  describeOverlaps(overlappingFaces(buildLayout(layout, plain)));

const bare: Look = {
  interface: 1,
  name: "Bare",
  materials: {
    masonry: { colour: [0.5, 0.5, 0.5] },
    earth: { colour: [0.3, 0.2, 0.1] },
  },
  kinds: {},
};

const gaps = (layout: Laid) => shellGaps(buildLayout(layout, bare));

/** The heights between which each riser stands, and its extent along y. */
const risersOf = (layout: Laid) =>
  trianglesOf(layout.buffers, layout.pieces)
    .filter(({ piece }) => piece.part === "riser")
    .map(({ corners }) => ({
      y: corners.map((c) => c[1]),
      z: corners.map((c) => c[2]),
    }));

const store = room([0, 0, 9, 6], flat(3));

describe("an arcade", () => {
  test("is cut through at each bay where a room stands over part of it", () => {
    const layout = laidOut({
      store,
      porch: room([9, 0, 5, 6], flat(3), [null, arcade(3, 2.4), null, null]),
      over: room([9, 0, 5, 3], flat(6), undefined, {
        level: "upper",
      }),
    });
    const holes = layout.wallFaces.flatMap(({ face }) =>
      face.holes.map((h) => h.feature),
    );
    for (const bay of [0, 1, 2]) expect(holes).toContain(`porch:1:bay-${bay}`);
    // The arcade's outer face is in the plane x = 20.2, and its bays are 2 m wide.
    const face = trianglesOf(layout.buffers, layout.pieces).filter(
      ({ corners }) => corners.every(([x]) => Math.abs(x - 20.2) < 1e-6),
    );
    const solidAt = (y: number, z: number) =>
      face.some(({ corners }) =>
        inRing(
          [y, z],
          corners.map((c) => [c[1], c[2]]),
        ),
      );
    expect([9.03, 11.03, 12.97].map((y) => solidAt(y, 1.03))).toEqual([
      false,
      false,
      false,
    ]);
    expect([9.03, 11.03, 12.97].map((y) => solidAt(y, 2.83))).toEqual([
      true,
      true,
      true,
    ]);
  });

  test("shares the pier at a corner with the arcade it meets", () => {
    const layout = laidOut({
      store,
      porch: room([9, 0, 5, 6], flat(3), [
        arcade(2, 2.4),
        arcade(3, 2.4),
        "open",
        null,
      ]),
    });
    const supports = supportsOf(layout);
    expect(supports.map((s) => s.at)).toEqual([
      [17.5, 8],
      [20, 8],
      [20, 10],
      [20, 12],
      [20, 14],
    ]);
    // The narrower bays spring from higher up, and the shared pier reaches them.
    const [across, corner, along] = supports.map((s) => s.height) as [
      number,
      number,
      number,
    ];
    expect(along).toBeGreaterThan(across + 0.1);
    expect(corner).toBeCloseTo(along, 6);
    expect(overlaps(layout)).toEqual([]);
  });

  test("has a support where it ends beside a wall lower than its openings", () => {
    const porches = (top: number) =>
      laidOut({
        store,
        porch: room([9, 0, 5, 3], flat(3), [
          null,
          arcade(2, 2.2),
          "open",
          null,
        ]),
        yard: room([9, 3, 5, 3], flat(3), ["open", { wall, top }, null, null]),
      });
    expect(supportsOf(porches(1)).map((s) => s.feature)).toEqual([
      "porch:1:line-1",
      "porch:1:line-2",
    ]);
    expect(supportsOf(porches(2.5)).map((s) => s.feature)).toEqual([
      "porch:1:line-1",
    ]);
  });

  test("has no supports where its arches spring from the sill", () => {
    const porch = (height: number) =>
      laidOut({
        store,
        porch: room([9, 0, 5, 6], flat(3), [
          null,
          arcade(3, height, { rise: 2 }),
          null,
          null,
        ]),
      });
    expect(supportsOf(porch(2.4))).toHaveLength(2);
    expect(supportsOf(porch(2))).toEqual([]);
  });
});

/** A porch of one or two rooms, whose arcades end beside another arcade, a low wall or nothing. */
function randomPorch(random: () => number) {
  const pick = <T>(...of: T[]) => of[Math.floor(random() * of.length)] as T;
  const thickness = pick(0.3, 0.4, 0.6);
  const size = () => pick(thickness - 0.1, thickness, thickness + 0.15, 0.7);
  const made = { ...wall, thickness };
  const support = () =>
    random() < 0.3
      ? { kind: "column", diameter: size() }
      : { kind: "pier", width: size(), depth: size() };
  const shared = support();
  const row = (count: number) =>
    arcade(count, pick(2.2, 2.2, 2.4), {
      support: random() < 0.7 ? shared : support(),
      ...(random() < 0.7 ? { wall: made } : { wall: undefined }),
      ...(random() < 0.2 ? { sill: 0.5, height: 1.7 } : {}),
    });
  const low = () => ({
    wall: { ...wall, thickness: pick(thickness, 0.3, 0.5) },
    top: pick(0.6, 1, 1.7),
  });
  const beside = () =>
    pick<() => unknown>(
      () => row(2),
      low,
      () => "open",
    )();
  const [from, to] = pick<[Point, Point]>(
    [
      [14, 0],
      [14, 6],
    ],
    [
      [12, 0],
      [14, 6],
    ],
    [
      [14, 0],
      [12, 6],
    ],
  );
  const porch = (points: Point[], edges: unknown[]) => ({
    ...room([], flat(3), edges),
    outline: { points },
  });
  const middle = scale(add(from, to), 0.5);
  const divided = random() < 0.4;
  const spaces: Record<string, object> = divided
    ? {
        store,
        porch: porch(
          [[9, 0], from, middle, [9, 3]],
          [beside(), row(2), beside(), null],
        ),
        other: porch(
          [[9, 3], middle, to, [9, 6]],
          [null, beside(), beside(), null],
        ),
      }
    : {
        store,
        porch: porch(
          [[9, 0], from, to, [9, 6]],
          [beside(), row(3), beside(), null],
        ),
      };
  return {
    file: fileOf(spaces),
    corners: divided ? [from, middle, to] : [from, to],
  };
}

/**
 * A porch of one or two rooms at any angle, with walls of any thickness. The edges beside its
 * arcades can be walls as high as the openings, low walls, other arcades or open.
 */
function randomAngles(random: () => number) {
  const pick = <T>(...of: T[]) => of[Math.floor(random() * of.length)] as T;
  const between = (low: number, high: number) =>
    Math.round((low + (high - low) * random()) * 1000) / 1000;
  const thickness = () => pick(0.2, 0.3, 0.4, 0.6, 0.8);
  const made = (more: object = {}) => ({
    wall: { ...wall, thickness: thickness() },
    ...more,
  });
  const row = () =>
    arcade(pick(1, 2), 2.2, {
      rise: 0.3,
      support: pick(
        { kind: "column", diameter: 0.15 },
        { kind: "pier", width: 0.15, depth: 0.15 },
      ),
      ...made(),
      ...pick(
        {},
        {},
        { respond: { kind: "pilaster", width: 0.4, projection: 0.1 } },
      ),
    });
  const beside = () =>
    pick<() => unknown>(
      row,
      () => made({ top: pick(0.6, 1.7, 2.6) }),
      () => made(),
      () => made(),
      () => "open",
    )();
  const from: Point = [between(11, 14), between(0, 1.4)];
  const to: Point = [between(11, 14), between(4.6, 6)];
  const middle: Point = [between(11.5, 14), between(2.6, 3.4)];
  const porch = (points: Point[], edges: unknown[]) => ({
    ...room([], flat(3), edges),
    outline: { points },
  });
  const spaces: Record<string, object> =
    random() < 0.5
      ? {
          store,
          porch: porch(
            [[9, 0], from, middle, [9, 3]],
            [beside(), row(), beside(), null],
          ),
          other: porch(
            [[9, 3], middle, to, [9, 6]],
            [null, beside(), beside(), null],
          ),
        }
      : {
          store,
          porch: porch(
            [[9, 0], from, to, [9, 6]],
            [beside(), row(), beside(), null],
          ),
        };
  return { file: fileOf(spaces), corners: [from, middle, to] };
}

/** What is seen of the backs of faces round the ends of the porch's arcades. */
function backsSeen(
  building: BuildingModel,
  model: Model,
  corners: Point[],
  random: () => number,
  rays: number,
) {
  const context = contextOf(building, "full");
  const cast = caster(model);
  const seen = new Set<string>();
  for (const [x, y] of corners.map((p) => add(p, [6, 8])))
    for (let i = 0; i < rays; i++) {
      const angle = 2 * Math.PI * random();
      const eye: Vec3 = [
        x + 1.6 * Math.cos(angle),
        y + 1.6 * Math.sin(angle),
        0.2 + 2.6 * random(),
      ];
      const [u, v, z] = eye;
      if (solidAt(context, [u, v]).some(([a, b]) => a <= z && z <= b)) continue;
      const aim = [
        x + 0.9 * (random() - 0.5),
        y + 0.9 * (random() - 0.5),
        0.05 + 2.8 * random(),
      ].map((v, k) => v - (eye[k] as number)) as Vec3;
      const length = Math.hypot(...aim);
      const ray = aim.map((v) => v / length) as Vec3;
      const hit = cast(eye, ray);
      if (hit && hit.distance < 3 && dot(hit.normal, ray) > 0) {
        const { part, feature } = hit.piece;
        // A support has no underside, which shows where it overhangs a dwarf wall.
        if (part === "support") continue;
        seen.add(
          `${part}/${feature} near ${at(eye, ray, hit.distance).map((v) => v.toFixed(2))}`,
        );
      }
    }
  return [...seen];
}

/** What is wrong with the ends of a porch's arcades at full detail. */
function porchFaults(
  file: ReturnType<typeof fileOf>,
  corners: Point[],
  random: () => number,
  rays: number,
) {
  const parsed = parseBuilding(file);
  if (!parsed.ok) throw new Error("the building does not parse");
  const { building } = resolve(parsed.file);
  const { layout } = layOutAsFarAsBuilt(building, "full");
  const model = buildLayout(layout, plain);
  const faults = [
    ...describeOverlaps(overlappingFaces(model)),
    ...backsSeen(building, model, corners, random, rays),
    ...misplacedReveals(building),
  ];
  return faults;
}

describe("the ends of arcades", () => {
  test.each([
    ["square", 1, randomPorch, 10, 200],
    ["square", 2, randomPorch, 10, 200],
    ["square", 7, randomPorch, 10, 200],
    ["square", 8, randomPorch, 10, 200],
    ["square", 9, randomPorch, 10, 200],
    ["square", 10, randomPorch, 10, 200],
    ["square", 11, randomPorch, 10, 200],
    ["square", 12, randomPorch, 10, 200],
    ["slanted", 3, randomAngles, 7, 400],
    ["slanted", 4, randomAngles, 7, 400],
    ["slanted", 5, randomAngles, 7, 400],
    ["slanted", 13, randomAngles, 7, 400],
    ["slanted", 14, randomAngles, 7, 400],
    ["slanted", 15, randomAngles, 7, 400],
  ] as const)(
    "are closed, with no two faces in one plane, in random %s porches (%i)",
    (_, seed, randomFile, count, rays) => {
      const random = randomOf(seed);
      let valid = 0;
      for (let i = 0; i < count; i++) {
        const { file, corners } = randomFile(random);
        if (checkBuilding(JSON.stringify(file)).length > 0) continue;
        valid++;
        const faults = porchFaults(file, corners, random, rays);
        const { spaces } = file.buildings.range;
        expect(faults, `porch ${i}: ${JSON.stringify(spaces)}`).toEqual([]);
      }
      expect(valid).toBeGreaterThan(count / 2);
    },
    20_000,
  );

  const pier = (width: number, depth: number) => ({
    support: { kind: "pier", width, depth },
  });
  const thick = (thickness: number) => ({ wall: { ...wall, thickness } });
  const square: Point[] = [
    [9, 0],
    [14, 0],
    [14, 6],
    [9, 6],
  ];
  const slanted: Point[] = [
    [9, 0],
    [12.4, 1.4],
    [12.9, 5.1],
    [9, 6],
  ];
  const low = (top: number) => ({ wall, top });
  /** Thinner than the walls, so that it hides nothing. */
  const thin = pier(0.25, 0.25);
  const respond = { kind: "pilaster", width: 0.4, projection: 0.1 };
  /** The porch's edges, its outline where it is not a square, and what else is built. */
  const cases: Record<
    string,
    { edges: unknown[]; points?: Point[]; spaces?: object; masses?: object }
  > = {
    "a mass beyond the end": {
      edges: ["open", arcade(3, 2.2, thin), "open", null],
      masses: {
        mass: {
          outline: { rect: [13.5, -1, 1, 1] },
          bottom: 0,
          top: 3,
          construction: "masonry",
        },
      },
    },
    "walls as high as the openings, at a slant": {
      points: slanted,
      edges: [
        { wall },
        arcade(2, 2.2, { ...thin, ...thick(0.6), rise: 0.5 }),
        thick(0.6),
        null,
      ],
    },
    "a low wall and an arcade, at a slant": {
      points: slanted,
      edges: [
        { ...thick(0.6), top: 1.7 },
        arcade(2, 2.2, { ...thin, ...thick(0.6), rise: 0.5 }),
        arcade(2, 2.2, { ...thin, rise: 0.5 }),
        null,
      ],
    },
    "a respond, and no wall for it to stand against": {
      edges: [
        low(1),
        arcade(3, 2.2, {
          support: { kind: "column", diameter: 0.25 },
          respond,
        }),
        "open",
        null,
      ],
    },
    "a low wall as high as the pier": {
      edges: [low(1.7), arcade(3, 2.4, pier(0.6, 0.6)), "open", null],
    },
    "an inward corner": {
      points: [
        [9, 0],
        [14, 0],
        [14, 3],
        [11.5, 3],
        [11.5, 6],
        [9, 6],
      ],
      edges: [
        "open",
        "open",
        arcade(1, 2.2, { ...thin, rise: 0.5 }),
        arcade(1, 2.2, { ...thin, rise: 0.5 }),
        "open",
        null,
      ],
    },
    "a corner between walls of two thicknesses": {
      edges: [
        arcade(2, 2.2, { ...thin, ...thick(0.3), rise: 0.5 }),
        arcade(2, 2.2, { ...thin, ...thick(0.6), rise: 0.5 }),
        "open",
        null,
      ],
    },
    "a corner between sills of two heights": {
      edges: [
        arcade(2, 1.7, { ...thin, sill: 0.5, rise: 0.5 }),
        arcade(2, 2.2, { ...thin, rise: 0.5 }),
        "open",
        null,
      ],
    },
    "a corner that a low wall runs on from": {
      points: [
        [9, 0],
        [14, 0],
        [14, 3],
        [9, 3],
      ],
      edges: [
        "open",
        arcade(1, 2.2, { ...thin, rise: 0.5 }),
        arcade(2, 2.2, { ...thin, rise: 0.5 }),
        null,
      ],
      spaces: {
        yard: room([9, 3, 5, 3], flat(3), [null, low(1), "open", null]),
      },
    },
  };
  test.each(Object.entries(cases))(
    "are closed, with no two faces in one plane, beside %s",
    (_, { edges, points = square, spaces, masses }) => {
      const porch = { ...room([], flat(3), edges), outline: { points } };
      const file = fileOf({ store, porch, ...spaces });
      if (masses) Object.assign(file.buildings.range, { masses });
      expect(checkBuilding(JSON.stringify(file))).toEqual([]);
      const ends = points.filter(([x]) => x > 9);
      expect(porchFaults(file, ends, randomOf(1), 2500)).toEqual([]);
    },
  );

  test.each([
    ["thinner than the arcade", 0.8, 0.3, 0, {}, 0.125],
    [
      "thinner than the arcade, with a respond",
      0.8,
      0.3,
      0,
      { respond },
      0.225,
    ],
    [
      "thinner than the arcade, over a dwarf wall",
      0.8,
      0.3,
      0,
      { sill: 0.6 },
      0.125,
    ],
    ["thinner than the arcade, at a slant", 0.8, 0.3, 2, {}, undefined],
    ["thicker than the arcade", 0.3, 0.8, 0, {}, 0],
    ["as thick as the arcade", 0.5, 0.5, 0, {}, 0],
  ] as const)(
    "rest on masonry where a wall runs on that is %s",
    (_, own, beyond, lean, more, short) => {
      const layout = (thickness: number) => {
        const yard = room([], flat(3), [
          null,
          thick(thickness),
          { wall },
          null,
        ]);
        const points = [
          [9, 3],
          [12, 3],
          [12 + lean, 6],
          [9, 6],
        ];
        const spaces = {
          store,
          porch: room([9, 0, 3, 3], flat(3), [
            { wall },
            arcade(1, 2.4, { ...thin, ...thick(own), ...more }),
            "open",
            null,
          ]),
          yard: { ...yard, outline: { points } },
        };
        return { spaces, laid: laidOut(spaces) };
      };
      const { spaces, laid } = layout(beyond);
      const model = modelOf(fileOf(spaces));
      const [row] = contextOf(model, "full").bodies.arcades;
      // Before a thinner wall, the arcade's own wall runs on for half the width of its support.
      if (short !== undefined)
        expect(row?.bays[0]?.to).toBeCloseTo(3 - short, 9);
      expect(misplacedReveals(model)).toEqual([]);
      expect(gaps(laid)).toEqual([]);
      expect(overlaps(laid)).toEqual([]);
    },
  );

  /** An 800 mm arcade running on into a narrower wall with a mass on either side. */
  function backedPorch(masses: object, thickness = 0.4, rotation = 0) {
    const porch = room([9, 0, 3, 3], flat(3), [
      { wall },
      arcade(1, 2.4, { ...thin, ...thick(0.8) }),
      "open",
      null,
    ]);
    const yard = room([9, 3, 3, 3], flat(3), [
      null,
      thick(thickness),
      { wall },
      null,
    ]);
    const file = fileOf({ store, porch, yard });
    Object.assign(file.buildings.range, { masses, rotation });
    return modelOf(file);
  }

  const block = (x: number, width: number, from = 3) => ({
    outline: { rect: [x, from, width, 0.5] },
    bottom: 0,
    top: 3,
    construction: "masonry",
    mode: "additive",
  });
  const inner = block(11.55, 0.25);
  const outer = block(12.2, 0.25);
  test.each([
    [
      "150 mm gaps beside the wall",
      block(11.55, 0.1),
      block(12.35, 0.1),
      2.875,
    ],
    ["a 2 mm gap beside the wall", block(11.55, 0.248), outer, 2.875],
    ["a 2 mm gap behind the arch", block(11.55, 0.25, 3.002), outer, 2.875],
    [
      "the yard cut out of the inner mass",
      { ...inner, mode: "subtractive" },
      outer,
      2.875,
    ],
    ["a 1 mm gap behind the arch", block(11.55, 0.25, 3.001), outer, 3],
    ["continuous masonry", inner, outer, 3],
  ] as const)(
    "rest on a narrow wall flanked by masses with %s",
    (_, left, right, end) => {
      const model = backedPorch({ left, right });
      const [row] = contextOf(model, "full").bodies.arcades;
      const layout = layOut(model, "full");
      expect(row?.bays[0]?.to).toBeCloseTo(end, 9);
      const { near, mid } = buildExteriors(model, plain);
      for (const drawing of [buildLayout(layout, bare), near, mid]) {
        const cast = caster(drawing);
        for (const x of [17.73, 18.27]) {
          const hit = cast([x, 10.7, 0.73], [0, 1, 0]);
          expect(hit?.distance).toBeCloseTo(end - 2.7, 5);
          expect(hit?.normal[1]).toBeLessThan(0);
        }
      }
      expect(gaps(layout)).toEqual([]);
      expect(overlaps(layout)).toEqual([]);
    },
  );

  test("leave masonry for a gap wider than 1 mm even where another block divides it", () => {
    // The upper block stops 1.5 mm short of the wall. The lower block's edge
    // crosses that gap in plan, leaving less than 1 mm on either side.
    const model = backedPorch(
      {
        right: outer,
        upper: { ...block(11.55, 0.248), bottom: 0.5 },
        lower: {
          ...inner,
          top: 0.5,
          outline: {
            points: [
              [11.55, 3],
              [11.799, 3],
              [11.774, 3.1],
              [11.55, 3.1],
            ],
          },
        },
      },
      0.401,
    );
    const [row] = contextOf(model, "full").bodies.arcades;
    expect(row?.bays[0]?.to).toBeCloseTo(2.875, 9);
  });

  test.each([0, 17])("accept a 1 mm gap when turned %i degrees", (rotation) => {
    const model = backedPorch(
      { left: block(11.55, 0.249), right: outer },
      0.4,
      rotation,
    );
    const [row] = contextOf(model, "full").bodies.arcades;
    expect(row?.bays[0]?.to).toBeCloseTo(3, 9);
  });

  test("show the jamb across a 2 mm gap and hide only the part touching a mass", () => {
    const porch = room([9, 0, 3, 3], flat(3), [
      { wall },
      arcade(1, 2.4, { ...thin, ...thick(0.8), kind: "colonnade" }),
      { wall },
      null,
    ]);
    const file = fileOf({ store, porch });
    const mass = {
      // The jamb is at y = 2.8. The inner half of the mass reaches it.
      outline: {
        points: [
          [11.5, 2.2],
          [12.5, 2.2],
          [12.5, 2.798],
          [12, 2.798],
          [12, 2.8],
          [11.5, 2.8],
        ],
      },
      bottom: 0.8,
      top: 1.8,
      construction: "masonry",
      mode: "additive",
    };
    Object.assign(file.buildings.range, { masses: { mass } });
    const model = modelOf(file);
    const layout = layOut(model, "full");
    const { near, mid } = buildExteriors(model, plain);
    for (const drawing of [buildLayout(layout, bare), near, mid]) {
      const cast = caster(drawing);
      const hit = cast([18.08, 10.799, 1.32], [0, 1, 0]);
      expect(hit?.piece.part).toBe("reveal");
      expect(hit?.distance).toBeCloseTo(0.001, 5);
      expect(hit?.normal[1]).toBeLessThan(0);
      // Inside the solid half the ray reaches the far face of the end wall.
      const through = cast([17.92, 10.799, 1.32], [0, 1, 0]);
      expect(through?.distance).toBeCloseTo(0.401, 5);
    }
    expect(gaps(layout)).toEqual([]);
  });

  test("are not drawn where a mass hides the whole of one", () => {
    // The opening's side is 0.125 m from the end of the edge, and 0.5 m across.
    const porch = room([9, 0, 5, 5], flat(3), [
      { wall },
      arcade(1, 2.4, { ...thin, ...thick(0.5) }),
      "open",
      null,
    ]);
    const file = fileOf({ store, porch });
    const outline = { rect: [13.6, 4.7, 0.8, 0.6] };
    const mass = {
      outline,
      bottom: 0,
      top: 3,
      construction: "masonry",
      mode: "additive",
    };
    Object.assign(file.buildings.range, { masses: { mass } });
    expect(checkBuilding(JSON.stringify(file))).toEqual([]);
    expect(misplacedReveals(modelOf(file))).toEqual([]);
  });

  test("stop exactly where both faces of the arcade are clear of a wall", () => {
    // Any error here leaves a sliver of the wall's face beside the opening.
    const random = randomOf(6);
    for (let i = 0; i < 25; i++) {
      const [x, z] = [12 + 2 * random(), 12 + 2 * random()].map(
        (v) => Math.round(v * 1000) / 1000,
      ) as Point;
      const points: Point[] = [
        [9, 0],
        [x, 0],
        [z, 6],
        [9, 6],
      ];
      const [before, own] = [0.3 + 0.4 * random(), 0.3 + 0.4 * random()].map(
        (v) => Math.round(v * 100) / 100,
      ) as Point;
      const edges = [
        thick(before),
        arcade(2, 2.2, { ...thin, ...thick(own), rise: 0.5 }),
        { wall },
        null,
      ];
      const file = fileOf({
        store,
        porch: { ...room([], flat(3), edges), outline: { points } },
      });
      const model = modelOf(file);
      const [row] = contextOf(model, "full").bodies.arcades;
      // The inner faces of the wall and the arcade meet farthest from the corner.
      const length = Math.hypot(z - x, 6);
      const [cos, sin] = [(x - z) / length, 6 / length];
      const reach = (before / 2 + (own / 2) * cos) / sin;
      expect(Math.abs((row?.bays[0]?.from ?? 0) - reach)).toBeLessThan(1e-11);
    }
  });

  test("share a pier as large as either at a square corner", () => {
    const layout = laidOut({
      store,
      porch: room([9, 0, 5, 6], flat(3), [
        arcade(2, 2.2, pier(0.4, 0.6)),
        arcade(3, 2.2, pier(0.4, 0.6)),
        "open",
        null,
      ]),
    });
    const corner = layout.placements.filter(
      ({ group, frame: { origin } }) =>
        group === "support" && origin[0] === 20 && origin[1] === 8,
    );
    expect(corner.map((p) => p.dimensions)).toEqual([
      expect.objectContaining({ width: 0.6, depth: 0.6 }),
    ]);
  });

  test("have a pier alone where nothing else stands", () => {
    const layout = laidOut({
      store,
      porch: room([9, 0, 5, 6], flat(3), [
        "open",
        arcade(3, 2.2, { support: { kind: "pier", width: 0.4, depth: 0.4 } }),
        "open",
        null,
      ]),
    });
    expect(supportsOf(layout)).toHaveLength(4);
  });
});

describe("the foot of a wall over an open edge", () => {
  const over = (rect: number[]) =>
    room(rect, "roof", undefined, { level: "upper" });

  test("shows beside the ceiling of the room it stands over", () => {
    const layout = laidOut({
      store: room([0, 0, 5, 6], flat(3)),
      low: room([5, 0, 4, 3], flat(3), ["open", null, "open", null]),
      tall: room([5, 3, 4, 3], "roof", ["open", null, "open", null]),
      hall: room([9, 0, 5, 6], flat(3)),
      over: over([5, 0, 4, 3]),
    });
    expect(gaps(layout)).toEqual([]);
    expect(overlaps(layout)).toEqual([]);
  });

  test.each([0, 2])(
    "shows over a low wall on edge %i that a vault stops at",
    (edge) => {
      const low = { wall, top: 2.6 };
      const layout = laidOut({
        store: room([0, 0, 5, 6], flat(3)),
        passage: room(
          [5, 0, 4, 6],
          { kind: "groin", springing: 1.9, top: 3 },
          edge === 0 ? [low, null, "open", null] : ["open", null, low, null],
        ),
        hall: room([9, 0, 5, 6], flat(3)),
        over: over([5, 0, 4, 6]),
      });
      expect(gaps(layout)).toEqual([]);
    },
  );
});

describe("the riser at an open edge", () => {
  test("stops above the walls of a room on the storey below", () => {
    const layout = laidOut({
      store,
      hall: room([9, 0, 5, 6], flat(6)),
      gallery: room([0, 0, 9, 6], flat(6), [null, "open", null, null], {
        level: "upper",
      }),
    });
    const risers = risersOf(layout);
    expect(Math.min(...risers.flatMap(({ z }) => z))).toBeCloseTo(3, 6);
    expect(Math.max(...risers.flatMap(({ z }) => z))).toBeCloseTo(3.2, 6);
    expect(gaps(layout)).toEqual([]);
  });

  test("stands along each of the rooms that share the edge", () => {
    const layout = laidOut({
      hall: room([0, 0, 9, 6], flat(6), [null, "open", null, null], {
        floor: 0.3,
      }),
      low: room([9, 0, 5, 3], flat(6), [null, null, "open", "open"]),
      middle: room([9, 3, 5, 3], flat(6), ["open", null, null, "open"], {
        floor: 0.15,
      }),
    });
    const across = trianglesOf(layout.buffers, layout.pieces).filter(
      ({ piece, corners }) =>
        piece.part === "riser" &&
        corners.every(([x]) => Math.abs(x - 15) < 1e-6),
    );
    const spans = across.map(({ corners }) => ({
      from: Math.min(...corners.map((c) => c[1])),
      to: Math.max(...corners.map((c) => c[1])),
      foot: Math.min(...corners.map((c) => c[2])),
    }));
    for (const { from, to, foot } of spans)
      expect(foot).toBeCloseTo((from + to) / 2 < 11 ? 0 : 0.15, 6);
    expect(Math.min(...spans.map((s) => s.from))).toBeCloseTo(8.2, 6);
    expect(Math.max(...spans.map((s) => s.to))).toBeCloseTo(13.8, 6);
    expect(gaps(layout)).toEqual([]);
  });
});
