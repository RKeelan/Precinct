/** Retriangulate coplanar shell patches with a common planar texture mapping. */
import type { MeshData, Vec2, Vec3 } from "../look.ts";
import { inRing, ringArea, triangulate } from "../layout/arrangement.ts";
import { cross, dot, sub } from "./vec3.ts";

export function vertex(data: ArrayLike<number>, index: number): Vec3 {
  return [
    data[3 * index] as number,
    data[3 * index + 1] as number,
    data[3 * index + 2] as number,
  ];
}

/** Whether a boundary vertex lies on the segment that would replace it. */
function onSegment(a: Vec3, point: Vec3, b: Vec3): boolean {
  const ab = sub(b, a);
  const offset = sub(point, a);
  const along = dot(offset, ab);
  return (
    along >= 0 &&
    along <= dot(ab, ab) &&
    Math.hypot(...cross(offset, ab)) <= 0.000005 * Math.hypot(...ab)
  );
}

// Drop the dominant normal component. A common projection keeps adjacent triangles in register.
export function planarIndices(mesh: MeshData, indices: number[]): number[] {
  if (indices.length <= 6) return indices;
  const normal = vertex(mesh.normals, indices[0] as number);
  const axis = normal.map(Math.abs).indexOf(Math.max(...normal.map(Math.abs)));
  const p = (i: number) => vertex(mesh.positions, i);
  const project = (i: number): Vec2 => [
    p(i)[(axis + 1) % 3] as number,
    p(i)[(axis + 2) % 3] as number,
  ];
  // A rounded plane key is only a search hint. Avoid joining separate layers of masonry.
  const origin = p(indices[0] as number);
  if (indices.some((i) => Math.abs(dot(normal, sub(p(i), origin))) > 0.00001))
    return indices;
  const nodes = new Map<string, number>();
  const edges = new Map<number, Set<number>>();
  const canonical = (i: number) => {
    const key = p(i).join();
    const found = nodes.get(key);
    if (found !== undefined) return found;
    nodes.set(key, i);
    return i;
  };
  const source = indices.map(canonical);
  for (let i = 0; i < source.length; i += 3)
    for (let j = 0; j < 3; j++) {
      const a = source[i + j] as number,
        b = source[i + ((j + 1) % 3)] as number;
      if (edges.get(b)?.delete(a)) continue;
      let outgoing = edges.get(a);
      if (!outgoing) {
        outgoing = new Set();
        edges.set(a, outgoing);
      }
      outgoing.add(b);
    }
  const next = new Map<number, number>();
  for (const [a, targets] of edges) {
    if (targets.size > 1) return indices;
    if (targets.size) next.set(a, Array.from(targets)[0] as number);
  }
  const loops: number[][] = [];
  while (next.size) {
    const start = next.keys().next().value as number;
    let at = start;
    const loop: number[] = [];
    do {
      loop.push(at);
      const to = next.get(at);
      if (to === undefined) return indices;
      next.delete(at);
      at = to;
    } while (at !== start);
    // Collinear divisions come from the wall, its neighbours and the floor levels.
    const n = loop.length;
    const point = (i: number) => p(loop[(i + n) % n] as number);
    const corners: number[] = [];
    for (let i = 0; i < n; i++) {
      if (!onSegment(point(i - 1), point(i), point(i + 1))) corners.push(i);
    }
    if (corners.length < 3) return indices;
    // Two close vertices can each look collinear with their neighbours but
    // together carry a bend. Check each run against its final edge.
    let from = (corners.at(-1) as number) - n;
    for (const to of corners) {
      if (to - from > 2) {
        const a = point(from),
          b = point(to);
        for (let i = from + 1; i < to; i++) {
          if (!onSegment(a, point(i), b)) return indices;
        }
      }
      from = to;
    }
    loops.push(corners.map((i) => loop[i] as number));
  }
  const positive = (normal[axis] as number) > 0;
  const outers = loops.filter((r) => ringArea(r.map(project)) > 0 === positive);
  const holes = loops.filter((r) => !outers.includes(r));
  const result: number[] = [];
  for (const outer of outers) {
    const outline = outer.map(project);
    const cuts = holes.filter((h) => inRing(project(h[0] as number), outline));
    const ids = outer.concat(...cuts);
    const tris = triangulate(
      outline,
      cuts.map((h) => h.map(project)),
    );
    if (!positive) tris.reverse();
    for (const k of tris) result.push(ids[k] as number);
  }
  function area(ids: number[]) {
    let sum = 0;
    for (let i = 0; i < ids.length; i += 3) {
      const a = p(ids[i] as number),
        b = p(ids[i + 1] as number),
        c = p(ids[i + 2] as number);
      const twice = dot(normal, cross(sub(b, a), sub(c, a)));
      if (twice <= 0) return NaN;
      sum += twice;
    }
    return sum;
  }
  // Keep the source triangulation on a pinched outline or if ear clipping lost area.
  return result.length > 0 &&
    result.length < indices.length &&
    Math.abs(area(result) - area(indices)) < 0.0001
    ? result
    : indices;
}
