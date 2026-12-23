import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { checkBuilding } from "../check.ts";
import type { Vec3 } from "../look.ts";
import plain from "../looks/plain/index.ts";
import type { BuildingModel } from "../model/types.ts";
import { contextOf } from "./context.ts";
import { buildExteriors } from "./exterior.ts";
import { build } from "./build.ts";
import { floodLook, floodOf, levelVaultLook } from "./test-flood.ts";
import { randomRange } from "./test-ranges.ts";
import {
  describeProblems,
  sightlineProblems,
  viewDifferences,
} from "./test-sightlines.ts";
import {
  buriedFaces,
  faultyMasses,
  missingUndersides,
  modelOf,
  overlaps,
} from "./test-outdoor.ts";

// Building both drawings and following the sightlines can take several seconds on a busy machine.
setDefaultTimeout(60_000);

type Range = ReturnType<typeof randomRange>;

/** The rooms of a random range that the flood reaches from outdoors. */
function floodedRooms(
  model: BuildingModel,
  { flood, inside }: Range,
  look = floodLook,
) {
  const angle = (flood.rotation * Math.PI) / 180;
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const reached = floodOf(
    build(model, look, "full"),
    flood,
    contextOf(model, "full"),
  );
  return Object.entries(inside).flatMap(([room, rect]) => {
    const [x, y, w, d] = rect as [number, number, number, number];
    const z = flood.origin[2] + (room === "upper" ? 3.2 : 0) + 1.2;
    const points = [0.3, 0.5, 0.7].flatMap((u) =>
      [0.3, 0.5, 0.7].map((v): Vec3 => {
        const [a, b] = [x + u * w, y + v * d];
        const [ox, oy] = flood.origin;
        return [ox + a * c - b * s, oy + a * s + b * c, z];
      }),
    );
    return points.some(reached) ? [room] : [];
  });
}

/** The rooms of a random range that are marked as enclosed but are open in the model, or the reverse. */
function misjudged(range: Range, model = modelOf(range.file)): string[] {
  const { enclosed } = contextOf(model, "full");
  const reduced = contextOf(model, "reduced").enclosed;
  const open = floodedRooms(model, range);
  const rooms = Object.keys(range.inside);
  const hidden = rooms.filter((room) => enclosed.has(room));
  let shut = rooms.filter(
    (room) => !hidden.includes(room) && !open.includes(room),
  );
  if (shut.length > 0) {
    // The layout counts a vault as level at its top, so it can count a gap as open that the vault
    // comes down over. An exterior drawing then has some faces that nobody sees.
    const opened = floodedRooms(model, range, levelVaultLook);
    shut = shut.filter((room) => !opened.includes(room));
  }
  return [
    ...rooms
      .filter((room) => enclosed.has(room) !== reduced.has(room))
      .map((room) => `${room} is open at only one level of detail`),
    ...hidden
      .filter((room) => open.includes(room))
      .map((room) => `${room} is open, but counts as shut`),
    ...shut.map((room) => `${room} is shut, but counts as open`),
  ];
}

/** Checks both drawings of a random range, and returns false if the range is not a valid building. */
function checkRange(seed: number): boolean {
  const range = randomRange(seed);
  const { file, view } = range;
  if (checkBuilding(JSON.stringify(file)).length > 0) return false;
  const model = modelOf(file);
  const pair = buildExteriors(model, plain);
  const full = build(model, plain, "full");
  const problems = [
    ...misjudged(range, model),
    ...buriedFaces(full, model),
    ...missingUndersides(full, model),
    ...faultyMasses(full, model),
    ...[pair.near, pair.mid].flatMap((drawing) => [
      ...describeProblems(sightlineProblems(model, drawing, { rays: 40 })).map(
        (line) => `${drawing.lod}: ${line}`,
      ),
      ...viewDifferences(full, drawing, view),
      ...faultyMasses(drawing, model, true),
    ]),
    ...overlaps(pair).flat(),
  ];
  if (problems.length > 0)
    throw new Error(
      `Range ${seed}:\n${problems.slice(0, 20).join("\n")}\n${JSON.stringify(file)}`,
    );
  return true;
}

/** The first seeds in a series that give valid buildings. */
function validSeeds(first: number, step: number, count: number): number[] {
  const seeds: number[] = [];
  for (let seed = first; seeds.length < count; seed += step) {
    if (seed >= first + 50 * step)
      throw new Error(`Too few valid ranges from ${first}`);
    const { file } = randomRange(seed);
    if (checkBuilding(JSON.stringify(file)).length === 0) seeds.push(seed);
  }
  return seeds;
}

describe("the rooms of random ranges are enclosed where the flood does not reach them", () => {
  const judge = (range: Range) =>
    expect(misjudged(range), JSON.stringify(range.file)).toEqual([]);

  // Every third range is walled, where one gap decides whether the rooms are open. Every tenth is a
  // round building.
  for (const [name, first, step, count] of [
    ["in a range that is mostly walled", 5001, 3, 16],
    ["in a round building", 26, 10, 10],
  ] as const)
    test.each(validSeeds(first, step, count))(`${name}, %i`, (seed) => {
      judge(randomRange(seed));
    });

  test("where a mass stands in the bays of an arcade", () => {
    judge(randomRange(1148));
  });
});

describe("random ranges look right from outdoors", () => {
  // Each of the first two pairs has a range with narrow gaps and a round building. The rest have rare
  // combinations: an upper wall's foot over a vault, a riser along part of a room's
  // side, a sliver of a wall top, a loft that opens over a low wall beside a vault, rooms seen only
  // through a loft, a slab over such a wall, a loft beneath the foot of an upper wall, a vault that
  // opens to a room within a mass, a mass over a low wall beside a vault, a wall top with slivers
  // of no area, and masses through a roof, over the heads of walls, thin above them, and beside a
  // gable.
  for (const seed of [
    ...validSeeds(5, 1, 2),
    ...validSeeds(1005, 1, 2),
    104,
    617,
    688,
    833,
    5394,
    805000,
    868000,
    94002,
    3084,
    441,
    579,
    1239,
    7,
    1007,
  ])
    test(`range ${seed}`, () => {
      expect(checkRange(seed)).toBe(true);
    });
});
