/** The mesh buffer a look appends its faces to. See "Mesh buffers" in `docs/specs/look.md`. */

import type { MeshBuffer, Rgb, Vec2, Vec3 } from "../look.ts";
import { divide } from "./divide.ts";
import { dot, newell } from "./vec3.ts";

/** Returns an empty mesh buffer. */
export function createMeshBuffer(): MeshBuffer {
  return new ArrayMeshBuffer();
}

class ArrayMeshBuffer implements MeshBuffer {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  colours: number[] = [];
  indices: number[] = [];

  poly(
    points: Vec3[],
    uvs: Vec2[] | ((point: Vec3, normal: Vec3) => Vec2),
    colour: Rgb | Rgb[] | ((point: Vec3) => Rgb),
    facing?: Vec3,
  ): void {
    const n = points.length;
    if (n < 3) {
      throw new RangeError(`a polygon needs 3 points or more, not ${n}`);
    }
    if (Array.isArray(uvs) && uvs.length !== n) {
      throw new RangeError(`${uvs.length} uvs for ${n} points`);
    }
    if (isRgbList(colour) && colour.length !== n) {
      throw new RangeError(`${colour.length} colours for ${n} points`);
    }
    const { normal, flip } = orient(newell(points), facing);
    const base = this.vertexCount();
    points.forEach((point, i) => {
      const uv = typeof uvs === "function" ? uvs(point, normal) : uvs[i];
      const rgb =
        typeof colour === "function"
          ? colour(point)
          : isRgbList(colour)
            ? colour[i]
            : colour;
      this.vertex(point, normal, uv as Vec2, rgb as Rgb);
    });
    for (const [a, b, c] of divide(points, flip ? reverse(normal) : normal))
      this.triangle(base + a, base + b, base + c, flip);
  }

  grid(
    c00: Vec3,
    c10: Vec3,
    c11: Vec3,
    c01: Vec3,
    nu: number,
    nv: number,
    uv: (a: number, t: number) => Vec2,
    colour: (point: Vec3, a: number, t: number) => Rgb,
    facing?: Vec3,
  ): void {
    for (const [name, count] of [
      ["nu", nu],
      ["nv", nv],
    ] as const) {
      if (!Number.isInteger(count) || count < 1) {
        throw new RangeError(
          `${name} must be a whole number from 1, not ${count}`,
        );
      }
    }
    const { normal, flip } = orient(newell([c00, c10, c11, c01]), facing);
    const base = this.vertexCount();
    for (let j = 0; j <= nv; j++) {
      const t = j / nv;
      for (let i = 0; i <= nu; i++) {
        const a = i / nu;
        const point = bilinear(c00, c10, c11, c01, a, t);
        this.vertex(point, normal, uv(a, t), colour(point, a, t));
      }
    }
    const row = nu + 1;
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const v00 = base + j * row + i;
        const v10 = v00 + 1;
        const v01 = v00 + row;
        const v11 = v01 + 1;
        this.triangle(v00, v10, v11, flip);
        this.triangle(v00, v11, v01, flip);
      }
    }
  }

  vertexCount(): number {
    return this.positions.length / 3;
  }

  private vertex(point: Vec3, normal: Vec3, uv: Vec2, rgb: Rgb): void {
    this.positions.push(point[0], point[1], point[2]);
    this.normals.push(normal[0], normal[1], normal[2]);
    this.uvs.push(uv[0], uv[1]);
    this.colours.push(rgb[0], rgb[1], rgb[2]);
  }

  /** Appends the triangle `a`, `b`, `c`, or `a`, `c`, `b` when `flip` is set. */
  private triangle(a: number, b: number, c: number, flip: boolean): void {
    if (flip) this.indices.push(a, c, b);
    else this.indices.push(a, b, c);
  }
}

function isRgbList(
  colour: Rgb | Rgb[] | ((point: Vec3) => Rgb),
): colour is Rgb[] {
  return typeof colour !== "function" && typeof colour[0] !== "number";
}

/**
 * The unit normal of a face whose Newell normal is `area`, and whether the face is turned over
 * because that normal points away from `facing`. Throws when the face has no area, and so no
 * normal.
 */
function orient(
  area: Vec3,
  facing: Vec3 | undefined,
): { normal: Vec3; flip: boolean } {
  const length = Math.hypot(...area);
  if (!(length > 0)) {
    throw new RangeError("the face has no area, so it has no normal");
  }
  const normal: Vec3 = [area[0] / length, area[1] / length, area[2] / length];
  if (facing === undefined || dot(normal, facing) >= 0) {
    return { normal, flip: false };
  }
  return { normal: reverse(normal), flip: true };
}

function reverse([x, y, z]: Vec3): Vec3 {
  return [-x || 0, -y || 0, -z || 0];
}

function bilinear(
  c00: Vec3,
  c10: Vec3,
  c11: Vec3,
  c01: Vec3,
  a: number,
  t: number,
): Vec3 {
  const w00 = (1 - a) * (1 - t);
  const w10 = a * (1 - t);
  const w11 = a * t;
  const w01 = (1 - a) * t;
  return [0, 1, 2].map(
    (k) =>
      w00 * (c00[k] as number) +
      w10 * (c10[k] as number) +
      w11 * (c11[k] as number) +
      w01 * (c01[k] as number),
  ) as Vec3;
}
