/**
 * The features of a holder that are not placed along an edge: divisions, spaces with their edges,
 * ceilings and areas, free-standing walls, masses, roofs, shafts and stairs.
 */

import type * as File from "../format/building.ts";
import { type HolderContext, Scope } from "./context.ts";
import { crossing, fitPattern, round } from "./divisions.ts";
import { type Edge, extentAlong } from "./edges.ts";
import { heightOut } from "./frames.ts";
import { baseKind } from "./holders.ts";
import { isCircle, resolveOutline, resolvePath } from "./outlines.ts";
import { pointer } from "./pointer.ts";
import { centroid, isConvex } from "./shape.ts";
import { near, TOLERANCE } from "./tolerance.ts";
import type {
  Arcade,
  Area,
  Ceiling,
  ConstructionBand,
  Division,
  EdgeDivision,
  EdgeEntry,
  FreeWall,
  Id,
  Mass,
  Roof,
  Shaft,
  Slope,
  Space,
  Span,
  Stair,
  Vault,
} from "./types.ts";
import { degreesOf, distance, normalise, sub } from "./vector.ts";

/** Resolves a holder's divisions, spaces, walls, masses, roofs, shafts and stairs, in that order. */
export function resolveFeatures(context: HolderContext): void {
  const { entry, holder, path } = context;
  const each = <T, R>(
    member: keyof File.Features,
    items: Record<Id, T> | undefined,
    resolve: (scope: Scope, item: T) => R | undefined,
    into: Map<Id, R>,
  ) => {
    for (const [id, item] of Object.entries(items ?? {})) {
      const at = pointer(path, member, id);
      if (!context.index.owns(id, at)) continue;
      const scope = new Scope(context, id, at);
      const resolved = resolve(scope, item);
      if (resolved !== undefined && !scope.failed) into.set(id, resolved);
    }
  };
  if (holder.sort === "plot") checkPlot(new Scope(context, holder.id, path));
  each("divisions", entry.divisions, resolveDivision, holder.divisions);
  each("spaces", entry.spaces, resolveSpace, holder.spaces);
  each("walls", entry.walls, resolveFreeWall, holder.walls);
  each("masses", entry.masses, resolveMass, holder.masses);
  each("roofs", entry.roofs, resolveRoof, holder.roofs);
  each("shafts", entry.shafts, resolveShaft, holder.shafts);
  each("stairs", entry.stairs, resolveStair, holder.stairs);
}

/** Checks the plot's outline and its frontage. */
function checkPlot(scope: Scope): void {
  const plot = scope.context.file.plot;
  const { edges } = resolveOutline(scope, plot.outline, "/outline");
  for (const [i, edge] of plot.frontage.entries()) {
    if (edge >= edges.length) {
      scope.report(
        pointer("/frontage", i),
        edgeMissing(edge, edges.length, "outline"),
      );
    } else if (i === 0 && edges[edge]?.shape === "arc") {
      scope.report(
        pointer("/frontage", i),
        `the principal frontage edge, ${edge}, is curved`,
      );
    }
  }
}

/** The members every feature has. */
function base(scope: Scope, name: string | undefined) {
  const feature: { id: Id; holder: Id; path: string; name?: string } = {
    id: scope.feature,
    holder: scope.context.holder.id,
    path: scope.path,
  };
  if (name !== undefined) feature.name = name;
  return feature;
}

function resolveDivision(scope: Scope, division: File.Division): Division {
  const length = distance(division.from, division.to);
  const resolved: Division = {
    ...base(scope, division.name),
    from: division.from,
    to: division.to,
    axis: [1, 0],
    length,
    bays: [],
    lines: [],
  };
  if (length <= TOLERANCE) {
    scope.fail("/to", "the axis has no length: its two ends coincide");
    return resolved;
  }
  resolved.axis = normalise(sub(division.to, division.from));
  const fit = fitPattern(division.pattern, length);
  if (!fit.ok) {
    scope.fail("/pattern", fit.message);
    return resolved;
  }
  resolved.bays = fit.bays;
  resolved.lines = fit.lines;
  return resolved;
}

