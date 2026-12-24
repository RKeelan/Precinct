import { describe, expect, test } from "bun:test";
import { checkBuilding } from "../check.ts";
import type { BuildingFile } from "../format/building.ts";
import { readGlb } from "../gltf/read.ts";
import { writeGltf } from "../gltf/write.ts";
import { build } from "../layout/build.ts";
import { buildExteriors } from "../layout/exterior.ts";
import { contextOf } from "../layout/context.ts";
import { holesFromAbove, overlaps } from "../layout/test-outdoor.ts";
import { range } from "../layout/test-ranges.ts";
import {
  describeProblems,
  sightlineProblems,
} from "../layout/test-sightlines.ts";
import type {
  Kind,
  Look,
  Material,
  MeshBuffers,
  Model,
  OpeningPlacement,
  Rgb,
} from "../look.ts";
import plain from "../looks/plain/index.ts";
import {
  type LandmarkAssignments,
  landmarkReport,
  placementRecord,
} from "./index.ts";
import {
  drawn,
  modelOf,
  quadrangle,
  quadrangleMembers,
} from "./test-landmarks.ts";

/** A range of rooms with a passage through it, in a plot with a space of its own. */
function beside(space: object, passage = {}): BuildingFile {
  const { plot, ...rest } = range(passage);
  return {
    ...rest,
    plot: {
      ...plot,
      levels: { ground: 0 },
      spaces: { yard: { level: "ground", ceiling: "none", ...space } },
    },
  } as unknown as BuildingFile;
}

const pool = (rect: [number, number, number, number], rise: number) => ({
  pool: { outline: { rect }, rise, surface: "water" },
});

const pond = beside({ outline: { circle: [24, 4, 2.5] }, surface: "water" });

const inCourt = structuredClone(quadrangle);
Object.assign(inCourt.buildings?.quad?.spaces?.court ?? {}, {
  areas: pool([5, 5, 2, 2], -0.4),
});

/** A terrace and a basin of water 0.4 m higher, both open to the sky. */
const withTerrace = beside({ outline: { rect: [21, 1, 8, 6] } });
Object.assign(withTerrace.buildings ?? {}, {
  terrace: {
    origin: [22, 10],
    levels: { low: 0.2, high: 0.6 },
    spaces: Object.fromEntries(
      [
        { level: "low", x: 0, surface: "stone" },
        { level: "high", x: 3, surface: "water" },
      ].map(({ level, x, surface }) => [
        level,
        {
          level,
          outline: { rect: [x, 0, 3, 4] },
          edges: "open",
          ceiling: "none",
          surface,
        },
      ]),
    ),
  },
});

/** The rooms of the range, without the passage. */
const floors = { members: { range: { floors: ["store", "hall"] } } };

interface Case {
  file: BuildingFile;
  request?: LandmarkAssignments;
  /** The height of each stretch of water in the placement record. */
  heights: number[];
}

const cases: Record<string, Case> = {
  "a round pond in the open": { file: pond, heights: [0] },
  "a pond along two sides of the plot": {
    file: beside({ outline: { rect: [21, 0, 9, 4] }, surface: "water" }),
    heights: [0],
  },
  "a pool below the ground of a paved yard": {
    file: beside({
      outline: { rect: [21, 1, 8, 6] },
      surface: "stone",
      areas: pool([23, 2, 4, 3], -0.6),
    }),
    heights: [-0.6],
  },
  "a round pool below the ground of a paved yard": {
    file: beside({
      outline: { rect: [20, 1, 9, 8] },
      surface: "stone",
      areas: {
        pool: { outline: { circle: [24, 5, 3] }, rise: -0.6, surface: "water" },
      },
    }),
    heights: [-0.6],
  },
  "a pool raised above a paved yard": {
    file: beside({
      outline: { rect: [21, 1, 8, 6] },
      surface: "stone",
      areas: pool([23, 2, 4, 3], 0.4),
    }),
    heights: [0.4],
  },
  "a pool below the ground of a court": {
    file: inCourt,
    request: {
      members: quadrangleMembers,
      thresholds: { gate: { serves: ["front", "back"] } },
    },
    heights: [-0.4],
  },
  "a pool below the ground under an outdoor vault": {
    file: beside(
      { outline: { rect: [21, 1, 8, 6] }, surface: "stone" },
      {
        ceiling: { kind: "groin", springing: 1.9, top: 3 },
        areas: pool([6, 2, 2, 2], -0.3),
      },
    ),
    heights: [-0.3],
  },
  "a range that stands in water": {
    file: { ...pond, plot: { ...pond.plot, spaces: {}, surface: "water" } },
    heights: [0],
  },
};

