/**
 * The consistency checks of the walls' bodies: two walls whose bodies overlap other than at a
 * junction, a fill that overlaps the body of another wall or another junction's fill, and an
 * arcade one of whose openings has no span or a head taller than the arcade.
 *
 * Bodies are compared as their outlines are, through each range of heights in which their ends
 * are the same, with the ends the junction rule gives them there. The rule shares the ground round
 * each node out between the walls that reach it, so any ground two bodies still share is away from
 * the junction: they run alongside each other, or one crosses the other, or a wall folds back on
 * itself. Where the faces of two walls close on each other and cross beyond the end of either,
 * the walls overlap past the junction too, though the rule shares out the ground between them.
 */

import { overlap } from "../model/region.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import { round } from "../model/divisions.ts";
import type { Spanless, TooTall } from "./arcades.ts";
import {
  boxesMeet,
  fillsNear,
  type Layout,
  piecesNear,
  shared,
  wallPath,
} from "./layout.ts";
import type { Body } from "./types.ts";

/** Reports two walls whose bodies overlap other than at a junction. */
export function checkBodyOverlaps(layout: Layout): void {
  const { bodies, pieces, slices } = layout;
  const reported = new Set<string>();
  const report = (a: Body, b: Body) => {
    const [first, second] = a.name < b.name ? [a, b] : [b, a];
    const key = `${first.name}\u0000${second.name}`;
    if (reported.has(key)) return;
    reported.add(key);
    layout.report(
      second.name,
      wallPath(layout, second),
      `the wall's body overlaps the body of wall "${first.name}"`,
    );
  };
  for (const slice of slices) {
    const n = slice.reaches.length;
    for (const [k, join] of slice.joins.entries()) {
      if (!join.overlaps) continue;
      const a = bodies[slice.reaches[k]?.body ?? -1];
      const b = bodies[slice.reaches[(k + 1) % n]?.body ?? -1];
      if (a !== undefined && b !== undefined && a !== b) report(a, b);
    }
  }
  for (const [i, a] of bodies.entries()) {
    const touching = new Set<number>();
    for (const pa of pieces[i] ?? []) {
      const near = { ...pa.box, low: pa.base, high: pa.top };
      for (const { body: j, piece: pb } of piecesNear(layout, near)) {
        if (j <= i || touching.has(j) || a.stretch === bodies[j]?.stretch)
          continue;
        if (
          shared(pa.base, pa.top, pb.base, pb.top) > TOLERANCE &&
          boxesMeet(pa.box, pb.box) &&
          overlap(pa.outline, pb.outline)
        )
          touching.add(j);
      }
    }
    for (const j of [...touching].sort((x, y) => x - y))
      report(a, bodies[j] as Body);
  }
  checkFillOverlaps(layout);
}

/**
 * Reports a fill that overlaps the body of a wall other than the two it joins, or a fill at
 * another node.
 */
function checkFillOverlaps(layout: Layout): void {
  const { bodies, fills } = layout;
  const between = (fill: Layout["fills"][number]) =>
    `the fill between walls "${fill.walls[0]}" and "${fill.walls[1]}"`;
  const bodyOf = (fill: Layout["fills"][number]) =>
    bodies.find(
      (b) => b.stretch === fill.stretches[0] && b.name === fill.walls[0],
    );
  for (const [f, fill] of fills.entries()) {
    const top = fill.top ?? Number.POSITIVE_INFINITY;
    const near = { ...fill.box, low: fill.base, high: top };
    for (const { body: i, piece: p } of piecesNear(layout, near)) {
      const body = bodies[i] as Body;
      if (fill.stretches.includes(body.stretch)) continue;
      if (
        shared(p.base, p.top, fill.base, top) > TOLERANCE &&
        boxesMeet(p.box, fill.box) &&
        overlap(p.outline, fill.outline)
      ) {
        layout.report(
          body.name,
          wallPath(layout, body),
          `the wall's body overlaps ${between(fill)}`,
        );
      }
    }
    for (const g of fillsNear(layout, near)) {
      const other = fills[g] as Layout["fills"][number];
      if (g <= f || other.node === fill.node) continue;
      if (
        shared(
          fill.base,
          top,
          other.base,
          other.top ?? Number.POSITIVE_INFINITY,
        ) > TOLERANCE &&
        boxesMeet(fill.box, other.box) &&
        overlap(fill.outline, other.outline)
      ) {
        const owner = bodyOf(other);
        layout.report(
          other.walls[0],
          owner === undefined ? "" : wallPath(layout, owner),
          `${between(other)} overlaps ${between(fill)}`,
        );
      }
    }
  }
}

/** Reports each arcade opening with no span. */
export function checkSpans(layout: Layout, spanless: Spanless[]): void {
  for (const { bay, space, edge } of spanless) {
    const written = layout.plan.spaceById.get(space)?.space;
    const path = written?.entryPaths[edge] ?? written?.path ?? "";
    layout.report(bay, `${path}/arcade`, "the arcade's opening has no span");
  }
}

/** Reports each arcade whose head, by its span, would spring from below its sill. */
export function checkHeads(layout: Layout, tooTall: TooTall[]): void {
  for (const { space, edge, rise, height } of tooTall) {
    const written = layout.plan.spaceById.get(space)?.space;
    const path = written?.entryPaths[edge] ?? written?.path ?? "";
    layout.report(
      space,
      `${path}/arcade`,
      `the head's rise of ${round(rise)} is greater than the arcade's height of ${height}`,
    );
  }
}
