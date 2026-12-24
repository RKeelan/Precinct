/** Dividing convex polygons into triangles that survive the single precision of a model. */

import type { Vec3 } from "../look.ts";

type Corners = [number, number, number];

/**
 * The least height of a triangle, in metres. A coordinate under 512 m is rounded by up to 2^-16 m,
 * which moves a point by up to the square root of 3 times as much. A lower triangle can be flattened
 * or turned over when its highest corner moves one way and the side below it the other.
 */
const leastHeight = 2 * Math.sqrt(3) * 2 ** -16;

/** The most corners of a polygon for which every division is considered. */
const mostSearched = 32;

/** The height of a triangle over its longest side, below zero where it is turned from `normal`. */
function heightOf(a: Vec3, b: Vec3, c: Vec3, normal: Vec3): number {
  const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const longest = Math.max(
    Math.hypot(ux, uy, uz),
    Math.hypot(vx, vy, vz),
    Math.hypot(vx - ux, vy - uy, vz - uz),
  );
  const twiceArea =
    (uy * vz - uz * vy) * normal[0] +
    (uz * vx - ux * vz) * normal[1] +
    (ux * vy - uy * vx) * normal[2];
  return longest > 0 ? twiceArea / longest : 0;
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

/** Whether a triangle is so low that rounding to single precision can flatten it or turn it over. */
export function isLow(
  points: readonly Vec3[],
  [a, b, c]: Corners,
  normal: Vec3,
): boolean {
  const at = (i: number) => points[i] as Vec3;
  return !(Math.abs(heightOf(at(a), at(b), at(c), normal)) >= leastHeight);
}

/** Whether `divide` gives a fan from the first corner in which no triangle is low. */
export function fansOut(points: readonly Vec3[], normal: Vec3): boolean {
  const first = points[0] as Vec3;
  for (let i = 1; i + 1 < points.length; i++) {
    const [b, c] = [points[i] as Vec3, points[i + 1] as Vec3];
    if (!(heightOf(first, b, c, normal) >= leastHeight)) return false;
  }
  return true;
}

/**
 * Divides a convex, planar polygon into triangles, each as three indices into its points: a fan
 * from the first point, unless a triangle of the fan is lower than `leastHeight`. A polygon with a
 * nearly straight corner has such a fan where it starts beside that corner. The division is then
 * the one whose lowest triangle is highest. Triangles are cut from the corners of a polygon of more
 * than `mostSearched` corners before the rest of it is searched. Some triangles can still be low,
 * as where the polygon has a side, or a width, shorter than `leastHeight`. `normal` is the unit
 * normal of the side from which the points run anticlockwise.
 */
export function divide(points: readonly Vec3[], normal: Vec3): Corners[] {
  const n = points.length;
  if (n === 3 || fansOut(points, normal))
    return Array.from({ length: n - 2 }, (_, i) => [0, i + 1, i + 2]);
  const left = points.map((_, i) => i);
  const cut = cutCorners(points, normal, left);
  const height = (i: number, j: number, k: number) =>
    heightOf(points[i] as Vec3, points[j] as Vec3, points[k] as Vec3, normal);
  return [...cut, ...bestDivision(left, height)];
}

/**
 * Cuts triangles from the corners of a polygon until `mostSearched` corners are left in `left`.
 * Each is the triangle with the shortest outline of those that are not low, or else the highest. A
 * large one could take a corner that a run of nearly straight corners needs opposite it.
 */
function cutCorners(
  points: readonly Vec3[],
  normal: Vec3,
  left: number[],
): Corners[] {
  const around = (at: number): Corners => {
    const n = left.length;
    return [(at + n - 1) % n, at, (at + 1) % n].map((i) => left[i]) as Corners;
  };
  const worth = (at: number) => {
    const [a, b, c] = around(at).map((i) => points[i]) as [Vec3, Vec3, Vec3];
    const height = heightOf(a, b, c, normal);
    if (height < leastHeight) return height - leastHeight;
    return 1 / (distance(a, b) + distance(b, c) + distance(c, a));
  };
  const cut: Corners[] = [];
  if (left.length <= mostSearched) return cut;
  const worths = left.map((_, at) => worth(at));
  while (left.length > mostSearched) {
    let at = 0;
    for (let i = 1; i < worths.length; i++)
      if ((worths[i] as number) > (worths[at] as number)) at = i;
    cut.push(around(at));
    left.splice(at, 1);
    worths.splice(at, 1);
    for (const beside of [(at || left.length) - 1, at % left.length])
      worths[beside] = worth(beside);
  }
  return cut;
}

/**
 * The division of a polygon with these corners whose lowest triangle is highest. The time grows as
 * the cube of the corners.
 */
function bestDivision(
  corners: readonly number[],
  height: (i: number, j: number, k: number) => number,
): Corners[] {
  const n = corners.length;
  const triangle = (i: number, j: number, k: number) =>
    [corners[i], corners[j], corners[k]] as Corners;
  // The best division of the corners from i to j, for each longer run of corners in turn.
  const best = new Map<number, { least: number; apex: number }>();
  const least = (i: number, j: number) =>
    best.get(i * n + j)?.least ?? Infinity;
  for (let run = 2; run < n; run++)
    for (let i = 0; i + run < n; i++) {
      const j = i + run;
      let found = { least: -Infinity, apex: i + 1 };
      for (let k = i + 1; k < j; k++) {
        const own = height(...triangle(i, k, j));
        const lowest = Math.min(least(i, k), least(k, j), own);
        if (lowest > found.least) found = { least: lowest, apex: k };
      }
      best.set(i * n + j, found);
    }
  const between = (i: number, j: number): Corners[] => {
    const apex = best.get(i * n + j)?.apex;
    return apex === undefined
      ? []
      : [triangle(i, apex, j), ...between(i, apex), ...between(apex, j)];
  };
  return between(0, n - 1);
}
