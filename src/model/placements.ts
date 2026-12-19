/**
 * Features placed along an edge, or by a position or a path: openings, courses, supports,
 * fixtures and dormers. A placement with `bays` or `lines` becomes one feature for each copy.
 */

import type * as File from "../format/building.ts";
import { type HolderContext, Scope } from "./context.ts";
import { crossing } from "./divisions.ts";
import type { Edge } from "./edges.ts";
import { divisionNamed, edgeMissing } from "./features.ts";
import { resolveFixtureForm, resolveHole } from "./holders.ts";
import { resolvePath } from "./outlines.ts";
import { pointer } from "./pointer.ts";
import { isBuilt } from "./queries.ts";
import { TOLERANCE } from "./tolerance.ts";
import type {
  Course,
  Division,
  Dormer,
  EdgeEntry,
  Fixture,
  FixturePlacing,
  FreeWall,
  Hole,
  Id,
  Opening,
  Roof,
  Sort,
  Space,
  Support,
} from "./types.ts";

/** The space, free-standing wall or roof whose edges a thing is placed on. */
export type EdgeOwner =
  | { sort: "space"; feature: Space; edges: Edge[]; entries: EdgeEntry[] }
  | { sort: "wall"; feature: FreeWall; edges: Edge[] }
  | { sort: "roof"; feature: Roof; edges: Edge[] };

/** The written members that place a thing along an edge. */
type Position = Partial<
  File.AtPosition &
    File.BayPosition &
    File.BaysPosition &
    File.LinePosition &
    File.LinesPosition &
    File.VertexPosition &
    File.PositionOptions
>;

/** One place along an edge: for a copy, the number of its bay or line. */
interface Place {
  number?: number;
  at: number;
}

/** Bays and lines as counted along one edge. */
interface Counting {
  /** How the division is named in a message. */
  name: string;
  bays: number;
  /** The distance along the edge where line `n` crosses it. */
  lineAt(n: number): number | undefined;
  /** The distance along the edge of the centre of the run of bays from `first` to `last`. */
  bayAt(first: number, last: number): number | undefined;
}

/** Resolves a holder's openings, courses, supports, fixtures and dormers. */
export function resolvePlacements(context: HolderContext): void {
  const { entry, holder, path } = context;
  for (const [id, opening] of Object.entries(entry.openings ?? {})) {
    const scope = new Scope(context, id, pointer(path, "openings", id));
    if (!context.index.owns(id, scope.path)) continue;
    for (const resolved of resolveOpening(scope, opening)) {
      holder.openings.set(resolved.id, resolved);
    }
  }
  for (const [id, course] of Object.entries(entry.courses ?? {})) {
    const scope = new Scope(context, id, pointer(path, "courses", id));
    if (!context.index.owns(id, scope.path)) continue;
    const resolved = resolveCourse(scope, course);
    if (resolved !== undefined && !scope.failed)
      holder.courses.set(id, resolved);
  }
  for (const [id, support] of Object.entries(entry.supports ?? {})) {
    const scope = new Scope(context, id, pointer(path, "supports", id));
    if (!context.index.owns(id, scope.path)) continue;
    for (const resolved of resolveSupport(scope, support)) {
      holder.supports.set(resolved.id, resolved);
    }
  }
  for (const [id, fixture] of Object.entries(entry.fixtures ?? {})) {
    const scope = new Scope(context, id, pointer(path, "fixtures", id));
    if (!context.index.owns(id, scope.path)) continue;
    for (const resolved of resolveFixture(scope, fixture)) {
      holder.fixtures.set(resolved.id, resolved);
    }
  }
  for (const [roofId, roof] of Object.entries(entry.roofs ?? {})) {
    const resolvedRoof = holder.roofs.get(roofId);
    if (resolvedRoof === undefined || !("dormers" in roof)) continue;
    for (const [id, dormer] of Object.entries(roof.dormers ?? {})) {
      const scope = new Scope(
        context,
        id,
        pointer(path, "roofs", roofId, "dormers", id),
      );
      if (!context.index.owns(id, scope.path)) continue;
      for (const resolved of resolveDormer(scope, dormer, resolvedRoof)) {
        resolvedRoof.dormers.set(resolved.id, resolved);
      }
    }
  }
}

