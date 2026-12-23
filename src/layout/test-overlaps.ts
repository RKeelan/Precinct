/**
 * A check that no two faces of a drawing lie over one another in the same plane and face the same
 * way. A renderer has nothing to choose between them, so the surface flickers.
 */

import type { Model, Piece, Vec3 } from "../look.ts";
import { cross, dot, sub } from "../mesh/vec3.ts";
import { trianglesOf } from "./test-closure.ts";
import { clipFace } from "./roof-geometry.ts";

/** How far apart two faces must be, in metres, to be drawn apart at a distance. */
const separation = 0.001;
/** The smallest overlap to report, in square metres. */
const smallest = 1e-3;

export interface Overlap {
  parts: [string, string];
  area: number;
  at: Vec3;
}

function areaOf(points: Vec3[], normal: Vec3): number {
  let sum = 0;
  for (let i = 2; i < points.length; i++) {
    const [a, b, c] = [points[0], points[i - 1], points[i]] as Vec3[];
    sum +=
      dot(cross(sub(b as Vec3, a as Vec3), sub(c as Vec3, a as Vec3)), normal) /
      2;
  }
  return sum;
}

export function overlappingFaces(model: Model): Overlap[] {
  const name = (piece: Piece) => `${piece.part}/${piece.feature}`;
  const faces = trianglesOf(model.buffers, model.pieces).flatMap(
    ({ corners, piece }) => {
      const [a, b, c] = corners;
      const n = cross(sub(b, a), sub(c, a));
      const length = Math.hypot(...n);
      if (length < 2 * smallest) return [];
      const normal = n.map((x) => x / length) as Vec3;
      const low = [0, 1, 2].map((i) =>
        Math.min(...corners.map((p) => p[i] as number)),
      ) as Vec3;
      const high = [0, 1, 2].map((i) =>
        Math.max(...corners.map((p) => p[i] as number)),
      ) as Vec3;
      return [{ corners, piece, normal, low, high }];
    },
  );
  faces.sort((a, b) => a.low[0] - b.low[0]);
  const found = new Map<string, Overlap>();
  for (const [i, face] of faces.entries()) {
    const { corners, normal, low, high } = face;
    for (let k = i + 1; k < faces.length; k++) {
      const other = faces[k] as typeof face;
      if (other.low[0] > high[0]) break;
      if (dot(normal, other.normal) < 0.9999) continue;
      if (
        [0, 1, 2].some(
          (j) =>
            (other.low[j] as number) > (high[j] as number) + separation ||
            (low[j] as number) > (other.high[j] as number) + separation,
        )
      )
        continue;
      let shared = other.corners as Vec3[];
      corners.forEach((a, j) => {
        if (shared.length < 3) return;
        const inward = cross(normal, sub(corners[(j + 1) % 3] as Vec3, a));
        const length = Math.hypot(...inward);
        shared = clipFace(shared, (p) => dot(inward, sub(p, a)) / length);
      });
      if (shared.length < 3) continue;
      // Faces that lean apart by a little overlap only where they are close.
      const offset = (p: Vec3) => dot(normal, sub(p, corners[0]));
      shared = clipFace(shared, (p) => separation - offset(p));
      if (shared.length >= 3)
        shared = clipFace(shared, (p) => separation + offset(p));
      if (shared.length < 3) continue;
      const area = areaOf(shared, normal);
      if (area < smallest) continue;
      const parts = [name(face.piece), name(other.piece)].sort() as [
        string,
        string,
      ];
      const key = parts.join();
      const known = found.get(key);
      if (known) known.area += area;
      else found.set(key, { parts, area, at: shared[0] as Vec3 });
    }
  }
  return [...found.values()];
}

/** One line for each pair of features that overlap. */
export function describeOverlaps(overlaps: Overlap[]): string[] {
  return overlaps.map(
    ({ parts, area, at }) =>
      `${parts.join(" and ")} overlap by ${area.toFixed(3)} m2 near [${at.map((x) => x.toFixed(2)).join(", ")}]`,
  );
}
