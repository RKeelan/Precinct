/** Checks of the sides of masses that end partway along walls that rise to a roof. */

import { describe, expect, test } from "bun:test";
import plain from "../looks/plain/index.ts";
import { checkMesh } from "../mesh/data.ts";
import { build } from "./build.ts";
import { buildExteriors } from "./exterior.ts";
import {
  faultyMasses,
  missingUndersides,
  modelOf,
  overlaps,
} from "./test-outdoor.ts";
import { onPlot, range } from "./test-ranges.ts";
import {
  describeProblems,
  sightlineProblems,
  viewDifferences,
} from "./test-sightlines.ts";

export type Rect = [number, number, number, number];

/** Masses that end partway along the walls of two rooms, which run from [0, 0] to [14, 6]. */
const besideWalls: Record<string, Rect> = {
  "front-outside": [2, -0.7, 1.5, 0.7],
  "front-through": [9.5, -0.5, 1.2, 1.3],
  "back-against": [3, 6.2, 1.5, 0.8],
  "back-through": [10, 5.1, 1.3, 1.6],
  "end-low": [13.6, 0.7, 1.5, 0.9],
  "end-ridge": [14, 2.6, 0.8, 1.3],
  "end-corner": [13.1, 5.3, 1.6, 1.4],
  "start-against": [-0.9, 3.9, 0.7, 1.2],
  "partition-low": [6.6, 0.9, 0.8, 1.1],
  "partition-through": [7, 2.7, 0.7, 1.2],
};

/** Masses that end partway along a round wall and the partition across it. */
const besideRoundWall: Record<string, Rect> = {
  "wall-through": [2.8, -0.5, 1.1, 1.2],
  "partition-low": [3.5, 1.2, 1, 0.9],
  "partition-through": [4, 3.6, 0.7, 1.3],
};

export const roofs = {
  "a roof with gables": { kind: "pitched", slopes: [40, null, 40, null] },
  "a roof of one slope": { kind: "pitched", slopes: [30, null, null, null] },
  "a pyramid": { kind: "pyramid", rise: 4 },
  "a cone": { kind: "cone", rise: 3 },
  "a dome": { kind: "dome", rise: 2 },
  "a flat roof": { kind: "flat" },
};

/** Two rooms under one roof, with masses beside their walls. The partition rises to the roof. */
export function massed(
  roof: { kind: string },
  ceiling: unknown,
  top: number,
  rotation: number,
) {
  const round = roof.kind === "cone" || roof.kind === "dome";
  const room = (outline: object) => ({ level: "ground", outline, ceiling });
  const half = (from: number, to: number) => ({
    points: [
      [4, from, 4],
      [4, to],
    ],
  });
  const outline = round ? { circle: [4, 4, 4] } : { rect: [0, 0, 14, 6] };
  return onPlot({
    ...range().buildings.range,
    origin: [16, 12],
    rotation,
    spaces: {
      store: room(round ? half(8, 0) : { rect: [0, 0, 7, 6] }),
      hall: room(round ? half(0, 8) : { rect: [7, 0, 7, 6] }),
    },
    openings: {},
    masses: Object.fromEntries(
      Object.entries(round ? besideRoundWall : besideWalls).map(
        ([id, rect]) => [
          id,
          {
            outline: { rect },
            bottom: 0,
            top,
            construction: "masonry",
            // A mass that gives way to a room has no side within it.
            mode: id.endsWith("through") ? "additive" : "subtractive",
          },
        ],
      ),
    ),
    roofs: { roof: { ...roof, outline, eaves: 3.6 } },
  });
}

/** Makes a value when it is first asked for, and keeps it. */
function once<T>(make: () => T): () => T {
  let made: { value: T } | undefined;
  return () => {
    made ??= { value: make() };
    return made.value;
  };
}

/** Tests the masses of a building in a full build and in both drawings. */
export function testMasses(file: unknown) {
  // The tests share the models, since a round building takes a while to build.
  const model = once(() => modelOf(file));
  const full = once(() => build(model(), plain, "full"));
  const pair = once(() => buildExteriors(model(), plain));

  test("in a full build", () => {
    const { buffers } = full();
    expect(Object.values(buffers).flatMap(checkMesh)).toEqual([]);
    expect(faultyMasses(full(), model())).toEqual([]);
    expect(missingUndersides(full(), model())).toEqual([]);
  });

  test("in both drawings", () => {
    for (const drawing of [pair().near, pair().mid]) {
      expect(faultyMasses(drawing, model(), true)).toEqual([]);
      const seen = sightlineProblems(model(), drawing, { rays: 40 });
      expect(describeProblems(seen)).toEqual([]);
    }
    expect(overlaps(pair())).toEqual([[], []]);
  });

  test("in drawings that look like the full build", () => {
    const bounds: Parameters<typeof viewDifferences>[2]["bounds"] = [
      [13, 11, 1],
      [30, 23, 7],
    ];
    for (const drawing of [pair().near, pair().mid])
      expect(
        viewDifferences(full(), drawing, { eyes: [], bounds, rays: 80 }),
      ).toEqual([]);
  });
}

/** Tests the masses beside the walls of rooms under each of the `roofs` named. */
export function testMassesBeneath(...names: (keyof typeof roofs)[]) {
  // Below the eaves, at the eaves, between the eaves and the ridge, and above the ridge.
  const tops = [2, 3.6, 4.7, 8];
  const flat = { kind: "flat", top: 3 };
  const cases = names.flatMap((name) => {
    const roof = roofs[name];
    return [
      ...tops.map(
        (top) =>
          [
            name,
            "with a flat ceiling",
            top,
            massed(roof, flat, top, 27),
          ] as const,
      ),
      ...tops
        .slice(2)
        .map(
          (top) =>
            [
              name,
              "open to the roof",
              top,
              massed(roof, "roof", top, 0),
            ] as const,
        ),
    ];
  });
  describe.each(cases)(
    "beneath %s, in rooms %s, up to %d m",
    (_, __, ___, file) => testMasses(file),
  );
}
