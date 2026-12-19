import type {
  Facet,
  RoofPenetration,
  RoofPlacement,
  RoofWallBody,
  Vec2,
  Vec3,
} from "../look.ts";
import { dot as dot3, newell } from "../mesh/vec3.ts";
import {
  add,
  cross,
  distance,
  dot,
  length,
  normalise,
  right,
  scale,
  sub,
} from "../model/vector.ts";
import { ringArea, triangulate } from "./arrangement.ts";
import {
  heightAt,
  highest,
  knotsOfBoth,
  level,
  lowest,
} from "../walls/profiles.ts";
import type { BodyPiece } from "../bodies/outlines.ts";
import type { Edge as PlanEdge } from "../model/edges.ts";
import { type Lod, outlinePoints } from "./facet.ts";

type Edge = [Vec2, Vec2];

export type PlaneDistance = (p: Vec3) => number;

/** Round-off at a clipping plane, below the geometric clearances used by its callers. */
const planeRoundoff = 1e-12;

/** The solid to clear around a wall, in the plot frame. */
export function roofWallBody(
  piece: BodyPiece,
  edge: PlanEdge | undefined,
  lod: Lod,
  limit: number,
): RoofWallBody {
  const { body } = piece;
  const outline = outlinePoints(piece.outline, lod);
  const bottom = piece.base;
  const top = Math.min(limit, piece.top);
  if (edge?.shape !== "segment") {
    return {
      outline,
      bottom: Math.max(bottom, highest(body.base)),
      top: Math.min(top, body.top === undefined ? limit : lowest(body.top)),
    };
  }
  return {
    outline,
    bottom,
    top,
    run: {
      start: edge.start,
      direction: normalise(sub(edge.end, edge.start)),
      base: body.base,
      head: body.top ?? level(edge.length, top),
    },
  };
}

export function roofMasonry(roof: RoofPlacement): PlaneDistance[][] {
  return [
    ...(roof.penetrations ?? []).flatMap(penetrationCells),
    ...(roof.wallBodies ?? []).flatMap(wallCells),
  ];
}

export function wallCells(wall: RoofWallBody): PlaneDistance[][] {
  const cells = penetrationCells(wall);
  const { run } = wall;
  if (run === undefined) return cells;
  const { start, direction, base, head } = run;
  const along = ([x, y]: Vec3) => dot(sub([x, y], start), direction);
  const knots = [-Infinity, ...knotsOfBoth(base, head), Infinity];
  return knots.slice(1).flatMap((to, i) => {
    const from = knots[i] as number;
    const elevation = (profile: typeof base, at: number) => {
      if (!Number.isFinite(from)) return heightAt(profile, to);
      if (!Number.isFinite(to)) return heightAt(profile, from);
      const a = heightAt(profile, from);
      const b = heightAt(profile, to);
      return a + ((b - a) * (at - from)) / (to - from);
    };
    return cells.map((planes) => [
      ...planes,
      // Junction ends beyond the centreline keep its nearest endpoint's height.
      ...(i === 0 ? [] : [(p: Vec3) => along(p) - from]),
      ...(i === knots.length - 2 ? [] : [(p: Vec3) => to - along(p)]),
      (p: Vec3) => p[2] - elevation(base, along(p)),
      (p: Vec3) => elevation(head, along(p)) - p[2],
    ]);
  });
}

/** Inward signed distances for each convex cell of a vertical masonry solid. */
export function penetrationCells({
  outline,
  bottom,
  top,
}: RoofPenetration): PlaneDistance[][] {
  if (outline.length < 3 || top <= bottom) return [];
  const ccw = ringArea(outline) < 0 ? [...outline].reverse() : outline;
  const convex = ccw.every((a, i) => {
    const b = ccw[(i + 1) % ccw.length] as Vec2;
    const c = ccw[(i + 2) % ccw.length] as Vec2;
    return cross(sub(b, a), sub(c, b)) >= 0;
  });
  const rings = convex ? [ccw] : [];
  if (!convex) {
    const indices = triangulate(ccw);
    for (let i = 0; i < indices.length; i += 3)
      rings.push(indices.slice(i, i + 3).map((index) => ccw[index] as Vec2));
  }
  return rings.map((points) => {
    const ring = ringArea(points) < 0 ? [...points].reverse() : points;
    const planes = ring.map((a, i): PlaneDistance => {
      const normal = outward([a, ring[(i + 1) % ring.length] as Vec2]);
      return ([x, y]) => dot(sub(a, [x, y]), normal);
    });
    return [...planes, ([, , z]) => z - bottom, ([, , z]) => top - z];
  });
}

/** Subtracts convex solid cells from a convex face. Planes include the boundary in both halves. */
export function clearOfMasonry(
  face: Vec3[],
  cells: PlaneDistance[][],
): Vec3[][] {
  return cells.reduce<Vec3[][]>(
    (faces, planes) =>
      faces.flatMap((polygon) => {
        if (!crossesMasonry(polygon, [planes], 1e-9)) return [polygon];
        const outside: Vec3[][] = [];
        let inside = polygon;
        for (const signed of planes) {
          if (inside.some((p) => signed(p) < -1e-9))
            outside.push(clipFace(inside, (p) => -signed(p)));
          inside = clipFace(inside, signed);
          if (inside.length < 3) break;
        }
        return outside.filter((p) => p.length >= 3);
      }),
    [face],
  );
}

