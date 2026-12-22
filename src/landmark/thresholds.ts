/** The public entrances of the precinct, and the members each serves. */

import { walledRound } from "../bodies/entrance-checks.ts";
import type { Layout } from "../bodies/layout.ts";
import type { Placed } from "../bodies/opening-checks.ts";
import {
  across,
  masonryFace,
  opposite,
  spacesAt,
  spotOf,
  standingAt,
  thicknessAt,
} from "../bodies/spots.ts";
import type { LandmarkFile, ThresholdRequest } from "../format/landmark.ts";
import { inRing, type Ring } from "../layout/arrangement.ts";
import { buildingFor, solidAt } from "../layout/context.ts";
import { facePoint, holeFrame } from "../layout/holes.ts";
import { stationAt } from "../model/edges.ts";
import { pointer } from "../model/pointer.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import type { Id } from "../model/types.ts";
import { add, scale } from "../model/vector.ts";
import type { Band, Stretch } from "../walls/types.ts";
import { hitsAlong } from "./rings.ts";
import type { Report, Site } from "./site.ts";
import type { LandmarkThreshold } from "./types.ts";

/** How far to either side of a wall's outward face its surroundings are looked for. */
const BEYOND = 0.05;
/** How far above its floor a passage must be clear. */
const HEADROOM = 1;

type Place = Pick<LandmarkThreshold, "at" | "out">;

/**
 * The thresholds of the record, and the members they serve. Where the members could not be made
 * out, `rings` is undefined, and only what does not depend on them is checked. The entrances of the plot
 * and the passages the request states take the place of the buildings' entrances. The entrances of
 * `bridges`, the buildings that carry the deck of a crossing, lead to no member.
 */
export function thresholdsOf(
  site: Site,
  rings: ReadonlyMap<Id, Ring> | undefined,
  bridges: ReadonlySet<Id>,
  requests: NonNullable<LandmarkFile["thresholds"]>,
  report: Report,
): Record<Id, LandmarkThreshold> {
  if (rings?.size === 0) {
    for (const key of Object.keys(requests))
      report(
        pointer("/thresholds", key),
        "the record has no member for an entrance to serve",
      );
    return {};
  }
  let faulty = false;
  const fail: Report = (...finding) => {
    faulty = true;
    report(...finding);
  };
  const gated =
    site.entrances.some((p) => p.holder.sort === "plot") ||
    Object.values(requests).some(({ edge }) => edge !== undefined);
  const openings = new Map(
    site.entrances
      .filter((p) =>
        gated
          ? p.holder.sort === "plot"
          : !bridges.has(buildingFor(site.context, p.opening.id)),
      )
      .map((p) => [p.opening.id, p]),
  );
  const thresholds: Record<Id, LandmarkThreshold> = {};
  for (const [key, request] of Object.entries(requests)) {
    const fault = keyFault(site, openings, gated, key, request);
    if (fault !== undefined) fail(pointer("/thresholds", key), fault);
    request.serves.forEach((id, i) => {
      if (rings?.has(id) === false)
        fail(
          pointer("/thresholds", key, "serves", i),
          `there is no member "${id}"`,
        );
    });
    if (fault !== undefined || request.edge === undefined) continue;
    const place = passagePlace(site, rings, key, request, fail);
    if (place === undefined) continue;
    const facing = rings && facedBy(site, place, rings);
    if (facing !== undefined)
      fail(
        pointer("/thresholds", key),
        `edge ${request.edge} of "${key}" faces member "${facing}", not the way out of the plot; mark an opening as an entrance instead`,
      );
    thresholds[key] = { ...place, serves: request.serves };
  }
  for (const [id, placed] of openings) {
    const place = openingPlace(site, placed);
    const serves =
      requests[id]?.serves ?? (gated ? [] : rings && containing(place, rings));
    if (serves?.length === 0)
      fail(
        pointer("/thresholds", id),
        `state "serves", the members this ${gated ? "gate" : "entrance"} serves`,
        id,
      );
    thresholds[id] = { ...place, serves: serves ?? [] };
  }
  if (!faulty) {
    const served = new Set(Object.values(thresholds).flatMap((t) => t.serves));
    for (const key of rings?.keys() ?? [])
      if (!served.has(key))
        fail("/thresholds", `no entrance serves member "${key}"`);
  }
  return thresholds;
}

/** The first member on the way straight out from a passage to the plot's outline. */
function facedBy(
  { context }: Site,
  { at, out }: Place,
  rings: ReadonlyMap<Id, Ring>,
): Id | undefined {
  const start = add([at[0], at[1]], scale(out, BEYOND));
  if (!inRing(start, context.plot)) return undefined;
  const [edge = Number.POSITIVE_INFINITY] = hitsAlong(start, out, context.plot);
  let nearest = edge;
  let faced: Id | undefined;
  for (const [key, ring] of rings) {
    const [hit] = hitsAlong(start, out, ring);
    if (hit === undefined || hit >= nearest) continue;
    nearest = hit;
    faced = key;
  }
  return faced;
}

/** The member whose wall a building's entrance is in. */
function containing(
  { at, out }: Place,
  rings: ReadonlyMap<Id, Ring>,
): string[] {
  const within = add([at[0], at[1]], scale(out, -BEYOND));
  return [...rings].flatMap(([key, ring]) =>
    inRing(within, ring) ? [key] : [],
  );
}

