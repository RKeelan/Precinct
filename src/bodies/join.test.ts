import { describe, expect, test } from "bun:test";
import { offsetEdge, segment, stationAt } from "../model/edges.ts";
import { distance, type Point } from "../model/vector.ts";
import { type EndFaces, join } from "./join.ts";

/** A straight wall 5 m long that leaves a point in a direction given in radians. */
function wall(node: Point, angle: number, half: number): EndFaces {
  const tangent: Point = [Math.cos(angle), Math.sin(angle)];
  const [x, y] = node;
  const edge = segment(node, [x + 5 * tangent[0], y + 5 * tangent[1]]);
  return {
    node,
    tangent,
    half,
    left: offsetEdge(edge, half),
    right: offsetEdge(edge, -half),
  };
}

describe("walls that run on in line meet in a step as long as their faces are apart", () => {
  const halves: [number, number][] = [
    [0.15, 0.4],
    [0.4, 0.15],
    [0.2, 0.1995],
    [0.1995, 0.2],
    [0, 0],
    [0, 0.2],
    [0.2, 0.2],
    [0.2, -0.05],
    [-0.05, -0.3],
  ];
  const cases = halves.flatMap((pair) =>
    [-0.002, -0.0001, 0, 0.0001, 0.002].map(
      (turn) => [...pair, turn] as [number, number, number],
    ),
  );
  test.each(cases)("%d and %d, %d radians out of line", (a, b, turn) => {
    // The walls' ends lie up to a millimetre apart, as those of arcs drawn from rounded points do.
    for (const node of [
      [0, 0],
      [0.0007, 0.0004],
      [-0.0007, -0.0004],
    ] satisfies Point[]) {
      const i = wall([0, 0], 0, a);
      const j = wall(node, Math.PI + turn, b);
      const joined = join(i, j);
      for (const [cut, face] of [
        [joined.i, i.left],
        [joined.j, j.right],
      ] as const) {
        const point = cut.point ?? stationAt(face, cut.corner).point;
        expect(distance(point, face.start)).toBeLessThan(0.002);
      }
      const long = joined.path.reduce((sum, edge) => sum + edge.length, 0);
      expect(Math.abs(long - Math.abs(a - b))).toBeLessThan(0.002);
    }
  });
});

describe("faces that are not in line do not step", () => {
  // Faces that stand outside their edges, as a roof's overhang does, have widths below 0.
  test.each<[number, number, number]>([
    [120, 0.05, 0.3],
    [120, -0.05, -0.3],
    [240, -0.05, -0.3],
    [170, -0.3, -0.05],
    [100, 0.2, -0.3],
  ])("at %d degrees, with widths %d and %d", (degrees, a, b) => {
    const i = wall([0, 0], 0, a);
    const j = wall([0, 0], (degrees * Math.PI) / 180, b);
    const joined = join(i, j);
    expect(joined.step).toBeUndefined();
  });
});
