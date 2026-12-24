/** Masses that stand in the bays of an arcade, and those that give way to them. */

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { checkBuilding } from "../check.ts";
import type { Vec3 } from "../look.ts";
import plain from "../looks/plain/index.ts";
import { cross, sub } from "../mesh/vec3.ts";
import { build } from "./build.ts";
import { contextOf } from "./context.ts";
import { buildExteriors } from "./exterior.ts";
import { layOut } from "./index.ts";
import { trianglesOf } from "./test-closure.ts";
import { randomOf } from "./test-coverage.ts";
import { buriedFaces, modelOf, overlaps } from "./test-outdoor.ts";
import {
  hollowMasses,
  misjudged,
  misplacedReveals,
  testRange,
} from "./test-range-checks.ts";
import { randomRange, range } from "./test-ranges.ts";
import { describeProblems, sightlineProblems } from "./test-sightlines.ts";

// Building both drawings and following the sightlines can take several seconds on a busy machine.
setDefaultTimeout(60_000);

type Solid = {
  outline: { rect: number[] } | { points: number[][] };
  bottom?: number;
  top: number;
  mode?: "additive";
};

/**
 * A passage with an arcade across its front, in the plane y = 8, and a mass. The arcade's wall is
 * 0.4 m thick, and its one opening is 2.4 m high and runs from x = 11.2 to x = 14.8.
 */
const withMass = ({ bottom = 0, ...solid }: Solid, arcade: object = {}) =>
  range(
    {
      edges: [
        {
          arcade: {
            kind: "colonnade",
            pattern: [{ count: 1 }],
            support: { kind: "pier", width: 0.5, depth: 0.5 },
            height: 2.4,
            wall: { construction: "masonry", thickness: 0.4 },
            ...arcade,
          },
        },
        null,
        "open",
        null,
      ],
    },
    { masses: { mass: { ...solid, bottom, construction: "masonry" } } },
  );

type Built = ReturnType<typeof modelOf>;

/** The area of the mass's faces that look the way `normal` points, in square metres. */
function areaTowards(model: Built, normal: Vec3): number {
  const { buffers, pieces } = layOut(model, "full");
  return trianglesOf(buffers, pieces).reduce((sum, { corners, piece }) => {
    if (piece.part !== "mass") return sum;
    const [a, b, c] = corners;
    const n = cross(sub(b, a), sub(c, a));
    const size = Math.hypot(...n);
    const along = n.reduce(
      (total, v, i) => total + (v / size) * (normal[i] as number),
      0,
    );
    return along > 0.999 ? sum + size / 2 : sum;
  }, 0);
}

/** What is wrong with the mass's faces in the full model and both exterior drawings. */
function faults(model: Built): string[] {
  const pair = buildExteriors(model, plain);
  return [
    ...buriedFaces(build(model, plain, "full"), model),
    ...hollowMasses(model),
    ...misplacedReveals(model),
    ...[pair.near, pair.mid].flatMap((drawing) =>
      describeProblems(sightlineProblems(model, drawing, { rays: 40 })),
    ),
    ...overlaps(pair).flat(),
  ];
}

describe("a mass in the bay of an arcade", () => {
  const block = { rect: [6, -1, 1, 1] };

  test("has the top and foot of the part in the opening where it runs into the end wall", () => {
    // Half of it is in the opening, which ends at x = 8.8.
    const outline = { rect: [8.3, -0.15, 1, 0.12] };
    const model = modelOf(withMass({ outline, bottom: 0.4, top: 1 }));
    expect(areaTowards(model, [0, 0, 1])).toBeCloseTo(0.5 * 0.12, 4);
    expect(areaTowards(model, [0, 0, -1])).toBeCloseTo(0.5 * 0.12, 4);
  });

  test.each<[string, Solid, { back: number; side: number; top: number }]>([
    [
      "has every face where it is lower than the opening",
      { outline: block, top: 1 },
      { back: 1, side: 1, top: 1 },
    ],
    [
      "has an underside where it is clear of the ground",
      { outline: block, bottom: 1, top: 1.5 },
      { back: 0.5, side: 0.5, top: 1 },
    ],
    [
      "stops at the head of the opening where it is higher",
      { outline: block, top: 3 },
      { back: 2.4, side: 0.8 * 3 + 0.2 * 2.4, top: 0.8 },
    ],
    [
      "has its sides where it runs right through the opening",
      { outline: { rect: [6, -1, 1, 2] }, top: 1, mode: "additive" },
      { back: 1, side: 2, top: 2 },
    ],
    [
      "is seen where its faces are in the planes of the arcade's",
      { outline: { rect: [6, -0.2, 1, 0.4] }, top: 1, mode: "additive" },
      { back: 1, side: 0.4, top: 0.4 },
    ],
  ])("%s", (_, mass, { back, side, top }) => {
    const model = modelOf(withMass(mass));
    const areas = [
      [0, 1, 0],
      [1, 0, 0],
      [-1, 0, 0],
      [0, 0, 1],
    ].map((normal) => areaTowards(model, normal as Vec3));
    for (const [i, area] of [back, side, side, top].entries())
      expect(areas[i]).toBeCloseTo(area, 3);
    expect(faults(model)).toEqual([]);
  });

  const askew = {
    points: [
      [6.2, -1],
      [7.9, -0.4],
      [7.5, 0.7],
      [5.8, 0.1],
    ],
  };
  test.each<[string, Solid, object]>([
    ["under a round arch", { outline: block, top: 2.2 }, { kind: "arcade" }],
    [
      "above a dwarf wall",
      { outline: block, top: 1.4 },
      { sill: 0.6, height: 1.8 },
    ],
    ["at an angle to it", { outline: askew, top: 1.3 }, { kind: "arcade" }],
    [
      "against a pier",
      { outline: { rect: [6.4, -0.6, 1.2, 0.7] }, top: 2.8 },
      { kind: "arcade", pattern: [{ count: 2 }] },
    ],
    [
      "where it gives way to the room behind the arcade",
      { outline: { rect: [5, -0.1, 4, 6.1] }, top: 2.8 },
      { kind: "arcade" },
    ],
    [
      "where it gives way under the haunch of an arch",
      { outline: { rect: [8.6, -0.1, 0.9, 1] }, top: 1.4 },
      { kind: "arcade" },
    ],
  ])("is shown whole %s", (_, mass, arcade) => {
    expect(faults(modelOf(withMass(mass, arcade)))).toEqual([]);
  });
});

