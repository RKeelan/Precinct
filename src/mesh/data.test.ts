import { describe, expect, test } from "bun:test";
import type { Piece, Vec3 } from "../look.ts";
import { createMeshBuffer } from "./buffer.ts";
import {
  appendMesh,
  checkMesh,
  checkPieces,
  freezeMesh,
  type MeshArrays,
} from "./data.ts";
import { cross, dot, sub } from "./vec3.ts";

/** A valid triangle in the plane y = 0, facing −y. */
function triangle(): MeshArrays & { [K in keyof MeshArrays]: number[] } {
  return {
    positions: [0, 0, 0, 1, 0, 0, 0, 0, 1],
    normals: [0, -1, 0, 0, -1, 0, 0, -1, 0],
    uvs: [0, 0, 1, 0, 0, 1],
    colours: [1, 1, 1, 1, 1, 1, 1, 1, 1],
    indices: [0, 1, 2],
  };
}

describe("checkMesh", () => {
  test("finds nothing wrong with valid faces, or with none", () => {
    expect(checkMesh(triangle())).toEqual([]);
    expect(checkMesh(createMeshBuffer())).toEqual([]);
    expect(checkMesh(freezeMesh(triangle()))).toEqual([]);
  });

  test("reports an array that is not a whole number of vertices", () => {
    const mesh = triangle();
    mesh.uvs.push(0);
    expect(checkMesh(mesh)).toEqual([
      "uvs holds 7 numbers, which is not a multiple of 2",
    ]);
  });

  test("reports vertex arrays that disagree in length", () => {
    const mesh = triangle();
    mesh.colours.push(1, 1, 1);
    expect(checkMesh(mesh)).toEqual([
      "the vertex arrays disagree in length: 3 positions, 3 normals, 3 uvs and 4 colours",
    ]);
  });

  test("reports indices that are not a whole number of triangles", () => {
    const mesh = triangle();
    mesh.indices.push(0);
    expect(checkMesh(mesh)).toEqual([
      "indices holds 4 numbers, which is not a multiple of 3",
    ]);
  });

  test("reports numbers that are not finite", () => {
    const mesh = triangle();
    mesh.normals[4] = Number.NaN;
    mesh.uvs[1] = Number.POSITIVE_INFINITY;
    mesh.uvs[3] = Number.NEGATIVE_INFINITY;
    expect(checkMesh(mesh)).toEqual([
      "normals has 1 number, at 4, that is not finite",
      "uvs has 2 numbers, the first at 1, that are not finite",
    ]);
  });

  test("reports normals whose length is more than 0.005 from 1", () => {
    const mesh = triangle();
    mesh.normals = [0, -1.0049, 0, 0, -0.9951, 0, 0.6, -0.8, 0];
    expect(checkMesh(mesh)).toEqual([]);
    mesh.normals = [0, -1.0051, 0, 0, 0, 0, 0, -0.5, 0];
    expect(checkMesh(mesh)).toEqual([
      "3 normals are not of unit length, the first at vertex 0",
    ]);
    mesh.normals = [0, -1, 0, 0, -1, 0, 0, -0.9949, 0];
    expect(checkMesh(mesh)).toEqual([
      "1 normal is not of unit length, the first at vertex 2",
    ]);
  });

  test("reports indices that name no vertex", () => {
    for (const index of [3, -1, 1.5, Number.NaN]) {
      const mesh = triangle();
      mesh.indices[2] = index;
      expect(checkMesh(mesh)).toEqual([
        "indices has 1 number, at 2, that is not the number of a vertex",
      ]);
    }
  });

  test("reports triangles with no area, with a repeated corner or corners in a line", () => {
    const mesh = triangle();
    mesh.positions.push(2, 0, 0);
    mesh.normals.push(0, -1, 0);
    mesh.uvs.push(0, 0);
    mesh.colours.push(1, 1, 1);
    mesh.indices.push(0, 1, 3, 2, 2, 0);
    expect(checkMesh(mesh)).toEqual([
      "2 triangles have no area, the first at index 3",
    ]);
    mesh.indices.length = 6;
    expect(checkMesh(mesh)).toEqual([
      "1 triangle has no area, the first at index 3",
    ]);
  });

  test("reports triangles that do not run anticlockwise seen from their normal's side", () => {
    const mesh = triangle();
    mesh.indices = [0, 2, 1];
    expect(checkMesh(mesh)).toEqual([
      "1 triangle does not run anticlockwise seen from the normal's side, the first at index 0",
    ]);
    // A normal in the triangle's plane is not on either side of it.
    mesh.indices = [0, 1, 2, 0, 1, 2, 0, 2, 1];
    mesh.normals = [1, 0, 0, 0, -1, 0, 0, -1, 0];
    expect(checkMesh(mesh)).toEqual([
      "3 triangles do not run anticlockwise seen from the normal's side, the first at index 0",
    ]);
  });

  test("reports a triangle whose corner is not finite as having no area", () => {
    const mesh = triangle();
    mesh.positions[0] = Number.NaN;
    expect(checkMesh(mesh)).toEqual([
      "positions has 1 number, at 0, that is not finite",
      "1 triangle has no area, the first at index 0",
    ]);
  });
});

