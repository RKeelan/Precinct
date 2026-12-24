/**
 * Upright faces that more than one part of the builder can make. Each is written less whatever
 * lies in its plane already and faces the same way, so no surface is made twice.
 */

import type { Vec3 } from "../look.ts";
import { add, distance, type Point, scale, sub } from "../model/vector.ts";
import {
  arrange,
  inRing,
  isSliver,
  type Ring,
  ringSegments,
} from "./arrangement.ts";
import type { Mapping, Owner, Shell, Uprights } from "./shell.ts";

const least = 1e-6;

/**
 * Writes the parts of an upright face that no face of `made` lies in. The face stands on the line
 * from `a` to `b`, faces along `normal`, and is given by distances from `a` and heights.
 */
export function writeBare(
  shell: Shell,
  made: Uprights,
  owner: Owner,
  [a, b]: readonly [Point, Point],
  normal: Point,
  face: Ring,
  mapping: Mapping,
): void {
  const along = scale(sub(b, a), 1 / distance(a, b));
  const n: Vec3 = [...normal, 0];
  const to3 = ([u, z]: Point): Vec3 => [...add(a, scale(along, u)), z];
  const reach = (ring: Ring, axis: 0 | 1): [number, number] => {
    const values = ring.map((p) => p[axis]);
    return [Math.min(...values), Math.max(...values)];
  };
  const [us, zs] = [reach(face, 0), reach(face, 1)];
  const meets = (ring: Ring) =>
    ([us, zs] as const).every(([low, high], axis) => {
      const [from, to] = reach(ring, axis as 0 | 1);
      return to > low + least && from < high - least;
    });
  const others = made(a, along, normal).filter(meets);
  if (others.length === 0) {
    shell.polygon(owner, face.map(to3), n, mapping);
    return;
  }
  for (const cell of arrange(ringSegments([face, ...others]))) {
    if (
      isSliver(cell) ||
      !inRing(cell.sample, face) ||
      others.some((other) => inRing(cell.sample, other))
    )
      continue;
    shell.triangles(
      owner,
      cell.triangles.map(([p, q, r]) => [to3(p), to3(q), to3(r)] as const),
      n,
      mapping,
    );
  }
}
