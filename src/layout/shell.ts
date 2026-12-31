/**
 * The shell's faces, gathered by buffer and by piece. Faces are kept by the buffer they go to and
 * the piece they belong to, and written out at the end, so each piece is one run of triangles.
 */

import type {
  LayoutPiece,
  MeshData,
  ShellPart,
  Side,
  Vec2,
  Vec3,
  WallPart,
} from "../look.ts";
import { freezeMesh, type GrowableMesh } from "../mesh/data.ts";
import { cross, dot, sub } from "../mesh/vec3.ts";
import type { Point } from "../model/vector.ts";
import type { Ring } from "./arrangement.ts";
import {
  type Edge,
  type SeamSpan,
  ordinaryPerimeter,
} from "./wall-perimeter.ts";

/** What a face of the shell belongs to. */
export interface Owner {
  /** The name of the buffer: what gives the face its material, such as `construction:masonry`. */
  buffer: string;
  feature: string;
  part: ShellPart;
  side: Side;
  wallPart?: WallPart;
  wallFace?: number;
  facingSpace?: string;
}

/** How a point on a face is given its texture coordinates, in metres. */
export type Mapping = (point: Vec3) => Vec2;

/** Texture coordinates on a vertical face: along its direction in plan, and up from height 0. */
export function alongAndUp(direction: [number, number]): Mapping {
  return (p) => [p[0] * direction[0] + p[1] * direction[1], p[2]];
}

/** Texture coordinates by plan position, for a floor, a ceiling or the ground. */
export const byPlan: Mapping = (p) => [p[0], p[1]];

interface Group {
  owner: Owner;
  mesh: GrowableMesh;
  runs: {
    start: number;
    wallPart: WallPart | undefined;
    wallFace: number | undefined;
    facingSpace: string | undefined;
  }[];
}

/**
 * Finds the upright faces in the plane through `a` that face along `normal`, as triangles of their
 * distance from `a` along `direction` and their height.
 */
export type Uprights = (a: Point, direction: Point, normal: Point) => Ring[];

const white = [1, 1, 1];

export class Shell {
  private readonly groups = new Map<string, Group>();
  private readonly dividedReveals = new Set<string>();
  /** The spans of the wall faces that are still being written. */
  private readonly wallSpans = new Map<number, SeamSpan[]>();
  private readonly wallPerimeters = new Map<number, Edge[]>();

  /** Shares edge subdivisions between a divided reveal and the surrounding shell. */
  shareRevealEdges(feature: string): void {
    this.dividedReveals.add(feature);
  }

  addWallSpans(face: number | undefined, spans: () => SeamSpan[]): void {
    if (face === undefined) return;
    if (this.wallPerimeters.has(face))
      throw new Error("A closed wall face can't take more spans");
    const list = this.wallSpans.get(face) ?? [];
    for (const span of spans()) list.push(span);
    this.wallSpans.set(face, list);
  }

  /**
   * Replaces the spans of the wall faces written so far with their perimeters, which hold much
   * less. No more spans can be added to those faces.
   */
  closeWallFaces(): void {
    for (const [face, spans] of this.wallSpans)
      this.wallPerimeters.set(face, ordinaryPerimeter(spans));
    this.wallSpans.clear();
  }

  wallPerimeter(face: number): Edge[] {
    this.closeWallFaces();
    return this.wallPerimeters.get(face) ?? [];
  }

  private group(owner: Owner): Group {
    const key = [owner.buffer, owner.feature, owner.part, owner.side].join(
      "\u0000",
    );
    let group = this.groups.get(key);
    if (group === undefined) {
      group = {
        owner: { ...owner },
        mesh: { positions: [], normals: [], uvs: [], colours: [], indices: [] },
        runs: [],
      };
      this.groups.set(key, group);
    }
    return group;
  }