describe("freezeMesh", () => {
  test("copies the arrays into typed arrays and clamps colours to the range from 0 to 1", () => {
    const mesh = triangle();
    mesh.colours = [1.5, -0.25, 0.5, 1, 1, 1, 1, 1, 1];
    const data = freezeMesh(mesh);
    expect(data.positions).toEqual(new Float32Array(mesh.positions));
    expect(data.normals).toEqual(new Float32Array(mesh.normals));
    expect(data.uvs).toEqual(new Float32Array(mesh.uvs));
    expect(data.colours).toEqual(
      new Float32Array([1, 0, 0.5, 1, 1, 1, 1, 1, 1]),
    );
    expect(data.indices).toEqual(new Uint32Array([0, 1, 2]));
  });
});

describe("appendMesh", () => {
  test("appends faces as they are without a frame, numbering after the target's vertices", () => {
    const target = createMeshBuffer();
    expect(appendMesh(target, freezeMesh(triangle()))).toEqual({
      start: 0,
      count: 3,
    });
    expect(appendMesh(target, triangle())).toEqual({ start: 3, count: 3 });
    expect(target.positions).toEqual([
      ...triangle().positions,
      ...triangle().positions,
    ]);
    expect(target.indices).toEqual([0, 1, 2, 3, 4, 5]);
    expect(checkMesh(target)).toEqual([]);
  });

  test("turns positions and normals by the frame's rotation and moves positions by its origin", () => {
    const target = createMeshBuffer();
    appendMesh(target, triangle(), { origin: [10, 20, 1], rotation: 90 });
    // A quarter turn anticlockwise takes +x to +y and −y to +x.
    expect(target.positions).toEqual([10, 20, 1, 10, 21, 1, 10, 20, 2]);
    expect(target.normals).toEqual([1, 0, 0, 1, 0, 0, 1, 0, 0]);
    expect(target.uvs).toEqual(triangle().uvs);
    expect(target.colours).toEqual(triangle().colours);
  });

  test("turns by any angle, and by the same angle less a whole turn", () => {
    for (const rotation of [30, -330, 390]) {
      const target = createMeshBuffer();
      appendMesh(target, triangle(), { origin: [0, 0, 0], rotation });
      const [x, y, z] = target.positions.slice(3, 6);
      expect(x).toBeCloseTo(Math.sqrt(3) / 2, 12);
      expect(y).toBeCloseTo(0.5, 12);
      expect(z).toBe(0);
      const [nx, ny] = target.normals;
      expect(nx).toBeCloseTo(0.5, 12);
      expect(ny).toBeCloseTo(-Math.sqrt(3) / 2, 12);
    }
  });

  test("keeps a triangle anticlockwise from its normal's side", () => {
    const target = createMeshBuffer();
    appendMesh(target, triangle(), { origin: [3, -2, 0], rotation: 217 });
    const corner = (i: number) =>
      target.positions.slice(3 * i, 3 * i + 3) as Vec3;
    const [a, b, c] = [corner(0), corner(1), corner(2)];
    const normal = target.normals.slice(0, 3) as Vec3;
    expect(dot(cross(sub(b, a), sub(c, a)), normal)).toBeGreaterThan(0);
  });
});

describe("checkPieces", () => {
  const indices = (count: number) => ({ indices: new Uint32Array(count) });
  const piece = (material: string, start: number, count: number): Piece => ({
    feature: `${material}-${start}`,
    part: "wall",
    material,
    side: "outside",
    start,
    count,
  });

  test("finds nothing wrong with pieces that divide every buffer's triangles", () => {
    expect(
      checkPieces({
        buffers: { masonry: indices(12), glass: indices(3), earth: indices(0) },
        pieces: [
          piece("masonry", 6, 6),
          piece("glass", 0, 3),
          piece("masonry", 0, 6),
          piece("masonry", 12, 0),
        ],
      }),
    ).toEqual([]);
  });

  test("reports a piece of a material with no buffer, or that is not whole triangles", () => {
    expect(
      checkPieces({
        buffers: { masonry: indices(6) },
        pieces: [
          piece("glass", 0, 3),
          piece("masonry", 0, 4),
          piece("masonry", 1, 3),
          piece("masonry", -3, 3),
          piece("masonry", 0, 6),
        ],
      }),
    ).toEqual([
      "piece 0 (wall of glass-0) is in glass, which has no buffer",
      "piece 1 (wall of masonry-0) starts at 0 with 4 indices, which is not a whole number of triangles",
      "piece 2 (wall of masonry-1) starts at 1 with 3 indices, which is not a whole number of triangles",
      "piece 3 (wall of masonry--3) starts at -3 with 3 indices, which is not a whole number of triangles",
    ]);
  });

  test("reports a piece past the end of its buffer, pieces that overlap, and indices in no piece", () => {
    expect(
      checkPieces({
        buffers: { masonry: indices(6) },
        pieces: [piece("masonry", 3, 6)],
      }),
    ).toEqual([
      "piece 0 (wall of masonry-3) ends at 9, past the 6 indices of masonry",
      "indices 0 to 5 of masonry are in no piece",
    ]);
    expect(
      checkPieces({
        buffers: { masonry: indices(18) },
        pieces: [
          piece("masonry", 0, 6),
          piece("masonry", 3, 3),
          piece("masonry", 9, 3),
        ],
      }),
    ).toEqual([
      "piece 1 (wall of masonry-3) overlaps another piece of masonry",
      "indices 6 to 8 of masonry are in no piece",
      "indices 12 to 17 of masonry are in no piece",
    ]);
  });
});
