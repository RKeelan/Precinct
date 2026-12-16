/** The plain look's roof kinds: coverings, dormers and parapets. */

import type {
  Context,
  DormerPlacement,
  Facet,
  Kind,
  MeshBuffers,
  ParapetPlacement,
  RoofPlacement,
  Vec2,
  Vec3,
} from "../../look.ts";
import type { RoofBaseKind } from "../../format/building.ts";
import { newell } from "../../mesh/vec3.ts";
import {
  all,
  at,
  band,
  down,
  into,
  left,
  loop,
  material,
  mitre,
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

/** The outward normal in plan of the edge from `a` to `b` of a polygon that runs anticlockwise. */
function outward(a: Vec2, b: Vec2): Vec2 {
  return left([a[0] - b[0], a[1] - b[1]]);
}

function same(p: Vec2, q: Vec2): boolean {
  return Math.hypot(p[0] - q[0], p[1] - q[1]) < tiny;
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
  const inPlan = points.map(plan);
  const outside = into(material(context.outside, name));
  const soffit = into(material(context.outside, "timber"));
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
      strip(a, b, eaves, overhang, lift, outside, soffit, edgeFace);
    } else if (edge === "eaves" || edge === "verge" || edge === "cut") {
      edgeFace(a, b, outward(a, b));
    }
  });
  if (facet.below !== null) {
    plane(
      into(material(context[facet.below], "timber")),
      inPlan,
      lift(0),
      down,
    );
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
): void {
  const normal = outward(a, b);
  const before = eaves.find(([, end]) => same(end, a));
  const after = eaves.find(([start]) => same(start, b));
  const corner = (p: Vec2, m: Vec2): Vec2 => [
    p[0] + m[0] * overhang,
    p[1] + m[1] * overhang,
  ];
  const a2 = corner(
    a,
    before ? mitre(outward(before[0], before[1]), normal) : normal,
  );
  const b2 = corner(
    b,
    after ? mitre(normal, outward(after[0], after[1])) : normal,
  );
  outside([a, b, b2, a2].map(lift(thickness)), up);
  soffit([a, b, b2, a2].map(lift(0)), down);
  edgeFace(a2, b2, normal);
  const along = unit2([b[0] - a[0], b[1] - a[1]]);
  if (!before) edgeFace(a, a2, [-along[0], -along[1]]);
  if (!after) edgeFace(b2, b, along);
}

function covering(p: RoofPlacement, context: Context): void {
  const name = coverings[p.variant ?? ""] ?? byKind[p.kind];
  const overhang = p.dimensions.overhang ?? 0;
  const eaves = p.facets.flatMap((facet) =>
    facet.points
      .map((q, i): [Vec2, Vec2] => [plan(q), plan(at(facet.points, i + 1))])
      .filter((_, i) => facet.edges[i] === "eaves"),
  );
  for (const facet of p.facets) {
    cover(facet, eaves, overhang, name, context);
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
  make(p, context, buffers) {
    if (p.kind === "dormer") dormer(p, buffers);
    else if (p.kind === "parapet") parapet(p, buffers);
    else covering(p, context);
  },
};
