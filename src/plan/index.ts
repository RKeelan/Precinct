/**
 * Plans of a building model's levels, drawn as SVG. A level's plan is a horizontal section of the
 * whole plot at `CUT` above the level's height: the clear interiors of the spaces found there, the
 * bodies of walls, the fills of their junctions and the masses it passes through, the openings it
 * passes through, and the stairs that serve a height from the level's to `CUT` above it or pass
 * through that range.
 *
 * A plan is drawn from the bodies of the walls and needs no layout, so it can be drawn for a file
 * the layout does not build yet. A body on a straight stretch is drawn only where it stands at the
 * section's height, as under a gable; a body on a curved stretch, and ground a body takes in
 * beyond its strip, are drawn whole through the range of heights their outlines hold.
 */

import { layoutOf } from "../bodies/derive.ts";
import { topAt } from "../bodies/interiors.ts";
import { arrange, inRing, ringSegments } from "../layout/arrangement.ts";
import { outlinePoints } from "../layout/facet.ts";
import {
  cavityRoofRings,
  needsCavityFacets,
} from "../layout/cavity-geometry.ts";
import { contextOf } from "../layout/context.ts";
import { cavityPlanOf } from "../layout/placements.ts";
import type { Vec3 } from "../look.ts";
import type { Layout } from "../bodies/layout.ts";
import { sliceAt, topOf } from "../bodies/layout.ts";
import { type Placed, placeAll } from "../bodies/opening-checks.ts";
import {
  hasUniformProfile,
  holePoint,
  holeShape,
  type HoleShape,
  type Reveal,
  revealsOf,
  revealTriangles,
} from "../layout/holes.ts";
import { type Edge, segment, stationAt } from "../model/edges.ts";
import { edgeToPlot } from "../model/frames.ts";
import { openingFillingKind } from "../model/holders.ts";
import { allHolders, heightToPlot, toPlot } from "../model/queries.ts";
import type { BuildingModel, Holder, Level, Stair } from "../model/types.ts";
import { overlap } from "../model/region.ts";
import { add, dot, left, type Point, scale, sub } from "../model/vector.ts";
import { heightAt, type Knot } from "../walls/profiles.ts";
import { coincide, TOLERANCE } from "../model/tolerance.ts";
import type { BodyPiece } from "../bodies/outlines.ts";
import { boxOf, boxesMeet, holds } from "../walls/box.ts";
import { finderOf } from "../walls/extent-index.ts";
import { deriveWalls } from "../walls/derive.ts";
import { cutsMass } from "../walls/plan.ts";

/** The height above a level at which its plan cuts the building. */
export const CUT = 1.2;

/** Pixels to a metre. */
const SCALE = 40;
/** The margin round the plot, in pixels. */
const MARGIN = 24;
/** The height of the title band, in pixels. */
const TITLE = 28;
/** The greatest height of a riser, which sets the number of treads drawn on a flight. */
const RISER = 0.19;
/** The number of steps across a space's box in each direction when looking for where to put its name. */
const LABEL_GRID = 24;

const PAPER = "#fbfaf7";
const ROOM = "#fff";
const WALL = "#333";
const MASS = "#666";
const LINE = "#999";
const STAIR = "#9a6b3f";
const STAIR_FILL = "#efe3d2";
const DOOR = "#9a6b3f";
const ENTRANCE = "#c0392b";
const GLASS = "#2471a3";

/** The plan of one level of the plot, a building or a wing. */
export interface LevelPlan {
  /** The plot, building or wing whose level it is. */
  holder: string;
  level: string;
  /** The height of the section, in the plot's z. */
  cut: number;
  svg: string;
}

/**
 * The plan of every level of every plot, building and wing of a model whose section passes
 * through a wall, a space or a mass, in the order the model holds them.
 */
