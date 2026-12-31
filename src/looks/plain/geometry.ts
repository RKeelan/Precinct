/** Geometry shared by the plain look's kinds: faces, boxes, prisms, bands along paths, and polygons. */

import type {
  Context,
  MeshBuffer,
  MeshBuffers,
  PlacementBase,
  Rgb,
  Side,
  Vec2,
  Vec3,
} from "../../look.ts";
import { divide, fansOut, isLow } from "../../mesh/divide.ts";
import { cross, dot, newell, sub } from "../../mesh/vec3.ts";

/** Lengths closer than this, in metres, are taken as equal. */
export const tiny = 1e-6;

export const up: Vec3 = [0, 0, 1];
export const down: Vec3 = [0, 0, -1];

const white: Rgb = [1, 1, 1];

/** The item of `list` at `i`, counting round from the end for a negative `i` or past it. */
export function at<T>(list: readonly T[], i: number): T {
  const n = list.length;
  return list[((i % n) + n) % n] as T;
}

/** The dimension `name` of a placement. Throws when the placement does not have it. */
export function size(placement: PlacementBase, name: string): number {
  const value = placement.dimensions[name];
  if (value === undefined) {
    throw new Error(`${placement.kind} needs the dimension ${name}`);
  }
  return value;
}

/** The buffer of the material `name`. Throws when there is none. */
export function material(buffers: MeshBuffers, name: string): MeshBuffer {
  const buffer = buffers[name];
  if (buffer === undefined) {
    throw new Error(`there is no buffer for the material ${name}`);
  }
  return buffer;
}

export function unit2(v: Vec2): Vec2 {
  const length = Math.hypot(v[0], v[1]);
  return length > 0 ? [v[0] / length, v[1] / length] : [0, 0];
}

/** The unit normal to the left of a direction in plan. */
export function left(direction: Vec2): Vec2 {
  const [x, y] = unit2(direction);
  return [-y, x];
}

function cross2(a: Vec2, b: Vec2): number {
  return a[0] * b[1] - a[1] * b[0];
}

function sub2(a: Vec2, b: Vec2): Vec2 {
  return [a[0] - b[0], a[1] - b[1]];
}

export function plan(point: Vec3): Vec2 {
  return [point[0], point[1]];
}

/** Texture coordinates in metres, projected along the axis nearest the normal. */
function uv(point: Vec3, normal: Vec3): Vec2 {
  const [x, y, z] = point;
  const [ax, ay, az] = normal.map(Math.abs) as Vec3;
  if (az >= ax && az >= ay) return [x, y];
  return ax >= ay ? [y, z] : [x, z];
}

/** Takes a face, as its corners and the direction it faces, and appends it to a buffer. */
export type Sink = (points: Vec3[], facing: Vec3) => void;

/**
 * A sink that appends every face to `buffer`. Repeated corners, and corners on a straight line
 * between their neighbours, are dropped, a face with no area is skipped, and a face whose corners
 * do not lie in one plane is appended as triangles. Cutting a face can leave a strip, or a corner,
 * too narrow for the single precision of a model, which is left out.
 */
export function into(buffer: MeshBuffer): Sink {
  const append = (points: Vec3[], facing: Vec3) => {
    const area = newell(points);
    const length = Math.hypot(...area);
    if (!(length > tiny * tiny)) return;
    const normal = area.map((c) => c / length) as Vec3;
    if (fansOut(points, normal)) {
      buffer.poly(points, uv, white, facing);
      return;
    }
    for (const corners of divide(points, normal))
      if (!isLow(points, corners, normal))
        buffer.poly(
          corners.map((i) => points[i] as Vec3),
          uv,
          white,
          facing,
        );
  };
  return (points, facing) => {
    const distinct = points.filter(
      (p, i) => Math.hypot(...sub(p, at(points, i - 1))) > tiny,
    );
    const corners = distinct.filter((p, i) => {
      const a = sub(p, at(distinct, i - 1));
      const b = sub(at(distinct, i + 1), p);
      const sine = Math.hypot(...cross(a, b));
      return sine > tiny * Math.hypot(...a) * Math.hypot(...b) || dot(a, b) < 0;
    });
    if (corners.length < 3) return;
    const area = newell(corners);
    const length = Math.hypot(...area);
    if (!(length > tiny * tiny)) return;
    const normal = area.map((c) => c / length) as Vec3;
    const first = corners[0] as Vec3;
    if (corners.every((p) => Math.abs(dot(sub(p, first), normal)) < tiny)) {
      append(corners, facing);
      return;
    }
    for (let i = 1; i + 1 < corners.length; i++) {
      append([first, corners[i] as Vec3, corners[i + 1] as Vec3], facing);
    }
  };
}

