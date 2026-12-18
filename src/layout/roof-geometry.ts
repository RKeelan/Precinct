import type { Facet, RoofPlacement, Vec2, Vec3 } from "../look.ts";
import { newell } from "../mesh/vec3.ts";
import {
  add,
  distance,
  dot,
  length,
  normalise,
  right,
  scale,
  sub,
} from "../model/vector.ts";

type Edge = [Vec2, Vec2];

/** The height allowed for a covering above the roof surface. */
export const ROOF_COVER_HEIGHT = 0.5;

export function facetPlane(points: Vec3[]) {
  const [nx, ny, nz] = newell(points);
  const [x, y, z] = points[0] as Vec3;
  if (nz <= 0) return undefined;
  const gradient: Vec2 = [-nx / nz, -ny / nz];
  return { gradient, constant: z - dot(gradient, [x, y]) };
}

/** Maps a covering's points out of its placement frame. */
export function roofPointToPlot(p: RoofPlacement): (point: Vec3) => Vec3 {
  const angle = (p.frame.rotation * Math.PI) / 180;
  const [x, y, z] = p.frame.origin;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return ([a, b, h]) => [x + a * c - b * s, y + a * s + b * c, z + h];
}

/** Clips a polygon to the chosen side of a coordinate plane. */
export function clipCover(
  points: Vec3[],
  axis: 0 | 1 | 2,
  limit: number,
  sign: number,
): Vec3[] {
  return points.flatMap((a, i): Vec3[] => {
    const b = points[(i + 1) % points.length] as Vec3;
    const d = (a[axis] - limit) * sign;
    const e = (b[axis] - limit) * sign;
    const kept = d >= 0 ? [a] : [];
    if (d * e < 0) {
      const t = d / (d - e);
      const p: Vec3 = [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
      ];
      p[axis] = limit;
      kept.push(p);
    }
    return kept;
  });
}

function outward([a, b]: Edge): Vec2 {
  return right(normalise(sub(b, a)));
}

export function eavesOf(facets: Facet[]): Edge[] {
  return facets.flatMap(({ points, edges }) =>
    points.flatMap(([x, y], i): Edge[] => {
      if (edges[i] !== "eaves") return [];
      const next = points[(i + 1) % points.length];
      return next === undefined
        ? []
        : [
            [
              [x, y],
              [next[0], next[1]],
            ],
          ];
    }),
  );
}

/** The outside corners of an overhang strip, mitred at adjoining eaves. */
export function overhangEdge(a: Vec2, b: Vec2, eaves: Edge[], width: number) {
  const normal = outward([a, b]);
  const before = eaves.find(([, end]) => distance(end, a) < 1e-6);
  const after = eaves.find(([start]) => distance(start, b) < 1e-6);
  const offset = (neighbour: Edge | undefined): Vec2 => {
    if (neighbour === undefined) return scale(normal, width);
    const sum = add(normal, outward(neighbour));
    if (length(sum) === 0) return [0, 0];
    const bisector = normalise(sum);
    return scale(bisector, width / Math.max(dot(bisector, normal), 0.25));
  };
  return {
    a2: add(a, offset(before)),
    b2: add(b, offset(after)),
    before,
    after,
  };
}
