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

const white = [1, 1, 1];

export class Shell {
  private readonly groups = new Map<string, Group>();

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
   * from the side `normal` points to; one with no area is left out.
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
    for (const [a, b, c] of triangles) {
      const area = cross(sub(b, a), sub(c, a));
      const facing = dot(area, n);
      if (!(Math.abs(facing) > 1e-12)) continue;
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

function compare(a: Owner, b: Owner): number {
  for (const key of ["buffer", "feature", "part", "side"] as const) {
    if (a[key] < b[key]) return -1;
    if (a[key] > b[key]) return 1;
  }
  return 0;
}
