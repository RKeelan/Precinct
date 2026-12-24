/**
 * Heights that vary along a stretch, such as the top of a wall under a gable.
 *
 * A profile is piecewise linear: a list of knots, each a distance along the stretch from its start
 * and a height in the plot's z. The knots are in order of distance, the first at 0 and the last at
 * the stretch's length, and the height runs straight from one knot to the next. A height that does
 * not vary has two knots.
 */

import { TOLERANCE } from "../model/tolerance.ts";

export interface Knot {
  /** The distance along the stretch from its start. */
  at: number;
  /** The height, in the plot's z. */
  z: number;
}

export type Profile = Knot[];

/** The height a sampled profile may differ from the surface it follows, between its knots. */
const SAMPLE_TOLERANCE = TOLERANCE / 2;

/** The longest distance between knots before a sampled profile is refined. */
const SAMPLE_STEP = 0.5;

/** The deepest a sampled profile is refined between two first knots. */
const SAMPLE_DEPTH = 16;

/** A profile of one height along a stretch of `length`. */
export function level(length: number, z: number): Profile {
  return [
    { at: 0, z },
    { at: length, z },
  ];
}

/** A profile that runs evenly from `start` to `end` along a stretch of `length`. */
export function linear(length: number, start: number, end: number): Profile {
  return [
    { at: 0, z: start },
    { at: length, z: end },
  ];
}

/** The height of a profile at distance `at` along its stretch. */
export function heightAt(profile: Profile, at: number): number {
  // Halve the profile to find its first knot at or beyond the distance.
  let [low, high] = [0, profile.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((profile[middle] as Knot).at >= at) high = middle;
    else low = middle + 1;
  }
  const knot = profile[low];
  const previous = profile[low - 1];
  if (knot === undefined) return previous?.z ?? Number.NaN;
  if (previous === undefined || knot.at === previous.at) return knot.z;
  const t = (at - previous.at) / (knot.at - previous.at);
  return previous.z + (knot.z - previous.z) * t;
}

/** The lowest height of a profile. */
export function lowest(profile: Profile): number {
  return Math.min(...profile.map((k) => k.z));
}

/** The highest height of a profile. */
export function highest(profile: Profile): number {
  return Math.max(...profile.map((k) => k.z));
}

/** The distances of the knots of both profiles, in order, each once. */
export function knotsOfBoth(a: Profile, b: Profile): number[] {
  const all = [...a, ...b].map((k) => k.at).sort((x, y) => x - y);
  const ats: number[] = [];
  for (const at of all) {
    const last = ats[ats.length - 1];
    if (last === undefined || at - last > 1e-9) ats.push(at);
  }
  return ats;
}

/**
 * The profile that is, at each distance, the height `pick` chooses from the two. A knot is added
 * wherever the two cross, so the result is exact.
 */
function combine(
  a: Profile,
  b: Profile,
  pick: (x: number, y: number) => number,
): Profile {
  const knots: Knot[] = [];
  let previous: { at: number; gap: number } | undefined;
  for (const at of knotsOfBoth(a, b)) {
    const za = heightAt(a, at);
    const zb = heightAt(b, at);
    const gap = za - zb;
    if (previous !== undefined && previous.gap * gap < 0) {
      const cross =
        previous.at +
        ((at - previous.at) * previous.gap) / (previous.gap - gap);
      knots.push({ at: cross, z: heightAt(a, cross) });
    }
    knots.push({ at, z: pick(za, zb) });
    previous = { at, gap };
  }
  return simplify(knots);
}

/** The lower of two profiles at each distance. */
export function lower(a: Profile, b: Profile): Profile {
  return combine(a, b, Math.min);
}

/** The higher of two profiles at each distance. */
export function upper(a: Profile, b: Profile): Profile {
  return combine(a, b, Math.max);
}

/** The lowest of several profiles at each distance, or `undefined` for none. */
export function lowerOf(profiles: Profile[]): Profile | undefined {
  return profiles.reduce<Profile | undefined>(
    (result, p) => (result === undefined ? p : lower(result, p)),
    undefined,
  );
}

/** The highest of several profiles at each distance, or `undefined` for none. */
export function upperOf(profiles: Profile[]): Profile | undefined {
  return profiles.reduce<Profile | undefined>(
    (result, p) => (result === undefined ? p : upper(result, p)),
    undefined,
  );
}

/** Whether `a` is above `b` by more than the tolerance anywhere along the stretch. */
export function somewhereAbove(
  a: Profile,
  b: Profile,
  clearance = TOLERANCE,
): boolean {
  return knotsOfBoth(a, b).some(
    (at) => heightAt(a, at) - heightAt(b, at) > clearance,
  );
}

/** A profile with each knot that lies on the line between its neighbours removed. */
export function simplify(profile: Profile): Profile {
  const knots: Knot[] = [];
  for (const knot of profile) {
    const last = knots[knots.length - 1];
    if (last !== undefined && knot.at - last.at <= 1e-9) {
      knots[knots.length - 1] = { at: last.at, z: knot.z };
      continue;
    }
    const before = knots[knots.length - 2];
    if (before !== undefined && last !== undefined) {
      const t = (last.at - before.at) / (knot.at - before.at);
      const onLine = before.z + (knot.z - before.z) * t;
      if (Math.abs(onLine - last.z) <= 1e-9) knots.pop();
    }
    knots.push(knot);
  }
  return knots;
}

/**
 * The profile of a height that varies along a stretch of `length` as `height` gives it, with
 * knots close enough that it lies within half the tolerance of `height` between them wherever
 * `height` is concave or smooth, as a roof's surface is.
 */
export function sampled(
  length: number,
  height: (at: number) => number,
): Profile {
  const knots: Knot[] = [{ at: 0, z: height(0) }];
  const refine = (a: Knot, b: Knot, depth: number) => {
    const at = (a.at + b.at) / 2;
    const middle = { at, z: height(at) };
    if (
      depth < SAMPLE_DEPTH &&
      Math.abs(middle.z - (a.z + b.z) / 2) > SAMPLE_TOLERANCE / 2
    ) {
      refine(a, middle, depth + 1);
      refine(middle, b, depth + 1);
    } else {
      knots.push(b);
    }
  };
  const steps = Math.max(1, Math.ceil(length / SAMPLE_STEP));
  let previous = knots[0] as Knot;
  for (let i = 1; i <= steps; i++) {
    const at = (length * i) / steps;
    const next = { at, z: height(at) };
    refine(previous, next, 0);
    previous = next;
  }
  return simplify(knots);
}
