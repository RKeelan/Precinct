import type {
  Facet,
  FacetEdge,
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
import { pointOut } from "../model/frames.ts";
import { baseKind } from "../model/holders.ts";
import type { Holder, Roof } from "../model/types.ts";
import type { Box } from "../walls/box.ts";
import type { RoofSurface } from "../walls/roofs.ts";
import type { BodyPiece } from "../bodies/outlines.ts";
import type { Edge as PlanEdge } from "../model/edges.ts";
import { BoxIndex } from "./box-index.ts";
import { type Detail, type Lod, outlinePoints } from "./facet.ts";

type Edge = [Vec2, Vec2];

export type PlaneDistance = (p: Vec3) => number;

/** Round-off at a clipping plane, below the geometric clearances used by its callers. */
const planeRoundoff = 1e-12;

/** The solid to clear around a wall, in the plot frame. */
export function roofWallBody(
  piece: BodyPiece,
  edge: PlanEdge | undefined,
  lod: Lod | Detail,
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

export function roofMasonry(roof: RoofPlacement): Masonry {
  return new Masonry([
    ...(roof.penetrations ?? []).flatMap(penetrationCells),
    ...(roof.wallBodies ?? []).flatMap(wallCells),
  ]);
}

/**
 * Convex cells of masonry, each given by its inward planes, in the order that they cut a face. A
 * face is compared only with the cells that it reaches in plan, since a long wall under a curved
 * roof has a cell for every step of its top.
 */
export class Masonry {
  readonly cells: readonly PlaneDistance[][];
  readonly #index: BoxIndex;

  constructor(cells: readonly PlaneDistance[][]) {
    this.cells = cells;
    this.#index = new BoxIndex(cells.map(cellBox));
  }

  /** The place of the first cell, at `from` or after it, that a face has positive area inside. */
  firstCrossed(face: Vec3[], tolerance?: number, from = 0): number | undefined {
    for (const at of this.#index.meeting(planBox(face), from))
      if (crossesCell(face, this.cells[at] as PlaneDistance[], tolerance))
        return at;
    return undefined;
  }
}

/** The box round some points in plan. */
export function planBox(points: readonly (Vec2 | Vec3)[]): Box {
  const box: Box = {
    min: [Infinity, Infinity],
    max: [-Infinity, -Infinity],
  };
  for (const [x, y] of points) {
    box.min[0] = Math.min(box.min[0], x);
    box.min[1] = Math.min(box.min[1], y);
    box.max[0] = Math.max(box.max[0], x);
    box.max[1] = Math.max(box.max[1], y);
  }
  return box;
}

/** How far from the plot's origin a cell's box is worked out, in metres. */
const REACH = 1e6;

/** The box round a cell in plan, from its upright planes. It has no limit on a side beyond `REACH`. */
function cellBox(planes: PlaneDistance[]): Box {
  const upright = planes.filter(
    (signed) => signed([0, 0, 1]) === signed([0, 0, 0]),
  );
  const { min, max } = planBox(
    upright.reduce<Vec3[]>(
      (face, signed) => clipFace(face, signed),
      [
        [-REACH, -REACH, 0],
        [REACH, -REACH, 0],
        [REACH, REACH, 0],
        [-REACH, REACH, 0],
      ],
    ),
  );
  const isWithin = (at: number) => Math.abs(at) < REACH / 2;
  return {
    min: [
      isWithin(min[0]) ? min[0] : -Infinity,
      isWithin(min[1]) ? min[1] : -Infinity,
    ],
    max: [
      isWithin(max[0]) ? max[0] : Infinity,
      isWithin(max[1]) ? max[1] : Infinity,
    ],
  };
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
    const elevation = (profile: typeof base) => {
      const a = heightAt(profile, from);
      const b = heightAt(profile, to);
      if (!Number.isFinite(from)) return () => b;
      if (!Number.isFinite(to)) return () => a;
      return (at: number) => a + ((b - a) * (at - from)) / (to - from);
    };
    const [foot, top] = [elevation(base), elevation(head)];
    return cells.map((planes) => [
      ...planes,
      // Junction ends beyond the centreline keep its nearest endpoint's height.
      ...(i === 0 ? [] : [(p: Vec3) => along(p) - from]),
      ...(i === knots.length - 2 ? [] : [(p: Vec3) => to - along(p)]),
      (p: Vec3) => p[2] - foot(along(p)),
      (p: Vec3) => top(along(p)) - p[2],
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
  masonry: Masonry,
  tolerance = 1e-9,
): Vec3[][] {
  const clear: Vec3[][] = [];
  // The parts still to compare with the cells from a place on, the next one last.
  const parts = [{ polygon: face, from: 0 }];
  for (let part = parts.pop(); part !== undefined; part = parts.pop()) {
    const { polygon, from } = part;
    const at = masonry.firstCrossed(polygon, tolerance, from);
    if (at === undefined) {
      clear.push(polygon);
      continue;
    }
    const outside = outsideCell(polygon, masonry.cells[at] as PlaneDistance[]);
    for (const rest of outside.reverse())
      if (rest.length >= 3) parts.push({ polygon: rest, from: at + 1 });
  }
  return clear;
}

/** Splits a convex face at the inward planes of a cell and keeps the parts outside. */
export function outsideCell(
  polygon: Vec3[],
  planes: PlaneDistance[],
): Vec3[][] {
  const outside: Vec3[][] = [];
  let inside = polygon;
  for (const signed of planes) {
    if (inside.some((p) => signed(p) < -1e-9))
      outside.push(clipFace(inside, (p) => -signed(p)));
    inside = clipFace(inside, signed);
    if (inside.length < 3) break;
  }
  return outside;
}

/** Whether a triangle has positive area inside any of a few masonry cells. */
export function crossesMasonry(
  triangle: Vec3[],
  cells: PlaneDistance[][],
  tolerance?: number,
): boolean {
  return cells.some((planes) => crossesCell(triangle, planes, tolerance));
}

/** Whether a face has positive area inside a masonry cell. */
export function crossesCell(
  triangle: Vec3[],
  planes: PlaneDistance[],
  tolerance = 1e-5,
): boolean {
  // Most triangles lie wholly beyond one side of a cell, which is quicker to find than to clip.
  const beyond = (signed: PlaneDistance) =>
    triangle.every((p) => signed(p) - tolerance < -planeRoundoff);
  if (planes.some(beyond)) return false;
  const inside = planes.reduce(
    (face, signed) => clipFace(face, (p) => signed(p) - tolerance),
    triangle,
  );
  if (inside.length < 3) return false;
  const twiceArea = newell(inside);
  const areaLimit = tolerance * tolerance;
  return dot3(twiceArea, twiceArea) > areaLimit * areaLimit;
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

export type WallCuts = ReturnType<typeof wallCutsOf>;

/** Distances from the end of a wall cut closer than this, in metres, are taken as none. */
const cutRoundoff = 1e-6;

const inPlan = ([x, y]: Vec3): Vec2 => [x, y];

/** Keeps the parts of a face outside the space removed by each wall cut. */
export function clearOfCuts(polygon: Vec3[], cuts: WallCuts): Vec3[][] {
  return cuts.reduce<Vec3[][]>(
    (faces, { distance, limits }) =>
      faces.flatMap((face) => {
        let middle = face;
        const kept: Vec3[][] = [];
        for (const { signed: limit } of limits) {
          if (middle.every((p) => limit(inPlan(p)) <= cutRoundoff))
            return [...kept, middle].filter((points) => points.length >= 3);
          if (middle.some((p) => limit(inPlan(p)) < -cutRoundoff))
            kept.push(clipFace(middle, (p) => -limit(inPlan(p))));
          middle = clipFace(middle, (p) => limit(inPlan(p)));
        }
        kept.push(clipFace(middle, (p) => distance(inPlan(p)) + 1e-9));
        return kept.filter((points) => points.length >= 3);
      }),
    [polygon],
  );
}

/**
 * The parts of a convex face of a roof that a covering can take: those outside the wall cuts and
 * the masonry that stands through the roof.
 */
export function clearOfWalls(
  face: Vec3[],
  cuts: WallCuts,
  masonry: Masonry,
): Vec3[][] {
  // A vertical edge flush with a wall duplicates its face. A roof resting on
  // the top of the wall, however, needs to keep its covering.
  const vertical = Math.abs(newell(face)[2]) <= planeRoundoff;
  return clearOfCuts(face, cuts).flatMap((part) =>
    clearOfMasonry(part, masonry, vertical ? 0 : undefined),
  );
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

/**
 * The facets of a roof whose surface is not made of planes, over the points of its outline at a
 * level of detail, in the plot's frame and z.
 */
export function curvedFacets(
  roof: Roof,
  holder: Holder,
  surface: RoofSurface,
  outline: Vec2[],
  lod: Detail,
): Omit<Facet, "below">[] {
  if (baseKind(roof.kind) === "dome")
    return domeFacets(roof, surface, outline, lod);
  if (roof.apex === undefined) return [];
  const apex = pointOut(holder.frame, roof.apex);
  const top = surface.heightAt(apex);
  const curved = surface.outline.some((e) => e.shape === "arc");
  return outline.map((a, i) => {
    const b = outline[(i + 1) % outline.length] as Vec2;
    const side: FacetEdge = curved ? "seam" : "hip";
    return {
      points: [
        [a[0], a[1], surface.heightAt(a)],
        [b[0], b[1], surface.heightAt(b)],
        [apex[0], apex[1], top],
      ],
      edges: ["eaves", side, side],
    };
  });
}

/** The facets of a dome: rings of quadrilaterals up to the crown, or to the rim of its oculus. */
function domeFacets(
  roof: Roof,
  surface: RoofSurface,
  outline: Vec2[],
  lod: Detail,
): Omit<Facet, "below">[] {
  const circle = surface.outline[0];
  if (circle?.shape !== "arc") return [];
  const { centre, radius } = circle;
  const rings = lod.level === "full" ? 6 : 3;
  const inner = roof.oculus === undefined ? 0 : roof.oculus / 2 / radius;
  const at = (p: Vec2, t: number): Vec3 => {
    const q = add(centre, scale(sub(p, centre), t));
    return [q[0], q[1], surface.heightAt(q)];
  };
  return Array.from({ length: rings }, (_, k) => k).flatMap((k) => {
    const t0 = 1 - ((1 - inner) * k) / rings;
    const t1 = 1 - ((1 - inner) * (k + 1)) / rings;
    const lowest: FacetEdge = k === 0 ? "eaves" : "seam";
    const highest: FacetEdge = k === rings - 1 && inner > 0 ? "cut" : "seam";
    return outline.map((a, i): Omit<Facet, "below"> => {
      const b = outline[(i + 1) % outline.length] as Vec2;
      return t1 <= 1e-9
        ? {
            points: [at(a, t0), at(b, t0), at(a, 0)],
            edges: [lowest, "seam", "seam"],
          }
        : {
            points: [at(a, t0), at(b, t0), at(b, t1), at(a, t1)],
            edges: [lowest, "seam", highest, "seam"],
          };
    });
  });
}

/** Maps a covering's points out of its placement frame. */
export function roofPointToPlot(p: RoofPlacement): (point: Vec3) => Vec3 {
  const angle = (p.frame.rotation * Math.PI) / 180;
  const [x, y, z] = p.frame.origin;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return ([a, b, h]) => [x + a * c - b * s, y + a * s + b * c, z + h];
}

/** Maps a point of the plot into a covering's placement frame. */
export function plotPointToRoof(p: RoofPlacement): (point: Vec3) => Vec3 {
  const angle = (p.frame.rotation * Math.PI) / 180;
  const [x, y, z] = p.frame.origin;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return ([u, v, h]) => [
    (u - x) * c + (v - y) * s,
    (v - y) * c - (u - x) * s,
    h - z,
  ];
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