/**
 * The division a named division makes along a straight edge: every line that crosses the edge,
 * with the distance from the edge's start where it does.
 */
export function namedEdgeDivision(
  division: Division,
  edge: Edge,
): EdgeDivision {
  const lines: EdgeDivision["lines"] = [];
  for (const [number, s] of division.lines.entries()) {
    const at = crossing(edge, division.from, division.axis, s);
    if (at !== undefined) lines.push({ number, at });
  }
  lines.sort((a, b) => a.at - b.at);
  return { division: division.id, lines };
}

function resolveSpace(scope: Scope, space: File.Space): Space {
  const level = scope.level(space.level, "/level");
  const floor =
    space.floor === undefined
      ? (level?.height ?? 0)
      : scope.height(space.floor, "/floor");
  const outline = resolveOutline(scope, space.outline, "/outline");
  const resolved: Space = {
    ...base(scope, space.name),
    level: space.level,
    levelHolder: level?.holder ?? scope.context.holder.id,
    floor,
    outline,
    edges: [],
    entryPaths: outline.edges.map((_, i) =>
      space.edges === undefined
        ? scope.path
        : Array.isArray(space.edges)
          ? pointer(scope.path, "edges", i)
          : `${scope.path}/edges`,
    ),
    ceiling: "none",
    areas: new Map(),
    inWall: space.inWall ?? false,
  };
  if (space.surface !== undefined) resolved.surface = space.surface;
  resolved.edges = resolveEdgeEntries(scope, space, resolved);
  resolved.ceiling = resolveCeiling(scope.part(), space.ceiling, resolved);
  for (const [id, area] of Object.entries(space.areas ?? {})) {
    const areaPath = pointer(scope.path, "areas", id);
    if (!scope.context.index.owns(id, areaPath)) continue;
    const areaScope = new Scope(scope.context, id, areaPath);
    const resolvedArea: Area = {
      ...base(areaScope, area.name),
      space: scope.feature,
      outline: resolveOutline(areaScope, area.outline, "/outline"),
      rise: area.rise,
      floor: floor + area.rise,
    };
    if (area.surface !== undefined) resolvedArea.surface = area.surface;
    resolved.areas.set(id, resolvedArea);
  }
  return resolved;
}

/** One resolved entry for each edge of a space's outline. */
function resolveEdgeEntries(
  scope: Scope,
  space: File.Space,
  resolved: Space,
): EdgeEntry[] {
  const count = resolved.outline.edges.length;
  const written = space.edges;
  if (written === undefined) return Array<EdgeEntry>(count).fill(null);
  if (!Array.isArray(written)) {
    return resolved.outline.edges.map((_, i) =>
      resolveEdgeEntry(scope.part(), written, "/edges", i, resolved),
    );
  }
  if (written.length !== count) {
    scope.report(
      "/edges",
      `has ${written.length} ${written.length === 1 ? "entry" : "entries"}, but the outline has ${count} ${count === 1 ? "edge" : "edges"}`,
    );
  }
  return resolved.outline.edges.map((_, i) => {
    const entry = written[i];
    return entry === undefined || entry === null
      ? null
      : resolveEdgeEntry(
          scope.part(),
          entry,
          pointer("/edges", i),
          i,
          resolved,
        );
  });
}

/**
 * One edge entry, resolved in a scope of its own: `"unresolved"` where it names something that
 * does not exist or does not fit, which leaves the rest of the space in the model.
 */
function resolveEdgeEntry(
  scope: Scope,
  entry: File.Edge,
  at: string,
  edge: number,
  space: Space,
): EdgeEntry {
  const resolved = edgeEntryOf(scope, entry, at, edge, space);
  return scope.failed || resolved === undefined ? "unresolved" : resolved;
}

