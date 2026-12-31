/**
 * The consistency checks of spaces against each other and against the walls round them:
 *
 * - two spaces that overlap, other than a space of the plot and a space of a building;
 * - a clear interior that overlaps the body of a derived wall or the fill of a junction, in a space
 *   without `inWall`, or a building's clear interior that a free-standing wall of the plot overlaps.
 *   A building's free-standing wall may stand inside a space, as a screen does, and so may the
 *   plot's inside a space of the plot;
 * - a space with `inWall` whose clear interior overlaps another's.
 *
 * Two spaces overlap where, at some point inside both outlines, their extents share a range of
 * heights. A space with `inWall` is tested with its clear interior against the clear interiors of
 * other spaces. A space whose top follows its roofs is tested at points over the area the two
 * share.
 */

import type { Edge } from "../model/edges.ts";
import { overlap, placePoint } from "../model/region.ts";
import { meetings } from "../model/shape.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import { type Box, boxOf } from "../walls/box.ts";
import { type Extent, ExtentIndex } from "../walls/extent-index.ts";
import type { PlanSpace } from "../walls/plan.ts";
import { planeHeight } from "../walls/roofs.ts";
import { pointsOver, topAt } from "./interiors.ts";
import {
  boxesMeet,
  fillsNear,
  type Layout,
  piecesNear,
  shared,
  topOf,
} from "./layout.ts";
import type { Body } from "./types.ts";

/** Whether the top of a space is the same everywhere over it. */
function levelTop(space: PlanSpace): boolean {
  return space.space.ceiling !== "roof";
}

/** Points inside both outlines: spread over each, and near where their edges meet. */
function pointsInBoth(a: PlanSpace, b: PlanSpace): [number, number][] {
  const near: [number, number][] = [];
  for (const ea of a.outline) {
    for (const eb of b.outline) {
      for (const p of meetings(ea, eb)) {
        for (const [dx, dy] of [
          [0.01, 0.01],
          [0.01, -0.01],
          [-0.01, 0.01],
          [-0.01, -0.01],
        ] as const) {
          near.push([p[0] + dx, p[1] + dy]);
        }
      }
    }
  }
  return [...pointsOver(a), ...pointsOver(b), ...near].filter(
    (p) =>
      placePoint(p, a.outline) === "inside" &&
      placePoint(p, b.outline) === "inside",
  );
}

/** Whether the extents of two spaces whose outlines share area share a range of heights there. */
function extentsMeet(layout: Layout, a: PlanSpace, b: PlanSpace): boolean {
  const floor = Math.max(a.floor, b.floor);
  if (levelTop(a) && levelTop(b)) {
    const top = Math.min(
      topAt(layout.plan, a, [0, 0]),
      topAt(layout.plan, b, [0, 0]),
    );
    return top - floor > TOLERANCE;
  }
  return pointsInBoth(a, b).some(
    (p) =>
      Math.min(topAt(layout.plan, a, p), topAt(layout.plan, b, p)) - floor >
      TOLERANCE,
  );
}

/** Whether the clear interiors of two spaces share area through a shared range of heights. */
function interiorsMeet(layout: Layout, a: PlanSpace, b: PlanSpace): boolean {
  const sa = layout.interiors.get(a.id)?.slices ?? [];
  const sb = layout.interiors.get(b.id)?.slices ?? [];
  return sa.some((x) =>
    sb.some(
      (y) =>
        shared(x.base, topOf(x), y.base, topOf(y)) > TOLERANCE &&
        overlap(x.outline, y.outline),
    ),
  );
}

/** Reports spaces that overlap, and inWall spaces whose clear interiors overlap another's. */
export function checkSpaceOverlaps(layout: Layout): void {
  const spaces = [...layout.plan.spaces].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  const extents = spaces.map((space) => {
    const { box, floor } = space;
    // The top of a space open to its roofs differs from place to place.
    if (space.space.inWall || !levelTop(space)) return box;
    return { ...box, low: floor, high: topAt(layout.plan, space, [0, 0]) };
  });
  const index = ExtentIndex.of(extents);
  for (const [i, a] of spaces.entries()) {
    for (const j of index.meeting(extents[i] as Extent)) {
      const b = spaces[j] as PlanSpace;
      if (j <= i || a.ofPlot !== b.ofPlot) continue;
      if (!boxesMeet(a.box, b.box)) continue;
      const path = `${b.space.path}/outline`;
      if (a.space.inWall || b.space.inWall) {
        if (interiorsMeet(layout, a, b)) {
          const [inWall, other] = b.space.inWall ? [b, a] : [a, b];
          layout.report(
            inWall.id,
            `${inWall.space.path}/outline`,
            `the space's clear interior overlaps the clear interior of space "${other.id}"`,
          );
        }
        continue;
      }
      if (overlap(a.outline, b.outline) && extentsMeet(layout, a, b)) {
        layout.report(b.id, path, `the space overlaps space "${a.id}"`);
      }
    }
  }
}

