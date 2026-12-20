import { copyPlacement } from "./placement.ts";
/** The plain look's opening kinds, which fill holes, and its shaft kinds, which fill shafts. */

import type {
  Context,
  Kind,
  OpeningPlacement,
  ShaftPlacement,
  Side,
  Vec2,
  Vec3,
} from "../../look.ts";
import type { OpeningBaseKind } from "../../format/building.ts";
import {
  at,
  box,
  between,
  clip,
  tiny,
  extent,
  into,
  inset,
  left,
  material,
  plane,
  prism,
  size,
  rods,
  type Sink,
  sided,
  crossings,
  within,
} from "./geometry.ts";

type Hole = OpeningPlacement["hole"];

const toFront: Vec3 = [0, -1, 0];
const toBack: Vec3 = [0, 1, 0];

/** Lifts a point of a profile, in x and z, to the plane at depth `y`. */
const xz =
  (y: number) =>
  (p: Vec2): Vec3 => [p[0], y, p[1]];

/**
 * A profile from its lowest corner, the leftmost where several are lowest, with the fraction of
 * its length round from that corner at which each point lies.
 */
function walk(profile: readonly Vec2[]): { points: Vec2[]; at: number[] } {
  let first = 0;
  profile.forEach((p, i) => {
    const q = profile[first] as Vec2;
    if (p[1] < q[1] - tiny || (Math.abs(p[1] - q[1]) <= tiny && p[0] < q[0])) {
      first = i;
    }
  });
  const points = profile.map((_, i) => at(profile, first + i));
  const lengths = points.map((p, i) => {
    const q = at(points, i + 1);
    return Math.hypot(q[0] - p[0], q[1] - p[1]);
  });
  const total = lengths.reduce((s, l) => s + l, 0);
  let run = 0;
  const fractions = lengths.map((l) => {
    const f = run / total;
    run += l;
    return f;
  });
  return { points, at: fractions };
}

/** The point of a walked profile at the fraction `t` of the way round. */
function pointAt(w: { points: Vec2[]; at: number[] }, t: number): Vec2 {
  let k = 0;
  while (k + 1 < w.at.length && (w.at[k + 1] as number) <= t) k++;
  const a = w.points[k] as Vec2;
  const b = at(w.points, k + 1);
  const t0 = w.at[k] as number;
  const t1 = k + 1 < w.at.length ? (w.at[k + 1] as number) : 1;
  const f = t1 > t0 ? (t - t0) / (t1 - t0) : 0;
  return [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])];
}

/**
 * The hole's profiles at the front, the filling and the back, each with the same number of
 * points. Profiles that already have the same number of points are kept as they are, each point
 * matching the point in the same place in the others. Otherwise every profile is split wherever
 * any of them has a corner, at the same fraction of the way round from its lowest corner.
 * Corresponding points lie on one line of the reveals.
 */
function profiles(hole: Hole): {
  front: Vec2[];
  filling: Vec2[];
  back: Vec2[];
} {
  const given = [hole.front, hole.filling, hole.back ?? hole.filling];
  if (given.every((p) => p.length === hole.filling.length)) {
    const [front, filling, back] = given as [Vec2[], Vec2[], Vec2[]];
    return { front, filling, back };
  }
  const walks = given.map(walk);
  const ts = walks
    .flatMap((w) => w.at)
    .sort((s, t) => s - t)
    .filter((t, i, all) => i === 0 || t - (all[i - 1] as number) > tiny);
  const [front, filling, back] = walks.map((w) =>
    ts.map((t) => pointAt(w, t)),
  ) as [Vec2[], Vec2[], Vec2[]];
  return { front, filling, back };
}

/**
 * The hole's profile at depth `y`: between a face and the filling it is interpolated, point by
 * point, from the profiles at the two.
 */
