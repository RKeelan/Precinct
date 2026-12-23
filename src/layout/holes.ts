/**
 * The holes of openings: the profile of each at its front face, its filling and its back face, and
 * the frame the hole is described in. The origin is on the wall's front face at the middle of the
 * hole's sill; x runs to the right seen from the front, y back through the wall, and z up.
 */

import type { Side, Vec2, Vec3 } from "../look.ts";
import { openingFace, type Placed } from "../bodies/opening-checks.ts";
import { stationAt } from "../model/edges.ts";
import { across, opposite, standingAt, masonryReach } from "../bodies/spots.ts";
import type { Hole } from "../model/types.ts";
import {
  add,
  degreesOf,
  dot,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";
import { type Context, markBeyondBoundary } from "./context.ts";
import { edgePoints, type Lod } from "./facet.ts";

export interface HoleShape {
  placed: Placed;
  /** The origin, in the plot's frame and z. */
  origin: Vec3;
  /** The point on the wall's front face, at the middle of the opening. */
  face: Point;
  /** The unit vectors of the frame's x and y in plan. */
  x: Point;
  y: Point;
  /** The angle of x, in degrees. */
  rotation: number;
  front: Vec2[];
  filling: Vec2[];
  back?: Vec2[];
  inset: number;
  depth: number;
  through: boolean;
  mouths?: { front: Mouth[]; back?: Mouth[] };
}

export interface HoleFrame extends HoleShape {
  /** The marks of what lies in front of the wall and behind it. */
  frontMark: Side;
  backMark: Side;
}

/** The number of segments in a half circle of a hole's head. */
function segmentsOf(lod: Lod): number {
  return lod === "full" ? 12 : 4;
}

/** Two jambs and a chord from each springing point to the crown. */
export function simplifiedArch(points: Vec2[]): Vec2[] {
  if (points.length <= 5) return points;
  const crown = points.reduce((a, b) => (a[1] > b[1] ? a : b));
  return [...points.slice(0, 3), crown, ...points.slice(-1)];
}

/**
 * The profile of a hole of a width and height with its sill at `-drop`, anticlockwise seen from the
 * front, from the bottom of its left jamb.
 */
export function profile(
  head: Hole["head"],
  width: number,
  height: number,
  rise: number,
  drop: number,
  lod: Lod,
  curved = rise > 1e-9,
): Vec2[] {
  const n = segmentsOf(lod);
  const w = width / 2;
  const sill = drop === 0 ? 0 : -drop;
  if (head === "circle") {
    const r = width / 2;
    const cz = sill + r;
    return Array.from({ length: 2 * n }, (_, k): Vec2 => {
      const a = -Math.PI / 2 + (Math.PI * k) / n;
      return [r * Math.cos(a), cz + r * Math.sin(a)];
    });
  }
  const springing = sill + height - (head === "flat" ? 0 : rise);
  const points: Vec2[] = [
    [-w, sill],
    [w, sill],
  ];
  if (head === "flat" || !curved) {
    points.push([w, sill + height], [-w, sill + height]);
    return points;
  }
  points.push([w, springing]);
  if (head === "round") {
    const cz = springing + rise - w;
    const start = Math.atan2(w - rise, w);
    const end = Math.PI - start;
    for (let k = 1; k < n; k++) {
      const a = start + ((end - start) * k) / n;
      points.push([w * Math.cos(a), cz + w * Math.sin(a)]);
    }
  } else if (head === "segmental") {
    const halfAngle = 2 * Math.atan2(rise, w);
    const radius = Math.hypot(w, rise) ** 2 / (2 * rise);
    for (let k = 1; k < n; k++) {
      const a = halfAngle * (1 - (2 * k) / n);
      points.push([
        radius * Math.sin(a),
        springing + rise - 2 * radius * Math.sin(a / 2) ** 2,
      ]);
    }
  } else {
    // Two arcs centred on the springing line, meeting at the crown.
    const radius = (w * w + rise * rise) / width;
    const cx = w - radius;
    const top = Math.atan2(rise, -cx);
    const half = Math.max(1, Math.round(n / 2));
    for (let k = 1; k < half; k++) {
      const a = (top * k) / half;
      points.push([
        cx + radius * Math.cos(a),
        springing + radius * Math.sin(a),
      ]);
    }
    points.push([0, springing + rise]);
    for (let k = half - 1; k >= 1; k--) {
      const a = (top * k) / half;
      points.push([
        -cx - radius * Math.cos(a),
        springing + radius * Math.sin(a),
      ]);
    }
  }
  points.push([-w, springing]);
  return points;
}

/** The profile of a hole at its filling, or at a face whose size differs from it. */
function profileOf(
  hole: Hole,
  size: { width: number; height: number; drop: number } | undefined,
  lod: Lod,
): Vec2[] {
  const width = size?.width ?? hole.width;
  const rise = hole.rise ?? 0;
  return profile(
    hole.head,
    width,
    size?.height ?? hole.height,
    rise * (width / hole.width),
    size?.drop ?? 0,
    lod,
    rise > 1e-9,
  );
}

/** The front face offset to the left of the stretch, and the depths measured from it. */
function holeDepths(placed: Placed) {
  const { opening, thickness } = placed;
  const direction = placed.front === "left" ? 1 : -1;
  const front = direction * openingFace(placed);
  const depth = opening.depth ?? thickness;
  const inset =
    opening.depth ??
    opening.inset ??
    (opening.front !== undefined && opening.back === undefined
      ? thickness
      : opening.back !== undefined && opening.front === undefined
        ? 0
        : thickness / 2);
  return { front, depth, inset };
}

/** The geometry of the hole, including the front chord on a curved wall. */
export function holeShape(placed: Placed, lod: Lod): HoleShape {
  const { opening, stretch, spot, centre } = placed;
  const outward = across(stretch, spot.at, placed.front);
  const y = scale(outward, -1);
  const x: Point = [y[1], -y[0]];
  const recess = opening.depth !== undefined;
  const { front, depth, inset } = holeDepths(placed);
  const direction = placed.front === "left" ? 1 : -1;
  const { edge } = stretch;
  const face = add(centre, scale(outward, direction * front));
  let origin = face;
  if (edge.shape === "arc" && (!placed.masonry || placed.front === spot.near)) {
    const inward = Math.sign(edge.sweep);
    const radius = edge.radius - inward * front;
    const half = (opening.front?.width ?? opening.width) / 2;
    const sag = radius - Math.sqrt(Math.max(0, radius * radius - half * half));
    origin = add(face, scale(outward, direction * inward * sag));
  }
  const shape: HoleShape = {
    placed,
    origin: [origin[0], origin[1], placed.sill],
    face,
    x,
    y,
    rotation: degreesOf(x),
    front: profileOf(opening, opening.front, lod),
    filling: profileOf(opening, undefined, lod),
    inset,
    depth,
    through: !recess,
  };
  if (!recess) shape.back = profileOf(opening, opening.back, lod);
  return shape;
}

/** A wall facet in the opening's frame, from left to right. */
interface Mouth {
  lo: number;
  hi: number;
  depth: (x: number) => number;
}

function atX(facets: Mouth[], x: number): number {
  const facet =
    facets.find((f) => x <= f.hi + 1e-8) ??
    (facets[facets.length - 1] as Mouth);
  return facet.depth(x);
}

/** Follow the visible half of a faceted arc. Project the profile square to the
 * chord, so the two jambs remain parallel even on a tight bend. */
function mouth(
  context: Context,
  shape: HoleShape,
  front: boolean,
): Mouth[] | undefined {
  const { placed, origin, x, y } = shape;
  const { spot, stretch, centre } = placed;
  const side = front ? placed.front : opposite(placed.front);
  const half = Math.max(
    ...(front ? shape.front : (shape.back ?? shape.front)).map((p) =>
      Math.abs(p[0]),
    ),
  );
  const zero: Point = [origin[0], origin[1]];
  if (placed.masonry && side !== spot.near) {
    // The other end of a cut from a round passage can open on a flat wall.
    const outward = across(stretch, spot.at, side);
    const depth = (u: number, z: number) => {
      const p = add(centre, scale(x, u));
      return dot(
        sub(
          add(p, scale(outward, masonryReach(context.bodies, p, outward, z))),
          zero,
        ),
        y,
      );
    };
    const mid = (placed.low + placed.high) / 2;
    const a = depth(-half, mid),
      b = depth(half, mid);
    const line = (u: number) => a + ((b - a) * (u + half)) / (2 * half);
    const levels = [
      placed.low,
      placed.high,
      ...context.bodies.pieces.flat().flatMap((p) => [p.base, p.top]),
      ...context.bodies.plan.masses.flatMap((m) => [m.bottom, m.top]),
    ]
      .filter((z) => z >= placed.low && z <= placed.high)
      .sort((a, b) => a - b);
    for (const [i, z] of levels.entries()) {
      const prev = levels[i - 1];
      if (prev === undefined || z - prev < 1e-6) continue;
      if (
        [-half, -half / 2, 0, half / 2, half].some(
          (u) => Math.abs(depth(u, (prev + z) / 2) - line(u)) > 1e-5,
        )
      )
        return undefined;
    }
    return [{ lo: -half, hi: half, depth: line }];
  }
  const band = standingAt(stretch, spot.at, placed.sill + 1e-3);
  const body = context.bodies.bodies.find(
    (b) => b.stretch === spot.stretch && stretch.bands[b.band] === band,
  );
  const edge = placed.masonry ? stretch.edge : body?.[side];
  if (edge?.shape !== "arc") return undefined;
  const points = edgePoints(edge, context.lod);
  const result: Mouth[] = [];
  const forward =
    dot(stationAt(edge, 0).tangent, stationAt(stretch.edge, 0).tangent) *
    (placed.front === "right" ? 1 : -1);
  if (forward < 0) points.reverse();
  for (let i = 1; i < points.length; i++) {
    const a = sub(points[i - 1] as Point, zero),
      b = sub(points[i] as Point, zero);
    const lo = dot(a, x),
      hi = dot(b, x);
    if (hi - lo < 1e-9 || hi <= -half + 1e-9 || lo >= half - 1e-9) continue;
    const d = dot(a, y),
      slope = dot(sub(b, a), y) / (hi - lo);
    result.push({ lo, hi, depth: (u) => d + (u - lo) * slope });
  }
  result.sort((a, b) => a.lo - b.lo);
  let end = -half;
  for (const facet of result) {
    if (facet.lo > end + 1e-6) return undefined;
    end = facet.hi;
  }
  return end >= half - 1e-6 ? result : undefined;
}

/** The point on the wall's front face, as the shell facets it, at the middle of the opening. */
export function facePoint({ face, origin, y, mouths }: HoleShape): Point {
  return mouths === undefined
    ? face
    : add([origin[0], origin[1]], scale(y, atX(mouths.front, 0)));
}

/** The hole and the marks of the spaces beyond its wall. */
export function holeFrame(context: Context, placed: Placed): HoleFrame {
  const shape = holeShape(placed, context.lod.level);
  const { face, y: inward } = shape;
  const { opening, thickness } = placed;
  const middle = placed.sill + opening.height / 2;
  const look = (p: Point, axis: Point) =>
    markBeyondBoundary(context, p, axis, middle) ?? "outside";
  let start = face,
    end = add(face, scale(inward, thickness));
  if (!onStraight(placed)) {
    const front = mouth(context, shape, true);
    const back = shape.through ? mouth(context, shape, false) : undefined;
    if (front && (!shape.through || back)) {
      shape.mouths = { front, back };
      const zero: Point = [shape.origin[0], shape.origin[1]];
      start = facePoint(shape);
      if (back) end = add(zero, scale(inward, atX(back, 0)));
    } else
      context.unbuilt(
        opening.id,
        "a curved opening without a continuous wall face",
      );
  }
  return {
    ...shape,
    frontMark: look(start, scale(inward, -1)),
    backMark: look(end, inward),
  };
}

/** A point of the hole's frame in the plot's frame and z. */
export function holePoint(
  frame: Pick<HoleShape, "origin" | "x" | "y">,
  p: Vec2,
  y: number,
): Vec3 {
  const plan = add(
    add([frame.origin[0], frame.origin[1]], scale(frame.x, p[0])),
    scale(frame.y, y),
  );
  return [plan[0], plan[1], frame.origin[2] + p[1]];
}

/** The profiles removed from the wall faces, with each face's direction around the wall. */
export function holeFaces(
  shape: Pick<
    HoleShape,
    "origin" | "x" | "y" | "front" | "back" | "depth" | "mouths"
  >,
): { points: Vec3[]; along: Point }[] {
  const { front, back, depth, x } = shape;
  if (shape.mouths) {
    const project = (profile: Vec2[], facets: Mouth[], sign: number) =>
      facets.map((f) => {
        const along = add(x, scale(shape.y, f.depth(1) - f.depth(0)));
        return {
          points: profile.map((p) => holePoint(shape, p, f.depth(p[0]))),
          along: scale(along, sign),
        };
      });
    return [
      ...project(front, shape.mouths.front, 1),
      ...(back && shape.mouths.back
        ? project(back, shape.mouths.back, -1)
        : []),
    ];
  }
  const faces = [
    { points: front.map((p) => holePoint(shape, p, 0)), along: x },
  ];
  if (back !== undefined)
    faces.push({
      points: back.map((p) => holePoint(shape, p, depth)),
      along: scale(x, -1),
    });
  return faces;
}

export interface Reveal {
  from: Vec2[];
  to: Vec2[];
  fromY: number;
  toY: number;
}

/** The successive profile pairs that bound the sides of the cut. */
export function revealsOf({
  front,
  filling,
  back,
  inset,
  depth,
}: HoleShape): [Reveal, Reveal?] {
  return back === undefined
    ? [{ from: front, to: front, fromY: 0, toY: depth }]
    : [
        { from: front, to: filling, fromY: 0, toY: inset },
        { from: filling, to: back, fromY: inset, toY: depth },
      ];
}

/** The two triangles of one corresponding pair of profile edges, in the hole's frame. */
export function revealTriangles(
  { from, to, fromY, toY }: Reveal,
  i: number,
): [Vec3, Vec3, Vec3][] {
  const j = (i + 1) % from.length;
  const [ax, az] = from[i] as Vec2;
  const [bx, bz] = from[j] as Vec2;
  const [cx, cz] = to[j] as Vec2;
  const [dx, dz] = to[i] as Vec2;
  const a: Vec3 = [ax, fromY, az];
  const b: Vec3 = [bx, fromY, bz];
  const c: Vec3 = [cx, toY, cz];
  const d: Vec3 = [dx, toY, dz];
  return [
    [a, b, c],
    [a, c, d],
  ];
}

/** Divide a reveal wherever either rim crosses a facet edge. The filling stays flat. */
export function liningTriangles(
  frame: HoleFrame,
  reveal: Reveal,
  i: number,
): [Vec3, Vec3, Vec3][] {
  if (!frame.mouths) return revealTriangles(reveal, i);
  const { from, to, fromY, toY } = reveal;
  const j = (i + 1) % from.length;
  const steps = new Set([0, 1]);
  const rim = (points: Vec2[], y: number, facets?: Mouth[]) => {
    const a = points[i] as Point,
      b = points[j] as Point;
    if (facets && Math.abs(b[0] - a[0]) > 1e-9) {
      for (const f of facets) {
        const t = (f.hi - a[0]) / (b[0] - a[0]);
        if (t > 1e-8 && t < 1 - 1e-8) steps.add(t);
      }
    }
    return (t: number): Vec3 => {
      const [x, z] = add(a, scale(sub(b, a), t));
      return [x, facets ? atX(facets, x) : y, z];
    };
  };
  const near = rim(from, fromY, fromY === 0 ? frame.mouths.front : undefined);
  const far = rim(to, toY, toY === frame.depth ? frame.mouths.back : undefined);
  const cuts = [...steps].sort((a, b) => a - b);
  const triangles: [Vec3, Vec3, Vec3][] = [];
  for (let k = 1; k < cuts.length; k++) {
    const a = cuts[k - 1] as number,
      b = cuts[k] as number;
    triangles.push([near(a), near(b), far(b)], [near(a), far(b), far(a)]);
  }
  return triangles;
}

/** Whether a placed opening lies on a straight stretch. */
export function onStraight(placed: Placed): boolean {
  return placed.stretch.edge.shape === "segment";
}
