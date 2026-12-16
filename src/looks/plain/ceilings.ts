/** The plain look's ceiling kinds: faceted vaults, and beams under a flat ceiling. */

import type {
  Context,
  FlatCeilingPlacement,
  Kind,
  MeshBuffers,
  Vec2,
  Vec3,
  VaultPlacement,
} from "../../look.ts";
import {
  at,
  between,
  centroid,
  clip,
  down,
  extent,
  into,
  material,
  plane,
  pieces,
  rods,
  type Sink,
  tiny,
  viewpoint,
} from "./geometry.ts";

/** The underside of a vault along the outline's edge `edge`, from its start to its end. */
type Underside = (edge: number) => Vec3[];

/** Heights at a list of levels, and the height between them by straight interpolation. */
function interpolate(levels: number[], heights: number[]) {
  return (value: number): number => {
    const last = levels.length - 1;
    let k = 0;
    while (k < last - 1 && value > (levels[k + 1] as number)) k++;
    const a = levels[k] as number;
    const b = levels[k + 1] as number;
    const t = b > a ? (value - a) / (b - a) : 0;
    const ha = heights[k] as number;
    return ha + Math.min(Math.max(t, 0), 1) * ((heights[k + 1] as number) - ha);
  };
}

/** Points along the edge from `a` to `b` at the parameters `ts`, each with its height. */
function along(a: Vec2, b: Vec2, ts: number[], height: (q: Vec2) => number) {
  return [...new Set([0, 1, ...ts.filter((t) => t > tiny && t < 1 - tiny)])]
    .sort((s, t) => s - t)
    .map((t): Vec3 => {
      const q: Vec2 = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
      return [q[0], q[1], height(q)];
    });
}

/**
 * A barrel vault: bands along the axis, each a plane, whose edges follow a semicircle across the
 * space.
 */
function barrel(p: VaultPlacement, sink: Sink, count: number): Underside {
  const angle = ((p.axis ?? 0) * Math.PI) / 180;
  const normal: Vec2 = [-Math.sin(angle), Math.cos(angle)];
  const across = (q: Vec2) => q[0] * normal[0] + q[1] * normal[1];
  const values = p.outline.map(across);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const levels = Array.from(
    { length: count + 1 },
    (_, k) => lo + (k * (hi - lo)) / count,
  );
  const rise = p.top - p.springing;
  const heights = levels.map((level) => {
    const d = (2 * (level - lo)) / (hi - lo) - 1;
    return p.springing + rise * Math.sqrt(Math.max(0, 1 - d * d));
  });
  const height = interpolate(levels, heights);
  const lift = (q: Vec2): Vec3 => [q[0], q[1], height(across(q))];
  for (const piece of pieces(p.outline)) {
    for (let k = 0; k < count; k++) {
      const strip = clip(
        clip(piece, normal, levels[k] as number),
        [-normal[0], -normal[1]],
        -(levels[k + 1] as number),
      );
      plane(sink, strip, lift, down);
    }
  }
  return (edge) => {
    const a = at(p.outline, edge);
    const b = at(p.outline, edge + 1);
    const va = across(a);
    const vb = across(b);
    const ts =
      Math.abs(vb - va) > tiny
        ? levels.map((level) => (level - va) / (vb - va))
        : [];
    return along(a, b, ts, (q) => height(across(q)));
  };
}

/**
 * A vault made as rings round a centre: each edge of the polygon rises to the centre in bands,
 * each a plane, whose heights follow a quarter circle. A level below 1 at the end leaves an
 * opening round the centre, lined up to `top`.
 */
function fan(
  sink: Sink,
  polygon: Vec2[],
  centre: Vec2,
  skip: Set<number>,
  levels: number[],
  height: (s: number) => number,
  top: number,
): void {
  const last = levels[levels.length - 1] as number;
  polygon.forEach((a, i) => {
    if (skip.has(i)) return;
    const b = at(polygon, i + 1);
    const ring = (q: Vec2, s: number): Vec3 => [
      q[0] + s * (centre[0] - q[0]),
      q[1] + s * (centre[1] - q[1]),
      height(s),
    ];
    for (let k = 0; k + 1 < levels.length; k++) {
      const s0 = levels[k] as number;
      const s1 = levels[k + 1] as number;
      sink([ring(a, s0), ring(b, s0), ring(b, s1), ring(a, s1)], down);
    }
    if (last < 1 - tiny) {
      const p = ring(a, last);
      const q = ring(b, last);
      sink(
        [p, q, [q[0], q[1], top], [p[0], p[1], top]],
        [centre[0] - (p[0] + q[0]) / 2, centre[1] - (p[1] + q[1]) / 2, 0],
      );
    }
  });
}

/** The distance of `q` inside the line through the edge from `a` to `b`. */
function inside(q: Vec2, a: Vec2, b: Vec2): number {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return (
    ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / length
  );
}

/** A polygon a vault rises over, the centre it rises to, and the edges it leaves open. */
interface Fan {
  polygon: Vec2[];
  centre: Vec2;
  skip: Set<number>;
}

/**
 * The fans of a vault over polygons: each polygon rises to a point that sees the whole of every
 * edge, or, where it has none, each of its convex pieces rises to its own centroid.
 */
