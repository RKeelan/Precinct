/**
 * The bays of each arcade and the openings in them (building.md, Arcades and colonnades).
 *
 * Each bay's opening spans between the faces of the two things that bound it: a support on a
 * division line, a respond against the wall the edge ends at, or that wall's face. A wall's face is
 * where the arcade's centreline leaves the wall's body, each body running to the node as the
 * junction rule has it. Where no wall meets an end, a support stands on the end line.
 *
 * All the openings spring from the springing of the widest. Where the arcade states no rise, the
 * widest opening's head fixes it, as a hole's head does: half the span for a round head, and 0.866
 * of it for a pointed one.
 */

import { stationAt } from "../model/edges.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import type { Arcade, Id } from "../model/types.ts";
import { cross, dot, type Point, scale } from "../model/vector.ts";
import type { Plan } from "../walls/plan.ts";
import type { ArcadeStanding, Walls } from "../walls/types.ts";
import type { NodeSlice } from "./junctions.ts";
import type { ArcadeBays, Bay, Body } from "./types.ts";

/** An arcade's bay whose opening has no span, for a finding. */
export interface Spanless {
  bay: string;
  space: Id;
  edge: number;
}

/** How far a wall's body reaches along a centreline leaving a node in direction `ray`. */
function reachAlong(tangent: Point, half: number, ray: Point): number {
  if (dot(tangent, ray) < -1e-9) return 0;
  const across = Math.abs(cross(tangent, ray));
  return across < 1e-9 ? 0 : half / across;
}

/**
 * How far from a node the walls that meet an arcade's edge there reach along it, through the
 * heights of its openings, or `undefined` where no wall meets it.
 */
function wallFace(
  slices: NodeSlice[],
  bodies: Body[],
  own: Set<number>,
  ray: Point,
  low: number,
  high: number,
): number | undefined {
  let face: number | undefined;
  for (const slice of slices) {
    if (Math.min(slice.top, high) - Math.max(slice.base, low) <= TOLERANCE) {
      continue;
    }
    for (const reach of slice.reaches) {
      const body = bodies[reach.body] as Body;
      if (own.has(body.stretch)) continue;
      if (body.is !== "wall") continue;
      const along = reachAlong(reach.faces.tangent, reach.faces.half, ray);
      face = Math.max(face ?? 0, along);
    }
  }
  return face;
}

/** The width a support takes along its edge. */
function supportWidth(arcade: Arcade): number {
  return "diameter" in arcade.support
    ? arcade.support.diameter
    : arcade.support.width;
}

/** The rise of the widest opening, where the arcade does not state it. */
function riseOf(arcade: Arcade, span: number): number {
  if (arcade.rise !== undefined) return arcade.rise;
  if (arcade.head === "round") return span / 2;
  if (arcade.head === "pointed") return 0.866 * span;
  return 0;
}

/** The bays of every arcade, and the bays whose openings have no span. */
export function arcadeBays(
  plan: Plan,
  walls: Walls,
  bodies: Body[],
  slices: NodeSlice[],
): { arcades: ArcadeBays[]; spanless: Spanless[] } {
  const found = new Map<
    string,
    { standing: ArcadeStanding; stretches: Set<number> }
  >();
  for (const body of bodies) {
    const band = walls.stretches[body.stretch]?.bands[body.band];
    if (band?.stands.is !== "arcade") continue;
    const { source } = band.stands;
    const key = `${source.space}:${source.edge}`;
    const entry = found.get(key) ?? {
      standing: band.stands,
      stretches: new Set(),
    };
    entry.stretches.add(body.stretch);
    found.set(key, entry);
  }
  const byNode = new Map<number, NodeSlice[]>();
  for (const slice of slices) {
    const list = byNode.get(slice.node) ?? [];
    list.push(slice);
    byNode.set(slice.node, list);
  }
  const arcades: ArcadeBays[] = [];
  const spanless: Spanless[] = [];
  for (const [name, { standing, stretches }] of found) {
    const { space: spaceId, edge: edgeNumber } = standing.source;
    const space = plan.spaceById.get(spaceId);
    const edge = space?.outline[edgeNumber];
    if (space === undefined || edge === undefined) continue;
    const { arcade } = standing;
    const nodes = edgeNodes(walls, spaceId, edgeNumber, edge.length);
    const high = standing.springing ?? standing.crown;
    const faceAt = (node: number | undefined, ray: Point) =>
      node === undefined
        ? undefined
        : wallFace(
            byNode.get(node) ?? [],
            bodies,
            stretches,
            ray,
            standing.sill,
            high,
          );
    const startFace = faceAt(nodes.start, stationAt(edge, 0).tangent);
    const endFace = faceAt(
      nodes.end,
      scale(stationAt(edge, edge.length).tangent, -1),
    );
    const half = supportWidth(arcade) / 2;
    const projection = arcade.respond?.projection ?? 0;
    const bound = (face: number | undefined) =>
      face === undefined ? half : face + projection;
    const lines = arcade.division.lines;
    const spans: { number: number; from: number; to: number }[] = [];
    for (let k = 1; k < lines.length; k++) {
      const a = lines[k - 1];
      const b = lines[k];
      if (a === undefined || b === undefined) continue;
      const from = k === 1 ? a.at + bound(startFace) : a.at + half;
      const to = k === lines.length - 1 ? b.at - bound(endFace) : b.at - half;
      spans.push({ number: a.number, from, to });
    }
    const widest = Math.max(0, ...spans.map((s) => s.to - s.from));
    const rise = riseOf(arcade, widest);
    const springing = standing.springing ?? standing.crown - rise;
    const bays: Bay[] = spans.map((s) => {
      const span = s.to - s.from;
      const bay = `${name}:bay-${s.number}`;
      if (span <= TOLERANCE)
        spanless.push({ bay, space: spaceId, edge: edgeNumber });
      return {
        number: s.number,
        name: bay,
        from: s.from,
        to: s.to,
        crown:
          springing + (widest > 0 ? (rise * Math.max(0, span)) / widest : 0),
      };
    });
    arcades.push({
      name,
      space: spaceId,
      edge: edgeNumber,
      freeStart: startFace === undefined,
      freeEnd: endFace === undefined,
      springing,
      bays,
    });
  }
  return { arcades, spanless };
}

/** The nodes at the start and the end of a space's edge. */
export function edgeNodes(
  walls: Walls,
  space: Id,
  edge: number,
  length: number,
): { start?: number; end?: number } {
  const nodes: { start?: number; end?: number } = {};
  for (const s of walls.stretches) {
    for (const e of s.edges) {
      if (e.space !== space || e.edge !== edge) continue;
      if (e.from <= TOLERANCE) nodes.start = e.reversed ? s.end : s.start;
      if (e.to >= length - TOLERANCE) nodes.end = e.reversed ? s.start : s.end;
    }
  }
  return nodes;
}
