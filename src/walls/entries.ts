/**
 * What stands in each band of a stretch, from the entries of the spaces that govern it there, by
 * building.md's rules:
 *
 * - An `"open"` entry of a space that is not roofed counts as `null` where the space on the other
 *   side is roofed.
 * - If one states an entry, that entry stands.
 * - If both state entries, the two are the same once resolved, and neither is a party wall.
 * - If neither does, a wall of the `partition` default stands where both are roofed, a wall of
 *   the `wall` default where one is, and nothing otherwise.
 *
 * An entry's `base` and `top` replace the foot and top of its wall within the band, and leave
 * the rest of the band open.
 */

import { stationAt } from "../model/edges.ts";
import { coincide, near, TOLERANCE } from "../model/tolerance.ts";
import type {
  Arcade,
  ArcadeEntry,
  WallEntry,
  WallType,
} from "../model/types.ts";
import type { Point } from "../model/vector.ts";
import {
  type Governed,
  governors,
  intersect,
  type Range,
  type RawBand,
  split,
} from "./govern.ts";
import { constructionAt } from "./construction.ts";
import { level } from "./profiles.ts";
import type { Report } from "./report.ts";
import type {
  ArcadeStanding,
  Band,
  Side,
  Standing,
  WallStanding,
} from "./types.ts";

/** What a space states about its edge, once the rule for `"open"` is applied. */
type Stated = null | "open" | WallEntry | ArcadeEntry;

/** The entry a governing space states, and whether it failed to resolve. */
function statedBy(
  space: Governed,
  other: Governed | undefined,
): { entry: Stated; unresolved: boolean } {
  const entry = space.space.space.edges[space.edge.edge] ?? null;
  if (entry === "unresolved") return { entry: null, unresolved: true };
  if (entry === "open" && !space.space.roofed && other?.space.roofed) {
    return { entry: null, unresolved: false };
  }
  return { entry, unresolved: false };
}

/** The JSON Pointer of a governing space's entry on its edge. */
export function entryPath(space: Governed): string {
  return (
    space.space.space.entryPaths[space.edge.edge] ?? space.space.space.path
  );
}

/**
 * The feature a finding about a governing space's entry names: the edge, such as `nave:0`, where
 * the space writes an entry for that edge alone, or the space where one entry covers every edge.
 */
export function entryFeature(space: Governed): string {
  const id = space.space.id;
  const edge = space.edge.edge;
  return entryPath(space).endsWith(`/edges/${edge}`) ? `${id}:${edge}` : id;
}

/** The positions of an arcade's division lines along its edge, in the plot's frame. */
function linePoints(space: Governed, arcade: ArcadeEntry): Point[] {
  const edge = space.space.outline[space.edge.edge];
  if (edge === undefined) return [];
  return arcade.arcade.division.lines.map(
    (line) => stationAt(edge, line.at).point,
  );
}

/** Whether two entries stated on one stretch are the same once resolved. */
function sameEntry(
  a: Governed,
  ea: Exclude<Stated, null>,
  b: Governed,
  eb: Exclude<Stated, null>,
  shared: RawBand,
): boolean {
  if (ea === "open" || eb === "open") return ea === eb;
  const height = (z: number | undefined, space: Governed) =>
    z === undefined ? undefined : z + space.space.datum;
  if (ea.entry === "wall" && eb.entry === "wall") {
    const ranges = intersect(entryRange(a, ea), entryRange(b, eb));
    return (
      sameConstructions(
        ea,
        eb,
        ranges === undefined ? undefined : intersect(shared, ranges),
      ) &&
      near(ea.wall.thickness, eb.wall.thickness) &&
      ea.party === eb.party &&
      sameNumber(height(ea.base, a), height(eb.base, b)) &&
      sameNumber(height(ea.top, a), height(eb.top, b))
    );
  }
  if (ea.entry === "arcade" && eb.entry === "arcade") {
    const pa = linePoints(a, ea);
    const pb = linePoints(b, eb);
    return (
      sameArcade(ea.arcade, eb.arcade) &&
      near(ea.arcade.sill + a.space.datum, eb.arcade.sill + b.space.datum) &&
      pa.length === pb.length &&
      pa.every((p) => pb.some((q) => coincide(p, q)))
    );
  }
  return false;
}

