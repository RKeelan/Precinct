import { copyPlacement } from "./placement.ts";
/** The plain look's roof kinds: coverings, dormers and parapets. */

import type {
  Context,
  DormerPlacement,
  Facet,
  Kind,
  MeshBuffers,
  ParapetPlacement,
  RoofPlacement,
  Side,
  Vec2,
  Vec3,
} from "../../look.ts";
import type { RoofBaseKind } from "../../format/building.ts";
import { newell } from "../../mesh/vec3.ts";
import {
  clipFace,
  clearOfMasonry,
  eavesOf,
  facetPlane,
  overhangEdge,
  type PlaneDistance,
  ROOF_COVER_HEIGHT,
  roofMasonry,
  wallCutsOf,
} from "../../layout/roof-geometry.ts";
import {
  all,
  at,
  band,
  down,
  into,
  left,
  loop,
  material,
  plan,
  plane,
  type Sink,
  size,
  tiny,
  unit2,
  up,
} from "./geometry.ts";

/** The covering's material for each variant the look knows, and otherwise for each base kind. */
const coverings: Record<string, string> = {
  tile: "roof-tile",
  slate: "slate",
  lead: "lead",
  thatch: "thatch",
};

const byKind: Record<RoofBaseKind, string> = {
  pitched: "roof-tile",
  flat: "lead",
  pyramid: "slate",
  cone: "slate",
  spire: "slate",
  dome: "lead",
};

/** The thickness of a covering above the roof's surface. */
const thickness = 0.08;
const flashingWidth = 0.15;
/** Separation from the masonry and the covering, measured normal to each face. */
const flashingClearance = 0.005;
type WallCuts = ReturnType<typeof wallCutsOf>;

/** Keeps the parts of a face outside the space removed by each wall cut. */
function clearOfCuts(polygon: Vec3[], cuts: WallCuts): Vec3[][] {
  return cuts.reduce<Vec3[][]>(
    (faces, { distance, limits }) =>
      faces.flatMap((face) => {
        let middle = face;
        const kept: Vec3[][] = [];
        for (const { signed: limit } of limits) {
          if (middle.every((p) => limit(plan(p)) <= tiny))
            return [...kept, middle].filter((points) => points.length >= 3);
          if (middle.some((p) => limit(plan(p)) < -tiny))
            kept.push(clipFace(middle, (p) => -limit(plan(p))));
          middle = clipFace(middle, (p) => limit(plan(p)));
        }
        kept.push(clipFace(middle, (p) => distance(plan(p)) + 1e-9));
        return kept.filter((points) => points.length >= 3);
      }),
    [polygon],
  );
}

/** The outward normal in plan of the edge from `a` to `b` of a polygon that runs anticlockwise. */
function outward(a: Vec2, b: Vec2): Vec2 {
  return left([a[0] - b[0], a[1] - b[1]]);
}

/** A face of a vertical edge of the covering, from `a` to `b` in plan, facing `facing`. */
type EdgeFace = (a: Vec2, b: Vec2, facing: Vec2) => void;

/**
 * The covering of a facet: its top, `thickness` above the surface, and its edge at the eaves, a
 * verge or a cut. Under the facet is an underside where something is open to it. Along each eaves
 * edge, with an `overhang`, the covering runs on in the facet's plane over a strip `overhang` wide,
 * with a soffit under it. The strip ends square to the edge, or is mitred where the edge meets
 * another eaves edge, of this facet or another; `eaves` holds every eaves edge of the roof.
 */
