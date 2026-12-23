/** The deck of a bridge, as the request states it and the building carries it. */

import type { CrossingRequest } from "../format/landmark.ts";
import {
  arrange,
  type Face,
  inRing,
  isSliver,
  type Ring,
  ringSegments,
} from "../layout/arrangement.ts";
import { buildingFor } from "../layout/context.ts";
import type { Vec2 } from "../look.ts";
import { near, TOLERANCE } from "../model/tolerance.ts";
import type { Id } from "../model/types.ts";
import {
  add,
  distance,
  dot,
  left,
  normalise,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";
import { absorbSlivers, hitsAlong, show } from "./rings.ts";
import type { Report, Site } from "./site.ts";
import type { LandmarkCrossing } from "./types.ts";

/** How far in from an anchor the deck is looked for. */
const WITHIN = 0.05;
/** How far past an anchor the deck may run on. */
const PAST = 0.1;
/** The highest step in a deck. */
const STEP = 0.3;
/** The height that is clear above a deck. */
const HEADROOM = 2;

/** The crossing, and the buildings that carry its deck. */
export function crossingOf(
  site: Site,
  { anchors, out, width }: CrossingRequest,
  report: Report,
): { crossing: LandmarkCrossing; bridges: Set<Id> } | undefined {
  const [first, second] = anchors;
  const ends = anchors.map(([x, y]): Point => [x, y]) as [Point, Point];
  if (distance(...ends) <= 2 * WITHIN) {
    report("/crossing/anchors", "must be two different places in plan");
    return undefined;
  }
  let faulty = false;
  const fail: Report = (...finding) => {
    faulty = true;
    report(...finding);
  };
  const along = normalise(sub(ends[0], ends[1]));
  const away: [Point, Point] = [along, scale(along, -1)];
  const directions = away.map((direction, i) => {
    const stated = out?.[i];
    if (stated === undefined) return direction;
    const length = Math.hypot(...stated);
    if (length > 0 && dot(stated, direction) > 0)
      return [stated[0] / length, stated[1] / length];
    fail(`/crossing/out/${i}`, "must point away from the bridge");
    return direction;
  }) as [Vec2, Vec2];
  const bridges = new Set<Id>();
  anchors.forEach((anchor, i) => {
    const direction = away[i] as Point;
    const middle = add(ends[i] as Point, scale(direction, -WITHIN));
    const building = deckAt(site, middle, anchor[2]);
    if (building === undefined) {
      fail(`/crossing/anchors/${i}`, `no deck lies at ${show(anchor)}`);
      return;
    }
    bridges.add(building);
  });
  if (faulty) return undefined;
  checkDeck(site, bridges, anchors, width, fail);
  if (faulty) return undefined;
  return {
    crossing: { anchors: [first, second], out: directions, width },
    bridges,
  };
}

/** Checks that the deck runs from one anchor to the other at the stated width, and ends at each. */
function checkDeck(
  site: Site,
  bridges: ReadonlySet<Id>,
  anchors: CrossingRequest["anchors"],
  width: number,
  report: Report,
): void {
  const [a, b] = anchors.map(([x, y]): Point => [x, y]) as [Point, Point];
  const along = normalise(sub(b, a));
  const { way, corners } = strip(
    add(a, scale(along, WITHIN)),
    sub(b, scale(along, WITHIN)),
    width / 2 - TOLERANCE,
  );
  const deck = deckFrom(
    site,
    bridges,
    anchors[0],
    add(a, scale(along, WITHIN)),
    [way, ...corners.flat()],
  );
  const last = sub(b, scale(along, WITHIN));
  if (
    !deck.some(
      ({ face, heights }) =>
        inFace(last, face) && heights.some((z) => near(z, anchors[1][2])),
    )
  ) {
    report(
      "/crossing/anchors/1",
      `no deck joins ${show(anchors[1])} to the other anchor`,
    );
    return;
  }
  const short = (ring: Ring) =>
    deck.find(
      ({ face, heights }) =>
        heights.length === 0 && !isSliver(face) && inRing(face.sample, ring),
    )?.face.sample;
  const missing =
    short(way) ??
    corners
      .map((sides) => sides.map(short))
      .find((sides) => !sides.includes(undefined))?.[0];
  if (missing !== undefined)
    report(
      "/crossing/width",
      `the deck is narrower than ${width} m near ${show(missing)}`,
    );
  [scale(along, -1), along].forEach((outward, i) => {
    const past = add([a, b][i] as Point, scale(outward, PAST));
    const on = deck.some(
      ({ face, heights }) =>
        heights.length > 0 &&
        !isSliver(face) &&
        (inFace(past, face) || hitsAlong(past, outward, face.outer).length > 0),
    );
    if (on)
      report(
        `/crossing/anchors/${i}`,
        `the deck carries on beyond ${show(anchors[i] as [number, number, number])}`,
      );
  });
}

/**
 * The way over a deck: all of its width, less a corner on either side of each end that a skew of up
 * to 45 degrees cuts off. A skew end cuts off one corner of the two.
 */
function strip(
  a: Point,
  b: Point,
  half: number,
): { way: Ring; corners: [Ring, Ring][] } {
  const length = distance(a, b);
  const along = normalise(sub(b, a));
  const depth = Math.min(half, 0.45 * length);
  const at = (t: number, side: number) =>
    add(add(a, scale(along, t)), scale(left(along), side));
  return {
    way: [
      a,
      at(depth, -half),
      at(length - depth, -half),
      b,
      at(length - depth, half),
      at(depth, half),
    ],
    corners: [
      [
        [a, at(0, -half), at(depth, -half)],
        [a, at(depth, half), at(0, half)],
      ],
      [
        [b, at(length - depth, -half), at(length, -half)],
        [b, at(length, half), at(length - depth, half)],
      ],
    ],
  };
}

/** A cell of the plan, with the heights of the deck in it. */
interface DeckCell {
  face: Face;
  heights: number[];
}

/**
 * The cells of the plan, cut along `lines`, with the deck that can be reached from an anchor over
 * the floors and masonry of the bridge.
 */
function deckFrom(
  site: Site,
  bridges: ReadonlySet<Id>,
  anchor: readonly [number, number, number],
  start: Point,
  lines: Ring[],
): DeckCell[] {
  const bridge = builtBy(site, bridges);
  const faces = arrange(
    ringSegments([
      ...bridge.floors.flatMap(({ outer, holes }) => [outer, ...holes]),
      ...bridge.parts.map((part) => part.ring),
      ...lines,
    ]),
  );
  const surfaces = absorbSlivers(
    faces,
    faces.map(({ sample }) => decksAt(bridge, sample)),
    [],
  );
  const beside = new Map<Point, Map<Point, number>>();
  const sides = faces.map(({ outer, holes }) =>
    [outer, ...holes].flatMap((ring) =>
      ring.map((p, k): [Point, Point] => [
        p,
        ring[(k + 1) % ring.length] as Point,
      ]),
    ),
  );
  sides.forEach((pairs, i) => {
    for (const [p, q] of pairs)
      beside.set(p, (beside.get(p) ?? new Map()).set(q, i));
  });
  const deck = faces.map((face): DeckCell => ({ face, heights: [] }));
  const pending: [cell: number, height: number][] = [];
  const reach = (i: number, from: number, step: number) => {
    const { heights } = deck[i] as DeckCell;
    for (const z of surfaces[i] as number[]) {
      if (Math.abs(z - from) > step || heights.includes(z)) continue;
      heights.push(z);
      pending.push([i, z]);
    }
  };
  faces.forEach((face, i) => {
    if (inFace(start, face)) reach(i, anchor[2], TOLERANCE);
  });
  for (let next = pending.pop(); next; next = pending.pop()) {
    const [i, z] = next;
    for (const [p, q] of sides[i] as [Point, Point][]) {
      const other = beside.get(q)?.get(p);
      if (other !== undefined) reach(other, z, STEP);
    }
  }
  return deck;
}

function inFace(p: Point, { outer, holes }: Pick<Face, "outer" | "holes">) {
  return inRing(p, outer) && !holes.some((hole) => inRing(p, hole));
}

type Built = Pick<Site, "floors" | "parts">;

/** The floors and masonry of some buildings. */
function builtBy(site: Site, buildings: ReadonlySet<Id>): Built {
  return {
    floors: site.floors.filter((floor) =>
      buildings.has(buildingFor(site.context, floor.space)),
    ),
    parts: site.parts.filter((part) => buildings.has(part.building)),
  };
}

/**
 * The heights at a point of the floors and tops of masonry that can be walked on: those with no
 * other, and no masonry, close over them.
 */
function decksAt({ floors, parts }: Built, p: Point): number[] {
  const over = parts.filter((part) => inRing(p, part.ring));
  const heights = [
    ...floors.flatMap((floor) => (inFace(p, floor) ? [floor.height] : [])),
    ...over.flatMap(({ top }) => top ?? []),
  ];
  const covers = [
    ...heights.map((z): [number, number] => [z, z]),
    ...over.map(({ base = 0, top = -Infinity }): [number, number] => [
      base,
      top,
    ]),
  ];
  return heights.filter(
    (z) =>
      !covers.some(([base, top]) => base < z + HEADROOM && top > z + TOLERANCE),
  );
}

/** The building whose deck lies at a height at a point. */
function deckAt(site: Site, p: Point, z: number): Id | undefined {
  const buildings = new Set(site.parts.map((part) => part.building));
  for (const { space } of site.floors)
    buildings.add(buildingFor(site.context, space));
  return [...buildings].find((building) =>
    decksAt(builtBy(site, new Set([building])), p).some((h) => near(h, z)),
  );
}
