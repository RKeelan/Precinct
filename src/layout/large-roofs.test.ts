import { describe, expect, spyOn, test } from "bun:test";
import type { BuildingFile } from "../format/building.ts";
import plain from "../looks/plain/index.ts";
import type { Vec3 } from "../look.ts";
import { resolve } from "../model/resolve.ts";
import { BoxIndex } from "./box-index.ts";
import { buildLayout } from "./build.ts";
import { buildExteriors } from "./exterior.ts";
import { layOut } from "./index.ts";
import {
  crossesMasonry,
  Masonry,
  type PlaneDistance,
  roofMasonry,
} from "./roof-geometry.ts";

/** A square room open to a cone, whose walls rise to meet it in many short steps. */
function room(width: number) {
  const half = width / 2;
  const file: BuildingFile = {
    version: 1,
    id: "room",
    types: { walls: { stone: { construction: "masonry", thickness: 0.5 } } },
    defaults: { wall: "stone" },
    plot: {
      outline: { rect: [-width, -width, 2 * width, 2 * width] },
      frontage: [0],
      levels: { yard: 0 },
    },
    buildings: {
      house: {
        origin: [0, 0],
        levels: { ground: 0 },
        spaces: {
          hall: {
            level: "ground",
            outline: { rect: [-half, -half, width, width] },
            ceiling: "roof",
          },
        },
        openings: {
          door: {
            on: "hall",
            edge: 0,
            at: half,
            width: 1,
            height: 2,
            kind: "door",
            entrance: true,
          },
        },
        roofs: {
          roof: {
            kind: "cone",
            outline: { circle: [0, 0, Math.ceil(0.72 * width)] },
            eaves: 5,
            rise: width / 8,
          },
        },
      },
    },
  };
  return resolve(file).building;
}

/** How many times some work looks for the next of the faces or cells that stand near another. */
function searches(work: () => unknown): number {
  const next = spyOn(BoxIndex.prototype, "next");
  try {
    work();
    return next.mock.calls.length;
  } finally {
    next.mockRestore();
  }
}

describe("a large room open to a cone", () => {
  test.each([
    [
      "the model",
      (width: number) => buildLayout(layOut(room(width), "full"), plain),
    ],
    ["the exteriors", (width: number) => buildExteriors(room(width), plain)],
  ])("takes work in step with its size to build %s", (_, build) => {
    const [small, large] = [48, 96].map((width) =>
      searches(() => build(width)),
    ) as [number, number];
    expect(small).toBeGreaterThan(1000);
    expect(large / small).toBeLessThan(2.2);
  });
});

test("a face is found to cross the same masonry as by comparing it with every cell", () => {
  const roofs = layOut(room(12), "full").placements.flatMap((p) =>
    p.group === "roof" && "facets" in p ? [p] : [],
  );
  const slope: PlaneDistance = ([x, , z]) => 6 + 0.1 * x - z;
  const beyond: PlaneDistance = ([x, y]) => x + y - 9;
  let crossed = 0;
  for (const roof of roofs) {
    // A cell can go on for ever to some sides, or to all of them.
    const cells = [
      ...roofMasonry(roof).cells,
      [beyond, slope],
      [slope, ([, , z]: Vec3) => z - 5.9],
    ];
    const masonry = new Masonry(cells);
    for (const { points } of roof.facets)
      for (const tolerance of [1e-9, 1e-5])
        for (let from = 0; from <= cells.length; from += 7) {
          const at = cells.findIndex(
            (cell, i) => i >= from && crossesMasonry(points, [cell], tolerance),
          );
          expect(masonry.firstCrossed(points, tolerance, from) ?? -1).toBe(at);
          if (at >= 0) crossed++;
        }
  }
  expect(crossed).toBeGreaterThan(100);
});