export function drawPlans(model: BuildingModel): LevelPlan[] {
  const walls = deriveWalls(model).walls;
  const derived = layoutOf(model, walls, () => {}).layout;
  const layout = needsCavityFacets(derived.plan)
    ? { ...derived, plan: cavityPlanOf(contextOf(model, "full"), derived.plan) }
    : derived;
  const placed = placeAll(layout);
  const plotEdges = model.plot.outline.edges.map((e) =>
    edgeToPlot(model.plot.frame, e),
  );
  const box = boxOf(plotEdges);
  const view = new View(box.min, box.max);
  const plans: LevelPlan[] = [];
  for (const holder of allHolders(model)) {
    for (const level of holder.levels.values()) {
      const floor = heightToPlot(holder, level.height);
      const z = floor + CUT;
      const body = section(layout, placed, z, view);
      if (body === undefined) continue;
      const stairs = stairsAt(model, floor, view);
      plans.push({
        holder: holder.id,
        level: level.name,
        cut: z,
        svg: view.document(
          titleOf(model, holder, level),
          [
            `<path d="${view.path(plotEdges)}" fill="none" stroke="${LINE}" stroke-dasharray="6 4"/>`,
            ...body.rooms,
            ...body.walls,
            ...body.passages,
            ...body.openings,
            ...stairs,
            ...body.labels,
          ].join("\n"),
        ),
      });
    }
  }
  return plans;
}

function titleOf(model: BuildingModel, holder: Holder, level: Level): string {
  const where = holder.sort === "plot" ? model.name : holder.name;
  const what = level.displayName ?? level.name;
  return `${where ?? holder.id}: ${what}`;
}

interface Section {
  rooms: string[];
  passages: string[];
  walls: string[];
  openings: string[];
  labels: string[];
}

/**
 * The parts of a section, as SVG elements, or nothing where the section passes through nothing.
 * Masses are drawn over rooms, with the interiors of their cuts masked out. Passages are
 * drawn over walls, with standing masses masked out. Wall bodies and fills share one path.
 */
