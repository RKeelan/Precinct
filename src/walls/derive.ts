/**
 * Deriving the walls of a building model: the stretches its centrelines are cut into, the heights
 * each space governs on each, and what stands there, with the consistency findings that this makes
 * possible.
 */

import type { Finding } from "../findings.ts";
import type { BuildingModel, Sort } from "../model/types.ts";
import { near, TOLERANCE } from "../model/tolerance.ts";
import { holds } from "./box.ts";
import {
  band,
  emptyEntry,
  entryFeature,
  entryPath,
  keep,
  standIn,
} from "./entries.ts";
import {
  bandsOf,
  freeWallTop,
  type Governed,
  governed,
  type Range,
  split,
} from "./govern.ts";
import {
  adjacency,
  buildGraph,
  type Centreline,
  type GraphStretch,
  type Piece,
} from "./graph.ts";
import { checkOpenings, placeOpenings } from "./opening-checks.ts";
import { type Plan, type PlanWall, planOf } from "./plan.ts";
import {
  level,
  linear,
  lowest,
  type Profile,
  somewhereAbove,
} from "./profiles.ts";
import type { Report } from "./report.ts";
import { checkSpaces } from "./space-checks.ts";
import {
  type EdgeSpace,
  surroundingsOf,
  type Surroundings,
} from "./surroundings.ts";
import type {
  Band,
  Stretch,
  StretchEdge,
  Walls,
  WallStanding,
} from "./types.ts";

export interface DeriveResult {
  walls: Walls;
  /** The consistency findings about the walls, the roofs and the spaces they bound. */
  findings: Finding[];
}