function edgeEntryOf(
  scope: Scope,
  entry: File.Edge,
  at: string,
  edge: number,
  space: Space,
): EdgeEntry | undefined {
  if (entry === "open") return "open";
  if (typeof entry === "string") {
    const wall = scope.wallType(entry, at);
    return wall === undefined
      ? undefined
      : { entry: "wall", wall, party: wall.party };
  }
  if ("wall" in entry) {
    const wall = scope.wallType(entry.wall, pointer(at, "wall"));
    if (wall === undefined) return undefined;
    if (wall.party && entry.party !== undefined) {
      scope.report(
        pointer(at, "party"),
        `wall type "${wall.type}" already makes the wall a party wall`,
      );
    }
    const resolved: EdgeEntry = {
      entry: "wall",
      wall,
      party: wall.party || (entry.party ?? false),
    };
    const baseHeight = scope.optionalHeight(entry.base, pointer(at, "base"));
    const top = scope.optionalHeight(entry.top, pointer(at, "top"));
    if (baseHeight !== undefined) resolved.base = baseHeight;
    if (top !== undefined) resolved.top = top;
    if (entry.bands !== undefined) {
      resolved.bands = resolveConstructionBands(
        scope,
        entry.bands,
        at,
        wall.construction,
      );
    }
    return resolved;
  }
  const arcade = resolveArcade(
    scope,
    entry.arcade,
    pointer(at, "arcade"),
    edge,
    space,
  );
  return arcade === undefined ? undefined : { entry: "arcade", arcade };
}

function resolveArcade(
  scope: Scope,
  arcade: File.Arcade,
  at: string,
  edgeNumber: number,
  space: Space,
): Arcade | undefined {
  const edge = space.outline.edges[edgeNumber];
  if (edge === undefined) return undefined;
  let division: EdgeDivision | undefined;
  if ("division" in arcade) {
    const named = divisionNamed(
      scope,
      arcade.division,
      pointer(at, "division"),
    );
    if (named === undefined) return undefined;
    if (edge.shape !== "segment") {
      scope.fail(
        pointer(at, "division"),
        `edge ${edgeNumber} is curved, and a named division is used only on a straight edge`,
      );
      return undefined;
    }
    division = namedEdgeDivision(named, edge);
    const starts = division.lines.some((l) => near(l.at, 0));
    const ends = division.lines.some((l) => near(l.at, edge.length));
    if (!starts || !ends) {
      scope.report(
        pointer(at, "division"),
        `edge ${edgeNumber} does not begin and end on lines of division "${named.id}"`,
      );
    }
  } else {
    const fit = fitPattern(arcade.pattern, edge.length);
    if (!fit.ok) {
      scope.fail(pointer(at, "pattern"), fit.message);
      return undefined;
    }
    division = { lines: fit.lines.map((s, number) => ({ number, at: s })) };
  }
  const resolved: Arcade = {
    kind: arcade.kind,
    division,
    support: arcade.support,
    sill: scope.optionalHeight(arcade.sill, pointer(at, "sill")) ?? space.floor,
    height: arcade.height,
    head:
      arcade.head ?? (baseKind(arcade.kind) === "colonnade" ? "flat" : "round"),
  };
  if (arcade.respond !== undefined) resolved.respond = arcade.respond;
  if (arcade.rise !== undefined) resolved.rise = arcade.rise;
  if (arcade.wall !== undefined) {
    const wall = scope.wallType(arcade.wall, pointer(at, "wall"));
    if (wall?.party) {
      scope.report(
        pointer(at, "wall"),
        `wall type "${wall.type}" is a party wall, which only an edge entry may name`,
      );
    } else if (wall !== undefined) {
      resolved.wall = wall;
    }
  }
  return resolved;
}

/** The division a feature names, held by its holder. */
export function divisionNamed(
  scope: Scope,
  id: Id,
  at: string,
): Division | undefined {
  if (scope.reference(id, ["division"], at) === undefined) return undefined;
  const division = scope.context.holder.divisions.get(id);
  if (division === undefined) scope.failed = true;
  return division;
}