function section(
  layout: Layout,
  placed: Placed[],
  z: number,
  view: View,
): Section | undefined {
  const at = (range: { base: number; top?: number }) =>
    range.base <= z && z < topOf(range);
  const massBodies = layout.plan.masses.filter(
    (m) => m.bottom <= z && z < m.top,
  );
  const masses = massBodies.map((m) => m.outline);
  const rooms = layout.plan.spaces.flatMap((space) => {
    const slice = sliceAt(layout.interiors.get(space.id), z);
    if (slice === undefined || space.floor > z) return [];
    const { min, max } = boxOf(slice.outline);
    return [
      {
        name: space.space.name ?? space.id,
        space,
        outline: slice.outline,
        inWall: space.space.inWall,
        area: (max[0] - min[0]) * (max[1] - min[1]),
      },
    ];
  });
  // A yard round a building is drawn before the building's rooms, and a space within a wall
  // after the masses it is cut from.
  rooms.sort((a, b) => Number(a.inWall) - Number(b.inWall) || b.area - a.area);
  const walls = [
    ...layout.pieces
      .flat()
      .filter(at)
      .flatMap((piece) => standingPart(layout, piece, z)),
    ...layout.fills.filter(at).map((fill) => fill.outline),
  ];
  if (masses.length + rooms.length + walls.length === 0) return undefined;
  const solids = [...masses, ...walls];
  const room = (r: { outline: Edge[] }) =>
    `<path d="${view.path(r.outline)}" fill="${ROOM}" stroke="${LINE}" stroke-width="0.5"/>`;
  const masked = (id: string, path: string, outlines: (readonly Edge[])[]) =>
    outlines.length === 0
      ? path
      : `<mask id="${id}"><rect width="100%" height="100%" fill="white"/>${outlines.map((o) => `<path d="${view.path(o)}" fill="black"/>`).join("")}</mask><g mask="url(#${id})">${path}</g>`;
  const roomSection = (
    r: (typeof rooms)[number],
    boundary: { outline: readonly Edge[]; box: ReturnType<typeof boxOf> },
  ) => {
    if (r.space.space.ceiling !== "roof")
      return z < topAt(layout.plan, r.space, r.space.box.min)
        ? [r.outline]
        : [];
    const room = outlinePoints(r.outline, "full");
    const solid = outlinePoints(boundary.outline, "full");
    const above = layout.plan.spaces
      .filter(
        (s) =>
          !s.ofPlot &&
          s.floor > r.space.floor + TOLERANCE &&
          boxesMeet(s.box, r.space.box),
      )
      .map((s) => outlinePoints(s.outline, "full"));
    const roof = cavityRoofRings(layout.plan, boundary.box, z, "full", r.space);
    const segments = ringSegments([room, solid, ...above, ...roof]);
    return arrange(segments).flatMap(({ sample, triangles }) =>
      inRing(sample, room) &&
      inRing(sample, solid) &&
      z < topAt(layout.plan, r.space, sample)
        ? triangles.map(closed)
        : [],
    );
  };
  const meets = (
    r: (typeof rooms)[number],
    mass: (typeof massBodies)[number],
  ) => boxesMeet(r.space.box, mass.box) && overlap(r.outline, mass.outline);
  const outlinesNear = finderOf(
    [...solids, ...rooms.map((r) => r.outline)],
    boxOf,
  );
  const labels = rooms.map(({ name, outline }) => {
    // An outline that holds the whole room, such as a yard round a building or the mass a stair
    // is cut from, does not stand in the way of its name.
    const others = outlinesNear(boxOf(outline)).filter(
      (o) => o !== outline && !holdsAll(o, outline),
    );
    const [x, y] = view.point(labelPoint(outline, others));
    return `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="middle">${escapeXml(name)}</text>`;
  });
  return {
    rooms: [
      ...rooms.filter((r) => !r.inWall).map(room),
      ...massBodies.map((mass, i) =>
        masked(
          `mass-cut-${i}`,
          `<path d="${view.path(mass.outline)}" fill="${MASS}" stroke="${WALL}" stroke-width="0.5"/>`,
          rooms
            .filter((r) => cutsMass(r.space, mass) && meets(r, mass))
            .flatMap((r) => roomSection(r, mass)),
        ),
      ),
    ],
    passages: rooms
      .filter((r) => r.inWall)
      .map((r, i) =>
        masked(
          `passage-cut-${i}`,
          r.space.space.ceiling === "roof"
            ? `<path d="${roomSection(r, {
                outline: r.outline,
                box: r.space.box,
              })
                .map((o) => view.path(o))
                .join(" ")}" fill="${ROOM}"/>`
            : room(r),
          massBodies
            .filter((m) => !cutsMass(r.space, m) && meets(r, m))
            .map((m) => m.outline),
        ),
      ),
    walls:
      walls.length === 0
        ? []
        : [
            `<path d="${walls.map((w) => view.path(w)).join(" ")}" fill="${WALL}" fill-rule="nonzero"/>`,
          ],
    openings: [
      ...arcadeBaysAt(layout, z, view),
      ...placed.flatMap((p) => openingAt(p, z, view)),
    ],
    labels,
  };
}

/**
 * The part of a body's outline that stands at height `z`: on a straight stretch, the parts along
 * which the body's base is at or below `z` and its top above, as under a gable or a lean-to roof.
 * The outline of ground a body takes in beyond its strip, and a body on a curved stretch, are
 * taken whole.
 */
