import { describe, expect, test } from "bun:test";
import { crossing, fitPattern } from "./divisions.ts";
import { partlyOverlap, placePoint, within, withinUnion } from "./region.ts";
import {
  type Arc,
  bulgedArc,
  circleEdge,
  extentAlong,
  outlineEdges,
  pathEdges,
  segment,
  stationAt,
} from "./edges.ts";
import {
  compose,
  directionIn,
  directionOut,
  edgeToPlot,
  outlineToPlot,
  frameFrom,
  movePoint,
  PLOT_FRAME,
  pointIn,
  pointOut,
} from "./frames.ts";
import {
  centroid,
  crossesItself,
  isConvex,
  meetings,
  signedArea,
} from "./shape.ts";
import { distance, type Point } from "./vector.ts";

/** Expects two points to agree to a micrometre. */
function expectPoint(actual: Point, expected: Point) {
  expect(actual[0]).toBeCloseTo(expected[0], 6);
  expect(actual[1]).toBeCloseTo(expected[1], 6);
}

describe("edges", () => {
  test("a rectangle's edges start at [x, y] along +x and run anticlockwise", () => {
    const edges = outlineEdges({ rect: [1, 2, 4, 3] });
    expect(edges.map((e) => [e.start, e.end])).toEqual([
      [
        [1, 2],
        [5, 2],
      ],
      [
        [5, 2],
        [5, 5],
      ],
      [
        [5, 5],
        [1, 5],
      ],
      [
        [1, 5],
        [1, 2],
      ],
    ]);
    expect(edges.map((e) => e.length)).toEqual([4, 3, 4, 3]);
  });

  test("a circle is one edge that starts on its +x side", () => {
    const [edge] = outlineEdges({ circle: [2, 3, 1.5] });
    expect(edge).toMatchObject({
      shape: "arc",
      start: [3.5, 3],
      end: [3.5, 3],
    });
    expect(edge?.length).toBeCloseTo(3 * Math.PI, 9);
  });

  test("a bulge of half the chord gives a semicircle, outward on an outline", () => {
    // The apse of building.md: edge 2 runs from [6.8, 8.9] to [0, 8.9] and bulges by 3.4.
    const edges = outlineEdges({
      points: [
        [0, 0],
        [6.8, 0],
        [6.8, 8.9, 3.4],
        [0, 8.9],
      ],
    });
    const apse = edges[2];
    if (apse?.shape !== "arc") throw new Error("edge 2 is not an arc");
    expectPoint(apse.centre, [3.4, 8.9]);
    expect(apse.radius).toBeCloseTo(3.4, 9);
    expect(apse.sweep).toBeCloseTo(Math.PI, 9);
    expect(apse.length).toBeCloseTo(3.4 * Math.PI, 9);
    const middle = stationAt(apse, apse.length / 2);
    expectPoint(middle.point, [3.4, 12.3]);
    expectPoint(middle.tangent, [-1, 0]);
  });

  test("a positive bulge on a chord along +x curves to −y", () => {
    // Chord 4, sagitta 1: radius (2² + 1²) / 2 = 2.5, centre 2.5 above the arc's middle at [2, −1].
    const arc = bulgedArc([0, 0], [4, 0], 1);
    expectPoint(arc.centre, [2, 1.5]);
    expect(arc.radius).toBeCloseTo(2.5, 9);
    expect(arc.sweep).toBeCloseTo(4 * Math.atan(0.5), 9);
    const middle = stationAt(arc, arc.length / 2);
    expectPoint(middle.point, [2, -1]);
    expectPoint(middle.tangent, [1, 0]);
    expectPoint(stationAt(arc, arc.length).point, [4, 0]);
  });

  test("a negative bulge curves the other way, clockwise about its centre", () => {
    const arc = bulgedArc([0, 0], [4, 0], -1);
    expectPoint(arc.centre, [2, -1.5]);
    expect(arc.sweep).toBeLessThan(0);
    expectPoint(stationAt(arc, arc.length / 2).point, [2, 1]);
  });

  test("a point along a straight edge", () => {
    const station = stationAt(segment([0, 0], [3, 4]), 2.5);
    expectPoint(station.point, [1.5, 2]);
    expectPoint(station.tangent, [0.6, 0.8]);
  });

  test("a path joins its last point to its first only when closed", () => {
    const points: [number, number][] = [
      [0, 0],
      [1, 0],
      [1, 1],
    ];
    expect(pathEdges(points, false)).toHaveLength(2);
    expect(pathEdges(points, true)).toHaveLength(3);
  });

  test("the extent of an arc along an axis includes its extreme point", () => {
    const edges = outlineEdges({ circle: [5, 0, 2] });
    expect(extentAlong(edges, [0, 0], [1, 0])).toEqual([3, 7]);
  });
});

