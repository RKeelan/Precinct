/** The surfaces the drawings supply in place of the receiver's own, and their agreement with both. */

import { arrange, inRing, type Ring, ringArea } from "../layout/arrangement.ts";
import { type Context, buildingFor } from "../layout/context.ts";
import { stepOf } from "../layout/facet.ts";
import type { Model, Vec3 } from "../look.ts";
import type { Id } from "../model/types.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import {
  add,
  distance,
  left,
  normalise,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";
import { trianglesOf } from "./drawings.ts";
import { areaOf, offRing, type Polygon, polygonsOf, show } from "./rings.ts";
import {
  type GroundFace,
  isGround,
  layerOf,
  type Site,
  surfaceOf,
} from "./site.ts";
import type { CoverageLayer, LandmarkCoverage } from "./types.ts";

/** The surfaces of the open ground, less the floors of the buildings in `bridges`. */
export function coverageOf(
  site: Site,
  bridges: ReadonlySet<Id>,
): LandmarkCoverage[] {
  const surfaces = new Map<
    string,
    { layer: CoverageLayer; z: number; triangles: Ring[] }
  >();
  for (const { feature, layer, points } of site.ground) {
    if (bridges.has(buildingFor(site.context, feature))) continue;
    const z = Math.round(points[0][2] * 1e6) / 1e6 + 0;
    const key = `${layer}:${z}`;
    const surface = surfaces.get(key) ?? { layer, z, triangles: [] };
    surface.triangles.push(points.map(([x, y]): Point => [x, y]));
    surfaces.set(key, surface);
  }
  const groups = [...surfaces.values()].sort(
    (a, b) => a.layer.localeCompare(b.layer) || a.z - b.z,
  );
  const faces = arrange(
    groups.flatMap(({ triangles }) => outlineOf(triangles)),
  );
  const owners = faces.map(({ sample }) =>
    groups.findIndex(({ triangles }) =>
      triangles.some((ring) => inRing(sample, ring)),
    ),
  );
  const polygons = polygonsOf(
    groups.map((_, g) => faces.filter((_, i) => owners[i] === g)),
  );
  return groups.flatMap(({ layer, z }, g) => {
    const raise = (ring: Ring) => ring.map(([x, y]): Vec3 => [x, y, z]);
    return (polygons[g] as Polygon[]).map(({ outer, holes }) => ({
      layer,
      outer: raise(outer),
      holes: holes.map(raise),
    }));
  });
}

/** The sides of triangles that no other triangle runs back along. */
function outlineOf(rings: readonly Ring[]): [Point, Point][] {
  const key = ([x, y]: Point) =>
    `${Math.round(x * 1e7)},${Math.round(y * 1e7)}`;
  const sides = new Map<string, [Point, Point]>();
  for (const ring of rings)
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length] as Point;
      if (!sides.delete(`${key(b)};${key(a)}`))
        sides.set(`${key(a)};${key(b)}`, [a, b]);
    });
  return [...sides.values()];
}

/** The open ground as a drawing has it. */
export function drawnGround(
  context: Context,
  drawing: Model,
  bridges: ReadonlySet<Id>,
): GroundFace[] {
  return drawing.pieces.flatMap((piece) => {
    if (bridges.has(buildingFor(context, piece.feature))) return [];
    const layer = layerOf(surfaceOf(context, piece.feature));
    return trianglesOf(drawing, piece).flatMap((points) =>
      isGround(context, piece, points[0][2]) && planArea(points) > 0
        ? [{ feature: piece.feature, layer, points }]
        : [],
    );
  });
}

function planArea(points: readonly Vec3[]): number {
  return ringArea(points.map(([x, y]): Point => [x, y])) / 2;
}

/**
 * Where the ground of a drawing differs from the coverage. A drawing at the reduced level of detail
 * divides the curves inside the plot more coarsely, so its ground may differ beside them by the height
 * of the longer chords, but not along the plot's outline, where the receiver's surfaces meet it.
 */
