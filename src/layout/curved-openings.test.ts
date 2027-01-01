/** Openings in curved walls, wherever they stand along the curve. */

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { checkBuilding } from "../check.ts";
import type { Layout, Model, Vec3 } from "../look.ts";
import { randomOf } from "./test-coverage.ts";
import { contextOf } from "./context.ts";
import { inRing } from "./arrangement.ts";
import { direction, left, type Point } from "../model/vector.ts";
import type { Lod } from "./facet.ts";
import { holeFaces, holeFrame, holePoint, type Mouth } from "./holes.ts";
import { exteriorLayout, layOut } from "./index.ts";
import { Shell } from "./shell.ts";
import { makeWalls } from "./walls.ts";
import { modelOf } from "./test-outdoor.ts";
import { shellGaps, trianglesOf } from "./test-closure.ts";
import { newell } from "../mesh/vec3.ts";
import { overlappingFaces } from "./test-overlaps.ts";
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
          : Math.min(...depths(frame.mouths?.back, x, frame.depth)) - 0.01;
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

/**
 * The openings whose flat plane, at the back of a recess or, where `filled`, at the filling, does not
 * lie more than `least` within the wall across the whole of the hole.
 */
function shallows(
  model: BuildingModel,
  lod: Lod,
  { filled = false, least = 0.01 } = {},
): string[] {
  const context = contextOf(model, lod);
  return context.placed.flatMap((placed) => {
    const { filling, back, inset, through, mouths } = holeFrame(
      context,
      placed,
    );
    if (mouths === undefined || (through && !filled)) return [];
    const half = Math.max(...filling.map(([x]) => x));
    const depths = (mouth: Mouth[] = []) =>
      mouth.flatMap(({ facets }) =>
        facets.flatMap((f) =>
          [Math.max(f.lo, -half), Math.min(f.hi, half)].map(f.depth),
        ),
      );
    const outer = Math.max(...depths(mouths.front));
    const inner = Math.min(...(back ? depths(mouths.back) : [Infinity]));
    return inset - outer > least && inner - inset > least
      ? []
      : [`${lod}: ${placed.opening.id} is ${(inset - outer).toFixed(3)} deep`];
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

/** Where a round room's wall stands: about the room, or cut from a square mass that holds it. */
type Ground = "wall" | "mass";

/** A round room with an opening of its own beside its door. */
function rotunda(
  radius: number,
  thickness: number,
  ground: Ground,
  opening: Record<string, unknown>,
  rect?: [number, number, number, number],
) {
  const file = court(shallow);
  const { house } = file.buildings;
  const side = 2 * (radius + thickness);
  const outline = { circle: [0, 0, radius] };
  const room = {
    level: "ground",
    outline,
    ceiling: { kind: "flat", top: 3 },
    ...(ground === "mass"
      ? { edges: "open" }
      : { edges: { wall: { construction: "masonry", thickness } } }),
  };
  const mass = {
    outline: { rect: rect ?? [-side / 2, -side / 2, side, side] },
    bottom: 0,
    top: 3.5,
    construction: "masonry",
  };
  // The door faces a flat side of the mass, on the far side of the room from the other opening.
  const door = {
    on: "room",
    edge: 0,
    at: rounded((3 * Math.PI * radius) / 2),
    width: 0.8,
    height: 2,
    kind: "door",
    entrance: true,
  };
  Object.assign(house, {
    spaces: { room },
    openings: { x: { on: "room", edge: 0, ...opening }, door },
    ...(ground === "mass"
      ? { masses: { mass } }
      : { roofs: { roof: { kind: "flat", outline, eaves: 3.3 } } }),
  });
  return file;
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

describe("an opening that does not fit in its curved wall is refused", () => {
  const messages = (file: unknown) =>
    checkBuilding(JSON.stringify(file)).map(({ message }) => message);
  const window = { width: 1, height: 1.3, sill: 1, kind: "window" };

  const tooWide = (kind = "opening") =>
    `the ${kind} is too wide for the curve of its wall; make it narrower`;

  test("where its jambs pass outside the inner face", () => {
    const wide = (width: number) =>
      messages(rotunda(1.12, 0.25, "wall", { ...window, at: 2, width }));
    expect(wide(1.9)).toEqual([]);
    expect(wide(2.05)).toEqual([tooWide()]);
  });

  /** A window 0.6 m wide at its filling, and wider at one of its faces. */
  const splayed = (face: "front" | "back", width: number) => ({
    ...window,
    width: 0.6,
    [face]: { width, height: 1.5, drop: 0.1 },
  });

  test("by its width at each face, where the two differ", () => {
    // The inner face's radius is 1.25 m, and the outer face's 2.75 m.
    const port = (at: "front" | "back", face: string) =>
      messages(rotunda(2, 1.5, "wall", { ...splayed(at, 2.7), at: 3, face }));
    expect(port("front", "outside")).toEqual([]);
    expect(port("back", "inside")).toEqual([]);
    expect(port("front", "inside")).toEqual([tooWide()]);
    expect(port("back", "outside")).toEqual([tooWide()]);
  });

  test("where it meets the next one, by their widths at each face", () => {
    const pair = (at: "front" | "back") => {
      const opening = splayed(at, 1.6);
      const file = rotunda(2, 1.5, "wall", { ...opening, at: 1.5 });
      Object.assign(file.buildings.house.openings, {
        y: { on: "room", edge: 0, ...opening, at: 2.9 },
      });
      return messages(file);
    };
    expect(pair("front")).toEqual([]);
    expect(pair("back")).toEqual([
      'the opening\'s cut meets the cut of opening "x"',
    ]);
  });

  test("where a recess's back comes out of the inner face", () => {
    const recess = (depth: number) =>
      messages(
        rotunda(2, 0.4, "wall", { at: 3, width: 1.4, height: 1, depth }),
      );
    expect(recess(0.2)).toEqual([]);
    expect(recess(0.32)).toEqual([
      "the recess is too deep for the curve of its wall; make it narrower or shallower",
    ]);
  });

  test("where a recess leaves no room in the wall for a flat back", () => {
    const recess = (width: number, face: string) =>
      messages(
        rotunda(2, 0.4, "wall", { at: 3, width, height: 1, depth: 0.1, face }),
      );
    expect(recess(2.4, "inside")).toEqual([]);
    expect(recess(2.6, "inside")).toEqual([tooWide("recess")]);
    expect(recess(2.6, "outside")).toEqual([tooWide("recess")]);
  });

  test("where it meets a recess in the other face, by how deep each lies", () => {
    const both = (depth: number) => {
      const recess = { at: 3, width: 1.6, height: 1, depth };
      const file = rotunda(3, 0.5, "wall", { ...recess, face: "inside" });
      Object.assign(file.buildings.house.openings, {
        y: { on: "room", edge: 0, ...recess, face: "outside" },
      });
      return messages(file);
    };
    expect(both(0.15)).toEqual([]);
    expect(both(0.22)).toEqual([
      'the opening\'s cut meets the cut of opening "x"',
    ]);
  });

  test("where it meets the next one at the inner face", () => {
    const pair = (between: number) => {
      const file = rotunda(1.5, 0.6, "wall", { ...window, at: 1.5 });
      Object.assign(file.buildings.house.openings, {
        y: { on: "room", edge: 0, ...window, at: 1.5 + between },
      });
      return messages(file);
    };
    expect(pair(1.4)).toEqual([]);
    expect(pair(1.2)).toEqual([
      'the opening\'s cut meets the cut of opening "x"',
    ]);
  });

  const meeting = 'the opening\'s cut meets the cut of opening "x"';

  test("where offset recesses intersect near a jamb on different axes", () => {
    const pair = (at: number) => {
      const file = rotunda(3, 0.5, "wall", {
        at: 3,
        width: 3,
        height: 1,
        depth: 0.38,
        face: "inside",
      });
      Object.assign(file.buildings.house.openings, {
        y: {
          on: "room",
          edge: 0,
          at,
          width: 0.8,
          height: 1,
          depth: 0.15,
          face: "outside",
        },
      });
      return messages(file);
    };
    expect(pair(4.35)).toEqual([meeting]);
    expect(pair(5.2)).toEqual([]);
  });

  test("where cuts meet across the start of a circle", () => {
    const pair = (first: number, second: number, sill = 0) => {
      const port = { width: 1, height: 1 };
      const file = rotunda(1.5, 0.6, "wall", { ...port, at: first });
      Object.assign(file.buildings.house.openings, {
        y: { on: "room", edge: 0, ...port, at: second, sill },
      });
      return messages(file);
    };
    expect(pair(1.9, 3)).toEqual([meeting]);
    expect(pair(0.55, 8.875)).toEqual([meeting]);
    expect(pair(0.55, 8.875, 1)).toEqual([]);
    expect(pair(0.6, 8.68)).toEqual([]);
  });

  test("where openings splayed towards opposite faces meet at the inner face", () => {
    const pair = (at: number) => {
      const port = { width: 0.3, height: 1.4, inset: 0.75 };
      const wide = { width: 1.6, height: 1.4 };
      const file = rotunda(2, 1.5, "wall", { ...port, at: 1.5, front: wide });
      Object.assign(file.buildings.house.openings, {
        y: { on: "room", edge: 0, ...port, at, back: wide },
      });
      return messages(file);
    };
    expect(pair(3.3)).toEqual([]);
    expect(pair(2.7)).toEqual([meeting]);
  });

  test("where a splay reaches a recess before narrowing at the filling", () => {
    const pair = (inset: number) => {
      const file = rotunda(3, 1, "wall", {
        at: 3,
        width: 0.4,
        height: 1.4,
        front: { width: 2, height: 1.4 },
        inset,
      });
      Object.assign(file.buildings.house.openings, {
        y: {
          on: "room",
          edge: 0,
          at: 3.75,
          width: 0.6,
          height: 1.4,
          depth: 0.5,
          face: "inside",
        },
      });
      return messages(file);
    };
    expect(pair(0.4)).toEqual([]);
    expect(pair(0.8)).toEqual([meeting]);
  });

  test("where two angled openings meet on a mass's flat exterior", () => {
    const pair = (width: number, face: string) => {
      const size = face === "outside" ? "front" : "back";
      const port = {
        width: 0.3,
        height: 1.4,
        [size]: { width, height: 1.4 },
        face,
      };
      const file = rotunda(2, 0.5, "mass", { ...port, at: 2.642 });
      Object.assign(file.buildings.house.openings, {
        y: { on: "room", edge: 0, ...port, at: 3.642 },
      });
      return messages(file);
    };
    for (const face of ["outside", "inside"]) {
      expect(pair(1.2, face)).toEqual([]);
      expect(pair(1.28, face)).toEqual([meeting]);
    }
  });

  test("where a recess is cut from the deeper jamb of an angled masonry face", () => {
    const pair = (depth: number) => {
      const port = { at: 2.642, height: 1 };
      const file = rotunda(2, 0.5, "mass", { ...port, width: 1, depth: 0.2 });
      Object.assign(file.buildings.house.openings, {
        y: { on: "room", edge: 0, ...port, width: 0.3, depth, face: "inside" },
      });
      return messages(file);
    };
    expect(pair(0.2)).toEqual([]);
    expect(pair(0.35)).toEqual([meeting]);
  });

  test("where a hole in a mass is wider than the room at its curved face", () => {
    const port = { at: rounded(Math.PI), width: 0.8, height: 1.4 };
    const wide = { width: 4.2, height: 1.4 };
    expect(messages(rotunda(2, 0.5, "mass", { ...port, back: wide }))).toEqual([
      tooWide(),
    ]);
    expect(
      messages(
        rotunda(2, 0.5, "mass", { ...port, face: "inside", front: wide }),
      ),
    ).toEqual([tooWide()]);
  });

  test("a hole in a mass can be wider than the room at its flat face", () => {
    const port = { at: rounded(Math.PI / 2), width: 0.8, height: 1.4 };
    const wide = { width: 2.6, height: 1.4 };
    const rect: [number, number, number, number] = [-1.5, -1.25, 3, 2.5];
    for (const opening of [
      { ...port, front: wide },
      { ...port, face: "inside", back: wide },
    ]) {
      const file = rotunda(1, 0.25, "mass", opening, rect);
      expect(messages(file)).toEqual([]);
      expect(shellGaps(layOut(modelOf(file), "full"))).toEqual([]);
    }
  });

  test("where only the nearer jamb can run past the start of a semicircle", () => {
    const nearStart = (at: number) => {
      const file = rotunda(2, 0.5, "mass", {
        at,
        width: 0.3,
        height: 1.4,
        front: { width: 1.26, height: 1.4 },
      });
      const { spaces, openings } = file.buildings.house;
      const outline = {
        points: [
          [1, 1.732, 2],
          [-1, -1.732, 2],
        ],
      };
      Object.assign(spaces, {
        room: {
          level: "ground",
          outline,
          edges: "open",
          ceiling: { kind: "flat", top: 3 },
        },
      });
      Object.assign(openings, {
        door: {
          on: "room",
          edge: 1,
          at: 1.047,
          width: 0.8,
          height: 2,
          kind: "door",
          entrance: true,
        },
      });
      return messages(file);
    };
    expect(nearStart(0.5)).toEqual([]);
    expect(nearStart(0.38)).toEqual([
      "the opening runs beyond the end of its edge",
    ]);
  });

  test("where a jamb runs into the wall at the end of the curve", () => {
    // The room is a half circle, closed by a straight wall 0.4 m thick.
    const beside = (at: number) => {
      const file = court(shallow);
      const { house } = file.buildings;
      const ends = [
        [2.7, 0, 2.7],
        [-2.7, 0],
      ];
      const door = { ...house.openings.back, edge: 1, at: 2.7, kind: "door" };
      Object.assign(house, {
        spaces: {
          room: {
            level: "ground",
            outline: { points: ends },
            ceiling: { kind: "flat", top: 3 },
          },
        },
        openings: {
          x: { ...window, on: "room", edge: 0, at, width: 2.2 },
          door: { ...door, on: "room" },
        },
        roofs: {
          roof: { kind: "flat", outline: { points: ends }, eaves: 3.3 },
        },
      });
      return messages(file);
    };
    expect(beside(1.6)).toEqual([]);
    expect(beside(1.4)).toEqual([
      "the opening is not clear of the end of its wall",
    ]);
  });
});
describe("an opening in a round room", () => {
  const splay = { width: 2, height: 2.2, drop: 0.1 };
  test.each([
    ["the arch crosses the ceiling", { height: 2.1 }, true],
    ["only the back crosses it", { back: splay }, true],
    [
      "the front faces the room and crosses it",
      { face: "inside", front: splay },
      true,
    ],
    ["only the outside face crosses it", { front: splay }, false],
    [
      "the dropped sill puts the crown at the ceiling",
      { back: { ...splay, drop: 0.2 } },
      false,
    ],
  ] as const)("the top of a flat ceiling when %s", (_, change, exposed) => {
    const file = rotunda(3.4, 0.5, "wall", {
      at: 5,
      width: 1.3,
      height: 1.8,
      sill: 1,
      head: "pointed",
      ...change,
    });
    expect(checkBuilding(JSON.stringify(file))).toEqual([]);
    const layout = layOut(modelOf(file), "full");
    expect(shellGaps(layout)).toEqual([]);
    const cast = caster(layout as unknown as Model);
    const above = cast([0, 0, 3.1], [0, 0, -1]);
    expect(above?.piece.part).toBe("ceiling");
    expect((above?.normal[2] ?? 0) > 0).toBe(exposed);
    const below = cast([0, 0, 2.9], [0, 0, 1]);
    expect(below?.piece.part).toBe("ceiling");
    expect(below?.normal[2]).toBeLessThan(0);
  });

  const randomRotunda = (random: () => number) => {
    const between = (a: number, b: number) => rounded(a + (b - a) * random());
    const pick = <T>(...of: T[]) => of[Math.floor(random() * of.length)] as T;
    const radius = between(1, 4);
    const width = between(0.3, Math.min(3, 1.9 * radius));
    const kind = pick<Record<string, unknown>>(
      {},
      { kind: "window", sill: 0.7 },
      {
        sill: 0.7,
        depth: pick(0.05, 0.1, 0.2),
        face: pick("outside", "inside"),
      },
    );
    const at = rounded(between(0.5, 2.5) * radius);
    const head = pick("flat", "flat", "round");
    const opening = { at, width, height: 1.6, head, ...kind };
    // Only a recess can be cut into a mass from the room, since a hole would not reach daylight.
    const ground = kind.face === "inside" ? pick("wall", "mass") : "wall";
    return { radius, thickness: between(0.2, 0.6), ground, opening } as const;
  };

  test.each([1, 2, 3, 4])("is cut whole, in random rooms (%i)", (seed) => {
    const random = randomOf(seed * 2221);
    let valid = 0;
    for (let i = 0; i < 8; i++) {
      const room = randomRotunda(random);
      const file = rotunda(
        room.radius,
        room.thickness,
        room.ground,
        room.opening,
      );
      if (checkBuilding(JSON.stringify(file)).length > 0) continue;
      valid++;
      const model = modelOf(file);
      const layout = layOut(model, "full");
      const found = [
        ...blockages(model, layout, "full"),
        ...slots(model, layout, "full"),
        ...shallows(model, "full"),
      ];
      expect(found, JSON.stringify(room)).toEqual([]);
    }
    expect(valid).toBeGreaterThan(4);
  });

  test.each(["flat", "segmental", "round", "pointed"])(
    "is cut whole where it has a %s head and is splayed towards both faces",
    (head) => {
      // At both faces the pointed arch springs from the sill.
      const size =
        head === "pointed"
          ? { width: 2.5, height: 2.165, drop: 0.1 }
          : { width: 3.2, height: 2.2, drop: 0.1 };
      const opening = {
        at: 5,
        width: 2,
        height: 2,
        sill: 0.5,
        head,
        ...(head === "segmental" ? { rise: 0.4 } : {}),
        front: size,
        back: size,
      };
      const file = rotunda(3.4, 0.5, "wall", opening);
      expect(checkBuilding(JSON.stringify(file))).toEqual([]);
      const model = modelOf(file);
      expect(slots(model, layOut(model, "full"), "full")).toEqual([]);
    },
  );

  const window = { at: 5, width: 2, height: 2, sill: 0.5, kind: "window" };

  test.each([
    [undefined, 3.15],
    [0.06, Math.sqrt(3.65 ** 2 - 1.6 ** 2) - 0.06],
  ] as const)(
    "keeps a window in a wide outer splay at inset %p",
    (inset, radius) => {
      const model = modelOf(
        rotunda(3.4, 0.5, "wall", {
          ...window,
          front: { width: 3.2, height: 2.2, drop: 0.1 },
          ...(inset === undefined ? {} : { inset }),
        }),
      );
      const layout = layOut(model, "full");
      const pane = layout.placements.find(
        (p) => p.feature === "x" && p.group === "opening",
      );
      if (pane?.group !== "opening") throw new Error("Missing window");
      const [x, y] = pane.frame.origin;
      expect(Math.hypot(x, y) - pane.hole.inset).toBeCloseTo(radius, 3);
      expect(shellGaps(layout)).toEqual([]);
    },
  );

  test.each([
    ["outside", 3.2, 2.2],
    ["inside", 2.2, 3.2],
    ["outside", 3.2, 3.2],
    ["inside", 3.2, 3.2],
    ["outside", 3.9, 2.2],
    ["inside", 4.2, 2.7],
  ] as const)(
    "keeps the sill facing up from the %s with %p and %p m splays",
    (face, front, back) => {
      const model = modelOf(
        rotunda(3.4, 0.5, "wall", {
          ...window,
          face,
          front: { width: front, height: 2 },
          back: { width: back, height: 2 },
        }),
      );
      const layout = layOut(model, "full");
      const sill = trianglesOf(
        layout.buffers,
        layout.pieces.filter((p) => p.feature === "x" && p.wallPart === "sill"),
      );
      expect(sill.length).toBeGreaterThan(0);
      for (const { corners } of sill)
        expect(newell(corners)[2]).toBeGreaterThan(0);
      expect(overlappingFaces(layout as unknown as Model)).toEqual([]);
      expect(shellGaps(layout)).toEqual([]);
    },
  );

  test("reports an inner splay whose jamb would cut back through the wall", () => {
    const model = modelOf(
      rotunda(3.4, 0.5, "wall", {
        ...window,
        back: { width: 4.8, height: 2 },
      }),
    );
    expect(() => layOut(model, "full")).toThrow(
      "a splayed opening without room for a flat filling in a curved wall",
    );
  });

  test("allows an empty cut with a redundant front across a thin wall", () => {
    const model = modelOf(
      rotunda(2, 0.2, "wall", {
        at: 3,
        width: 2,
        height: 2,
        sill: 0.5,
        front: { width: 2, height: 2 },
      }),
    );
    expect(shellGaps(layOut(model, "full"))).toEqual([]);
  });

  test("joins a sill to both jambs when the front is 1 mm narrower than the filling", () => {
    const model = modelOf(
      rotunda(3.4, 0.5, "wall", {
        ...window,
        front: { width: 1.999, height: 2.2, drop: 0.1 },
        back: { width: 2.2, height: 2 },
      }),
    );
    expect(shellGaps(layOut(model, "full"), 1e-4)).toEqual([]);
  });

  test("keeps the springing of a splayed arch at or above the sill", () => {
    // The rise at each face is 100.8 mm, within 1 mm of the available 100 mm.
    const size = { width: 2.52, height: 0.1, drop: 0.1 };
    const model = modelOf(
      rotunda(3.4, 0.5, "wall", {
        at: 5,
        width: 2,
        height: 0.09,
        sill: 0.5,
        head: "segmental",
        rise: 0.08,
        front: size,
        back: size,
      }),
    );
    expect(shellGaps(layOut(model, "full"))).toEqual([]);
  });

  test.each([
    {
      radius: 1.5,
      thickness: 1.4,
      width: 0.6,
      depth: 0.55,
      outside: 0.7,
      inside: 3.7,
    },
    {
      radius: 2,
      thickness: 0.8,
      width: 1.6,
      depth: 0.22,
      outside: 1.6,
      inside: 2.24,
    },
  ])(
    "offset recesses that fit keep their full depth (%p)",
    ({ radius, thickness, width, depth, outside, inside }) => {
      const recess = { width, height: 1, sill: 0.7, depth };
      const file = rotunda(radius, thickness, "wall", {
        ...recess,
        at: outside,
        face: "outside",
      });
      Object.assign(file.buildings.house.openings, {
        y: { on: "room", edge: 0, ...recess, at: inside, face: "inside" },
      });
      expect(checkBuilding(JSON.stringify(file))).toEqual([]);
      const model = modelOf(file);
      for (const lod of ["full", "reduced"] as const)
        expect(shallows(model, lod, { least: recess.depth - 1e-6 })).toEqual(
          [],
        );
    },
  );

  test("a recess keeps its depth where its jamb clears the cut in the opposite face", () => {
    const recess = { height: 1, sill: 0.7 };
    const file = rotunda(2, 0.8, "wall", {
      ...recess,
      at: 1.6,
      width: 0.4,
      depth: 0.4,
      face: "outside",
    });
    const depths = () => {
      expect(checkBuilding(JSON.stringify(file))).toEqual([]);
      const model = modelOf(file);
      return (["full", "reduced"] as const).map((lod) => {
        const context = contextOf(model, lod);
        const placed = context.placed.find((p) => p.opening.id === "x");
        if (!placed) throw new Error("Missing outside recess");
        return holeFrame(context, placed).depth;
      });
    };
    const alone = depths();
    Object.assign(file.buildings.house.openings, {
      y: {
        on: "room",
        edge: 0,
        ...recess,
        at: 2.68,
        width: 1.6,
        depth: 0.3,
        face: "inside",
      },
    });
    expect(depths()).toEqual(alone);
  });

  test("is cut whole from the flat side of a mass, askew", () => {
    const opening = { at: 3.9, width: 0.8, height: 1.5, sill: 0.7, depth: 0.1 };
    const model = modelOf(rotunda(3.4, 0.4, "mass", opening));
    const layout = layOut(model, "full");
    expect(slots(model, layout, "full")).toEqual([]);
    expect(shallows(model, "full")).toEqual([]);
  });
});

describe("an opening in a gentle curve", () => {
  test.each([-0.6, 0.6])(
    "fixtures must clear the jambs of a recess in a wall with bulge %p",
    (bulge) => {
      const findings = (at: number, dimensions: object) => {
        const file = court({
          ...shallow,
          bulge,
          opening: {
            at: 6,
            width: 1.4,
            height: 1.4,
            depth: 0.2,
            face: "inside",
          },
        });
        Object.assign(file.buildings.house, {
          fixtures: {
            urn: {
              kind: "monument",
              on: "court",
              edge: 0,
              at,
              face: "inside",
              in: "court",
              height: 1,
              ...dimensions,
            },
          },
        });
        return checkBuilding(JSON.stringify(file)).map((f) => f.message);
      };
      for (const dimensions of [
        { diameter: 0.4 },
        { width: 0.4, depth: 0.4 },
      ]) {
        expect(findings(6.4, dimensions)).toEqual([]);
        expect(findings(6.6, dimensions)).toEqual([
          'the footprint lies outside space "court"',
        ]);
      }
    },
  );

  const thin = {
    back: "faceted",
    bulge: 0.6,
    thickness: 0.1,
    outside: { width: 3.2, depth: 0.028 },
    inside: { width: 4.6, depth: 0.09 },
  };
  test.each([
    {
      back: "flat",
      bulge: 0.3,
      thickness: 0.4,
      outside: { width: 0.6, depth: 0.19 },
      inside: { width: 0.6, depth: 0.19 },
      station: 6,
    },
    { ...thin, station: 6 },
    { ...thin, station: 6.6 },
  ])(
    "fixtures at $station m touch the $back backs of opposing recesses",
    ({ bulge, thickness, outside, inside, station }) => {
      const recess = { at: 6, height: 1.4, sill: 0.7 };
      const file = court({
        ...shallow,
        bulge,
        thickness: [thickness, 0.4, 0.4],
        opening: { ...recess, ...outside, face: "outside" },
      });
      const wall = { on: "court", edge: 0 };
      Object.assign(file.buildings.house.openings, {
        y: { ...wall, ...recess, ...inside, face: "inside" },
      });
      const seat = { ...wall, base: 0.9, height: 1 };
      Object.assign(file.buildings.house, {
        fixtures: {
          press: {
            ...seat,
            at: station,
            face: "outside",
            kind: "cupboard",
            width: 0.4,
            depth: 0.3,
          },
          urn: {
            ...seat,
            face: "inside",
            at: station,
            in: "court",
            kind: "monument",
            diameter: 0.4,
          },
        },
      });
      expect(checkBuilding(JSON.stringify(file))).toEqual([]);
      for (const layout of layoutsOf(modelOf(file))) {
        const cast = caster(layout as unknown as Model);
        for (const [id, back] of [
          ["press", "x"],
          ["urn", "y"],
        ] as const) {
          const fixture = layout.placements.find((p) => p.feature === id);
          if (!fixture) throw new Error(`Missing ${id}`);
          const { origin, rotation } = fixture.frame;
          const across = direction(rotation);
          const inward: Vec3 = [...left(across), 0];
          // The nearest point must touch, and no point may enter the masonry.
          let gap = Infinity;
          for (let i = -50; i <= 50; i++) {
            const x = (0.2 * i) / 50;
            const from: Vec3 = [
              origin[0] + x * across[0],
              origin[1] + x * across[1],
              origin[2] + 0.5,
            ];
            const hit = cast(from, inward);
            expect(hit?.piece.feature).toBe(back);
            const rear = id === "press" ? 0.15 : Math.sqrt(0.2 ** 2 - x ** 2);
            gap = Math.min(gap, (hit?.distance ?? Infinity) - rear);
          }
          expect(gap).toBeCloseTo(0, 4);
        }
      }
    },
  );

  test.each([0.19, 0.18])(
    "opposing recesses leave 20 mm of wall behind a %p m cut",
    (depth) => {
      const recess = { at: 6, width: 0.6, height: 1.4, sill: 0.7 };
      const file = court({
        ...shallow,
        bulge: 0.3,
        opening: { ...recess, depth, face: "outside" },
      });
      Object.assign(file.buildings.house.openings, {
        y: {
          on: "court",
          edge: 0,
          ...recess,
          depth: rounded(0.38 - depth),
          face: "inside",
        },
      });
      expect(checkBuilding(JSON.stringify(file))).toEqual([]);
      const model = modelOf(file);
      for (const layout of layoutsOf(model)) {
        const context = contextOf(model, layout.lod);
        const placed = context.placed.find((p) => p.opening.id === "x");
        if (!placed) throw new Error("Missing outside recess");
        const frame = holeFrame(context, placed);
        const cast = caster(layout as unknown as Model);
        const [u, v] = frame.y;
        for (const x of [-0.28, 0, 0.28]) {
          const outside = cast(holePoint(frame, [x, 0.7], -0.2), [u, v, 0]);
          const inside = cast(holePoint(frame, [x, 0.7], 0.8), [-u, -v, 0]);
          expect(outside?.piece.feature).toBe("x");
          expect(inside?.piece.feature).toBe("y");
          if (outside && inside)
            expect(1 - outside.distance - inside.distance).toBeCloseTo(0.02, 4);
        }
        expect(overlappingFaces(layout as unknown as Model)).toEqual([]);
        expect(shellGaps(layout)).toEqual([]);
      }
    },
  );

  /** A ray near each jamb must meet the back of its own recess first. */
  function checkJambs(file: unknown, inset: number) {
    expect(checkBuilding(JSON.stringify(file))).toEqual([]);
    const model = modelOf(file);
    for (const layout of layoutsOf(model)) {
      const context = contextOf(model, layout.lod);
      const cast = caster(layout as unknown as Model);
      for (const placed of context.placed) {
        const { opening } = placed;
        if (opening.depth === undefined) continue;
        const frame = holeFrame(context, placed);
        const x = opening.width / 2 - inset;
        for (const u of [-x, x]) {
          for (const height of [0.25, 0.75]) {
            const from = holePoint(frame, [u, opening.height * height], -0.2);
            expect(cast(from, [...frame.y, 0])?.piece.feature).toBe(opening.id);
          }
        }
      }
      expect(overlappingFaces(layout as unknown as Model)).toEqual([]);
      expect(shellGaps(layout)).toEqual([]);
    }
  }

  test("opposing recesses stay apart where the jambs overlap only on the inner curve", () => {
    const recess = { width: 1.2, height: 1.4, sill: 0.7 };
    const file = court({
      ...shallow,
      bulge: 0.3,
      opening: { ...recess, at: 7.201, depth: 0.32, face: "outside" },
    });
    Object.assign(file.buildings.house.openings, {
      y: {
        on: "court",
        edge: 0,
        ...recess,
        at: 6,
        depth: 0.06,
        face: "inside",
      },
    });
    checkJambs(file, 0.001);
  });

  test("opposing recesses with faceted backs share the available depth of a thin wall", () => {
    const recess = { at: 6, height: 1.4, sill: 0.7 };
    const file = court({
      ...shallow,
      thickness: [0.1, 0.4, 0.4],
      opening: { ...recess, width: 3.2, depth: 0.028, face: "outside" },
    });
    Object.assign(file.buildings.house.openings, {
      y: {
        on: "court",
        edge: 0,
        ...recess,
        width: 4.6,
        depth: 0.09,
        face: "inside",
      },
    });
    checkJambs(file, 0.02);
  });

  test("a tall recess faces two opposing recesses where only the wider one needs a faceted back", () => {
    const inside = {
      on: "court",
      edge: 0,
      at: 6,
      height: 0.8,
      depth: 0.045,
      face: "inside",
    };
    const file = court({
      ...shallow,
      thickness: [0.1, 0.4, 0.4],
      opening: {
        at: 6,
        width: 1.4,
        height: 2,
        sill: 0.5,
        depth: 0.04,
        face: "outside",
      },
    });
    Object.assign(file.buildings.house.openings, {
      y: { ...inside, width: 4.6, sill: 0.6 },
      z: { ...inside, width: 1.4, sill: 1.6 },
    });
    checkJambs(file, 0.02);
  });

  test.each(["outside", "inside"])(
    "is cut whole where a wide recess in its %s face leaves no room for one flat back",
    (face) => {
      for (const [at, width, own] of [
        [2, 3.2, 0.1],
        [4.4, 3.2, 0.1],
        [6, 4.6, 0.15],
        [7.3, 3.2, 0.1],
      ] as const) {
        const opening = { at, width, height: 1.4, sill: 0.7, depth: 0.05 };
        const thickness: Curve["thickness"] = [own, 0.3, 0.3];
        const file = court({
          ...shallow,
          thickness,
          opening: { ...opening, face },
        });
        expect(checkBuilding(JSON.stringify(file))).toEqual([]);
        expect(faults(file), `at ${at}`).toEqual([]);
      }
    },
  );

  test.each(["front", "back"])(
    "is filled within the wall where only its %s is splayed",
    (splayed) => {
      const size = { width: 2.4, height: 1.6, drop: 0.1 };
      const proud = [0.6, -0.6, 0.3, -0.3].flatMap((bulge) =>
        [2, 3.3, 4.6, 6].flatMap((at) => {
          const opening = { at, width: 1.6, height: 1.3, sill: 0.8 };
          const curve = { ...shallow, bulge, thickness: [0.3, 0.3, 0.3] };
          const file = court({
            ...(curve as Curve),
            opening: { ...opening, [splayed]: size },
          });
          expect(checkBuilding(JSON.stringify(file))).toEqual([]);
          const model = modelOf(file);
          return [
            ...shallows(model, "full", { filled: true, least: -1e-6 }),
            ...slots(model, layOut(model, "full"), "full"),
          ];
        }),
      );
      expect(proud).toEqual([]);
    },
  );

  test.each([1, 2])(
    "is filled within the wall as it is drawn, in random courts (%i)",
    (seed) => {
      const random = randomOf(seed * 7477);
      let valid = 0;
      for (let i = 0; i < 10; i++) {
        const curve = randomCurve(random);
        // The radius is from 60 m to 360 m.
        const bulge = rounded(
          Math.sign(curve.bulge) * (0.05 + 0.25 * random()),
        );
        const at = rounded(1.5 + 9 * random());
        const gentle: Curve = {
          ...curve,
          bulge,
          thickness: [0.16, 0.3, 0.3],
          opening: { ...curve.opening, at },
        };
        const file = court(gentle);
        if (checkBuilding(JSON.stringify(file)).length > 0) continue;
        valid++;
        const model = modelOf(file);
        const found = [
          ...faults(file),
          ...shallows(model, "full", { filled: true }),
        ];
        expect(found, JSON.stringify(gentle)).toEqual([]);
      }
      expect(valid).toBeGreaterThan(6);
    },
  );
});
