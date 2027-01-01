/**
 * The placement record of a landmark, made from a building model, its two exterior drawings and the
 * assignments of an export request. See `docs/specs/landmark.md`.
 */

import type { Finding } from "../findings.ts";
import type { LandmarkFile } from "../format/landmark.ts";
import type { Ring } from "../layout/arrangement.ts";
import {
  arrange,
  inRing,
  isSliver,
  ringSegments,
} from "../layout/arrangement.ts";
import type { ExteriorPair, Vec2, Vec3 } from "../look.ts";
import type { BuildingModel, Id } from "../model/types.ts";
import { distance, type Point } from "../model/vector.ts";
import { checkPlacement } from "./check.ts";
import { coverageFaults, coverageOf, drawnGround } from "./coverage.ts";
import { crossingOf } from "./crossing.ts";
import { boundsOf, highestOver, roofFaces } from "./drawings.ts";
import { type MemberPlan, membersOf, occupiedPlan } from "./members.ts";
import { areaOf, clean, cleanPoint, show } from "./rings.ts";
import { type Report, reportTo, type Site, siteOf } from "./site.ts";
import { thresholdsOf } from "./thresholds.ts";
import type {
  LandmarkCrossing,
  LandmarkMember,
  LandmarkThreshold,
  PlacementRecord,
} from "./types.ts";

export {
  checkLimits,
  type DrawingLimits,
  type DrawingReport,
  type LandmarkLimits,
  type LandmarkReport,
  landmarkLimits,
  landmarkReport,
} from "./budget.ts";
export { checkPlacement } from "./check.ts";
export {
  checkPacked,
  type ExportedLandmark,
  type PackedCheck,
  type PackedReport,
} from "./packed.ts";
export type * from "./types.ts";

/** The assignments of a request that its placement record is made from. */
export type LandmarkAssignments = Pick<
  LandmarkFile,
  "members" | "thresholds" | "crossing"
>;

export type PlacementResult =
  | { ok: true; record: PlacementRecord }
  | {
      ok: false;
      /**
       * What the findings are about, and what their paths point into: the request, which must state
       * something or states it wrongly, or the finished record, which breaks a rule that no request
       * can mend.
       */
      about: "request" | "record";
      findings: Finding[];
    };

/** What a request and a building give between them, before anything is drawn. */
interface Assigned {
  site: Site;
  bridges: Set<Id>;
  members: Map<Id, MemberPlan>;
  thresholds: Record<Id, LandmarkThreshold>;
  crossing?: LandmarkCrossing;
}

/** Checks the assignments of a request against a building, without drawing it. */
export function checkAssignments(
  model: BuildingModel,
  request: LandmarkAssignments = {},
): Finding[] {
  const findings: Finding[] = [];
  assign(model, request, reportTo(findings));
  return findings;
}

function assign(
  model: BuildingModel,
  request: LandmarkAssignments,
  report: Report,
): Assigned | undefined {
  let faulty = false;
  const fail: Report = (...finding) => {
    faulty = true;
    report(...finding);
  };
  const site = siteOf(model);
  // The members cannot be told from the bridge until its deck is found.
  const deck = request.crossing && crossingOf(site, request.crossing, fail);
  if (request.crossing !== undefined && deck === undefined) return undefined;
  const bridges = deck?.bridges ?? new Set<Id>();
  const parts = site.parts.filter((part) => !bridges.has(part.building));
  if (parts.length === 0 && deck === undefined) {
    fail("", 'state "crossing": the plot has no building above ground');
    return undefined;
  }
  const members = membersOf(site, parts, request.members ?? {}, fail);
  const rings = faulty
    ? undefined
    : new Map(
        [...members].map(([key, member]): [Id, Ring] => [key, member.ring]),
      );
  const thresholds = thresholdsOf(
    site,
    rings,
    bridges,
    request.thresholds ?? {},
    fail,
  );
  if (faulty) return undefined;
  return { site, bridges, members, thresholds, crossing: deck?.crossing };
}

/**
 * The placement record shared by a building's two exterior drawings, or findings that say what the
 * request must state or states wrongly. `pair` is what `buildExteriors` makes of `model`.
 */
export function placementRecord(
  model: BuildingModel,
  pair: ExteriorPair,
  request: LandmarkAssignments = {},
): PlacementResult {
  const findings: Finding[] = [];
  const report = reportTo(findings);
  const assigned = assign(model, request, report);
  if (assigned === undefined) return { ok: false, about: "request", findings };
  const record = recordOf(assigned, pair);
  findings.push(
    ...checkPlacement(record),
    ...checkDrawn(assigned, record, pair),
  );
  return findings.length > 0
    ? { ok: false, about: "record", findings }
    : { ok: true, record };
}

