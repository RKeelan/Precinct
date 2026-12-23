/** The placement record of every example whose exterior can be drawn. */

import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { validateBytes } from "gltf-validator";
import type { LandmarkFile } from "../format/landmark.ts";
import { writeGltf } from "../gltf/write.ts";
import { parseBuilding, parseLandmark } from "../format/parse.ts";
import { buildExteriors } from "../layout/exterior.ts";
import { highestTop } from "../bodies/interiors.ts";
import { inRing } from "../layout/arrangement.ts";
import { buildingFor, contextOf } from "../layout/context.ts";
import { UnbuiltError } from "../layout/index.ts";
import type { ExteriorPair } from "../look.ts";
import plain from "../looks/plain/index.ts";
import { distanceTo, placePoint } from "../model/region.ts";
import { resolve } from "../model/resolve.ts";
import type { BuildingModel } from "../model/types.ts";
import type { Point } from "../model/vector.ts";
import { highest } from "../walls/profiles.ts";
import {
  checkAssignments,
  checkLimits,
  checkPacked,
  checkPlacement,
  type LandmarkMember,
  landmarkReport,
  type PlacementRecord,
  placementRecord,
} from "./index.ts";
import { pack } from "./test-packed.ts";

const examples = join(import.meta.dir, "..", "..", "examples");
const files = readdirSync(examples);
const ending = ".building.json";
const names = files.flatMap((file) =>
  file.endsWith(ending) ? [basename(file, ending)] : [],
);

const read = (file: string) => Bun.file(join(examples, file)).text();

async function requestOf(name: string): Promise<LandmarkFile | undefined> {
  const file = `${name}.landmark.json`;
  if (!files.includes(file)) return undefined;
  const parsed = parseLandmark(await read(file));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.findings));
  return parsed.file;
}

interface Drawn {
  record: PlacementRecord;
  pair: ExteriorPair;
  building: BuildingModel;
  request: LandmarkFile | undefined;
}

/** The records of the examples, or why the exterior of one cannot be drawn. */
const records = new Map<string, Drawn | UnbuiltError>();
for (const name of names) {
  const parsed = parseBuilding(await read(name + ending));
  if (!parsed.ok) throw new Error(`${name} does not parse`);
  const { building } = resolve(parsed.file);
  const request = await requestOf(name);
  let pair: ExteriorPair;
  try {
    pair = buildExteriors(building, plain);
  } catch (error) {
    if (!(error instanceof UnbuiltError)) throw error;
    records.set(name, error);
    continue;
  }
  const findings = checkAssignments(building, request);
  const result = placementRecord(building, pair, request);
  if (!result.ok || findings.length > 0)
    throw new Error(
      `${name}: ${JSON.stringify(result.ok ? findings : result.findings)}`,
    );
  records.set(name, { record: result.record, pair, building, request });
}

const drawn = [...records].flatMap(([name, made]) =>
  made instanceof UnbuiltError ? [] : [{ name, ...made }],
);

test("every request is of an example that can be drawn", async () => {
  const requests = files.filter((file) => file.endsWith(".landmark.json"));
  expect(requests.length).toBeGreaterThan(0);
  for (const file of requests) {
    const name = basename(file, ".landmark.json");
    expect((await requestOf(name))?.building).toBe(name + ending);
    expect(drawn.map((made) => made.name)).toContain(name);
  }
});

test("the examples with exterior drawings are these", () => {
  expect(
    Object.fromEntries(
      drawn.map(({ name, request }) => [name, request?.class ?? "none"]),
    ),
  ).toEqual({
    "distribution-tank": "none",
    "parish-church": "standard",
    "podium-temple": "standard",
    priory: "compound",
    "public-baths": "compound",
  });
});