/** A mass at any place and angle in the passage's arcade, and what the arcade is. */
function randomMass(random: () => number): [Solid, object] {
  const pick = <T>(...of: T[]) => of[Math.floor(random() * of.length)] as T;
  const between = (low: number, high: number) =>
    Math.round((low + (high - low) * random()) * 1000) / 1000;
  const [x, y] = [between(4.6, 9.4), between(-0.5, 0.7)];
  const [along, across] = [between(0.2, 1), between(0.1, 0.5)];
  const angle = pick(0, 0, between(-0.8, 0.8));
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const points = [
    [-along, -across],
    [along, -across],
    [along, across],
    [-along, across],
  ].map(([u, v]) =>
    [
      x + (u as number) * c - (v as number) * s,
      y + (u as number) * s + (v as number) * c,
    ].map((w) => Math.round(w * 1000) / 1000),
  );
  const bottom = pick(0, 0, 0.4);
  const top = bottom + between(0.3, 2.8);
  const sill = pick({}, {}, { sill: 0.6, height: 1.8 });
  return [
    {
      outline: { points },
      bottom,
      top,
      ...pick({}, {}, { mode: "additive" as const }),
    },
    {
      kind: pick("arcade", "arcade", "colonnade"),
      pattern: [{ count: pick(1, 1, 2) }],
      wall: { construction: "masonry", thickness: pick(0.3, 0.4, 0.8) },
      ...sill,
    },
  ];
}

describe("a mass that fills the opening of an arcade", () => {
  // The passage has an arcade across its front and walls round the rest of it.
  const filled = (width: number) => {
    const file = withMass({
      outline: { rect: [5, -0.1, width, 0.2] },
      top: 3,
      mode: "additive",
    });
    const { passage } = file.buildings.range.spaces;
    Object.assign(passage, {
      edges: (passage.edges as unknown[]).with(2, null),
      ceiling: { kind: "flat", top: 3 },
    });
    expect(checkBuilding(JSON.stringify(file))).toEqual([]);
    return modelOf(file);
  };

  test("encloses the room behind it", () => {
    expect([...contextOf(filled(4), "full").enclosed]).toContain("passage");
  });

  test("leaves the room open where part of the opening is clear", () => {
    expect([...contextOf(filled(3), "full").enclosed]).not.toContain("passage");
  });
});

describe("random masses in an arcade's bays", () => {
  test.each([1, 2, 3, 4])("have faces only where they show (%i)", (seed) => {
    const random = randomOf(seed);
    let valid = 0;
    for (let i = 0; i < 18; i++) {
      const file = withMass(...randomMass(random));
      if (checkBuilding(JSON.stringify(file)).length > 0) continue;
      valid++;
      const { masses } = file.buildings.range as unknown as { masses: object };
      const model = modelOf(file);
      const found = [...hollowMasses(model), ...misplacedReveals(model)];
      expect(found, JSON.stringify(masses)).toEqual([]);
    }
    expect(valid).toBeGreaterThan(12);
  });
});

describe("random ranges with masses in the bays of arcades", () => {
  // Among them are masses higher than the openings, masses that give way to a room beside the
  // arcade, and buildings turned on the plot.
  for (const seed of [11, 71, 151, 239])
    testRange(`range ${seed}`, randomRange(seed, { inBays: true }));

  test("have their rooms marked as the flood finds them", () => {
    expect(misjudged(randomRange(1148))).toEqual([]);
  });
});
