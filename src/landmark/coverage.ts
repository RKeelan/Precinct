/** The surfaces the drawings supply in place of the receiver's own, and their agreement with both. */

import {
  arrange,
  inFace,
  inRing,
  type Ring,
  ringArea,
  ringSegments,
} from "../layout/arrangement.ts";
import { type Context, buildingFor } from "../layout/context.ts";
import { edgePoints } from "../layout/facet.ts";
import { exteriorDetail } from "../layout/plot-curves.ts";
import type { Model, Vec3 } from "../look.ts";
import { edgeToPlot } from "../model/frames.ts";
import { allHolders } from "../model/queries.ts";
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
import { boxOfPoints, pointBox } from "../walls/box.ts";
import { finderOf } from "../walls/extent-index.ts";
import { trianglesOf } from "./drawings.ts";
import { offRing, type Polygon, polygonsOf, show } from "./rings.ts";
import {
  type GroundFace,
  isGround,
  layerOf,
  reducedGround,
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

interface Surface {
  layer: CoverageLayer;
  polygon: Polygon;
  z: number;
}

/** Where the receiver's ground would fail to meet the drawing at the plot's boundary. */
function outlineFaults(
  plot: Ring,
  surfaces: Surface[],
  rings: Ring[],
): string[] {
  const faults: string[] = [];
  const seam = outlineOf(rings);
  for (const { polygon } of surfaces)
    for (const ring of [polygon.outer, ...polygon.holes])
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length] as Point;
        const middle = scale(add(a, b), 0.5);
        if (offRing(middle, plot) > 1e-6) return;
        // A wall that stands on the outline can leave a strip too narrow to draw, since a file gives
        // its curves to the millimetre.
        const within = add(
          middle,
          scale(left(normalise(sub(b, a))), TOLERANCE),
        );
        if (!inFace(within, polygon)) return;
        if (seam.some(([p, q]) => offRing(middle, [p, q]) <= 1e-4)) return;
        faults.push(
          `the ground does not meet the plot's outline near ${show(middle)}`,
        );
      });
  return faults;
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
  bridges: ReadonlySet<Id> = new Set(),
): string[] {
  const surfaces: Surface[] = coverage.map(({ layer, outer, holes }) => {
    const [ring = [], ...cutouts] = [outer, ...holes].map((r) =>
      r.map(([x, y]): Point => [x, y]),
    );
    const polygon = { outer: ring, holes: cutouts };
    return { layer, polygon, z: outer[0]?.[2] ?? 0 };
  });
  const project = ({ feature, layer, points }: GroundFace) => ({
    feature,
    layer,
    points,
    z: points[0][2],
    ring: points.map(([x, y]): Point => [x, y]),
  });
  const faces = ground.map(project);
  const faults = outlineFaults(
    context.plot,
    surfaces,
    faces.map((f) => f.ring),
  );

  // Compare each part of the drawing with the claim at that position. A missing
  // surface cannot be offset by extra ground elsewhere, even on the same layer.
  const strips = drawing.lod === "reduced" ? chordStrips(context) : [];
  const nearbyStrips = finderOf(strips, boxOfPoints);
  // A curve can be above the ground or cut by another feature. Within a strip
  // use the floor plan at reduced detail to tell which surface belongs there.
  const reduced = strips.length
    ? reducedGround(context.model)
        .filter((f) => !bridges.has(buildingFor(context, f.feature)))
        .map(project)
        .filter((f) => nearbyStrips(boxOfPoints(f.ring)).length > 0)
    : [];
  const expected = finderOf<Surface>(
    reduced.map(({ layer, z, ring }) => ({
      layer,
      z,
      polygon: { outer: ring, holes: [] },
    })),
    (s) => boxOfPoints(s.polygon.outer),
  );
  const near = finderOf(faces, (f) => boxOfPoints(f.ring));
  const divisions = ringSegments([
    ...surfaces.flatMap(({ polygon }) => [polygon.outer, ...polygon.holes]),
    ...faces.map((f) => f.ring),
    ...reduced.map((f) => f.ring),
    ...strips,
  ]);
  const agrees = (face: GroundFace, claim: Surface) =>
    claim.layer === face.layer &&
    face.points.every((point) => Math.abs(claim.z - point[2]) <= 1e-4);
  for (const { sample: p } of arrange(divisions)) {
    const box = pointBox(p);
    const beside = (ring: Ring) => offRing(p, ring) <= 1e-4;
    const claims = nearbyStrips(box).some(
      (strip) => inRing(p, strip) || beside(strip),
    )
      ? expected(box)
      : surfaces;
    const claim = claims.find((s) => inFace(p, s.polygon));
    const nearby = near(box);
    const drawn = nearby.filter((f) => inRing(p, f.ring));
    if (drawn.length === 1 && claim && drawn.every((f) => agrees(f, claim)))
      continue;
    // Positions in the drawing round to single precision. A matching surface
    // can end just short of the sample on either side of the comparison.
    const extra = drawn.find(
      (f) =>
        !claims.some(
          (s) =>
            agrees(f, s) &&
            (s === claim ||
              beside(s.polygon.outer) ||
              s.polygon.holes.some(beside)),
        ),
    );
    if (extra)
      faults.push(
        `the ${extra.layer} of "${extra.feature}" near ${show(p)} is not in the coverage`,
      );
    else if (drawn.filter((f) => !beside(f.ring)).length > 1)
      faults.push(`the drawing has overlapping ground near ${show(p)}`);
    else if (
      claim &&
      !nearby.some(
        (f) => agrees(f, claim) && (drawn.includes(f) || beside(f.ring)),
      )
    )
      faults.push(`the drawing is missing ${claim.layer} near ${show(p)}`);
  }
  return faults;
}

/** The regions between the fine and coarse chords of the same arc, in plot coordinates. */
function chordStrips({ model, bodies }: Context): Ring[] {
  const detail = exteriorDetail(model, bodies);
  const edges = [
    ...bodies.pieces.flat().flatMap((piece) => piece.outline),
    ...bodies.fills.flatMap((fill) => fill.outline),
    ...bodies.plan.masses.flatMap((mass) => mass.outline),
    ...[...bodies.interiors.values()].flatMap(({ slices }) =>
      slices.flatMap((slice) => slice.outline),
    ),
    ...allHolders(model).flatMap((holder) =>
      [...holder.shafts.values()].flatMap((shaft) =>
        shaft.outline.edges.map((edge) => edgeToPlot(holder.frame, edge)),
      ),
    ),
    ...bodies.plan.spaces.flatMap(({ outline, space, holder }) => [
      ...outline,
      ...[...space.areas.values()].flatMap((area) =>
        area.outline.edges.map((edge) => edgeToPlot(holder.frame, edge)),
      ),
    ]),
  ];
  const strips: Ring[] = [];
  for (const edge of edges) {
    if (edge.shape !== "arc") continue;
    const full = edgePoints(edge, "full");
    const reduced = edgePoints(edge, detail);
    // Every coarse chord joins two of the fine vertices.
    let start = 0;
    for (const end of reduced.slice(1)) {
      let next = start + 1;
      while (next < full.length && distance(full[next] as Point, end) > 1e-7)
        next++;
      if (next > start + 1 && next < full.length)
        strips.push(full.slice(start, next + 1));
      start = next;
    }
  }
  return strips;
}