describe("shape", () => {
  test("area, positive anticlockwise, with the segment an arc adds", () => {
    expect(signedArea(outlineEdges({ rect: [0, 0, 4, 3] }))).toBeCloseTo(12, 9);
    const clockwise = pathEdges(
      [
        [0, 0],
        [0, 3],
        [4, 3],
        [4, 0],
      ],
      true,
    );
    expect(signedArea(clockwise)).toBeCloseTo(-12, 9);
    const apse = outlineEdges({
      points: [
        [0, 0],
        [2, 0],
        [2, 2, 1],
        [0, 2],
      ],
    });
    expect(signedArea(apse)).toBeCloseTo(4 + Math.PI / 2, 9);
  });

  test("the centroid of a rectangle, and of a circle", () => {
    expectPoint(centroid(outlineEdges({ rect: [0, 0, 4, 2] })), [2, 1]);
    expectPoint(centroid(outlineEdges({ circle: [3, -1, 2] })), [3, -1]);
  });

  test("the centroid of a half-disc lies 4r/3π from its diameter", () => {
    const half = pathEdges(
      [
        [1, 0, 1],
        [-1, 0],
      ],
      true,
    );
    expectPoint(centroid(half), [0, 4 / (3 * Math.PI)]);
  });

  test("a bow tie crosses itself; a rectangle does not", () => {
    const bowTie = pathEdges(
      [
        [0, 0],
        [2, 2],
        [2, 0],
        [0, 2],
      ],
      true,
    );
    expect(crossesItself(bowTie, true)).toBe(true);
    expect(crossesItself(outlineEdges({ rect: [0, 0, 1, 1] }), true)).toBe(
      false,
    );
  });

  test("a path that doubles back along itself crosses itself", () => {
    const back = pathEdges(
      [
        [0, 0],
        [4, 0],
        [2, 0],
      ],
      false,
    );
    expect(crossesItself(back, false)).toBe(true);
  });

  test("an arc that cuts across another edge crosses it", () => {
    const edges = pathEdges(
      [
        [0, 0],
        [4, 0],
        [4, 1, -1.5],
        [0, 1],
      ],
      true,
    );
    expect(crossesItself(edges, true)).toBe(true);
  });

  test("two circles meet at two points; arcs of one circle meet where they overlap", () => {
    const points = meetings(circleEdge([0, 0], 1), circleEdge([1, 0], 1));
    expect(points).toHaveLength(2);
    for (const p of points) {
      expect(p[0]).toBeCloseTo(0.5, 9);
      expect(Math.abs(p[1])).toBeCloseTo(Math.sqrt(3) / 2, 9);
    }
    expect(meetings(circleEdge([0, 0], 1), circleEdge([5, 0], 1))).toEqual([]);
    const upper = bulgedArc([1, 0], [-1, 0], 1);
    const left = bulgedArc([0, 1], [0, -1], 1);
    expect(meetings(upper, left).length).toBeGreaterThan(0);
  });

  test("segments whose ends lie within a millimetre of each other share the length between them", () => {
    const points = meetings(
      segment([0, 0], [10, 0]),
      segment([5, 0.0005], [15, 0.0009]),
    );
    expect(points).toHaveLength(2);
    expect(points.map((p) => p[0]).sort((a, b) => a - b)).toEqual([5, 10]);
  });

  test("arcs of nearly the same circle share the length between ends that lie within a millimetre", () => {
    const arc = (centre: Point, from: number, sweep: number): Arc => {
      const at = (angle: number): Point => [
        centre[0] + 10 * Math.cos(angle),
        centre[1] + 10 * Math.sin(angle),
      ];
      return {
        shape: "arc",
        start: at(from),
        end: at(from + sweep),
        centre,
        radius: 10,
        startAngle: from,
        sweep,
        length: 10 * Math.abs(sweep),
      };
    };
    const points = meetings(
      arc([0, 0], 0, Math.PI / 2),
      arc([0.0012, 0], Math.PI / 4, Math.PI / 2),
    );
    expect(points).toHaveLength(2);
    const angles = points
      .map((p) => Math.atan2(p[1], p[0]))
      .sort((a, b) => a - b);
    expect(angles[0]).toBeCloseTo(Math.PI / 4, 3);
    expect(angles[1]).toBeCloseTo(Math.PI / 2, 3);
  });

  test("edges that meet twice within a millimetre meet once, midway between", () => {
    const circle = circleEdge([0, 0], 1.2);
    const nearly = 1.2 - 1e-9;
    for (const other of [
      segment([-3, nearly], [3, nearly]),
      circleEdge([0, nearly + 1.5], 1.5),
    ]) {
      const points = meetings(circle, other);
      expect(points).toHaveLength(1);
      expect(distance(points[0] as Point, [0, 1.2])).toBeLessThan(1e-6);
    }
  });

  test("arcs that share their ends but bulge apart share no length", () => {
    const points = meetings(
      bulgedArc([0, 0], [4, 0], 1),
      bulgedArc([0, 0], [4, 0], -1),
    );
    expect(points).toHaveLength(2);
    expect(points.some((p) => Math.abs(p[1]) > 0.5)).toBe(false);
  });

  test("convexity", () => {
    expect(isConvex(outlineEdges({ rect: [0, 0, 2, 1] }))).toBe(true);
    const ell = pathEdges(
      [
        [0, 0],
        [2, 0],
        [2, 1],
        [1, 1],
        [1, 2],
        [0, 2],
      ],
      true,
    );
    expect(isConvex(ell)).toBe(false);
    const inward = pathEdges(
      [
        [0, 0],
        [2, 0],
        [2, 2, -0.5],
        [0, 2],
      ],
      true,
    );
    expect(isConvex(inward)).toBe(false);
  });
});