function cover(
  facet: Facet,
  eaves: [Vec2, Vec2][],
  overhang: number,
  name: string,
  context: Context,
  cuts: WallCuts,
  flashingLift: number,
  cells: PlaneDistance[][],
  penetrations: NonNullable<RoofPlacement["penetrations"]>,
): void {
  const points = facet.points;
  const origin = points[0] as Vec3;
  const [nx, ny, nz] = newell(points);
  if (!(nz > tiny)) return;
  const surface = (q: Vec2) =>
    origin[2] - (nx * (q[0] - origin[0]) + ny * (q[1] - origin[1])) / nz;
  const lift =
    (dz: number) =>
    (q: Vec2): Vec3 => [q[0], q[1], surface(q) + dz];
  const flash = lift(thickness + flashingLift);
  const inPlan = points.map(plan);
  const clipped =
    (sink: Sink): Sink =>
    (polygon, facing) => {
      for (const face of clearOfCuts(polygon, cuts))
        for (const clear of clearOfMasonry(face, cells)) sink(clear, facing);
    };
  const outside = clipped(into(material(context.outside, name)));
  const soffit = clipped(into(material(context.outside, "timber")));
  const lead = clipped(into(material(context.outside, "lead")));
  const underside = (side: Side) =>
    plane(
      clipped(into(material(context[side], "timber"))),
      inPlan,
      lift(0),
      down,
    );
  if (context.exterior && context.lod === "reduced" && !overhang) {
    plane(outside, inPlan, lift(0), up);
    if (facet.below !== null) underside(facet.below);
    return;
  }
  const edgeFace: EdgeFace = (a, b, [fx, fy]) =>
    outside(
      [lift(0)(a), lift(0)(b), lift(thickness)(b), lift(thickness)(a)],
      [fx, fy, 0],
    );
  plane(outside, inPlan, lift(thickness), up);
  inPlan.forEach((a, i) => {
    const b = at(inPlan, i + 1);
    const edge = facet.edges[i];
    if (edge === "eaves" && overhang > 0) {
      const corners = strip(
        a,
        b,
        eaves,
        overhang,
        lift,
        outside,
        soffit,
        edgeFace,
      );
      capStrip(corners, cuts, edgeFace);
      flashPenetrations(corners.map(lift(0)), penetrations, flash, lead);
    } else if (edge === "eaves" || edge === "verge" || edge === "cut") {
      edgeFace(a, b, outward(a, b));
    }
  });
  if (cuts.length > 0) flashFacet(points, cuts, flash, lead);
  if (penetrations.length > 0)
    plane(
      (face) => flashPenetrations(face, penetrations, flash, lead),
      inPlan,
      lift(0),
      up,
    );
  if (facet.below !== null) underside(facet.below);
}

function flashFacet(
  points: Vec3[],
  cuts: WallCuts,
  lift: (p: Vec2) => Vec3,
  lead: Sink,
): void {
  const inset = cuts.reduce(
    (face, { distance, limits }) =>
      limits.length > 0
        ? face
        : clipFace(face, (p) => distance(plan(p)) - flashingClearance),
    points,
  );
  cuts.forEach(({ inward: [x, y], distance, flashingLimits }, i) => {
    let joint = clipFace(inset, (p) => distance(plan(p)) - flashingClearance);
    for (const signed of flashingLimits)
      joint = clipFace(joint, (p) => signed(plan(p)));
    upstand(joint, distance, [x, y], lift, lead);
    const apron = clipFace(joint, (p) => flashingWidth - distance(plan(p)));
    const previous = cuts.slice(0, i).map((cut) => ({
      ...cut,
      distance: (p: Vec2) => cut.distance(p) - flashingWidth,
    }));
    for (const face of clearOfCuts(apron, previous))
      lead(
        face.map((p) => lift(plan(p))),
        up,
      );
  });
}

/** The vertical flashing above the apron bend. */
function upstand(
  joint: Vec3[],
  distance: (p: Vec2) => number,
  [x, y]: Vec2,
  lift: (p: Vec2) => Vec3,
  lead: Sink,
  top = Infinity,
): void {
  const atBend = (p: Vec3) =>
    Math.abs(distance(plan(p)) - flashingClearance) < tiny;
  joint.forEach((p, i) => {
    const next = at(joint, i + 1);
    if (!atBend(p) || !atBend(next)) return;
    const a = lift(plan(p));
    const b = lift(plan(next));
    const cap = ([u, v, z]: Vec3): Vec3 => [
      u,
      v,
      Math.min(top, z + flashingWidth),
    ];
    const da = a[2] + flashingWidth - top;
    const db = b[2] + flashingWidth - top;
    const t = da / (da - db);
    const bend: Vec3[] =
      da * db < 0
        ? [[a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), top]]
        : [];
    lead([a, b, cap(b), ...bend, cap(a)], [x, y, 0]);
  });
}

