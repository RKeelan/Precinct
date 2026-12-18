import { describe, expect, test } from "bun:test";
import type { Rgb, Vec2, Vec3 } from "../look.ts";
import { createMeshBuffer } from "./buffer.ts";
import { checkMesh } from "./data.ts";

const square: Vec3[] = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
];
const white: Rgb = [1, 1, 1];
const squareUvs: Vec2[] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

describe("poly", () => {
  test("appends a polygon anticlockwise from above as a fan with the normal up", () => {
    const buffer = createMeshBuffer();
    buffer.poly(square, squareUvs, white);
    expect(buffer.positions).toEqual(square.flat());
    expect(buffer.normals).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
    expect(buffer.uvs).toEqual(squareUvs.flat());
    expect(buffer.colours).toEqual(Array(12).fill(1));
    expect(buffer.indices).toEqual([0, 1, 2, 0, 2, 3]);
    expect(checkMesh(buffer)).toEqual([]);
  });

  test("numbers its vertices after those the buffer already holds", () => {
    const buffer = createMeshBuffer();
    expect(buffer.vertexCount()).toBe(0);
    buffer.poly(square, squareUvs, white);
    expect(buffer.vertexCount()).toBe(4);
    buffer.poly(square.slice(0, 3), squareUvs.slice(0, 3), white);
    expect(buffer.indices.slice(6)).toEqual([4, 5, 6]);
    expect(buffer.vertexCount()).toBe(7);
  });

  test("gives a triangle in the plane y = 0 the normal its points run anticlockwise from", () => {
    const buffer = createMeshBuffer();
    buffer.poly(
      [
        [0, 0, 0],
        [1, 0, 0],
        [0, 0, 1],
      ],
      () => [0, 0],
      white,
    );
    expect(buffer.normals.slice(0, 3)).toEqual([0, -1, 0]);
  });

  test("gives a sloping triangle its unit normal", () => {
    const buffer = createMeshBuffer();
    buffer.poly(
      [
        [0, 0, 0],
        [1, 0, 0],
        [0, 1, 1],
      ],
      () => [0, 0],
      white,
    );
    const [x, y, z] = buffer.normals;
    expect(x).toBe(0);
    expect(y).toBeCloseTo(-Math.SQRT1_2, 12);
    expect(z).toBeCloseTo(Math.SQRT1_2, 12);
  });

  test("turns the polygon over when its normal points away from facing", () => {
    const buffer = createMeshBuffer();
    const normals: Vec3[] = [];
    buffer.poly(
      square,
      (point, normal) => {
        normals.push(normal);
        return [point[0], point[1]];
      },
      white,
      [0, 0, -5],
    );
    expect(buffer.normals).toEqual([0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1]);
    expect(buffer.indices).toEqual([0, 2, 1, 0, 3, 2]);
    expect(normals).toEqual(Array(4).fill([0, 0, -1]));
    // The uvs still belong to the points they were given for.
    expect(buffer.uvs).toEqual(squareUvs.flat());
  });

  test("keeps the polygon as it is when facing is on its side or square to it", () => {
    for (const facing of [
      [1, 1, 3],
      [1, 0, 0],
    ] as Vec3[]) {
      const buffer = createMeshBuffer();
      buffer.poly(square, squareUvs, white, facing);
      expect(buffer.indices).toEqual([0, 1, 2, 0, 2, 3]);
      expect(buffer.normals.slice(0, 3)).toEqual([0, 0, 1]);
    }
  });

  test("takes one colour, a colour for each point, or a function of the point", () => {
    const red: Rgb = [1, 0, 0];
    const one = createMeshBuffer();
    one.poly(square.slice(0, 3), squareUvs.slice(0, 3), red);
    expect(one.colours).toEqual([1, 0, 0, 1, 0, 0, 1, 0, 0]);

    const each = createMeshBuffer();
    each.poly(square.slice(0, 3), squareUvs.slice(0, 3), [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ]);
    expect(each.colours).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);

    const shaded = createMeshBuffer();
    shaded.poly(square.slice(0, 3), squareUvs.slice(0, 3), (point) => [
      point[0],
      point[1],
      0.5,
    ]);
    expect(shaded.colours).toEqual([0, 0, 0.5, 1, 0, 0.5, 1, 1, 0.5]);
  });

  test("rejects fewer than three points, and uvs or colours that do not match the points", () => {
    const buffer = createMeshBuffer();
    expect(() =>
      buffer.poly(square.slice(0, 2), squareUvs.slice(0, 2), white),
    ).toThrow("a polygon needs 3 points or more, not 2");
    expect(() => buffer.poly(square, squareUvs.slice(0, 3), white)).toThrow(
      "3 uvs for 4 points",
    );
    expect(() => buffer.poly(square, squareUvs, [white, white])).toThrow(
      "2 colours for 4 points",
    );
    expect(buffer.positions).toEqual([]);
  });
});

