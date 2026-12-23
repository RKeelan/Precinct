/** Openings in curved walls, wherever they stand along the curve. */

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { checkBuilding } from "../check.ts";
import type { Layout, Model, Vec3 } from "../look.ts";
import { randomOf } from "./test-coverage.ts";
import { contextOf } from "./context.ts";
import { inRing } from "./arrangement.ts";
import type { Point } from "../model/vector.ts";
import type { Lod } from "./facet.ts";
import { holeFaces, holeFrame, holePoint, type Mouth } from "./holes.ts";
import { exteriorLayout, layOut } from "./index.ts";
import { Shell } from "./shell.ts";
import { makeWalls } from "./walls.ts";
import { modelOf } from "./test-outdoor.ts";
import { shellGaps } from "./test-closure.ts";
import { at, caster } from "./test-rays.ts";
import type { BuildingModel } from "../model/types.ts";

// Each court is built twice, which can take several seconds on a busy machine.
setDefaultTimeout(20_000);

const rounded = (v: number) => Math.round(v * 1000) / 1000;

interface Curve {
  /** The angle that the building is turned to, in degrees. */
  rotation: number;
  /** The curved edge's bulge, outward where it is positive. */
  bulge: number;
  /** How far the far end of each side wall lies inside the near end. */
  lean: [number, number];
  /** The thicknesses of the curved wall and the walls beside it. */
  thickness: [curved: number, right: number, left: number];
  /** The heights of the side walls. */
  tops: [right: number, left: number];
  opening: Record<string, unknown>;
}

/** A court 12 m wide, open to the sky, with an opening in its curved front wall. */
function court({ rotation, bulge, lean, thickness, tops, opening }: Curve) {
  const wall = (i: number, top: number) => ({
    wall: { construction: "masonry", thickness: thickness[i] },
    top,
  });
  return {
    version: 1,
    id: "plot",
    defaults: {
      wall: { construction: "masonry", thickness: 0.4 },
      partition: { construction: "masonry", thickness: 0.4 },
      surface: "stone",
    },
    plot: {
      outline: { rect: [-30, -30, 60, 60] },
      frontage: [0],
      surface: "grass",
    },
    buildings: {
      house: {
        origin: [0, 0],
        rotation,
        levels: { ground: 0 },
        spaces: {
          court: {
            level: "ground",
            outline: {
              points: [
                [-6, 0, bulge],
                [6, 0],
                [rounded(6 - lean[0]), 9],
                [rounded(lean[1] - 6), 9],
              ],
            },
            ceiling: "none",
            edges: [wall(0, 3), wall(1, tops[0]), wall(1, 3), wall(2, tops[1])],
          },
        },
        openings: {
          x: { on: "court", edge: 0, ...opening },
          back: {
            on: "court",
            edge: 2,
            at: 3,
            width: 1,
            height: 2,
            entrance: true,
          },
        },
      },
    },
  };
}

/**
 * The faces of the shell that lie across an opening, at some distances across it as fractions of its
 * width.
 */
function blockages(
  model: BuildingModel,
  layout: Layout,
  lod: Lod,
  places = [-0.48, -0.3, 0, 0.3, 0.48],
): string[] {
  const context = contextOf(model, lod);
  const cast = caster(layout as unknown as Model);
  return context.placed.flatMap((placed) => {
    const frame = holeFrame(context, placed);
    const { opening } = placed;
    /** How far across the wall its face lies, at a distance along the hole. */
    const depths = (mouth: Mouth[] | undefined, x: number, plane: number) =>
      mouth?.flatMap(({ facets }) =>
        facets.flatMap((f) => (f.lo <= x && x <= f.hi ? [f.depth(x)] : [])),
      ) ?? [plane];
    const direction: Vec3 = [frame.y[0], frame.y[1], 0];
    return places.flatMap((u) =>
      [0.02, 0.25, 0.5, 0.75].flatMap((v) => {
        const wider = [0.97, 1.03].map((k): Point => [
          u * opening.width * k,
          v * opening.height,
        ]);
        if (!wider.every((q) => inRing(q, frame.filling))) return [];
        const x = u * opening.width;
        const from = Math.min(...depths(frame.mouths?.front, x, 0)) - 0.02;
        const to = frame.through
          ? Math.max(...depths(frame.mouths?.back, x, frame.depth)) + 0.02
          : frame.depth - 0.01;
        const p = holePoint(frame, [x, v * opening.height], from);
        const hit = cast(p, direction);
        if (hit === undefined || hit.distance > to - from) return [];
        return [
          `${lod}: ${hit.piece.part}/${hit.piece.feature} at ${at(p, direction, hit.distance).map((x) => x.toFixed(2))}`,
        ];
      }),
    );
  });
}