test.each(drawn)(
  "the drawings of $name are within its limits, and pass the check once packed",
  async ({ building, pair, request, record }) => {
    const report = landmarkReport(building, pair, request?.class);
    expect(checkLimits(report)).toEqual([]);
    const files = {
      near: await writeGltf(pair.near),
      mid: await writeGltf(pair.mid),
    };
    for (const level of ["near", "mid"] as const) {
      const { triangles, materials, byMaterial, byFeature } = report[level];
      const { info } = await validateBytes(files[level]);
      expect({ triangles, materials }).toEqual({
        triangles: info.totalTriangleCount,
        materials: info.materialCount,
      });
      for (const counts of [byMaterial, byFeature]) {
        const listed = Object.values(counts);
        expect(listed.reduce((a, b) => a + b, 0)).toBe(triangles);
        expect(listed).toEqual(listed.toSorted((a, b) => b - a));
      }
      // Every feature listed is one the author wrote, not a copy or a part of it.
      for (const id of Object.keys(byFeature)) {
        const feature = building.features.get(id);
        expect(feature, id).toBeDefined();
        expect(feature?.copyOf, id).toBeUndefined();
      }
    }
    const exported = {
      ...files,
      report: JSON.parse(JSON.stringify(report)),
      placement: JSON.parse(JSON.stringify(record)),
    };
    const packed = { near: pack(files.near), mid: pack(files.mid) };
    const check = checkPacked(exported, packed);
    expect(check.findings).toEqual([]);
    expect(check.packed).toMatchObject({
      near: {
        triangles: report.near.triangles,
        materials: report.near.materials,
      },
      mid: { triangles: report.mid.triangles, materials: report.mid.materials },
    });
  },
);

test.each(drawn)("the record of $name survives being written", ({ record }) => {
  const written = JSON.parse(JSON.stringify(record));
  expect(written).toEqual(record);
  expect(JSON.stringify(record)).not.toContain("null");
  expect(checkPlacement(written)).toEqual([]);
});

test.each(drawn)(
  "the bounds of $name hold both drawings",
  ({ record, pair }) => {
    const [min, max] = record.bounds;
    for (const { buffers } of [pair.near, pair.mid])
      for (const { positions } of Object.values(buffers))
        positions.forEach((value, i) => {
          if (
            value < (min[i % 3] as number) - 1e-9 ||
            value > (max[i % 3] as number)
          )
            throw new Error(`${value} is outside the bounds`);
        });
  },
);

function membersOf(name: string): Record<string, LandmarkMember> {
  return drawn.find((made) => made.name === name)?.record.members ?? {};
}

/**
 * The outside wall faces of each range as they are read off the plans, with the area of its floors
 * summed from the triangles of an ordinary layout and the height of its roof under the covering.
 */
const measured: Record<string, Record<string, LandmarkMember>> = {
  "parish-church": {
    church: {
      ring: [
        [10.5, 11.6],
        [28.85, 11.6],
        [28.85, 10.65],
        [31.7, 10.65],
        [31.7, 9.944],
        [32.344, 9.3],
        [33.256, 9.3],
        [33.9, 9.944],
        [33.9, 10.65],
        [34.55, 10.65],
        [34.55, 15.4],
        [37.766, 15.4],
        [40.1, 17.734],
        [40.1, 19.866],
        [37.766, 22.2],
        [29.8, 22.2],
        [29.8, 26],
        [10.5, 26],
      ],
      datum: 0.15,
      height: 30.85,
      storeys: 1,
      floorArea: 258.955,
    },
  },
  priory: {
    monastery: {
      ring: [
        [18.6, 37.6],
        [25.4, 37.6],
        [28.22, 34.78],
        [36.78, 34.78],
        [39.6, 37.6],
        [39.6, 31.6],
        [49.4, 31.6],
        [50.4, 31.6],
        [50.4, 37.6],
        [55.166, 37.6],
        [58.4, 40.834],
        [58.4, 45.166],
        [55.166, 48.4],
        [50.4, 48.4],
        [50.4, 54.4],
        [39.6, 54.4],
        [39.6, 48.4],
        [18.6, 48.4],
      ],
      datum: 0,
      height: 18.14,
      storeys: 1,
      floorArea: 452.883,
    },
    west: {
      ring: [
        [18.6, 23.4],
        [25.4, 23.4],
        [28.22, 26.22],
        [28.22, 34.78],
        [25.4, 37.6],
        [18.6, 37.6],
      ],
      datum: 0,
      height: 10.01,
      storeys: 2,
      floorArea: 169.812,
    },
    east: {
      ring: [
        [36.78, 26.22],
        [39.6, 23.4],
        [39.6, 14.6],
        [49.4, 14.6],
        [49.4, 31.6],
        [39.6, 31.6],
        [39.6, 37.6],
        [36.78, 34.78],
      ],
      datum: 0,
      height: 13.23,
      storeys: 2,
      floorArea: 273.252,
    },
    south: {
      ring: [
        [18.6, 14.6],
        [39.6, 14.6],
        [39.6, 23.4],
        [36.78, 26.22],
        [28.22, 26.22],
        [25.4, 23.4],
        [18.6, 23.4],
      ],
      datum: 0,
      height: 12.04,
      storeys: 1,
      floorArea: 167.812,
    },
    gatehouse: {
      ring: [
        [0.1, 12.6],
        [7.4, 12.6],
        [7.4, 23.4],
        [0.1, 23.4],
      ],
      datum: 0,
      height: 12.01,
      storeys: 2,
      floorArea: 76.72,
    },
  },
};