describe("grid", () => {
  const corners: [Vec3, Vec3, Vec3, Vec3] = [
    [0, 0, 0],
    [2, 0, 0],
    [2, 0, 1],
    [0, 0, 1],
  ];

  test("appends nu by nv quadrilaterals between the corners, anticlockwise from the front", () => {
    const buffer = createMeshBuffer();
    const calls: number[][] = [];
    buffer.grid(
      ...corners,
      2,
      1,
      (a, t) => [a * 4, t],
      (point, a, t) => {
        calls.push([...point, a, t]);
        return [a, t, 1];
      },
    );
    expect(buffer.positions).toEqual([
      0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 0, 1, 1, 0, 1, 2, 0, 1,
    ]);
    expect(buffer.normals).toEqual(Array(6).fill([0, -1, 0]).flat());
    expect(buffer.uvs).toEqual([0, 0, 2, 0, 4, 0, 0, 1, 2, 1, 4, 1]);
    expect(buffer.colours).toEqual([
      0, 0, 1, 0.5, 0, 1, 1, 0, 1, 0, 1, 1, 0.5, 1, 1, 1, 1, 1,
    ]);
    expect(calls[4]).toEqual([1, 0, 1, 0.5, 1]);
    expect(buffer.indices).toEqual([0, 1, 4, 0, 4, 3, 1, 2, 5, 1, 5, 4]);
    expect(checkMesh(buffer)).toEqual([]);
  });

  test("turns the patch over when its normal points away from facing", () => {
    const buffer = createMeshBuffer();
    buffer.grid(
      ...corners,
      1,
      1,
      () => [0, 0],
      () => white,
      [0, 1, 0],
    );
    expect(buffer.normals).toEqual(Array(4).fill([0, 1, 0]).flat());
    expect(buffer.indices).toEqual([0, 3, 1, 0, 2, 3]);
  });

  test("gives corners out of one plane the normal found by Newell's method", () => {
    const buffer = createMeshBuffer();
    buffer.grid(
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 1],
      [0, 1, 0],
      2,
      2,
      () => [0, 0],
      () => white,
    );
    const expected = [-1, -1, 2].map((v) => v / Math.sqrt(6));
    buffer.normals.forEach((value, i) => {
      expect(value).toBeCloseTo(expected[i % 3] as number, 12);
    });
    // The middle vertex lies on the bilinear patch.
    expect(buffer.positions.slice(12, 15)).toEqual([0.5, 0.5, 0.25]);
  });

  test("rejects counts that are not whole numbers from 1", () => {
    const buffer = createMeshBuffer();
    const grid = (nu: number, nv: number) => () =>
      buffer.grid(
        ...corners,
        nu,
        nv,
        () => [0, 0],
        () => white,
      );
    expect(grid(0, 1)).toThrow("nu must be a whole number from 1, not 0");
    expect(grid(1, 1.5)).toThrow("nv must be a whole number from 1, not 1.5");
  });
});

describe("a face with no area", () => {
  test("is rejected by poly and grid, which append nothing for it", () => {
    const buffer = createMeshBuffer();
    const line: Vec3[] = [
      [0, 0, 0],
      [1, 1, 1],
      [2, 2, 2],
    ];
    expect(() => buffer.poly(line, () => [0, 0], white)).toThrow(
      "the face has no area, so it has no normal",
    );
    expect(() =>
      buffer.grid(
        [0, 0, 0],
        [1, 0, 0],
        [1, 0, 0],
        [0, 0, 0],
        1,
        1,
        () => [0, 0],
        () => white,
      ),
    ).toThrow("the face has no area, so it has no normal");
    expect(buffer.positions).toEqual([]);
    expect(buffer.indices).toEqual([]);
  });
});
