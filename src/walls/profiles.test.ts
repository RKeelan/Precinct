import { describe, expect, test } from "bun:test";
import {
  heightAt,
  level,
  linear,
  lower,
  lowerOf,
  type Profile,
  sampled,
  simplify,
  somewhereAbove,
  upper,
  upperOf,
} from "./profiles.ts";

const knots = (p: Profile | undefined) => p?.map((k) => [k.at, k.z]);

describe("profiles", () => {
  test("give the height between knots on the line between them", () => {
    const p = linear(4, 1, 3);
    expect(heightAt(p, 0)).toBe(1);
    expect(heightAt(p, 1)).toBe(1.5);
    expect(heightAt(p, 4)).toBe(3);
    expect(heightAt(p, 5)).toBe(3);
    expect(heightAt([], 1)).toBeNaN();
  });

  test("find a height without reading every knot of a long profile", () => {
    let reads = 0;
    const p = Array.from({ length: 1000 }, (_, i) => ({
      get at() {
        reads++;
        return i;
      },
      z: i % 7,
    }));
    for (const at of [0, 0.5, 499, 700.5, 999, 2000]) {
      reads = 0;
      const [below, above] = [Math.floor(at), Math.ceil(at)].map(
        (i) => Math.min(i, 999) % 7,
      ) as [number, number];
      expect(heightAt(p, at)).toBe((below + above) / 2);
      expect(reads).toBeLessThan(20);
    }
  });

  test("the lower and the higher of two that cross gain a knot where they cross", () => {
    const rising = linear(4, 0, 4);
    const flat = level(4, 2);
    expect(knots(lower(rising, flat))).toEqual([
      [0, 0],
      [2, 2],
      [4, 2],
    ]);
    expect(knots(upper(rising, flat))).toEqual([
      [0, 2],
      [2, 2],
      [4, 4],
    ]);
  });

  test("of none, there is no lowest or highest", () => {
    expect(lowerOf([])).toBeUndefined();
    expect(upperOf([])).toBeUndefined();
    expect(knots(lowerOf([level(2, 3), level(2, 1)]))).toEqual([
      [0, 1],
      [2, 1],
    ]);
  });

  test("one is above another somewhere when it is above by more than the tolerance", () => {
    expect(somewhereAbove(linear(4, 0, 2), level(4, 1))).toBe(true);
    expect(somewhereAbove(level(4, 1.0005), level(4, 1))).toBe(false);
  });

  test("knots on the line between their neighbours, and knots at one distance, are dropped", () => {
    expect(
      knots(
        simplify([
          { at: 0, z: 0 },
          { at: 1, z: 1 },
          { at: 1, z: 1 },
          { at: 2, z: 2 },
          { at: 3, z: 1 },
        ]),
      ),
    ).toEqual([
      [0, 0],
      [2, 2],
      [3, 1],
    ]);
  });

  test("a sampled profile finds the peak of a tent within the tolerance", () => {
    const tent = (at: number) => 3 - Math.abs(at - 1.2345);
    const p = sampled(4, tent);
    expect(Math.max(...p.map((k) => k.z))).toBeGreaterThan(3 - 0.0005);
    expect(p.at(0)?.at).toBe(0);
    expect(p.at(-1)?.at).toBe(4);
  });
});
