/**
 * Which rooms and lofts are open to the outdoors. The outlines of everything that stands divide the
 * plan into cells. Each cell has clear heights between its floors, masonry, ceilings and roofs, and
 * a gap between the clear heights of two neighbouring cells joins them. A place is open if a chain
 * of gaps leads from it to the sky.
 */

import { topAt } from "../bodies/interiors.ts";
import { distanceAlong } from "../model/region.ts";
import type { Edge } from "../model/edges.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import type { Id } from "../model/types.ts";
import {
  add,
  distance,
  left,
  type Point,
  right,
  scale,
  sub,
} from "../model/vector.ts";
import type { Box } from "../walls/box.ts";
import { finderOf } from "../walls/extent-index.ts";
import type { PlanMass, PlanSpace } from "../walls/plan.ts";
import type { ArcadeStanding } from "../walls/types.ts";
import { givesWay } from "./bays.ts";
import { heightAt, highest, lowest, type Profile } from "../walls/profiles.ts";
import {
  adjoiningCells,
  arrange,
  boundaryStations,
  type Face,
  inFace,
  inRing,
  type RegionSample,
  type Ring,
  ringArea,
  ringSegments,
  SNAP,
} from "./arrangement.ts";
import {
  ceilingSlice,
  type Context,
  crownOf,
  cutsAt,
  facetedRoofs,
  floorAt,
  slabBearing,
  spacesAt,
} from "./context.ts";
import { covers, type Plane, type RoofSurface } from "../walls/roofs.ts";
import { outlinePoints } from "./facet.ts";
import { boxesOverlap, boxOfRing } from "./floors.ts";

/**
 * The least height or width of a gap that joins two places, and the least width of a part of an
 * edge: 5 mm. A smaller gap can come from the rounding of the file's own numbers. Its corners are
 * whole millimetres, so where two steep roofs are meant to meet, each can lie about 0.7 mm off the
 * line in plan, and their surfaces can miss each other by 4 mm in height.
 */
export const leastGap = 5 * TOLERANCE - SNAP;

export interface Openness {
  rooms: ReadonlySet<Id>;
  /** The spaces whose ceilings have an open loft above them. */
  lofts: ReadonlySet<Id>;
  /** Whether a clear height at a point is open. */
  at(p: RegionSample, z: number): boolean;
}

/** A height that is the same everywhere, or one that varies over the plan. */
type Height = number | ((p: Point) => number);

const heightOver = (height: Height, p: Point) =>
  typeof height === "number" ? height : height(p);

/** The height that `choose` picks from some heights at each point: the most or the least of them. */
function chosen(
  choose: (...heights: number[]) => number,
  heights: readonly Height[],
): Height {
  const flat = choose(...heights.filter((h) => typeof h === "number"));
  const varying = heights.filter((h) => typeof h !== "number");
  return varying.length === 0
    ? flat
    : (p) => choose(flat, ...varying.map((height) => height(p)));
}

/** The clear heights between two surfaces in one cell. */
interface Clear {
  foot: Height;
  head: Height;
  /** Whether nothing is above it. */
  sky: boolean;
  open: boolean;
  /** In a strip, the parts of it that are open, by what each opens from. */
  parts?: Map<Clear, Clear>;
}

interface Cell {
  face: Face;
  box: ReturnType<typeof boxOfRing>;
  clear: Clear[];
  /**
   * Whether it is a strip narrower than the least gap. Openness only goes straight across a strip,
   * at the heights that are open beside it, and never up or down in it.
   */
  thin: boolean;
}

/** The height of a profile along the edge that it runs over. */
function heightAlong(profile: Profile, edge: Edge): Height {
  const height = lowest(profile);
  return height === highest(profile)
    ? height
    : (p) => heightAt(profile, distanceAlong(edge, p));
}

/** An outline that something fills between two heights, or a surface where they are the same. */
interface Layer {
  ring: Ring;
  box: ReturnType<typeof boxOfRing>;
  low: Height;
  high: Height;
  /** Whether it is a surface. */
  flat?: boolean;
  /** The highest that the top reaches, which is its height wherever it is flat. */
  top?: number;
  mass?: PlanMass;
  /** The arcade whose bays are open there, and the heights between which they are. */
  bays?: { arcade: ArcadeStanding; open: [number, number] };
}

