import { describe, expect, test } from "bun:test";
import { segment } from "../model/edges.ts";
import type { Point } from "../model/vector.ts";
import { adjacency, buildGraph, type Centreline } from "./graph.ts";

/** Centrelines of free-standing walls, one segment each, named by letter. */
function lines(...ends: [Point, Point][]): Centreline[] {
  return ends.map(([start, end], i) => ({
    owner: { sort: "wall", id: String.fromCharCode(97 + i), edge: 0 },
    edge: segment(start, end),
  }));
}

describe("buildGraph", () => {
  test("segments that coincide within a millimetre are cut where they begin and cease to coincide", () => {
    const graph = buildGraph(
      lines(
        [
          [0, 0],
          [10, 0],
        ],
        [
          [5, 0.0005],
          [15, 0.0009],
        ],
      ),
      [],
    );
    expect(
      graph.stretches.map((s) => [
        s.pieces.map((p) => p.owner.id).join(""),
        Math.round(s.edge.length * 1000) / 1000,
      ]),
    ).toEqual([
      ["a", 5],
      ["ab", 5],
      ["b", 5],
    ]);
  });

  test("points within a millimetre of each other through a chain of others are one node", () => {
    const graph = buildGraph(
      lines(
        [
          [0, 0],
          [5, 0],
        ],
        [
          [5.0008, 0],
          [5.0008, 5],
        ],
        [
          [5.0016, 0],
          [10, 0],
        ],
      ),
      [],
    );
    expect(graph.nodes).toHaveLength(4);
    const [a, b, c] = graph.stretches;
    expect(a?.end).toBe(1);
    expect(b?.start).toBe(1);
    expect(c?.start).toBe(1);
  });

  test("an edge of a cutter cuts the centrelines it crosses", () => {
    const graph = buildGraph(
      lines([
        [0, 0],
        [10, 0],
      ]),
      [segment([4, -1], [4, 1])],
    );
    expect(graph.stretches.map((s) => s.edge.length)).toEqual([4, 6]);
  });
});

describe("adjacency", () => {
  test("lists the stretches at each node in anticlockwise order, with the direction each leaves", () => {
    const graph = buildGraph(
      lines(
        [
          [-1, 0],
          [1, 0],
        ],
        [
          [0, 1],
          [0, -1],
        ],
      ),
      [],
    );
    const centre = graph.nodes.findIndex((p) => p[0] === 0 && p[1] === 0);
    const ends = adjacency(graph)[centre] ?? [];
    expect(
      ends.map((e) => [
        Math.round(e.tangent[0]) + 0,
        Math.round(e.tangent[1]) + 0,
        e.outgoing,
      ]),
    ).toEqual([
      [1, 0, true],
      [0, 1, false],
      [-1, 0, false],
      [0, -1, true],
    ]);
    for (const e of ends) {
      const s = graph.stretches[e.stretch];
      expect(e.outgoing ? s?.start : s?.end).toBe(centre);
    }
  });
});