function standingPart(layout: Layout, piece: BodyPiece, z: number): Edge[][] {
  const { body, outline } = piece;
  const stretch = layout.walls.stretches[body.stretch];
  const extra = (body.extras ?? []).some(
    (e) =>
      e.outline.length === outline.length &&
      e.outline.every((p, k) => coincide(p, (outline[k] as Edge).start)),
  );
  if (
    stretch === undefined ||
    stretch.edge.shape !== "segment" ||
    outline.some((e) => e.shape !== "segment") ||
    extra
  ) {
    return [outline];
  }
  const { length } = stretch.edge;
  const stations = new Set([0, length]);
  for (const profile of [body.base, ...(body.top ? [body.top] : [])]) {
    for (let k = 1; k < profile.length; k++) {
      const a = profile[k - 1] as Knot;
      const b = profile[k] as Knot;
      stations.add(a.at);
      if ((a.z - z) * (b.z - z) < 0) {
        stations.add(a.at + ((b.at - a.at) * (z - a.z)) / (b.z - a.z));
      }
    }
  }
  const sorted = [...stations].sort((a, b) => a - b);
  const stands = (at: number) =>
    heightAt(body.base, at) <= z &&
    (body.top === undefined || z < heightAt(body.top, at));
  const ranges: [number, number][] = [];
  for (let k = 1; k < sorted.length; k++) {
    const a = sorted[k - 1] as number;
    const b = sorted[k] as number;
    if (b - a < 1e-9 || !stands((a + b) / 2)) continue;
    const last = ranges[ranges.length - 1];
    if (last !== undefined && last[1] === a) last[1] = b;
    else ranges.push([a, b]);
  }
  const [only] = ranges;
  if (ranges.length === 1 && only?.[0] === 0 && only[1] === length) {
    return [outline];
  }
  const { start } = stretch.edge;
  const along = scale(sub(stretch.edge.end, start), 1 / length);
  const points = outline.map((e) => e.start);
  return ranges.flatMap(([a, b]) => {
    let part = points;
    // A range that reaches an end of the stretch keeps the body's end there whole.
    if (a > 0) part = clip(part, add(start, scale(along, a)), scale(along, -1));
    if (b < length) part = clip(part, add(start, scale(along, b)), along);
    return part.length < 3 ? [] : [closed(part)];
  });
}

/** The part of a polygon on the near side of a line: where `dot(p - at, away) <= 0`. */
function clip(points: Point[], at: Point, away: Point): Point[] {
  const side = (p: Point) => dot(sub(p, at), away);
  const kept: Point[] = [];
  points.forEach((p, k) => {
    const q = points[(k + 1) % points.length] as Point;
    const a = side(p);
    const b = side(q);
    if (a <= 0) kept.push(p);
    if (a <= 0 !== b <= 0) kept.push(add(p, scale(sub(q, p), a / (a - b))));
  });
  return kept;
}

/** The closed outline through points, in turn. */
function closed(points: Point[]): Edge[] {
  return points.map((p, k) =>
    segment(p, points[(k + 1) % points.length] as Point),
  );
}

/**
 * Where to put a space's name: of the points of a grid over its outline that lie within it and
 * clear of every other outline, the one furthest from any that does not. Where there is none, the
 * middle of the outline's box.
 */
function labelPoint(
  outline: Edge[],
  others: readonly (readonly Edge[])[],
): Point {
  const box = boxOf(outline);
  const middle = scale(add(box.min, box.max), 0.5);
  const boxes = others.map((o) => ({ outline: o, box: boxOf(o) }));
  const free: Point[] = [];
  const taken: Point[] = [];
  const n = LABEL_GRID;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= n; j++) {
      const p: Point = [
        box.min[0] + ((box.max[0] - box.min[0]) * i) / n,
        box.min[1] + ((box.max[1] - box.min[1]) * j) / n,
      ];
      const clear =
        holds(outline, box, p) &&
        !boxes.some((o) => holds(o.outline, o.box, p));
      (clear ? free : taken).push(p);
    }
  }
  let best: Point | undefined;
  let room = -1;
  for (const p of free) {
    const edge = Math.min(
      p[0] - box.min[0],
      box.max[0] - p[0],
      p[1] - box.min[1],
      box.max[1] - p[1],
    );
    const nearest = taken.reduce(
      (d, q) => Math.min(d, Math.hypot(p[0] - q[0], p[1] - q[1])),
      edge,
    );
    if (nearest > room) {
      room = nearest;
      best = p;
    }
  }
  return best ?? middle;
}

/** Whether an outline holds every corner of another. */
function holdsAll(outer: readonly Edge[], inner: readonly Edge[]): boolean {
  const box = boxOf(outer);
  return inner.every((e) => holds(outer, box, e.start));
}