function flashPenetrations(
  points: Vec3[],
  penetrations: NonNullable<RoofPlacement["penetrations"]>,
  lift: (p: Vec2) => Vec3,
  lead: Sink,
): void {
  for (const { outline, bottom, top } of penetrations) {
    for (const [i, a] of outline.entries()) {
      const b = at(outline, i + 1);
      const normal = outward(a, b);
      const along = unit2([b[0] - a[0], b[1] - a[1]]);
      const from = ([x, y]: Vec2, [u, v]: Vec2, [dx, dy]: Vec2) =>
        (x - u) * dx + (y - v) * dy;
      const distance = (p: Vec2) => from(p, a, normal);
      let joint = clipFace(
        points,
        (p) => distance(plan(p)) - flashingClearance,
      );
      joint = clipFace(joint, (p) => from(plan(p), a, along));
      joint = clipFace(joint, (p) => -from(plan(p), b, along));
      joint = clipFace(joint, (p) => p[2] + thickness - bottom);
      joint = clipFace(joint, (p) => top - lift(plan(p))[2]);
      joint = clipFace(joint, (p) => flashingWidth - distance(plan(p)));
      upstand(joint, distance, normal, lift, lead, top);
      lead(
        joint.map((p) => lift(plan(p))),
        up,
      );
    }
  }
}

/**
 * The overhang along the eaves edge from `a` to `b`: a strip `overhang` wide, with its top, its
 * soffit and its outer edge, ending square to the edge or mitred against a neighbouring eaves edge.
 * A square end has an edge face of its own.
 */
function strip(
  a: Vec2,
  b: Vec2,
  eaves: [Vec2, Vec2][],
  overhang: number,
  lift: (dz: number) => (q: Vec2) => Vec3,
  outside: Sink,
  soffit: Sink,
  edgeFace: EdgeFace,
): Vec2[] {
  const normal = outward(a, b);
  const { a2, b2, before, after } = overhangEdge(a, b, eaves, overhang);
  outside([a, b, b2, a2].map(lift(thickness)), up);
  soffit([a, b, b2, a2].map(lift(0)), down);
  edgeFace(a2, b2, normal);
  const along = unit2([b[0] - a[0], b[1] - a[1]]);
  if (!before) edgeFace(a, a2, [-along[0], -along[1]]);
  if (!after) edgeFace(b2, b, along);
  return [a, b, b2, a2];
}

/** Closes the vertical faces introduced when cuts remove part of an overhang strip. */
function capStrip(strip: Vec2[], cuts: WallCuts, edgeFace: EdgeFace): void {
  const ground = strip.map((p): Vec3 => [...p, 0]);
  for (const { inward, distance, limits } of cuts) {
    const boundaries = [
      {
        value: distance,
        facing: [-inward[0], -inward[1]] satisfies Vec2,
        limits: limits.map(({ signed }) => signed),
      },
      ...limits.map(({ signed: value, inward: facing }) => ({
        value,
        facing,
        limits: [
          (p: Vec2) => -distance(p),
          ...limits
            .map(({ signed }) => signed)
            .filter((other) => other !== value),
        ],
      })),
    ];
    for (const { value, facing, limits } of boundaries) {
      if (
        !strip.some((p) => value(p) < -tiny) ||
        !strip.some((p) => value(p) > tiny)
      )
        continue;
      let ring = clipFace(ground, (p) => value(plan(p)));
      for (const limit of limits) ring = clipFace(ring, (p) => limit(plan(p)));
      for (const [i, p] of ring.entries()) {
        const a = plan(p);
        const b = plan(at(ring, i + 1));
        if (Math.abs(value(a)) < tiny && Math.abs(value(b)) < tiny)
          edgeFace(a, b, facing);
      }
    }
  }
}

