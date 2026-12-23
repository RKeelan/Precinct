import { describe, expect, test } from "bun:test";
import {
  arrange,
  type Face,
  inRing,
  type Ring,
  ringSegments,
} from "../layout/arrangement.ts";
import {
  absorbSlivers,
  areaOf,
  type Polygon,
  polygonsOf,
  ringFault,
} from "./rings.ts";

const box = (x: number, y: number, w: number, h: number): Ring => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];

/** The polygons of the regions that groups of boxes cover. */
function unions(...groups: Ring[][]) {
  const faces = arrange(ringSegments(groups.flat()));
  return polygonsOf(
    groups.map((group) =>
      faces.filter((face) => group.some((ring) => inRing(face.sample, ring))),
    ),
  );
}

describe("polygonsOf", () => {
  test("joins cells and drops the corners inside a straight side", () => {
    expect(unions([box(0, 0, 2, 1), box(2, 0, 2, 1), box(1, 0, 2, 1)])).toEqual(
      [[{ outer: box(0, 0, 4, 1), holes: [] }]],
    );
  });

  test("keeps a corner of a neighbour on a straight side", () => {
    const [low, high] = unions([box(0, 0, 4, 1)], [box(1, 1, 2, 1)]);
    expect(low?.[0]?.outer).toEqual([
      [0, 0],
      [4, 0],
      [4, 1],
      [3, 1],
      [1, 1],
      [0, 1],
    ]);
    expect(high?.[0]?.outer).toEqual(box(1, 1, 2, 1));
  });

  test("keeps both of two corners that are almost in one place", () => {
    const ring: Ring = [
      [0, 0],
      [4, 0],
      [4, 2],
      [2, 3],
      [2 - 2e-6, 3 + 0.5e-6],
      [0, 3],
    ];
    const [polygons] = unions([ring]);
    expect(areaOf(polygons?.[0] as Polygon)).toBeCloseTo(11, 4);
  });

  test("cuts out what the cells leave open, clockwise", () => {
    const [ring] = unions([
      box(0, 0, 3, 1),
      box(0, 2, 3, 1),
      box(0, 0, 1, 3),
      box(2, 0, 1, 3),
    ]);
    expect(ring).toEqual([
      {
        outer: box(0, 0, 3, 3),
        holes: [
          [
            [1, 1],
            [1, 2],
            [2, 2],
            [2, 1],
          ],
        ],
      },
    ]);
    expect(areaOf(ring?.[0] as { outer: Ring; holes: Ring[] })).toBe(8);
  });

  test("parts cells that meet only at a corner", () => {
    const [parts] = unions([box(0, 0, 1, 1), box(1, 1, 1, 1)]);
    expect(parts?.map(({ outer }) => outer)).toEqual([
      box(0, 0, 1, 1),
      box(1, 1, 1, 1),
    ]);
  });

  test("makes simple rings round an opening that touches the outside", () => {
    // The opening of the plate meets its side at one corner.
    const plate = box(0, 0, 4, 4);
    const opening: Ring = [
      [0, 2],
      [1, 1],
      [2, 2],
      [1, 3],
    ];
    const faces = arrange(ringSegments([plate, opening]));
    const [polygons] = polygonsOf([
      faces.filter((face) => !inRing(face.sample, opening)),
    ]);
    const rings = (polygons ?? []).flatMap(({ outer, holes }) => [
      ringFault(outer, "anticlockwise"),
      ...holes.map((hole) => ringFault(hole, "clockwise")),
    ]);
    expect(rings).toEqual(rings.map(() => undefined));
    expect(
      (polygons ?? []).reduce((sum, polygon) => sum + areaOf(polygon), 0),
    ).toBeCloseTo(14, 9);
  });
});

test("a gap within the tolerance goes to the neighbour it lies along", () => {
  const rooms = [box(0, 0, 2, 2), box(2.0005, 0, 2, 2)];
  const strip = box(2, 0, 0.0005, 2);
  const faces: Face[] = arrange(ringSegments([...rooms, strip]));
  const labels = faces.map(
    ({ sample }): number | undefined =>
      rooms.findIndex((ring) => inRing(sample, ring)) + 1 || undefined,
  );
  expect(labels).toContain(undefined);
  const filled = absorbSlivers(faces, labels, undefined);
  expect(filled).not.toContain(undefined);
  const [left, right] = polygonsOf(
    [1, 2].map((label) => faces.filter((_, i) => filled[i] === label)),
  );
  expect(left).toHaveLength(1);
  expect(right).toHaveLength(1);
});
