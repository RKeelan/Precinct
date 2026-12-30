/**
 * Working out the bodies of a model's walls, the fills of their junctions, the clear interiors of
 * its spaces and the bays of its arcades, with the consistency findings that these make possible.
 */

import type { Finding } from "../findings.ts";
import { placePoint } from "../model/region.ts";
import type { BuildingModel, Sort } from "../model/types.ts";
import { boxOf } from "../walls/box.ts";
import { deriveWalls } from "../walls/derive.ts";
import { type Plan, planOf } from "../walls/plan.ts";
import { heightOut } from "../model/frames.ts";
import { holderById } from "../model/queries.ts";
import { inset, lengthsOf, thicknessIn } from "./interiors.ts";
import type { Report } from "../walls/report.ts";
import type { Walls } from "../walls/types.ts";
import { arcadeBays, type Spanless, type TooTall } from "./arcades.ts";
import { checkEntrances } from "./entrance-checks.ts";
import { clearInterior, lengthsBySpace } from "./interiors.ts";
import { bodiesOf, joinBodies } from "./junctions.ts";
import { type Layout, topOf } from "./layout.ts";
import { checkOpenings, cutOf, placeAll } from "./opening-checks.ts";
import { bodyPieces } from "./outlines.ts";
import { checkCourses, checkFootprints } from "./placement-checks.ts";
import { allHolders } from "../model/queries.ts";
import { roofCuts } from "./roof-abutments.ts";
import { checkInteriorsClear, checkSpaceOverlaps } from "./space-checks.ts";
import { masonryAt } from "./spots.ts";
import { checkStairs } from "./stair-checks.ts";
import type { Bodies } from "./types.ts";
import { checkBodyOverlaps, checkHeads, checkSpans } from "./wall-checks.ts";

export interface BodiesResult {
  walls: Walls;
  bodies: Bodies;
  /** The consistency findings the bodies, junctions and clear interiors make possible. */
  findings: Finding[];
}

/** What to leave out of the checks: those that need a feature of a sort that did not resolve. */
export interface Skipping {
  unresolved: ReadonlySet<Sort>;
}

/**
 * Works out the bodies of a model's walls and the clear interiors of its spaces, from the walls
 * derived from it, where they have been already.
 */
export function deriveBodies(
  model: BuildingModel,
  derived: Walls = deriveWalls(model).walls,
  skipping: Skipping = { unresolved: new Set() },
): BodiesResult {
  const walls = derived;
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const report: Report = (feature, path, message) => {
    const key = `${feature}\u0000${path}\u0000${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ category: "consistency", message, feature, path });
  };
  const { layout, spanless, tooTall } = layoutOf(model, walls, report);
  const { bodies, arcades } = layout;
  const fills = layout.fills.map(({ box: _, ...fill }) => fill);
  const interiors = [...layout.interiors.values()];
  const { unresolved } = skipping;
  const all = (...sorts: Sort[]) => sorts.every((s) => !unresolved.has(s));
  checkSpaceOverlaps(layout);
  checkInteriorsClear(layout);
  checkBodyOverlaps(layout);
  checkSpans(layout, spanless);
  checkHeads(layout, tooTall);
  const placed = all("opening") ? placeAll(layout) : [];
  const surfaces = new Map(
    layout.plan.roofs.map((surface) => [surface.id, surface]),
  );
  for (const holder of allHolders(model)) {
    for (const roof of holder.roofs.values()) {
      const surface = surfaces.get(roof.id);
      if (surface && roof.abutments !== undefined)
        roofCuts(layout, roof, surface, placed);
    }
  }
  if (all("opening")) {
    checkOpenings(layout, placed, all("support"));
    checkEntrances(layout, placed);
  }
  if (all("opening", "area", "shaft")) checkStairs(layout, placed);
  if (all("course")) checkCourses(layout);
  if (all("opening", "support", "fixture")) checkFootprints(layout, placed);
  return {
    walls,
    bodies: {
      bodies,
      fills: fills.map(
        ({ stretches: _, faces: _faces, finishes: _finishes, ...fill }) => fill,
      ),
      interiors,
      arcades,
      openings: placed.map(cutOf),
    },
    findings,
  };
}

/**
 * The bodies of a model's walls, the fills of their junctions, the clear interiors of its spaces
 * and the bays of its arcades, as the checks and the builder work from them, with the bays whose
 * openings have no span and the arcades whose heads are too tall for them.
 */
export function layoutOf(
  model: BuildingModel,
  walls: Walls,
  report: Report,
): { layout: Layout; spanless: Spanless[]; tooTall: TooTall[] } {
  const authored = planOf(model);
  const lengths = lengthsBySpace(walls);
  const podiums = authored.spaces.flatMap((space) => {
    if (!space.podium) return [];
    const holder = holderById(model, space.space.levelHolder);
    const level = holder?.levels.get(space.space.level);
    const bottom =
      level?.from === undefined || holder === undefined
        ? 0
        : heightOut(holder.frame, level.from);
    if (bottom >= space.floor) return [];
    const edges = lengthsOf(space, lengths.get(space.id));
    const outline = inset(
      edges,
      edges.map(
        ({ stretch }) =>
          -thicknessIn(walls, stretch, space.floor, space.floor + 0.01) / 2,
      ),
    );
    return [
      {
        id: space.id,
        path: space.space.path,
        construction: level?.construction ?? "masonry",
        outline,
        box: boxOf(outline),
        bottom,
        top: space.floor,
        mode: "subtractive" as const,
      },
    ];
  });
  const plan: Plan = { ...authored, masses: [...authored.masses, ...podiums] };
  const bodies = bodiesOf(walls);
  const { slices, fills } = joinBodies(walls, bodies);
  const interiors = plan.spaces.map((space) =>
    clearInterior(plan, walls, space, lengths.get(space.id)),
  );
  const pieces = bodies.map((body) => bodyPieces(walls, body));
  const { arcades, spanless, tooTall } = arcadeBays(
    plan,
    walls,
    bodies,
    slices,
    (p) => [
      ...masonryAt({ pieces, plan }, p),
      ...fills
        .filter(({ outline }) => placePoint(p, outline) !== "outside")
        .map((fill): [number, number] => [fill.base, topOf(fill)]),
    ],
  );
  const layout: Layout = {
    model,
    plan,
    walls,
    bodies,
    pieces,
    fills: fills.map((fill) => ({ ...fill, box: boxOf(fill.outline) })),
    interiors: new Map(interiors.map((i) => [i.space, i])),
    arcades,
    slices,
    report,
  };
  return { layout, spanless, tooTall };
}

/**
 * The consistency findings that need the bodies of the walls, from the walls derived from the
 * model where they have been already. There are none where a space, free-standing wall, mass or
 * roof did not resolve; the checks that need an opening, course, support or fixture are left out
 * where one of that sort did not resolve.
 */
export function checkBodies(model: BuildingModel, derived?: Walls): Finding[] {
  const unresolved = new Set<Sort>();
  for (const entry of model.features.values()) {
    if (!entry.resolved) unresolved.add(entry.sort);
  }
  for (const sort of ["space", "wall", "mass", "roof"] as const) {
    if (unresolved.has(sort)) return [];
  }
  return deriveBodies(model, derived ?? deriveWalls(model).walls, {
    unresolved,
  }).findings;
}
