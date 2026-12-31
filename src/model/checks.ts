/**
 * The consistency checks that need only the resolved model: heights in order, holes whose sizes
 * agree, walls whose thickness the edge entry states, floor areas within their spaces, fixtures
 * within their roofs, and newels that climb enough in a whole turn for headroom, with a warning
 * for a newel whose treads are shallow. The checks of identifiers, references, outlines,
 * divisions and positions are made as the file resolves.
 *
 * The rules of building.md's Consistency section that need the stretches and roof surfaces are
 * checked as the walls are derived, in `src/walls`: entries that differ on a stretch, a stretch
 * that needs a default wall type, a wall whose top nothing sets or is not above its base, a party
 * wall with a space on its far side, a space open to its roofs that is not wholly under them or
 * whose roof is not above its floor, a roof between a space's floor and its ceiling's top, a slab
 * that reaches below a roof, a space or mass on the ground outside the plot, and an opening above
 * its wall's top or below its foot.
 *
 * The rules that need the bodies of the walls, the fills of their junctions and the clear
 * interiors of spaces are checked as those are worked out, in `src/bodies`: two spaces that
 * overlap, a clear interior that overlaps a derived wall, an inWall space whose clear interior
 * overlaps another's, two walls whose bodies overlap other than at a junction, an arcade opening
 * with no span, an opening off its wall, two openings whose cuts meet, an opening that overlaps an
 * attached support, an inset or recess depth against a thickness the edge entry does not state,
 * an entrance whose inward or outward side is wrong, a precinct with no entrance, a course above
 * the top or below the base of its wall, a support or fixture whose footprint lies outside
 * the space that contains it, a stair that does not arrive at each height it serves, and a floor
 * that is not open over the whole footprint of a stair that rises through it.
 *
 * These rules of building.md's Consistency section are not checked:
 *
 * - a space over an oculus;
 * - a dormer beyond its slope;
 * - a shaft that passes through a vault.
 */

import type * as File from "../format/building.ts";
import type { Finding } from "../findings.ts";
import { round } from "./divisions.ts";
import { circleEdge, type Edge, pathEdges } from "./edges.ts";
import { baseKind, openingFillingKind, riseAtWidth } from "./holders.ts";
import { LEAST_GOING, leastGoing, TURN_CLIMB, windingOf } from "./newel.ts";
import { pointer, valueAt } from "./pointer.ts";
import { allHolders, isBuilt } from "./queries.ts";
import { partlyOverlap, within } from "./region.ts";
import { above, near, TOLERANCE } from "./tolerance.ts";
import type {
  Arcade,
  BuildingModel,
  Hole,
  Holder,
  Id,
  Opening,
  Space,
  Fixture,
} from "./types.ts";
import { add, direction, left, type Point, scale, sub } from "./vector.ts";

/** Runs the model checks and adds their findings. */
export function checkModel(
  model: BuildingModel,
  file: File.BuildingFile,
  findings: Finding[],
): void {
  const report = (feature: Id, path: string, message: string) =>
    findings.push({ category: "consistency", message, feature, path });
  const warn = (feature: Id, path: string, message: string) =>
    findings.push({
      category: "consistency",
      message,
      feature,
      path,
      severity: "warning",
    });

  for (const [id, hole] of model.types.openings) {
    const path = pointer("/types/openings", id);
    checkHole(hole, riseWritten(file, path), (at, message) =>
      report(id, path + at, message),
    );
  }
  for (const holder of allHolders(model)) {
    checkHolder(holder, file, report, warn);
  }
}

export type Report = (feature: Id, path: string, message: string) => void;