/** The mark of a face that faces neither side of a kind that stands between two. */
export function either(ahead: Side, behind: Side | undefined): Side {
  return ahead === "outside" || behind === "outside" ? "outside" : "inside";
}

/**
 * A sink for a kind that stands between two sides. A face towards `along` goes to the buffers of
 * `ahead`, a face away from it to those of `behind`, or nowhere when there is no `behind`, and a
 * face square to it to the buffers `either` gives.
 */
export function sided(
  context: Context,
  name: string,
  along: Vec3,
  ahead: Side,
  behind: Side | undefined,
): Sink {
  const towards = into(material(context[ahead], name));
  const away = behind && into(material(context[behind], name));
  const square = into(material(context[either(ahead, behind)], name));
  return (points, facing) => {
    const d = dot(facing, along) / Math.hypot(...facing);
    if (d > tiny) towards(points, facing);
    else if (d < -tiny) away?.(points, facing);
    else square(points, facing);
  };
}

/** Twice the signed area of a polygon: positive when it runs anticlockwise. */
export function area2(polygon: readonly Vec2[]): number {
  let sum = 0;
  polygon.forEach((a, i) => {
    sum += cross2(a, at(polygon, i + 1));
  });
  return sum;
}

export function centroid(polygon: readonly Vec2[]): Vec2 {
  const a = area2(polygon);
  if (Math.abs(a) < tiny * tiny) {
    const n = polygon.length;
    return [
      polygon.reduce((s, p) => s + p[0], 0) / n,
      polygon.reduce((s, p) => s + p[1], 0) / n,
    ];
  }
  let x = 0;
  let y = 0;
  polygon.forEach((p, i) => {
    const q = at(polygon, i + 1);
    const c = cross2(p, q);
    x += (p[0] + q[0]) * c;
    y += (p[1] + q[1]) * c;
  });
  return [x / (3 * a), y / (3 * a)];
}

function distinct(polygon: readonly Vec2[]): Vec2[] {
  return polygon.filter(
    (p, i) => Math.hypot(...sub2(p, at(polygon, i - 1))) > tiny,
  );
}

function convex(polygon: readonly Vec2[]): boolean {
  const sign = Math.sign(area2(polygon));
  return polygon.every((p, i) => {
    const turn = cross2(
      sub2(p, at(polygon, i - 1)),
      sub2(at(polygon, i + 1), p),
    );
    return sign * turn >= -tiny * tiny;
  });
}