/** The things of a list that may meet a box, in order. */
function nearby<T extends { box: Cell["box"] }>(list: readonly T[]) {
  const extentOf = ([x0, y0, x1, y1]: Cell["box"]): Box => ({
    min: [x0, y0],
    max: [x1, y1],
  });
  const find = finderOf(list, ({ box }) => extentOf(box));
  return (box: Cell["box"]) => find(extentOf(box));
}

export function opennessOf(context: Context): Openness {
  const { plan } = context.bodies;
  const roofs = facetedRoofs(context, plan.roofs, true);
  const layers = layersOf(context, roofs);
  const spaces = plan.spaces.map((space) => {
    const ring = outlinePoints(space.outline, context.lod);
    return { space, ring, box: boxOfRing(ring) };
  });
  const cavities = plan.masses.some((mass) => mass.mode === "subtractive")
    ? [...context.bodies.interiors.values()].flatMap(({ slices }) =>
        slices.map(({ outline }) => outlinePoints(outline, context.lod)),
      )
    : [];
  const faces = arrange([
    ...ringSegments([
      ...[...layers, ...spaces].map((l) => l.ring),
      ...cavities,
    ]),
    ...bends(context, roofs, layers),
  ]);
  const layersNear = nearby(layers);
  const spacesNear = nearby(spaces);
  const cells = new Map<Face, Cell>();
  for (const face of faces) {
    const box = boxOfRing(face.outer);
    const holds = (l: { ring: Ring; box: Cell["box"] }) =>
      boxesOverlap(l.box, box) && inRing(face.sample, l.ring);
    cells.set(face, {
      face,
      box,
      clear: clearHeights(
        context,
        face.sample,
        layersNear(box).filter(holds),
        spacesNear(box)
          .filter(holds)
          .map(({ space }) => space),
      ),
      thin: isThin(face),
    });
  }
  flood(cells, neighboursOf(cells));
  const rooms = new Set<Id>();
  const lofts = new Set<Id>();
  for (const { face, box, clear, thin } of cells.values()) {
    if (thin) continue;
    const p = face.sample;
    const here = spacesNear(box).filter(
      (s) => boxesOverlap(s.box, box) && inRing(p, s.ring),
    );
    for (const { foot, head, sky, open } of clear) {
      // The top of a wall or a roof stands in the sky, within the outline of the space beneath.
      if (!open || sky) continue;
      const from = heightOver(foot, p);
      const [beneath] = here
        .map(({ space }) => ({ space, floor: floorAt(context, space, p) }))
        .filter(({ floor }) => floor <= from + leastGap)
        // A building's space stands over the plot's spaces around it.
        .sort(
          (a, b) =>
            b.floor - a.floor ||
            Number(a.space.ofPlot) - Number(b.space.ofPlot),
        );
      if (beneath === undefined) continue;
      const { id, ceilingTop = Number.POSITIVE_INFINITY } = beneath.space;
      // A gap can lie over the roof, beneath masonry that overhangs it.
      const above = Math.max(
        beneath.space.floor,
        beneath.space.ceilingTop ?? Number.NEGATIVE_INFINITY,
      );
      const over = roofs
        .filter((roof) => covers(roof, p))
        .map((roof) => roof.heightAt(p))
        .filter((z) => z > above + SNAP);
      if (from >= Math.min(...over) - SNAP) continue;
      if (ceilingTop - from >= leastGap) rooms.add(id);
      if (heightOver(head, p) - ceilingTop >= leastGap) lofts.add(id);
    }
  }
  // Only the outlines of the cells and their open heights are kept.
  const cellsNear = nearby(
    [...cells.values()].map(({ face: { outer, holes }, box, clear }) => ({
      face: { outer, holes },
      box,
      clear: clear
        .flatMap((c) => (c.parts ? [...c.parts.values()] : [c]))
        .filter(({ open }) => open)
        .map(({ foot, head }) => ({ foot, head })),
    })),
  );
  return {
    rooms,
    lofts,
    at: (p, z) => {
      for (const { face, box, clear } of cellsNear([p[0], p[1], p[0], p[1]])) {
        if (holdsPoint(box, p) && inFace(p, face))
          return clear.some(
            ({ foot, head }) =>
              heightOver(foot, p) < z && z < heightOver(head, p),
          );
      }
      return true;
    },
  };
}