/**
 * Reports each clear interior that overlaps the body of a derived wall, the fill of a junction, or
 * the body of a free-standing wall of the plot where the space is a building's.
 */
export function checkInteriorsClear(layout: Layout): void {
  for (const space of layout.plan.spaces) {
    if (space.space.inWall) continue;
    const slices = (layout.interiors.get(space.id)?.slices ?? []).map((s) => ({
      ...s,
      section: boxOf(s.outline),
    }));
    const hit = new Set<string>();
    const meets = (
      name: string,
      base: number,
      top: number,
      outline: Edge[],
      box: Box,
    ) =>
      !hit.has(name) &&
      slices.some((s) => {
        const low = Math.max(s.base, base);
        return (
          shared(s.base, topOf(s), base, top) > TOLERANCE &&
          boxesMeet(s.section, box) &&
          overlap(s.outline, outline) &&
          (space.space.ceiling !== "roof" ||
            roofMayReach(layout, outline, box, s.section, low + TOLERANCE))
        );
      });
    const near = slices.map((s) => ({
      ...s.section,
      low: s.base,
      high: s.top,
    }));
    for (const { body: index, piece } of near.flatMap((extent) =>
      piecesNear(layout, extent),
    )) {
      const body = layout.bodies[index] as Body;
      const plots = ofPlot(layout, body.stretch);
      if (body.derived ? space.ofPlot !== plots : space.ofPlot || !plots) {
        continue;
      }
      if (meets(body.name, piece.base, piece.top, piece.outline, piece.box)) {
        hit.add(body.name);
      }
    }
    for (const place of near.flatMap((extent) => fillsNear(layout, extent))) {
      const fill = layout.fills[place] as Layout["fills"][number];
      if (!fill.derived) continue;
      if (fill.stretches.some((s) => ofPlot(layout, s) !== space.ofPlot)) {
        continue;
      }
      const name = `fill:${fill.name}`;
      if (meets(name, fill.base, topOf(fill), fill.outline, fill.box)) {
        hit.add(name);
      }
    }
    for (const name of [...hit].sort()) {
      const wall = name.startsWith("fill:") ? name.slice(5) : name;
      layout.report(
        space.id,
        `${space.space.path}/outline`,
        name.startsWith("fill:")
          ? `the space's clear interior overlaps the fill of a junction of wall "${wall}"`
          : `the space's clear interior overlaps wall "${wall}"`,
      );
    }
  }
}

/** Bounds the local ceiling height over the intersection of the masonry and interior slice. */
function roofMayReach(
  layout: Layout,
  outline: Edge[],
  masonry: Box,
  section: Box,
  height: number,
): boolean {
  return layout.plan.roofs.some((roof) => {
    if (!boxesMeet(roof.box, masonry)) return false;
    const x0 = Math.max(masonry.min[0], section.min[0], roof.box.min[0]);
    const x1 = Math.min(masonry.max[0], section.max[0], roof.box.max[0]);
    const y0 = Math.max(masonry.min[1], section.min[1], roof.box.min[1]);
    const y1 = Math.min(masonry.max[1], section.max[1], roof.box.max[1]);
    if (x1 <= x0 || y1 <= y0) return false;
    // Each plane bounds the surface from above. Curved surfaces keep the slice's bound.
    return (
      (roof.planes?.every(
        (plane) =>
          planeHeight(plane, [
            plane.gradient[0] >= 0 ? x1 : x0,
            plane.gradient[1] >= 0 ? y1 : y0,
          ]) > height,
      ) ??
        true) &&
      overlap(roof.outline, outline)
    );
  });
}

/**
 * Whether a stretch is a centreline of the plot's alone: the path of a free-standing wall of the
 * plot, or an edge of the plot's spaces alone.
 */
export function ofPlot(layout: Layout, stretch: number): boolean {
  const s = layout.walls.stretches[stretch];
  if (s === undefined) return false;
  if (s.freeWall !== undefined) {
    const { wall } = s.freeWall;
    return layout.plan.walls.find((w) => w.id === wall)?.holder.sort === "plot";
  }
  return (
    s.edges.length > 0 &&
    s.edges.every((e) => layout.plan.spaceById.get(e.space)?.ofPlot ?? false)
  );
}