function inTriangle(p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean {
  return (
    cross2(sub2(b, a), sub2(p, a)) >= 0 &&
    cross2(sub2(c, b), sub2(p, b)) >= 0 &&
    cross2(sub2(a, c), sub2(p, c)) >= 0
  );
}

/** Divides a simple polygon into triangles by clipping ears, each as three indices into it. */
export function triangulate(
  polygon: readonly Vec2[],
): [number, number, number][] {
  const sign = area2(polygon) < 0 ? -1 : 1;
  const point = (i: number) => polygon[i] as Vec2;
  const rest = polygon.map((_, i) => i);
  const triangles: [number, number, number][] = [];
  while (rest.length > 3) {
    let clipped = false;
    for (let k = 0; k < rest.length && !clipped; k++) {
      const i = at(rest, k - 1);
      const j = rest[k] as number;
      const l = at(rest, k + 1);
      const [a, b, c] = sign > 0 ? [i, j, l] : [l, j, i];
      const turn = cross2(sub2(point(b), point(a)), sub2(point(c), point(b)));
      if (turn < -tiny * tiny) continue;
      const blocked =
        turn > tiny * tiny &&
        rest.some(
          (m) =>
            m !== i &&
            m !== j &&
            m !== l &&
            inTriangle(point(m), point(a), point(b), point(c)),
        );
      if (blocked) continue;
      if (turn > tiny * tiny) triangles.push([i, j, l]);
      rest.splice(k, 1);
      clipped = true;
    }
    if (!clipped) break;
  }
  if (rest.length === 3) triangles.push(rest as [number, number, number]);
  return triangles;
}

/**
 * Appends a plane polygon, given in two dimensions and lifted into place, as one face when it is
 * convex and as triangles when it is not.
 */
export function plane(
  sink: Sink,
  polygon: readonly Vec2[],
  lift: (p: Vec2) => Vec3,
  facing: Vec3,
): void {
  const points = distinct(polygon);
  if (points.length < 3) return;
  if (convex(points)) {
    sink(points.map(lift), facing);
    return;
  }
  for (const corners of triangulate(points)) {
    sink(
      corners.map((i) => lift(points[i] as Vec2)),
      facing,
    );
  }
}

/** Which faces of a prism to leave out. */
export interface Leave {
  start?: boolean;
  end?: boolean;
  /** Whether to leave out the side on the profile's edge from `a` to `b`. */
  side?: (a: Vec2, b: Vec2) => boolean;
}

/**
 * Appends a prism: a polygon `profile`, placed by `place` at each distance `e` along the
 * extrusion, from `e0` to `e1`. `place` is affine. The faces are its two ends and a side on each
 * edge of the profile.
 */
export function prism(
  sink: Sink,
  profile: readonly Vec2[],
  place: (p: Vec2, e: number) => Vec3,
  e0: number,
  e1: number,
  omit: Leave = {},
): void {
  const points = distinct(profile);
  if (points.length < 3 || e1 - e0 < tiny) return;
  const origin = points[0] as Vec2;
  const axis = sub(place(origin, 1), place(origin, 0));
  if (!omit.start) {
    plane(sink, points, (p) => place(p, e0), axis.map((c) => -c) as Vec3);
  }
  if (!omit.end) plane(sink, points, (p) => place(p, e1), axis);
  const sign = area2(points) < 0 ? -1 : 1;
  points.forEach((a, i) => {
    const b = at(points, i + 1);
    if (omit.side?.(a, b)) return;
    const outward: Vec2 = [
      a[0] + sign * (b[1] - a[1]),
      a[1] - sign * (b[0] - a[0]),
    ];
    sink(
      [place(a, e0), place(b, e0), place(b, e1), place(a, e1)],
      sub(place(outward, e0), place(a, e0)),
    );
  });
}

/** A face of a box: the axis it is square to, and its end of that axis. */
export type BoxFace = "-x" | "+x" | "-y" | "+y" | "-z" | "+z";

/** Places a point given in a frame of a kind's own into the placement's frame. */
export type Frame = (p: Vec3) => Vec3;

export const still: Frame = (p) => p;

/** A frame at `origin`, with its x axis along the direction `u` in plan. */
export function turned(origin: Vec3, u: Vec2): Frame {
  const [cos, sin] = unit2(u);
  return ([x, y, z]) => [
    origin[0] + cos * x - sin * y,
    origin[1] + sin * x + cos * y,
    origin[2] + z,
  ];
}

/** Appends a box between two corners in `frame`, leaving out the faces named in `omit`. */
export function box(
  sink: Sink,
  min: Vec3,
  max: Vec3,
  omit: readonly BoxFace[] = [],
  frame: Frame = still,
): void {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const face = (a: Vec2, b: Vec2): BoxFace => {
    if (a[1] === b[1]) return a[1] === y0 ? "-y" : "+y";
    return a[0] === x0 ? "-x" : "+x";
  };
  const rectangle: Vec2[] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  prism(sink, rectangle, (p, z) => frame([p[0], p[1], z]), z0, z1, {
    start: omit.includes("-z"),
    end: omit.includes("+z"),
    side: (a, b) => omit.includes(face(a, b)),
  });
}

/** A regular polygon of `sides` sides about the origin, with its corners at `radius`. */
export function regular(radius: number, sides: number): Vec2[] {
  return Array.from({ length: sides }, (_, i) => {
    const angle = (2 * Math.PI * i) / sides;
    return [radius * Math.cos(angle), radius * Math.sin(angle)];
  });
}

/** Where the faces of a band along a path go: its two sides, and every other face. */
export interface Route {
  lo: Sink;
  hi: Sink;
  rest: Sink;
}

export function all(sink: Sink): Route {
  return { lo: sink, hi: sink, rest: sink };
}

/** A path as its points, and whether it closes on itself: whether its last point is its first. */
export function loop<T extends Vec2 | Vec3>(
  points: readonly T[],
): { points: T[]; closed: boolean } {
  const first = points[0];
  const last = points[points.length - 1];
  const closed =
    points.length > 3 &&
    first !== undefined &&
    last !== undefined &&
    Math.hypot(first[0] - last[0], first[1] - last[1]) < tiny;
  return { points: closed ? points.slice(0, -1) : [...points], closed };
}

/**
 * Appends a band along a path in plan, between the offsets `lo` and `hi` to the left of the path,
 * and between the heights `bottom[i]` and `top[i]` at its point `i`. The band is mitred at each
 * turn. The side at `lo` goes to `route.lo`, the side at `hi` to `route.hi`, and the top, the
 * bottom and the ends to `route.rest`.
 */
export function band(
  route: Route,
  path: readonly Vec2[],
  lo: number,
  hi: number,
  bottom: readonly number[],
  top: readonly number[],
  options: { closed?: boolean; omit?: ("lo" | "hi" | "top" | "bottom")[] } = {},
): void {
  const { closed = false, omit = [] } = options;
  const n = path.length;
  if (n < 2) return;
  const normal = (i: number) => left(sub2(at(path, i + 1), at(path, i)));
  const mitres = path.map((_, i) =>
    mitre(
      closed || i > 0 ? normal(i - 1) : normal(i),
      closed || i < n - 1 ? normal(i) : normal(i - 1),
    ),
  );
  const corner = (i: number, offset: number, z: number): Vec3 => {
    const p = at(path, i);
    const m = at(mitres, i);
    return [p[0] + m[0] * offset, p[1] + m[1] * offset, z];
  };
  const zb = (i: number) => at(bottom, i);
  const zt = (i: number) => at(top, i);
  const segments = closed ? n : n - 1;
  for (let i = 0; i < segments; i++) {
    const j = i + 1;
    const [nx, ny] = normal(i);
    const side = (offset: number): Vec3[] => [
      corner(i, offset, zb(i)),
      corner(j, offset, zb(j)),
      corner(j, offset, zt(j)),
      corner(i, offset, zt(i)),
    ];
    if (!omit.includes("lo")) route.lo(side(lo), [-nx, -ny, 0]);
    if (!omit.includes("hi")) route.hi(side(hi), [nx, ny, 0]);
    const across = (z: (i: number) => number): Vec3[] => [
      corner(i, lo, z(i)),
      corner(i, hi, z(i)),
      corner(j, hi, z(j)),
      corner(j, lo, z(j)),
    ];
    if (!omit.includes("top")) route.rest(across(zt), up);
    if (!omit.includes("bottom")) route.rest(across(zb), down);
  }
  if (closed) return;
  const end = (i: number, direction: Vec2) =>
    route.rest(
      [
        corner(i, lo, zb(i)),
        corner(i, hi, zb(i)),
        corner(i, hi, zt(i)),
        corner(i, lo, zt(i)),
      ],
      [direction[0], direction[1], 0],
    );
  end(0, sub2(at(path, 0), at(path, 1)));
  end(n - 1, sub2(at(path, n - 1), at(path, n - 2)));
}

/**
 * How far a corner moves, for each unit that the lines either side of it move along their unit
 * normals `before` and `after`: along the line that bisects the corner, to where the two moved
 * lines cross. At a corner sharper than about 150° the move is limited to four units.
 */
export function mitre(before: Vec2, after: Vec2): Vec2 {
  const m = unit2([before[0] + after[0], before[1] + after[1]]);
  const k = Math.max(m[0] * after[0] + m[1] * after[1], 0.25);
  return [m[0] / k, m[1] / k];
}

/** A convex polygon, anticlockwise, with each edge moved inward by `d` and each corner mitred. */
export function inset(polygon: readonly Vec2[], d: number): Vec2[] {
  return polygon.map((p, i) => {
    // A jamb can end where it starts. Keep both vertices aligned with the outer
    // profile, but use the two nonzero edges at the corner for the mitre.
    const neighbour = (step: number) => {
      for (let k = 1; k < polygon.length; k++) {
        const q = at(polygon, i + k * step);
        if (Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-9) return q;
      }
      return p;
    };
    const m = mitre(left(sub2(p, neighbour(-1))), left(sub2(neighbour(1), p)));
    return [p[0] + m[0] * d, p[1] + m[1] * d];
  });
}

/** The part of a polygon on the side of the line `dot(p, normal) = value` that `normal` points to. */
export function clip(
  polygon: readonly Vec2[],
  normal: Vec2,
  value: number,
): Vec2[] {
  const distance = (p: Vec2) => p[0] * normal[0] + p[1] * normal[1] - value;
  const out: Vec2[] = [];
  polygon.forEach((a, i) => {
    const b = at(polygon, i + 1);
    const da = distance(a);
    const db = distance(b);
    if (da >= 0) out.push(a);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
      const t = da / (da - db);
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    }
  });
  return out;
}

