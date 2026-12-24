/** The division of polygons into triangles that survive the single precision of a model. */

import { describe, expect, test } from "bun:test";
import type { MeshBuffer, Vec3 } from "../look.ts";
import { randomOf } from "../layout/test-coverage.ts";
import { into } from "../looks/plain/geometry.ts";
import { createMeshBuffer } from "./buffer.ts";
import { appendMesh, checkMesh, freezeMesh } from "./data.ts";
import type { Point } from "../model/vector.ts";
import { divide, isLow } from "./divide.ts";
import { cross, newell, sub } from "./vec3.ts";

function polygon(face: MeshBuffer, points: Vec3[]) {
  face.poly(points, () => [0, 0], [1, 1, 1]);
}

/** Appends a polygon as the plain look does, without what is too narrow for single precision. */
function sink(face: MeshBuffer, points: Vec3[]) {
  into(face)(points, [0, 0, 1]);
}

/** A polygon as a model holds it: turned and moved into the plot, in single precision. */
function placed(
  points: Vec3[],
  rotation: number,
  by = polygon,
  [x, y]: Point = [84.2, 61.7],
) {
  const face = createMeshBuffer();
  by(face, points);
  const model = createMeshBuffer();
  appendMesh(model, face, { origin: [x, y, 3.4], rotation });
  return freezeMesh(model);
}

function areaOf({ positions, indices }: ReturnType<typeof freezeMesh>) {
  const at = (i: number): Vec3 => {
    const k = 3 * (indices[i] as number);
    return [...positions.slice(k, k + 3)] as Vec3;
  };
  let area = 0;
  for (let i = 0; i < indices.length; i += 3)
    area +=
      Math.hypot(...cross(sub(at(i + 1), at(i)), sub(at(i + 2), at(i)))) / 2;
  return area;
}

describe("a polygon with a corner that is nearly straight", () => {
  // The upright edge of a covering, 1.4 mm long, with a corner 0.03 micrometres out of line.
  const edge: Vec3[] = [
    [0, 0.0014, 0],
    [0, 0.0005, 0],
    [0, 0, 3e-8],
    [0, 0, 0.08],
    [0, 0.0014, 0.08],
  ];
  test.each([0, 1, 2, 3, 4])("starting from corner %i", (first) => {
    const mesh = placed([...edge.slice(first), ...edge.slice(0, first)], 217.8);
    expect(checkMesh(mesh)).toEqual([]);
    expect(mesh.indices.length).toBe(9);
    expect(areaOf(mesh)).toBeCloseTo(0.0014 * 0.08, 6);
  });
});

test("polygons keep every triangle, for a caller whose triangles must meet edge to edge", () => {
  const triangle: Vec3[] = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1e-5, 0],
  ];
  expect(placed(triangle, 0).indices.length).toBe(3);
});

test("a polygon with a side shorter than rounding leaves out the triangle on that side", () => {
  const mesh = placed(
    [
      [0, 0, 0],
      [1e-6, 1e-6, 0],
      [1, 0.8, 0],
      [0, 1, 0],
    ],
    33.3,
    sink,
  );
  expect(checkMesh(mesh)).toEqual([]);
  expect(mesh.indices.length).toBe(3);
  expect(areaOf(mesh)).toBeCloseTo(0.5, 4);
});

test("a polygon narrower than rounding leaves nothing", () => {
  const mesh = placed(
    [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2e-6, 0],
      [0, 2e-6, 0],
    ],
    33.3,
    sink,
  );
  expect(mesh.positions.length).toBe(0);
});

test("no triangle that is kept turns over at any angle, far from the origin", () => {
  for (const height of [2e-5, 3e-5, 4e-5, 5e-5, 6e-5])
    for (let rotation = 0; rotation < 360; rotation++) {
      const low: Vec3[] = [
        [0, 0, 0],
        [1, 0, 0],
        [0.4, height, 0],
      ];
      const mesh = placed(low, rotation, sink, [471.3, 498.6]);
      expect(checkMesh(mesh)).toEqual([]);
    }
});