function sameConstructions(
  a: WallEntry,
  b: WallEntry,
  shared: Range | undefined,
): boolean {
  if (shared === undefined) return true;
  const changes = [...(a.bands ?? []), ...(b.bands ?? [])]
    .map((band) => band.from)
    .sort((x, y) => x - y);
  const length = shared.base?.at(-1)?.at ?? 0;
  let from = Number.NEGATIVE_INFINITY;
  for (const to of [...changes, Number.POSITIVE_INFINITY]) {
    const strip: Range = {};
    if (Number.isFinite(from)) strip.base = level(length, from);
    if (Number.isFinite(to)) strip.top = level(length, to);
    if (
      to > from &&
      constructionAt(a.wall.construction, a.bands, from) !==
        constructionAt(b.wall.construction, b.bands, from) &&
      intersect(shared, strip, 1e-9) !== undefined
    )
      return false;
    from = to;
  }
  return true;
}

/** Whether two numbers that may be absent are both absent, or within the tolerance. */
function sameNumber(x?: number, y?: number): boolean {
  return x === undefined || y === undefined ? x === y : near(x, y);
}

/**
 * Whether two wall types make the same wall: the same construction and thickness, and the same
 * party flag, whether each is named or written in place.
 */
function sameWall(a?: WallType, b?: WallType): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.construction === b.construction &&
    near(a.thickness, b.thickness) &&
    a.party === b.party
  );
}

/**
 * Whether two arcades are alike in everything but their sills and division lines, which depend on
 * the frame and edge each is written in.
 */
function sameArcade(a: Arcade, b: Arcade): boolean {
  const sameSupport =
    a.support.kind === b.support.kind &&
    ("diameter" in a.support && "diameter" in b.support
      ? near(a.support.diameter, b.support.diameter)
      : "width" in a.support &&
        "width" in b.support &&
        near(a.support.width, b.support.width) &&
        near(a.support.depth, b.support.depth));
  const sameRespond =
    a.respond === undefined || b.respond === undefined
      ? a.respond === b.respond
      : a.respond.kind === b.respond.kind &&
        near(a.respond.width, b.respond.width) &&
        near(a.respond.projection, b.respond.projection);
  return (
    a.kind === b.kind &&
    sameSupport &&
    sameRespond &&
    near(a.height, b.height) &&
    a.head === b.head &&
    sameNumber(a.rise, b.rise) &&
    sameWall(a.wall, b.wall)
  );
}

/** The plot heights an entry's `base` and `top` limit its wall to. */
export function entryRange(space: Governed, entry: WallEntry): Range {
  const range: Range = {};
  if (entry.base !== undefined) {
    range.base = level(
      space.base.at(-1)?.at ?? 0,
      entry.base + space.space.datum,
    );
  }
  if (entry.top !== undefined) {
    range.top = level(
      space.base.at(-1)?.at ?? 0,
      entry.top + space.space.datum,
    );
  }
  return range;
}

/** Whether an entry's `base` and `top` leave its wall no height within the heights its space governs. */
export function emptyEntry(space: Governed): boolean {
  const entry = space.space.space.edges[space.edge.edge];
  if (typeof entry !== "object" || entry === null || entry.entry !== "wall") {
    return false;
  }
  if (entry.base === undefined && entry.top === undefined) return false;
  const governedRange: Range = { base: space.base };
  if (space.top !== undefined) governedRange.top = space.top;
  return split(governedRange, entryRange(space, entry)).inside === undefined;
}

/** A band with the spaces that govern it and what stands in it. */
export function band(
  raw: RawBand,
  range: Range,
  stands: Standing,
): Band | undefined {
  if (range.base === undefined) return undefined;
  const result: Band = { base: range.base, stands };
  if (range.top !== undefined) result.top = range.top;
  if (raw.left !== undefined) result.left = raw.left.space.id;
  if (raw.right !== undefined) result.right = raw.right.space.id;
  return result;
}

/** The side opposite `side`. */
function opposite(side: Side): Side {
  return side === "left" ? "right" : "left";
}

