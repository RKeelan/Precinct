/** Where two models of nearly the same building differ. */

import type { Model, Vec3 } from "../look.ts";
import { cross, dot, sub } from "../mesh/vec3.ts";
import type { Point } from "../model/vector.ts";
import { trianglesOf } from "./test-closure.ts";

type Triangle = ReturnType<typeof trianglesOf>[number];

/** Points within a triangle, away from its sides. */
const spots: Vec3[] = [
  [1 / 3, 1 / 3, 1 / 3],
  [0.9, 0.05, 0.05],
  [0.05, 0.9, 0.05],
  [0.05, 0.05, 0.9],
];

function holds({ corners }: Triangle, p: Vec3): boolean {
  const [a, b, c] = corners;
  const normal = cross(sub(b, a), sub(c, a));
  const size = Math.hypot(...normal);
  if (size < 1e-9 || Math.abs(dot(normal, sub(p, a))) > 1e-4 * size)
    return false;
  return corners.every((from, i) => {
    const to = corners[(i + 1) % 3] as Vec3;
    return dot(cross(sub(to, from), sub(p, from)), normal) >= -1e-4 * size;
  });
}

/**
 * The faces of either model that the other lacks, other than within a rectangle of the plan. Faces
 * that are only divided differently are the same.
 */
export function changesOutside(
  before: Model,
  after: Model,
  [x, y, width, depth]: readonly [number, number, number, number],
): string[] {
  const inside = ([px, py]: Point) =>
    px > x - 0.01 &&
    px < x + width + 0.01 &&
    py > y - 0.01 &&
    py < y + depth + 0.01;
  const grouped = [before, after].map((model) =>
    Map.groupBy(
      trianglesOf(model.buffers, model.pieces),
      ({ corners: [a, b, c], piece }) => {
        const normal = cross(sub(b, a), sub(c, a));
        const size = Math.hypot(...normal) || 1;
        const facing = normal.map((v) => Math.round((v / size) * 100) + 0);
        return [
          piece.feature,
          piece.part,
          piece.side,
          piece.material,
          facing,
        ].join(" ");
      },
    ),
  ) as [Map<string, Triangle[]>, Map<string, Triangle[]>];
  const lost = ([from, to]: typeof grouped, what: string) =>
    [...from].flatMap(([key, triangles]) =>
      triangles.flatMap(({ corners }) =>
        spots
          .map(
            (weights) =>
              [0, 1, 2].map((i) =>
                corners.reduce(
                  (sum, c, k) =>
                    sum + (c[i] as number) * (weights[k] as number),
                  0,
                ),
              ) as Vec3,
          )
          .filter(
            (p) =>
              !inside([p[0], p[1]]) &&
              !(to.get(key) ?? []).some((other) => holds(other, p)),
          )
          .map((p) => `${what} ${key} at ${p.map((v) => v.toFixed(2))}`),
      ),
    );
  return [
    ...lost(grouped, "lost"),
    ...lost([grouped[1], grouped[0]], "gained"),
  ];
}