function covering(p: RoofPlacement, context: Context): void {
  const name = coverings[p.variant ?? ""] ?? byKind[p.kind];
  const overhang = p.dimensions.overhang ?? 0;
  const eaves = eavesOf(p.facets);
  const cuts = wallCutsOf(p);
  const penetrations = p.penetrations ?? [];
  const cells = roofMasonry(p);
  // A common vertical lift keeps neighbouring facets joined while clearing the steepest face.
  const flashingLift =
    cuts.length === 0 && penetrations.length === 0
      ? 0
      : flashingClearance *
        Math.max(
          1,
          ...p.facets.map(({ points }) => {
            const normal = newell(points);
            return normal[2] > tiny ? Math.hypot(...normal) / normal[2] : 1;
          }),
        );
  const flashingHeight = thickness + flashingLift + flashingWidth;
  if (cuts.length > 0 && flashingHeight > ROOF_COVER_HEIGHT)
    throw new Error(
      "unsupported roof abutment: flashing exceeds the 0.5 m covering height",
    );
  for (const { inward, clearance } of cuts) {
    const bendRise =
      flashingClearance *
      Math.max(
        0,
        ...p.facets.map(({ points }) => {
          const gradient = facetPlane(points)?.gradient;
          return gradient
            ? gradient[0] * inward[0] + gradient[1] * inward[1]
            : 0;
        }),
      );
    if (clearance < flashingHeight + bendRise)
      throw new Error(
        "unsupported roof abutment: the wall has insufficient solid height for flashing",
      );
  }
  for (const facet of p.facets) {
    cover(
      facet,
      eaves,
      overhang,
      name,
      context,
      cuts,
      flashingLift,
      cells,
      penetrations,
    );
  }
}

/**
 * A dormer as a wedge: a front, `width` wide and `height` high, a flat top running back to the
 * roof's surface at the dormer's pitch, and a triangular cheek each side.
 */
function dormer(p: DormerPlacement, buffers: MeshBuffers): void {
  const width = size(p, "width");
  const height = size(p, "height");
  const slope = Math.tan((p.pitch * Math.PI) / 180);
  const depth = Math.min(
    slope > tiny ? height / slope : p.bounds.max[1],
    p.bounds.max[1],
  );
  const x0 = -width / 2;
  const x1 = width / 2;
  into(material(buffers, "glazing"))(
    [
      [x0, 0, 0],
      [x1, 0, 0],
      [x1, 0, height],
      [x0, 0, height],
    ],
    [0, -1, 0],
  );
  const cheek = into(material(buffers, "timber-frame"));
  for (const x of [x0, x1]) {
    cheek(
      [
        [x, 0, 0],
        [x, depth, height],
        [x, 0, height],
      ],
      [x, 0, 0],
    );
  }
  into(material(buffers, "lead"))(
    [
      [x0, 0, height],
      [x1, 0, height],
      [x1, depth, height],
      [x0, depth, height],
    ],
    up,
  );
}

/** A parapet as a band `thickness` wide on the left of its run. */
function parapet(p: ParapetPlacement, buffers: MeshBuffers): void {
  const height = size(p, "height");
  const { points, closed } = loop(p.run);
  const feet = points.map((q) => q[2]);
  band(
    all(into(material(buffers, "masonry"))),
    points.map(plan),
    0,
    p.thickness,
    feet,
    feet.map((z) => z + height),
    { closed, omit: ["bottom"] },
  );
}

export const roof: Kind<RoofPlacement | DormerPlacement | ParapetPlacement> = {
  make(input, context, buffers) {
    const p = copyPlacement(input);
    if (p.kind === "dormer") dormer(p, buffers);
    else if (p.kind === "parapet") parapet(p, buffers);
    else covering(p, context);
  },
};