function checkHolder(
  holder: Holder,
  file: File.BuildingFile,
  report: Report,
  warn: Report,
): void {
  for (const space of holder.spaces.values()) {
    const { ceiling } = space;
    if (typeof ceiling === "object") {
      if (!above(ceiling.top, space.floor)) {
        report(
          space.id,
          `${space.path}/ceiling/top`,
          "the ceiling's top is not above the floor",
        );
      }
      if (ceiling.vault && !above(ceiling.top, ceiling.springing)) {
        report(
          space.id,
          `${space.path}/ceiling/top`,
          "the vault's top is not above its springing",
        );
      }
    }
    for (const [i, entry] of space.edges.entries()) {
      if (isBuilt(entry) && entry.entry === "arcade") {
        checkArcadeHead(entry.arcade, (message) =>
          report(space.id, pointer(space.path, "edges", i, "arcade"), message),
        );
      }
    }
  }
  for (const mass of holder.masses.values()) {
    if (!above(mass.top, mass.bottom)) {
      report(mass.id, `${mass.path}/top`, "the top is not above the bottom");
    }
  }
  for (const shaft of holder.shafts.values()) {
    if (!above(shaft.to, shaft.from)) {
      report(shaft.id, `${shaft.path}/to`, '"to" is not above "from"');
    }
  }
  for (const stair of holder.stairs.values()) {
    for (let i = 1; i < stair.serves.length; i++) {
      if (!above(stair.serves[i] ?? 0, stair.serves[i - 1] ?? 0)) {
        report(
          stair.id,
          pointer(stair.path, "serves", i),
          "the heights served must be in order, lowest first",
        );
        break;
      }
    }
    if ("exits" in stair && stair.exits.length !== stair.serves.length) {
      report(
        stair.id,
        `${stair.path}/exits`,
        `has ${stair.exits.length} exits, but the stair serves ${stair.serves.length} heights`,
      );
    } else if ("exits" in stair) {
      const { climb, sweeps } = windingOf(
        stair.serves,
        stair.exits,
        stair.clockwise,
      );
      const going = leastGoing(stair.diameter, stair.serves, sweeps);
      if (going < LEAST_GOING - TOLERANCE) {
        warn(
          stair.id,
          `${stair.path}/exits`,
          `the stair's treads are ${round(going)} m deep at their centre line, less than ${LEAST_GOING} m; make the stair wider or give it more turn between its exits`,
        );
      }
      if (climb < TURN_CLIMB - TOLERANCE) {
        report(
          stair.id,
          `${stair.path}/serves`,
          `the stair climbs only ${round(climb)} m in a whole turn, which leaves less than 2 m of headroom; it must climb at least ${TURN_CLIMB} m`,
        );
      }
    }
  }
  for (const space of holder.spaces.values()) checkAreas(space, report);
  for (const fixture of holder.fixtures.values()) {
    const { placing } = fixture;
    if (placing.by !== "position" || placing.roof === undefined) continue;
    const roof = holder.roofs.get(placing.roof);
    const footprint = footprintOf(fixture, placing.position, placing.rotation);
    if (roof === undefined || footprint === undefined) continue;
    if (!within(footprint, roof.outline.edges)) {
      report(
        fixture.id,
        `${fixture.path}/position`,
        `the fixture's footprint is not within the outline of roof "${roof.id}"`,
      );
    }
  }
  const checked = new Set<string>();
  for (const opening of holder.openings.values()) {
    if (checked.has(opening.path)) continue;
    checked.add(opening.path);
    checkOpening(holder, opening, file, report);
  }
}

/** Reports a floor area outside its space, and two areas of one space that partly overlap. */
function checkAreas(space: Space, report: Report): void {
  const areas = [...space.areas.values()];
  for (const [i, area] of areas.entries()) {
    if (!within(area.outline.edges, space.outline.edges)) {
      report(
        area.id,
        `${area.path}/outline`,
        `the floor area is not within space "${space.id}"`,
      );
    }
    for (const earlier of areas.slice(0, i)) {
      if (partlyOverlap(area.outline.edges, earlier.outline.edges)) {
        report(
          area.id,
          `${area.path}/outline`,
          `the floor area partly overlaps floor area "${earlier.id}"`,
        );
      }
    }
  }
}

/**
 * The footprint of a fixture placed by position: a circle of its diameter, or a rectangle whose
 * width runs across its front and whose depth runs back from it. `undefined` without a depth.
 */
export function footprintOf(
  fixture: Fixture,
  position: Point,
  rotation: number,
): Edge[] | undefined {
  if (fixture.diameter !== undefined) {
    return [circleEdge(position, fixture.diameter / 2)];
  }
  if (fixture.width === undefined || fixture.depth === undefined)
    return undefined;
  const front = direction(rotation);
  const across = scale(left(front), fixture.width / 2);
  const back = scale(front, fixture.depth / 2);
  const corners: Point[] = [
    sub(sub(position, across), back),
    sub(add(position, back), across),
    add(add(position, across), back),
    add(sub(position, back), across),
  ];
  return pathEdges(corners, true);
}

/** Checks an opening, and the hole it states in place. */
function checkOpening(
  holder: Holder,
  opening: Opening,
  file: File.BuildingFile,
  report: Report,
): void {
  const written = opening.copyOf ?? opening.id;
  if (opening.type === undefined) {
    checkHole(opening, riseWritten(file, opening.path), (member, message) =>
      report(written, opening.path + member, message),
    );
  }
  if (opening.entrance && opening.depth !== undefined) {
    report(
      written,
      `${opening.path}/entrance`,
      "an entrance cannot be a recess",
    );
  }
  if (opening.lock && openingFillingKind(opening) === undefined) {
    report(
      written,
      `${opening.path}/lock`,
      "a lock needs a filling across the opening",
    );
  }
  const thickness = statedThickness(holder, opening);
  if (thickness === undefined) return;
  checkThickness(opening, thickness, report);
}

