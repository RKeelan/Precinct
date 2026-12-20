import { copyPlacement } from "./placement.ts";
/** The plain look's kinds along walls: courses, railings, and the dressings of arcades. */

import type {
  ArcadePlacement,
  Context,
  CoursePlacement,
  Kind,
  RailingPlacement,
  Vec2,
  Vec3,
} from "../../look.ts";
import type { CourseBaseKind } from "../../format/building.ts";
import {
  all,
  at,
  band,
  box,
  either,
  inset,
  into,
  left,
  loop,
  material,
  plan,
  type Sink,
  sided,
  tiny,
  turned,
  unit2,
} from "./geometry.ts";

/** How far each course projects from the wall, and how tall a string course or cornice is. */
const courses: Record<CourseBaseKind, { projection: number; height: number }> =
  {
    plinth: { projection: 0.1, height: 0.5 },
    "string-course": { projection: 0.08, height: 0.15 },
    cornice: { projection: 0.2, height: 0.3 },
  };

/**
 * A course: a band projecting from the wall's face along each run. A plinth runs from the wall's
 * foot up to the run, and a string course or a cornice from the run up. At reduced detail a course
 * is left out.
 */
export const course: Kind<CoursePlacement> = {
  make(input, context, buffers) {
    const p = copyPlacement(input);
    const flat = context.lod === "reduced";
    if (flat && !context.exterior) return;
    const { projection, height } = courses[p.kind];
    const sink = all(into(material(buffers, "dressed-stone")));
    for (const run of p.runs) {
      const { points, closed } = loop(run);
      const heights = points.map((q) => q[2]);
      const plinth = p.kind === "plinth";
      const bottom = plinth
        ? heights.map((z) => p.base ?? z - height)
        : heights;
      const top = plinth ? heights : heights.map((z) => z + height);
      band(
        sink,
        points.map(plan),
        flat ? -0.025 : -projection,
        0,
        bottom,
        top,
        {
          closed,
          omit: flat
            ? ["hi", "bottom", "top"]
            : plinth
              ? ["hi", "bottom"]
              : ["hi"],
        },
      );
    }
  },
};

/**
 * A railing: a rail along the top of each run, and posts under it at each point of the run and
 * about every 1.2 m between, or at its points alone at reduced detail.
 */
export const railing: Kind<RailingPlacement> = {
  make(input, context) {
    const p = copyPlacement(input);
    const name = "iron";
    const route = {
      lo: into(material(context[p.back ?? p.side], name)),
      hi: into(material(context[p.side], name)),
      rest: into(material(context[either(p.side, p.back)], name)),
    };
    const half = Math.min(0.05, p.thickness) / 2;
    const spacing = context.lod === "full" ? 1.2 : Number.POSITIVE_INFINITY;
    for (const run of p.runs) {
      const { points: foot, closed } = loop(run.foot);
      const top = loop(run.top).points;
      const rail = Math.min(
        0.06,
        ...top.map((z, i) => (z[2] - at(foot, i)[2]) / 3),
      );
      const tops = top.map((q) => q[2]);
      band(
        route,
        top.map(plan),
        -half,
        half,
        tops.map((z) => z - rail),
        tops,
        { closed },
      );
      const segments = closed ? foot.length : foot.length - 1;
      for (let i = 0; i < segments; i++) {
        posts(p, context, foot, top, i, half, rail, spacing, closed);
      }
    }
  },
};

/**
 * The posts of one segment of a railing's run, from point `i` to the next. Each segment has a post
 * at its end; the first segment of an open run has one at its start too.
 */
function posts(
  p: RailingPlacement,
  context: Context,
  foot: Vec3[],
  top: Vec3[],
  i: number,
  half: number,
  rail: number,
  spacing: number,
  closed: boolean,
): void {
  const a = at(foot, i);
  const b = at(foot, i + 1);
  const direction: Vec2 = [b[0] - a[0], b[1] - a[1]];
  const length = Math.hypot(...direction);
  if (length < tiny) return;
  const [lx, ly] = left(direction);
  const sink = sided(context, "iron", [lx, ly, 0], p.side, p.back);
  const count = Math.max(1, Math.ceil(length / spacing));
  const u = unit2(direction);
  for (let k = i === 0 && !closed ? 0 : 1; k <= count; k++) {
    const t = k / count;
    const s = Math.min(Math.max(t * length, half), length - half);
    const f = s / length;
    const zf = a[2] + f * (b[2] - a[2]);
    const zt = at(top, i)[2] + f * (at(top, i + 1)[2] - at(top, i)[2]) - rail;
    const frame = turned([a[0] + u[0] * s, a[1] + u[1] * s, 0], u);
    box(sink, [-half, -half, zf], [half, half, zt], ["-z"], frame);
  }
}

/**
 * The dressing of an arcade's bay: a thin moulding under the head of the opening, set back a
 * little from each face of the wall. At reduced detail it is left out.
 */
export const dressing: Kind<ArcadePlacement> = {
  make(input, context) {
    const p = copyPlacement(input);
    if (context.lod === "reduced") return;
    const y = p.thickness / 2 - Math.min(0.02, p.thickness / 4);
    const outer = p.profile;
    const inner = inset(outer, Math.min(0.04, p.thickness / 4));
    const head = (i: number) =>
      at(outer, i)[1] >= p.springing - tiny &&
      at(outer, i + 1)[1] >= p.springing - tiny;
    const sink: Sink = sided(
      context,
      "dressed-stone",
      [0, 1, 0],
      p.side,
      p.back,
    );
    const lift = (q: Vec2, depth: number): Vec3 => [q[0], depth, q[1]];
    outer.forEach((a, i) => {
      if (!head(i)) return;
      const b = at(outer, i + 1);
      const c = at(inner, i + 1);
      const d = at(inner, i);
      sink([lift(a, -y), lift(b, -y), lift(c, -y), lift(d, -y)], [0, -1, 0]);
      sink([lift(a, y), lift(b, y), lift(c, y), lift(d, y)], [0, 1, 0]);
      const [nx, nz] = left([c[0] - d[0], c[1] - d[1]]);
      sink([lift(d, -y), lift(c, -y), lift(c, y), lift(d, y)], [nx, 0, nz]);
      const ends: [Vec2, Vec2, Vec2][] = [];
      if (!head(i - 1)) ends.push([a, d, [a[0] - b[0], a[1] - b[1]]]);
      if (!head(i + 1)) ends.push([b, c, [b[0] - a[0], b[1] - a[1]]]);
      for (const [o, n, [ex, ez]] of ends) {
        sink([lift(o, -y), lift(n, -y), lift(n, y), lift(o, y)], [ex, 0, ez]);
      }
    });
  },
};