/** The space or free-standing wall named by `on`. */
function edgeOwner(scope: Scope, on: Id): EdgeOwner | undefined {
  if (scope.reference(on, ["space", "wall"], "/on") === undefined) {
    return undefined;
  }
  const { holder } = scope.context;
  const space = holder.spaces.get(on);
  if (space !== undefined) {
    return {
      sort: "space",
      feature: space,
      edges: space.outline.edges,
      entries: space.edges,
    };
  }
  const wall = holder.walls.get(on);
  if (wall !== undefined) {
    return { sort: "wall", feature: wall, edges: wall.centreline.edges };
  }
  scope.failed = true;
  return undefined;
}

/** The face a thing is on: as written, or the default for its edge, after checking it. */
function resolveFace(
  scope: Scope,
  owner: EdgeOwner,
  face: File.Face | undefined,
): File.Face {
  const onPath = owner.sort === "wall";
  if (face === undefined) return onPath ? "right" : "outside";
  if (onPath && (face === "inside" || face === "outside")) {
    scope.report(
      "/face",
      `"${face}" is a face of a space's edge: on a path, use "left" or "right"`,
    );
  } else if (!onPath && (face === "left" || face === "right")) {
    scope.report(
      "/face",
      `"${face}" is a face of a path: on a space's edge, use "inside" or "outside"`,
    );
  }
  return face;
}

/** Bays and lines of a named division along a straight edge. */
function namedCounting(division: Division, edge: Edge): Counting {
  const at = (s: number) => crossing(edge, division.from, division.axis, s);
  return {
    name: `division "${division.id}"`,
    bays: division.bays.length,
    lineAt: (n) => {
      const s = division.lines[n];
      return s === undefined ? undefined : at(s);
    },
    bayAt: (first, last) => {
      const a = division.lines[first];
      const b = division.lines[last + 1];
      return a === undefined || b === undefined ? undefined : at((a + b) / 2);
    },
  };
}

/** The bays and lines a position on an edge counts in, or `undefined` after a finding. */
function countingFor(
  scope: Scope,
  owner: EdgeOwner,
  edgeNumber: number,
  edge: Edge,
  division: Id | undefined,
): Counting | undefined {
  if (division !== undefined) {
    const named = divisionNamed(scope, division, "/division");
    if (named === undefined) return undefined;
    if (edge.shape !== "segment") {
      scope.fail(
        "/division",
        `edge ${edgeNumber} is curved, and a named division is used only on a straight edge`,
      );
      return undefined;
    }
    return namedCounting(named, edge);
  }
  const entry = owner.sort === "space" ? owner.entries[edgeNumber] : null;
  if (entry === "unresolved") {
    scope.failed = true;
    return undefined;
  }
  if (!isBuilt(entry) || entry.entry !== "arcade") {
    scope.fail(
      "/edge",
      `edge ${edgeNumber} has no arcade whose division a bay or line could count in: name a division`,
    );
    return undefined;
  }
  const own = entry.arcade.division;
  if (own.division !== undefined) {
    const named = scope.context.holder.divisions.get(own.division);
    if (named === undefined) {
      scope.failed = true;
      return undefined;
    }
    return namedCounting(named, edge);
  }
  const lines = own.lines;
  return {
    name: `the arcade's pattern`,
    bays: lines.length - 1,
    lineAt: (n) => lines[n]?.at,
    bayAt: (first, last) => {
      const a = lines[first]?.at;
      const b = lines[last + 1]?.at;
      return a === undefined || b === undefined ? undefined : (a + b) / 2;
    },
  };
}

