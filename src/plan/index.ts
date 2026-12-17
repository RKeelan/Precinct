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
import type { Layout } from "../bodies/layout.ts";
import { sliceAt, topOf } from "../bodies/layout.ts";
import { depths, type Placed, placeAll } from "../bodies/opening-checks.ts";
import { across as acrossTowards, opposite } from "../bodies/spots.ts";
import { type Edge, segment, stationAt } from "../model/edges.ts";
import { edgeToPlot } from "../model/frames.ts";
import { allHolders, heightToPlot, toPlot } from "../model/queries.ts";
import type { BuildingModel, Holder, Level, Stair } from "../model/types.ts";
import { add, dot, left, type Point, scale, sub } from "../model/vector.ts";
import { heightAt, type Knot } from "../walls/profiles.ts";
import { coincide } from "../model/tolerance.ts";
import type { BodyPiece } from "../bodies/outlines.ts";
import { boxOf, holds } from "../walls/box.ts";
import { deriveWalls } from "../walls/derive.ts";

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
  const { layout } = layoutOf(model, walls, () => {});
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
 * Masses are drawn over spaces and walls over masses, and spaces within walls over both, since
 * such a space is cut from the walls and masses it overlaps. The bodies and fills are drawn as one
 * path, so that where they meet no seam shows.
 */
function section(
  layout: Layout,
  placed: Placed[],
  z: number,
  view: View,
): Section | undefined {
  const at = (range: { base: number; top?: number }) =>
    range.base <= z && z < topOf(range);
  const masses = layout.plan.masses
    .filter((m) => m.bottom <= z && z < m.top)
    .map((m) => m.outline);
  const rooms = layout.plan.spaces.flatMap((space) => {
    const slice = sliceAt(layout.interiors.get(space.id), z);
    if (slice === undefined || space.floor > z) return [];
    const { min, max } = boxOf(slice.outline);
    return [
      {
        name: space.space.name ?? space.id,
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
  const labels = rooms.map(({ name, outline }) => {
    // An outline that holds the whole room, such as a yard round a building or the mass a stair
    // is cut from, does not stand in the way of its name.
    const others = [
      ...solids,
      ...rooms.filter((r) => r.outline !== outline).map((r) => r.outline),
    ].filter((o) => !holdsAll(o, outline));
    const [x, y] = view.point(labelPoint(outline, others));
    return `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="middle">${escapeXml(name)}</text>`;
  });
  return {
    rooms: [
      ...rooms.filter((r) => !r.inWall).map(room),
      ...masses.map(
        (m) =>
          `<path d="${view.path(m)}" fill="${MASS}" stroke="${WALL}" stroke-width="0.5"/>`,
      ),
    ],
    passages: rooms.filter((r) => r.inWall).map(room),
    walls:
      walls.length === 0
        ? []
        : [
            `<path d="${walls.map((w) => view.path(w)).join(" ")}" fill="${WALL}" fill-rule="nonzero"/>`,
          ],
    openings: [
      ...arcadeBaysAt(layout, z, view),
      ...placed
        .filter((p) => p.low <= z && z < p.high)
        .flatMap((p) => openingAt(p, view)),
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
function labelPoint(outline: Edge[], others: Edge[][]): Point {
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
function holdsAll(outer: Edge[], inner: Edge[]): boolean {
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

/**
 * An opening the section passes through: the gap it makes in its wall, and what fills it. An
 * opening through a wall spans the depths it is cut between; one cut into the masonry behind an
 * open edge runs from the edge into the masonry, away from the space whose edge it is.
 */
function openingAt(p: Placed, view: View): string[] {
  const { opening, stretch } = p;
  const from = p.spot.at - p.half;
  const to = p.spot.at + p.half;
  let near: number;
  let far: number;
  if (p.masonry) {
    const reach = Math.min(opening.depth ?? p.thickness, p.thickness);
    const out = acrossTowards(stretch, p.spot.at, opposite(p.spot.near));
    const { tangent } = stationAt(stretch.edge, p.spot.at);
    [near, far] = [0, Math.sign(dot(out, left(tangent))) * reach];
  } else {
    // Depths are measured from the wall's left face; offsets are to the left of the stretch.
    const [d0, d1] = depths(p);
    [near, far] = [p.thickness / 2 - d0, p.thickness / 2 - d1];
  }
  const elements = [
    `<path class="opening" d="${view.path(band(stretch.edge, from, to, near, far))}" fill="${ROOM}" stroke="none"/>`,
  ];
  const kind = opening.kind?.split(".")[0];
  if (kind === undefined || kind === "niche" || kind === "fireplace") {
    return elements;
  }
  const middle = (near + far) / 2;
  const line = view.path(strand(stretch.edge, from, to, middle), false);
  const leaf = kind === "door" || kind === "drawbridge";
  const bars = kind === "gate" || kind === "grille" || kind === "portcullis";
  const colour = opening.entrance ? ENTRANCE : leaf || bars ? DOOR : GLASS;
  const width = leaf || bars ? 3 : 1.5;
  const dash = bars ? ` stroke-dasharray="3 2"` : "";
  elements.push(
    `<path d="${line}" fill="none" stroke="${colour}" stroke-width="${width}"${dash}/>`,
  );
  return elements;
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

function strand(edge: Edge, from: number, to: number, offset: number): Edge[] {
  const points = strandPoints(edge, from, to, offset);
  return points.slice(1).map((p, k) => segment(points[k] as Point, p));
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
  path(edges: Edge[], closed = true): string {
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
