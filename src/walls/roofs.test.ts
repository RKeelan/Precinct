import { describe, expect, test } from "bun:test";
import type { Roof as WrittenRoof } from "../format/building.ts";
import { segment } from "../model/edges.ts";
import { resolved } from "../model/test-file.ts";
import { heightAt, highest } from "./profiles.ts";
import {
  covers,
  highestAlong,
  highestAt,
  type RoofSurface,
  roofSurfaces,
  surfaceAlong,
} from "./roofs.ts";
import { fileWith } from "./test-walls.ts";

/** The surfaces of roofs written in a building at the plot's origin, with the building's datum. */
function surfaces(
  roofs: Record<string, WrittenRoof>,
  datum = 0,
): RoofSurface[] {
  const result = resolved(fileWith({ datum, roofs }));
  if (!result.ok) throw new Error(JSON.stringify(result.findings));
  return roofSurfaces(result.building);
}

function surface(roof: WrittenRoof, datum = 0): RoofSurface {
  const [only] = surfaces({ roof }, datum);
  if (only === undefined) throw new Error("the roof has no surface");
  return only;
}

describe("roof surfaces", () => {
  test("a flat roof is level at its eaves, in the plot's z", () => {
    const roof = surface(
      { kind: "flat", outline: { rect: [0, 0, 4, 4] }, eaves: 3 },
      0.5,
    );
    expect(roof.heightAt([1, 1])).toBe(3.5);
  });

  test("a hipped roof is the lowest of its slopes", () => {
    const roof = surface({
      kind: "pitched",
      outline: { rect: [0, 0, 6, 4] },
      eaves: 3,
      slopes: [45, 45, 45, 45],
    });
    expect(roof.heightAt([3, 2])).toBeCloseTo(5, 9);
    expect(roof.heightAt([1, 2])).toBeCloseTo(4, 9);
    expect(roof.planes).toHaveLength(4);
  });

  test("a slope with eaves of its own starts from them", () => {
    const roof = surface({
      kind: "pitched",
      outline: { rect: [0, 0, 6, 4] },
      eaves: 3,
      slopes: [{ pitch: 45, eaves: 2 }, null, null, null],
    });
    expect(roof.heightAt([3, 1])).toBeCloseTo(3, 9);
  });

  test("a pyramid on a convex outline is made of planes to its apex", () => {
    const roof = surface({
      kind: "pyramid",
      outline: { rect: [0, 0, 4, 4] },
      eaves: 3,
      rise: 2,
    });
    expect(roof.heightAt([2, 2])).toBeCloseTo(5, 9);
    expect(roof.heightAt([1, 2])).toBeCloseTo(4, 9);
    expect(roof.planes).toHaveLength(4);
  });

  test("a pyramid on an outline that is not convex rises along lines to its apex", () => {
    const roof = surface({
      kind: "pyramid",
      outline: {
        points: [
          [0, 0],
          [4, 0],
          [4, 2],
          [2, 2],
          [2, 4],
          [0, 4],
        ],
      },
      eaves: 0,
      rise: 3,
    });
    expect(roof.planes).toBeUndefined();
    expect(roof.heightAt([5 / 3, 5 / 3])).toBeCloseTo(3, 9);
    expect(roof.heightAt([3, 1])).toBeCloseTo(3 * (1 - 1 / 1.75), 9);
    expect(roof.heightAt([4, 1])).toBeCloseTo(0, 9);
  });

  test.each(["cone", "spire"] as const)(
    "a %s on a circle rises straight to its apex",
    (kind) => {
      const roof = surface({
        kind,
        outline: { circle: [0, 0, 2] },
        eaves: 1,
        rise: 3,
      });
      expect(roof.heightAt([0, 0])).toBeCloseTo(4, 9);
      expect(roof.heightAt([1, 0])).toBeCloseTo(2.5, 9);
      expect(roof.heightAt([0, -2])).toBeCloseTo(1, 9);
    },
  );

  test("a dome is part of a sphere through its circle", () => {
    const roof = surface({
      kind: "dome",
      outline: { circle: [0, 0, 2] },
      eaves: 1,
      rise: 2,
    });
    expect(roof.heightAt([0, 0])).toBeCloseTo(3, 9);
    expect(roof.heightAt([2, 0])).toBeCloseTo(1, 9);
    expect(roof.heightAt([1, 0])).toBeCloseTo(1 + Math.sqrt(3), 9);
  });
});

describe("surfaces along a stretch", () => {
  const gable = surface({
    kind: "pitched",
    outline: { rect: [0, 0, 6, 4] },
    eaves: 3,
    slopes: [45, null, 45, null],
  });

  test("under planes, the profile is exact, with a knot at the ridge", () => {
    const profile = surfaceAlong(gable, segment([6, 0], [6, 4]));
    expect(profile).toHaveLength(3);
    expect(profile[1]?.at).toBeCloseTo(2, 9);
    expect(profile[1]?.z).toBeCloseTo(5, 9);
  });

  test("under a dome, the profile follows the surface within half a millimetre", () => {
    const dome = surface({
      kind: "dome",
      outline: { circle: [0, 0, 2] },
      eaves: 1,
      rise: 2,
    });
    const profile = surfaceAlong(dome, segment([-2, 0], [2, 0]));
    for (let at = 0; at <= 4; at += 0.01) {
      expect(
        Math.abs(heightAt(profile, at) - dome.heightAt([at - 2, 0])),
      ).toBeLessThan(0.0005);
    }
  });

  test("the highest of several roofs is the higher at each point", () => {
    const [low, high] = surfaces({
      low: { kind: "flat", outline: { rect: [0, 0, 6, 4] }, eaves: 4 },
      high: {
        kind: "pitched",
        outline: { rect: [0, 0, 6, 4] },
        eaves: 3,
        slopes: [45, null, 45, null],
      },
    });
    if (low === undefined || high === undefined) throw new Error("no surfaces");
    const profile = highestAlong([low, high], segment([0, 0], [0, 4]));
    expect(
      profile?.map((k) => [Number(k.at.toFixed(6)), Number(k.z.toFixed(6))]),
    ).toEqual([
      [0, 4],
      [1, 4],
      [2, 5],
      [3, 4],
      [4, 4],
    ]);
    expect(highestAlong([], segment([0, 0], [0, 4]))).toBeUndefined();
    expect(highest(profile ?? [])).toBeCloseTo(5, 9);
  });

  test("the highest surface at a point counts only the roofs that cover it", () => {
    const [low, high] = surfaces({
      low: { kind: "flat", outline: { rect: [0, 0, 6, 4] }, eaves: 4 },
      high: { kind: "flat", outline: { rect: [10, 0, 6, 4] }, eaves: 9 },
    });
    if (low === undefined || high === undefined) throw new Error("no surfaces");
    expect(covers(high, [3, 2])).toBe(false);
    expect(highestAt([low, high], [3, 2])).toBe(4);
    expect(highestAt([low, high], [3, 2], 3)).toBeUndefined();
    expect(highestAt([low, high], [8, 2])).toBeUndefined();
  });
});