  /**
   * Appends triangles with one flat normal. Each triangle is turned to run anticlockwise seen
   * from the side `normal` points to. One with no area is left out, and so is one so thin that it
   * is flat or turned over once its corners are rounded to the single precision of the buffers.
   */
  triangles(
    owner: Owner,
    triangles: readonly (readonly [Vec3, Vec3, Vec3])[],
    normal: Vec3,
    mapping: Mapping,
  ): void {
    const length = Math.hypot(...normal);
    if (!(length > 0)) return;
    const n: Vec3 = [
      normal[0] / length,
      normal[1] / length,
      normal[2] / length,
    ];
    const { mesh, runs } = this.group(owner);
    for (const triangle of triangles) {
      const [a, b, c] = triangle;
      const facing = facingOf(a, b, c, n);
      if (!(Math.abs(facing) > 1e-12)) continue;
      if (!(facing * facingOf(rounded(a), rounded(b), rounded(c), n) > 0))
        continue;
      const last = runs.at(-1);
      if (
        last === undefined ||
        last.wallPart !== owner.wallPart ||
        last.wallFace !== owner.wallFace ||
        last.facingSpace !== owner.facingSpace
      ) {
        runs.push({
          start: mesh.indices.length,
          wallPart: owner.wallPart,
          wallFace: owner.wallFace,
          facingSpace: owner.facingSpace,
        });
      }
      const corners = facing > 0 ? [a, b, c] : [a, c, b];
      const base = mesh.positions.length / 3;
      for (const p of corners) {
        mesh.positions.push(p[0], p[1], p[2]);
        mesh.normals.push(n[0], n[1], n[2]);
        const uv = mapping(p);
        mesh.uvs.push(uv[0], uv[1]);
        mesh.colours.push(...white);
      }
      mesh.indices.push(base, base + 1, base + 2);
    }
  }

  /** Appends a planar polygon, as a fan from its first point, facing along `normal`. */
  polygon(
    owner: Owner,
    points: readonly Vec3[],
    normal: Vec3,
    mapping: Mapping,
  ): void {
    const triangles: [Vec3, Vec3, Vec3][] = [];
    for (let i = 1; i + 1 < points.length; i++) {
      triangles.push([
        points[0] as Vec3,
        points[i] as Vec3,
        points[i + 1] as Vec3,
      ]);
    }
    this.triangles(owner, triangles, normal, mapping);
  }

  /**
   * The upright faces, except those of the parts in `without`. It has those made before the first
   * time that it is used.
   */
  uprights(without: readonly ShellPart[] = []): Uprights {
    interface Upright {
      normal: Point;
      corners: Vec3[];
    }
    // Planes are kept by their distance from the origin, in steps much longer than the tolerance.
    const step = 0.01;
    const index = () => {
      const byDistance = new Map<number, Upright[]>();
      for (const { owner, mesh } of this.groups.values()) {
        if (without.includes(owner.part)) continue;
        for (let i = 0; i < mesh.indices.length; i += 3) {
          const first = mesh.indices[i] as number;
          const [x, y, z] = axes.map(
            (k) => mesh.normals[3 * first + k],
          ) as Vec3;
          if (Math.abs(z) > 1e-6) continue;
          const corners = mesh.indices
            .slice(i, i + 3)
            .map((index) => pointOf(mesh, index));
          const [px, py] = corners[0] as Vec3;
          const key = Math.floor((px * x + py * y) / step);
          const list = byDistance.get(key);
          const upright: Upright = { normal: [x, y], corners };
          if (list === undefined) byDistance.set(key, [upright]);
          else list.push(upright);
        }
      }
      return byDistance;
    };
    let byDistance: Map<number, Upright[]> | undefined;
    return (a, direction, normal) => {
      byDistance ??= index();
      const planes = byDistance;
      const key = Math.floor((a[0] * normal[0] + a[1] * normal[1]) / step);
      const from = ([x, y]: Vec3, along: Point) =>
        (x - a[0]) * along[0] + (y - a[1]) * along[1];
      return [key - 1, key, key + 1]
        .flatMap((k) => planes.get(k) ?? [])
        .filter(
          (face) =>
            face.normal[0] * normal[0] + face.normal[1] * normal[1] > 0.999 &&
            face.corners.every((p) => Math.abs(from(p, normal)) < 1e-5),
        )
        .map(({ corners }) =>
          corners.map((p): Point => [from(p, direction), p[2]]),
        );
    };
  }

