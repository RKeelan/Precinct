/** Finds what a ray meets first in a drawing. */

import type { Model, Piece, Vec3 } from "../look.ts";
import { cross, dot, sub } from "../mesh/vec3.ts";
import { trianglesOf } from "./test-closure.ts";

/** How far a ray runs, in metres. */
export const reach = 40;

export interface Hit {
  distance: number;
  normal: Vec3;
  piece: Piece;
}

/** Finds the first triangle on a ray, from either side, no further away than `far`. */
export function caster(model: Model, far = reach) {
  const triangles = trianglesOf(model.buffers, model.pieces).map(
    ({ corners: [a, b, c], piece }) => {
      const u = sub(b, a);
      const v = sub(c, a);
      const centre = [0, 1, 2].map(
        (i) => ((a[i] as number) + (b[i] as number) + (c[i] as number)) / 3,
      ) as Vec3;
      const radius = Math.max(
        ...[a, b, c].map((p) => Math.hypot(...sub(p, centre))),
      );
      return { a, u, v, normal: cross(u, v), centre, radius, piece };
    },
  );
  return (from: Vec3, direction: Vec3): Hit | undefined => {
    let best: Hit | undefined;
    for (const { a, u, v, normal, centre, radius, piece } of triangles) {
      const x = centre[0] - from[0];
      const y = centre[1] - from[1];
      const z = centre[2] - from[2];
      const along = x * direction[0] + y * direction[1] + z * direction[2];
      if (along < -radius || along - radius > (best?.distance ?? far) + 1e-5)
        continue;
      if (x * x + y * y + z * z - along * along > radius * radius + 1e-6)
        continue;
      const slope = dot(normal, direction);
      if (Math.abs(slope) < 1e-12) continue;
      const distance = dot(normal, sub(a, from)) / slope;
      // Two faces in one plane form a sheet. The one that faces the viewer is seen.
      const faces = slope < 0;
      const nearest = best?.distance ?? far;
      const sheet =
        faces && best !== undefined && dot(best.normal, direction) > 0;
      if (distance < 1e-6 || distance > nearest + (sheet ? 1e-5 : 0)) continue;
      const w = sub(at(from, direction, distance), a);
      const size = dot(normal, normal);
      const s = dot(cross(w, v), normal) / size;
      const t = dot(cross(u, w), normal) / size;
      if (s < -1e-7 || t < -1e-7 || s + t > 1 + 1e-7) continue;
      if (
        !faces &&
        best !== undefined &&
        best.distance - distance < 1e-5 &&
        dot(best.normal, direction) < 0
      )
        continue;
      best = { distance, normal, piece };
    }
    return best;
  };
}

export function at(from: Vec3, direction: Vec3, distance: number): Vec3 {
  return from.map((x, i) => x + distance * (direction[i] as number)) as Vec3;
}
