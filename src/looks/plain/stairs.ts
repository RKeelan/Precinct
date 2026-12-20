import { copyPlacement } from "./placement.ts";
/** The plain look's stair kinds: flights of steps, ladders, and newel stairs. */

import type {
  Context,
  FlightPlacement,
  Kind,
  MeshBuffers,
  NewelPlacement,
  Vec2,
  Vec3,
} from "../../look.ts";
import {
  type BoxFace,
  box,
  down,
  into,
  material,
  prism,
  regular,
  type Sink,
  size,
  tiny,
  turned,
  unit2,
  up,
} from "./geometry.ts";

/** The usual rise of one step. */
const riser = 0.18;

/** The least thickness of a flight beneath its steps, square to its pitch: its waist. */
const waist = 0.15;

/**
 * How far below the line through the roots of its steps a flight's soffit lies, for a flight that
 * rises `rise` over `run`: its waist, measured square to its pitch.
 */
function soffitDepth(run: number, rise: number): number {
  return (waist * Math.hypot(run, rise)) / run;
}

/**
 * The side profile of one flight, in distance along it and height: steps from `za` at `s0` to `zb`
 * at `s1` at full detail, or a slope at reduced, over a soffit `depth` below the line through the
 * roots of the steps, which stands on `floor` where it would reach below it.
 */
function profile(
  s0: number,
  s1: number,
  za: number,
  zb: number,
  floor: number,
  depth: number,
  steps: boolean,
  solid: boolean,
): Vec2[] {
  const soffit = (s: number) => za - depth + ((zb - za) * (s - s0)) / (s1 - s0);
  const points: Vec2[] = [];
  if (solid) points.push([s1, floor]);
  else {
    points.push([s0, Math.max(floor, soffit(s0))]);
    if (soffit(s0) < floor && soffit(s1) > floor) {
      points.push([s0 + ((floor - soffit(s0)) * (s1 - s0)) / (zb - za), floor]);
    }
    points.push([s1, Math.max(floor, soffit(s1))]);
  }
  const count = steps ? Math.max(1, Math.round(Math.abs(zb - za) / riser)) : 1;
  for (let k = count; k >= 1; k--) {
    const tread = za + ((zb - za) * k) / count;
    points.push([s0 + ((s1 - s0) * k) / count, tread]);
    if (steps) points.push([s0 + ((s1 - s0) * (k - 1)) / count, tread]);
  }
  points.push([s0, za]);
  return points;
}

/**
 * A flight: each segment of the path a run of steps, or a slope at reduced detail, and each turn
 * a level landing, the square of the stair's width. A straight stone flight rests on solid fill.
 * Other flights have a soffit beneath the steps, at the depth
 * the steepest flight needs for its waist below the roots of its steps, and each landing is a
 * slab of that depth, so the space beneath the stair is open; where the soffit would reach below
 * the stair's foot, the stair stands on the foot's floor instead.
 */
function flight(
  p: FlightPlacement,
  context: Context,
  buffers: MeshBuffers,
): void {
  const sink = into(
    material(buffers, p.variant === "timber" ? "timber" : "dressed-stone"),
  );
  const width = size(p, "width");
  const { path } = p;
  const floor = Math.min(...path.map((q) => q[2]));
  const last = path.length - 1;
  const direction = (i: number): Vec2 => {
    const a = path[i] as Vec3;
    const b = path[i + 1] as Vec3;
    return unit2([b[0] - a[0], b[1] - a[1]]);
  };
  const w = width / 2;
  const turns = path.map((_, i) =>
    i > 0 && i < last ? landing(direction(i - 1), direction(i), w) : undefined,
  );
  // One depth for every flight and landing, so that each meets the next face to face.
  const depth = Math.max(
    ...path.slice(0, last).map((a, i) => {
      const b = path[i + 1] as Vec3;
      const run = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return run < tiny ? waist : soffitDepth(run, Math.abs(b[2] - a[2]));
    }),
  );
  for (let i = 0; i < last; i++) {
    const a = path[i] as Vec3;
    const b = path[i + 1] as Vec3;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const from = turns[i];
    const s0 = from ? from.start : 0;
    const s1 = i < last - 1 ? length - w : length;
    if (s1 - s0 < tiny) continue;
    const frame = turned([a[0], a[1], 0], direction(i));
    const solid = p.variant === "stone" && last === 1;
    const steps = profile(
      s0,
      s1,
      a[2],
      b[2],
      floor,
      depth,
      context.lod === "full",
      solid,
    );
    prism(sink, steps, (q, e) => frame([q[0], e, q[1]]), -w, w, {
      side: (q, r) =>
        (solid && q[1] === floor && r[1] === floor) ||
        (from?.exit !== undefined &&
          q[0] === s0 &&
          r[0] === s0 &&
          Math.max(q[1], r[1]) <= a[2]) ||
        (i < last - 1 && q[0] === s1 && r[0] === s1),
    });
  }
  turns.forEach((turn, i) => {
    if (!turn) return;
    const point = path[i] as Vec3;
    box(
      sink,
      [-w, -w, Math.max(floor, point[2] - depth)],
      [w, w, point[2]],
      ["-x", ...(turn.exit ? [turn.exit] : [])],
      turned([point[0], point[1], 0], direction(i - 1)),
    );
  });
}