/** Whether a triangle has positive area inside a masonry cell. */
export function crossesMasonry(
  triangle: Vec3[],
  cells: PlaneDistance[][],
  tolerance = 1e-5,
): boolean {
  return cells.some((planes) => {
    const inside = planes.reduce(
      (face, signed) => clipFace(face, (p) => signed(p) - tolerance),
      triangle,
    );
    if (inside.length < 3) return false;
    const twiceArea = newell(inside);
    const areaLimit = tolerance * tolerance;
    return dot3(twiceArea, twiceArea) > areaLimit * areaLimit;
  });
}

/** Signed plan distances from the wall cuts, positive on the roof side. */
export function wallCutsOf(roof: RoofPlacement) {
  if (roof.abutments !== undefined)
    return roof.abutments.map(
      ({ start, end, limitStart, limitEnd, clearance, flashing }) => {
        const along = normalise(sub(end, start));
        const inward = scale(right(along), -1);
        const distance = (p: Vec2) => dot(sub(p, start), inward);
        const fromStart = (p: Vec2) => dot(sub(p, start), along);
        const toEnd = (p: Vec2) => dot(sub(end, p), along);
        return {
          inward,
          distance,
          clearance,
          flashingLimits: [
            (p: Vec2) => dot(sub(p, flashing[0]), along),
            (p: Vec2) => dot(sub(flashing[1], p), along),
          ],
          limits: [
            ...(limitStart ? [{ signed: fromStart, inward: along }] : []),
            ...(limitEnd ? [{ signed: toEnd, inward: scale(along, -1) }] : []),
          ],
        };
      },
    );
  const planes: { inward: Vec2; offset: number }[] = [];
  for (const { points, edges } of roof.facets) {
    for (const [i, edge] of edges.entries()) {
      if (edge !== "wall") continue;
      const [ax, ay] = points[i] as Vec3;
      const [bx, by] = points[(i + 1) % points.length] as Vec3;
      const origin: Vec2 = [ax, ay];
      const inward = scale(outward([origin, [bx, by]]), -1);
      const offset = dot(origin, inward);
      // A wall cut can span multiple roof facets.
      if (
        !planes.some(
          (p) =>
            distance(p.inward, inward) < 1e-8 &&
            Math.abs(p.offset - offset) < 1e-6,
        )
      )
        planes.push({ inward, offset });
    }
  }
  return planes.map(({ inward, offset }) => ({
    inward,
    distance: (p: Vec2) => dot(p, inward) - offset,
    clearance: 0,
    flashingLimits: [] as ((p: Vec2) => number)[],
    limits: [] as { signed: (p: Vec2) => number; inward: Vec2 }[],
  }));
}

/** The height allowed for a covering above the roof surface. */
export const ROOF_COVER_HEIGHT = 0.5;

export function facetPlane(points: Vec3[]) {
  const [nx, ny, nz] = newell(points);
  const [x, y, z] = points[0] as Vec3;
  if (nz <= 0) return undefined;
  const gradient: Vec2 = [-nx / nz, -ny / nz];
  return { gradient, constant: z - dot(gradient, [x, y]) };
}

/** Maps a covering's points out of its placement frame. */
export function roofPointToPlot(p: RoofPlacement): (point: Vec3) => Vec3 {
  const angle = (p.frame.rotation * Math.PI) / 180;
  const [x, y, z] = p.frame.origin;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return ([a, b, h]) => [x + a * c - b * s, y + a * s + b * c, z + h];
}

/** Clips a polygon to the chosen side of a coordinate plane. */
export function clipCover(
  points: Vec3[],
  axis: 0 | 1 | 2,
  limit: number,
  sign: number,
): Vec3[] {
  return clipFace(
    points,
    (p) => (p[axis] - limit) * sign,
    (p) => {
      p[axis] = limit;
    },
  );
}

/** The part of a face where a linear signed distance is nonnegative. */
export function clipFace(
  points: Vec3[],
  signed: (p: Vec3) => number,
  snap?: (p: Vec3) => void,
): Vec3[] {
  const distances = points.map((p) => {
    const d = signed(p);
    return Math.abs(d) <= planeRoundoff ? 0 : d;
  });
  return points.flatMap((a, i): Vec3[] => {
    const b = points[(i + 1) % points.length] as Vec3;
    const d = distances[i] as number;
    const e = distances[(i + 1) % points.length] as number;
    const kept = d >= 0 ? [a] : [];
    if (d * e < 0) {
      const t = d / (d - e);
      const p: Vec3 = [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
      ];
      snap?.(p);
      kept.push(p);
    }
    return kept;
  });
}

function outward([a, b]: Edge): Vec2 {
  return right(normalise(sub(b, a)));
}

export function eavesOf(facets: Facet[]): Edge[] {
  return facets.flatMap(({ points, edges }) =>
    points.flatMap(([x, y], i): Edge[] => {
      if (edges[i] !== "eaves") return [];
      const next = points[(i + 1) % points.length];
      return next === undefined
        ? []
        : [
            [
              [x, y],
              [next[0], next[1]],
            ],
          ];
    }),
  );
}

/** The outside corners of an overhang strip, mitred at adjoining eaves. */
export function overhangEdge(a: Vec2, b: Vec2, eaves: Edge[], width: number) {
  const normal = outward([a, b]);
  const before = eaves.find(([, end]) => distance(end, a) < 1e-6);
  const after = eaves.find(([start]) => distance(start, b) < 1e-6);
  const offset = (neighbour: Edge | undefined): Vec2 => {
    if (neighbour === undefined) return scale(normal, width);
    const sum = add(normal, outward(neighbour));
    if (length(sum) === 0) return [0, 0];
    const bisector = normalise(sum);
    return scale(bisector, width / Math.max(dot(bisector, normal), 0.25));
  };
  return {
    a2: add(a, offset(before)),
    b2: add(b, offset(after)),
    before,
    after,
  };
}