/** The bays of arcades whose openings the section passes through, as gaps in the arcade. */
function arcadeBaysAt(layout: Layout, z: number, view: View): string[] {
  const elements: string[] = [];
  for (const arcade of layout.arcades) {
    const space = layout.plan.spaceById.get(arcade.space);
    const edge = space?.outline[arcade.edge];
    const body = layout.bodies.find(
      (b) => b.name === arcade.name && b.is === "arcade",
    );
    if (space === undefined || edge === undefined || body === undefined)
      continue;
    const half = body.thickness / 2;
    for (const bay of arcade.bays) {
      if (z < space.floor || z >= bay.crown) continue;
      const gap = band(edge, bay.from, bay.to, half, -half);
      elements.push(
        `<path class="bay" d="${view.path(gap)}" fill="${ROOM}" stroke="none"/>`,
      );
    }
  }
  return elements;
}

/** Where the edges of a face cross the cut, in the hole's horizontal frame. */
function crossingsAt(face: Vec3[], height: number): Point[] {
  return face.flatMap(([x, y, z], i) => {
    const [nextX, nextY, nextZ] = face[(i + 1) % face.length] as Vec3;
    if (height < Math.min(z, nextZ) || height >= Math.max(z, nextZ)) return [];
    const t = (height - z) / (nextZ - z);
    return [[x + t * (nextX - x), y + t * (nextY - y)]];
  });
}

/** The straight segment where a section cuts the filling's profile. */
function fillingAt(shape: HoleShape, height: number) {
  const xs = crossingsAt(
    shape.filling.map(([x, z]) => [x, shape.inset, z]),
    height,
  ).map(([x]) => x);
  const from = Math.min(...xs);
  const to = Math.max(...xs);
  if (from >= to) return undefined;
  const a = holeToPlot(shape, [from, shape.inset]);
  const b = holeToPlot(shape, [to, shape.inset]);
  return shape.placed.front === "left" ? segment(b, a) : segment(a, b);
}

/** The horizontal part of the builder's chord-frame mapping. */
function holeToPlot(shape: HoleShape, [x, y]: Point): Point {
  const [px, py] = holePoint(shape, [x, 0], y);
  return [px, py];
}

/** The outline of the cut between two profiles, bounded by the sliced reveal triangles. */
function revealAt(reveal: Reveal, height: number): Point[] {
  if (reveal.toY - reveal.fromY <= 1e-9) return [];
  const lines = reveal.from.flatMap((_, i) =>
    revealTriangles(reveal, i)
      .map((triangle) => crossingsAt(triangle, height))
      .filter((line) => line.length === 2)
      .map((line) => line.sort((a, b) => a[1] - b[1])),
  );
  const depths = [
    ...new Set(lines.flatMap((line) => line.map((p) => p[1]))),
  ].sort((a, b) => a - b);
  const leftSide: Point[] = [];
  const rightSide: Point[] = [];
  let width = 0;
  for (const y of depths) {
    const xs = lines.flatMap(([a, b]) => {
      if (a === undefined || b === undefined || y < a[1] || y > b[1]) return [];
      if (a[1] === b[1]) return [a[0], b[0]];
      return [a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0])];
    });
    const min = Math.min(...xs);
    const max = Math.max(...xs);
    width = Math.max(width, max - min);
    leftSide.push([min, y]);
    rightSide.push([max, y]);
  }
  return width > 1e-9 && depths.length > 1
    ? [...leftSide, ...rightSide.reverse()]
    : [];
}

/**
 * In a splayed opening each jamb runs from the filling to its own point
 * on the wall. The chord at that face can lie on either side of the
 * filling's plane. Join the sliced reveal to the arc at the jambs.
 */
function splayedGap(shape: HoleShape, ring: Point[], centre: Point): Edge[] {
  const { placed, origin, face, y, depth, inset } = shape;
  const axis = dot(sub(centre, [origin[0], origin[1]]), y);
  const front = dot(sub(face, [origin[0], origin[1]]), y);
  const at = (x: number, end: number) => {
    const offset = front + (end === 0 ? 0 : placed.thickness);
    if (placed.masonry && (placed.spot.near === placed.front) !== (end === 0))
      return offset;
    const radius = axis - offset;
    return (
      axis - Math.sign(radius) * Math.sqrt(Math.max(0, radius * radius - x * x))
    );
  };
  const shift = (end: number) => {
    const p = ring.find(([, v]) => v === end);
    return p ? at(p[0], end) - end : 0;
  };
  const before = shift(0);
  const after = shift(depth);
  const points = ring.flatMap(([x, v], i): Point[] => {
    const [u, w] = ring[(i + 1) % ring.length] as Point;
    if (v === 0 || v === depth) {
      const n = v === w ? Math.max(1, Math.ceil(Math.abs(u - x) / STEP)) : 1;
      return Array.from({ length: n }, (_, k) => {
        const along = x + ((u - x) * k) / n;
        return [along, at(along, v)];
      });
    }
    const by =
      v < inset
        ? before * (1 - v / inset)
        : v > inset
          ? (after * (v - inset)) / (depth - inset)
          : 0;
    return [[x, v + by]];
  });
  return closed(points.map((p) => holeToPlot(shape, p)));
}