/** The masonry, ceilings and roofs of the building. Holes in walls and floors count as filled. */
function layersOf(context: Context, roofs: readonly RoofSurface[]): Layer[] {
  const { lod, bodies } = context;
  const { plan, pieces, fills, walls } = bodies;
  const layer = (
    outline: Parameters<typeof outlinePoints>[0],
    low: Height,
    high: Height,
  ): Layer => {
    const ring = outlinePoints(outline, lod);
    return { ring, box: boxOfRing(ring), low, high };
  };
  const flat = (
    outline: Parameters<typeof outlinePoints>[0],
    low: number,
    top: number,
  ): Layer => ({ ...layer(outline, low, top), top });
  return [
    ...pieces.flat().flatMap(({ body, base, top, outline }) => {
      const stretch = walls.stretches[body.stretch];
      const edge = stretch?.edge;
      const sloping = edge?.shape === "segment" && body.top;
      const low: Height = sloping
        ? chosen(Math.max, [base, heightAlong(body.base, edge)])
        : base;
      const high: Height = sloping
        ? chosen(Math.min, [top, heightAlong(sloping, edge)])
        : top;
      const stands = stretch?.bands[body.band]?.stands;
      if (stands?.is !== "arcade")
        return [{ ...layer(outline, low, high), top }];
      const { sill } = stands;
      const crown = crownOf(context, stands);
      return [
        {
          ...layer(outline, low, chosen(Math.min, [high, sill])),
          bays: {
            arcade: stands,
            open: [sill, crown] as [number, number],
          },
        },
        { ...layer(outline, chosen(Math.max, [low, crown]), high), top },
      ];
    }),
    ...fills.map(({ outline, base, top }) =>
      flat(outline, base, top ?? Number.POSITIVE_INFINITY),
    ),
    ...plan.masses.map((mass) => ({
      ...flat(mass.outline, mass.bottom, mass.top),
      mass,
    })),
    ...plan.spaces.flatMap((space) => {
      const top = space.ofPlot ? undefined : space.ceilingTop;
      const slice = ceilingSlice(context, space);
      if (top === undefined || slice === undefined) return [];
      return [{ ...layer(slice.outline, top, top), flat: true, top }];
    }),
    ...roofs.map((roof) => {
      const height: Height = (p) => roof.heightAt(p);
      return { ...layer(roof.outline, height, height), flat: true };
    }),
  ];
}

/**
 * Whether a cell is narrower than the least gap all along, however long it is. Its corners decide,
 * so a wedge counts by its wide end.
 */
function isThin({ outer, holes }: Face): boolean {
  const rings = [outer, ...holes];
  const edges = ringSegments(rings);
  const around = edges.reduce((sum, [a, b]) => sum + distance(a, b), 0);
  // `ringArea` gives twice the area, so this is about the mean width of a long strip.
  const area = rings.reduce((sum, ring) => sum + ringArea(ring), 0);
  if (area / around >= leastGap) return false;
  return edges.every(([a, b]) => {
    const length = distance(a, b);
    if (length < leastGap) return true;
    const inward = scale(left(sub(b, a)), 1 / length);
    return [0.02, 0.5, 0.98].every((t) => {
      const from = add(a, scale(sub(b, a), t));
      const across = boundaryStations(from, inward, rings);
      const width = Math.min(...across.filter((at) => at > 1e-9));
      // Near the tip of a wedge, the other side can be too close to find.
      return width < leastGap || width === Number.POSITIVE_INFINITY;
    });
  });
}

/**
 * The lines along which a roof bends, and along which it meets the flat top of something beneath
 * it. The order of the surfaces in a cell is then the same all over it.
 */
export function bends(
  { lod }: Context,
  roofs: readonly RoofSurface[],
  layers: readonly Pick<Layer, "ring" | "box" | "top">[],
): [Point, Point][] {
  return roofs.flatMap(({ outline, planes = [] }) => {
    const ring = outlinePoints(outline, lod);
    const box = boxOfRing(ring);
    const creases = planes.flatMap((plane, i) =>
      planes.slice(i + 1).flatMap((other) => lineWithin(plane, other, [ring])),
    );
    const tops = layers.flatMap((layer) => {
      if (!Number.isFinite(layer.top) || !boxesOverlap(layer.box, box))
        return [];
      const flat: Plane = { gradient: [0, 0], constant: layer.top as number };
      return planes.flatMap((plane) =>
        lineWithin(plane, flat, [ring, layer.ring]),
      );
    });
    return [...creases, ...tops];
  });
}