function profileAt(hole: Hole, y: number): Vec2[] {
  const { front, filling, back } = profiles(hole);
  const lerp = (a: Vec2[], b: Vec2[], t: number) =>
    a.map((p, i): Vec2 => {
      const q = b[i] as Vec2;
      return [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])];
    });
  if (y < hole.inset) return lerp(front, filling, y / hole.inset);
  if (y > hole.inset && hole.back) {
    return lerp(filling, back, (y - hole.inset) / (hole.depth - hole.inset));
  }
  return filling;
}

/** The front and back of a slab about `thickness` thick at the filling, within the hole's depth. */
function slab(hole: Hole, thickness: number): [number, number] {
  const t = Math.min(thickness, hole.depth);
  const y0 = Math.min(Math.max(hole.inset - t / 2, 0), hole.depth - t);
  return [y0, y0 + t];
}

/**
 * A filling as a panel at the filling's plane, with a face towards each side. Each face is in
 * `name`, or in `opaque` where it faces the outside and the other side is inside.
 */
function panel(
  p: OpeningPlacement,
  context: Context,
  name: string,
  opaque = name,
): void {
  const face = (
    mark: Side | undefined,
    other: Side | undefined,
    facing: Vec3,
  ) => {
    if (mark === undefined) return;
    const which = mark === "outside" && other === "inside" ? opaque : name;
    const sink = into(material(context[mark], which));
    plane(sink, p.hole.filling, xz(p.hole.inset), facing);
  };
  face(p.side, p.back, toFront);
  face(p.back, p.side, toBack);
}

/** A slab that fills the hole, as its two faces, divided into `leaves` side by side. */
function leaf(sink: Sink, hole: Hole, leaves: number): void {
  const [y0, y1] = slab(hole, 0.06);
  for (const [y, facing] of [
    [y0, toFront],
    [y1, toBack],
  ] as const) {
    const profile = profileAt(hole, y);
    const parts =
      leaves === 2
        ? [clip(profile, [-1, 0], 0), clip(profile, [1, 0], 0)]
        : [profile];
    for (const part of parts) plane(sink, part, xz(y), facing);
  }
}

/**
 * Bars across a profile, each `width` wide and between `y0` and `y1`: upright bars at the x
 * positions `xs`, and level bars at the heights `zs`. A bar's end that meets the hole face to face
 * is left out.
 */
function bars(
  sink: Sink,
  profile: Vec2[],
  xs: number[],
  zs: number[],
  width: number,
  y0: number,
  y1: number,
): void {
  for (const x of xs) {
    for (const s of within(profile, 0, x - width / 2, x + width / 2)) {
      box(
        sink,
        [x - width / 2, y0, s.lo],
        [x + width / 2, y1, s.hi],
        [
          ...(s.flushLo ? (["-z"] as const) : []),
          ...(s.flushHi ? (["+z"] as const) : []),
        ],
      );
    }
  }
  for (const z of zs) {
    for (const s of within(profile, 1, z - width / 2, z + width / 2)) {
      box(
        sink,
        [s.lo, y0, z - width / 2],
        [s.hi, y1, z + width / 2],
        [
          ...(s.flushLo ? (["-x"] as const) : []),
          ...(s.flushHi ? (["+x"] as const) : []),
        ],
      );
    }
  }
}

/** Makes a filling at full detail, or at reduced detail as a panel of `name`. */
function filling(
  name: string,
  full: (p: OpeningPlacement, sink: Sink, context: Context) => void,
): Kind<OpeningPlacement> {
  return {
    make(input, context) {
      const p = copyPlacement(input);
      if (context.lod === "reduced") {
        panel(
          p,
          context,
          context.exterior && (p.kind === "gate" || p.kind === "louvre")
            ? "door"
            : name,
        );
        return;
      }
      full(p, sided(context, name, toFront, p.side, p.back), context);
    },
  };
}

