/** Plan vectors, `[x, y]`. */

export type Point = [x: number, y: number];

export function add(a: Point, b: Point): Point {
  return [a[0] + b[0], a[1] + b[1]];
}

export function sub(a: Point, b: Point): Point {
  return [a[0] - b[0], a[1] - b[1]];
}

export function scale(a: Point, k: number): Point {
  return [a[0] * k, a[1] * k];
}

export function dot(a: Point, b: Point): number {
  return a[0] * b[0] + a[1] * b[1];
}

/** The z component of the cross product: positive when `b` turns anticlockwise from `a`. */
export function cross(a: Point, b: Point): number {
  return a[0] * b[1] - a[1] * b[0];
}

export function length(a: Point): number {
  return Math.hypot(a[0], a[1]);
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

export function normalise(a: Point): Point {
  const l = length(a);
  return [a[0] / l, a[1] / l];
}

/** `a` turned anticlockwise by a quarter turn. */
export function left(a: Point): Point {
  return [-a[1], a[0]];
}

/** `a` turned clockwise by a quarter turn. */
export function right(a: Point): Point {
  return [a[1], -a[0]];
}

/** The unit vector at `radians` anticlockwise from +x. */
export function polar(radians: number): Point {
  return [Math.cos(radians), Math.sin(radians)];
}

/**
 * The unit vector at `degrees` anticlockwise from +x. A whole number of quarter turns gives an
 * exact axis, without the rounding of `Math.cos` and `Math.sin`.
 */
export function direction(degrees: number): Point {
  const turn = ((degrees % 360) + 360) % 360;
  if (turn === 0) return [1, 0];
  if (turn === 90) return [0, 1];
  if (turn === 180) return [-1, 0];
  if (turn === 270) return [0, -1];
  return polar((turn * Math.PI) / 180);
}

/** The angle of `a` in degrees, anticlockwise from +x, in [0, 360). */
export function degreesOf(a: Point): number {
  const degrees = (Math.atan2(a[1], a[0]) * 180) / Math.PI;
  return degrees < 0 ? degrees + 360 : degrees;
}