const water = plain.materials.water as Material;
const earth = plain.materials.earth as Material;

/** The colour of the plain look's water, which lets 30% of the light through, over earth. */
const overEarth = water.colour.map(
  (c, i) => 0.7 * c + 0.3 * (earth.colour[i] as number),
) as Rgb;

describe("the exterior drawings of", () => {
  test.each(Object.entries(cases))(
    "%s",
    (_, { file, request = floors, heights }) => {
      expect(checkBuilding(JSON.stringify(file))).toEqual([]);
      const [model, pair] = drawn(file);
      expect(pair.near.materials.water).toMatchObject({
        opacity: 1,
        alpha: "opaque",
        roughness: water.roughness,
      });
      pair.near.materials.water?.colour.forEach((c, i) => {
        expect(c).toBeCloseTo(overEarth[i] as number, 6);
      });
      expect(pair.mid.materials.water).toEqual(
        pair.near.materials.water as Material,
      );
      for (const drawing of [pair.near, pair.mid])
        expect(
          describeProblems(sightlineProblems(model, drawing, { rays: 30 })),
        ).toEqual([]);
      expect(overlaps(pair)).toEqual([[], []]);
      // The receiver leaves out its own ground here, so a hole would show what lies under the town.
      const { plot } = contextOf(model, "full");
      for (const drawing of [pair.near, pair.mid])
        expect(holesFromAbove(drawing, plot)).toEqual([]);

      const { near, mid } = landmarkReport(model, pair, "standard");
      expect(near.materials).toBeLessThanOrEqual(near.limits.materials);
      expect(mid.materials).toBeLessThanOrEqual(mid.limits.materials);
      expect(mid.materials).toBeLessThanOrEqual(near.materials);

      const result = placementRecord(model, pair, request);
      if (!result.ok) throw new Error(JSON.stringify(result.findings));
      expect(
        result.record.coverage
          .filter(({ layer }) => layer === "water")
          .map(({ outer }) => outer[0]?.[2]),
      ).toEqual(heights);
    },
  );
});

test("makes the riser beside raised water opaque too", () => {
  const { near, mid } = buildExteriors(modelOf(withTerrace), plain);
  for (const { pieces, materials } of [near, mid]) {
    const parts = pieces.filter((p) => p.material === "water");
    expect(new Set(parts.map((p) => p.part))).toEqual(
      new Set(["floor", "riser"]),
    );
    expect(materials.water).toMatchObject({ opacity: 1, alpha: "opaque" });
  }
});