/**
 * A space's ceiling, resolved in a scope of its own: `"unresolved"` where its heights do not
 * resolve. A vault whose division does not resolve keeps its heights and has no bays.
 */
function resolveCeiling(
  scope: Scope,
  ceiling: File.Ceiling,
  space: Space,
): Ceiling {
  if (ceiling === "none" || ceiling === "roof") return ceiling;
  const top = scope.height(ceiling.top, "/ceiling/top");
  if (!("springing" in ceiling) || ceiling.springing === undefined) {
    return scope.failed
      ? "unresolved"
      : { kind: ceiling.kind, vault: false, top };
  }
  const springing = scope.height(ceiling.springing, "/ceiling/springing");
  if (scope.failed) return "unresolved";
  const vault: Vault = {
    kind: ceiling.kind,
    vault: true,
    springing,
    top,
    span: ceiling.span ?? 1,
  };
  if (ceiling.oculus !== undefined) vault.oculus = ceiling.oculus;
  if (ceiling.axis !== undefined) vault.axis = ceiling.axis;
  else if (baseKind(ceiling.kind) === "barrel") {
    const longest = longestStraightEdge(space.outline.edges);
    if (longest !== undefined) {
      vault.axis = degreesOf(sub(longest.end, longest.start));
    }
  }
  if (ceiling.division !== undefined) {
    vault.division = ceiling.division;
    const division = divisionNamed(
      scope.part(),
      ceiling.division,
      "/ceiling/division",
    );
    if (division !== undefined) {
      const bays = coveredBays(scope, division, space, vault.span);
      if (bays !== undefined) vault.bays = bays;
    }
  }
  return vault;
}

function longestStraightEdge(edges: Edge[]): Edge | undefined {
  let longest: Edge | undefined;
  for (const edge of edges) {
    if (edge.shape === "segment" && edge.length > (longest?.length ?? 0)) {
      longest = edge;
    }
  }
  return longest;
}

/**
 * The first and last bay of a division a space covers, after reporting a space that does not
 * begin and end on its lines or a span that does not divide its bays.
 */
function coveredBays(
  scope: Scope,
  division: Division,
  space: Space,
  span: number,
): [number, number] | undefined {
  const [min, max] = extentAlong(
    space.outline.edges,
    division.from,
    division.axis,
  );
  const first = division.lines.findIndex((s) => near(s, min));
  const end = division.lines.findIndex((s) => near(s, max));
  if (first < 0 || end < 0) {
    scope.report(
      "/ceiling/division",
      `the space does not begin and end on lines of division "${division.id}"`,
    );
    return undefined;
  }
  const count = end - first;
  if (count % span !== 0) {
    scope.report(
      "/ceiling/span",
      `a span of ${span} does not divide the ${count} ${count === 1 ? "bay" : "bays"} the space covers`,
    );
  }
  return [first, end - 1];
}

function resolveSpan(
  scope: Scope,
  height: File.HeightOrPair | undefined,
  at: string,
): Span | undefined {
  if (height === undefined) return undefined;
  if (Array.isArray(height)) {
    return {
      start: scope.height(height[0], pointer(at, 0)),
      end: scope.height(height[1], pointer(at, 1)),
    };
  }
  const value = scope.height(height, at);
  return { start: value, end: value };
}

function resolveConstructionBands(
  scope: Scope,
  bands: File.ConstructionBand[],
  at: string,
  construction: File.ConstructionKind,
): ConstructionBand[] {
  const path = pointer(at, "bands");
  if (baseKind(construction) === "railing") {
    scope.report(path, "a railing cannot take construction bands");
  }
  let previous = Number.NEGATIVE_INFINITY;
  return bands.map((band, index) => {
    const item = pointer(path, index);
    const height = pointer(item, "from");
    const from = heightOut(
      scope.context.holder.frame,
      scope.height(band.from, height),
    );
    if (from - previous <= 1e-9)
      scope.report(height, "construction band heights must increase strictly");
    previous = from;
    if (baseKind(band.construction) === "railing") {
      scope.report(
        pointer(item, "construction"),
        "a construction band cannot be a railing",
      );
    }
    return { from, construction: band.construction };
  });
}