describe("frames", () => {
  test("a building turned by 90 degrees", () => {
    const building = frameFrom([10, 5], 90, 0.4);
    expect(building.axis).toEqual([0, 1]);
    expect(pointOut(building, [2, 0])).toEqual([10, 7]);
    expect(pointIn(building, [10, 7])).toEqual([2, 0]);
  });

  test("a rotation written as a direction", () => {
    const frame = frameFrom([1, 1], [3, 4], 0);
    expectPoint(frame.axis, [0.6, 0.8]);
    expect(frame.rotation).toBeCloseTo(53.130102, 5);
    expectPoint(pointOut(frame, [5, 0]), [4, 5]);
    expectPoint(directionIn(frame, [3, 4]), [5, 0]);
  });

  test("a wing's frame in the plot's, through its building's", () => {
    const building = frameFrom([10, 5], 90, 0.4);
    const wing = compose(building, frameFrom([4, 0], 90, 0));
    expectPoint(wing.origin, [10, 9]);
    expect(wing.rotation).toBe(180);
    expect(wing.datum).toBe(0.4);
    expectPoint(pointOut(wing, [1, 0]), [9, 9]);
    expectPoint(movePoint(wing, building, [1, 0]), [4, 1]);
    expectPoint(movePoint(PLOT_FRAME, wing, [9, 9]), [1, 0]);
  });
});