/** Checks a run `[first, last]` against a number of bays or lines. */
function checkRun(
  scope: Scope,
  run: [number, number],
  limit: number,
  noun: "bay" | "line",
  counting: Counting,
  at: string,
): boolean {
  const [first, last] = run;
  if (first > last) {
    scope.fail(at, `the run [${first}, ${last}] starts after it ends`);
    return false;
  }
  if (last >= limit) {
    scope.fail(
      at,
      `${noun} ${last} does not exist: ${counting.name} has ${limit} ${noun}s`,
    );
    return false;
  }
  return true;
}

/**
 * The places along an edge that a written position gives, with `offset` applied: one, or one for
 * each copy. `undefined` after a finding.
 */
export function placeAlong(
  scope: Scope,
  owner: EdgeOwner,
  edgeNumber: number,
  position: Position,
): Place[] | undefined {
  const edge = owner.edges[edgeNumber];
  if (edge === undefined) {
    scope.fail(
      "/edge",
      edgeMissing(
        edgeNumber,
        owner.edges.length,
        owner.sort === "wall" ? "path" : "outline",
      ),
    );
    return undefined;
  }
  let places: Place[] | undefined;
  if (position.at !== undefined) places = [{ at: position.at }];
  else if (position.vertex === true) places = [{ at: 0 }];
  else {
    const counting = countingFor(
      scope,
      owner,
      edgeNumber,
      edge,
      position.division,
    );
    if (counting === undefined) return undefined;
    places = countedPlaces(scope, counting, edgeNumber, position);
  }
  if (places === undefined) return undefined;
  const offset = position.offset ?? 0;
  const shifted = places.map((p) => ({ ...p, at: p.at + offset }));
  if (
    shifted.some((p) => p.at < -TOLERANCE || p.at > edge.length + TOLERANCE)
  ) {
    scope.fail(
      position.offset === undefined ? "" : "/offset",
      `the position is beyond the ends of edge ${edgeNumber}`,
    );
    return undefined;
  }
  return shifted;
}

function countedPlaces(
  scope: Scope,
  counting: Counting,
  edgeNumber: number,
  position: Position,
): Place[] | undefined {
  const bay = (
    first: number,
    last: number,
    number?: number,
  ): Place | undefined => {
    const at = counting.bayAt(first, last);
    if (at === undefined) {
      const which =
        first === last ? `bay ${first}` : `bays ${first} to ${last}`;
      scope.fail(
        number === undefined ? "/bay" : "/bays",
        `the centre of ${which} of ${counting.name} does not fall on edge ${edgeNumber}`,
      );
      return undefined;
    }
    return number === undefined ? { at } : { number, at };
  };
  const line = (n: number, copy: boolean): Place | undefined => {
    const at = counting.lineAt(n);
    if (at === undefined) {
      scope.fail(
        copy ? "/lines" : "/line",
        `line ${n} of ${counting.name} does not cross edge ${edgeNumber}`,
      );
      return undefined;
    }
    return copy ? { number: n, at } : { at };
  };
  const all = (places: (Place | undefined)[]) =>
    places.every((p) => p !== undefined) ? places : undefined;

  if (position.bay !== undefined) {
    const run: [number, number] =
      typeof position.bay === "number"
        ? [position.bay, position.bay]
        : position.bay;
    if (!checkRun(scope, run, counting.bays, "bay", counting, "/bay")) {
      return undefined;
    }
    return all([bay(run[0], run[1])]);
  }
  if (position.bays !== undefined) {
    const [first, last] = position.bays;
    if (
      !checkRun(scope, position.bays, counting.bays, "bay", counting, "/bays")
    ) {
      return undefined;
    }
    const places: (Place | undefined)[] = [];
    for (let n = first; n <= last; n++) places.push(bay(n, n, n));
    return all(places);
  }
  if (position.line !== undefined) {
    const n = position.line;
    if (
      !checkRun(scope, [n, n], counting.bays + 1, "line", counting, "/line")
    ) {
      return undefined;
    }
    return all([line(n, false)]);
  }
  if (position.lines !== undefined) {
    const [first, last] = position.lines;
    if (
      !checkRun(
        scope,
        position.lines,
        counting.bays + 1,
        "line",
        counting,
        "/lines",
      )
    ) {
      return undefined;
    }
    const places: (Place | undefined)[] = [];
    for (let n = first; n <= last; n++) places.push(line(n, true));
    return all(places);
  }
  return undefined;
}