/** The edges of the faces round an opening, 1 cm long or more, that no other face meets. */
function slots(model: BuildingModel, layout: Layout, lod: Lod): string[] {
  return contextOf(model, lod).placed.flatMap(({ centre, half, low, high }) => {
    const round = ([x, y, z]: Vec3) =>
      Math.hypot(x - centre[0], y - centre[1]) < half + 0.4 &&
      z > low - 0.01 &&
      z < high + 0.01;
    return shellGaps(layout, 1e-2, ({ a, b }) => round(a) && round(b)).map(
      ({ a, b, part, feature }) =>
        `${lod}: ${part}/${feature} is open from ${a.map((x) => x.toFixed(3))} to ${b.map((x) => x.toFixed(3))}`,
    );
  });
}

/** The openings that a face is cut for twice. */
function repeats(model: BuildingModel, lod: Lod): string[] {
  const context = contextOf(model, lod);
  return context.placed.flatMap((placed) => {
    const faces = holeFaces(holeFrame(context, placed)).map(({ points }) =>
      points.flatMap((p) => p.map((v) => v.toFixed(5))).join(),
    );
    return new Set(faces).size < faces.length
      ? [`${lod}: ${placed.opening.id} is cut twice from one face`]
      : [];
  });
}

/** The full model and the reduced exterior drawing. */
const layoutsOf = (model: BuildingModel) => [
  layOut(model, "full"),
  exteriorLayout(model, "reduced").layout,
];

/** What is wrong with a building's openings, in the full model and the reduced exterior drawing. */
function faults(file: unknown): string[] {
  const model = modelOf(file);
  return layoutsOf(model).flatMap((layout) => [
    ...blockages(model, layout, layout.lod),
    ...slots(model, layout, layout.lod),
    ...repeats(model, layout.lod),
  ]);
}

function randomCurve(random: () => number): Curve {
  const pick = <T>(...of: T[]) => of[Math.floor(random() * of.length)] as T;
  const between = (a: number, b: number) => rounded(a + (b - a) * random());
  const bulge = pick(1, -1) * between(0.6, 5);
  const chord = 12;
  const radius = (36 + bulge * bulge) / (2 * Math.abs(bulge));
  const length = 4 * radius * Math.atan(Math.abs(bulge) / (chord / 2));
  const width = between(0.6, 1.8);
  // Half of the openings are near an end of the wall.
  const near = between(width / 2 + 0.3, 2.2);
  const where = pick(near, rounded(length - near), between(1.5, length - 1.5));
  const kind = pick<Record<string, unknown>>(
    {},
    {},
    { kind: "door" },
    { kind: "window", sill: 0.7 },
    { sill: 0.7, depth: 0.15, face: pick("outside", "inside") },
  );
  const head = pick("flat", "flat", "segmental", "round");
  return {
    rotation: pick(0, between(-90, 90)),
    bulge,
    lean: [between(-3, 3), between(-3, 3)],
    thickness: [pick(0.3, 0.4, 0.6), pick(0.3, 0.5), pick(0.3, 0.5)],
    tops: [pick(3, 3, 1.2), pick(3, 3, 1.2)],
    opening: {
      at: where,
      width,
      height: between(1.2, 2),
      head,
      ...(head === "segmental" ? { rise: 0.3 } : {}),
      ...kind,
    },
  };
}

const passage = { at: 2.6, width: 1, height: 2 };
const shallow: Curve = {
  rotation: 31,
  bulge: 0.6,
  lean: [0.47, 0.47],
  thickness: [0.4, 0.4, 0.4],
  tops: [3, 3],
  opening: passage,
};