export function coverageFaults(
  context: Context,
  coverage: readonly LandmarkCoverage[],
  ground: readonly GroundFace[],
  drawing: Model,
): string[] {
  const chord =
    drawing.lod === "full"
      ? 0
      : longestRadius(context) * (1 - Math.cos(stepOf("reduced") / 2));
  const slack = chord + 1e-4;
  const surfaces = coverage.map(({ layer, outer, holes }) => {
    const [ring = [], ...cutouts] = [outer, ...holes].map((r) =>
      r.map(([x, y]): Point => [x, y]),
    );
    const polygon: Polygon = { outer: ring, holes: cutouts };
    return { layer, polygon, z: outer[0]?.[2] ?? 0 };
  });
  const faults: string[] = [];
  for (const { feature, layer, points } of ground) {
    const z = points[0][2];
    const beside = surfaces.filter(
      (s) => s.layer === layer && Math.abs(s.z - z) <= 1e-4,
    );
    const loose = probesOf(points).find(
      (p) => !beside.some((s) => liesOn(p, s.polygon, slack)),
    );
    if (loose !== undefined)
      faults.push(
        `the ${layer} of "${feature}" near ${show(loose)} is not in the coverage`,
      );
  }
  for (const layer of new Set(surfaces.map((s) => s.layer))) {
    const claims = surfaces.filter((s) => s.layer === layer);
    const claimed = claims.reduce((sum, s) => sum + areaOf(s.polygon), 0);
    const drawn = ground
      .filter((face) => face.layer === layer)
      .reduce((sum, face) => sum + planArea(face.points), 0);
    const length = claims
      .flatMap(({ polygon }) => [polygon.outer, ...polygon.holes])
      .reduce((sum, ring) => sum + perimeter(ring), 0);
    if (Math.abs(claimed - drawn) > length * slack)
      faults.push(
        `the coverage has ${claimed.toFixed(3)} m2 of ${layer}, and the drawing ${drawn.toFixed(3)} m2`,
      );
  }
  const seam = outlineOf(
    ground.map(({ points }) => points.map(([x, y]): Point => [x, y])),
  );
  for (const { polygon } of surfaces)
    for (const ring of [polygon.outer, ...polygon.holes])
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length] as Point;
        const middle = middleOf(a, b);
        if (offRing(middle, context.plot) > 1e-6) return;
        // A wall that stands on the outline can leave a strip too narrow to draw, since a file gives
        // its curves to the millimetre.
        const within = add(
          middle,
          scale(left(normalise(sub(b, a))), TOLERANCE),
        );
        if (!liesOn(within, polygon, 0)) return;
        if (seam.some(([p, q]) => offRing(middle, [p, q]) <= 1e-4)) return;
        faults.push(
          `the ground does not meet the plot's outline near ${show(middle)}`,
        );
      });
  return faults;
}

/** The corners of a triangle, the middles of its sides and its centre. */
function probesOf(points: GroundFace["points"]): Point[] {
  const [a, b, c] = points.map(([x, y]): Point => [x, y]) as [
    Point,
    Point,
    Point,
  ];
  const sides = [middleOf(a, b), middleOf(b, c), middleOf(c, a)];
  return [a, b, c, ...sides, middleOf(a, b, c)];
}

function middleOf(...points: Point[]): Point {
  const sum = points.reduce((a, b) => add(a, b));
  return scale(sum, 1 / points.length);
}

function liesOn(p: Point, { outer, holes }: Polygon, slack: number): boolean {
  if (inRing(p, outer) && !holes.some((hole) => inRing(p, hole))) return true;
  return [outer, ...holes].some((ring) => offRing(p, ring) <= slack);
}

function perimeter(ring: Ring): number {
  return ring.reduce(
    (sum, p, i) => sum + distance(p, ring[(i + 1) % ring.length] as Point),
    0,
  );
}

/** The radius of the widest curve in the plan. */
function longestRadius({ model, bodies }: Context): number {
  const edges = [
    ...model.plot.outline.edges,
    ...bodies.pieces.flat().flatMap((piece) => piece.outline),
    ...bodies.plan.masses.flatMap((mass) => mass.outline),
    ...bodies.plan.spaces.flatMap(({ outline, space }) => [
      ...outline,
      ...[...space.areas.values()].flatMap((area) => area.outline.edges),
    ]),
  ];
  return edges.reduce(
    (most, edge) => (edge.shape === "arc" ? Math.max(most, edge.radius) : most),
    0,
  );
}