/** Intersect the projected reveal with the curved wall's band. */
function gapEdges(shape: HoleShape, ring: Point[]): Edge[][] {
  if (ring.length === 0) return [];
  const { placed } = shape;
  const { edge } = placed.stretch;
  if (edge.shape === "segment") {
    return [closed(ring.map((p) => holeToPlot(shape, p)))];
  }
  if (shape.through && !hasUniformProfile(shape))
    return [splayedGap(shape, ring, edge.centre)];
  // Run the mouth of each cut square to its chord as far as the wall face. This is
  // needed where a wall face bows away from the plane of its profile.
  const reach = 2 * (edge.radius + placed.thickness);
  const cut = ring
    .flatMap((p, i): Point[] => {
      const q = ring[(i + 1) % ring.length] as Point;
      const [x, y] = p;
      const end =
        y === 0 ? -reach : shape.through && y === shape.depth ? y + reach : y;
      if (y === q[1] && end !== y) {
        return [p, [x, end], [q[0], end]];
      }
      return [p];
    })
    .map((p) => holeToPlot(shape, p));
  const side = placed.front === "left" ? 1 : -1;
  const front = -side * dot(sub(shape.face, placed.centre), shape.y);
  const back = front - side * placed.thickness;
  // Take the arcs facing the opening, far enough along to cross both jambs.
  const turn = Math.sign(edge.sweep);
  const innerRadius = edge.radius - Math.max(turn * front, turn * back);
  const half = Math.max(...ring.map(([x]) => Math.abs(x)));
  const span =
    edge.radius *
    Math.asin(Math.min(1, (half + STEP) / Math.max(1e-6, innerRadius)));
  const fullCircle = Math.abs(edge.sweep) >= 2 * Math.PI - 1e-9;
  const from = fullCircle
    ? placed.spot.at - span
    : Math.max(0, placed.spot.at - span);
  const to = fullCircle
    ? placed.spot.at + span
    : Math.min(edge.length, placed.spot.at + span);
  const wall = band(edge, from, to, front, back).map((e) => e.start);
  const segments = [...closed(cut), ...closed(wall)].map(
    (e): [Point, Point] => [e.start, e.end],
  );
  return arrange(segments)
    .filter(({ sample }) => inRing(sample, cut) && inRing(sample, wall))
    .flatMap(({ outer, holes }) => [closed(outer), ...holes.map(closed)]);
}

/** The gap of an opening and any filling the section passes through. */
function openingAt(p: Placed, z: number, view: View): string[] {
  const { opening } = p;
  const shape = holeShape(p, "full");
  const height = z - shape.origin[2];
  const gap = revealsOf(shape)
    .flatMap((reveal) =>
      reveal === undefined
        ? []
        : gapEdges(shape, revealAt(reveal, height)).map((edges) =>
            view.path(edges),
          ),
    )
    .join(" ");
  if (gap === "") return [];
  const elements = [
    `<path class="opening" d="${gap}" fill="${ROOM}" stroke="none"/>`,
  ];
  const kind = openingFillingKind(opening);
  if (kind === undefined) return elements;
  const fillingLine = fillingAt(shape, height);
  if (fillingLine === undefined) return elements;
  const line = view.path([fillingLine], false);
  const leaf = kind === "door" || kind === "drawbridge";
  const bars = kind === "gate" || kind === "grille" || kind === "portcullis";
  const colour = opening.entrance ? ENTRANCE : leaf || bars ? DOOR : GLASS;
  const width = leaf || bars ? 3 : 1.5;
  const dash = bars ? ` stroke-dasharray="3 2"` : "";
  elements.push(
    `<path class="filling" d="${line}" fill="none" stroke="${colour}" stroke-width="${width}"${dash}/>`,
  );
  if (opening.lock) {
    const centre = scale(add(fillingLine.start, fillingLine.end), 0.5);
    elements.push(
      lockMark(
        view.point(centre),
        fillingLine.length,
        opening.name ?? opening.id,
      ),
    );
  }
  return elements;
}

