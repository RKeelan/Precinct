/**
 * Which rooms and lofts are open to the outdoors. The outlines of everything that stands divide the
 * plan into cells. Each cell has clear heights between its floors, masonry, ceilings and roofs, and
 * a gap between the clear heights of two neighbouring cells joins them. A place is open if a chain
 * of gaps leads from it to the sky.
 */

import { topAt } from "../bodies/interiors.ts";
import { distanceAlong } from "../model/region.ts";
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
import type { PlanMass, PlanSpace } from "../walls/plan.ts";
import type { ArcadeStanding } from "../walls/types.ts";
import { givesWay } from "./bays.ts";
import { heightAt } from "../walls/profiles.ts";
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

type Height = (p: Point) => number;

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

/** An outline that something fills between two heights, or a surface where they are the same. */
interface Layer {
  ring: Ring;
  box: ReturnType<typeof boxOfRing>;
  low: Height;
  high: Height;
  /** The highest that the top reaches, which is its height wherever it is flat. */
  top?: number;
  mass?: PlanMass;
  /** The arcade whose bays are open there, and the heights between which they are. */
  bays?: { arcade: ArcadeStanding; open: [number, number] };
}

const always =
  (z: number): Height =>
  () =>
    z;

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
        layers.filter(holds),
        spaces.filter(holds).map(({ space }) => space),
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
    const here = spaces.filter(
      (s) => boxesOverlap(s.box, box) && inRing(p, s.ring),
    );
    for (const { foot, head, sky, open } of clear) {
      // The top of a wall or a roof stands in the sky, within the outline of the space beneath.
      if (!open || sky) continue;
      const from = foot(p);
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
      if (head(p) - ceilingTop >= leastGap) lofts.add(id);
    }
  }
  return {
    rooms,
    lofts,
    at: (p, z) => {
      for (const { face, box, clear } of cells.values()) {
        if (holdsPoint(box, p) && inFace(p, face))
          return clear
            .flatMap((c) => (c.parts ? [...c.parts.values()] : [c]))
            .some((c) => c.open && c.foot(p) < z && z < c.head(p));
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
  ): Layer => ({ ...layer(outline, always(low), always(top)), top });
  return [
    ...pieces.flat().flatMap(({ body, base, top, outline }) => {
      const stretch = walls.stretches[body.stretch];
      const edge = stretch?.edge;
      const sloping = edge?.shape === "segment" && body.top;
      const low: Height = sloping
        ? (p) => Math.max(base, heightAt(body.base, distanceAlong(edge, p)))
        : always(base);
      const high: Height = sloping
        ? (p) => Math.min(top, heightAt(sloping, distanceAlong(edge, p)))
        : always(top);
      const stands = stretch?.bands[body.band]?.stands;
      if (stands?.is !== "arcade")
        return [{ ...layer(outline, low, high), top }];
      const { sill } = stands;
      const crown = crownOf(context, stands);
      return [
        {
          ...layer(outline, low, (p) => Math.min(high(p), sill)),
          bays: {
            arcade: stands,
            open: [sill, crown] as [number, number],
          },
        },
        { ...layer(outline, (p) => Math.max(low(p), crown), high), top },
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
      const height = always(top);
      return [{ ...layer(slice.outline, height, height), top }];
    }),
    ...roofs.map((roof) => {
      const height: Height = (p) => roof.heightAt(p);
      return layer(roof.outline, height, height);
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
      if (base >= high(p)) break;
      if (base > from(p)) solids.push({ low: from, high: always(base) });
      if (top > from(p)) from = always(top);
    }
    if (high(p) > from(p)) solids.push({ low: from, high });
  };
  const own = spaces.filter((space) => !space.ofPlot);
  const court = spaces.find((space) => space.ofPlot);
  fill(
    always(Number.NEGATIVE_INFINITY),
    always(court && own.length === 0 ? floorAt(context, court, p) : 0),
    own
      .filter((space) => floorAt(context, space, p) < 0)
      .map((space) => [
        floorAt(context, space, p),
        topAt(context.bodies.plan, space, p),
      ]),
  );
  for (const space of own) {
    const under = slabBearing(context, space, p);
    const floor = floorAt(context, space, p);
    if (typeof under === "number" && under < floor)
      solids.push({ low: always(under), high: always(floor) });
  }
  const { plan, walls } = context.bodies;
  const bays = layers.flatMap((layer) => (layer.bays ? [layer.bays] : []));
  const cleared = (mass: PlanMass) =>
    bays
      .filter(({ arcade }) => givesWay(plan, walls, arcade, mass))
      .map(({ open }) => open);
  for (const { low, high, mass } of layers) {
    if (low === high) surfaces.push(low);
    else if (high(p) > low(p))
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
  ].map((height) => ({ height, z: height(p) }));
  const between = (from: number, to: number): Clear => {
    const below = bounds.filter(({ z }) => z <= from + SNAP);
    const above = bounds.filter(({ z }) => z >= to - SNAP && z < Infinity);
    return {
      foot: (q) => Math.max(...below.map(({ height }) => height(q))),
      head: (q) => Math.min(...above.map(({ height }) => height(q))),
      sky: to === Number.POSITIVE_INFINITY,
      open: false,
    };
  };
  solids.sort((a, b) => a.low(p) - b.low(p));
  const clear: Clear[] = [];
  let foot = Number.NEGATIVE_INFINITY;
  for (const [low, high] of [
    ...solids.map((s) => [s.low(p), s.high(p)] as const),
    [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY] as const,
  ]) {
    if (low > foot + SNAP && foot > Number.NEGATIVE_INFINITY) {
      const inside = surfaces
        .map((height) => height(p))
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
  return (a, b) => {
    const beside = adjoining(a, b);
    const length = distance(a, b);
    if (beside !== undefined || length === 0) return beside;
    // The arrangement leaves out cells of almost no area, so look for the cell beyond one.
    const past = scale(right(sub(b, a)), (10 * SNAP) / length);
    const p = add(scale(add(a, b), 0.5), past);
    for (const { face, box } of cells.values())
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
    foot: always(0),
    head: always(Number.POSITIVE_INFINITY),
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
      foot: (p) => Math.max(from.foot(p), to.foot(p)),
      head: (p) => Math.min(from.head(p), to.head(p)),
      sky: from.sky && to.sky,
      open: true,
    };
    to.parts.set(source, part);
    queue.push([face, part, source]);
  };
  const edgesOf = ({ outer, holes }: Face) =>
    [outer, ...holes].flatMap((ring) =>
      ring.map((a, i) => [a, ring[(i + 1) % ring.length] as Point] as const),
    );
  for (const { face, clear, thin } of cells.values())
    for (const c of clear)
      if (
        (c.sky && !thin) ||
        edgesOf(face).some(
          ([a, b]) => across(a, b) === undefined && meet(c, outdoors, a, b),
        )
      )
        reach(face, c, outdoors, outdoors);
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    const [face, from, source] = next;
    for (const [a, b] of edgesOf(face)) {
      const beside = across(a, b);
      if (beside === undefined) continue;
      for (const to of cells.get(beside)?.clear ?? [])
        if (!to.open && meet(from, to, a, b)) reach(beside, to, from, source);
    }
  }
}

/**
 * Whether two clear heights have a gap between them anywhere along the edge they share. An edge
 * shorter than the least gap, such as the end of a strip, is too narrow for one.
 */
function meet(one: Clear, other: Clear, a: Point, b: Point): boolean {
  if (distance(a, b) < leastGap) return false;
  return [0.02, 0.25, 0.5, 0.75, 0.98].some((t) => {
    const p = add(a, scale(sub(b, a), t));
    const foot = Math.max(one.foot(p), other.foot(p));
    return Math.min(one.head(p), other.head(p)) - foot >= leastGap;
  });
}
