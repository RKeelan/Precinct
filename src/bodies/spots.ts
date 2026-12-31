/** Where a thing placed on an edge lies on the stretches, and what lies about it. */

import { type Edge, segment, stationAt } from "../model/edges.ts";
import { meetings } from "../model/shape.ts";
import { placePoint } from "../model/region.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import type { Face } from "../format/building.ts";
import type { Id } from "../model/types.ts";
import { add, dot, left, type Point, scale, sub } from "../model/vector.ts";
import { type Box, boxOf } from "../walls/box.ts";
import type { PlanSpace, PlanWall } from "../walls/plan.ts";
import { heightAt } from "../walls/profiles.ts";
import type { Band, Side, Stretch } from "../walls/types.ts";
import { thicknessOf } from "../walls/extensions.ts";
import { boxesMeet, type Layout, shared, sliceAt } from "./layout.ts";
import { cavityAt, topAt } from "./interiors.ts";
import { cutsMass } from "../walls/plan.ts";

/** A place on an edge of a space or a segment of a free-standing wall's path. */
export interface Spot {
  /** The edge or segment, in the plot's frame. */
  edge: Edge;
  /** The stretch that holds the place, and the distance along it. */
  stretch: number;
  at: number;
  /** A distance along the edge as a distance along the stretch. */
  toStretch: (d: number) => number;
  /** The side of the stretch the space lies on, or the side the path's left faces. */
  near: Side;
  /** The height of the holder's zero in the plot's z. */
  datum: number;
  space?: PlanSpace;
  wall?: PlanWall;
}

/** The side opposite `side`. */
export function opposite(side: Side): Side {
  return side === "left" ? "right" : "left";
}

/** The side of the stretch a face named for an edge or a path lies on. */
export function sideOf(spot: Spot, face: Face): Side {
  return face === "inside" || face === "left" ? spot.near : opposite(spot.near);
}

const keyOf = (on: Id, edge: number) => `${edge} ${on}`;

const stretchesByEdge = new WeakMap<Stretch[], Map<string, number[]>>();

/** The stretches, in order, that an edge of a space or a segment of a free-standing wall runs over. */
function stretchesOn(stretches: Stretch[], on: Id, edge: number): number[] {
  let byEdge = stretchesByEdge.get(stretches);
  if (byEdge === undefined) {
    byEdge = new Map();
    for (const [index, { edges, freeWall }] of stretches.entries()) {
      const keys = new Set(edges.map((e) => keyOf(e.space, e.edge)));
      if (freeWall !== undefined) keys.add(keyOf(freeWall.wall, freeWall.edge));
      for (const key of keys) {
        const list = byEdge.get(key);
        if (list === undefined) byEdge.set(key, [index]);
        else list.push(index);
      }
    }
    stretchesByEdge.set(stretches, byEdge);
  }
  return byEdge.get(keyOf(on, edge)) ?? [];
}

/** Where a distance along an edge of a space, or a segment of a free-standing wall's path, lies. */
export function spotOf(
  layout: Layout,
  on: Id,
  edgeNumber: number,
  at: number,
): Spot | undefined {
  const space = layout.plan.spaceById.get(on);
  const wall = layout.plan.walls.find((w) => w.id === on);
  const edge = space?.outline[edgeNumber] ?? wall?.edges[edgeNumber];
  if (edge === undefined) return undefined;
  const clamped = Math.max(0, Math.min(edge.length, at));
  const { stretches } = layout.walls;
  for (const index of stretchesOn(stretches, on, edgeNumber)) {
    const stretch = stretches[index] as Stretch;
    const along =
      space !== undefined
        ? stretch.edges.find((e) => e.space === on && e.edge === edgeNumber)
        : stretch.freeWall?.wall === on && stretch.freeWall.edge === edgeNumber
          ? stretch.freeWall
          : undefined;
    if (along === undefined) continue;
    if (clamped < along.from - TOLERANCE || clamped > along.to + TOLERANCE)
      continue;
    const length = stretch.edge.length;
    const toStretch = (d: number) =>
      along.reversed ? along.to - d : d - along.from;
    const near: Side =
      "side" in along ? along.side : along.reversed ? "right" : "left";
    const spot: Spot = {
      edge,
      stretch: index,
      at: Math.max(0, Math.min(length, toStretch(clamped))),
      toStretch,
      near,
      datum: space?.datum ?? wall?.datum ?? 0,
    };
    if (space !== undefined) spot.space = space;
    if (wall !== undefined) spot.wall = wall;
    return spot;
  }
  return undefined;
}

/** The unit vector across a stretch towards `side`, at a distance along it. */
export function across(stretch: Stretch, at: number, side: Side): Point {
  const { tangent } = stationAt(stretch.edge, at);
  const l = left(tangent);
  return side === "left" ? l : scale(l, -1);
}

/** The band of a stretch that holds a height at a distance along it, where a wall or arcade stands. */
export function standingAt(
  stretch: Stretch,
  at: number,
  z: number,
): Band | undefined {
  return stretch.bands.find(
    (b) =>
      b.stands.is !== "open" &&
      heightAt(b.base, at) <= z + TOLERANCE &&
      (b.top === undefined || z < heightAt(b.top, at) - TOLERANCE),
  );
}