/** A range of a coordinate, from `lo` to `hi`. */
export type Interval = [lo: number, hi: number];

/**
 * Where the line on which coordinate `axis` is `value` lies inside a simple polygon: the ranges of
 * the other coordinate, in order. The crossings of the line with the polygon's edges are sorted and
 * paired, each pair bounding one range.
 */
export function crossings(
  polygon: readonly Vec2[],
  axis: 0 | 1,
  value: number,
): Interval[] {
  const other = 1 - axis;
  const hits: number[] = [];
  polygon.forEach((a, i) => {
    const b = at(polygon, i + 1);
    const da = a[axis] - value;
    const db = b[axis] - value;
    if (da < 0 !== db < 0) {
      const ao = a[other] as number;
      hits.push(ao + (da / (da - db)) * ((b[other] as number) - ao));
    }
  });
  hits.sort((s, t) => s - t);
  const ranges: Interval[] = [];
  for (let i = 0; i + 1 < hits.length; i += 2) {
    ranges.push([hits[i] as number, hits[i + 1] as number]);
  }
  return ranges;
}

function overlap(xs: readonly Interval[], ys: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const [xl, xh] of xs) {
    for (const [yl, yh] of ys) {
      const lo = Math.max(xl, yl);
      const hi = Math.min(xh, yh);
      if (hi - lo > tiny) out.push([lo, hi]);
    }
  }
  return out;
}