/**
 * The landing at a turn from the direction `before` to `after`: a square `2 * w` wide, along
 * `before`, which the flight before it meets at its back face. At a square turn the flight after
 * it starts from the face it leaves by, `exit`, and the two leave out the faces they share. At any
 * other turn the flight after it starts as far along as it can with its whole start inside the
 * landing, so that the two overlap and leave no gap.
 */
function landing(
  before: Vec2,
  after: Vec2,
  w: number,
): { start: number; exit?: BoxFace } {
  const ahead = before[0] * after[0] + before[1] * after[1];
  const aside = before[0] * after[1] - before[1] * after[0];
  if (Math.abs(ahead) > 1 - tiny || Math.abs(aside) > 1 - tiny) {
    const exit: BoxFace =
      Math.abs(ahead) > Math.abs(aside)
        ? ahead > 0
          ? "+x"
          : "-x"
        : aside > 0
          ? "+y"
          : "-y";
    return { start: w, exit };
  }
  let start = Number.POSITIVE_INFINITY;
  for (const e of [-w, w]) {
    for (const [k, m] of [
      [ahead, -e * aside],
      [aside, e * ahead],
    ] as const) {
      if (k > tiny) start = Math.min(start, (w - m) / k);
      if (k < -tiny) start = Math.min(start, (-w - m) / k);
    }
  }
  return { start: Math.max(start, 0) };
}

/** A ladder: two rails leaning from the foot of its path to its head, and rungs between them. */
function ladder(
  p: FlightPlacement,
  context: Context,
  buffers: MeshBuffers,
): void {
  const sink = into(material(buffers, "timber"));
  const width = size(p, "width");
  const foot = p.path[0] as Vec3;
  const head = p.path[p.path.length - 1] as Vec3;
  const length = Math.hypot(head[0] - foot[0], head[1] - foot[1]);
  const frame = turned(
    [foot[0], foot[1], 0],
    [head[0] - foot[0], head[1] - foot[1]],
  );
  const rail = Math.min(0.06, length / 4);
  const thick = Math.min(0.05, width / 4);
  const place = (q: Vec2, e: number) => frame([q[0], e, q[1]]);
  const level = (q: Vec2, r: Vec2) => q[1] === r[1];
  const side: Vec2[] = [
    [0, foot[2]],
    [rail, foot[2]],
    [length, head[2]],
    [length - rail, head[2]],
  ];
  prism(sink, side, place, -width / 2, -width / 2 + thick, { side: level });
  prism(sink, side, place, width / 2 - thick, width / 2, { side: level });
  if (context.lod === "reduced") return;
  const rise = head[2] - foot[2];
  const count = Math.floor(rise / 0.3);
  for (let k = 1; k < count; k++) {
    const t = k / count;
    const z = foot[2] + t * rise;
    const s = rail / 2 + t * (length - rail);
    box(
      sink,
      [s - 0.02, -width / 2 + thick, z - 0.02],
      [s + 0.02, width / 2 - thick, z + 0.02],
      [],
      frame,
    );
  }
}

