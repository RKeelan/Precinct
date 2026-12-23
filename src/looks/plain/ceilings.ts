import { copyPlacement } from "./placement.ts";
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
  type Fit,
  into,
  material,
  plane,
  pieces,
  type BoxFace,
  box,
  type Sink,
  tiny,
  viewpoint,
  within,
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

/** A groin or rib vault rises from each corner to the boss and to the middle
 * of each side. This leaves the arch over a neighbouring arcade clear. */
function arched(p: VaultPlacement, sink: Sink, count: number): Underside {
  const rim: Vec3[] = [];
  for (const { polygon, centre } of fans(p.compartments ?? [p.outline])) {
    const length = polygon.map(([x, y], i) => {
      const b = at(polygon, i + 1);
      return Math.hypot(b[0] - x, b[1] - y);
    });
    const split =
      p.variant === "sexpartite" && polygon.length === 4
        ? at(length, 0) > at(length, 1)
          ? 0
          : 1
        : -1;
    const feet = polygon.flatMap((a, i) => {
      const b = at(polygon, i + 1);
      const middle: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      return i % 2 === split ? [a, middle] : [a];
    });
    feet.forEach((a, i) => {
      const b = at(feet, i + 1);
      const middle: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      for (const foot of [a, b]) {
        let outer: Vec3 = [...foot, p.springing],
          inner = outer;
        rim.push(outer);
        for (let k = 1; k <= count; k++) {
          const angle = (k * Math.PI) / (2 * count);
          const t = k === count ? 1 : 1 - Math.cos(angle);
          const z = p.springing + (p.top - p.springing) * Math.sin(angle);
          const towards = (end: Vec2): Vec3 => [
            foot[0] + t * (end[0] - foot[0]),
            foot[1] + t * (end[1] - foot[1]),
            z,
          ];
          const next = towards(middle),
            rib = towards(centre);
          sink([outer, next, rib, inner], down);
          rim.push(next);
          outer = next;
          inner = rib;
        }
      }
    });
  }
  return (edge) => {
    const a = at(p.outline, edge),
      b = at(p.outline, edge + 1);
    const dx = b[0] - a[0],
      dy = b[1] - a[1];
    const along = ([x, y]: Vec3) =>
      ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy);
    return rim
      .filter(
        (q) =>
          Math.abs(inside([q[0], q[1]], a, b)) < tiny &&
          along(q) >= -tiny &&
          along(q) <= 1 + tiny,
      )
      .sort((u, v) => along(u) - along(v))
      .filter(
        (q, i, points) => i === 0 || along(q) - along(at(points, i - 1)) > tiny,
      );
  };
}

/**
 * A half-dome or dome vault, as rings round a centre over the whole space. A half-dome rises to
 * the middle of its open side where that point sees the whole of every other edge, and a dome
 * stops short of its oculus.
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
    : fans([outline]);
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
  // The shell cuts an arch as two chords in a middle-distance exterior. Match it.
  const quarter = context.lod === "reduced" && context.exterior ? 1 : count / 2;
  const underside =
    p.kind === "barrel"
      ? barrel(p, sink, count)
      : p.kind === "groin" || p.kind === "rib"
        ? arched(p, sink, quarter)
        : domed(p, sink, count);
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

/** A rectangle in plan, from its least corner to its greatest. */
interface Rect {
  min: Vec2;
  max: Vec2;
}

/** Whether two rectangles overlap once each is grown by `gap` all round. */
function near(a: Rect, b: Rect, gap: number): boolean {
  return ([0, 1] as const).every(
    (k) =>
      (a.min[k] as number) < (b.max[k] as number) + 2 * gap - tiny &&
      (b.min[k] as number) < (a.max[k] as number) + 2 * gap - tiny,
  );
}

/** The least rectangle that holds both `a` and `b`. */
function union(a: Rect, b: Rect): Rect {
  return {
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1])],
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1])],
  };
}

/** The rectangles, with any two that lie within `gap` of each other made one, until none do. */
function merged(rects: Rect[], gap: number): Rect[] {
  const out = [...rects];
  for (let i = 0; i < out.length; i++) {
    for (let j = i + 1; j < out.length; j++) {
      if (!near(out[i] as Rect, out[j] as Rect, gap)) continue;
      out[i] = union(out[i] as Rect, out[j] as Rect);
      out.splice(j, 1);
      j = i;
    }
  }
  return out;
}

/** A bar from `a` to `b` across the beams, and from `lo` to `hi` along them. */
interface Bar {
  a: number;
  b: number;
  lo: number;
  hi: number;
  /** Its faces against the wall, which are left out. */
  omit: BoxFace[];
}

/**
 * For `flat.beamed`, beams across the shorter direction of the space, under the ceiling, framed
 * round the holes. The framing treats as one opening the rectangle round any holes that lie
 * within a beam's width of each other, or whose framing would otherwise meet, grown where need be
 * to the end of a wall that would otherwise bear only part of a trimmer. A beam that meets
 * an opening stops at its edge, leaving out any piece shorter than its width, and a trimmer
 * across each side of the opening that beams stop at carries them, one for each part of the space
 * across that side. A trimmer runs on from the beams it carries to the nearest beam either side
 * that passes it whole, or else to the wall.
 */