/**
 * The identifiers of a placement's copies, registered in the index, or the written identifier
 * alone. A copy whose identifier is already used is reported by the index and left out.
 */
function copyIds(
  scope: Scope,
  sort: Sort,
  places: Place[],
  parent?: Id,
): { id: Id; place: Place }[] {
  const { index, holder } = scope.context;
  const written = scope.feature;
  if (places.every((p) => p.number === undefined)) {
    return places.map((place) => ({ id: written, place }));
  }
  const copies: { id: Id; place: Place }[] = [];
  for (const place of places) {
    const number = place.number ?? 0;
    const id = `${written}-${number}`;
    const entry = {
      id,
      sort,
      holder: holder.id,
      path: scope.path,
      copyOf: { id: written, number },
      ...(parent === undefined ? {} : { parent }),
    };
    if (index.add(entry)) copies.push({ id, place });
  }
  const writtenEntry = index.entries.get(written);
  if (writtenEntry !== undefined && writtenEntry.path === scope.path) {
    writtenEntry.copies = copies.map((c) => c.id);
  }
  return copies;
}

/** The members every feature has, for one copy. */
function base(scope: Scope, id: Id, name: string | undefined) {
  const feature: {
    id: Id;
    holder: Id;
    path: string;
    name?: string;
    copyOf?: Id;
  } = {
    id,
    holder: scope.context.holder.id,
    path: scope.path,
  };
  if (name !== undefined) feature.name = name;
  if (id !== scope.feature) feature.copyOf = scope.feature;
  return feature;
}

/** The height of a free-standing wall's foot at distance `at` along edge `edge` of its path. */
function footAt(wall: FreeWall, edge: number, at: number): number | undefined {
  if (wall.base === undefined) return undefined;
  const edges = wall.centreline.edges;
  const total = edges.reduce((sum, e) => sum + e.length, 0);
  const before = edges.slice(0, edge).reduce((sum, e) => sum + e.length, 0);
  const fraction = total === 0 ? 0 : (before + at) / total;
  return wall.base.start + (wall.base.end - wall.base.start) * fraction;
}

function resolveOpening(scope: Scope, opening: File.Opening): Opening[] {
  const owner = edgeOwner(scope, opening.on);
  let hole: Hole | undefined;
  if (opening.type !== undefined) {
    hole = scope.context.model.types.openings.get(opening.type);
    if (hole === undefined) {
      scope.fail("/type", `unknown opening type "${opening.type}"`);
    }
  } else {
    hole = resolveHole(opening as File.Hole);
  }
  if (owner === undefined || hole === undefined) return [];
  const face = resolveFace(scope, owner, opening.face);
  const sill = scope.optionalHeight(opening.sill, "/sill");
  const places = placeAlong(scope, owner, opening.edge, opening);
  if (places === undefined || scope.failed) return [];
  return copyIds(scope, "opening", places).map(({ id, place }) => {
    const resolved: Opening = {
      ...base(scope, id, opening.name),
      ...hole,
      on: opening.on,
      edge: opening.edge,
      at: place.at,
      face,
      sillWritten: opening.sill !== undefined,
      entrance: opening.entrance ?? false,
      lock: opening.lock ?? false,
    };
    if (opening.type !== undefined) resolved.type = opening.type;
    const foot =
      sill ??
      (owner.sort === "space"
        ? owner.feature.floor
        : owner.sort === "wall"
          ? footAt(owner.feature, opening.edge, place.at)
          : undefined);
    if (foot !== undefined) resolved.sill = foot;
    return resolved;
  });
}