describe("divisions", () => {
  test("bays of fixed length and shared bays", () => {
    expect(fitPattern([3.4, { count: 4, length: 3.3 }, 3.4], 20)).toMatchObject(
      {
        ok: true,
        bays: [3.4, 3.3, 3.3, 3.3, 3.3, 3.4],
      },
    );
    const shared = fitPattern([{ count: 4 }], 18.4);
    if (!shared.ok) throw new Error(shared.message);
    expect(shared.lines.map((l) => Math.round(l * 1000) / 1000)).toEqual([
      0, 4.6, 9.2, 13.8, 18.4,
    ]);
  });

  test("a pattern that does not fit", () => {
    expect(fitPattern([5, 5], 11)).toEqual({
      ok: false,
      message: "the bays add up to 10, but the length to divide is 11",
    });
    expect(fitPattern([6, { count: 2 }], 6).ok).toBe(false);
  });

  test("where a division line crosses an edge, from either end", () => {
    const forward = segment([0, 2], [10, 2]);
    const backward = segment([10, 2], [0, 2]);
    expect(crossing(forward, [0, 0], [1, 0], 3)).toBeCloseTo(3, 9);
    expect(crossing(backward, [0, 0], [1, 0], 3)).toBeCloseTo(7, 9);
    expect(crossing(forward, [0, 0], [1, 0], 12)).toBeUndefined();
    expect(
      crossing(segment([3, 0], [3, 5]), [0, 0], [1, 0], 3),
    ).toBeUndefined();
    expect(crossing(circleEdge([0, 0], 1), [0, 0], [1, 0], 0)).toBeUndefined();
  });
});

describe("edges in the plot's frame", () => {
  test("a turned arc's stations are the unturned arc's, moved into the plot", () => {
    const frame = frameFrom([10, 5], 30, 0);
    const arc = bulgedArc([0, 0], [4, 0], 1);
    const moved = edgeToPlot(frame, arc);
    for (const at of [0, 1, arc.length / 2, arc.length]) {
      const here = stationAt(arc, at);
      const there = stationAt(moved, at);
      expectPoint(there.point, pointOut(frame, here.point));
      expectPoint(there.tangent, directionOut(frame, here.tangent));
    }
  });

  test("an outline's edges all move", () => {
    const frame = frameFrom([1, 1], 90, 0);
    const { edges } = outlineToPlot(frame, {
      edges: outlineEdges({ rect: [0, 0, 2, 1] }),
    });
    expect(edges.map((e) => e.start)).toEqual([
      [1, 1],
      [1, 3],
      [0, 3],
      [0, 1],
    ]);
  });
});

describe("regions", () => {
  const apse = outlineEdges({
    points: [
      [0, 0],
      [2, 0],
      [2, 2, 1],
      [0, 2],
    ],
  });

  test("a point inside, outside and on an outline with an arc", () => {
    expect(placePoint([1, 2.5], apse)).toBe("inside");
    expect(placePoint([1, 3.5], apse)).toBe("outside");
    expect(placePoint([1, 3], apse)).toBe("on");
    expect(placePoint([2.5, 1], apse)).toBe("outside");
    expect(placePoint([0.5, 0.5], outlineEdges({ circle: [0, 0, 1] }))).toBe(
      "inside",
    );
  });

  test("containment and partial overlap", () => {
    const square = outlineEdges({ rect: [0, 0, 2, 2] });
    expect(within(outlineEdges({ rect: [0.5, 2, 1, 0.5] }), apse)).toBe(true);
    expect(within(apse, square)).toBe(false);
    expect(partlyOverlap(apse, outlineEdges({ rect: [1, 1, 2, 2] }))).toBe(
      true,
    );
    expect(partlyOverlap(square, outlineEdges({ rect: [2, 0, 1, 1] }))).toBe(
      false,
    );
    expect(partlyOverlap(square, apse)).toBe(false);
  });

  test("containment in a union of outlines", () => {
    const left = outlineEdges({ rect: [0, 0, 2, 2] });
    const right = outlineEdges({ rect: [2, 0, 2, 2] });
    const apart = outlineEdges({ rect: [2.01, 0, 2, 2] });
    const across = outlineEdges({ rect: [1, 0.5, 2, 1] });
    expect(withinUnion(across, [left, right])).toBe(true);
    expect(withinUnion(across, [left, apart])).toBe(false);
    expect(
      withinUnion(outlineEdges({ rect: [3, 0.5, 2, 1] }), [left, right]),
    ).toBe(false);
    // A frame round a hole covers every edge of an outline over the hole, but not the hole.
    const frame = [
      outlineEdges({ rect: [0, 0, 4, 1] }),
      outlineEdges({ rect: [0, 3, 4, 1] }),
      outlineEdges({ rect: [0, 1, 1, 2] }),
      outlineEdges({ rect: [3, 1, 1, 2] }),
    ];
    expect(withinUnion(outlineEdges({ rect: [0.5, 0.5, 3, 3] }), frame)).toBe(
      false,
    );
  });
});
