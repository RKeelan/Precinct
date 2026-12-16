/**
 * Where each opening lies on the walls, and the check that it lies within the height of its wall:
 * no lower than its foot and no higher than its top, where it stands, and at each jamb up to the
 * springing of its head.
 *
 * An opening's wall is the wall on its edge through the heights its space governs, or the
 * free-standing wall it is placed on. Where nothing stands there, as on an open edge, the opening
 * is cut from masonry, which is checked with the wall bodies.
 */

import { allHolders } from "../model/queries.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import type { Opening } from "../model/types.ts";
import type { Plan } from "./plan.ts";
import { heightAt } from "./profiles.ts";
import type { Report } from "./report.ts";
import type { Band, OpeningPlace, Stretch } from "./types.ts";

/** Where one edge of a space or segment of a path lies along a stretch. */
interface Along {
  stretch: number;
  from: number;
  to: number;
  reversed: boolean;
}

/** An opening with where it lies, and the bands of its wall on its stretch. */
export interface PlacedOpening {
  opening: Opening;
  place: OpeningPlace;
  stretch: Stretch;
  /** The distance along the stretch to a distance along the opening's edge. */
  toStretch: (d: number) => number;
  /** The opening's sill, in the plot's z. */
  sill: number;
  bands: Band[];
}

/** A run of wall bands, one on another, at one place along a stretch. */
interface Run {
  foot: number;
  top: number;
}

function keyOf(on: string, edge: number): string {
  return `${on}:${edge}`;
}

/** The openings that lie on a stretch with a wall or arcade of theirs on it, and where they lie. */
export function placeOpenings(
  plan: Plan,
  stretches: Stretch[],
): PlacedOpening[] {
  const index = new Map<string, Along[]>();
  const add = (key: string, along: Along) => {
    const list = index.get(key) ?? [];
    list.push(along);
    index.set(key, list);
  };
  for (const [stretch, s] of stretches.entries()) {
    for (const e of s.edges) add(keyOf(e.space, e.edge), { stretch, ...e });
    const free = s.freeWall;
    if (free !== undefined)
      add(keyOf(free.wall, free.edge), { stretch, ...free });
  }
  const placed: PlacedOpening[] = [];
  for (const holder of allHolders(plan.model)) {
    for (const opening of holder.openings.values()) {
      const space = holder.spaces.get(opening.on);
      const wall = holder.walls.get(opening.on);
      if (space === undefined && wall === undefined) continue;
      const along = index
        .get(keyOf(opening.on, opening.edge))
        ?.find(
          (a) =>
            a.from - TOLERANCE <= opening.at && opening.at <= a.to + TOLERANCE,
        );
      const stretch = along && stretches[along.stretch];
      if (along === undefined || stretch === undefined) continue;
      const mine = (b: Band) =>
        b.stands.is !== "open" &&
        (space !== undefined
          ? b.left === opening.on || b.right === opening.on
          : b.stands.is === "wall" && b.stands.source.by === "free-wall");
      const bands = stretch.bands.filter(mine);
      if (bands.length === 0) continue;
      const length = stretch.edge.length;
      const toStretch = (d: number) =>
        Math.max(
          0,
          Math.min(length, along.reversed ? along.to - d : d - along.from),
        );
      const at = toStretch(opening.at);
      const datum =
        plan.spaceById.get(opening.on)?.datum ??
        plan.walls.find((w) => w.id === opening.on)?.datum ??
        0;
      const sill =
        opening.sill !== undefined
          ? opening.sill + datum
          : (runsAt(bands, at)[0]?.foot ?? 0);
      const place: OpeningPlace = {
        opening: opening.id,
        stretch: along.stretch,
        at,
      };
      const holding = bands.find(
        (b) =>
          heightAt(b.base, at) <= sill + TOLERANCE &&
          (b.top === undefined || sill < heightAt(b.top, at) - TOLERANCE),
      );
      if (holding !== undefined) place.band = stretch.bands.indexOf(holding);
      placed.push({ opening, place, stretch, toStretch, sill, bands });
    }
  }
  return placed;
}

/** The runs of wall at a distance along a stretch, from the bottom up. */
function runsAt(bands: Band[], at: number): Run[] {
  const runs: Run[] = [];
  const spans = bands
    .map((b) => ({
      foot: heightAt(b.base, at),
      top: b.top === undefined ? Number.POSITIVE_INFINITY : heightAt(b.top, at),
    }))
    .filter((s) => s.top > s.foot + TOLERANCE)
    .sort((a, b) => a.foot - b.foot);
  for (const span of spans) {
    const last = runs[runs.length - 1];
    if (last !== undefined && span.foot <= last.top + TOLERANCE) {
      last.top = Math.max(last.top, span.top);
    } else {
      runs.push({ ...span });
    }
  }
  return runs;
}

/** Checks each placed opening against the wall bands where it stands. */
export function checkOpenings(placed: PlacedOpening[], report: Report): void {
  for (const p of placed) checkOpening(p, report);
}

function checkOpening(placed: PlacedOpening, report: Report): void {
  const { opening, bands, sill, toStretch } = placed;
  const runs = runsAt(bands, placed.place.at);
  const lowest = runs[0]?.foot ?? 0;
  const path = opening.sillWritten ? `${opening.path}/sill` : opening.path;
  const within = (r: Run) =>
    r.foot <= sill + TOLERANCE && sill < r.top - TOLERANCE;
  const run = runs.find(within);
  if (run === undefined) {
    report(
      opening.id,
      path,
      sill < lowest
        ? "the opening's sill is below the foot of its wall"
        : "the opening rises above the top of its wall",
    );
    return;
  }
  const head = sill + opening.height;
  const springing = head - (opening.rise ?? 0);
  const topAt = (d: number) =>
    runsAt(bands, toStretch(d)).find(within)?.top ?? Number.NEGATIVE_INFINITY;
  const jambs = [
    opening.at - opening.width / 2,
    opening.at + opening.width / 2,
  ];
  if (
    head > run.top + TOLERANCE ||
    jambs.some((d) => springing > topAt(d) + TOLERANCE)
  ) {
    report(opening.id, path, "the opening rises above the top of its wall");
  }
}