function fans(polygons: Vec2[][]): Fan[] {
  return polygons.flatMap((polygon) => {
    const centre = viewpoint(polygon);
    if (centre) return [{ polygon, centre, skip: new Set<number>() }];
    return pieces(polygon).map((piece) => ({
      polygon: piece,
      centre: centroid(piece),
      skip: new Set<number>(),
    }));
  });
}

/**
 * A groin, rib, half-dome or dome vault, as rings round a centre: over each compartment, or over
 * the whole space. A half-dome rises to the middle of its open side where that point sees the
 * whole of every other edge, and a dome stops short of its oculus.
 */
function domed(p: VaultPlacement, sink: Sink, count: number): Underside {
  const { outline, springing, top } = p;
  const skip = new Set(p.kind === "half-dome" ? (p.openSide ?? []) : []);
  const first = [...skip].find(
    (e) => !skip.has((e - 1 + outline.length) % outline.length),
  );
  const last = [...skip].find((e) => !skip.has((e + 1) % outline.length));
  const ends =
    first !== undefined && last !== undefined
      ? { start: at(outline, first), end: at(outline, last + 1) }
      : undefined;
  const middle = (c: { start: Vec2; end: Vec2 }): Vec2 => [
    (c.start[0] + c.end[0]) / 2,
    (c.start[1] + c.end[1]) / 2,
  ];
  const sees = (c: { start: Vec2; end: Vec2 }) =>
    outline.every(
      (a, i) => skip.has(i) || inside(middle(c), a, at(outline, i + 1)) > tiny,
    );
  const chord = ends && sees(ends) ? ends : undefined;
  const parts: Fan[] = chord
    ? [{ polygon: outline, centre: middle(chord), skip }]
    : fans(
        p.compartments && (p.kind === "groin" || p.kind === "rib")
          ? p.compartments
          : [outline],
      );
  let reach = 1;
  const only = parts.length === 1 ? parts[0] : undefined;
  if (p.oculus && p.kind === "dome" && only) {
    only.polygon.forEach((a, i) => {
      const b = at(only.polygon, i + 1);
      for (const q of p.oculus ?? []) {
        reach = Math.min(reach, inside(q, a, b) / inside(only.centre, a, b));
      }
    });
    reach = Math.min(Math.max(reach, 0.05), 1);
  }
  const levels = Array.from(
    { length: count + 1 },
    (_, k) => (reach * k) / count,
  );
  const height = interpolate(
    levels,
    levels.map(
      (s) => springing + (top - springing) * Math.sin((s * Math.PI) / 2),
    ),
  );
  for (const { polygon, centre, skip: open } of parts) {
    fan(sink, polygon, centre, open, levels, height, top);
  }
  return (edge) => {
    const a = at(outline, edge);
    const b = at(outline, edge + 1);
    if (!chord || !skip.has(edge)) return along(a, b, [], () => springing);
    const centre = middle(chord);
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) ** 2;
    const param = (q: Vec2) =>
      ((q[0] - a[0]) * (b[0] - a[0]) + (q[1] - a[1]) * (b[1] - a[1])) / length;
    const marks = [centre];
    for (const s of levels) {
      for (const end of [chord.start, chord.end]) {
        marks.push([
          end[0] + s * (centre[0] - end[0]),
          end[1] + s * (centre[1] - end[1]),
        ]);
      }
    }
    return along(a, b, marks.map(param), (q) => {
      const towards =
        (q[0] - centre[0]) * (chord.start[0] - centre[0]) +
          (q[1] - centre[1]) * (chord.start[1] - centre[1]) >
        0
          ? chord.start
          : chord.end;
      const radius = Math.hypot(towards[0] - centre[0], towards[1] - centre[1]);
      return height(
        1 - Math.hypot(q[0] - centre[0], q[1] - centre[1]) / radius,
      );
    });
  };
}

function vault(
  p: VaultPlacement,
  context: Context,
  buffers: MeshBuffers,
): void {
  const sink = into(material(buffers, "plaster"));
  const count = context.lod === "full" ? 8 : 4;
  const underside =
    p.kind === "barrel" ? barrel(p, sink, count) : domed(p, sink, count);
  for (const { edge, side } of p.open) {
    const a = at(p.outline, edge);
    const b = at(p.outline, edge + 1);
    const outward: Vec3 = [b[1] - a[1], a[0] - b[0], 0];
    const face = into(material(context[side], "masonry"));
    const points = underside(edge);
    for (let k = 0; k + 1 < points.length; k++) {
      const q = points[k] as Vec3;
      const r = points[k + 1] as Vec3;
      face([q, r, [r[0], r[1], p.top], [q[0], q[1], p.top]], outward);
    }
  }
}

/** For `flat.beamed`, beams across the shorter direction of the space, under the ceiling. */
function beams(
  p: FlatCeilingPlacement,
  context: Context,
  buffers: MeshBuffers,
): void {
  if (context.lod === "reduced" || p.variant !== "beamed") return;
  const { min, max } = extent(p.outline);
  const axis = max[0] - min[0] >= max[1] - min[1] ? 0 : 1;
  const positions = between(min[axis], max[axis], 1.5);
  const sink = into(material(buffers, "timber"));
  rods(sink, p.outline, axis, positions, 0.2, p.top - 0.25, p.top, ["+z"]);
}

export const ceiling: Kind<FlatCeilingPlacement | VaultPlacement> = {
  make(p, context, buffers) {
    if (p.kind === "flat") beams(p, context, buffers);
    else vault(p, context, buffers);
  },
};