const ranges = Object.entries(measured).flatMap(([name, members]) =>
  Object.entries(members).map(([key, range]) => ({ name, key, range })),
);

test.each(ranges)(
  "$key of $name is the range measured",
  ({ name, key, range }) => {
    const made = membersOf(name)[key] as LandmarkMember;
    expect(Object.keys(membersOf(name))).toEqual(
      Object.keys(measured[name] ?? {}),
    );
    expect(made.ring).toHaveLength(range.ring.length);
    made.ring.forEach((p, i) => {
      expect(
        Math.hypot(
          p[0] - (range.ring[i]?.[0] as number),
          p[1] - (range.ring[i]?.[1] as number),
        ),
      ).toBeLessThan(0.001);
    });
    expect(made.datum).toBe(range.datum);
    expect(made.storeys).toBe(range.storeys);
    expect(made.height).toBeGreaterThan(range.height - 0.01);
    expect(made.height).toBeLessThan(range.height + 0.15);
    expect(made.floorArea).toBeCloseTo(range.floorArea, 2);
  },
);

test("the cross on a spire is above the height of its member", () => {
  const church = drawn.find((made) => made.name === "parish-church")?.record;
  const { datum, height } = membersOf("parish-church").church as LandmarkMember;
  // The spire's surface ends at 31 m, and its cross at 32 m.
  expect(datum + height).toBeGreaterThanOrEqual(31);
  expect(datum + height).toBeLessThan(31.15);
  expect(church?.bounds[1][2]).toBe(32);
});

test("a passage of the priory is its gate", () => {
  const priory = drawn.find((made) => made.name === "priory")?.record;
  expect(priory?.facing).toEqual([-1, 0]);
  expect(priory?.thresholds).toEqual({
    "gate-passage": {
      at: [0.1, 18, 0],
      out: [-1, 0],
      serves: ["monastery", "west", "east", "south", "gatehouse"],
    },
  });
});

/** How near a face a point is too close to call, curves being faceted in the record. */
const DOUBT = 0.03;

/**
 * Whether the plan is occupied at a point, from the outlines and wall centrelines as they are
 * stated: true for a building's mass, roofed space or wall above the ground, and undefined within
 * `DOUBT` of a face or where walls join.
 */
function occupiedAt(
  building: BuildingModel,
): (p: Point) => boolean | undefined {
  const context = contextOf(building, "full");
  const { plan, walls } = context.bodies;
  const ofBuilding = (id: string) => buildingFor(context, id) !== building.id;
  const outlines = [
    ...plan.masses.filter(({ id, top }) => ofBuilding(id) && top > 0.01),
    ...plan.spaces.filter(
      (space) =>
        !space.ofPlot && space.roofed && highestTop(plan, space) > 0.01,
    ),
  ].map(({ outline }) => outline);
  const lines = walls.stretches.flatMap(({ edge, bands }) => {
    const halves = bands.flatMap(({ stands, top }) => {
      if (stands.is === "open" || (top && highest(top) <= 0.01)) return [];
      const id =
        stands.source.by === "free-wall"
          ? stands.source.wall
          : stands.source.space;
      if (!ofBuilding(id)) return [];
      const { wall } = stands.is === "wall" ? stands : stands.arcade;
      return wall === undefined ? [] : [wall.thickness / 2];
    });
    return halves.length === 0 ? [] : [{ edge, half: Math.max(...halves) }];
  });
  return (p) => {
    const near = outlines.some((outline) =>
      outline.some((edge) => distanceTo(edge, p) < DOUBT),
    );
    if (outlines.some((outline) => placePoint(p, outline) === "inside"))
      return near ? undefined : true;
    let doubtful = near;
    for (const { edge, half } of lines) {
      const d = distanceTo(edge, p);
      const end = Math.min(
        Math.hypot(p[0] - edge.start[0], p[1] - edge.start[1]),
        Math.hypot(p[0] - edge.end[0], p[1] - edge.end[1]),
      );
      if (end < 2 * half + DOUBT) doubtful = true;
      else if (d < half - DOUBT) return true;
      else if (d < half + DOUBT) doubtful = true;
    }
    return doubtful ? undefined : false;
  };
}