/** A range a bar can take, and whether each of its ends meets the polygon face to face. */
export interface Fit {
  lo: number;
  hi: number;
  flushLo: boolean;
  flushHi: boolean;
}

/**
 * The ranges of the other coordinate that a strip from `a` to `b` in coordinate `axis` can take
 * inside a simple polygon, in order. The strip is tested just inside its two sides and at every
 * corner of the polygon between them. An end of a range is flush when it lies on the same edge,
 * square to the strip, at both sides, so that a bar there would meet that edge face to face.
 */
export function within(
  polygon: readonly Vec2[],
  axis: 0 | 1,
  a: number,
  b: number,
): Fit[] {
  const nudge = tiny / 10;
  const sides = [a + nudge, b - nudge].map((v) => crossings(polygon, axis, v));
  const corners = polygon
    .map((p) => p[axis])
    .filter((v) => v > a + nudge && v < b - nudge)
    .map((v) => crossings(polygon, axis, v));
  const ranges = [...sides, ...corners].reduce(overlap);
  const meets = (end: 0 | 1, value: number) =>
    sides.every((s) => s.some((r) => Math.abs(r[end] - value) < tiny));
  return ranges.map(([lo, hi]) => ({
    lo,
    hi,
    flushLo: meets(0, lo),
    flushHi: meets(1, hi),
  }));
}