function recordOf(
  { site, bridges, members, thresholds, crossing }: Assigned,
  pair: ExteriorPair,
): PlacementRecord {
  const { plot, model } = site.context;
  const topOf = ({ ring, roofs, structure }: MemberPlan): number => {
    const own = roofFaces(pair.near, (feature) =>
      roofs.has(roofOf(model, feature)),
    );
    const roof = highestOver(ring, own);
    // The drawing holds the roof in single precision.
    return roof === undefined ? structure : Math.round(roof * 1e5) / 1e5;
  };
  const principal = model.plot.outline.edges[model.plot.frontage[0] as number];
  const start = principal?.start as Point;
  const frontage = plot.findIndex((p) => distance(p, start) <= 1e-9);
  const end = plot[(frontage + 1) % plot.length] as Point;
  const length = distance(start, end);
  return {
    origin: [0, 0, 0],
    bounds: boundsOf(pair),
    plot: plot.map(cleanPoint),
    frontage,
    facing: cleanUnit([
      (end[1] - start[1]) / length,
      (start[0] - end[0]) / length,
    ]),
    members: Object.fromEntries(
      [...members].map(([key, member]): [Id, LandmarkMember] => [
        key,
        {
          ring: member.ring.map(cleanPoint),
          datum: clean(member.datum),
          height: clean(topOf(member) - member.datum),
          storeys: member.storeys,
          floorArea: clean(member.floorArea),
        },
      ]),
    ),
    thresholds: Object.fromEntries(
      Object.entries(thresholds).map(([key, { at, out, serves }]) => [
        key,
        { at: at.map(clean) as Vec3, out: cleanUnit(out), serves },
      ]),
    ),
    coverage: coverageOf(site, bridges).map(({ layer, outer, holes }) => ({
      layer,
      outer: outer.map((p) => p.map(clean) as Vec3),
      holes: holes.map((hole) => hole.map((p) => p.map(clean) as Vec3)),
    })),
    ...(crossing === undefined
      ? {}
      : {
          crossing: {
            ...crossing,
            out: crossing.out.map(cleanUnit) as [Vec2, Vec2],
          },
        }),
  };
}

/** The roof that a feature is, or is part of. */
function roofOf(model: BuildingModel, feature: Id): Id {
  const entry = model.features.get(feature);
  return entry === undefined ||
    entry.sort === "roof" ||
    entry.parent === undefined
    ? feature
    : roofOf(model, entry.parent);
}

/** A unit vector without a negative zero or the round-off of a direction along an axis. */
function cleanUnit([x, y]: Vec2): Vec2 {
  if (Math.abs(x) < 1e-12) return [0, Math.sign(y)];
  if (Math.abs(y) < 1e-12) return [Math.sign(x), 0];
  return [x, y];
}

/** The most differences reported between the coverage and the ground of one drawing. */
const MOST_FAULTS = 3;

/** Checks a record against the plan and the drawings it is made from. */
function checkDrawn(
  { site, bridges }: Assigned,
  record: PlacementRecord,
  pair: ExteriorPair,
): Finding[] {
  const findings: Finding[] = [];
  const report = reportTo(findings);
  const parts = site.parts.filter((part) => !bridges.has(part.building));
  const plan = occupiedPlan(parts);
  const rings = Object.values(record.members).map((member) => member.ring);
  const outlines = plan.flatMap(({ outer, holes }) => [outer, ...holes]);
  for (const face of arrange(ringSegments([...outlines, ...rings]))) {
    if (isSliver(face)) continue;
    const occupied = plan.some(
      ({ outer, holes }) =>
        inRing(face.sample, outer) &&
        !holes.some((hole) => inRing(face.sample, hole)),
    );
    if (occupied === rings.some((ring) => inRing(face.sample, ring))) continue;
    report(
      "/members",
      `the members ${occupied ? "leave out" : "cover ground beyond"} the occupied plan near ${show(face.sample)}, ${areaOf(face).toFixed(3)} m2`,
    );
  }
  for (const [level, drawing] of Object.entries(pair)) {
    const ground = drawnGround(site.context, drawing, bridges);
    for (const fault of coverageFaults(
      site.context,
      record.coverage,
      ground,
      drawing,
      bridges,
    ).slice(0, MOST_FAULTS))
      report("", `${level} drawing: ${fault}`);
  }
  return findings;
}