describe("an opening in a curved wall is cut through both of its faces", () => {
  const steep: Curve = {
    ...shallow,
    rotation: 35,
    bulge: 3.4,
    lean: [1.7, 1.7],
  };
  const cases: Record<string, Curve> = {
    "a passage on the last facet": {
      ...steep,
      opening: { ...passage, at: 0.9 },
    },
    "a passage across two facets": steep,
    "a door in a wall that is nearly straight": {
      ...shallow,
      opening: { ...passage, at: 0.9, kind: "door" },
    },
    "a passage beside a wall lower than its head": {
      ...steep,
      tops: [1.2, 1.2],
      opening: { ...passage, at: 0.9 },
    },
    "a recess across two facets": {
      ...steep,
      opening: { at: 3, width: 1.6, height: 1.4, sill: 0.7, depth: 0.15 },
    },
    "a recess nearly as deep as the wall": {
      ...steep,
      thickness: [0.3, 0.4, 0.4],
      opening: { at: 3, width: 1.6, height: 1.4, sill: 0.7, depth: 0.25 },
    },
    "a passage in a wall that curves inward": {
      ...steep,
      bulge: -3.4,
      opening: { ...passage, at: 1.6 },
    },
  };
  test.each(Object.entries(cases))("for %s", (_, curve) => {
    const file = court(curve);
    expect(checkBuilding(JSON.stringify(file))).toEqual([]);
    expect(faults(file)).toEqual([]);
  });

  test.each([1, 2, 3, 4])("in random courts (%i)", (seed) => {
    const random = randomOf(seed * 4177);
    let valid = 0;
    for (let i = 0; i < 10; i++) {
      const curve = randomCurve(random);
      const file = court(curve);
      if (checkBuilding(JSON.stringify(file)).length > 0) continue;
      valid++;
      expect(faults(file), JSON.stringify(curve)).toEqual([]);
    }
    expect(valid).toBeGreaterThan(6);
  });

  test("or is reported as not built", () => {
    const model = modelOf(court(steep));
    const holesMoved = (by: number) => {
      const context = contextOf(model, "full");
      const frames = context.placed.map((placed) => {
        const frame = holeFrame(context, placed);
        const [x, y, z] = frame.origin;
        const origin: Vec3 = [x + by * frame.y[0], y + by * frame.y[1], z];
        return { ...frame, origin };
      });
      makeWalls(context, new Shell(), frames, []);
      return context.unbuilts.map(({ feature }) => feature);
    };
    expect(holesMoved(0)).toEqual([]);
    expect(holesMoved(0.001).sort()).toEqual(["back", "x"]);
  });
});

describe("an opening that runs into other masonry is cut through the face that it opens on", () => {
  /** The half of the opening away from the start of the wall. */
  const clear = [0, 0.3, 0.48];
  test.each([1, 2])("at the end of a curved wall (%i)", (seed) => {
    const random = randomOf(seed * 6151);
    let valid = 0;
    for (let i = 0; i < 40 && valid < 6; i++) {
      const curve = randomCurve(random);
      const { width } = curve.opening as { width: number };
      // The wall beside it takes up at least 0.15 m from the corner.
      curve.opening.at = rounded(width / 2 + 0.12 * random());
      const file = court(curve);
      if (checkBuilding(JSON.stringify(file)).length > 0) continue;
      valid++;
      const model = modelOf(file);
      const blocked = layoutsOf(model).flatMap((layout) =>
        blockages(model, layout, layout.lod, clear),
      );
      expect(blocked, JSON.stringify(curve)).toEqual([]);
    }
    expect(valid).toBe(6);
  });

  test.each([2.55, 2.65, 2.9])(
    "in a mass, where its head is at %d m and the ceiling is at 2.6 m",
    (head) => {
      const file = court(shallow);
      const { spaces: _, openings, ...house } = file.buildings.house;
      const room = {
        level: "ground",
        outline: { rect: [-2, -2, 4, 4] },
        edges: "open",
        ceiling: { kind: "flat", top: 2.6 },
      };
      const x = {
        on: "room",
        edge: 0,
        at: 2,
        width: 1,
        sill: 1,
        height: rounded(head - 1),
        kind: "window",
      };
      const mass = {
        outline: { rect: [-3, -3, 6, 6] },
        bottom: 0,
        top: 4,
        construction: "masonry",
      };
      const door = { ...openings.back, on: "room", at: 2, kind: "door" };
      const model = modelOf({
        ...file,
        buildings: {
          house: {
            ...house,
            spaces: { room },
            openings: { x, door },
            masses: { mass },
          },
        },
      });
      const layout = layOut(model, "full");
      expect(blockages(model, layout, "full")).toEqual([]);
    },
  );

  test("in a straight wall whose two faces turn the corner at nearly one point", () => {
    const file = court(shallow);
    const thicknesses = [0.6, 0.25, 0.9, 0.6];
    const yard = {
      level: "ground",
      outline: {
        points: [
          [-4.048, -6.73],
          [3.876, -5.083],
          [4.81, 6.384],
          [-2.827, 4.829],
        ],
      },
      ceiling: "none",
      edges: thicknesses.map((thickness) => ({
        wall: { construction: "masonry", thickness },
        top: 3,
      })),
    };
    const x = { on: "yard", edge: 1, at: 7.3, width: 1.8, height: 2.3 };
    const back = { on: "yard", edge: 0, at: 4, width: 1, height: 2 };
    const { house } = file.buildings;
    Object.assign(house, {
      spaces: { yard },
      openings: { x, back: { ...back, entrance: true } },
    });
    expect(checkBuilding(JSON.stringify(file))).toEqual([]);
    expect(faults(file)).toEqual([]);
  });
});
