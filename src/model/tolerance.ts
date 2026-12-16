/**
 * The tolerance positions are compared within. Two points coincide when they lie within 1 mm of
 * each other (building.md, Units and resolution).
 */

import type { Point } from "./vector.ts";

/** The distance within which two positions, lengths or heights are the same: 1 mm. */
export const TOLERANCE = 0.001;

/** Whether two lengths or heights are the same within the tolerance. */
export function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= TOLERANCE;
}

/** Whether `a` is greater than `b` by more than the tolerance. */
export function above(a: number, b: number): boolean {
  return a - b > TOLERANCE;
}

/** Whether two points coincide: they lie within the tolerance of each other. */
export function coincide(a: Point, b: Point): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= TOLERANCE;
}
