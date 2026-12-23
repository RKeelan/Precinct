/** The limits of a landmark's drawings, and what the report counts. */

import { describe, expect, test } from "bun:test";
import church from "../../examples/parish-church.building.json";
import { parseBuilding, parseLandmark } from "../format/parse.ts";
import type { ExteriorPair, Model, Piece } from "../look.ts";
import { resolve } from "../model/resolve.ts";
import { checkLimits, landmarkReport } from "./index.ts";

const parsed = parseBuilding(church);
if (!parsed.ok) throw new Error("the church does not parse");
const { building } = resolve(parsed.file);

const piece = (
  feature: string,
  material: string,
  triangles: number,
): Piece => ({
  feature,
  material,
  part: "wall",
  side: "outside",
  start: 0,
  count: 3 * triangles,
});

/** A drawing of so many triangles in so many materials. The report reads its pieces alone. */
function drawing(triangles: number, materials: number): Model {
  return {
    lod: "full",
    materials: {},
    buffers: {},
    missing: [],
    pieces: Array.from({ length: materials }, (_, i) =>
      piece("nave:0", `m${i}`, i === 0 ? triangles - materials + 1 : 1),
    ),
  };
}

// The contract's figures, by class and level.
const contract = [
  ["standard", "near", 6000, 12],
  ["standard", "mid", 400, 8],
  ["compound", "near", 13000, 16],
  ["compound", "mid", 800, 10],
] as const;

describe.each(contract)(
  "a %s %s drawing",
  (name, level, triangles, materials) => {
    const findings = (t: number, m: number) => {
      const small = drawing(20, 2);
      const pair: ExteriorPair = { near: small, mid: small };
      pair[level] = drawing(t, m);
      return checkLimits(landmarkReport(building, pair, name)).map(
        (finding) => finding.message,
      );
    };

    test("can use all of its limits", () => {
      expect(findings(triangles, materials)).toEqual([]);
    });

    test("cannot use one triangle more", () => {
      expect(findings(triangles + 1, materials)).toEqual([
        `${level} drawing: ${triangles + 1} triangles, over the ${name} limit of ${triangles}`,
      ]);
    });

    test("cannot use one material more", () => {
      expect(findings(triangles, materials + 1)).toEqual([
        `${level} drawing: ${materials + 1} materials, over the ${name} limit of ${materials}`,
      ]);
    });
  },
);

test("the class is standard unless one is given", () => {
  const pair = { near: drawing(6001, 1), mid: drawing(1, 1) };
  expect(landmarkReport(building, pair).class).toBe("standard");
  expect(checkLimits(landmarkReport(building, pair))).toHaveLength(1);
  expect(checkLimits(landmarkReport(building, pair, "compound"))).toEqual([]);
});

test("counts copies, walls and bays towards the feature the author wrote", () => {
  const model: Model = {
    ...drawing(1, 1),
    pieces: [
      piece("nave:2", "stone", 5),
      piece("nave", "paving", 1),
      piece("nave:0:bay-1", "stone", 7),
      piece("clerestory-north-0", "glass", 20),
      piece("clerestory-north-3", "stone", 30),
      piece("west-rose", "glass", 40),
      // A piece with nothing in it uses no material.
      piece("west-portal", "oak", 0),
    ],
  };
  const { near } = landmarkReport(building, { near: model, mid: model });
  expect(near).toEqual({
    triangles: 103,
    materials: 3,
    limits: { triangles: 6000, materials: 12 },
    byMaterial: { glass: 60, stone: 42, paving: 1 },
    byFeature: { "clerestory-north": 50, "west-rose": 40, nave: 13 },
  });
  expect(Object.keys(near.byFeature)).toEqual([
    "clerestory-north",
    "west-rose",
    "nave",
  ]);
});

test("a request states one of the two classes", () => {
  const request = { version: 1, building: "a.building.json" };
  for (const name of ["standard", "compound"])
    expect(parseLandmark({ ...request, class: name }).ok).toBe(true);
  expect(parseLandmark(request).ok).toBe(true);
  expect(parseLandmark({ ...request, class: "large" })).toEqual({
    ok: false,
    findings: [
      {
        category: "schema",
        path: "/class",
        message: 'must be "standard" or "compound"',
      },
    ],
  });
});
