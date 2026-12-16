import { describe, expect, test } from "bun:test";
import { signedArea } from "../model/shape.ts";
import { round } from "../walls/test-walls.ts";
import {
  bodiesFrom,
  corners,
  ends,
  named,
  wall,
  wallsFile,
} from "./test-bodies.ts";
import type { Fill } from "./types.ts";

/** A fill's corners in a canonical order, so a test need not depend on where its outline starts. */
function sortedCorners(fill: Fill): [number, number][] {
  return corners(fill.outline).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

describe("junctions", () => {
  test("an L corner is mitred inside and filled outside", () => {
    const { bodies, findings } = bodiesFrom(
      wallsFile({
        a: wall(
          [
            [0, 0],
            [4, 0],
          ],
          0.4,
          2,
        ),
        b: wall(
          [
            [0, 0],
            [0, 4],
          ],
          0.4,
          2,
        ),
      }),
    );
    expect(findings).toEqual([]);
    const [a] = named(bodies.bodies, "a");
    // The inner faces meet at (0.2, 0.2); the outer end is square, against the fill.
    expect(ends(a?.start ?? [])).toEqual([[0, 2, 0.2, 0, 0.283, 0.2]]);
    expect(bodies.fills).toHaveLength(1);
    const [fill] = bodies.fills;
    expect(fill && sortedCorners(fill)).toEqual([
      [-0.2, -0.2],
      [-0.2, 0],
      [0, -0.2],
      [0, 0],
    ]);
    expect([fill?.base, fill?.top, fill?.name, fill?.walls]).toEqual([
      0,
      2,
      "a",
      ["b", "a"],
    ]);
    expect(signedArea(fill?.outline ?? [])).toBeGreaterThan(0);
  });

  test("a T is mitred on both sides of the wall that ends, and nothing is filled", () => {
    const { bodies } = bodiesFrom(
      wallsFile({
        a: wall(
          [
            [-4, 0],
            [4, 0],
          ],
          0.4,
          2,
        ),
        b: wall(
          [
            [0, 0],
            [0, 4],
          ],
          0.4,
          2,
        ),
      }),
    );
    expect(bodies.fills).toEqual([]);
    const [b] = named(bodies.bodies, "b");
    expect(ends(b?.start ?? [])).toEqual([[0, 2, 0.2, 0.2, 0.283, 0.283]]);
    // The through wall's far face runs on across the node, its two halves meeting square.
    const [west, east] = named(bodies.bodies, "a");
    expect(ends(west?.end ?? [])).toEqual([[0, 2, 3.8, 4, 0.283, 0.2]]);
    expect(ends(east?.start ?? [])).toEqual([[0, 2, 0.2, 0, 0.283, 0.2]]);
  });

  test("a cross is mitred on every face", () => {
    const { bodies } = bodiesFrom(
      wallsFile({
        a: wall(
          [
            [-4, 0],
            [4, 0],
          ],
          0.4,
          2,
        ),
        b: wall(
          [
            [0, -4],
            [0, 4],
          ],
          0.4,
          2,
        ),
      }),
    );
    expect(bodies.fills).toEqual([]);
    for (const body of bodies.bodies) {
      for (const end of [...body.start, ...body.end]) {
        if (end.left.covered === 0) continue;
        expect([round(end.left.covered), round(end.right.covered)]).toEqual([
          0.283, 0.283,
        ]);
      }
    }
  });

  test("walls of different thickness meet where their faces cross, and the fill takes the thicker's construction", () => {
    const { bodies } = bodiesFrom(
      wallsFile({
        a: {
          path: [
            [0, 0],
            [4, 0],
          ],
          construction: "masonry.ashlar",
          thickness: 0.6,
          top: 2,
        },
        b: {
          path: [
            [0, 0],
            [0, 4],
          ],
          construction: "timber",
          thickness: 0.4,
          top: 2,
        },
      }),
    );
    const [a] = named(bodies.bodies, "a");
    const [b] = named(bodies.bodies, "b");
    expect(ends(a?.start ?? [])).toEqual([[0, 2, 0.2, 0, 0.361, 0.3]]);
    expect(ends(b?.start ?? [])).toEqual([[0, 2, 0, 0.3, 0.2, 0.361]]);
    const [fill] = bodies.fills;
    expect(fill && sortedCorners(fill)).toEqual([
      [-0.2, -0.3],
      [-0.2, 0],
      [0, -0.3],
      [0, 0],
    ]);
    expect([fill?.construction, fill?.name]).toEqual(["masonry.ashlar", "a"]);
  });

  test("a change of thickness in line is a step in each face, with nothing filled", () => {
    const { bodies } = bodiesFrom(
      wallsFile({
        a: wall(
          [
            [-4, 0],
            [0, 0],
          ],
          0.6,
          2,
        ),
        b: wall(
          [
            [0, 0],
            [4, 0],
          ],
          0.4,
          2,
        ),
      }),
    );
    expect(bodies.fills).toEqual([]);
    const [a] = named(bodies.bodies, "a");
    const [b] = named(bodies.bodies, "b");
    // Each end is square, and the thinner wall covers 0.2 of the thicker's 0.3 on each side.
    expect(ends(a?.end ?? [])).toEqual([[0, 2, 4, 4, 0.2, 0.2]]);
    expect(ends(b?.start ?? [])).toEqual([[0, 2, 0, 0, 0.2, 0.2]]);
  });

  test("the fill of an acute corner is cut off square to the bisector at twice the thickness", () => {
    // The walls meet at 20 degrees, so their outer faces would cross 1.152 from the point.
    const { bodies } = bodiesFrom(
      wallsFile({
        a: wall(
          [
            [0, 0],
            [4, 0],
          ],
          0.4,
          2,
        ),
        b: wall(
          [
            [0, 0],
            [3.759, 1.368],
          ],
          0.4,
          2,
        ),
      }),
    );
    expect(bodies.fills).toHaveLength(1);
    const [fill] = bodies.fills;
    expect(fill?.outline).toHaveLength(5);
    const bisector = [-Math.cos(0.1745), -Math.sin(0.1745)];
    const reach = Math.max(
      ...(fill?.outline ?? []).map(
        (e) =>
          e.start[0] * (bisector[0] ?? 0) + e.start[1] * (bisector[1] ?? 0),
      ),
    );
    expect(round(reach)).toBe(0.8);
  });

  test("an arc meets a segment where its curved face crosses the segment's face, and is filled along its tangent", () => {
    // The arc has radius 2.5 about (-1.5, 2), and leaves the point along (0.8, 0.6).
    const { bodies } = bodiesFrom(
      wallsFile({
        a: wall(
          [
            [0, 0],
            [4, 0],
          ],
          0.4,
          2,
        ),
        b: {
          path: [
            [0, 0, 1],
            [0, 4],
          ],
          construction: "masonry",
          thickness: 0.4,
          top: 2,
        },
      }),
    );
    const [a] = named(bodies.bodies, "a");
    // Its right face, of radius 2.7, crosses y = 0.2 at x = 0.512.
    expect(round(a?.start[0]?.left.corner ?? 0)).toBe(0.512);
    const [fill] = bodies.fills;
    expect(fill && sortedCorners(fill)).toEqual([
      [-0.6, -0.2],
      [-0.12, 0.16],
      [0, -0.2],
      [0, 0],
    ]);
  });

  test("three walls of different heights meet by the rule at each height", () => {
    const { bodies } = bodiesFrom(
      wallsFile({
        a: wall(
          [
            [0, 0],
            [4, 0],
          ],
          0.4,
          3,
        ),
        b: wall(
          [
            [0, 0],
            [0, 4],
          ],
          0.4,
          2,
        ),
        c: wall(
          [
            [0, 0],
            [-4, 0],
          ],
          0.4,
          1,
        ),
      }),
    );
    const [a] = named(bodies.bodies, "a");
    // Up to 1 m the three make a T; to 2 m a and b make an L; above that a ends free.
    expect(ends(a?.start ?? [])).toEqual([
      [0, 2, 0.2, 0, 0.283, 0.2],
      [2, 3, 0, 0, 0, 0],
    ]);
    expect(bodies.fills.map((f) => [f.base, f.top, f.walls])).toEqual([
      [1, 2, ["b", "a"]],
    ]);
    const [b] = named(bodies.bodies, "b");
    expect(ends(b?.start ?? [])).toEqual([
      [0, 1, 0.2, 0.2, 0.283, 0.283],
      [1, 2, 0, 0.2, 0.2, 0.283],
    ]);
  });

  test("a wall whose path ends on another's face joins it as a T at its centreline", () => {
    const { bodies, findings } = bodiesFrom(
      wallsFile({
        a: wall(
          [
            [-4, 0],
            [4, 0],
          ],
          0.4,
          2,
        ),
        b: wall(
          [
            [0, 0.2],
            [0, 4],
          ],
          0.2,
          2,
        ),
      }),
    );
    expect(findings).toEqual([]);
    expect(bodies.fills).toEqual([]);
    const own = named(bodies.bodies, "b");
    expect(own).toHaveLength(1);
    expect(ends(own[0]?.start ?? [])).toEqual([[0, 2, 0.2, 0.2, 0.224, 0.224]]);
  });

  test("a wall whose path ends inside another's body joins it as though it ended on the face", () => {
    const { bodies, findings } = bodiesFrom(
      wallsFile({
        a: wall(
          [
            [-4, 0],
            [4, 0],
          ],
          0.4,
          2,
        ),
        b: wall(
          [
            [0, 0.1],
            [0, 4],
          ],
          0.2,
          2,
        ),
      }),
    );
    expect(findings).toEqual([]);
    const own = named(bodies.bodies, "b");
    expect(own).toHaveLength(1);
    expect(ends(own[0]?.start ?? [])).toEqual([[0, 2, 0.2, 0.2, 0.224, 0.224]]);
  });

  test("a wall whose path ends on another's face at 45 degrees joins it", () => {
    const { bodies, findings } = bodiesFrom(
      wallsFile({
        a: wall(
          [
            [-4, 0],
            [4, 0],
          ],
          0.4,
          2,
        ),
        b: wall(
          [
            [2, 2.2],
            [0, 0.2],
          ],
          0.2,
          2,
        ),
      }),
    );
    expect(findings).toEqual([]);
    expect(named(bodies.bodies, "b")).toHaveLength(1);
  });

  test("a wall whose path ends in the fill of a corner joins the corner", () => {
    const { walls, bodies, findings } = bodiesFrom(
      wallsFile({
        a: wall(
          [
            [0, 0],
            [4, 0],
          ],
          0.4,
          2,
        ),
        c: wall(
          [
            [0, 0],
            [0, 4],
          ],
          0.4,
          2,
        ),
        b: wall(
          [
            [-3, -3],
            [-0.1, -0.1],
          ],
          0.2,
          2,
        ),
      }),
    );
    expect(findings).toEqual([]);
    expect(named(bodies.bodies, "b")).toHaveLength(1);
    const node = walls.nodes.findIndex(
      (p) => round(p[0]) === 0 && round(p[1]) === 0,
    );
    expect(walls.adjacency[node]).toHaveLength(3);
  });
});