/** An upright padlock with a white outline, up to 0.3 m wide. */
function lockMark([x, y]: Point, width: number, name: string): string {
  const size = Math.min(0.3, width / 2) * SCALE;
  return `<g class="lock" transform="translate(${x} ${y}) scale(${size})"><title>Locked: ${escapeXml(name)}</title><path d="M -.27 -.05 V -.23 A .27 .27 0 0 1 .27 -.23 V -.05 Z" fill="${ROOM}" stroke="${WALL}" stroke-width=".12"/><rect x="-.44" y="-.08" width=".88" height=".56" rx=".08" fill="${WALL}" stroke="${ROOM}" stroke-width=".12"/></g>`;
}

/** The number of straight pieces a curved strand is drawn with: one for each tenth of a metre. */
const STEP = 0.1;

/**
 * The points along an edge from `from` to `to`, moved `offset` to its left: straight where the
 * edge is, and following it where it curves.
 */
function strandPoints(
  edge: Edge,
  from: number,
  to: number,
  offset: number,
): Point[] {
  const steps =
    edge.shape === "segment" ? 1 : Math.max(2, Math.ceil((to - from) / STEP));
  const points: Point[] = [];
  for (let k = 0; k <= steps; k++) {
    const { point, tangent } = stationAt(
      edge,
      from + ((to - from) * k) / steps,
    );
    points.push(add(point, scale(left(tangent), offset)));
  }
  return points;
}

/** The band between two offsets to the left of an edge, from `from` to `to` along it. */
function band(
  edge: Edge,
  from: number,
  to: number,
  near: number,
  far: number,
): Edge[] {
  return closed([
    ...strandPoints(edge, from, to, near),
    ...strandPoints(edge, from, to, far).reverse(),
  ]);
}

/**
 * The stairs of a model that serve a height from `floor` up to `CUT` above it, or pass through
 * that range, with their treads and an arrow pointing up.
 */
function stairsAt(model: BuildingModel, floor: number, view: View): string[] {
  const elements: string[] = [];
  for (const owner of allHolders(model)) {
    for (const stair of owner.stairs.values()) {
      const heights = stair.serves.map((h) => heightToPlot(owner, h));
      const low = Math.min(...heights);
      const high = Math.max(...heights);
      if (high < floor || low > floor + CUT) continue;
      elements.push(...drawStair(owner, stair, low, high, view));
    }
  }
  return elements;
}