function resolveFreeWall(
  scope: Scope,
  wall: File.FreeWall,
): FreeWall | undefined {
  const type =
    wall.type !== undefined
      ? scope.wallType(wall.type, "/type")
      : scope.wallType(
          { construction: wall.construction, thickness: wall.thickness },
          "",
        );
  if (type === undefined) return undefined;
  if (type.party) {
    scope.report(
      "/type",
      `wall type "${type.type}" is a party wall, which only an edge entry may name`,
    );
  }
  const resolved: FreeWall = {
    ...base(scope, wall.name),
    centreline: resolvePath(
      scope,
      wall.path,
      wall.closed ?? false,
      "/path",
      true,
    ),
    wall: type,
    walk: wall.walk ?? false,
  };
  const baseSpan = resolveSpan(scope, wall.base, "/base");
  const top = resolveSpan(scope, wall.top, "/top");
  if (baseSpan !== undefined) resolved.base = baseSpan;
  if (top !== undefined) resolved.top = top;
  if (wall.bands !== undefined) {
    resolved.bands = resolveConstructionBands(
      scope,
      wall.bands,
      "",
      type.construction,
    );
  }
  if (wall.parapet !== undefined) {
    const parapet = {
      ...wall.parapet,
      thickness: wall.parapet.thickness ?? 0.3,
    };
    resolved.parapet = parapet;
    const needed =
      parapet.side === "both" ? 2 * parapet.thickness : parapet.thickness;
    if (needed > type.thickness + TOLERANCE) {
      scope.report(
        "/parapet/thickness",
        parapet.side === "both"
          ? `a parapet on both sides needs ${round(needed)}, more than the wall's thickness of ${type.thickness}`
          : `the parapet is thicker than the wall's thickness of ${type.thickness}`,
      );
    }
  }
  return resolved;
}

function resolveMass(scope: Scope, mass: File.Mass): Mass {
  return {
    ...base(scope, mass.name),
    outline: resolveOutline(scope, mass.outline, "/outline"),
    bottom: scope.height(mass.bottom, "/bottom"),
    top: scope.height(mass.top, "/top"),
    mode: mass.mode ?? "subtractive",
    construction: mass.construction ?? "masonry",
  };
}

