/** Checks random ranges, in the full model and in both exterior drawings. */

import { describe, test } from "bun:test";
import type { Vec3 } from "../look.ts";
import plain from "../looks/plain/index.ts";
import { cross, sub } from "../mesh/vec3.ts";
import type { BuildingModel } from "../model/types.ts";
import { buildLayout } from "./build.ts";
import { contextOf } from "./context.ts";
import { trianglesOf } from "./test-closure.ts";
import {
  exteriorSteps,
  fullLayoutOf,
  once,
  testExteriorLayouts,
} from "./test-exteriors.ts";
import { floodLook, floodOf, levelVaultLook } from "./test-flood.ts";
import {
  buriedFaces,
  faultyMasses,
  missingUndersides,
  modelOf,
  overlaps,
} from "./test-outdoor.ts";
import type { randomRange } from "./test-ranges.ts";
import { at } from "./test-rays.ts";
import {
  describeProblems,
  openHoles,
  sightlineProblems,
  viewDifferences,
} from "./test-sightlines.ts";

export type Range = ReturnType<typeof randomRange>;

/** The rooms of a random range that the flood reaches from outdoors. */
function floodedRooms(
  model: BuildingModel,
  { flood, inside }: Range,
  look = floodLook,
) {
  const angle = (flood.rotation * Math.PI) / 180;
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const reached = floodOf(
    buildLayout(fullLayoutOf(model), look),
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
export function misjudged(range: Range, model = modelOf(range.file)): string[] {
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

/** The faces of masses with the open space of an arcade's bay behind them. */
export function hollowMasses(model: BuildingModel): string[] {
  const shell = fullLayoutOf(model);
  const inHole = openHoles(contextOf(model, "full"), [], shell.placements, 0);
  return trianglesOf(shell.buffers, shell.pieces).flatMap(
    ({ corners: [a, b, c], piece }) => {
      const across = cross(sub(b, a), sub(c, a));
      const size = Math.hypot(...across);
      if (piece.part !== "mass" || size < 1e-4) return [];
      const middle = [0, 1, 2].map(
        (i) => ((a[i] as number) + (b[i] as number) + (c[i] as number)) / 3,
      ) as Vec3;
      const behind = at(middle, across, -0.002 / size);
      return inHole(behind) === "hole"
        ? [`${piece.feature} is hollow near ${middle.map((v) => v.toFixed(2))}`]
        : [];
    },
  );
}

/**
 * Tests a random range: which of its rooms are open, its full model, and both drawings. The tests
 * share what they check, so that none takes long.
 */
export function testRange(label: string, range: Range): void {
  const { file, view } = range;
  const model = once(() => modelOf(file));
  const full = once(() => buildLayout(fullLayoutOf(model()), plain));
  const exteriors = exteriorSteps(model);
  const { pair } = exteriors;
  const expectNone = (problems: string[]) => {
    if (problems.length > 0)
      throw new Error(
        `${problems.slice(0, 20).join("\n")}\n${JSON.stringify(file)}`,
      );
  };

  describe(label, () => {
    test("is a valid building with its open rooms marked", () => {
      expectNone(misjudged(range, model()));
    });

    test("has faces only where they show, and masonry behind each", () => {
      expectNone([
        ...buriedFaces(full(), model()),
        ...missingUndersides(full(), model()),
        ...faultyMasses(full(), model()),
        ...hollowMasses(model()),
      ]);
    });

    testExteriorLayouts(exteriors);

    test("has sound masses and no overlaps in both drawings", () => {
      expectNone([
        ...faultyMasses(pair().near, model(), true),
        ...faultyMasses(pair().mid, model(), true),
        ...overlaps(pair()).flat(),
      ]);
    });

    for (const level of ["near", "mid"] as const)
      test(`looks right in the ${level} drawing`, () => {
        const drawing = pair()[level];
        expectNone([
          ...describeProblems(
            sightlineProblems(model(), drawing, { rays: 40 }),
          ),
          ...viewDifferences(full(), drawing, view),
        ]);
      });
  });
}
