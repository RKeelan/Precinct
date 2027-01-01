/**
 * The holes of openings: the profile of each at its front face, its filling and its back face, and
 * the frame the hole is described in. The origin is on the wall's front face at the middle of the
 * hole's sill; x runs to the right seen from the front, y back through the wall, and z up.
 */

import type { Side, Vec2, Vec3 } from "../look.ts";
import {
  MOST_OF_ROOM,
  openingFace,
  type Placed,
} from "../bodies/opening-checks.ts";
import { topOf } from "../bodies/layout.ts";
import type { Edge } from "../model/edges.ts";
import { riseAtWidth } from "../model/holders.ts";
import { across, opposite, masonryReach } from "../bodies/spots.ts";
import type { Hole } from "../model/types.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import {
  add,
  degreesOf,
  dot,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";
import { type Context, markBeyondBoundary, piecesOf } from "./context.ts";
import { alongFace, type Lod, outlinePoints, stepOf } from "./facet.ts";
import { clipFace } from "./roof-geometry.ts";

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
  const height = size?.height ?? hole.height;
  // A rise within the 1 mm tolerance can put the springing just below the sill.
  const rise = Math.min(riseAtWidth(hole, width), height);
  return profile(
    hole.head,
    width,
    height,
    rise,
    size?.drop ?? 0,
    lod,
    (hole.rise ?? 0) > 1e-9,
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

/**
 * Keep the filling between the two faces. On a tight curve a wide splay
 * can run past the filling's plane at a jamb. Move the frame with it so
 * both splays still have positive depth in the frame.
 */
function fitSplay(shape: HoleShape, least: number, most: number) {
  const { origin, placed, y } = shape;
  const plane = Math.max(least, Math.min(shape.inset, most));
  const shift = Math.min(0, plane - (placed.opening.front ? TOLERANCE : 0));
  if (shift < 0) {
    const [u, v] = add([origin[0], origin[1]], scale(y, shift));
    shape.origin = [u, v, origin[2]];
    shape.depth -= shift;
    if (shape.mouths?.back) {
      shape.mouths = {
        front: moved(shape.mouths.front, -shift),
        back: moved(shape.mouths.back, -shift),
      };
    }
  }
  shape.inset = plane - shift;
  if (
    shape.inset > shape.depth ||
    (placed.opening.back && shape.inset >= shape.depth - 1e-9)
  )
    shape.depth = shape.inset + Math.max(TOLERANCE, most - plane);
}

/**
 * A flat filling has to clear the inner arc at its middle and the outer
 * arc at both ends. Where the inner splay is wider, its jamb must also
 * stay outside the circle, on the wall side of the tangent at the rim.
 */
function fitArc(shape: HoleShape, radius: number, rise: number) {
  const { opening, thickness } = shape.placed;
  const inside = rise > 0;
  const inner = inside ? radius : radius - thickness;
  const outer = inner + thickness;
  const half = opening.width / 2;
  const mouth = (inside ? opening.front : opening.back)?.width ?? opening.width;
  const x = mouth / 2;
  if (x >= inner) return;
  const tangent = (inner * inner - x * half) / Math.sqrt(inner * inner - x * x);
  const low = Math.max(inner, tangent);
  const high = shape.placed.masonry
    ? outer
    : Math.sqrt(Math.max(0, outer * outer - half * half));
  if (low >= high) return;
  const chord = radius - Math.abs(rise);
  if (inside) fitSplay(shape, low - chord, high - chord);
  else fitSplay(shape, chord - high, chord - low);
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
  const shape: HoleShape = {
    placed,
    origin: [face[0], face[1], placed.sill],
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
  if (edge.shape === "arc" && (!placed.masonry || placed.front === spot.near)) {
    const inward = Math.sign(edge.sweep);
    const radius = edge.radius - inward * front;
    const half = (opening.front?.width ?? opening.width) / 2;
    const sag = radius - Math.sqrt(Math.max(0, radius * radius - half * half));
    const rise = direction * inward * sag;
    const origin = add(face, scale(outward, rise));
    shape.origin = [origin[0], origin[1], placed.sill];
    if (!recess && !hasUniformProfile(shape) && (!placed.masonry || rise > 0))
      fitArc(shape, radius, rise);
    // A face that curves away from the hole lies behind the chord between the jambs.
    if (recess && rise > 0) {
      // The back must clear the opposite face at both jambs. On an open edge the
      // masonry behind the opening need not follow the curve.
      if (!placed.masonry) {
        const outer = radius + placed.thickness;
        const jamb = Math.sqrt(Math.max(0, outer * outer - half * half));
        shape.depth = Math.min(
          depth,
          MOST_OF_ROOM * Math.max(0, jamb - radius),
        );
      }
      shape.depth += rise;
      shape.inset = shape.depth;
    }
  }
  return shape;
}

/** A wall facet in the opening's frame, from left to right. */
interface Facet {
  lo: number;
  hi: number;
  depth: (x: number) => number;
}

/**
 * The facets of a face that a hole opens on, from left to right, through a range of heights in the
 * hole's frame. The last facet of a curved wall ends where the walls beside it do, so it can differ
 * above a low one.
 */
export interface Mouth {
  base: number;
  top: number;
  facets: Facet[];
}

/** The facet at a place in a hole's mouth. */
function facetAt(mouth: Mouth[], x: number, z: number): Facet {
  const { facets } =
    mouth.find(({ top }) => z <= top) ?? (mouth[mouth.length - 1] as Mouth);
  return (
    facets.find((f) => x <= f.hi + 1e-8) ?? (facets[facets.length - 1] as Facet)
  );
}

/** A side of a solid in plan, with its outward normal to its right, through a range of heights. */
interface Chord {
  a: Point;
  b: Point;
  base: number;
  top: number;
}

/** The chords that the shell draws the curved face of a wall or a cavity with. */
function chordsOf(
  context: Context,
  placed: Placed,
  side: "left" | "right",
): Chord[] {
  const { bodies, lod } = context;
  const { spot, stretch } = placed;
  const chords = (
    outline: readonly Edge[],
    face: Edge | undefined,
    base: number,
    top: number,
  ): Chord[] => {
    const ring = outlinePoints(outline, lod);
    return ring.flatMap((a, i) => {
      const b = ring[(i + 1) % ring.length] as Point;
      return face && alongFace(a, b, face) ? [{ a, b, base, top }] : [];
    });
  };
  if (!placed.masonry)
    return piecesOf(bodies)
      .filter(({ body }) => body.stretch === spot.stretch)
      .flatMap(({ outline, body, base, top }) =>
        chords(outline, body[side], base, top),
      );
  const cavity = (
    bodies.interiors.get(spot.space?.id ?? "")?.slices ?? []
  ).flatMap((slice) =>
    chords(slice.outline, stretch.edge, slice.base, topOf(slice)),
  );
  return cavity.length > 0
    ? cavity.map(({ a, b, ...heights }) => ({ a: b, b: a, ...heights }))
    : bodies.plan.masses.flatMap(({ outline, bottom, top }) =>
        chords(outline, stretch.edge, bottom, top),
      );
}

/** Follow the visible half of a faceted arc. Project the profile square to the
 * chord, so the two jambs remain parallel even on a tight bend. */
function mouthOf(
  context: Context,
  shape: HoleShape,
  front: boolean,
): Mouth[] | undefined {
  const { placed, origin, x, y } = shape;
  const { spot, stretch, centre } = placed;
  const side = front ? placed.front : opposite(placed.front);
  const profile = front ? shape.front : (shape.back ?? shape.front);
  const half = Math.max(...profile.map((p) => Math.abs(p[0])));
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
      ...piecesOf(context.bodies).flatMap((p) => [p.base, p.top]),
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
    const facets = [{ lo: -half, hi: half, depth: line }];
    return [{ base: -Infinity, top: Infinity, facets }];
  }
  const chords = chordsOf(context, placed, side).flatMap((chord) => {
    const [a, b] = (front ? [chord.a, chord.b] : [chord.b, chord.a]).map((p) =>
      sub(p, zero),
    ) as [Point, Point];
    const lo = dot(a, x),
      hi = dot(b, x);
    if (hi - lo < 1e-9 || hi <= -half + 1e-9 || lo >= half - 1e-9) return [];
    const d = dot(a, y),
      slope = dot(sub(b, a), y) / (hi - lo);
    const facet: Facet = { lo, hi, depth: (u) => d + (u - lo) * slope };
    const [base, top] = [chord.base - origin[2], chord.top - origin[2]];
    return [{ facet, base, top }];
  });
  const [low, high] = [placed.low - origin[2], placed.high - origin[2]];
  const heights = [low, high, ...chords.flatMap((c) => [c.base, c.top])]
    .filter((z) => z >= low && z <= high)
    .sort((a, b) => a - b);
  const mouth: Mouth[] = [];
  for (const [i, top] of heights.entries()) {
    const base = heights[i - 1] ?? top;
    if (top - base < 1e-6) continue;
    const z = (base + top) / 2;
    const facets = chords
      .filter((c) => c.base < z && z < c.top)
      .map((c) => c.facet)
      .sort((a, b) => a.lo - b.lo);
    // A gateway can rise past the top of its wall.
    const first = facets.shift();
    if (first === undefined) continue;
    let end = first.hi;
    for (const facet of facets) {
      if (facet.lo > end + 1e-6) return undefined;
      end = facet.hi;
    }
    // A hole at a corner runs on past the end of the face, into the wall beside it.
    facets.unshift({ ...first, lo: Math.min(first.lo, -half) });
    const last = facets.pop() as Facet;
    facets.push({ ...last, hi: Math.max(last.hi, half) });
    const below = mouth.at(-1);
    if (below && sameFacets(below.facets, facets)) below.top = top;
    else mouth.push({ base, top, facets });
  }
  return mouth.length > 0 ? mouth : undefined;
}

function sameFacets(one: Facet[], other: Facet[]): boolean {
  return (
    one.length === other.length &&
    one.every((f, i) => sameFacet(f, other[i] as Facet))
  );
}

function sameFacet(f: Facet, g: Facet): boolean {
  return (
    Math.abs(f.lo - g.lo) < 1e-7 &&
    Math.abs(f.hi - g.hi) < 1e-7 &&
    Math.abs(f.depth(f.lo) - g.depth(f.lo)) < 1e-7 &&
    Math.abs(f.depth(f.hi) - g.depth(f.hi)) < 1e-7
  );
}

/**
 * The plans of a hole's ends at the heights where the facets of a face change: the ledge that the
 * face has there stops at the hole.
 */
export function ledgesAcross(shape: HoleShape): { z: number; ring: Point[] }[] {
  const { mouths, front, back = front, inset, depth, through } = shape;
  if (mouths === undefined) return [];
  const inner = through ? inset : depth;
  return [
    { mouth: mouths.front, profile: front },
    { mouth: (through && mouths.back) || [], profile: back },
  ].flatMap(({ mouth, profile }) =>
    mouth.slice(1).flatMap(({ base }) => {
      const xs = profile.flatMap((p, i) => {
        const q = profile[(i + 1) % profile.length] as Vec2;
        if ((p[1] - base) * (q[1] - base) >= 0) return [];
        return [p[0] + ((q[0] - p[0]) * (base - p[1])) / (q[1] - p[1])];
      });
      if (xs.length < 2) return [];
      const [lo, hi] = [Math.min(...xs), Math.max(...xs)];
      const ys = mouth.flatMap(({ facets }) =>
        facets.flatMap((f) =>
          [lo, hi, f.lo, f.hi]
            .filter((x) => x >= f.lo && x <= f.hi)
            .map((x) => f.depth(x)),
        ),
      );
      const near = Math.min(inner, ...ys) - 0.01;
      const far = Math.max(inner, ...ys) + 0.01;
      const ring = (
        [
          [lo, near],
          [hi, near],
          [hi, far],
          [lo, far],
        ] as const
      ).map(([x, y]): Point => {
        const [u, v] = holePoint(shape, [x, 0], y);
        return [u, v];
      });
      return [{ z: shape.origin[2] + base, ring }];
    }),
  );
}

/** The point on the wall's front face, as the shell facets it, at the middle of the opening. */
export function facePoint({ face, origin, y, mouths }: HoleShape): Point {
  return mouths === undefined
    ? face
    : add(
        [origin[0], origin[1]],
        scale(y, facetAt(mouths.front, 0, 0).depth(0)),
      );
}

/** How deep the front or back face of a hole lies at a place in its profile. */
export function faceDepth(
  { mouths, depth }: Pick<HoleShape, "mouths" | "depth">,
  front: boolean,
  [x, z]: Vec2,
): number {
  const mouth = front ? mouths?.front : mouths?.back;
  return mouth ? facetAt(mouth, x, z).depth(x) : front ? 0 : depth;
}

/**
 * The depths at the ends of the facets across a profile. A facet beyond
 * the end of a narrower filling meets it in a fan of triangles. Extend
 * the line of that facet to the filling to keep the fan facing into the hole.
 */
function depthsOf(mouth: Mouth[], profile: Vec2[]): number[] {
  const xs = profile.map((p) => p[0]);
  const [lo, hi] = [Math.min(...xs), Math.max(...xs)];
  const within = (x: number) => Math.max(lo, Math.min(hi, x));
  return mouth.flatMap(({ facets }) =>
    facets.flatMap((f) => [f.depth(within(f.lo)), f.depth(within(f.hi))]),
  );
}

/**
 * The inner cut reaches farthest round the wall at its mouth, the outer one at its back.
 * Allow for the smallest radius of a facet and for openings across a circle's start.
 */
function opposingRecesses(context: Context, placed: Placed): Placed[] {
  const { edge } = placed.stretch;
  if (edge.shape !== "arc" || placed.opening.depth === undefined) return [];
  const chord = Math.cos(stepOf(context.lod.level) / 2);
  return context.placed.filter((other) => {
    if (
      other.opening.depth === undefined ||
      other.spot.stretch !== placed.spot.stretch ||
      other.front === placed.front ||
      other.high <= placed.low ||
      placed.high <= other.low
    )
      return false;
    const [inner, outer] =
      (placed.front === "left") === edge.sweep > 0
        ? [placed, other]
        : [other, placed];
    const radius = (edge.radius - openingFace(inner)) * chord;
    const front = (edge.radius + openingFace(outer)) * chord;
    const jamb = (r: number, half: number) =>
      Math.sqrt(Math.max(0, r * r - half * half));
    const back = Math.max(
      0,
      jamb(front, outer.half) - (outer.opening.depth ?? 0),
    );
    const near = jamb(radius, inner.half);
    const reach = Math.atan2(inner.half, near) + Math.atan2(outer.half, back);
    const angle = Math.abs(placed.spot.at - other.spot.at) / edge.radius;
    if (Math.min(angle, 2 * Math.PI - angle) >= reach) return false;
    // The angular spans can overlap while a jamb of either cut still separates the two.
    const sin = Math.abs(Math.sin(angle));
    const cos = Math.abs(Math.cos(angle));
    return (
      back * sin <= inner.half + outer.half * cos &&
      near * sin <= outer.half + inner.half * cos
    );
  });
}

/**
 * Two recesses cut from opposite faces share the space between their mouths. Either back can
 * separate the cuts. Project onto both normals, allowing for the tilt of the opposite back.
 * If neither separates them, shorten both cuts in proportion to their depths.
 * If either back must follow the facets, both do. A bent back is still subject to the depth
 * limits of any other recesses it faces.
 */
function sharedDepth(
  context: Context,
  shape: HoleShape,
  farthest: number,
  asked: number,
  opposing: Placed[],
) {
  const { placed } = shape;
  let depth = asked;
  let bend = false;
  for (const other of opposing) {
    const facing = holeShape(other, context.lod.level);
    const mouth = mouthOf(context, facing, true);
    const beyond = mouthOf(context, facing, false);
    if (!mouth || !beyond) continue;
    const far = Math.max(...depthsOf(mouth, facing.front));
    if (Math.min(...depthsOf(beyond, facing.front)) <= far) {
      bend = true;
      continue;
    }
    const [x, y] = holePoint(shape, [0, 0], farthest);
    const [u, v] = holePoint(facing, [0, 0], far);
    const between: Point = [u - x, v - y];
    const tilt = Math.abs(dot(shape.x, facing.y));
    const along = Math.max(0, -dot(shape.y, facing.y));
    const oppositeDepth = other.opening.depth ?? 0;
    const gap = Math.max(
      Math.min(placed.thickness, other.thickness) - asked - oppositeDepth,
      TOLERANCE,
    );
    const fits = (room: number, need: number) =>
      room > need + TOLERANCE ? 1 : (room - gap) / need;
    const fraction = Math.max(
      fits(
        dot(between, shape.y) - other.half * tilt,
        asked + oppositeDepth * along,
      ),
      fits(
        -dot(between, facing.y) - placed.half * tilt,
        oppositeDepth + asked * along,
      ),
    );
    if (fraction <= 0) bend = true;
    else depth = Math.min(depth, asked * fraction);
  }
  return { depth, bend };
}

/**
 * The depth of a recess's flat back from the frame's origin. A face that curves away from the hole
 * lies farther back in its middle than at the jambs, so the depth is measured from the farthest point
 * of the facets. Facets can also leave less room before the wall's other face than its curve does,
 * and the back stays clear of that face: by half of the room in a reduced wall, whose facets are
 * coarse.
 *
 * The facets of a thin wall can leave no room at all for a flat back that its curve has room for. The
 * back is then `bent`, a facet behind each facet of the front, and the depth is that of its middle or
 * of its jambs, whichever is farther back.
 */
function recessBack(
  context: Context,
  shape: HoleShape,
  front: Mouth[],
  opposing: Placed[],
): { depth: number; bent?: Mouth[] } {
  const farthest = Math.max(0, ...depthsOf(front, shape.front));
  const beyond = mouthOf(context, shape, false);
  const asked = shape.placed.opening.depth ?? 0;
  if (beyond === undefined) return { depth: farthest + asked };
  const room = Math.min(...depthsOf(beyond, shape.front)) - farthest;
  const most = context.lod.level === "reduced" ? 0.5 : MOST_OF_ROOM;
  const share = sharedDepth(context, shape, farthest, asked, opposing);
  if (room > 0 && !share.bend)
    return { depth: farthest + Math.min(share.depth, most * room) };
  const half = Math.max(...shape.front.map(([x]) => x));
  const between = [front, beyond]
    .flatMap((mouth) => mouth.flatMap(({ facets }) => facets.map((f) => f.hi)))
    .filter((x) => x < half)
    .concat(-half, half)
    .map((x) => facetAt(beyond, x, 0).depth(x) - facetAt(front, x, 0).depth(x));
  // The curve can limit a wide cut to less than its specified depth. Its faceted back
  // must still leave room for the recess on the other side.
  let fraction = most;
  for (const other of opposing) {
    const sum = asked + (other.opening.depth ?? 0);
    fraction = Math.min(
      fraction,
      asked / shape.placed.thickness,
      (MOST_OF_ROOM * asked) / sum,
    );
  }
  const by = Math.min(share.depth, fraction * Math.min(...between));
  return {
    depth: Math.max(0, facetAt(front, 0, 0).depth(0)) + by,
    bent: moved(front, by),
  };
}

/** The mouth of a hole, moved back through the wall. */
function moved(mouth: Mouth[], by: number): Mouth[] {
  return mouth.map((m) => ({
    ...m,
    facets: m.facets.map((f) => ({ ...f, depth: (x) => f.depth(x) + by })),
  }));
}

/**
 * Move a hole's frame and its mouths from the curve of its wall's front to the facets that the wall
 * is drawn with, which on a gentle curve can lie more than the wall's thickness from it. The filling
 * then stands within the wall as it is drawn. A gap of up to a tenth of the wall's thickness is left
 * as it is, so the holes of tighter curves lie where a plan of the building draws them.
 */
function settle(
  shape: HoleShape,
  front: Mouth[],
  opposed: boolean,
  back?: Mouth[],
): { front: Mouth[]; back?: Mouth[] } {
  const { face, origin, placed, y } = shape;
  const curve = dot(sub(face, [origin[0], origin[1]]), y);
  const gap = facetAt(front, 0, 0).depth(0) - curve;
  const shift =
    Math.sign(gap) * Math.max(0, Math.abs(gap) - placed.thickness / 10);
  // The whole mouth can be in front of the chord. Keep the recess's back at positive depth
  // without counting the distance from the mouth to the chord as part of the cut.
  const by = opposed
    ? Math.min(shift, Math.max(...depthsOf(front, shape.front)))
    : shift;
  shape.origin = [origin[0] + by * y[0], origin[1] + by * y[1], origin[2]];
  return { front: moved(front, -by), back: back && moved(back, -by) };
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
    const front = mouthOf(context, shape, true);
    const back = shape.through ? mouthOf(context, shape, false) : undefined;
    if (front === undefined || (shape.through && back === undefined))
      context.unbuilt(
        opening.id,
        "a curved opening without a continuous wall face",
      );
    else {
      const sag = Math.hypot(...sub(face, [shape.origin[0], shape.origin[1]]));
      const opposing = opposingRecesses(context, placed);
      const mouths = settle(shape, front, opposing.length > 0, back);
      shape.mouths = mouths;
      start = facePoint(shape);
      const zero: Point = [shape.origin[0], shape.origin[1]];
      if (mouths.back) {
        const beyond = faceDepth(shape, false, [0, 0]);
        end = add(zero, scale(inward, beyond));
        const least = Math.max(...depthsOf(mouths.front, shape.filling));
        const most = Math.min(...depthsOf(mouths.back, shape.filling));
        if (!hasUniformProfile(shape)) {
          if (least <= most) fitSplay(shape, least, most);
          else
            context.unbuilt(
              opening.id,
              "a splayed opening without room for a flat filling in a curved wall",
            );
        } else if (sag <= thickness / 10 && least <= most)
          shape.inset = Math.min(Math.max(shape.inset, least), most);
        if (shape.inset > shape.depth + 1e-9) shape.depth = beyond;
        else if (shape.inset > shape.depth - 1e-9) shape.inset = shape.depth;
      } else {
        const { depth, bent } = recessBack(
          context,
          shape,
          mouths.front,
          opposing,
        );
        shape.depth = depth;
        shape.inset = depth;
        if (bent) shape.mouths = { ...mouths, back: bent };
      }
    }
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

/** The facets of a mouth, each once however many ranges of heights have it. */
function distinctFacets(mouth: Mouth[]): Facet[] {
  const distinct: Facet[] = [];
  for (const facet of mouth.flatMap(({ facets }) => facets))
    if (!distinct.some((f) => sameFacet(f, facet))) distinct.push(facet);
  return distinct;
}

/** The profiles removed from the wall faces, with each face's direction around the wall. */
export function holeFaces(
  shape: Pick<
    HoleShape,
    "origin" | "x" | "y" | "front" | "back" | "depth" | "mouths"
  >,
): { points: Vec3[]; along: Point; front: boolean }[] {
  const { front, back, depth, x } = shape;
  if (shape.mouths) {
    const project = (profile: Vec2[], mouth: Mouth[], sign: number) =>
      distinctFacets(mouth).map((f) => {
        const along = add(x, scale(shape.y, f.depth(1) - f.depth(0)));
        return {
          points: profile.map((p) => holePoint(shape, p, f.depth(p[0]))),
          along: scale(along, sign),
          front: sign > 0,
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
    {
      points: front.map((p) => holePoint(shape, p, 0)),
      along: x,
      front: true,
    },
  ];
  if (back !== undefined)
    faces.push({
      points: back.map((p) => holePoint(shape, p, depth)),
      along: scale(x, -1),
      front: false,
    });
  return faces;
}

export interface Reveal {
  from: Vec2[];
  to: Vec2[];
  fromY: number;
  toY: number;
}

/** The back of a recess, in the hole's frame: one flat face, or one for each facet of a bent one. */
export function recessFaces({ mouths, front, depth }: HoleShape): Vec3[][] {
  const back = mouths?.back;
  if (back === undefined) return [front.map(([x, z]) => [x, depth, z])];
  const face = front.map(([x, z]): Vec3 => [x, 0, z]);
  return back.flatMap(({ base, top, facets }, i) =>
    facets.map(({ lo, hi, depth }) =>
      [
        (p: Vec3) => p[0] - lo,
        (p: Vec3) => hi - p[0],
        (p: Vec3) => (i === 0 ? 1 : p[2] - base),
        (p: Vec3) => (i === back.length - 1 ? 1 : top - p[2]),
      ]
        .reduce((part, signed) => clipFace(part, signed), face)
        .map(([x, , z]): Vec3 => [x, depth(x), z]),
    ),
  );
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

/** Whether a hole has one size from face to face. */
export function hasUniformProfile({
  front,
  filling,
  back = filling,
}: HoleShape): boolean {
  return [front, back].every((profile) =>
    profile.every(
      ([x, z], i) => x === filling[i]?.[0] && z === filling[i]?.[1],
    ),
  );
}

/**
 * Divide a reveal wherever either rim crosses an edge of a facet or a height at which the facets
 * change. The filling stays flat. Where a face of a tight curve crosses the filling's plane, the
 * wall lies wholly to one side of the plane, and the lining stops at that face.
 */
export function liningTriangles(
  frame: HoleFrame,
  reveal: Reveal,
  i: number,
): [Vec3, Vec3, Vec3][] {
  const { mouths, inset, depth } = frame;
  if (!mouths) return revealTriangles(reveal, i);
  const { from, to, fromY, toY } = reveal;
  const j = (i + 1) % from.length;
  const steps = new Set([0, 1]);
  const [a, b] = [from[i] as Point, from[j] as Point];
  const [c, d] = [to[i] as Point, to[j] as Point];
  const divide = (mouth: Mouth[], [p, q]: [Point, Point], plane?: number) => {
    const cut = (axis: 0 | 1, at: number) => {
      const t = (at - p[axis]) / (q[axis] - p[axis]);
      if (t > 1e-8 && t < 1 - 1e-8) steps.add(t);
    };
    for (const { base, facets } of mouth) {
      if (Math.abs(q[1] - p[1]) > 1e-9) cut(1, base);
      if (Math.abs(q[0] - p[0]) <= 1e-9) continue;
      for (const f of facets) {
        cut(0, f.hi);
        const slope = f.depth(1) - f.depth(0);
        if (plane === undefined || Math.abs(slope) < 1e-9) continue;
        const x = (plane - f.depth(0)) / slope;
        if (x > f.lo && x < f.hi) cut(0, x);
      }
    }
  };
  const { front, back } = mouths;
  if (fromY === 0) divide(front, [a, b]);
  if (back && toY === depth) divide(back, [c, d]);
  const crosses =
    back !== undefined &&
    frame.through &&
    hasUniformProfile(frame) &&
    (Math.max(...depthsOf(front, frame.front)) > inset ||
      Math.min(...depthsOf(back, frame.front)) < inset);
  if (crosses) for (const mouth of [front, back]) divide(mouth, [a, b], inset);
  // Match a horizontal rim to the filling at the same x. The part wider
  // than the filling fans out from its end, so the strips do not fold.
  const [wideA, wideB] = fromY === 0 ? [a, b] : [c, d];
  const half = frame.placed.opening.width / 2;
  const fan =
    a[1] === b[1] &&
    c[1] === d[1] &&
    Math.abs(wideA[0]) > half &&
    (fromY !== 0 || toY !== depth);
  if (fan)
    for (const x of [-half, half]) {
      const t = (x - wideA[0]) / (wideB[0] - wideA[0]);
      if (t > 0 && t < 1) steps.add(t);
    }
  /** A point of the rim, on the facet that holds the middle of its strip. */
  const rim = (p: Point, q: Point, y: number) => {
    const point = (t: number) => add(p, scale(sub(q, p), t));
    return (t: number, middle: number): Vec3 => {
      const [x, z] = point(t);
      const [u, v] = point(middle);
      const at = (mouth: Mouth[]) => facetAt(mouth, u, v).depth(x);
      if (y === 0) return [x, at(front), z];
      if (back && y === depth) return [x, at(back), z];
      if (fan)
        return [
          Math.max(-half, Math.min(half, wideA[0] + t * (wideB[0] - wideA[0]))),
          y,
          z,
        ];
      if (!crosses) return [x, y, z];
      return [x, Math.min(Math.max(y, at(front)), at(back)), z];
    };
  };
  const near = rim(a, b, fromY);
  const far = rim(c, d, toY);
  const cuts = [...steps].sort((a, b) => a - b);
  const triangles: [Vec3, Vec3, Vec3][] = [];
  for (let k = 1; k < cuts.length; k++) {
    const a = cuts[k - 1] as number,
      b = cuts[k] as number;
    const middle = (a + b) / 2;
    const [p, q] = [near(a, middle), near(b, middle)];
    const [r, s] = [far(b, middle), far(a, middle)];
    triangles.push([p, q, r], [p, r, s]);
  }
  return triangles;
}

/** Whether a placed opening lies on a straight stretch. */
export function onStraight(placed: Placed): boolean {
  return placed.stretch.edge.shape === "segment";
}
