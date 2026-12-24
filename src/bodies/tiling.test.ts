import { describe, expect, test } from "bun:test";
import type { BuildingFile, FreeWall } from "../format/building.ts";
import {
  bulgedArc,
  type Edge,
  offsetEdge,
  reversed,
  segment,
  stationAt,
} from "../model/edges.ts";
import { layOut } from "../layout/index.ts";
import { shellGaps } from "../layout/test-closure.ts";
import { distanceAlong, distanceTo, placePoint } from "../model/region.ts";
import { resolved } from "../model/test-file.ts";
import { meetings } from "../model/shape.ts";
import {
  add,
  cross,
  distance,
  dot,
  length,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";
import { type Box, boxOf, inBox } from "../walls/box.ts";
import { fileWith } from "../walls/test-walls.ts";
import type { Stretch } from "../walls/types.ts";
import { bodyHeights, bodyPieces } from "./outlines.ts";
import { bodiesFrom, bodyFindings, wallsFile } from "./test-bodies.ts";

/** A length rounded to the millimetre. */
function mm(x: number): number {
  return Math.round(x * 1000) / 1000;
}

/** A free-standing wall from the origin, at an angle in degrees, curved where `bulge` is given. */
function spoke(
  angle: number,
  thickness: number,
  bulge?: number,
  length = 4,
): FreeWall {
  const r = (angle * Math.PI) / 180;
  const start: [number, number] | [number, number, number] =
    bulge === undefined ? [0, 0] : [0, 0, bulge];
  return {
    path: [start, [mm(length * Math.cos(r)), mm(length * Math.sin(r))]],
    construction: "masonry",
    thickness,
    top: 2,
  };
}

/** A wall's strip: its centreline, and half its thickness. */
interface Strip {
  edge: Edge;
  half: number;
}

/** How far a point lies within a strip's square-ended length: negative where it lies outside. */
function depthIn({ edge, half }: Strip, p: Point): number {
  let along: number;
  let across: number;
  if (edge.shape === "segment") {
    const d = sub(edge.end, edge.start);
    along = dot(sub(p, edge.start), d) / edge.length;
    across = Math.abs(cross(d, sub(p, edge.start))) / edge.length;
  } else {
    along = distanceAlong(edge, p);
    across = Math.abs(distance(p, edge.centre) - edge.radius);
  }
  return Math.min(along, edge.length - along, half - across);
}

/** A polygon by its edges, and the box round them. */
interface Region {
  edges: Edge[];
  box: Box;
}

function regionOf(points: Point[]): Region {
  const edges = points.map((a, k) =>
    segment(a, points[(k + 1) % points.length] as Point),
  );
  return { edges, box: boxOf(edges) };
}

/** Whether a point lies in a region by more than `margin`, or, where it is negative, within it of one. */
function inRegion({ edges, box }: Region, p: Point, margin: number): boolean {
  const spare = Math.max(0, -margin);
  if (
    p[0] < box.min[0] - spare ||
    p[0] > box.max[0] + spare ||
    p[1] < box.min[1] - spare ||
    p[1] > box.max[1] + spare
  ) {
    return false;
  }
  const near = Math.min(...edges.map((e) => distanceTo(e, p)));
  const placed = placePoint(p, edges);
  return margin >= 0
    ? placed === "inside" && near > margin
    : placed !== "outside" || near < -margin;
}

/** The part of a polygon where `dot(p - node, b) <= limit`. */
function clip(points: Point[], node: Point, b: Point, limit: number): Point[] {
  const inside = (p: Point) => dot(sub(p, node), b) <= limit;
  const out: Point[] = [];
  for (const [k, p] of points.entries()) {
    const q = points[(k + 1) % points.length] as Point;
    if (inside(p)) out.push(p);
    if (inside(p) !== inside(q)) {
      const a = dot(sub(p, node), b);
      const c = dot(sub(q, node), b);
      out.push(add(p, scale(sub(q, p), (limit - a) / (c - a))));
    }
  }
  return out;
}

/** A wall leaving a node: its direction there, half its thickness and its faces, leaving the node. */
interface Leaving {
  /** The name of the wall. */
  name: string;
  tangent: Point;
  half: number;
  left: Edge;
  right: Edge;
}

/** A face as building.md takes it at a junction: the face, continued back along its tangent. */
function extended(face: Edge, tangent: Point): Edge[] {
  const far = 100;
  const back = segment(sub(face.start, scale(tangent, far)), face.start);
  if (face.shape === "arc") return [back, face];
  return [back, segment(face.start, add(face.start, scale(tangent, far)))];
}

/** What the junction rule does at a node, worked out from building.md alone. */
interface Gaps {
  /**
   * The ground it fills between the faces of walls next to each other, out to where the faces
   * cross: the fill of a gap whose faces open, and the corner a wall runs back into where faces
   * that close cross behind its square end, each cut off square to the line that bisects the
   * corner at twice the greater thickness where the faces cross further away than that, and the
   * corner no further than the end of the other wall.
   */
  regions: Point[][];
  /** Where faces that close cross ahead of both walls' square ends. */
  mitres: Point[];
  /**
   * The walls whose faces close and cross beyond the end of either, so that they overlap, and the
   * ground between their faces out to where they cross.
   */
  overlaps: [string, string, Point[]][];
  /** How far from the point the junction reaches: its corners, fills and mitres. */
  reach: number;
}

function gapsAt(node: Point, walls: Leaving[]): Gaps {
  const sorted = [...walls].sort(
    (a, b) =>
      Math.atan2(a.tangent[1], a.tangent[0]) -
      Math.atan2(b.tangent[1], b.tangent[0]),
  );
  const gaps: Gaps = {
    regions: [],
    mitres: [],
    overlaps: [],
    reach: Math.max(
      ...walls
        .flatMap((w) => [w.left.start, w.right.start])
        .map((p) => distance(p, node)),
    ),
  };
  for (const [k, i] of sorted.entries()) {
    const j = sorted[(k + 1) % sorted.length] as Leaving;
    const turn = cross(i.tangent, j.tangent);
    const parallel = Math.abs(turn) < 1e-9;
    if (parallel && dot(i.tangent, j.tangent) < 0) continue;
    const pi = i.left.start;
    const pj = j.right.start;
    const [c] = extended(i.left, i.tangent)
      .flatMap((a) =>
        extended(j.right, j.tangent).flatMap((b) => meetings(a, b)),
      )
      .sort((p, q) => distance(p, node) - distance(q, node));
    if (c === undefined) continue;
    const iBehind = dot(sub(c, pi), i.tangent) < 0;
    const jBehind = dot(sub(c, pj), j.tangent) < 0;
    const limit = 4 * Math.max(i.half, j.half);
    const far = distance(c, node) > limit;
    const sum = add(
      scale(i.tangent, iBehind ? -1 : 1),
      scale(j.tangent, jBehind ? -1 : 1),
    );
    const b = scale(sum, 1 / length(sum));
    // The cut lies square to the line through the crossing along the bisector, where that line
    // is the limit from the point.
    const level = Math.sqrt(
      Math.max(0, limit ** 2 - cross(sub(c, node), b) ** 2),
    );
    // Faces that leave in one direction close on each other where a curved one meets the other.
    if (turn > 0 || parallel) {
      if (!iBehind && !jBehind) {
        gaps.mitres.push(c);
        if (distanceTo(i.left, c) > 0.001 || distanceTo(j.right, c) > 0.001) {
          gaps.overlaps.push([i.name, j.name, [node, pi, c, pj]]);
        }
        continue;
      }
      const ahead = iBehind ? j.right : i.left;
      const end = stationAt(ahead, ahead.length).point;
      const reach = Math.min(
        far ? level : Number.POSITIVE_INFINITY,
        dot(sub(end, node), b),
      );
      const corner = iBehind ? [node, pi, c] : [node, c, pj];
      gaps.regions.push(clip(corner, node, b, reach));
      continue;
    }
    const corner = [
      node,
      ...(iBehind ? [pi] : []),
      c,
      ...(jBehind ? [pj] : []),
    ];
    gaps.regions.push(far ? clip(corner, node, b, level) : corner);
  }
  // A wall that overlaps both its neighbours lies between them only as far as its end: where their
  // faces cross ahead of both beyond it, the neighbours meet each other there, as walls next to
  // each other do.
  const overlapping = (a: Leaving, b: Leaving) =>
    gaps.overlaps.some(([x, y]) => x === a.name && y === b.name);
  for (const [k, w] of sorted.entries()) {
    if (sorted.length < 3) break;
    const i = sorted[(k - 1 + sorted.length) % sorted.length] as Leaving;
    const j = sorted[(k + 1) % sorted.length] as Leaving;
    if (!overlapping(i, w) || !overlapping(w, j)) continue;
    const [c] = extended(i.left, i.tangent)
      .flatMap((a) =>
        extended(j.right, j.tangent).flatMap((b) => meetings(a, b)),
      )
      .sort((p, q) => distance(p, node) - distance(q, node));
    if (
      c !== undefined &&
      dot(sub(c, i.left.start), i.tangent) > 0 &&
      dot(sub(c, j.right.start), j.tangent) > 0 &&
      dot(sub(c, node), w.tangent) > w.left.length
    ) {
      gaps.mitres.push(c);
      if (distanceTo(i.left, c) > 0.001 || distanceTo(j.right, c) > 0.001) {
        gaps.overlaps.push([
          i.name,
          j.name,
          [node, i.left.start, c, j.right.start],
        ]);
      }
    }
  }
  gaps.reach = Math.max(
    gaps.reach,
    ...gaps.regions.flat().map((p) => distance(p, node)),
    ...gaps.mitres.map((p) => distance(p, node)),
  );
  return gaps;
}

/**
 * Points round a node, out past the furthest ground its junction fills or mitres: a grid, rings
 * closer together near the node, and lines either side of each mitre.
 */
function samples(node: Point, gaps: Gaps): Point[] {
  const reach = Math.max(1, gaps.reach + 0.3);
  const points: Point[] = [];
  const step = 0.0213 * Math.max(1, reach / 2);
  for (let x = -reach; x <= reach; x += step) {
    for (let y = -reach; y <= reach; y += step) points.push(add(node, [x, y]));
  }
  for (let r = 0.0041; r < Math.max(0.5, reach / 2); r *= 1.08) {
    for (let k = 0; k < 240; k++) {
      const a = ((k + 0.37) * Math.PI) / 120;
      points.push(add(node, [r * Math.cos(a), r * Math.sin(a)]));
    }
  }
  for (const c of gaps.mitres) {
    const along = sub(c, node);
    const across = scale([-along[1], along[0]], 1 / length(along));
    for (let t = 0.005; t < 1.1; t += 0.005) {
      for (const o of [-0.03, -0.01, -0.003, 0.003, 0.01, 0.03]) {
        points.push(add(add(node, scale(along, t)), scale(across, o)));
      }
    }
  }
  return points;
}

/**
 * Checks round each node of a file's walls, at a height, that its bodies and fills cover the
 * ground once: no point lies inside two of them; every point inside a wall's strip, or in the
 * ground the junction rule fills or runs a wall back into, lies inside one of them; and every
 * point inside one lies in a strip or in that ground. Where walls overlap, as where faces that
 * close cross beyond the end of a wall, the bodies' findings must say so, exactly; their bodies
 * may then share ground, and ground in either wall's strip may lie in no body.
 */
function expectJunctions(file: BuildingFile, heights = [1]): void {
  const { walls, bodies, findings } = bodiesFrom(file);
  const problems: string[] = [];
  // The walls along a straight run are one wall to the junction rule, so overlaps are between runs:
  // each wall stands for the first wall of its run.
  const runOf = new Map<string, string>();
  const runName = (name: string): string => {
    const next = runOf.get(name);
    return next === undefined || next === name ? name : runName(next);
  };
  const pairOf = (a: string, b: string) =>
    [runName(a), runName(b)].sort().join("\u0000");
  const pairs = new Set<string>();
  const addPair = (a: string, b: string) => {
    if (runName(a) !== runName(b)) pairs.add(pairOf(a, b));
  };
  const overlapping: [string, string, Region][] = [];
  for (const z of heights) {
    const standing = bodies.bodies.filter((b) => {
      const [low, high] = bodyHeights(b);
      return low <= z && z < high;
    });
    const shapes: { owner?: string; outline: Edge[] }[] = [
      ...standing.flatMap((b) =>
        bodyPieces(walls, b)
          .filter((p) => p.base <= z && z < p.top)
          .map((p) => ({ owner: b.name, outline: p.outline })),
      ),
      ...bodies.fills
        .filter((f) => f.base <= z && z < (f.top ?? Number.POSITIVE_INFINITY))
        .map((f) => ({ outline: f.outline })),
    ];
    const boxes = shapes.map((s) => boxOf(s.outline));
    const strips: (Strip & { name: string })[] = standing.map((b) => ({
      name: b.name,
      edge: (walls.stretches[b.stretch] as { edge: Edge }).edge,
      half: b.thickness / 2,
    }));
    // Each node with the points sampled round it, and how far each lies within each strip.
    const nodes: {
      node: Point;
      gaps: Gaps;
      points: { p: Point; depths: number[] }[];
    }[] = [];
    // The walls further along a run, and the nodes where the run meets other walls.
    const ranTo: [string, number][] = [];
    for (const [n, ends] of walls.adjacency.entries()) {
      const leaving = ends.flatMap((end): Leaving[] => {
        const body = standing.find((b) => b.stretch === end.stretch);
        if (body === undefined) return [];
        const edge = (walls.stretches[end.stretch] as { edge: Edge }).edge;
        const half = body.thickness / 2;
        const away = end.outgoing ? edge : reversed(edge);
        // A straight wall runs on through each node where a straight stretch carries it on with a
        // body of the same thickness, and the junction takes its whole run.
        let run = away;
        if (away.shape === "segment") {
          let at = end;
          let reach = away.length;
          for (;;) {
            const stretch = walls.stretches[at.stretch] as Stretch;
            const far = at.outgoing ? stretch.end : stretch.start;
            const on = (walls.adjacency[far] ?? []).find(
              (e) =>
                e.stretch !== at.stretch &&
                walls.stretches[e.stretch]?.edge.shape === "segment" &&
                dot(e.tangent, end.tangent) > 1 - 1e-9 &&
                standing.some(
                  (b) =>
                    b.stretch === e.stretch &&
                    Math.abs(b.thickness - body.thickness) < 1e-9,
                ),
            );
            if (on === undefined || reach > 1000) break;
            reach += (walls.stretches[on.stretch] as Stretch).edge.length;
            for (const b of standing.filter((s) => s.stretch === on.stretch)) {
              ranTo.push([b.name, n]);
              const [x, y] = [runName(body.name), runName(b.name)];
              if (x !== y) runOf.set(y, x);
            }
            at = on;
          }
          run = segment(away.start, add(away.start, scale(end.tangent, reach)));
        }
        return [
          {
            name: body.name,
            tangent: end.tangent,
            half,
            left: offsetEdge(run, half),
            right: offsetEdge(run, -half),
          },
        ];
      });
      if (leaving.length < 2) continue;
      const node = walls.nodes[n] as Point;
      const gaps = gapsAt(node, leaving);
      nodes.push({
        node,
        gaps,
        points: samples(node, gaps).map((p) => ({
          p,
          depths: strips.map((s) => depthIn(s, p)),
        })),
      });
      for (const [a, b, ground] of gaps.overlaps) {
        overlapping.push([a, b, regionOf(ground)]);
      }
    }
    for (const [a, b] of overlapping) addPair(a, b);
    // Walls also overlap where their strips share ground beyond the reach of every junction, as
    // where a curved wall bends back over its neighbour.
    for (const { points } of nodes) {
      for (const { p, depths } of points) {
        if (nodes.some((n) => distance(p, n.node) <= n.gaps.reach + 0.05)) {
          continue;
        }
        const holding = strips.filter((_, k) => (depths[k] as number) > 0.01);
        for (let x = 0; x < holding.length; x++) {
          for (let y = x + 1; y < holding.length; y++) {
            const a = holding[x]?.name ?? "";
            const b = holding[y]?.name ?? "";
            addPair(a, b);
          }
        }
      }
    }
    // Walls that meet at no node overlap where their strips share ground.
    const nodesOf = new Map<string, Set<number>>();
    for (const [n, ends] of walls.adjacency.entries()) {
      for (const end of ends) {
        for (const b of standing.filter((s) => s.stretch === end.stretch)) {
          nodesOf.set(b.name, (nodesOf.get(b.name) ?? new Set()).add(n));
        }
      }
    }
    for (const [name, n] of ranTo) {
      nodesOf.set(name, (nodesOf.get(name) ?? new Set()).add(n));
    }
    const meet = (a: string, b: string) =>
      [...(nodesOf.get(a) ?? [])].some((n) => nodesOf.get(b)?.has(n));
    for (const { points } of nodes) {
      for (const { depths } of points) {
        const holding = strips.filter((_, k) => (depths[k] as number) > 0.01);
        for (const a of holding) {
          for (const b of holding) {
            if (a.name >= b.name || meet(a.name, b.name)) continue;
            // Ground a wall that meets both holds is shared out at its junctions.
            const ceded = strips.some(
              (s, k) =>
                (depths[k] as number) > -0.01 &&
                meet(s.name, a.name) &&
                meet(s.name, b.name),
            );
            if (!ceded) addPair(a.name, b.name);
          }
        }
      }
    }
    const regions = nodes.flatMap((n) => n.gaps.regions.map(regionOf));
    // Walls that overlap may both cover, or leave open, ground that lies in both their strips or
    // between their faces at the node where they meet.
    const sharedBy = (a: string, b: string, p: Point, depths: number[]) => {
      if (!pairs.has(pairOf(a, b))) return false;
      const inRun = (name: string) =>
        strips.some(
          (s, k) =>
            (depths[k] as number) > -0.01 && runName(s.name) === runName(name),
        );
      return (
        (inRun(a) && inRun(b)) ||
        overlapping.some(
          ([x, y, ground]) =>
            pairOf(x, y) === pairOf(a, b) && inRegion(ground, p, -0.01),
        )
      );
    };
    for (const { points } of nodes) {
      for (const { p, depths } of points) {
        const placed = shapes.map((s, k) =>
          inBox(boxes[k] as Box, p) ? placePoint(p, s.outline) : "outside",
        );
        const inside = shapes.filter((_, k) => placed[k] === "inside");
        const allOverlap = inside.every(
          (s, x) =>
            s.owner !== undefined &&
            inside
              .slice(x + 1)
              .every((t) => sharedBy(s.owner ?? "", t.owner ?? "", p, depths)),
        );
        if (inside.length > 1 && !allOverlap) {
          problems.push(
            `${p} at ${z} lies in ${inside.map((s) => s.owner ?? "a fill").join(", ")}`,
          );
        }
        const touched = placed.some((where) => where !== "outside");
        const due =
          depths.some((d) => d > 0.002) ||
          regions.some((r) => inRegion(r, p, 0.002));
        const paired = () =>
          strips.some((s) =>
            strips.some((t) => sharedBy(s.name, t.name, p, depths)),
          );
        if (due && !touched && !paired()) {
          problems.push(
            `${p} at ${z} lies in a strip or a fill but in no body`,
          );
        }
        const allowed =
          depths.some((d) => d > -0.002) ||
          regions.some((r) => inRegion(r, p, -0.002));
        if (inside.length === 1 && !allowed) {
          problems.push(
            `${p} at ${z} lies in a body beyond every strip and fill`,
          );
        }
      }
    }
  }
  expect(problems.slice(0, 5)).toEqual([]);
  // Each pair of walls that overlap is reported, and nothing else is.
  const reported = findings.map((f) => {
    const [, other] = /overlaps the body of wall "(.*)"$/.exec(f.message) ?? [];
    return other === undefined
      ? `${f.feature}: ${f.message}`
      : pairOf(f.feature ?? "", other);
  });
  expect(new Set(reported)).toEqual(pairs);
}

/** A file of free-standing walls, with its entrance through a wall of its own well away from them. */
function wallsAt(walls: Record<string, FreeWall>): BuildingFile {
  const entry: FreeWall = {
    path: [
      [20, 0],
      [30, 0],
    ],
    construction: "masonry",
    thickness: 0.3,
    top: 2,
  };
  return wallsFile({ entry, ...walls }, 5);
}

/** A generator of numbers in [0, 1) that gives the same numbers for the same seed. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The direction, in radians, in which a free-standing wall leaves its first point. */
function leavingAngle(wall: FreeWall): number {
  const [start = [], end = []] = wall.path as number[][];
  const from: Point = [start[0] ?? 0, start[1] ?? 0];
  const to: Point = [end[0] ?? 0, end[1] ?? 0];
  const bulge = start[2];
  const edge =
    bulge === undefined ? segment(from, to) : bulgedArc(from, to, bulge);
  const { tangent } = stationAt(edge, 0);
  return Math.atan2(tangent[1], tangent[0]);
}

/**
 * Walls of different thicknesses and lengths from the origin, some of them curved and some with a
 * point along them and a cross wall there, that leave it
 * at least `apart` degrees from each other and do not cross away from it: some meet at sharp
 * angles, some nearly in line.
 */
function randomNode(
  random: () => number,
  count: number,
  apart = 4,
): Record<string, FreeWall> {
  for (;;) {
    const extra: Record<string, FreeWall> = {};
    const walls: FreeWall[] = Array.from({ length: count }, (_, k) => {
      const angle = random() * 360;
      const thickness = mm(0.15 + random() * 0.45);
      const length = mm(0.4 + random() * 3.6);
      const curved = length > 2 && random() < 0.3;
      const bulge = curved
        ? mm((random() < 0.5 ? -1 : 1) * (0.1 + random() * 0.3))
        : undefined;
      const wall = spoke(angle, thickness, bulge, length);
      if (curved || random() >= 0.35) return wall;
      // A point a quarter of the way along a straight wall, and sometimes a cross wall from it.
      const [, end = []] = wall.path as number[][];
      const ex = Math.round((end[0] ?? 0) * 250) / 250;
      const ey = Math.round((end[1] ?? 0) * 250) / 250;
      const quarter: [number, number] = [mm(ex / 4), mm(ey / 4)];
      if (random() < 0.5) {
        const side = random() < 0.5 ? -1 : 1;
        const r = (angle * Math.PI) / 180;
        extra[`x${k}`] = along(
          [
            quarter,
            [
              mm(quarter[0] - side * 1.5 * Math.sin(r)),
              mm(quarter[1] + side * 1.5 * Math.cos(r)),
            ],
          ],
          mm(0.1 + random() * 0.3),
        );
      }
      return { ...wall, path: [[0, 0], quarter, [mm(ex), mm(ey)]] };
    });
    const angles = walls.map(leavingAngle).sort((a, b) => a - b);
    const gaps = angles.map(
      (a, k) =>
        ((angles[(k + 1) % count] as number) - a + 2 * Math.PI) % (2 * Math.PI),
    );
    const named = {
      ...Object.fromEntries(
        walls.map((w, k) => [String.fromCharCode(97 + k), w]),
      ),
      ...extra,
    };
    // Walls that cross away from the origin meet at a junction of their own, which this leaves
    // out: there is a node at the origin, at each end of each wall, at each point along one, and
    // at each end of the entrance's wall.
    const points = walls.filter((w) => w.path.length === 3).length;
    const nodes = 1 + count + points + Object.keys(extra).length + 2;
    const crossing = bodiesFrom(wallsAt(named)).walls.nodes.length > nodes;
    if (Math.min(...gaps) >= (apart * Math.PI) / 180 && !crossing) return named;
  }
}

/** A free-standing wall along a path. */
function along(path: FreeWall["path"], thickness: number, top = 2): FreeWall {
  return { path, construction: "masonry", thickness, top };
}

describe("bodies of unequal thickness tile their junctions", () => {
  const pairs: [number, number][] = [
    [0.2, 0.6],
    [0.4, 0.5],
    [0.15, 0.5],
    [0.6, 0.2],
  ];
  const angles = [
    5, 10, 20, 30, 45, 60, 75, 90, 100, 110, 120, 135, 150, 160, 170, 175, 177,
    179, 181, 183, 185,
  ];
  for (const [t1, t2] of pairs) {
    for (const angle of angles) {
      test(`${t1} and ${t2} at ${angle} degrees`, () => {
        expectJunctions(wallsAt({ a: spoke(0, t1), b: spoke(angle, t2) }));
      });
    }
  }

  for (const [through, stem] of [
    [0.4, 0.15],
    [0.4, 0.6],
    [0.2, 0.5],
  ] as const) {
    for (const angle of [10, 30, 45, 60, 90, 120, 135, 150, 170]) {
      test(`a ${stem} stem at ${angle} degrees on a ${through} wall`, () => {
        expectJunctions(
          wallsAt({
            a: along(
              [
                [-4, 0],
                [4, 0],
              ],
              through,
            ),
            b: spoke(angle, stem),
          }),
        );
      });
    }
  }

  test("four walls of different thicknesses at one point", () => {
    expectJunctions(
      wallsAt({
        a: spoke(0, 0.4),
        b: spoke(80, 0.3),
        c: spoke(170, 0.5),
        d: spoke(250, 0.2),
      }),
    );
  });

  test("a thin wall between two thick ones whose square ends reach past it", () => {
    expectJunctions(
      wallsAt({ a: spoke(0, 0.6), b: spoke(45, 0.15), c: spoke(90, 0.6) }),
    );
  });

  test("an arc meeting a straight wall where their faces close", () => {
    expectJunctions(wallsAt({ a: spoke(0, 0.5), b: spoke(70, 0.2, 0.4) }));
  });

  // The corner of the thicker wall's square end reaches through the thinner wall's far face.
  test.each<[number, FreeWall]>([
    [0.1, spoke(120, 0.5)],
    [0.2, spoke(135, 0.4, undefined, 2.828)],
  ])("a thicker wall behind an arc %d m thick", (thickness, b) => {
    const c = along(
      [
        [0, 0, -0.3],
        [0, 3],
      ],
      thickness,
    );
    const file = wallsAt({ b, c });
    expect(bodyFindings(file)).toEqual([]);
    const layout = layOut(resolved(file).building, "full");
    expect(shellGaps(layout)).toEqual([]);
  });

  test("an arc leaving a point in the direction a straight wall does", () => {
    // An arc over a chord of (3, 4) that bulges by a quarter of the chord turns through twice the
    // chord's angle, so it leaves along the x axis.
    expectJunctions(
      wallsAt({
        a: spoke(0, 0.3),
        b: along(
          [
            [0, 0, 1.25],
            [3, 4],
          ],
          0.3,
        ),
      }),
    );
  });

  const cases: [string, Record<string, FreeWall>][] = [
    [
      "two thick walls at 10 degrees, one cut half a metre from the point",
      {
        a: along(
          [
            [0, 0],
            [0.5, 0],
            [4, 0],
          ],
          0.6,
        ),
        b: spoke(10, 0.6),
      },
    ],
    [
      "two thick walls at 10 degrees, with a cross wall half a metre from the point on the far side",
      {
        a: along(
          [
            [0, 0],
            [4, 0],
          ],
          0.6,
        ),
        b: spoke(10, 0.6),
        c: along(
          [
            [0.5, 0],
            [0.5, -3],
          ],
          0.2,
        ),
      },
    ],
    [
      "a stem outside a corner, within half a thickness of it",
      {
        a: along(
          [
            [0, 0],
            [4, 0],
          ],
          0.5,
        ),
        b: along(
          [
            [0, 0],
            [0, 4],
          ],
          0.5,
        ),
        c: along(
          [
            [0.15, 0],
            [0.15, -3],
          ],
          0.15,
        ),
      },
    ],
    [
      "a thin wall split half a metre from the point, with a thick one at 20 degrees",
      {
        a1: along(
          [
            [0, 0],
            [0.5, 0],
          ],
          0.15,
        ),
        a2: along(
          [
            [0.5, 0],
            [4, 0],
          ],
          0.15,
        ),
        w: spoke(20, 0.6),
      },
    ],
    [
      "a thin wall with a point half a metre along it, with a thick one at 20 degrees",
      {
        a: along(
          [
            [0, 0],
            [0.5, 0],
            [4, 0],
          ],
          0.15,
        ),
        w: spoke(20, 0.6),
      },
    ],
    [
      "a thin wall split half a metre from the point, with a thick one at 20 degrees and a cross wall at the split",
      {
        a1: along(
          [
            [0, 0],
            [0.5, 0],
          ],
          0.15,
        ),
        a2: along(
          [
            [0.5, 0],
            [4, 0],
          ],
          0.15,
        ),
        w: spoke(20, 0.6),
        c: along(
          [
            [0.5, 0],
            [0.5, -3],
          ],
          0.2,
        ),
      },
    ],
    [
      "a thin wall split 0.3 m from the point, with thick ones either side of it",
      {
        a1: along(
          [
            [0, 0],
            [0.3, 0],
          ],
          0.15,
        ),
        a2: along(
          [
            [0.3, 0],
            [4, 0],
          ],
          0.15,
        ),
        w: spoke(25, 0.6),
        v: spoke(-25, 0.6),
      },
    ],
    [
      "a thin wall split 0.2 m from the point, with a thick one at 30 degrees",
      {
        a1: along(
          [
            [0, 0],
            [0.2, 0],
          ],
          0.15,
        ),
        a2: along(
          [
            [0.2, 0],
            [4, 0],
          ],
          0.15,
        ),
        w: spoke(30, 0.6),
      },
    ],
    [
      "a thick wall split half a metre from the point, with a thin one at 20 degrees",
      {
        a1: along(
          [
            [0, 0],
            [0.5, 0],
          ],
          0.6,
        ),
        a2: along(
          [
            [0.5, 0],
            [4, 0],
          ],
          0.6,
        ),
        w: spoke(20, 0.15),
      },
    ],
    [
      "a thick wall split a metre from the point, with another at 10 degrees",
      {
        a1: along(
          [
            [0, 0],
            [1, 0],
          ],
          0.6,
        ),
        a2: along(
          [
            [1, 0],
            [4, 0],
          ],
          0.6,
        ),
        w: spoke(10, 0.6),
      },
    ],
    [
      "a thick wall split 0.3 m from the point, run back by a thin one at 160 degrees",
      {
        a1: along(
          [
            [0, 0],
            [0.3, 0],
          ],
          0.6,
        ),
        a2: along(
          [
            [0.3, 0],
            [4, 0],
          ],
          0.6,
        ),
        w: spoke(160, 0.15),
      },
    ],
    [
      "a thick wall split 0.3 m from the point, run back by a thin one at 170 degrees, with a stem at -50",
      {
        a1: along(
          [
            [0, 0],
            [0.3, 0],
          ],
          0.6,
        ),
        a2: along(
          [
            [0.3, 0],
            [4, 0],
          ],
          0.6,
        ),
        w: spoke(170, 0.15),
        v: spoke(-50, 0.2),
      },
    ],
    [
      "a thick wall run back by a thin one at 170 degrees, with a stem at -50",
      {
        a: along(
          [
            [0, 0],
            [4, 0],
          ],
          0.6,
        ),
        w: spoke(170, 0.15),
        v: spoke(-50, 0.2),
      },
    ],
    [
      "a thick wall split 5 cm from the point, run back by a thin one at 165 degrees, with a stem at -35",
      {
        a1: along(
          [
            [0, 0],
            [0.05, 0],
          ],
          0.6,
        ),
        a2: along(
          [
            [0.05, 0],
            [4, 0],
          ],
          0.6,
        ),
        w: spoke(165, 0.15),
        v: spoke(-35, 0.3),
      },
    ],
    [
      "a thin wall 0.185 m thick under a thick one 5.6 degrees from it",
      { a: spoke(170.6, 0.568), b: spoke(165, 0.185, undefined, 0.95) },
    ],
    [
      "a thin wall split 0.3 m from the point and ending at 0.6 m, with a thick one at 15 degrees",
      {
        a1: along(
          [
            [0, 0],
            [0.3, 0],
          ],
          0.15,
        ),
        a2: along(
          [
            [0.3, 0],
            [0.6, 0],
          ],
          0.15,
        ),
        w: spoke(15, 0.6),
      },
    ],
    [
      "a thin wall split 0.3 m from the point and ending at 0.6 m, between thick ones at 20 degrees",
      {
        a1: along(
          [
            [0, 0],
            [0.3, 0],
          ],
          0.15,
        ),
        a2: along(
          [
            [0.3, 0],
            [0.6, 0],
          ],
          0.15,
        ),
        w: spoke(20, 0.6),
        v: spoke(-20, 0.6),
      },
    ],
    [
      "a stem inside a corner, within a thickness of it",
      {
        a: along(
          [
            [0, 0],
            [4, 0],
          ],
          0.5,
        ),
        b: along(
          [
            [0, 0],
            [0, 4],
          ],
          0.5,
        ),
        c: along(
          [
            [0.45, 0],
            [0.45, 3],
          ],
          0.15,
        ),
      },
    ],
    [
      "a thin stem beside a thick one, within twice the thickness",
      {
        a: along(
          [
            [-4, 0],
            [4, 0],
          ],
          0.3,
        ),
        b: spoke(60, 0.6),
        c: along(
          [
            [0.8, 0],
            [0.8, 3],
          ],
          0.15,
        ),
      },
    ],
    ["0.4 and 0.2 at 175 degrees", { a: spoke(0, 0.4), b: spoke(175, 0.2) }],
    ["0.2 and 0.4 at 181 degrees", { a: spoke(0, 0.2), b: spoke(181, 0.4) }],
    [
      "a short thick stretch with a thin wall at 20 degrees and a stem at its end",
      {
        a: along(
          [
            [0, 0],
            [0.5, 0],
            [4, 0],
          ],
          0.6,
        ),
        b: spoke(20, 0.15),
        c: along(
          [
            [0.5, 0],
            [0.5, -3],
          ],
          0.2,
        ),
      },
    ],
    [
      "a wall that ends inside another",
      {
        a: along(
          [
            [-4, 0],
            [4, 0],
          ],
          0.6,
        ),
        b: along(
          [
            [1, 0.25],
            [3, 2.25],
          ],
          0.2,
        ),
      },
    ],
    [
      "two arcs whose faces close",
      { a: spoke(0, 0.5, 0.4), b: spoke(60, 0.3, -0.4) },
    ],
    [
      "a tight arc against a straight wall",
      { a: spoke(0, 0.6, 1.5, 3), b: spoke(90, 0.6) },
    ],
    [
      "five walls",
      {
        a: spoke(0, 0.6),
        b: spoke(50, 0.15),
        c: spoke(100, 0.15),
        d: spoke(200, 0.5),
        e: spoke(290, 0.3),
      },
    ],
    [
      "a thin wall across a thick one at a slant",
      {
        a: along(
          [
            [-4, 0],
            [4, 0],
          ],
          0.6,
        ),
        b: along(
          [
            [-3, -1],
            [3, 1],
          ],
          0.15,
        ),
      },
    ],
  ];
  for (const [name, walls] of cases) {
    test(name, () => expectJunctions(wallsAt(walls)));
  }

  test("walls whose faces cross beyond the end of a short wall overlap", () => {
    for (const walls of [
      { a: spoke(0, 0.6, undefined, 0.4), b: spoke(20, 0.15) },
      { a: spoke(0, 0.6, undefined, 1.5), b: spoke(10, 0.6, undefined, 1.5) },
      { a: spoke(0, 0.6), b: spoke(6, 0.6) },
    ]) {
      const messages = bodiesFrom(wallsAt(walls)).findings.map(
        (f) => f.message,
      );
      expect(messages).toEqual([
        `the wall's body overlaps the body of wall "a"`,
      ]);
    }
  });

  test("a wall that runs back over a short stretch stops at the stretch's end", () => {
    expectJunctions(
      wallsAt({ a: spoke(0, 0.15, undefined, 0.8), b: spoke(178, 0.6) }),
    );
  });

  test("three walls of different heights meet by the rule at each height", () => {
    expectJunctions(
      wallsAt({
        a: along(
          [
            [0, 0],
            [4, 0],
          ],
          0.4,
          3,
        ),
        b: along(
          [
            [0, 0],
            [-1, 3],
          ],
          0.25,
          2,
        ),
        c: along(
          [
            [0, 0],
            [-4, -0.5],
          ],
          0.5,
          1,
        ),
      }),
      [0.5, 1.5, 2.5],
    );
  });

  const random = seeded(20261216);
  for (let k = 0; k < 24; k++) {
    const count = k % 2 === 0 ? 3 : 4;
    const walls = randomNode(random, count);
    test(`${count} walls at random, case ${k + 1}`, () => {
      expectJunctions(wallsAt(walls));
    });
  }

  test("a canted bay of stud sides against a stone front", () => {
    const file = fileWith({
      spaces: {
        room: {
          level: "ground",
          outline: {
            points: [
              [0, 0],
              [6, 0],
              [6, 3],
              [5, 4],
              [1, 4],
              [0, 3],
            ],
          },
          edges: ["stone", "stone", "stud", "stone", "stud", "stone"],
          ceiling: { kind: "flat", top: 3 },
        },
      },
      roofs: { roof: { kind: "flat", over: "room", eaves: 3.5 } },
      openings: {
        door: {
          on: "room",
          edge: 0,
          at: 2,
          width: 0.9,
          height: 2,
          entrance: true,
        },
      },
    });
    expectJunctions(file);
  });
});

/**
 * The straight edges of a file's bodies that join two points of the circle of a curved face of the
 * same outline: a curved face cut short and ended with chords.
 */
function chords(file: BuildingFile): string[] {
  const { walls, bodies } = bodiesFrom(file);
  const found: string[] = [];
  for (const body of bodies.bodies) {
    for (const { outline } of bodyPieces(walls, body)) {
      for (const edge of outline) {
        if (edge.shape !== "segment") continue;
        for (const arc of outline) {
          if (arc.shape !== "arc") continue;
          const on = (p: Point) =>
            Math.abs(distance(p, arc.centre) - arc.radius) < 1e-6;
          if (on(edge.start) && on(edge.end)) {
            found.push(`${body.name}: ${edge.start} to ${edge.end}`);
          }
        }
      }
    }
  }
  return found;
}

/**
 * A round room about the origin with walls of the thickness given, its seam on the +x side, and
 * any free-standing walls given, with an entrance through a wall of the plot's away from it. The
 * building stands where `placed` says.
 */
function roundRoom(
  radius: number,
  thickness: number,
  walls: Record<string, FreeWall> = {},
  placed: { origin?: Point; rotation?: number } = {},
): BuildingFile {
  const file = fileWith(
    {
      ...placed,
      spaces: {
        room: {
          level: "ground",
          outline: { circle: [0, 0, radius] },
          edges: ["round"],
          ceiling: { kind: "flat", top: 3 },
        },
      },
    },
    {
      walls: {
        entry: along(
          [
            [20, 0],
            [30, 0],
          ],
          0.3,
        ),
        ...walls,
      },
      openings: {
        gate: {
          on: "entry",
          edge: 0,
          at: 5,
          width: 0.2,
          height: 0.5,
          sill: 0,
          entrance: true,
        },
      },
    },
  );
  const types = file.types as { walls: Record<string, unknown> };
  types.walls.round = { construction: "masonry", thickness };
  return file;
}

describe("the seam of a tight, thick circle", () => {
  const cases: [string, BuildingFile][] = [
    ["a circle 1 m across, 0.8 m thick", roundRoom(1, 0.8)],
    ["a circle 0.6 m across, 0.5 m thick", roundRoom(0.6, 0.5)],
    [
      "a circle 1 m across, 0.6 m thick, with a straight wall leaving its seam",
      roundRoom(1, 0.6, {
        b: along(
          [
            [1, 0],
            [4, 0],
          ],
          0.3,
        ),
      }),
    ],
    [
      "a circle 1 m across, 0.6 m thick, with two straight walls leaving its seam",
      roundRoom(1, 0.6, {
        b: along(
          [
            [1, 0],
            [4, 2],
          ],
          0.2,
        ),
        c: along(
          [
            [1, 0],
            [4, -2],
          ],
          0.4,
        ),
      }),
    ],
  ];
  for (const [name, file] of cases) {
    test(`${name} tiles its junctions`, () => {
      expectJunctions(file);
    });

    test(`${name} keeps its curved faces arcs up to their corners`, () => {
      expect(chords(file)).toEqual([]);
    });
  }
});

describe("the seam of a round room at any rotation", () => {
  /** How far each curved face of the room's wall turns, to a millionth of a radian. */
  function turns(file: BuildingFile): number[] {
    const { walls, bodies } = bodiesFrom(file);
    const room = bodies.bodies.find(({ right }) => right.shape === "arc");
    if (room === undefined) throw new Error("no body for the round wall");
    return bodyPieces(walls, room).flatMap(({ outline }) =>
      outline.flatMap((e) =>
        e.shape === "arc" ? [Math.round(Math.abs(e.sweep) * 1e6) / 1e6] : [],
      ),
    );
  }

  const whole = 6.283185;
  for (const radius of [0.3, 0.7, 1, 1.5, 3]) {
    const beside = along(
      [
        [radius, 0],
        [radius + 3, 0],
      ],
      0.2,
    );
    const at = (rotation: number, walls = {}) =>
      turns(roundRoom(radius, 0.4, walls, { origin: [8, 9], rotation }));
    // A wall that meets the seam covers part of the outer face.
    const met = at(0, { beside });

    test(`a circle of radius ${radius} m keeps both of its faces`, () => {
      expect(met).toHaveLength(2);
      expect(Math.min(...met)).toBeGreaterThan(whole / 2);
      for (let rotation = 1; rotation < 90; rotation += 2) {
        expect([rotation, ...at(rotation)]).toEqual([rotation, whole, whole]);
        expect([rotation, ...at(rotation, { beside })]).toEqual([
          rotation,
          ...met,
        ]);
      }
    }, 20_000);
  }
});

describe("tight and thick curves at a point", () => {
  const cases: [string, Record<string, FreeWall>][] = [
    [
      "a tight arc between two straight walls of other thicknesses",
      {
        a: spoke(0, 0.6),
        b: spoke(120, 0.2),
        c: spoke(240, 0.8, 0.7, 1.5),
      },
    ],
    [
      "a tight arc leaving the point the other way round",
      {
        a: spoke(0, 0.3),
        b: spoke(150, 0.5),
        c: spoke(250, 0.6, -0.7, 1.5),
      },
    ],
    [
      "two tight arcs and two straight walls of four thicknesses",
      {
        a: spoke(0, 0.4),
        b: spoke(120, 0.8, 0.5, 1.5),
        c: spoke(180, 0.2),
        d: spoke(250, 0.6, -0.5, 1.5),
      },
    ],
  ];
  for (const [name, list] of cases) {
    test(`${name} tile their junctions`, () => {
      expectJunctions(wallsAt(list));
    });

    test(`${name} keep their curved faces arcs up to their corners`, () => {
      expect(chords(wallsAt(list))).toEqual([]);
    });
  }
});
