/**
 * Deriving the walls of a building model: the stretches its centrelines are cut into, the heights
 * each space governs on each, and what stands there, with the consistency findings that this makes
 * possible.
 */

import type { Finding } from "../findings.ts";
import { stationAt } from "../model/edges.ts";
import { distanceAlong } from "../model/region.ts";
import type {
  BuildingModel,
  ConstructionBand,
  Id,
  Sort,
} from "../model/types.ts";
import { near, TOLERANCE } from "../model/tolerance.ts";
import { holds } from "./box.ts";
import {
  band,
  emptyEntry,
  entryFeature,
  entryPath,
  entryRange,
  keep,
  standIn,
} from "./entries.ts";
import {
  bandsOf,
  freeWallTop,
  type Governed,
  governed,
  intersect,
  type Range,
  split,
} from "./govern.ts";
import {
  adjacency,
  buildGraph,
  type Centreline,
  type Graph,
  type GraphStretch,
  type Owner,
  type Piece,
} from "./graph.ts";
import { type ContinuedPath, continuedPaths } from "./extensions.ts";
import { checkOpenings, placeOpenings } from "./opening-checks.ts";
import { type Plan, type PlanWall, planOf } from "./plan.ts";
import {
  level,
  linear,
  lowest,
  heightAt,
  knotsOfBoth,
  type Profile,
  somewhereAbove,
} from "./profiles.ts";
import type { Report } from "./report.ts";
import { pointer } from "../model/pointer.ts";
import { checkSpaces } from "./space-checks.ts";
import { changesBearing } from "./slabs.ts";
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
  ];
  const wallLines = (continued: Map<Id, ContinuedPath>): Centreline[] =>
    plan.walls.flatMap((w) => {
      const path = continued.get(w.id);
      return (path?.edges ?? w.edges).map((edge, i) => {
        const owner: Owner = { sort: "wall", id: w.id, edge: i };
        if (i === 0 && path !== undefined && path.lead > 0) {
          owner.lead = path.lead;
        }
        return { owner, edge };
      });
    });
  const massEdges = new Map(
    plan.masses.flatMap((mass) =>
      mass.outline.map((edge) => [edge, mass] as const),
    ),
  );
  const cutters = [
    ...plan.roofs.flatMap((r) => r.outline),
    ...massEdges.keys(),
  ];
  const graphOf = (continued: Map<Id, ContinuedPath>) =>
    buildGraph(
      [...centrelines, ...wallLines(continued)],
      cutters,
      (edge, point, line) => {
        const mass = massEdges.get(edge);
        if (mass === undefined) return true;
        const { tangent } = stationAt(line, distanceAlong(line, point));
        return changesBearing(plan, mass, point, tangent);
      },
    );
  let graph = graphOf(new Map());
  if (plan.walls.length > 0) {
    // The walls a free-standing wall's path may end in are known once the stretches are.
    const before = numberPieces(graph.stretches);
    const continued = continuedPaths(
      plan.walls,
      graph.stretches,
      graph.stretches.map((s) => deriveStretch(plan, s, before, () => {})),
    );
    if (continued.size > 0) {
      graph = graphOf(continued);
    }
  }
  checkSpreadNodes(plan, graph, report);
  const numbers = numberPieces(graph.stretches);
  const changes = new Map<string, { feature: Id; found: boolean }>();
  const checkBands: CheckBands = (feature, path, bands, range) => {
    for (const [index, change] of bands.entries()) {
      const at = pointer(path, "bands", index, "from");
      const found = changes.get(at)?.found || crossesHeight(range, change.from);
      changes.set(at, { feature, found });
    }
  };
  const stretches = graph.stretches.map((s) =>
    deriveStretch(plan, s, numbers, report, checkBands),
  );
  for (const [path, { feature, found }] of changes) {
    if (!found)
      report(
        feature,
        path,
        "the construction change is outside the height of the wall",
      );
  }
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
 * The walls of a model, or `undefined` where a space, free-standing wall, mass or roof did not
 * resolve: the walls are derived from those, and would be wrong without them.
 */
export function deriveResolvedWalls(
  model: BuildingModel,
): DeriveResult | undefined {
  for (const entry of model.features.values()) {
    if (sources.has(entry.sort) && !entry.resolved) return undefined;
  }
  return deriveWalls(model);
}

/** How far apart the points joined into one node may lie before the graph reports it. */
const SPREAD = 0.01;

/**
 * Reports each node whose points lie further apart than `SPREAD`, which points each within a
 * millimetre of the next can do through a chain of others, naming the centrelines that meet there.
 */
