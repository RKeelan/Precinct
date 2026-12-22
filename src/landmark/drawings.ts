/** What a placement record takes from the exterior drawings themselves. */

import {
  arrange,
  inRing,
  type Ring,
  ringSegments,
} from "../layout/arrangement.ts";
import { facetPlane } from "../layout/roof-geometry.ts";
import type { ExteriorPair, Model, Piece, Vec3 } from "../look.ts";
import type { Point } from "../model/vector.ts";
import { isSliver } from "./rings.ts";

export function trianglesOf(
  drawing: Model,
  { material, start, count }: Piece,
): [Vec3, Vec3, Vec3][] {
  const data = drawing.buffers[material];
  if (data === undefined) return [];
  const corner = (i: number): Vec3 => {
    const k = 3 * (data.indices[i] as number);
    return [
      data.positions[k] as number,
      data.positions[k + 1] as number,
      data.positions[k + 2] as number,
    ];
  };
  const triangles: [Vec3, Vec3, Vec3][] = [];
  for (let i = start; i < start + count; i += 3)
    triangles.push([corner(i), corner(i + 1), corner(i + 2)]);
  return triangles;
}

/** The box round everything in both drawings. */
export function boundsOf({ near, mid }: ExteriorPair): [Vec3, Vec3] {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const drawing of [near, mid])
    for (const { positions, indices } of Object.values(drawing.buffers))
      for (const vertex of indices)
        for (const axis of [0, 1, 2] as const) {
          const stored = positions[3 * vertex + axis] as number;
          // The round-off of a turned frame leaves a zero a little to either side.
          const value = Math.abs(stored) < 1e-9 ? 0 : stored;
          min[axis] = Math.min(min[axis], value);
          max[axis] = Math.max(max[axis], value);
        }
  return [min, max];
}

/**
 * The upper faces of the roofs of a drawing that `counts` accepts by their features, from the one
 * that reaches highest down. Flashing and other upright faces are no part of a roof's surface.
 */
export function roofFaces(
  drawing: Model,
  counts: (feature: string) => boolean,
): Vec3[][] {
  const top = (points: Vec3[]) => Math.max(...points.map((p) => p[2]));
  return drawing.pieces
    .filter((piece) => piece.part === "roof" && counts(piece.feature))
    .flatMap((piece) => trianglesOf(drawing, piece))
    .filter((points) => facetPlane(points) !== undefined)
    .sort((a, b) => top(b) - top(a));
}

/** The highest point of the roofs over a ring, or undefined where none of it is roofed. */
export function highestOver(ring: Ring, roofs: Vec3[][]): number | undefined {
  let highest: number | undefined;
  for (const points of roofs) {
    const top = Math.max(...points.map((p) => p[2]));
    if (highest !== undefined && top <= highest) break;
    const { gradient, constant } = facetPlane(points) as NonNullable<
      ReturnType<typeof facetPlane>
    >;
    const plan = points.map(([x, y]): Point => [x, y]);
    if (apart(plan, ring)) continue;
    for (const face of arrange(ringSegments([ring, plan]))) {
      if (isSliver(face)) continue;
      if (!inRing(face.sample, ring) || !inRing(face.sample, plan)) continue;
      for (const [x, y] of face.outer)
        highest = Math.max(
          highest ?? -Infinity,
          Math.min(top, gradient[0] * x + gradient[1] * y + constant),
        );
    }
  }
  return highest;
}

/** Whether the boxes round two rings do not meet. */
function apart(a: Ring, b: Ring): boolean {
  return [0, 1].some((axis) => {
    const [p, q] = [a, b].map((ring) => ring.map((v) => v[axis] as number)) as [
      number[],
      number[],
    ];
    return Math.max(...p) <= Math.min(...q) || Math.max(...q) <= Math.min(...p);
  });
}