function resolveCourse(scope: Scope, course: File.Course): Course | undefined {
  const owner = edgeOwner(scope, course.on);
  const height = scope.height(course.height, "/height");
  if (owner === undefined) return undefined;
  const count = owner.edges.length;
  const edges = course.edges ?? owner.edges.map((_, i) => i);
  for (const [i, edge] of edges.entries()) {
    if (edge >= count) {
      scope.fail(
        pointer("/edges", i),
        edgeMissing(edge, count, owner.sort === "wall" ? "path" : "outline"),
      );
    }
  }
  const resolved: Course = {
    ...base(scope, scope.feature, course.name),
    kind: course.kind,
    on: course.on,
    edges,
    face: resolveFace(scope, owner, course.face),
    height,
  };
  return resolved;
}

function resolveSupport(scope: Scope, support: File.Support): Support[] {
  const baseHeight = scope.optionalHeight(support.base, "/base");
  if ("position" in support) {
    const resolved: Support = {
      ...base(scope, scope.feature, support.name),
      placing: "free",
      kind: support.kind,
      position: support.position,
      rotation: ("rotation" in support ? support.rotation : undefined) ?? 0,
      height: support.height,
    };
    if (support.in !== undefined) {
      scope.reference(support.in, ["space"], "/in");
      resolved.in = support.in;
    }
    if (baseHeight !== undefined) resolved.base = baseHeight;
    for (const key of ["diameter", "width", "depth"] as const) {
      if (key in support)
        Object.assign(resolved, { [key]: support[key as never] });
    }
    return scope.failed ? [] : [resolved];
  }
  const owner = edgeOwner(scope, support.on);
  if (owner === undefined) return [];
  const face = resolveFace(scope, owner, support.face);
  const places = placeAlong(scope, owner, support.edge, support);
  if (places === undefined || scope.failed) return [];
  return copyIds(scope, "support", places).map(({ id, place }) => {
    const resolved: Support = {
      ...base(scope, id, support.name),
      placing: "attached",
      kind: support.kind,
      on: support.on,
      edge: support.edge,
      at: place.at,
      vertex: "vertex" in support && support.vertex === true,
      face,
      width: support.width,
      height: support.height,
    };
    if (baseHeight !== undefined) resolved.base = baseHeight;
    if ("projection" in support) resolved.projection = support.projection;
    if ("span" in support) resolved.span = support.span;
    return resolved;
  });
}

