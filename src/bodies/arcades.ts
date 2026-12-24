/**
 * The bays of each arcade and the openings in them (building.md, Arcades and colonnades).
 *
 * Each bay's opening spans between the faces of the two things that bound it: a support on a
 * division line, a respond against the wall the edge ends at, or that wall's face. A wall's face is
 * where the arcade's centreline leaves the wall's body, each body running to the node as the
 * junction rule has it. `arcade-ends.ts` settles the ends that no such wall bounds.
 *
 * All the openings spring from the springing of the widest. Where the arcade states no rise, the
 * widest opening's head fixes it, as a hole's head does: half the span for a round head, and 0.866
 * of it for a pointed one.
 */

import { TOLERANCE } from "../model/tolerance.ts";
import type { Arcade, Id } from "../model/types.ts";
import { thicknessOf } from "../walls/extensions.ts";
import type { Plan } from "../walls/plan.ts";
import type { ArcadeStanding, Band, Walls } from "../walls/types.ts";
import {
  type Bounds,
  endBounds,
  endOfArcade,
  type MasonryAt,
  type Row,
} from "./arcade-ends.ts";
import type { NodeSlice } from "./junctions.ts";
import type { ArcadeBays, Bay, Body } from "./types.ts";

/** An arcade's bay whose opening has no span, for a finding. */
export interface Spanless {
  bay: string;
  space: Id;
  edge: number;
}

/** An arcade whose head takes a greater rise from its span than the arcade has height for. */
export interface TooTall {
  space: Id;
  edge: number;
  rise: number;
  height: number;
}

/**
 * The name of the arcade that a stretch belongs to. An arcade can run along several stretches, each
 * with a name of its own.
 */
export function arcadeName({ source }: ArcadeStanding): string {
  return `${source.space}:${source.edge}`;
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

/** The bays of every arcade, with the bays that have no span and the arcades with too tall a head. */
export function arcadeBays(
  plan: Plan,
  walls: Walls,
  bodies: Body[],
  slices: NodeSlice[],
  masonryAt: MasonryAt,
): { arcades: ArcadeBays[]; spanless: Spanless[]; tooTall: TooTall[] } {
  const found = new Map<
    string,
    { standing: ArcadeStanding; stretches: Set<number> }
  >();
  for (const body of bodies) {
    const band = walls.stretches[body.stretch]?.bands[body.band];
    if (band?.stands.is !== "arcade") continue;
    const key = arcadeName(band.stands);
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
  const spanless: Spanless[] = [];
  const tooTall: TooTall[] = [];
  const rows = [...found.values()].flatMap(({ standing, stretches }) => {
    const { space: spaceId, edge: edgeNumber } = standing.source;
    const space = plan.spaceById.get(spaceId);
    const edge = space?.outline[edgeNumber];
    if (space === undefined || edge === undefined) return [];
    const [first] = stretches;
    const band = walls.stretches[first as number]?.bands.find(
      ({ stands }) =>
        stands.is === "arcade" && arcadeName(stands) === arcadeName(standing),
    );
    return [
      {
        name: arcadeName(standing),
        standing,
        arcade: standing.arcade,
        space: spaceId,
        edgeNumber,
        edges: space.outline.length,
        edge,
        thickness: thicknessOf(band as Band),
        sill: standing.sill,
        high: standing.springing ?? standing.crown,
        stretches,
        nodes: edgeNodes(walls, spaceId, edgeNumber, edge.length),
      },
    ];
  });
  const bounds = endBounds(rows, byNode, bodies, masonryAt);
  const sprung = rows.map((row, i) => {
    const { name, standing, arcade } = row;
    const { start, end } = bounds[i] as Bounds;
    const half = supportWidth(arcade) / 2;
    const lines = arcade.division.lines;
    const spans: { number: number; from: number; to: number }[] = [];
    for (let k = 1; k < lines.length; k++) {
      const a = lines[k - 1];
      const b = lines[k];
      if (a === undefined || b === undefined) continue;
      const from = a.at + (k === 1 ? start.bound : half);
      const to = b.at - (k === lines.length - 1 ? end.bound : half);
      spans.push({ number: a.number, from, to });
    }
    const widest = Math.max(0, ...spans.map((s) => s.to - s.from));
    const rise = riseOf(arcade, widest);
    const springing = standing.springing ?? standing.crown - rise;
    const place = { space: row.space, edge: row.edgeNumber };
    if (arcade.rise === undefined && springing < standing.sill - TOLERANCE)
      tooTall.push({ ...place, rise, height: arcade.height });
    const bays: Bay[] = spans.map((s) => {
      const span = s.to - s.from;
      const bay = `${name}:bay-${s.number}`;
      if (span <= TOLERANCE) spanless.push({ bay, ...place });
      return {
        number: s.number,
        name: bay,
        from: s.from,
        to: s.to,
        crown:
          springing + (widest > 0 ? (rise * Math.max(0, span)) / widest : 0),
      };
    });
    return { name, ...place, springing, bays };
  });
  const springings = new Map<Row, number>(
    rows.map((row, i) => [row, sprung[i]?.springing ?? row.high]),
  );
  const endAt = (free: Bounds["start"]["free"]) =>
    endOfArcade(plan, free, (row) => springings.get(row) ?? row.high);
  const arcades = sprung.map((row, i): ArcadeBays => {
    const { start, end } = bounds[i] as Bounds;
    return { ...row, start: endAt(start.free), end: endAt(end.free) };
  });
  return { arcades, spanless, tooTall };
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