/** Derives the walls of a building model. */
export function deriveWalls(model: BuildingModel): DeriveResult {
  const plan = planOf(model);
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const report: Report = (feature, path, message) => {
    const key = `${path}\u0000${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ category: "consistency", message, feature, path });
  };
  const centrelines: Centreline[] = [
    ...plan.spaces.flatMap((s) =>
      s.outline.map((edge, i) => ({
        owner: { sort: "space" as const, id: s.id, edge: i },
        edge,
      })),
    ),
    ...plan.walls.flatMap((w) =>
      w.edges.map((edge, i) => ({
        owner: { sort: "wall" as const, id: w.id, edge: i },
        edge,
      })),
    ),
  ];
  const graph = buildGraph(centrelines, [
    ...plan.roofs.flatMap((r) => r.outline),
    ...plan.masses.flatMap((m) => m.outline),
  ]);
  const numbers = numberPieces(graph.stretches);
  const stretches = graph.stretches.map((s) =>
    deriveStretch(plan, s, numbers, report),
  );
  const placed = placeOpenings(plan, stretches);
  const walls: Walls = {
    nodes: graph.nodes,
    adjacency: adjacency(graph),
    stretches,
    openings: placed.map((p) => p.place),
  };
  checkSpaces(plan, report);
  checkOpenings(placed, report);
  return { walls, findings };
}

/** The sorts of feature the walls are derived from. */
const sources: ReadonlySet<Sort> = new Set(["space", "wall", "mass", "roof"]);

/**
 * The consistency findings about the walls of a model, or none where a space, free-standing wall,
 * mass or roof did not resolve: the walls are derived from those, and would be wrong without them.
 */
export function checkWalls(model: BuildingModel): Finding[] {
  for (const entry of model.features.values()) {
    if (sources.has(entry.sort) && !entry.resolved) return [];
  }
  return deriveWalls(model).findings;
}

/** For each piece, its number along its owner's edge, counted from the edge's start, and how many there are. */
function numberPieces(
  stretches: GraphStretch[],
): Map<Piece, { number: number; count: number }> {
  const byEdge = new Map<string, Piece[]>();
  for (const stretch of stretches) {
    for (const piece of stretch.pieces) {
      const key = `${piece.owner.sort}:${piece.owner.id}:${piece.owner.edge}`;
      const list = byEdge.get(key) ?? [];
      list.push(piece);
      byEdge.set(key, list);
    }
  }
  const numbers = new Map<Piece, { number: number; count: number }>();
  for (const list of byEdge.values()) {
    list.sort((a, b) => a.from - b.from);
    for (const [number, piece] of list.entries()) {
      numbers.set(piece, { number, count: list.length });
    }
  }
  return numbers;
}

function deriveStretch(
  plan: Plan,
  stretch: GraphStretch,
  numbers: Map<Piece, { number: number; count: number }>,
  report: Report,
): Stretch {
  const edges: StretchEdge[] = [];
  const edgeSpaces: EdgeSpace[] = [];
  for (const piece of stretch.pieces) {
    const space = plan.spaceById.get(piece.owner.id);
    if (piece.owner.sort !== "space" || space === undefined) continue;
    const { number, count } = numbers.get(piece) ?? { number: 0, count: 1 };
    const name = `${piece.owner.id}:${piece.owner.edge}${count > 1 ? `:stretch-${number}` : ""}`;
    const edge: StretchEdge = {
      space: piece.owner.id,
      edge: piece.owner.edge,
      side: piece.reversed ? "right" : "left",
      reversed: piece.reversed,
      from: piece.from,
      to: piece.to,
      number,
      count,
      name,
    };
    edges.push(edge);
    edgeSpaces.push({ space, side: edge.side, edge });
  }
  const around = surroundingsOf(plan, stretch.edge, edgeSpaces);
  const spaces = edgeSpaces.map((e) => governed(around, e));
  for (const space of spaces) {
    if (emptyEntry(space)) {
      report(
        entryFeature(space),
        entryPath(space),
        "the wall's top is not above its base",
      );
    }
  }
  const result: Stretch = {
    start: stretch.start,
    end: stretch.end,
    edge: stretch.edge,
    edges,
    roofs: around.roofs
      .map(({ roof, on, surface }) => ({ roof: roof.id, on, surface }))
      .sort((a, b) => (a.roof < b.roof ? -1 : a.roof > b.roof ? 1 : 0)),
    bands: [],
  };
  const piece = stretch.pieces.find((p) => p.owner.sort === "wall");
  const wall = piece && plan.walls.find((w) => w.id === piece.owner.id);
  if (piece !== undefined && wall !== undefined) {
    result.freeWall = {
      wall: wall.id,
      edge: piece.owner.edge,
      reversed: piece.reversed,
      from: piece.from,
      to: piece.to,
    };
    for (const space of spaces) {
      const entry = space.space.space.edges[space.edge.edge];
      if (typeof entry === "object" && entry !== null) {
        report(
          entryFeature(space),
          entryPath(space),
          `the edge lies along free-standing wall "${wall.id}", so its entry must be null or "open"`,
        );
      }
    }
    result.bands = freeWallBands(plan, around, spaces, wall, piece, report);
  } else {
    result.bands = bandsOf(spaces, around.length, false).flatMap((raw) =>
      standIn(raw, report),
    );
  }
  return result;
}

/**
 * The foot of a free-standing wall that states none: the floor of the space its path starts in, or
 * the ground where it starts in none. Where it starts in more than one, as in a hall over a cellar,
 * the space is the one whose heights hold the wall's top there, or else the highest whose floor is
 * below that top. Where the wall states no top, or that leaves more than one space, the foot is
 * the lowest of their floors, and the wall must state `base`.
 */
function defaultFoot(plan: Plan, wall: PlanWall, report: Report): number {
  const start = wall.edges[0]?.start;
  if (start === undefined) return 0;
  const spaces = plan.spaces.filter(
    (s) => s.holder === wall.holder && holds(s.outline, s.box, start),
  );
  const [only] = spaces;
  if (only === undefined) return 0;
  if (spaces.length === 1) return only.floor;
  const top =
    wall.wall.top === undefined ? undefined : wall.datum + wall.wall.top.start;
  if (top !== undefined) {
    const holding = spaces.filter(
      (s) =>
        s.floor < top - TOLERANCE &&
        (s.ceilingTop === undefined || top <= s.ceilingTop + TOLERANCE),
    );
    const floors = spaces
      .map((s) => s.floor)
      .filter((floor) => floor < top - TOLERANCE);
    const highest = Math.max(...floors);
    const [held] = holding;
    if (held !== undefined && holding.length === 1) return held.floor;
    if (
      holding.length === 0 &&
      floors.filter((floor) => near(floor, highest)).length === 1
    ) {
      return highest;
    }
  }
  report(
    wall.id,
    wall.wall.path,
    "the wall's path starts in more than one space, so the wall must state its base",
  );
  return Math.min(...spaces.map((s) => s.floor));
}

/**
 * The bands of a stretch that a free-standing wall runs along: the wall from its foot to its top,
 * and open above and below it where spaces govern.
 */
function freeWallBands(
  plan: Plan,
  around: Surroundings,
  spaces: Governed[],
  wall: PlanWall,
  piece: Piece,
  report: Report,
): Band[] {
  const { length } = around;
  const offset = wall.offsets[piece.owner.edge] ?? 0;
  const [startAt, endAt] = piece.reversed
    ? [offset + piece.to, offset + piece.from]
    : [offset + piece.from, offset + piece.to];
  const along = (span: { start: number; end: number }): Profile => {
    const at = (s: number) =>
      wall.datum + span.start + ((span.end - span.start) * s) / wall.length;
    return linear(length, at(startAt), at(endAt));
  };
  const foot =
    wall.wall.base === undefined
      ? level(length, defaultFoot(plan, wall, report))
      : along(wall.wall.base);
  const top =
    wall.wall.top === undefined
      ? freeWallTop(around, lowest(foot))
      : along(wall.wall.top);
  const range: Range = { base: foot };
  if (top === undefined) {
    report(wall.id, wall.wall.path, "nothing sets the top of the wall");
  } else {
    range.top = top;
    if (!somewhereAbove(top, foot)) {
      report(
        wall.id,
        `${wall.wall.path}/top`,
        "the wall's top is not above its base",
      );
    }
  }
  const stands: WallStanding = {
    is: "wall",
    name: wall.id,
    wall: wall.wall.wall,
    source: { by: "free-wall", wall: wall.id },
  };
  const bands: (Band | undefined)[] = [];
  for (const raw of bandsOf(spaces, length, true)) {
    const governs = raw.left !== undefined || raw.right !== undefined;
    const parts = split(raw, range);
    if (governs && parts.below !== undefined) {
      bands.push(band(raw, parts.below, { is: "open" }));
    }
    if (parts.inside !== undefined) bands.push(band(raw, parts.inside, stands));
    if (governs && parts.above !== undefined) {
      bands.push(band(raw, parts.above, { is: "open" }));
    }
  }
  return keep(bands);
}