/** A grid of bars `width` wide, `xSpacing` and `zSpacing` apart, through `thickness` at the filling. */
function grid(
  name: string,
  width: number,
  thickness: number,
  xSpacing: number,
  zSpacing: number,
): Kind<OpeningPlacement> {
  return filling(name, (p, sink) => {
    const { min, max } = extent(p.hole.filling);
    const [y0, y1] = slab(p.hole, thickness);
    const xs = xSpacing > 0 ? between(min[0], max[0], xSpacing) : [];
    const zs = zSpacing > 0 ? between(min[1], max[1], zSpacing) : [];
    bars(sink, p.hole.filling, xs, zs, width, y0, y1);
  });
}

const door = filling("door", (p, sink) =>
  leaf(sink, p.hole, p.dimensions.leaves ?? 1),
);

const drawbridge = filling("timber", (p, sink) => leaf(sink, p.hole, 1));

const gate = filling("timber", (p, sink) => {
  const { min, max } = extent(p.hole.filling);
  const [y0, y1] = slab(p.hole, 0.06);
  const height = max[1] - min[1];
  const rails = [min[1] + 0.2 * height, min[1] + 0.75 * height];
  const xs = between(min[0], max[0], 0.15);
  bars(sink, p.hole.filling, xs, rails, 0.05, y0, y1);
  if ((p.dimensions.leaves ?? 1) === 2) {
    bars(sink, p.hole.filling, [0], [], 0.08, y0, y1);
  }
});

const window: Kind<OpeningPlacement> = {
  make(input, context) {
    const p = copyPlacement(input);
    const pane = p.variant === "shuttered" ? "door" : "glass";
    if (context.lod === "reduced") {
      if (p.hole.surface && p.hole.head === "pointed") {
        const w = size(p, "width") / 2,
          h = size(p, "height");
        p.hole.filling = [
          [-w, 0],
          [w, 0],
          [w, h],
          [-w, h],
        ];
      }
      panel(p, context, pane, pane === "glass" ? "glazing" : pane);
      return;
    }
    const { hole } = p;
    const frameSink = sided(context, "window-frame", toFront, p.side, p.back);
    const { min, max } = extent(hole.filling);
    const width = Math.min(
      0.06,
      0.15 * (max[0] - min[0]),
      0.15 * (max[1] - min[1]),
    );
    const [y0, y1] = slab(hole, 0.08);
    const inner = inset(profiles(hole).filling, width);
    for (const [y, facing] of [
      [y0, toFront],
      [y1, toBack],
    ] as const) {
      const outer = profileAt(hole, y);
      outer.forEach((a, i) => {
        frameSink(
          [a, at(outer, i + 1), at(inner, i + 1), at(inner, i)].map(xz(y)),
          facing,
        );
      });
    }
    inner.forEach((a, i) => {
      const b = at(inner, i + 1);
      const [nx, nz] = left([b[0] - a[0], b[1] - a[1]]);
      frameSink([xz(y0)(a), xz(y0)(b), xz(y1)(b), xz(y1)(a)], [nx, 0, nz]);
    });
    const lights = p.dimensions.lights ?? 1;
    const lo = Math.min(...inner.map((q) => q[0]));
    const hi = Math.max(...inner.map((q) => q[0]));
    const mullions = Array.from(
      { length: lights - 1 },
      (_, k) => lo + ((k + 1) * (hi - lo)) / lights,
    );
    bars(frameSink, inner, mullions, [], width, y0, y1);
    const paneSink = sided(context, pane, toFront, p.side, p.back);
    plane(paneSink, inner, xz(hole.inset), toFront);
    plane(paneSink, inner, xz(hole.inset), toBack);
  },
};