/** Reports a recess as deep as its wall or deeper, and an inset the wall's thickness does not allow. */
export function checkThickness(
  opening: Opening,
  thickness: number,
  report: Report,
): void {
  const written = opening.copyOf ?? opening.id;
  const at = (member: string) =>
    `${opening.path}${opening.type === undefined ? `/${member}` : "/type"}`;
  const shown = round(thickness);
  if (opening.depth !== undefined && opening.depth >= thickness - TOLERANCE) {
    report(
      written,
      at("depth"),
      `the recess is ${opening.depth} deep, which is not less than the wall's thickness of ${shown}`,
    );
  }
  if (opening.inset !== undefined) {
    if (above(opening.inset, thickness)) {
      report(
        written,
        at("inset"),
        `the inset is greater than the wall's thickness of ${shown}`,
      );
    } else if (opening.back !== undefined && near(opening.inset, thickness)) {
      report(
        written,
        at("inset"),
        "with a back, the inset must be less than the wall's thickness",
      );
    }
  }
}

/** The thickness of the wall an opening is in, where its edge entry or its free-standing wall states it. */
export function statedThickness(
  holder: Holder,
  opening: Opening,
): number | undefined {
  const wall = holder.walls.get(opening.on);
  if (wall !== undefined) return wall.wall.thickness;
  const entry = holder.spaces.get(opening.on)?.edges[opening.edge];
  if (!isBuilt(entry)) return undefined;
  return entry.entry === "wall"
    ? entry.wall.thickness
    : entry.arcade.wall?.thickness;
}

/** The dimensions each opening kind takes beyond its hole. */
const fillingDimensions: Record<string, readonly string[]> = {
  door: ["leaves", "wicket"],
  gate: ["leaves", "wicket"],
  window: ["lights"],
  drawbridge: ["length"],
};

/**
 * Whether the hole written at `path` states its `rise`, rather than taking it from its head.
 */
function riseWritten(file: File.BuildingFile, path: string): boolean {
  return valueAt(file, `${path}/rise`) !== undefined;
}

/** Allow for rounding when scaling a rise to a face exactly at the tolerance limit. */
function riseExceedsHeight(rise: number, height: number): boolean {
  const rounding = 4 * Number.EPSILON * Math.max(rise, height);
  return rise - height > TOLERANCE + rounding;
}

/** Checks a hole's head, its face sizes, its inset and its filling's dimensions. */
function checkHole(
  hole: Hole,
  riseStated: boolean,
  report: (at: string, message: string) => void,
): void {
  if (hole.head === "segmental" && hole.rise === undefined) {
    report("/rise", "a segmental head needs a rise");
  }
  if (hole.head === "circle" && !near(hole.width, hole.height)) {
    report("/height", "a circular hole's width and height must be equal");
  }
  if (hole.rise !== undefined && riseExceedsHeight(hole.rise, hole.height)) {
    report(
      riseStated ? "/rise" : "/head",
      `the head's rise of ${round(hole.rise)} is greater than the hole's height of ${hole.height}`,
    );
  }
  for (const face of ["front", "back"] as const) {
    const size = hole[face];
    if (size === undefined) continue;
    if (
      size.width < hole.width - TOLERANCE ||
      size.height < hole.height - TOLERANCE
    ) {
      report(`/${face}`, `the ${face} is smaller than the hole`);
    }
    const rise = riseAtWidth(hole, size.width);
    if (riseExceedsHeight(rise, size.height)) {
      report(
        `/${face}/height`,
        `the head's rise of ${round(rise)} at the ${face} is greater than its height of ${size.height}`,
      );
    }
  }
  if (
    hole.front !== undefined &&
    hole.inset !== undefined &&
    hole.inset <= TOLERANCE
  ) {
    report("/inset", "with a front, the inset must be greater than 0");
  }
  const takes = fillingDimensions[baseKind(hole.kind ?? "")] ?? [];
  for (const key of ["leaves", "wicket", "lights", "length"] as const) {
    if (hole[key] !== undefined && !takes.includes(key)) {
      report(
        `/${key}`,
        hole.kind === undefined
          ? `a hole with no kind does not take "${key}"`
          : `kind "${hole.kind}" does not take "${key}"`,
      );
    }
  }
}

function checkArcadeHead(
  arcade: Arcade,
  report: (message: string) => void,
): void {
  if (arcade.head === "segmental" && arcade.rise === undefined) {
    report("a segmental head needs a rise");
  }
  if (arcade.rise !== undefined && above(arcade.rise, arcade.height)) {
    report(
      `the head's rise of ${arcade.rise} is greater than the arcade's height of ${arcade.height}`,
    );
  }
}