  /** The upward-facing triangles already drawn at a given height, projected onto the plan. */
  upwardAt(height: number): Ring[] {
    const rings: Ring[] = [];
    for (const { mesh } of this.groups.values()) {
      for (let i = 0; i < mesh.indices.length; i += 3) {
        const first = mesh.indices[i] as number;
        if (
          (mesh.normals[3 * first + 2] as number) <= 0 ||
          Math.abs((mesh.positions[3 * first + 2] as number) - height) > 1e-6
        )
          continue;
        const corners = mesh.indices
          .slice(i, i + 3)
          .map((index) => pointOf(mesh, index));
        if (corners.every(([, , z]) => Math.abs(z - height) <= 1e-6))
          rings.push(corners.map(([x, y]) => [x, y]));
      }
    }
    return rings;
  }

  /** The buffers and pieces, each piece one run of triangles in its buffer. */
  finish(): {
    buffers: Record<string, MeshData>;
    pieces: LayoutPiece[];
    facePieces: Map<number, number[]>;
  } {
    const merged = new Map<string, GrowableMesh>();
    const pieces: LayoutPiece[] = [];
    const facePieces = new Map<number, number[]>();
    const ordered = [...this.groups.values()].sort((a, b) =>
      compare(a.owner, b.owner),
    );
    const isDividedReveal = ({ owner }: Group) =>
      owner.part === "reveal" && this.dividedReveals.has(owner.feature);
    const revealPoints = ordered.filter(isDividedReveal).flatMap(pointsOf);
    if (revealPoints.length > 0) {
      const bounds = boundsOf(revealPoints);
      const nearby = ordered.flatMap(pointsOf).filter(bounds);
      for (const group of ordered)
        divideEdges(group, isDividedReveal(group) ? nearby : revealPoints);
    }
    for (const { owner, mesh, runs } of ordered) {
      if (mesh.indices.length === 0) continue;
      let target = merged.get(owner.buffer);
      if (target === undefined) {
        target = {
          positions: [],
          normals: [],
          uvs: [],
          colours: [],
          indices: [],
        };
        merged.set(owner.buffer, target);
      }
      const base = target.positions.length / 3;
      const start = target.indices.length;
      for (const key of ["positions", "normals", "uvs", "colours"] as const) {
        for (const value of mesh[key]) target[key].push(value);
      }
      for (const i of mesh.indices) target.indices.push(base + i);
      for (const [i, run] of runs.entries()) {
        if (run.wallFace !== undefined) {
          const indices = facePieces.get(run.wallFace) ?? [];
          indices.push(pieces.length);
          facePieces.set(run.wallFace, indices);
        }
        pieces.push({
          feature: owner.feature,
          part: owner.part,
          material: owner.buffer,
          side: owner.side,
          start: start + run.start,
          count: (runs[i + 1]?.start ?? mesh.indices.length) - run.start,
          ...(run.wallPart === undefined ? {} : { wallPart: run.wallPart }),
          ...(run.facingSpace === undefined
            ? {}
            : { facingSpace: run.facingSpace }),
        });
      }
    }
    const buffers: Record<string, MeshData> = {};
    for (const [name, mesh] of merged) buffers[name] = freezeMesh(mesh);
    return { buffers, pieces, facePieces };
  }
}

function facingOf(a: Vec3, b: Vec3, c: Vec3, normal: Vec3): number {
  return dot(cross(sub(b, a), sub(c, a)), normal);
}

/** A point as a buffer holds it, in single precision. */
function rounded([x, y, z]: Vec3): Vec3 {
  return [Math.fround(x), Math.fround(y), Math.fround(z)];
}

const seamTolerance = 1e-6;
const axes = [0, 1, 2] as const;

function pointOf(mesh: GrowableMesh, i: number): Vec3 {
  return axes.map((axis) => mesh.positions[3 * i + axis] as number) as Vec3;
}

function pointsOf({ mesh }: Group): Vec3[] {
  return Array.from({ length: mesh.positions.length / 3 }, (_, i) =>
    pointOf(mesh, i),
  );
}

function boundsOf(points: Vec3[]): (point: Vec3) => boolean {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const point of points)
    for (const axis of axes) {
      min[axis] = Math.min(min[axis], point[axis]);
      max[axis] = Math.max(max[axis], point[axis]);
    }
  return (point) =>
    axes.every(
      (axis) =>
        point[axis] >= min[axis] - seamTolerance &&
        point[axis] <= max[axis] + seamTolerance,
    );
}