test.each(drawn)(
  "the members of $name cover its walls, masses and roofed spaces, and nothing else",
  ({ record, building }) => {
    const occupied = occupiedAt(building);
    const rings = Object.values(record.members).map(({ ring }) => ring);
    const [xs, ys] = [0, 1].map((axis) =>
      [...rings.flat(), ...record.plot].map((p) => p[axis] as number),
    ) as [number[], number[]];
    const [x, y] = [Math.min(...xs), Math.min(...ys)];
    const [w, h] = [Math.max(...xs) - x, Math.max(...ys) - y];
    const count = { in: 0, out: 0 };
    // Steps of two irrational lengths spread the points evenly.
    for (let i = 1; i <= 6000; i++) {
      const p: Point = [
        x + w * ((i * Math.SQRT2) % 1),
        y + h * ((i * Math.sqrt(3)) % 1),
      ];
      const expected = occupied(p);
      if (expected === undefined) continue;
      count[expected ? "in" : "out"]++;
      if (rings.some((ring) => inRing(p, ring)) !== expected)
        throw new Error(`[${p}] is ${expected ? "" : "not "}occupied`);
    }
    expect(count.in).toBeGreaterThan(300);
    expect(count.out).toBeGreaterThan(300);
  },
);

test("only the street edge of a passage is a gate", () => {
  const passages = drawn.flatMap(({ name, building, request }) =>
    Object.entries(request?.thresholds ?? {}).flatMap(([key, threshold]) =>
      threshold.edge === undefined
        ? []
        : [
            {
              name,
              building,
              request: request as LandmarkFile,
              key,
              threshold,
            },
          ],
    ),
  );
  expect(passages.length).toBeGreaterThan(0);
  for (const { name, building, request, key, threshold } of passages) {
    const edges = [0, 1, 2, 3].filter(
      (edge) =>
        checkAssignments(building, {
          ...request,
          thresholds: {
            ...request.thresholds,
            [key]: { ...threshold, edge, at: undefined },
          },
        }).length === 0,
    );
    expect([name, key, edges]).toEqual([name, key, [threshold.edge as number]]);
  }
});

test("the specification quotes the request of the parish church", async () => {
  const spec = await Bun.file(
    join(import.meta.dir, "..", "..", "docs", "specs", "landmark.md"),
  ).text();
  const [, quoted] =
    /## Export request[\s\S]*?```json\n([\s\S]*?)\n```/.exec(spec) ?? [];
  const { $schema, ...request } = JSON.parse(
    await read("parish-church.landmark.json"),
  );
  expect(typeof $schema).toBe("string");
  expect(JSON.parse(quoted ?? "null")).toEqual(request);
});

test("the specification's other requests match the format", async () => {
  const spec = await Bun.file(
    join(import.meta.dir, "..", "..", "docs", "specs", "landmark.md"),
  ).text();
  const [, section = ""] = spec.split("## Export request");
  const blocks = [...section.matchAll(/```json\n([\s\S]*?)\n```/g)].map(
    ([, block]) => JSON.parse(block as string),
  );
  const parts = blocks
    .slice(1)
    .map((block) =>
      ["members", "thresholds", "crossing"].some((key) => key in block)
        ? block
        : { thresholds: block },
    );
  expect(parts.some(({ members }) => members?.hall?.region)).toBe(true);
  for (const part of parts) {
    const result = parseLandmark(
      JSON.stringify({ version: 1, building: "a.building.json", ...part }),
    );
    expect(result.ok ? [] : result.findings).toEqual([]);
  }
});