/** What stands in a band whose governing spaces state or leave their entries, as bands. */
export function standIn(raw: RawBand, report: Report): Band[] {
  const all = governors(raw);
  const [first] = all;
  if (first === undefined) return [];
  const stated = all.map((g) => ({
    space: g,
    ...statedBy(g, g === raw.left ? raw.right : raw.left),
  }));
  const stating = stated.filter((s) => s.entry !== null);
  const open = (range: Range) => band(raw, range, { is: "open" });
  const unlimited = (space: Governed) =>
    report(
      entryFeature(space),
      entryPath(space),
      "nothing sets the top of the wall",
    );

  let source: { space: Governed; entry: Exclude<Stated, null> } | undefined;
  const [one, two] = stating;
  if (one !== undefined && one.entry !== null) {
    source = { space: one.space, entry: one.entry };
    if (two !== undefined && two.entry !== null) {
      if (!sameEntry(one.space, one.entry, two.space, two.entry, raw)) {
        report(
          entryFeature(two.space),
          entryPath(two.space),
          `the entry differs from the one space "${one.space.space.id}" states for the same stretch`,
        );
      }
    }
  }

  if (source === undefined) {
    const roofed = all.filter((g) => g.space.roofed).length;
    if (roofed === 0) return keep([open(raw)]);
    const which = roofed === 2 ? "partition" : "wall";
    const wall = first.space.holder.defaults[which];
    const name = first.edge.name;
    if (wall === undefined) {
      if (!stated.some((s) => s.unresolved)) {
        report(
          entryFeature(first),
          entryPath(first),
          `the wall needs a default "${which}" wall type, and none is stated`,
        );
      }
      return keep([open(raw)]);
    }
    if (raw.top === undefined) unlimited(first);
    return keep([
      band(raw, raw, {
        is: "wall",
        name,
        wall,
        source: { by: "default", default: which, space: first.space.id },
      }),
    ]);
  }

  const { space, entry } = source;
  const name = space.edge.name;
  if (entry === "open") return keep([open(raw)]);
  const other = space === raw.left ? raw.right : raw.left;
  if (entry.entry === "arcade") {
    if (raw.top === undefined) unlimited(space);
    return keep([
      band(raw, raw, {
        ...arcadeHeights(space, entry),
        is: "arcade",
        name,
        arcade: entry.arcade,
        lines: linesAlong(space, entry),
        source: { by: "entry", space: space.space.id, edge: space.edge.edge },
      }),
    ]);
  }
  const parts = split(raw, entryRange(space, entry));
  const bands: (Band | undefined)[] = [];
  if (parts.below !== undefined) bands.push(open(parts.below));
  if (parts.inside !== undefined) {
    if (parts.inside.top === undefined) unlimited(space);
    if (entry.party && other !== undefined) {
      report(
        entryFeature(space),
        entryPath(space),
        `a party wall cannot have a space on its far side, but space "${other.space.id}" lies there`,
      );
    }
    const stands: WallStanding = {
      is: "wall",
      name,
      wall: entry.wall,
      source: { by: "entry", space: space.space.id, edge: space.edge.edge },
    };
    if (entry.bands !== undefined) stands.bands = entry.bands;
    if (entry.party) stands.party = opposite(space.side);
    bands.push(band(raw, parts.inside, stands));
  }
  if (parts.above !== undefined) bands.push(open(parts.above));
  return keep(bands);
}

/** An arcade's sill, crown and, where it states its rise, springing, in the plot's z. */
function arcadeHeights(
  space: Governed,
  entry: ArcadeEntry,
): Pick<ArcadeStanding, "sill" | "crown" | "springing"> {
  const sill = entry.arcade.sill + space.space.datum;
  const crown = sill + entry.arcade.height;
  const { rise } = entry.arcade;
  return rise === undefined
    ? { sill, crown }
    : { sill, crown, springing: crown - rise };
}

/** An arcade's division lines that lie on a stretch, as distances along the stretch, in order. */
function linesAlong(
  space: Governed,
  entry: ArcadeEntry,
): { number: number; at: number }[] {
  const { from, to, reversed } = space.edge;
  return entry.arcade.division.lines
    .filter((line) => from - TOLERANCE <= line.at && line.at <= to + TOLERANCE)
    .map((line) => ({
      number: line.number,
      at: Math.max(
        0,
        Math.min(to - from, reversed ? to - line.at : line.at - from),
      ),
    }))
    .sort((a, b) => a.at - b.at);
}

export function keep(bands: (Band | undefined)[]): Band[] {
  return bands.filter((b): b is Band => b !== undefined);
}