/** The parts within some rings of the line along which two planes meet. */
export function lineWithin(
  one: Plane,
  other: Plane,
  rings: Ring[],
): [Point, Point][] {
  const across = sub(one.gradient, other.gradient);
  const steepness = Math.hypot(...across);
  if (steepness < SNAP) return [];
  const normal = scale(across, 1 / steepness);
  const origin = scale(normal, (other.constant - one.constant) / steepness);
  const along: Point = [-normal[1], normal[0]];
  const stations = boundaryStations(origin, along, rings).sort((a, b) => a - b);
  return stations.slice(1).flatMap((to, i): [Point, Point][] => {
    const from = stations[i] as number;
    const at = (t: number) => add(origin, scale(along, t));
    const middle = at((from + to) / 2);
    return to - from > SNAP && rings.every((ring) => inRing(middle, ring))
      ? [[at(from), at(to)]]
      : [];
  });
}

/** The clear heights at a cell, from the lowest up. The last reaches the sky. */
function clearHeights(
  context: Context,
  p: RegionSample,
  layers: Layer[],
  spaces: PlanSpace[],
): Clear[] {
  const surfaces: Height[] = [];
  const solids: { low: Height; high: Height }[] = [];
  /** Fills the heights between two surfaces, other than those a space keeps clear. */
  const fill = (low: Height, high: Height, kept: [number, number][]) => {
    let from = low;
    for (const [base, top] of kept.sort((a, b) => a[0] - b[0])) {
      if (base >= heightOver(high, p)) break;
      if (base > heightOver(from, p)) solids.push({ low: from, high: base });
      if (top > heightOver(from, p)) from = top;
    }
    if (heightOver(high, p) > heightOver(from, p))
      solids.push({ low: from, high });
  };
  const own = spaces.filter((space) => !space.ofPlot);
  const around = spacesAt(context, p);
  const court = spaces.find((space) => space.ofPlot);
  fill(
    Number.NEGATIVE_INFINITY,
    court && own.length === 0 ? floorAt(context, court, p) : 0,
    own
      .filter((space) => floorAt(context, space, p) < 0)
      .map((space) => [
        floorAt(context, space, p),
        topAt(context.bodies.plan, space, p),
      ]),
  );
  for (const space of own) {
    const under = slabBearing(context, space, p, around);
    const floor = floorAt(context, space, p);
    if (typeof under === "number" && under < floor)
      solids.push({ low: under, high: floor });
  }
  const { plan, walls } = context.bodies;
  const bays = layers.flatMap((layer) => (layer.bays ? [layer.bays] : []));
  const cleared = (mass: PlanMass) =>
    bays
      .filter(({ arcade }) => givesWay(plan, walls, arcade, mass))
      .map(({ open }) => open);
  for (const { low, high, flat, mass } of layers) {
    if (flat) surfaces.push(low);
    else if (heightOver(high, p) > heightOver(low, p))
      fill(
        low,
        high,
        mass === undefined
          ? []
          : [...cutsAt(context, mass, p), ...cleared(mass)],
      );
  }
  // A roof can bend within the cell, so each clear height keeps between everything that is below it
  // at the sample and everything that is above it there.
  const bounds = [
    ...solids.flatMap(({ low, high }) => [low, high]),
    ...surfaces,
  ].map((height) => ({ height, z: heightOver(height, p) }));
  const levels = bounds
    .filter(({ height }) => typeof height === "number")
    .map(({ z }) => z)
    .sort((a, b) => a - b);
  const varying = bounds.filter(({ height }) => typeof height !== "number");
  const between = (from: number, to: number): Clear => {
    const below = varying.filter(({ z }) => z <= from + SNAP);
    const above = varying.filter(({ z }) => z >= to - SNAP && z < Infinity);
    return {
      foot: chosen(Math.max, [
        levels.findLast((z) => z <= from + SNAP) ?? Number.NEGATIVE_INFINITY,
        ...below.map(({ height }) => height),
      ]),
      head: chosen(Math.min, [
        levels.find((z) => z >= to - SNAP) ?? Number.POSITIVE_INFINITY,
        ...above.map(({ height }) => height),
      ]),
      sky: to === Number.POSITIVE_INFINITY,
      open: false,
    };
  };
  solids.sort((a, b) => heightOver(a.low, p) - heightOver(b.low, p));
  const clear: Clear[] = [];
  let foot = Number.NEGATIVE_INFINITY;
  for (const [low, high] of [
    ...solids.map(
      (s) => [heightOver(s.low, p), heightOver(s.high, p)] as const,
    ),
    [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY] as const,
  ]) {
    if (low > foot + SNAP && foot > Number.NEGATIVE_INFINITY) {
      const inside = surfaces
        .map((height) => heightOver(height, p))
        .filter((z) => z > foot + SNAP && z < low - SNAP)
        .sort((a, b) => a - b);
      [foot, ...inside].forEach((from, i) => {
        clear.push(between(from, inside[i] ?? low));
      });
    }
    foot = Math.max(foot, high);
  }
  return clear;
}