/** The thickness of the wall or arcade that stands at a height at a distance along a stretch, or 0. */
export function thicknessAt(stretch: Stretch, at: number, z: number): number {
  const band = standingAt(stretch, at, z);
  return band === undefined ? 0 : thicknessOf(band);
}

/** Distance from the centreline to the exposed face on this side of the masonry. */
export function masonryFace(
  layout: Layout,
  stretch: Stretch,
  at: number,
  side: Side,
  z: number,
  half: number,
): number {
  if (stretch.edge.shape !== "segment") return half;
  const out = across(stretch, at, side);
  const face = add(stationAt(stretch.edge, at).point, scale(out, half));
  return layout.plan.masses.some(
    (mass) =>
      mass.bottom <= z &&
      z < mass.top &&
      inBox(mass.box, face) &&
      placePoint(face, mass.outline) !== "outside",
  )
    ? half + masonryReach(layout, face, out, z, true)
    : half;
}

/**
 * The ranges of heights through which masonry stands at a point: the bodies of walls and the
 * masses whose outlines hold it.
 */
export function masonryAt(
  layout: Pick<Layout, "pieces" | "plan">,
  p: Point,
): [number, number][] {
  const ranges: [number, number][] = [];
  for (const pieces of layout.pieces) {
    for (const piece of pieces) {
      if (inBox(piece.box, p) && placePoint(p, piece.outline) !== "outside") {
        ranges.push([piece.base, piece.top]);
      }
    }
  }
  for (const mass of layout.plan.masses) {
    if (inBox(mass.box, p) && placePoint(p, mass.outline) !== "outside") {
      ranges.push([mass.bottom, mass.top]);
    }
  }
  return ranges;
}

function inBox(box: Box, p: Point): boolean {
  return (
    p[0] >= box.min[0] - TOLERANCE &&
    p[0] <= box.max[0] + TOLERANCE &&
    p[1] >= box.min[1] - TOLERANCE &&
    p[1] <= box.max[1] + TOLERANCE
  );
}

/** Whether ranges of heights cover the whole of a range between them. */
export function covers(
  ranges: [number, number][],
  low: number,
  high: number,
): boolean {
  let reached = low;
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    if (a > reached + TOLERANCE) break;
    reached = Math.max(reached, b);
  }
  return reached >= high - TOLERANCE;
}

/**
 * How far masonry runs from `from` along `direction` at height `z`, through the bodies of walls
 * and the masses that stand there. It is 0 where `from` lies outside masonry.
 */
export function masonryReach(
  layout: Layout,
  from: Point,
  direction: Point,
  z: number,
  carve = false,
): number {
  const far = 100;
  const ray = segment(from, add(from, scale(direction, far)));
  const rayBox = boxOf([ray]);
  const outlines: (readonly Edge[])[] = [];
  for (const pieces of layout.pieces) {
    for (const piece of pieces) {
      if (
        piece.base <= z + TOLERANCE &&
        z <= piece.top + TOLERANCE &&
        boxesMeet(piece.box, rayBox)
      ) {
        outlines.push(piece.outline);
      }
    }
  }
  const masses = layout.plan.masses.filter(
    (mass) =>
      mass.bottom <= z + TOLERANCE &&
      z <= mass.top + TOLERANCE &&
      boxesMeet(mass.box, rayBox),
  );
  const cavities =
    carve && masses.some((mass) => mass.mode === "subtractive")
      ? layout.plan.spaces.flatMap((space) => {
          if (!masses.some((mass) => cutsMass(space, mass))) return [];
          const slice = sliceAt(layout.interiors.get(space.id), z);
          return slice === undefined ? [] : [slice.outline];
        })
      : [];
  const cuts = [0, far];
  for (const outline of [
    ...outlines,
    ...masses.map((m) => m.outline),
    ...cavities,
  ]) {
    for (const edge of outline) {
      for (const p of meetings(ray, edge))
        cuts.push(dot(sub(p, from), direction));
    }
  }
  cuts.sort((a, b) => a - b);
  let reach = 0;
  for (let k = 1; k < cuts.length; k++) {
    const a = cuts[k - 1] as number;
    const b = cuts[k] as number;
    if (b - a <= 1e-9) continue;
    const middle = add(from, scale(direction, (a + b) / 2));
    if (
      !outlines.some((o) => placePoint(middle, o) !== "outside") &&
      !masses.some(
        (mass) =>
          placePoint(middle, mass.outline) !== "outside" &&
          (!carve ||
            cavityAt(layout.plan, layout.interiors, middle, z, mass) ===
              undefined),
      )
    )
      break;
    reach = b;
  }
  return reach;
}

/** The spaces whose clear interiors hold a point inside them at a height. */
export function spacesAt(layout: Layout, p: Point, z: number): PlanSpace[] {
  return layout.plan.spaces.filter((space) => {
    if (!inBox(space.box, p)) return false;
    const slice = sliceAt(layout.interiors.get(space.id), z);
    if (slice === undefined) return false;
    if (placePoint(p, slice.outline) !== "inside") return false;
    return shared(space.floor, topAt(layout.plan, space, p), z, z) >= 0;
  });
}

/** A box round an outline. */
export function boxed(outline: Edge[]): { outline: Edge[]; box: Box } {
  return { outline, box: boxOf(outline) };
}