/**
 * One winder of a newel stair: a slab between the radii `inner` and `outer` and the angles `a` and
 * `b`, in radians, with its top at `ta` along the edge at `a` and `tb` along the edge at `b`, and
 * 0.2 m thick. `turn` is 1 when the stair climbs anticlockwise and −1 when it climbs clockwise.
 */
function winder(
  sink: Sink,
  inner: number,
  outer: number,
  a: number,
  b: number,
  ta: number,
  tb: number,
  turn: number,
  ends: { front: boolean; back: boolean },
): void {
  const point = (r: number, angle: number, z: number): Vec3 => [
    r * Math.cos(angle),
    r * Math.sin(angle),
    z,
  ];
  const ba = Math.max(ta - 0.2, 0);
  const bb = Math.max(tb - 0.2, 0);
  sink(
    [
      point(inner, a, ta),
      point(outer, a, ta),
      point(outer, b, tb),
      point(inner, b, tb),
    ],
    up,
  );
  if (ba > 0 || bb > 0) {
    sink(
      [
        point(inner, a, ba),
        point(outer, a, ba),
        point(outer, b, bb),
        point(inner, b, bb),
      ],
      down,
    );
  }
  const mid = (a + b) / 2;
  for (const [r, sign] of [
    [outer, 1],
    [inner, -1],
  ] as const) {
    sink(
      [point(r, a, ba), point(r, b, bb), point(r, b, tb), point(r, a, ta)],
      [sign * Math.cos(mid), sign * Math.sin(mid), 0],
    );
  }
  const radial = (angle: number, bottom: number, top: number, sign: number) =>
    sink(
      [
        point(inner, angle, bottom),
        point(outer, angle, bottom),
        point(outer, angle, top),
        point(inner, angle, top),
      ],
      [-sign * turn * Math.sin(angle), sign * turn * Math.cos(angle), 0],
    );
  if (ends.front) radial(a, ba, ta, -1);
  if (ends.back) radial(b, bb, tb, 1);
}

/**
 * A newel stair: a centre post, and winders from each stop to the next, through the angle the
 * stop gives. At full detail each winder is one of the stop's steps; at reduced the winders slope.
 */
function newel(
  p: NewelPlacement,
  context: Context,
  buffers: MeshBuffers,
): void {
  const sink = into(material(buffers, "dressed-stone"));
  const full = context.lod === "full";
  const sides = full ? 16 : 6;
  const outer = size(p, "diameter") / 2 - 0.01;
  const post = Math.max(0.08, outer * 0.12);
  const highest = Math.max(...p.stops.map((s) => s.height));
  prism(sink, regular(post, sides), (q, z) => [q[0], q[1], z], 0, highest, {
    start: true,
  });
  const inner = post * Math.cos(Math.PI / sides) - 0.005;
  const turn = p.clockwise ? -1 : 1;
  for (let k = 0; k + 1 < p.stops.length; k++) {
    const from = p.stops[k] as NewelPlacement["stops"][number];
    const to = p.stops[k + 1] as NewelPlacement["stops"][number];
    const rise = to.height - from.height;
    const { sweep } = to;
    const count = full ? to.steps : Math.max(1, Math.ceil(sweep / 45));
    const angle = (j: number) =>
      ((from.direction + (turn * sweep * j) / count) * Math.PI) / 180;
    const height = (j: number) => from.height + (rise * j) / count;
    for (let j = 0; j < count; j++) {
      const ta = full ? height(j + 1) : height(j);
      winder(
        sink,
        inner,
        outer,
        angle(j),
        angle(j + 1),
        ta,
        height(j + 1),
        turn,
        {
          front: full || j === 0,
          back: full || j === count - 1,
        },
      );
    }
  }
}

export const stair: Kind<FlightPlacement | NewelPlacement> = {
  make(input, context, buffers) {
    const p = copyPlacement(input);
    if (p.kind === "newel") newel(p, context, buffers);
    else if (p.kind === "ladder") ladder(p, context, buffers);
    else flight(p, context, buffers);
  },
};