const loop = filling("dressed-stone", (p, sink) => {
  const { hole } = p;
  const { min, max } = extent(hole.filling);
  const slit = Math.min(0.08, (max[0] - min[0]) / 3);
  const [y0, y1] = slab(hole, 0.1);
  for (const [y, facing] of [
    [y0, toFront],
    [y1, toBack],
  ] as const) {
    const profile = profileAt(hole, y);
    plane(sink, clip(profile, [-1, 0], slit / 2), xz(y), facing);
    plane(sink, clip(profile, [1, 0], slit / 2), xz(y), facing);
  }
  for (const x of [-slit / 2, slit / 2]) {
    const [front] = crossings(profileAt(hole, y0), 0, x);
    const [back] = crossings(profileAt(hole, y1), 0, x);
    if (!front || !back) continue;
    sink(
      [
        [x, y0, front[0]],
        [x, y1, back[0]],
        [x, y1, back[1]],
        [x, y0, front[1]],
      ],
      [-x, 0, 0],
    );
  }
});

/** The lining at the back of a recess, just in front of it. */
function lining(p: OpeningPlacement, name: string, buffers: Context["inside"]) {
  const y = Math.max(p.hole.depth - 0.01, 0);
  plane(into(material(buffers, name)), p.hole.filling, xz(y), toFront);
}

const niche: Kind<OpeningPlacement> = {
  make(input, _context, buffers) {
    const p = copyPlacement(input);
    lining(p, "plaster", buffers);
  },
};

const fireplace: Kind<OpeningPlacement> = {
  make(input, context, buffers) {
    const p = copyPlacement(input);
    lining(p, "soot", buffers);
    if (context.lod === "reduced") return;
    const { filling: profile, depth } = p.hole;
    const floor = Math.min(...profile.map((q) => q[1]));
    for (const s of within(profile, 1, floor, floor + 0.04)) {
      box(
        into(material(buffers, "dressed-stone")),
        [s.lo, 0, floor],
        [s.hi, Math.max(depth - 0.01, 0), floor + 0.04],
        [
          "-z",
          "+y",
          ...(s.flushLo ? (["-x"] as const) : []),
          ...(s.flushHi ? (["+x"] as const) : []),
        ],
      );
    }
  },
};

export const openings: Record<OpeningBaseKind, Kind<OpeningPlacement>> = {
  door,
  gate,
  window,
  louvre: grid("timber", 0.05, 0.1, 0, 0.15),
  grille: grid("iron", 0.025, 0.04, 0.12, 0.3),
  loop,
  portcullis: grid("iron", 0.06, 0.08, 0.25, 0.3),
  drawbridge,
  niche,
  fireplace,
};

/**
 * A sink for a shaft's filling: a face that faces up goes to the buffers of `side`, the mark above
 * the filling, and one that faces down to those of `back`, the mark below it.
 */
function shaftSink(p: ShaftPlacement, context: Context, name: string): Sink {
  return sided(context, name, [0, 0, 1], p.side, p.back);
}

/** The underside and the top of the slab of a shaft's filling. */
function shaftSlab(p: ShaftPlacement, sink: Sink, thickness: number): void {
  const bottom = Math.max(p.top - thickness, p.bounds.min[2]);
  prism(sink, p.outline, (q, z) => [q[0], q[1], z], bottom, p.top, {
    side: () => true,
  });
}

const hatch: Kind<ShaftPlacement> = {
  make(input, context) {
    const p = copyPlacement(input);
    shaftSlab(p, shaftSink(p, context, "timber"), 0.06);
  },
};

/** A grid of bars at full detail, and at reduced detail an iron slab, which closes the shaft. */
const shaftGrille: Kind<ShaftPlacement> = {
  make(input, context) {
    const p = copyPlacement(input);
    const sink = shaftSink(p, context, "iron");
    if (context.lod === "reduced") {
      shaftSlab(p, sink, 0.04);
      return;
    }
    const { min, max } = extent(p.outline);
    const z0 = Math.max(p.top - 0.04, p.bounds.min[2]);
    for (const [axis, lo, hi] of [
      [0, min[0], max[0]],
      [1, min[1], max[1]],
    ] as const) {
      rods(sink, p.outline, axis, between(lo, hi, 0.15), 0.03, z0, p.top);
    }
  },
};

export const shafts = { hatch, grille: shaftGrille };
