/**
 * The holes of openings: the profile of each at its front face, its filling and its back face, and
 * the frame the hole is described in. The origin is on the wall's front face at the middle of the
 * hole's sill; x runs to the right seen from the front, y back through the wall, and z up.
 */

import type { Side, Vec2, Vec3 } from "../look.ts";
import type { Placed } from "../bodies/opening-checks.ts";
import { across } from "../bodies/spots.ts";
import type { Hole } from "../model/types.ts";
import { add, degreesOf, type Point, scale } from "../model/vector.ts";
import { type Context, markBeyondBoundary } from "./context.ts";
import type { Lod } from "./facet.ts";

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
  const { opening, spot, thickness, masonry } = placed;
  const direction = placed.front === "left" ? 1 : -1;
  const front = masonry
    ? placed.front === spot.near
      ? 0
      : direction * thickness
    : (direction * thickness) / 2;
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
  if (edge.shape === "arc") {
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

/** The hole and the marks of the spaces beyond its wall. */
export function holeFrame(context: Context, placed: Placed): HoleFrame {
  const shape = holeShape(placed, context.lod);
  const { face, y: inward } = shape;
  const { opening, thickness } = placed;
  const middle = placed.sill + opening.height / 2;
  const look = (p: Point, axis: Point) =>
    markBeyondBoundary(context, p, axis, middle) ?? "outside";
  return {
    ...shape,
    frontMark: look(face, scale(inward, -1)),
    backMark: look(add(face, scale(inward, thickness)), inward),
  };
}

/** A point of the hole's frame in the plot's frame and z. */
export function holePoint(frame: HoleShape, p: Vec2, y: number): Vec3 {
  const plan = add(
    add([frame.origin[0], frame.origin[1]], scale(frame.x, p[0])),
    scale(frame.y, y),
  );
  return [plan[0], plan[1], frame.origin[2] + p[1]];
}

/** The profiles removed from the wall faces, with each face's direction around the wall. */
export function holeFaces(
  shape: HoleShape,
): { points: Vec3[]; along: Point }[] {
  const { front, back, depth, x } = shape;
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

/** Whether a placed opening lies on a straight stretch. */
export function onStraight(placed: Placed): boolean {
  return placed.stretch.edge.shape === "segment";
}
