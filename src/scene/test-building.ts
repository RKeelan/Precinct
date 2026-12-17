/** A building file for the scene tests: a turned building with a wing, on a plot with a court. */

import type { BuildingFile } from "../format/building.ts";
import { parseBuilding } from "../format/parse.ts";
import { resolve } from "../model/resolve.ts";
import type { BuildingModel } from "../model/types.ts";

export const building: BuildingFile = {
  version: 1,
  id: "test",
  types: { walls: { stone: { construction: "masonry", thickness: 0.5 } } },
  defaults: { wall: "stone" },
  plot: {
    outline: { rect: [0, 0, 40, 40] },
    frontage: [0],
    levels: { yard: 0, terrace: 0.3 },
    spaces: {
      court: {
        level: "terrace",
        outline: { rect: [0, 25, 40, 15] },
        ceiling: "none",
      },
    },
  },
  buildings: {
    house: {
      origin: [20, 5],
      rotation: 90,
      datum: 0.4,
      levels: { ground: 0, first: 3 },
      spaces: {
        hall: {
          level: "ground",
          outline: { rect: [0, 0, 8, 5] },
          edges: "stone",
          ceiling: { kind: "flat", top: 2.8 },
          areas: {
            dais: { outline: { rect: [5, 1, 2.5, 3] }, rise: 0.2 },
            step: { outline: { rect: [6, 2, 1, 1] }, rise: 0.4 },
          },
        },
      },
      openings: {
        door: {
          on: "hall",
          edge: 0,
          at: 4,
          width: 1,
          height: 2,
          kind: "door",
          entrance: true,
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
      masses: {
        plinth: {
          outline: { rect: [10, 0, 2, 2] },
          bottom: 0,
          top: 1,
          construction: "masonry",
        },
      },
      wings: {
        tower: {
          origin: [0, 6],
          levels: { stage: 0.5 },
          spaces: {
            stair: {
              level: "stage",
              outline: { rect: [0, 0, 3, 3] },
              edges: "stone",
              ceiling: { kind: "flat", top: 2.5 },
            },
          },
          roofs: {
            cap: {
              kind: "pitched",
              over: "stair",
              eaves: 3,
              slopes: [40, null, 40, null],
            },
          },
        },
      },
    },
  },
};

/** The model of the test building, after a change to a copy of it. */
export function testModel(
  change: (file: BuildingFile) => void = () => {},
): BuildingModel {
  const file = structuredClone(building);
  change(file);
  const parsed = parseBuilding(file);
  if (!parsed.ok) throw new Error("the test building does not parse");
  const result = resolve(parsed.file);
  if (!result.ok) throw new Error(JSON.stringify(result.findings));
  return result.building;
}