function checkSpreadNodes(plan: Plan, graph: Graph, report: Report): void {
  for (const [node, span] of graph.spans.entries()) {
    if (span <= SPREAD) continue;
    const owners = new Map<string, Owner>();
    for (const stretch of graph.stretches) {
      if (stretch.start !== node && stretch.end !== node) continue;
      for (const { owner } of stretch.pieces) {
        owners.set(`${owner.sort}:${owner.id}`, owner);
      }
    }
    const sorted = [...owners.values()].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
    const [first] = sorted;
    if (first === undefined) continue;
    const path =
      first.sort === "space"
        ? `${plan.spaceById.get(first.id)?.space.path ?? ""}/outline`
        : `${plan.walls.find((w) => w.id === first.id)?.wall.path ?? ""}/path`;
    const names = sorted.map((o) => `"${o.id}"`).join(", ");
    report(
      first.id,
      path,
      `the centrelines of ${names} are joined at one point, but the points joined lie ${Math.round(span * 1000)} mm apart`,
    );
  }
}

/** The consistency findings about the walls of a model, or none where they cannot be derived. */
export function checkWalls(model: BuildingModel): Finding[] {
  return deriveResolvedWalls(model)?.findings ?? [];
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

type CheckBands = (
  feature: Id,
  path: string,
  bands: ConstructionBand[],
  range?: Range,
) => void;

/** Whether a height has wall both below and above it at some point along a range. */
function crossesHeight(range: Range | undefined, z: number): boolean {
  if (range?.base === undefined || range.top === undefined) return false;
  const { base, top } = range;
  const at = knotsOfBoth(base, top);
  let previous: { below: number; above: number } | undefined;
  for (const x of at) {
    const below = z - heightAt(base, x);
    const above = heightAt(top, x) - z;
    if (below > 1e-9 && above > 1e-9) return true;
    // Between knots the smaller clearance is maximised at an end or where the two agree.
    if (previous !== undefined) {
      const d0 = previous.below - previous.above;
      const d1 = below - above;
      if (
        d0 * d1 < 0 &&
        previous.below + ((below - previous.below) * d0) / (d0 - d1) > 1e-9
      ) {
        return true;
      }
    }
    previous = { below, above };
  }
  return false;
}

function deriveStretch(
  plan: Plan,
  stretch: GraphStretch,
  numbers: Map<Piece, { number: number; count: number }>,
  report: Report,
  checkBands?: CheckBands,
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
    const entry = space.space.space.edges[space.edge.edge];
    if (
      typeof entry === "object" &&
      entry?.entry === "wall" &&
      entry.bands !== undefined
    ) {
      checkBands?.(
        entryFeature(space),
        entryPath(space),
        entry.bands,
        intersect(space, entryRange(space, entry)),
      );
    }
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
    slabs: new Map(spaces.map(({ space, base }) => [space.id, base])),
    roofs: around.roofs
      .map(({ roof, on, surface }) => ({ roof: roof.id, on, surface }))
      .sort((a, b) => (a.roof < b.roof ? -1 : a.roof > b.roof ? 1 : 0)),
    bands: [],
  };
  const piece = stretch.pieces.find((p) => p.owner.sort === "wall");
  const wall = piece && plan.walls.find((w) => w.id === piece.owner.id);
  if (piece !== undefined && wall !== undefined) {
    const lead = piece.owner.lead ?? 0;
    result.freeWall = {
      wall: wall.id,
      edge: piece.owner.edge,
      reversed: piece.reversed,
      from: piece.from - lead,
      to: piece.to - lead,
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
    result.bands = freeWallBands(
      plan,
      around,
      spaces,
      wall,
      piece,
      report,
      checkBands,
    );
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
  checkBands?: CheckBands,
): Band[] {
  const { length } = around;
  const offset = wall.offsets[piece.owner.edge] ?? 0;
  // A continuation of the path takes the heights of the path's end.
  const lead = piece.owner.lead ?? 0;
  const onPath = (d: number) =>
    Math.max(0, Math.min(wall.length, offset + d - lead));
  const [startAt, endAt] = piece.reversed
    ? [onPath(piece.to), onPath(piece.from)]
    : [onPath(piece.from), onPath(piece.to)];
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
  if (wall.wall.bands !== undefined) stands.bands = wall.wall.bands;
  if (stands.bands !== undefined)
    checkBands?.(wall.id, wall.wall.path, stands.bands, range);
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
