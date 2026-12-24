import { expect, test } from "bun:test";
import tank from "../../examples/distribution-tank.building.json";
import baths from "../../examples/public-baths.building.json";
import { checkBuilding } from "../check.ts";
import { parseBuilding } from "../format/parse.ts";
import type { Model } from "../look.ts";
import plain from "../looks/plain/index.ts";
import { resolve } from "../model/resolve.ts";
import type { BuildingModel } from "../model/types.ts";
import { inRing } from "./arrangement.ts";
import { buildLayout } from "./build.ts";
import { buildExteriors } from "./exterior.ts";
import { layOut } from "./index.ts";
import { trianglesOf } from "./test-closure.ts";
import { exteriorSteps, once, testExteriorLayouts } from "./test-exteriors.ts";

function buildingOf(file: unknown) {
  expect(checkBuilding(JSON.stringify(file))).toEqual([]);
  const parsed = parseBuilding(file);
  if (!parsed.ok) throw new Error("Invalid example");
  return resolve(parsed.file).building;
}

function fullModel(building: BuildingModel) {
  const layout = layOut(building, "full");
  const full = buildLayout(layout, plain);
  expect(full.missing).toEqual([]);
  return { layout, full };
}

function checkExterior(
  model: Model,
  triangles: number,
  materials: number,
  visible: string[],
  hidden: string[],
) {
  const features = new Set(model.pieces.map((p) => p.feature));
  for (const name of visible) expect(features.has(name), name).toBe(true);
  for (const name of hidden) expect(features.has(name), name).toBe(false);
  expect(
    model.pieces.reduce((sum, p) => sum + p.count / 3, 0),
  ).toBeLessThanOrEqual(triangles);
  expect(Object.keys(model.buffers).length).toBeLessThanOrEqual(materials);
}

/** What the baths have indoors. */
const inside = [
  "alveus",
  "labrum",
  "cold-boiler",
  "hot-boiler",
  "warm-boiler",
  "brazier",
  "cold-door",
];

const theBaths = once(() => buildingOf(baths));

test("the baths have their fittings and a pool below the floor at full detail", () => {
  const { full } = fullModel(theBaths());
  const features = new Set(full.pieces.map((p) => p.feature));
  for (const name of inside) expect(features.has(name), name).toBe(true);
  const pool = trianglesOf(
    full.buffers,
    full.pieces.filter((p) => p.material === "water"),
  );
  expect(
    pool.some(
      ({ corners }) =>
        corners.every((p) => Math.abs(p[2] + 0.56) < 1e-5) &&
        inRing(
          [5.6, 24.5],
          corners.map(([x, y]) => [x, y]),
        ),
    ),
  ).toBe(true);
});

const exteriors = exteriorSteps(theBaths);
testExteriorLayouts(exteriors);

test("the baths retain the open colonnades and roof tank but hide the vaulted rooms", () => {
  const { near, mid } = exteriors.pair();
  const outside = [
    "fountain",
    "cistern",
    "court-door",
    "west-shopfront",
    "east-shopfront",
    "second-entrance",
  ];
  for (const model of [near, mid]) {
    const bays = new Set(
      model.pieces
        .filter((p) => p.part === "reveal" && p.feature.includes(":bay-"))
        .map((p) => p.feature),
    );
    expect(bays.size).toBe(10);
  }
  checkExterior(near, 13000, 16, outside, inside);
  checkExterior(mid, 800, 10, outside, inside);
});

test("the distribution pipes pass through both the drum and brick front clear of the pilasters", () => {
  const building = buildingOf(tank);
  const { layout } = fullModel(building);
  const { near, mid } = buildExteriors(building, plain);
  const outlets = ["west-outlet", "main-outlet", "east-outlet"];
  const piers = layout.placements.filter((p) => p.group === "support");
  expect(piers).toHaveLength(4);
  for (const name of outlets) {
    const p = layout.placements.find((q) => q.feature === name);
    if (p?.group !== "opening") throw new Error(name);
    expect(p.hole.through).toBe(true);
    expect(p.hole.head).toBe("circle");
    const [x, y, z] = p.frame.origin;
    expect(y).toBeCloseTo(1.5);
    expect(y + p.hole.depth).toBeCloseTo(3.7);
    expect(z).toBeCloseTo(name === "main-outlet" ? 0.42 : 0.02);
    const radius = Math.max(...p.hole.front.map(([u]) => u));
    for (const pier of piers)
      expect(Math.abs(x - pier.frame.origin[0])).toBeGreaterThan(
        radius + pier.bounds.max[0],
      );
  }
  const outside = [
    ...outlets,
    "left-slit",
    "right-slit",
    "access",
    "transom",
    "inlet",
    "arcade-0",
    "arcade-1",
    "arcade-2",
  ];
  const enclosed = ["screen", "sluice", "left-divider", "right-divider"];
  checkExterior(near, 6000, 12, outside, enclosed);
  checkExterior(mid, 400, 8, outside, enclosed);
});
