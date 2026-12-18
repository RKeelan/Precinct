import type { Facet, Vec2 } from "../look.ts";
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