describe("surfaces in exterior drawings", () => {
  const model = modelOf(pond);
  const withWater = (change: Partial<Material>, more?: object): Look => ({
    ...plain,
    materials: { ...plain.materials, water: { ...water, ...change }, ...more },
  });
  const texture = {
    metres: 1,
    draw: (size: number) => new Uint8ClampedArray(size * size * 4).fill(255),
  };
  const emissive = { colour: [0.2, 0.4, 0.6] as Rgb, strength: 4 };
  /** The values of the water in the file of a drawing. */
  const written = async (drawing: Model) =>
    readGlb(await writeGltf(drawing, {})).materials.find(
      ({ name }) => name === "water",
    )?.values;
  /** The water of both drawings, which is the same. */
  const drawnWater = (look: Look) => {
    const { near, mid } = buildExteriors(model, look);
    expect(near.materials.water).toEqual(mid.materials.water as Material);
    return near.materials.water;
  };

  test("leave a window transparent up close", () => {
    const glazed = structuredClone(pond);
    Object.assign(glazed.buildings?.range?.openings ?? {}, {
      light: {
        on: "hall",
        edge: 1,
        at: 3,
        sill: 1,
        width: 1,
        height: 1.2,
        kind: "window",
      },
    });
    expect(checkBuilding(JSON.stringify(glazed))).toEqual([]);
    const { near, mid } = buildExteriors(modelOf(glazed), plain);
    expect(near.materials.glass).toBe(plain.materials.glass as Material);
    expect(mid.materials.glass).toBeUndefined();
  });

  test("leave the look and its ordinary build as they are", () => {
    const look = structuredClone(plain.materials);
    buildExteriors(model, plain);
    expect(plain.materials).toEqual(look);
    expect(build(model, plain, "full").materials.water).toBe(water);
  });

  test("can blend by an explicit mode, if they have no texture", () => {
    expect(drawnWater(withWater({ alpha: "blend" }))).toEqual(
      drawnWater(plain) as Material,
    );
  });

  test("can blend a material that is solid, which keeps its own colour", () => {
    expect(drawnWater(withWater({ alpha: "blend", opacity: 1 }))).toEqual({
      ...water,
      opacity: 1,
      alpha: "opaque",
    });
  });

  test("ignore the opacity of a material that states it is opaque", async () => {
    const look = withWater({ alpha: "opaque", emissive });
    const { near, mid } = buildExteriors(model, look);
    expect(await written(mid)).toEqual(await written(near));
    expect(await written(mid)).toMatchObject({
      opacity: 1,
      "alpha mode": "OPAQUE",
    });
  });

  test("glow as brightly as they do when they are blended", () => {
    const look = withWater({ opacity: 0.5, emissive });
    expect(drawnWater(look)?.emissive).toEqual({ ...emissive, strength: 2 });
    expect(look.materials.water?.emissive).toEqual({ ...emissive });
    const dim = withWater({ opacity: 0.5, emissive: { colour: [1, 0, 0] } });
    expect(drawnWater(dim)?.emissive?.strength).toBe(0.5);
  });

  test("keep their own colour where they or the earth have a texture", () => {
    for (const look of [
      withWater({ texture }),
      withWater({}, { earth: { ...earth, texture } }),
    ])
      expect(drawnWater(look)).toMatchObject({
        colour: water.colour,
        opacity: 1,
        alpha: "opaque",
      });
  });

  test("are refused if their transparency is in a texture or a mask", () => {
    for (const change of [
      { alpha: "blend", texture },
      { alpha: "mask", texture },
      { alpha: "mask" },
    ] as const)
      expect(() => drawnWater(withWater(change))).toThrow(
        "Non-opaque near exterior material water in floor yard",
      );
  });

  test("are refused in a transparent material that a kind uses too", () => {
    const door = plain.kinds.opening?.door as Kind<OpeningPlacement>;
    const wet = (set: MeshBuffers) =>
      ({ ...set, door: set.water }) as MeshBuffers;
    const look: Look = {
      ...plain,
      kinds: {
        ...plain.kinds,
        opening: {
          ...plain.kinds.opening,
          door: {
            make: (p, { inside, outside, ...context }, buffers) =>
              door.make(
                p,
                { ...context, inside: wet(inside), outside: wet(outside) },
                wet(buffers),
              ),
          },
        },
      },
    };
    expect(() => drawnWater(look)).toThrow(
      /^Non-opaque near exterior material water in opening door$/,
    );
  });

  test("can be opaque beside a kind that is not, which is refused at middle distance", () => {
    const door = plain.kinds.opening?.door as Kind<OpeningPlacement>;
    const glazed = (set: MeshBuffers) =>
      ({ ...set, door: set.glass }) as MeshBuffers;
    const look: Look = {
      ...plain,
      kinds: {
        ...plain.kinds,
        opening: {
          ...plain.kinds.opening,
          door: {
            make: (p, context, buffers) => {
              if (context.lod === "full") return door.make(p, context, buffers);
              const { inside, outside, ...rest } = context;
              return door.make(
                p,
                { ...rest, inside: glazed(inside), outside: glazed(outside) },
                glazed(buffers),
              );
            },
          },
        },
      },
    };
    expect(() => drawnWater(look)).toThrow(
      /^Non-opaque mid exterior material glass in opening door$/,
    );
  });

  test("are refused in a transparent material that a wall is made of too", () => {
    const look = {
      ...plain,
      constructions: { ...plain.constructions, masonry: "water" },
    };
    expect(() => drawnWater(look)).toThrow(
      /^Non-opaque near exterior material water in (wall|reveal) \S+$/,
    );
  });
});