function divideEdges({ mesh, runs }: Group, points: Vec3[]): void {
  const nearby = points.filter(
    boundsOf(
      Array.from({ length: mesh.positions.length / 3 }, (_, i) =>
        pointOf(mesh, i),
      ),
    ),
  );
  if (nearby.length === 0) return;
  const original = mesh.indices;
  const indices: number[] = [];
  let next = 0;
  for (let i = 0; i < original.length; i += 3) {
    const run = runs[next];
    if (run?.start === i) {
      run.start = indices.length;
      next++;
    }
    const corners = original.slice(i, i + 3) as Triangle;
    const start = mesh.positions.length / 3;
    let triangles = divideTriangle(mesh, corners, nearby, false);
    // A split on another edge can divide a flat or reversed triangle into two valid ones.
    // If the final triangles still have a bad face, retry and check each split as we go.
    if (triangles.length > 1 && !triangles.every((t) => facesOut(mesh, t))) {
      truncateVertices(mesh, start);
      triangles = divideTriangle(mesh, corners, nearby, true);
    }
    for (const triangle of triangles) indices.push(...triangle);
  }
  mesh.indices = indices;
}

type Triangle = [number, number, number];

/** Whether the triangle faces its normal in the single precision of the buffer. */
function facesOut(mesh: GrowableMesh, [a, b, c]: Triangle): boolean {
  const normal = rounded(mesh.normals.slice(3 * a, 3 * a + 3) as Vec3);
  return (
    facingOf(
      rounded(pointOf(mesh, a)),
      rounded(pointOf(mesh, b)),
      rounded(pointOf(mesh, c)),
      normal,
    ) > 0
  );
}

function truncateVertices(mesh: GrowableMesh, count: number): void {
  mesh.positions.length = mesh.normals.length = mesh.colours.length = count * 3;
  mesh.uvs.length = count * 2;
}

function divideTriangle(
  mesh: GrowableMesh,
  corners: Triangle,
  nearby: Vec3[],
  checkEachSplit: boolean,
): Triangle[] {
  const triangles = [corners];
  for (const [j, a] of corners.entries()) {
    const b = corners[(j + 1) % 3] as number;
    const start = pointOf(mesh, a);
    const end = pointOf(mesh, b);
    const direction = sub(end, start);
    const length = Math.hypot(...direction);
    const stations = nearby
      .filter(boundsOf([start, end]))
      .flatMap((point) => {
        const offset = sub(point, start);
        const at = dot(offset, direction) / length;
        return at > seamTolerance &&
          at < length - seamTolerance &&
          Math.hypot(...cross(direction, offset)) < seamTolerance * length
          ? [at]
          : [];
      })
      .sort((x, y) => x - y);
    let from = a;
    let last = 0;
    for (const at of stations) {
      if (at - last <= seamTolerance) continue;
      const vertex = mesh.positions.length / 3;
      const t = at / length;
      for (const [values, width] of [
        [mesh.positions, 3],
        [mesh.normals, 3],
        [mesh.uvs, 2],
        [mesh.colours, 3],
      ] as const)
        for (let k = 0; k < width; k++) {
          const x = values[a * width + k] as number;
          const y = values[b * width + k] as number;
          values.push(x + (y - x) * t);
        }
      const index = triangles.findIndex(
        (triangle) => triangle.includes(from) && triangle.includes(b),
      );
      const opposite = triangles[index]?.find(
        (corner) => corner !== from && corner !== b,
      ) as number;
      const left: Triangle = [from, vertex, opposite];
      const right: Triangle = [vertex, b, opposite];
      if (checkEachSplit && (!facesOut(mesh, left) || !facesOut(mesh, right))) {
        truncateVertices(mesh, vertex);
        continue;
      }
      triangles.splice(index, 1, left, right);
      from = vertex;
      last = at;
    }
  }
  return triangles;
}

function compare(a: Owner, b: Owner): number {
  for (const key of ["buffer", "feature", "part", "side"] as const) {
    if (a[key] < b[key]) return -1;
    if (a[key] > b[key]) return 1;
  }
  return 0;
}
