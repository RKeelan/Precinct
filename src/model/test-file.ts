/** A small building file that resolves with no findings, for tests to change one thing in. */

import type { BuildingEntry, BuildingFile, Plot } from "../format/building.ts";
import { parseBuilding } from "../format/parse.ts";
import { type ResolveResult, resolve } from "./resolve.ts";

export function testFile(): BuildingFile {
  return {
    version: 1,
    id: "test",
    types: {
      walls: {
        stone: { construction: "masonry", thickness: 0.5 },
        neighbour: { construction: "masonry", thickness: 0.5, party: true },
      },
      openings: { door: { width: 1, height: 2, kind: "door" } },
      fixtures: { stool: { kind: "seat", diameter: 0.4, height: 0.5 } },
    },
    defaults: { wall: "stone" },
    plot: {
      outline: { rect: [0, 0, 40, 40] },
      frontage: [0],
      levels: { yard: 0 },
    },
    buildings: {
      house: {
        origin: [10, 10],
        levels: { ground: 0, first: 3 },
        divisions: {
          bays: { from: [0, 0], to: [8, 0], pattern: [{ count: 4 }] },
        },
        spaces: {
          hall: {
            level: "ground",
            outline: { rect: [0, 0, 8, 5] },
            edges: "stone",
            ceiling: { kind: "flat", top: 2.8 },
          },
        },
        roofs: {
          roof: {
            kind: "pitched",
            over: "hall",
            eaves: 3,
            slopes: [40, null, 40, null],
          },
        },
      },
    },
  };
}

/** The test file after a change to it, to its plot or to its building `house`. */
export function changed(
  change: (file: BuildingFile, house: BuildingEntry, plot: Plot) => void,
): BuildingFile {
  const file = testFile();
  const house = file.buildings?.house;
  if (house === undefined) throw new Error("the test file has no house");
  change(file, house, file.plot);
  return file;
}

/** Resolves a file that must match the schema. */
export function resolved(file: BuildingFile): ResolveResult {
  const parsed = parseBuilding(file);
  if (!parsed.ok) {
    throw new Error(
      `the file does not match the schema: ${JSON.stringify(parsed.findings)}`,
    );
  }
  return resolve(parsed.file);
}

/** The findings of a file, each as `path: message (feature)`, with `warning: ` before a warning's message. */
export function findingsOf(file: BuildingFile): string[] {
  return resolved(file).findings.map(
    (f) =>
      `${f.path}: ${f.severity === "warning" ? "warning: " : ""}${f.message}${f.feature === undefined ? "" : ` (${f.feature})`}`,
  );
}