/** Evenly spaced positions strictly between `lo` and `hi`, about `spacing` apart, and at least one. */
export function between(lo: number, hi: number, spacing: number): number[] {
  const count = Math.max(2, Math.round((hi - lo) / spacing));
  return Array.from(
    { length: count - 1 },
    (_, k) => lo + ((k + 1) * (hi - lo)) / count,
  );
}

/** The extent of a polygon in each coordinate. */
export function extent(polygon: readonly Vec2[]): { min: Vec2; max: Vec2 } {
  const xs = polygon.map((p) => p[0]);
  const ys = polygon.map((p) => p[1]);
  return {
    min: [Math.min(...xs), Math.min(...ys)],
    max: [Math.max(...xs), Math.max(...ys)],
  };
}

/**
 * Level bars across a simple polygon in plan, between the heights `z0` and `z1`, each `width`
 * wide. At a position `c` in coordinate `axis`, a bar runs along the other coordinate across each
 * range of the polygon there. A bar's end that meets the polygon's edge face to face is left out,
 * and so are the faces named in `omit`.
 */
export function rods(
  sink: Sink,
  polygon: readonly Vec2[],
  axis: 0 | 1,
  positions: readonly number[],
  width: number,
  z0: number,
  z1: number,
  omit: readonly BoxFace[] = [],
): void {
  const fits = positions.flatMap((c) =>
    within(polygon, axis, c - width / 2, c + width / 2).map((s) => ({ c, s })),
  );
  for (const { c, s } of fits) {
    const [lo, hi]: BoxFace[] = axis === 0 ? ["-y", "+y"] : ["-x", "+x"];
    const leave = [
      ...omit,
      ...(s.flushLo ? [lo as BoxFace] : []),
      ...(s.flushHi ? [hi as BoxFace] : []),
    ];
    if (axis === 0) {
      box(sink, [c - width / 2, s.lo, z0], [c + width / 2, s.hi, z1], leave);
    } else {
      box(sink, [s.lo, c - width / 2, z0], [s.hi, c + width / 2, z1], leave);
    }
  }
}

/**
 * A point inside an anticlockwise simple polygon from which the whole of every edge can be seen:
 * the centroid of the region inside the line of every edge. Nothing when that region has no area.
 */
export function viewpoint(polygon: readonly Vec2[]): Vec2 | undefined {
  const { min, max } = extent(polygon);
  let region: Vec2[] = [
    [min[0], min[1]],
    [max[0], min[1]],
    [max[0], max[1]],
    [min[0], max[1]],
  ];
  polygon.forEach((a, i) => {
    const normal = left(sub2(at(polygon, i + 1), a));
    region = clip(region, normal, normal[0] * a[0] + normal[1] * a[1]);
  });
  return region.length > 2 && area2(region) > tiny
    ? centroid(region)
    : undefined;
}

/** A simple polygon as convex pieces: itself when it is convex, and otherwise its triangles. */
export function pieces(polygon: readonly Vec2[]): Vec2[][] {
  const points = distinct(polygon);
  if (convex(points)) return [points];
  return triangulate(points).map((t) => t.map((i) => points[i] as Vec2));
}