function resolveFixture(scope: Scope, fixture: File.Fixture): Fixture[] {
  const { model, holder } = scope.context;
  let form: ReturnType<typeof resolveFixtureForm> | undefined;
  let formAt = "";
  if ("type" in fixture && fixture.type !== undefined) {
    formAt = "/type";
    const type = model.types.fixtures.get(fixture.type);
    if (type === undefined) {
      scope.fail("/type", `unknown fixture type "${fixture.type}"`);
    } else {
      form = { ...type, light: fixture.light ?? type.light };
    }
  } else {
    form = resolveFixtureForm(fixture as File.FixtureForm, fixture.light);
  }
  if (form !== undefined) checkFixtureForm(scope, fixture, form, formAt);
  const baseHeight = scope.optionalHeight(fixture.base, "/base");
  if (fixture.in !== undefined) scope.reference(fixture.in, ["space"], "/in");

  const make = (id: Id, placing: FixturePlacing): Fixture | undefined => {
    if (form === undefined) return undefined;
    const resolved: Fixture = {
      ...base(scope, id, fixture.name),
      ...form,
      placing,
    };
    if ("type" in fixture && fixture.type !== undefined)
      resolved.type = fixture.type;
    if (fixture.in !== undefined) resolved.in = fixture.in;
    const foot =
      baseHeight ??
      (placing.by === "edge"
        ? holder.spaces.get(placing.on)?.floor
        : undefined);
    if (foot !== undefined) resolved.base = foot;
    return resolved;
  };

  if ("position" in fixture) {
    const placing: FixturePlacing = {
      by: "position",
      position: fixture.position,
      rotation: fixture.rotation ?? 0,
    };
    if (fixture.roof !== undefined) {
      scope.reference(fixture.roof, ["roof"], "/roof");
      placing.roof = fixture.roof;
    }
    const resolved = make(scope.feature, placing);
    return resolved === undefined || scope.failed ? [] : [resolved];
  }
  if ("path" in fixture) {
    const path = resolvePath(scope, fixture.path, false, "/path", false);
    const resolved = make(scope.feature, { by: "path", path });
    return resolved === undefined || scope.failed ? [] : [resolved];
  }
  const owner = edgeOwner(scope, fixture.on);
  if (owner === undefined) return [];
  const face = resolveFace(scope, owner, fixture.face);
  const places = placeAlong(scope, owner, fixture.edge, fixture);
  if (places === undefined || scope.failed) return [];
  return copyIds(scope, "fixture", places).flatMap(({ id, place }) => {
    const resolved = make(id, {
      by: "edge",
      on: fixture.on,
      edge: fixture.edge,
      at: place.at,
      face,
    });
    return resolved === undefined ? [] : [resolved];
  });
}

/**
 * Checks a fixture's dimensions against how it is placed: a fixture on a path takes a width and a
 * height, and any other a width and a depth or a diameter, with a height.
 */
function checkFixtureForm(
  scope: Scope,
  fixture: File.Fixture,
  form: { width?: number; depth?: number; diameter?: number },
  at: string,
): void {
  if ("path" in fixture) {
    for (const key of ["depth", "diameter"] as const) {
      if (form[key] !== undefined) {
        scope.report(
          at,
          `a fixture on a path takes a width and a height, and not "${key}"`,
        );
      }
    }
    if (form.width === undefined) {
      scope.report(at, `a fixture on a path needs a "width"`);
    }
  } else if (form.diameter === undefined && form.depth === undefined) {
    scope.report(at, `missing dimension "depth"`);
  }
}

function resolveDormer(
  scope: Scope,
  dormer: File.Dormer,
  roof: Roof,
): Dormer[] {
  const owner: EdgeOwner = {
    sort: "roof",
    feature: roof,
    edges: roof.outline.edges,
  };
  const sill = scope.height(dormer.sill, "/sill");
  if (roof.slopes !== undefined && roof.slopes[dormer.edge] === null) {
    scope.report("/edge", `edge ${dormer.edge} of the roof has no slope`);
  }
  if (roof.abutments?.includes(dormer.edge)) {
    scope.report("/edge", `edge ${dormer.edge} abuts a wall`);
  }
  const places = placeAlong(scope, owner, dormer.edge, dormer);
  if (places === undefined || scope.failed) return [];
  const edgeLength = roof.outline.edges[dormer.edge]?.length ?? 0;
  const half = dormer.width / 2;
  if (
    places.some(
      (p) => p.at - half < -TOLERANCE || p.at + half > edgeLength + TOLERANCE,
    )
  ) {
    scope.report(
      "/width",
      `the dormer runs beyond the ends of edge ${dormer.edge}`,
    );
  }
  return copyIds(scope, "dormer", places, roof.id).map(({ id, place }) => ({
    ...base(scope, id, dormer.name),
    kind: dormer.kind,
    roof: roof.id,
    on: roof.id,
    edge: dormer.edge,
    at: place.at,
    sill,
    width: dormer.width,
    height: dormer.height,
  }));
}
