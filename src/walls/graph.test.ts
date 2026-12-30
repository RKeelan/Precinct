import { describe, expect, test } from "bun:test";
import { bulgedArc, segment } from "../model/edges.ts";
import type { Point } from "../model/vector.ts";
import { distance } from "../model/vector.ts";
import { adjacency, buildGraph, type Centreline, Nodes } from "./graph.ts";

/** Centrelines of free-standing walls, one segment each, named by letter. */
function lines(...ends: [Point, Point][]): Centreline[] {
  return ends.map(([start, end], i) => ({
    owner: { sort: "wall", id: String.fromCharCode(97 + i), edge: 0 },
    edge: segment(start, end),
  }));
}

describe("Nodes", () => {
  test("points within a millimetre of each other through a chain of others are one node, in any order", () => {
    for (const order of [
      [0, 0.0008, 0.0016],
      [0, 0.0016, 0.0008],
      [0.0016, 0, 0.0008],
    ]) {
      const nodes = new Nodes();
      for (const x of order) nodes.add([x, 0]);
      const { points, nodeOf } = nodes.resolve();
      expect(nodeOf).toEqual([0, 0, 0]);
      expect(points).toEqual([[order[0] as number, 0]]);
    }
  });

  test("a point added again is held once, and changes neither its node nor the node's span", () => {
    const places: Point[] = [
      [0.0008, 0],
      [0, 0],
      [5, 5],
      [0.0016, 0],
    ];
    const nodes = new Nodes();
    const indices = [1, 2, 3].map(() => places.map((p) => nodes.add([...p])));
    expect(indices).toEqual(indices.map(() => [0, 1, 2, 3]));
    // Zero and negative zero are one position.
    expect(nodes.add([-0, 0])).toBe(1);
    expect(nodes.resolve()).toEqual({
      points: [
        [0.0008, 0],
        [5, 5],
      ],
      nodeOf: [0, 0, 1, 0],
      spans: [0.0016, 0],
    });
  });
});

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

describe("partOf", () => {
  test("an arc cut at a node off its circle stays on the circle and ends beside the node", () => {
    const graph = buildGraph(
      [
        ...lines([
          [4.0008, 0],
          [8, 0],
        ]),
        {
          owner: { sort: "wall", id: "b", edge: 0 },
          edge: bulgedArc([0, 0], [4, 0], 1),
        },
      ],
      [],
    );
    const arc = graph.stretches.find((s) => s.edge.shape === "arc")?.edge;
    if (arc?.shape !== "arc") throw new Error("no arc");
    expect(graph.nodes).toContainEqual([4.0008, 0]);
    expect(distance(arc.end, [4, 0])).toBeLessThan(1e-9);
    const original = bulgedArc([0, 0], [4, 0], 1);
    if (original.shape !== "arc") throw new Error("no arc");
    expect(distance(arc.centre, original.centre)).toBeLessThan(1e-9);
    expect(arc.radius).toBeCloseTo(original.radius, 9);
    expect(arc.sweep).toBeCloseTo(original.sweep, 9);
  });
});

describe("adjacency", () => {
  test("of stretches that leave a node in one direction, the one turning further right comes first", () => {
    // An arc over a chord of (3, 4) that bulges by a quarter of the chord leaves along the x axis.
    const arcs = [
      { id: "left", edge: bulgedArc([0, 0], [3, 4], 1.25) },
      { id: "right", edge: bulgedArc([0, 0], [3, -4], -1.25) },
    ];
    for (const order of [arcs, [...arcs].reverse()]) {
      const graph = buildGraph(
        [
          ...lines([
            [0, 0],
            [4, 0],
          ]),
          ...order.map(({ id, edge }) => ({
            owner: { sort: "wall" as const, id, edge: 0 },
            edge,
          })),
        ],
        [],
      );
      const origin = graph.nodes.findIndex((p) => distance(p, [0, 0]) < 1e-9);
      const names = (adjacency(graph)[origin] ?? []).map(
        (end) => graph.stretches[end.stretch]?.pieces[0]?.owner.id,
      );
      expect(names).toEqual(["right", "a", "left"]);
    }
  });
});
