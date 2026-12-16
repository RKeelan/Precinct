import { describe, expect, test } from "bun:test";
import church from "../../examples/parish-church.building.json";
import house from "../../examples/house.building.json";
import { parseBuilding } from "../format/parse.ts";
import { resolve } from "../model/resolve.ts";
import { deriveWalls } from "./derive.ts";
import { stretchNamed, wallNamed } from "./test-walls.ts";
import type { Walls } from "./types.ts";

function wallsOf(json: unknown) {
  const parsed = parseBuilding(json);
  if (!parsed.ok) throw new Error("the example does not parse");
  const resolved = resolve(parsed.file);
  if (!resolved.ok) throw new Error("the example does not resolve");
  return deriveWalls(resolved.building);
}

/** Each band of the wall named `name`, as `[base, top]` at the middle of its stretch. */
function heights(walls: Walls, name: string): [number, number][] {
  return wallNamed(walls, name).map((w) => w.heights);
}

describe("the examples' walls", () => {
  test.each([
    ["house", house],
    ["parish church", church],
  ])("the %s's walls have no findings", (_, json) => {
    expect(wallsOf(json).findings).toEqual([]);
  });

  test("the house's front gable rises to the ridge", () => {
    const { walls } = wallsOf(house);
    expect(heights(walls, "front-chamber:0")).toEqual([[2.75, 8.15]]);
    expect(heights(walls, "hall:0")).toEqual([[-0.05, 2.75]]);
    expect(heights(walls, "cellar:0")).toEqual([[-2.6, -0.05]]);
  });

  test("the house's back wall stands against the yard, which is open above the gable", () => {
    const { walls } = wallsOf(house);
    expect(heights(walls, "kitchen:2")).toEqual([
      [-0.05, 0],
      [0, 2.75],
    ]);
    const top = stretchNamed(walls, "kitchen:2").bands.at(-1);
    expect(top?.stands).toEqual({ is: "open" });
    expect(top?.top).toBeUndefined();
  });

  test("the church's clerestory stands above the aisle roof on the nave's arcade", () => {
    const { walls } = wallsOf(church);
    expect(heights(walls, "nave:0")).toEqual([
      [-0.15, 8.994],
      [8.994, 12.9],
    ]);
  });

  test("the tower's wall stands against the choir and rises above its roof", () => {
    const { walls } = wallsOf(church);
    expect(heights(walls, "sacristy:2")).toEqual([[0, 6.6]]);
    expect(heights(walls, "ringing-chamber:2")).toEqual([
      [6.6, 12.9],
      [12.9, 13.9],
    ]);
    expect(heights(walls, "belfry:2")).toEqual([[13.9, 21]]);
  });
});