test.each<[string, Point]>([
  ["near the origin", [84.2, 61.7]],
  ["far from it", [471.3, 498.6]],
])("random polygons %s keep their area and stay the right way up", (_, at) => {
  const random = randomOf(41);
  for (let i = 0; i < 400; i++) {
    // Corners on an ellipse, with others on the chords between them, some of them very close.
    const [width, depth] = [10 ** (-3 * random()), 1 + random()];
    const corners = Array.from(
      { length: 3 + Math.floor(5 * random()) },
      () => 2 * Math.PI * random(),
    )
      .sort((a, b) => a - b)
      .map((t): Vec3 => [width * Math.cos(t), depth * Math.sin(t), 0]);
    const points = corners.flatMap((a, k) => {
      const b = corners[(k + 1) % corners.length] as Vec3;
      const between = Array.from({ length: Math.floor(3 * random()) }, () =>
        random() < 0.5 ? random() : 10 ** (-7 * random()),
      ).sort((s, t) => s - t);
      return [0, ...between].map((t) =>
        a.map((v, j) => v + t * ((b[j] as number) - v)),
      ) as Vec3[];
    });
    const area = Math.hypot(...newell(points)) / 2;
    if (area === 0) continue;
    const mesh = placed(points, 360 * random(), sink, at);
    expect(checkMesh(mesh)).toEqual([]);
    // Nothing is left out but strips narrower than rounding.
    expect(Math.abs(areaOf(mesh) - area)).toBeLessThan(5e-4);
  }
});

describe("a polygon with many corners", () => {
  /** Divides a regular polygon, and counts how often a corner is read. */
  function divided(sides: number, radius: number) {
    const corners = Array.from({ length: sides }, (_, i): Vec3 => {
      const angle = (2 * Math.PI * i) / sides;
      return [radius * Math.cos(angle), radius * Math.sin(angle), 0];
    });
    let reads = 0;
    const points = new Proxy(corners, {
      get(target, key, receiver) {
        // Stops a search that would run for minutes.
        if (typeof key === "string" && /^[0-9]+$/.test(key) && ++reads > 1e6)
          throw new Error("the corners are read too often");
        return Reflect.get(target, key, receiver);
      },
    });
    return { triangles: divide(points, [0, 0, 1]), reads };
  }

  test("is divided in a time in proportion to them", () => {
    // Every division of these has a triangle at a corner that is lower than rounding.
    for (const [sides, radius] of [
      [33, 0.0005],
      [200, 0.02],
      [1000, 1],
      [4000, 1],
    ] as const) {
      const { triangles, reads } = divided(sides, radius);
      expect(triangles.length).toBe(sides - 2);
      // The search of the last 32 corners is the same for every polygon.
      expect(reads).toBeLessThan(20_000 + 20 * sides);
    }
  });

  /** Points along a quarter of an ellipse and the square corner at its centre. */
  const quarter = [
    ...Array.from({ length: 100 }, (_, i): Vec3 => {
      const angle = (Math.PI * i) / 198;
      return [0.05 * Math.cos(angle), 0.2 * Math.sin(angle), 0];
    }),
    [0, 0, 0] as Vec3,
  ];
  /** A half circle whose straight side has two more points on it, the first of them its start. */
  const half = [
    [-0.5, 0, 0] as Vec3,
    [0.1, 0, 0] as Vec3,
    ...Array.from({ length: 60 }, (_, i): Vec3 => {
      const angle = (Math.PI * i) / 59;
      return [Math.cos(angle), Math.sin(angle), 0];
    }),
  ];
  /** A rectangle with 8 points between the ends of each side, which bows out by 0.1 mm. */
  const bowed = [
    [0, 0, 4, 0],
    [4, 0, 4, 3],
    [4, 3, 0, 3],
    [0, 3, 0, 0],
  ].flatMap((side) => {
    const [ax, ay, bx, by] = side as [number, number, number, number];
    const [dx, dy] = [bx - ax, by - ay];
    const length = Math.hypot(dx, dy);
    return Array.from({ length: 9 }, (_, i): Vec3 => {
      const t = i / 9;
      const out = (0.0001 * 4 * t * (1 - t)) / length;
      return [ax + t * dx + out * dy, ay + t * dy - out * dx, 0];
    });
  });
  test.each([
    ["a quarter of an ellipse", quarter],
    ["a half circle with points on its straight side", half],
    ["a rectangle with points on its sides, which bow", bowed],
  ])("has no low triangle where it is %s", (_, points) => {
    for (const first of [0, 1, 20, points.length - 1]) {
      const turned = [...points.slice(first), ...points.slice(0, first)];
      const triangles = divide(turned, [0, 0, 1]);
      expect(triangles.length).toBe(points.length - 2);
      expect(
        triangles.filter((corners) => isLow(turned, corners, [0, 0, 1])),
      ).toEqual([]);
    }
  });
});
