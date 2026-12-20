import { copyPlacement } from "./placement.ts";
/** The plain look's fixture kinds: boxes and cylinders that fill their bounds. */

import type { FixtureBaseKind } from "../../format/building.ts";
import type { FixturePlacement, Kind, Vec3 } from "../../look.ts";
import {
  all,
  at,
  box,
  into,
  loop,
  material,
  plan,
  prism,
  regular,
  size,
  band,
  up,
  type Sink,
} from "./geometry.ts";

/** The material of each fixture kind. */
const materials: Record<FixtureBaseKind, string> = {
  hearth: "dressed-stone",
  fire: "fire",
  oven: "dressed-stone",
  brazier: "fire",
  lamp: "fire",
  altar: "dressed-stone",
  basin: "dressed-stone",
  tomb: "dressed-stone",
  monument: "dressed-stone",
  bell: "iron",
  latrine: "furniture",
  well: "dressed-stone",
  tank: "dressed-stone",
  channel: "dressed-stone",
  "stable-stall": "furniture",
  barrier: "furniture",
  target: "furniture",
  hanging: "fabric",
  pulpit: "furniture",
  bench: "furniture",
  stall: "furniture",
  seat: "furniture",
  table: "furniture",
  bed: "furniture",
  chest: "furniture",
  cupboard: "furniture",
  shelf: "furniture",
  lectern: "furniture",
  cask: "furniture",
  rack: "furniture",
  mat: "fabric",
  chimney: "masonry",
  "smoke-louvre": "timber",
  "bell-turret": "masonry",
  finial: "dressed-stone",
};

/** Kinds that give light from a flame, made as a small box at the centre of their bounds. */
const flames = new Set<string>(["fire", "brazier", "lamp"]);

/** Kinds that close nothing and are left out at reduced detail. */
const small = new Set<string>([...flames, "finial"]);

/** A stack with its foot following the roof and its top at the fixture's height. */
function stack(
  sink: Sink,
  surface: NonNullable<FixturePlacement["roofSurface"]>,
  height: number,
  peak?: number,
): void {
  const top = ([x, y]: Vec3): Vec3 => [x, y, height];
  const foot = (a: Vec3, b: Vec3): Vec3 => {
    if (a[2] <= height) return a;
    const t = (height - a[2]) / (b[2] - a[2]);
    return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), height];
  };
  for (const { points, perimeter } of surface) {
    const cap: Vec3[] = [];
    points.forEach((p, i) => {
      const q = at(points, i + 1);
      if (p[2] <= height) cap.push(top(p));
      if (p[2] < height && q[2] > height) cap.push(foot(q, p));
      if (p[2] > height && q[2] < height) cap.push(foot(p, q));
      if (!perimeter[i]) return;
      if (p[2] >= height && q[2] >= height) return;
      const a = foot(p, q);
      const b = foot(q, p);
      sink([a, b, top(b), top(a)], [q[1] - p[1], p[0] - q[0], 0]);
      if (peak !== undefined) sink([top(a), top(b), [0, 0, peak]], up);
    });
    if (peak === undefined && cap.length >= 3) sink(cap, up);
  }
}

/**
 * A fixture: a box, or a cylinder for one with a `diameter`, or a band for one on a path, filling
 * its bounds. Its foot is left out. A chimney follows the roof beneath it. A flame is a small
 * box at the centre of its bounds.
 */
const fixture: Kind<FixturePlacement> = {
  make(input, context, buffers) {
    const p = copyPlacement(input);
    if (context.lod === "reduced" && small.has(p.kind) && !context.exterior)
      return;
    const sink = into(material(buffers, materials[p.kind]));
    const height = size(p, "height");
    if (p.kind === "bell-turret" && p.roofSurface?.length) {
      const high = Math.max(
        ...p.roofSurface.flatMap((f) => f.points.map((q) => q[2])),
      );
      if (high >= height)
        throw new RangeError("The bell turret must rise above the roof");
      stack(
        sink,
        p.roofSurface,
        Math.max(height * 0.42, high + (height - high) * 0.1),
        height,
      );
      return;
    }
    if (p.kind === "chimney" && p.roofSurface?.length) {
      stack(sink, p.roofSurface, height);
      return;
    }
    if (flames.has(p.kind)) {
      const { min, max } = p.bounds;
      const corner = (sign: number, k: 0 | 1 | 2) =>
        (min[k] + max[k]) / 2 + sign * Math.min(0.1, (max[k] - min[k]) / 4);
      box(
        sink,
        [corner(-1, 0), corner(-1, 1), corner(-1, 2)],
        [corner(1, 0), corner(1, 1), corner(1, 2)],
      );
      return;
    }
    if (p.path) {
      const w = size(p, "width") / 2;
      const { points, closed } = loop(p.path);
      const feet = points.map((q) => q[2]);
      band(
        all(sink),
        points.map(plan),
        -w,
        w,
        feet,
        feet.map((z) => z + height),
        { closed, omit: ["bottom"] },
      );
      return;
    }
    const diameter = p.dimensions.diameter;
    if (diameter !== undefined) {
      const circle = regular(diameter / 2, context.lod === "full" ? 16 : 6);
      prism(sink, circle, (q, z) => [q[0], q[1], z], 0, height, {
        start: true,
      });
      return;
    }
    const w = size(p, "width") / 2;
    const d = size(p, "depth") / 2;
    box(sink, [-w, -d, 0], [w, d, height], ["-z"]);
  },
};

export const fixtures = Object.fromEntries(
  Object.keys(materials).map((kind) => [kind, fixture]),
) as Record<FixtureBaseKind, Kind<FixturePlacement>>;