/** Finds the cell on the right of a directed edge, or nothing where the edge faces the outdoors. */
function neighboursOf(
  cells: ReadonlyMap<Face, Cell>,
): (a: Point, b: Point) => Face | undefined {
  const adjoining = adjoiningCells([...cells.keys()]);
  const cellsNear = nearby([...cells.values()]);
  return (a, b) => {
    const beside = adjoining(a, b);
    const length = distance(a, b);
    if (beside !== undefined || length === 0) return beside;
    // The arrangement leaves out cells of almost no area, so look for the cell beyond one.
    const past = scale(right(sub(b, a)), (10 * SNAP) / length);
    const p = add(scale(add(a, b), 0.5), past);
    for (const { face, box } of cellsNear([...p, ...p]))
      if (holdsPoint(box, p) && inFace(p, face)) return face;
    return undefined;
  };
}

function holdsPoint(box: Cell["box"], [x, y]: Point): boolean {
  return box[0] <= x && x <= box[2] && box[1] <= y && y <= box[3];
}

/** Marks every clear height that a chain of gaps joins to the sky as open. */
function flood(
  cells: ReadonlyMap<Face, Cell>,
  across: (a: Point, b: Point) => Face | undefined,
): void {
  const outdoors: Clear = {
    foot: 0,
    head: Number.POSITIVE_INFINITY,
    sky: true,
    open: true,
  };
  // Each clear height that is open, and the one outside a strip that it opens from.
  const queue: [Face, Clear, Clear][] = [];
  const reach = (face: Face, to: Clear, from: Clear, source: Clear) => {
    if (!cells.get(face)?.thin) {
      if (to.open) return;
      to.open = true;
      queue.push([face, to, to]);
      return;
    }
    to.parts ??= new Map();
    if (to.parts.has(source)) return;
    const part: Clear = {
      foot: chosen(Math.max, [from.foot, to.foot]),
      head: chosen(Math.min, [from.head, to.head]),
      sky: from.sky && to.sky,
      open: true,
    };
    to.parts.set(source, part);
    queue.push([face, part, source]);
  };
  // The edges of a cell that are long enough for a gap, each with points along it and what is beyond.
  const edges = new Map<Face, { points: Point[]; beside?: Face }[]>();
  const edgesOf = (face: Face) => {
    let found = edges.get(face);
    if (found === undefined) {
      found = [face.outer, ...face.holes]
        .flatMap((ring) =>
          ring.map((a, i): [Point, Point] => [
            a,
            ring[(i + 1) % ring.length] as Point,
          ]),
        )
        .filter(([a, b]) => distance(a, b) >= leastGap)
        .map(([a, b]) => ({
          points: [0.02, 0.25, 0.5, 0.75, 0.98].map((t) =>
            add(a, scale(sub(b, a), t)),
          ),
          beside: across(a, b),
        }));
      edges.set(face, found);
    }
    return found;
  };
  for (const { face, clear, thin } of cells.values())
    for (const c of clear)
      if (
        (c.sky && !thin) ||
        edgesOf(face).some(
          ({ points, beside }) =>
            beside === undefined && meet(c, outdoors, points),
        )
      )
        reach(face, c, outdoors, outdoors);
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    const [face, from, source] = next;
    for (const { points, beside } of edgesOf(face)) {
      if (beside === undefined) continue;
      for (const to of cells.get(beside)?.clear ?? [])
        if (!to.open && meet(from, to, points)) reach(beside, to, from, source);
    }
  }
}

/** Whether two clear heights have a gap between them at any of some points along the edge they share. */
function meet(one: Clear, other: Clear, points: readonly Point[]): boolean {
  const apart = (p: Point) => {
    const foot = Math.max(heightOver(one.foot, p), heightOver(other.foot, p));
    const head = Math.min(heightOver(one.head, p), heightOver(other.head, p));
    return head - foot >= leastGap;
  };
  const varies = [one.foot, other.foot, one.head, other.head].some(
    (height) => typeof height !== "number",
  );
  return varies ? points.some(apart) : apart(points[0] as Point);
}