function beams(
  p: FlatCeilingPlacement,
  context: Context,
  buffers: MeshBuffers,
): void {
  if (context.lod === "reduced" || p.variant !== "beamed") return;
  const { min, max } = extent(p.outline);
  const axis = max[0] - min[0] >= max[1] - min[1] ? 0 : 1;
  const sink = into(material(buffers, "timber"));
  const [z0, z1] = [p.top - 0.25, p.top];
  let openings = merged(p.holes.map(extent), width / 2);
  for (;;) {
    const framing = frame(p.outline, axis, openings);
    if ("bars" in framing) {
      for (const { a, b, lo, hi, omit } of framing.bars) {
        const leave: BoxFace[] = ["+z", ...omit];
        if (axis === 0) box(sink, [a, lo, z0], [b, hi, z1], leave);
        else box(sink, [lo, a, z0], [hi, b, z1], leave);
      }
      return;
    }
    const { drop, add } = framing.redo;
    openings = merged(
      [...openings.filter((_, k) => !drop.includes(k)), add],
      width / 2,
    );
  }
}

/** The width of a beam or trimmer. */
const width = 0.2;

/**
 * The beams and trimmers of a beamed ceiling over `outline`, round `openings`, with the beams
 * lying along the coordinate other than `axis`; or else the openings to put in place of others
 * and frame again: an opening grown to a corner its trimmer would end at with too little bearing,
 * or two openings whose framing would meet made one.
 */
function frame(
  outline: readonly Vec2[],
  axis: 0 | 1,
  openings: readonly Rect[],
): { bars: Bar[] } | { redo: { drop: number[]; add: Rect } } {
  const other = (1 - axis) as 0 | 1;
  const { min, max } = extent(outline);
  const [loFace, hiFace]: BoxFace[] = axis === 0 ? ["-y", "+y"] : ["-x", "+x"];
  const [startFace, endFace]: BoxFace[] =
    axis === 0 ? ["-x", "+x"] : ["-y", "+y"];
  const low = (r: Rect, k: 0 | 1) => r.min[k] as number;
  const high = (r: Rect, k: 0 | 1) => r.max[k] as number;
  const bars: Bar[] = [];
  /** For each opening, the centres of the beams that stop at its low and its high side. */
  const cut = openings.map((): [number[], number[]] => [[], []]);
  for (const c of between(min[axis], max[axis], 1.5)) {
    const [a, b] = [c - width / 2, c + width / 2];
    for (const fit of within(outline, axis, a, b)) {
      let runs: Fit[] = [fit];
      openings.forEach((o, i) => {
        if (high(o, axis) <= a + tiny || low(o, axis) >= b - tiny) return;
        runs = runs.flatMap((run) => {
          if (high(o, other) <= run.lo + tiny) return [run];
          if (low(o, other) >= run.hi - tiny) return [run];
          const kept: Fit[] = [];
          if (low(o, other) - run.lo >= width - tiny) {
            kept.push({ ...run, hi: low(o, other), flushHi: false });
            cut[i]?.[0].push(c);
          }
          if (run.hi - high(o, other) >= width - tiny) {
            kept.push({ ...run, lo: high(o, other), flushLo: false });
            cut[i]?.[1].push(c);
          }
          return kept;
        });
      });
      for (const run of runs) {
        bars.push({
          a,
          b,
          lo: run.lo,
          hi: run.hi,
          omit: [
            ...(run.flushLo ? [loFace as BoxFace] : []),
            ...(run.flushHi ? [hiFace as BoxFace] : []),
          ],
        });
      }
    }
  }
  const beamBars = [...bars];
  for (const [i, o] of openings.entries()) {
    for (const side of [0, 1] as const) {
      const centres = cut[i]?.[side] ?? [];
      const edge = side === 0 ? low(o, other) : high(o, other);
      const [lo, hi] = side === 0 ? [edge - width, edge] : [edge, edge + width];
      for (const fit of within(outline, other, lo, hi)) {
        const carried = centres.filter((c) => fit.lo < c && c < fit.hi);
        if (carried.length === 0) continue;
        const [first, last] = [Math.min(...carried), Math.max(...carried)];
        let [start, end] = [fit.lo, fit.hi];
        let [flushStart, flushEnd] = [fit.flushLo, fit.flushHi];
        for (const beam of beamBars) {
          if (beam.lo > lo + tiny || beam.hi < hi - tiny) continue;
          const c = (beam.a + beam.b) / 2;
          if (c < first && c > start) [start, flushStart] = [c, false];
          if (c > last && c < end) [end, flushEnd] = [c, false];
        }
        // A wall that ends within the trimmer's width would bear only part of it. The opening
        // grows to the wall's end, so that its trimmer lies wholly to one side.
        const corner = outline.find(
          (v) =>
            (v[other] as number) > lo + tiny &&
            (v[other] as number) < hi - tiny &&
            (v[axis] as number) > start - tiny &&
            (v[axis] as number) < end + tiny,
        );
        if (corner !== undefined) {
          const add: Rect = { min: [...o.min], max: [...o.max] };
          if (side === 0) add.min[other] = corner[other] as number;
          else add.max[other] = corner[other] as number;
          return { redo: { drop: [i], add } };
        }
        const trimmer: Rect = { min: [0, 0], max: [0, 0] };
        trimmer.min[axis] = start;
        trimmer.max[axis] = end;
        trimmer.min[other] = lo;
        trimmer.max[other] = hi;
        const j = openings.findIndex(
          (q, k) => k !== i && near(q, trimmer, width / 2),
        );
        if (j >= 0) {
          const add = union(o, openings[j] as Rect);
          return { redo: { drop: [i, j], add } };
        }
        bars.push({
          a: start,
          b: end,
          lo,
          hi,
          omit: [
            ...(flushStart ? [startFace as BoxFace] : []),
            ...(flushEnd ? [endFace as BoxFace] : []),
          ],
        });
      }
    }
  }
  return { bars };
}

export const ceiling: Kind<FlatCeilingPlacement | VaultPlacement> = {
  make(input, context, buffers) {
    const p = copyPlacement(input);
    if (p.kind === "flat") beams(p, context, buffers);
    else vault(p, context, buffers);
  },
};
