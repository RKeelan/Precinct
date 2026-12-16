/**
 * The runs on of free-standing walls' paths. A path that ends within the body of another wall, or
 * on its face, joins that wall as if it ran on to the wall's centreline (building.md, Free-standing
 * walls). Each such end is continued on, straight along a segment or round an arc, to the nearest
 * point where it meets the centreline of a wall whose body holds the end. The segment at that end
 * of the path is lengthened to reach it, so the path and its continuation are one centreline.
 */

import { type Edge, partBetween } from "../model/edges.ts";
import { distanceAlong, distanceTo } from "../model/region.ts";
import { meetings } from "../model/shape.ts";
import { coincide, TOLERANCE } from "../model/tolerance.ts";
import type { Id } from "../model/types.ts";
import type { GraphStretch } from "./graph.ts";
import type { PlanWall } from "./plan.ts";
import type { Band, Stretch } from "./types.ts";

/** The thickness of what stands in a band, or 0 where nothing does: an arcade's wall, or else its supports' depth. */
export function thicknessOf(band: Band): number {
  const { stands } = band;
  if (stands.is === "open") return 0;
  if (stands.is === "wall") return stands.wall.thickness;
  const { arcade } = stands;
  if (arcade.wall !== undefined) return arcade.wall.thickness;
  return "diameter" in arcade.support
    ? arcade.support.diameter
    : arcade.support.depth;
}

/** How far a straight end is continued in search of a centreline. */
const REACH = 1e3;

/** A free-standing wall's path, with the segments at its ends lengthened where they are continued. */
export interface ContinuedPath {
  edges: Edge[];
  /** How far the first segment now starts before the path's start. */
  lead: number;
}

/**
 * The paths of free-standing walls continued to the walls they end in, worked out from the
 * stretches and their walls as they are without them. `stretches` and `derived` are the same
 * stretches, as the graph cuts them and with their walls. Only the walls whose paths are
 * continued are included.
 */
export function continuedPaths(
  walls: PlanWall[],
  stretches: GraphStretch[],
  derived: Stretch[],
): Map<Id, ContinuedPath> {
  const continued = new Map<Id, ContinuedPath>();
  for (const wall of walls) {
    const first = wall.edges[0];
    const last = wall.edges[wall.edges.length - 1];
    if (first === undefined || last === undefined) continue;
    if (coincide(first.start, last.end)) continue;
    const others = stretches.flatMap((s, index) =>
      s.pieces.some((p) => p.owner.sort === "wall" && p.owner.id === wall.id)
        ? []
        : [{ edge: s.edge, stretch: derived[index] }],
    );
    /** How far past the end of `edge`, or before its start, the path runs on to a centreline. */
    const runOn = (edge: Edge, atStart: boolean): number | undefined => {
      const point = atStart ? edge.start : edge.end;
      if (others.some((o) => distanceTo(o.edge, point) <= TOLERANCE)) {
        return undefined;
      }
      const room =
        edge.shape === "segment"
          ? REACH
          : edge.radius * (2 * Math.PI - Math.abs(edge.sweep)) * 0.999;
      const ahead = atStart
        ? partBetween(edge, -room, 0)
        : partBetween(edge, edge.length, edge.length + room);
      let nearest: number | undefined;
      for (const other of others) {
        const half =
          Math.max(0, ...(other.stretch?.bands ?? []).map(thicknessOf)) / 2;
        if (half === 0 || distanceTo(other.edge, point) > half + TOLERANCE) {
          continue;
        }
        for (const meeting of meetings(ahead, other.edge)) {
          const along = distanceAlong(ahead, meeting);
          const reach = atStart ? room - along : along;
          if (reach > TOLERANCE && (nearest === undefined || reach < nearest)) {
            nearest = reach;
          }
        }
      }
      return nearest;
    };
    const lead = runOn(first, true);
    const edges = [...wall.edges];
    if (lead !== undefined) {
      edges[0] = partBetween(first, -lead, first.length);
    }
    const end = edges.length - 1;
    const tail = runOn(last, false);
    const lastEdge = edges[end] as Edge;
    if (tail !== undefined) {
      edges[end] = partBetween(lastEdge, 0, lastEdge.length + tail);
    }
    if (lead !== undefined || tail !== undefined) {
      continued.set(wall.id, { edges, lead: lead ?? 0 });
    }
  }
  return continued;
}