function drawStair(
  owner: Holder,
  stair: Stair,
  low: number,
  high: number,
  view: View,
): string[] {
  if (!("centreline" in stair)) {
    const centre = view.point(toPlot(owner, stair.position));
    const r = (stair.diameter / 2) * SCALE;
    return [
      `<circle cx="${centre[0]}" cy="${centre[1]}" r="${r}" fill="${STAIR_FILL}" stroke="${STAIR}" stroke-width="1.5"/>`,
      `<circle cx="${centre[0]}" cy="${centre[1]}" r="${Math.min(r / 5, 4)}" fill="${STAIR}"/>`,
    ];
  }
  const edges = stair.centreline.edges.map((e) => edgeToPlot(owner.frame, e));
  const total = edges.reduce((sum, e) => sum + e.length, 0);
  const treads = Math.max(1, Math.ceil((high - low) / RISER));
  const half = stair.width / 2;
  const elements = [
    `<path d="${view.path(edges, false)}" fill="none" stroke="${STAIR_FILL}" stroke-width="${stair.width * SCALE}"/>`,
  ];
  for (let k = 1; k < treads; k++) {
    let at = (total * k) / treads;
    const edge = edges.find((e) => {
      if (at <= e.length) return true;
      at -= e.length;
      return false;
    });
    if (edge === undefined) continue;
    const { point, tangent } = stationAt(edge, at);
    const side = scale(left(tangent), half);
    const [x1, y1] = view.point(add(point, side));
    const [x2, y2] = view.point(sub(point, side));
    elements.push(
      `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${STAIR}" stroke-width="0.8"/>`,
    );
  }
  const last = edges[edges.length - 1];
  if (last !== undefined) {
    const { point, tangent } = stationAt(last, last.length);
    const tip = view.point(point);
    const back = scale(tangent, -Math.min(0.3, last.length / 2));
    const wing = scale(left(tangent), 0.15);
    const a = view.point(add(add(point, back), wing));
    const b = view.point(sub(add(point, back), wing));
    elements.push(
      `<path d="${view.path(edges, false)}" fill="none" stroke="${STAIR}" stroke-width="1.5"/>`,
      `<path d="M ${a.join(",")} L ${tip.join(",")} L ${b.join(",")}" fill="none" stroke="${STAIR}" stroke-width="1.5"/>`,
    );
  }
  return elements;
}

/** The drawing's frame: plot positions to pixels, with y down and the plot's box in the margin. */
export class View {
  private readonly min: Point;
  private readonly max: Point;

  constructor(min: Point, max: Point) {
    this.min = min;
    this.max = max;
  }

  point([x, y]: Point): [number, number] {
    return [
      round(MARGIN + (x - this.min[0]) * SCALE),
      round(TITLE + MARGIN + (this.max[1] - y) * SCALE),
    ];
  }

  /** The SVG path of a list of edges, closed where `closed` is true. */
  path(edges: readonly Edge[], closed = true): string {
    const first = edges[0];
    if (first === undefined) return "";
    const parts = [`M ${this.point(first.start).join(",")}`];
    for (const edge of edges) {
      if (edge.shape === "segment") {
        parts.push(`L ${this.point(edge.end).join(",")}`);
        continue;
      }
      const r = round(edge.radius * SCALE);
      // The drawing is the plot seen from above with north up, so an arc anticlockwise in the
      // plot is anticlockwise on the page, which is SVG's sweep-flag 0.
      const sweep = edge.sweep > 0 ? 0 : 1;
      if (Math.abs(edge.sweep) >= 2 * Math.PI - 1e-9) {
        const opposite = sub(scale(edge.centre, 2), edge.start);
        parts.push(
          `A ${r},${r} 0 0,${sweep} ${this.point(opposite).join(",")}`,
        );
        parts.push(
          `A ${r},${r} 0 0,${sweep} ${this.point(edge.end).join(",")}`,
        );
        continue;
      }
      const large = Math.abs(edge.sweep) > Math.PI ? 1 : 0;
      parts.push(
        `A ${r},${r} 0 ${large},${sweep} ${this.point(edge.end).join(",")}`,
      );
    }
    if (closed) parts.push("Z");
    return parts.join(" ");
  }

  document(title: string, body: string): string {
    const width = round(2 * MARGIN + (this.max[0] - this.min[0]) * SCALE);
    const height = round(
      TITLE + 2 * MARGIN + (this.max[1] - this.min[1]) * SCALE,
    );
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="sans-serif" font-size="11">`,
      `<title>${escapeXml(title)}</title>`,
      `<rect width="${width}" height="${height}" fill="${PAPER}"/>`,
      `<text x="${MARGIN}" y="${MARGIN + 6}" font-weight="bold" font-size="13">${escapeXml(title)}</text>`,
      body,
      "</svg>",
      "",
    ].join("\n");
  }
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

function escapeXml(text: string): string {
  return (
    [...text]
      // Characters XML does not allow are left out.
      .filter((c) => {
        const code = c.codePointAt(0) ?? 0;
        return code >= 0x20
          ? code !== 0xfffe && code !== 0xffff
          : "\t\n\r".includes(c);
      })
      .join("")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
  );
}