function resolveRoof(scope: Scope, roof: File.Roof): Roof {
  const { holder } = scope.context;
  let outline = { edges: [] as Edge[] };
  if ("over" in roof) {
    if (scope.reference(roof.over, ["space", "mass"], "/over") !== undefined) {
      const under =
        holder.spaces.get(roof.over) ?? holder.masses.get(roof.over);
      if (under === undefined) scope.failed = true;
      else outline = under.outline;
    }
  } else {
    outline = resolveOutline(scope, roof.outline, "/outline");
  }
  const outlineAt = "over" in roof ? "/over" : "/outline";
  const eaves = scope.height(roof.eaves, "/eaves");
  const resolved: Roof = {
    ...base(scope, roof.name),
    kind: roof.kind,
    outline,
    eaves,
    overhang: ("overhang" in roof ? roof.overhang : undefined) ?? 0,
    walkable: roof.walkable ?? false,
    dormers: new Map(),
  };
  if ("over" in roof) resolved.over = roof.over;
  const kind = baseKind(roof.kind);
  const count = outline.edges.length;
  if (roof.abutments !== undefined) {
    resolved.abutments = roof.abutments;
    for (const [i, edge] of roof.abutments.entries()) {
      if (outline.edges[edge]?.shape !== "segment") {
        scope.report(
          `/abutments/${i}`,
          "an abutment needs a straight outline edge",
        );
      }
    }
  }
  if ("slopes" in roof) {
    if (roof.slopes.length !== count && count > 0) {
      scope.report(
        "/slopes",
        `has ${roof.slopes.length} ${roof.slopes.length === 1 ? "slope" : "slopes"}, but the outline has ${count} ${count === 1 ? "edge" : "edges"}`,
      );
    }
    resolved.slopes = roof.slopes.map((slope, i): Slope | null => {
      if (slope === null) return null;
      if (outline.edges[i]?.shape === "arc") {
        scope.report(
          pointer("/slopes", i),
          `edge ${i} is curved, and only a straight edge slopes`,
        );
      }
      if (typeof slope === "number") return { pitch: slope, eaves };
      return {
        pitch: slope.pitch,
        eaves:
          scope.optionalHeight(slope.eaves, pointer("/slopes", i, "eaves")) ??
          eaves,
      };
    });
    if (count > 0 && !isConvex(outline.edges)) {
      scope.report(outlineAt, "the outline of a pitched roof must be convex");
    }
  }
  if ((kind === "dome" || kind === "cone") && count > 0 && !isCircle(outline)) {
    scope.report(outlineAt, `a ${kind} roof needs an outline that is a circle`);
  }
  if ("rise" in roof) resolved.rise = roof.rise;
  if ("oculus" in roof && roof.oculus !== undefined) {
    resolved.oculus = roof.oculus;
  }
  if (kind === "pyramid" || kind === "cone" || kind === "spire") {
    const apex = "apex" in roof ? roof.apex : undefined;
    if (apex !== undefined) resolved.apex = apex;
    else if (count > 0) resolved.apex = centroid(outline.edges);
  }
  if (roof.parapet !== undefined) {
    const edges = roof.parapet.edges ?? outline.edges.map((_, i) => i);
    for (const [i, edge] of edges.entries()) {
      if (edge >= count && count > 0) {
        scope.report(
          pointer("/parapet/edges", i),
          edgeMissing(edge, count, "outline"),
        );
      }
    }
    resolved.parapet = {
      ...roof.parapet,
      thickness: roof.parapet.thickness ?? 0.3,
      edges,
    };
  }
  return resolved;
}

/** The message for an edge number that an outline or path does not have. */
export function edgeMissing(edge: number, count: number, of: string): string {
  return `edge ${edge} does not exist: the ${of} has ${count} ${count === 1 ? "edge" : "edges"}`;
}

function resolveShaft(scope: Scope, shaft: File.Shaft): Shaft {
  const resolved: Shaft = {
    ...base(scope, shaft.name),
    outline: resolveOutline(scope, shaft.outline, "/outline"),
    from: scope.height(shaft.from, "/from"),
    to: scope.height(shaft.to, "/to"),
  };
  if (shaft.kind !== undefined) resolved.kind = shaft.kind;
  if (shaft.barrier !== undefined) {
    resolved.barrier = {
      ...shaft.barrier,
      thickness: shaft.barrier.thickness ?? 0.1,
    };
  }
  return resolved;
}

function resolveStair(scope: Scope, stair: File.Stair): Stair {
  const serves = stair.serves.map((h, i) =>
    scope.height(h, pointer("/serves", i)),
  );
  const common = { ...base(scope, stair.name), serves };
  const withIn = <T extends object>(resolved: T): T => {
    if (stair.in !== undefined) {
      scope.reference(stair.in, ["space"], "/in");
      Object.assign(resolved, { in: stair.in });
    }
    return resolved;
  };
  if ("path" in stair) {
    if (baseKind(stair.kind) === "ladder" && stair.path.length > 2) {
      scope.report("/path", "a ladder's path has only one segment");
    }
    return withIn({
      ...common,
      kind: stair.kind,
      centreline: resolvePath(scope, stair.path, false, "/path", false),
      width: stair.width,
    });
  }
  return withIn({
    ...common,
    kind: stair.kind,
    position: stair.position,
    diameter: stair.diameter,
    clockwise: stair.clockwise ?? false,
    exits: stair.exits,
  });
}