/** What is wrong with the key of a threshold in the request. */
function keyFault(
  { context }: Site,
  openings: ReadonlyMap<Id, Placed>,
  gated: boolean,
  key: Id,
  { edge }: ThresholdRequest,
): string | undefined {
  const sort = context.model.features.get(key)?.sort;
  if (edge !== undefined) {
    if (sort === "space") return undefined;
    return sort === "opening"
      ? `"${key}" is an opening, which takes no "edge"`
      : `there is no space "${key}"`;
  }
  if (openings.has(key)) return undefined;
  if (sort === "space")
    return `state "edge", the edge of "${key}" the passage crosses`;
  if (sort !== "opening") return `there is no opening "${key}"`;
  return `"${key}" is not a public entrance${gated ? ", since the plot has gates" : ""}`;
}

/** Where an opening's sill meets the outward face of its wall. */
function openingPlace({ context }: Site, placed: Placed): Place {
  const hole = holeFrame(context, placed);
  const [x, y] = facePoint(hole);
  const drop = Math.min(...hole.front.map((p) => p[1]));
  return { at: [x, y, hole.origin[2] + drop], out: scale(hole.y, -1) };
}

/**
 * Where an unfilled passage crosses the outward face of its member, which may be that of a wall over
 * an open edge. Where there are no `rings`, it is the face of what stands on the edge.
 */
function passagePlace(
  { context }: Site,
  rings: ReadonlyMap<Id, Ring> | undefined,
  key: Id,
  { edge = 0, at: stated }: ThresholdRequest,
  report: Report,
): Place | undefined {
  const { bodies } = context;
  const path = pointer("/thresholds", key);
  const space = bodies.plan.spaceById.get(key);
  const side = space?.outline[edge];
  if (space === undefined || side === undefined) {
    report(pointer(path, "edge"), `space "${key}" has no edge ${edge}`);
    return undefined;
  }
  if (stated !== undefined && stated > side.length + TOLERANCE) {
    report(
      pointer(path, "at"),
      `edge ${edge} of "${key}" is ${Math.round(side.length * 1000) / 1000} m long`,
    );
    return undefined;
  }
  const spot = spotOf(bodies, key, edge, stated ?? side.length / 2);
  const stretch = spot && (bodies.walls.stretches[spot.stretch] as Stretch);
  if (spot === undefined || stretch === undefined) {
    report(path, `the passage leads into the wall of edge ${edge}`);
    return undefined;
  }
  const foot = space.floor + TOLERANCE;
  const front = opposite(spot.near);
  const out = across(stretch, spot.at, front);
  const half = thicknessAt(stretch, spot.at, foot) / 2;
  const reach = masonryFace(bodies, stretch, spot.at, front, foot, half);
  const centre = stationAt(stretch.edge, spot.at).point;
  const inner = add(centre, scale(out, -BEYOND));
  const holder = [...(rings?.values() ?? [])].find((ring) =>
    inRing(inner, ring),
  );
  const [exit] = holder === undefined ? [] : hitsAlong(inner, out, holder);
  const outward = exit === undefined ? reach : exit - BEYOND;
  const face = add(centre, scale(out, outward));
  // The way is clear from what stands on the edge to just beyond the member.
  const steps = Math.max(0, Math.ceil((outward - reach) / BEYOND));
  const way = Array.from({ length: steps + 1 }, (_, i) =>
    add(
      centre,
      scale(out, BEYOND + reach + (i / Math.max(steps, 1)) * (outward - reach)),
    ),
  );
  const stands = standingAt(stretch, spot.at, foot)?.stands;
  const z = space.floor + HEADROOM;
  if (
    (stands !== undefined && !inBay(bodies, stretch, spot.at, stands)) ||
    way.some((p) =>
      solidAt(context, p).some(([low, high]) => low < z && foot < high),
    )
  ) {
    report(path, `masonry stands in the way at edge ${edge} of "${key}"`);
    return undefined;
  }
  const spaces = way.flatMap((p) => spacesAt(bodies, p, z));
  const yard = spaces.find((s) => s.ofPlot && walledRound(bodies, s, stretch));
  if (yard !== undefined) {
    report(
      path,
      `edge ${edge} of "${key}" leads into the walled yard "${yard.id}"`,
    );
    return undefined;
  }
  const inside = spaces.find((s) => !s.ofPlot);
  if (inside !== undefined) {
    report(path, `edge ${edge} of "${key}" leads into "${inside.id}"`);
    return undefined;
  }
  return { at: [face[0], face[1], space.floor], out };
}

/** Whether what stands on a stretch is an arcade with one of its bays at a distance along it. */
function inBay(
  bodies: Layout,
  stretch: Stretch,
  at: number,
  stands: Band["stands"],
): boolean {
  if (stands.is !== "arcade") return false;
  const { space, edge } = stands.source;
  const along = stretch.edges.find((e) => e.space === space && e.edge === edge);
  if (along === undefined) return false;
  const d = along.reversed ? along.to - at : along.from + at;
  return bodies.arcades.some(
    (arcade) =>
      arcade.space === space &&
      arcade.edge === edge &&
      arcade.bays.some(
        (bay) => bay.from + TOLERANCE < d && d < bay.to - TOLERANCE,
      ),
  );
}
