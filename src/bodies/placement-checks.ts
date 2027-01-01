/**
 * The checks of things placed against walls and in spaces:
 *
 * - a course above the top or below the base of its wall: on some edge it runs along, it lies
 *   above or below every wall that stands on that edge's stretches;
 * - a support or fixture whose footprint lies outside the space that contains it: outside the
 *   space's clear interior at its foot, and outside the recesses cut into the space's walls.
 */

import { type Edge, circleEdge, pathEdges, stationAt } from "../model/edges.ts";
import { edgeToPlot, heightOut } from "../model/frames.ts";
import { footprintOf } from "../model/checks.ts";
import { allHolders } from "../model/queries.ts";
import { withinUnion } from "../model/region.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import type { Course, Fixture, FreeSupport, Holder } from "../model/types.ts";
import {
  add,
  direction,
  dot,
  left,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";
import { highest, lowest } from "../walls/profiles.ts";
import type { Layout } from "./layout.ts";
import { sliceAt } from "./layout.ts";
import {
  curvedRecess,
  footOf,
  openingFace,
  type Placed,
} from "./opening-checks.ts";
import { across, masonryFace, sideOf, spotOf, thicknessAt } from "./spots.ts";

/** Reports each course that lies above or below every wall on one of its edges. */
export function checkCourses(layout: Layout): void {
  for (const holder of allHolders(layout.model)) {
    for (const course of holder.courses.values()) checkCourse(layout, course);
  }
}

function checkCourse(layout: Layout, course: Course): void {
  const space = layout.plan.spaceById.get(course.on);
  const wall = layout.plan.walls.find((w) => w.id === course.on);
  const datum = space?.datum ?? wall?.datum;
  if (datum === undefined) return;
  const z = course.height + datum;
  for (const edge of course.edges) {
    const stretches = layout.walls.stretches.filter((s) =>
      space !== undefined
        ? s.edges.some((e) => e.space === course.on && e.edge === edge)
        : s.freeWall?.wall === course.on && s.freeWall.edge === edge,
    );
    const bands = stretches.flatMap((s) =>
      s.bands.filter((b) => b.stands.is !== "open"),
    );
    if (bands.length === 0) continue;
    const base = Math.min(...bands.map((b) => lowest(b.base)));
    const top = Math.max(
      ...bands.map((b) =>
        b.top === undefined ? Number.POSITIVE_INFINITY : highest(b.top),
      ),
    );
    const path = `${course.path}/height`;
    if (z > top + TOLERANCE) {
      layout.report(course.id, path, "the course is above the top of its wall");
      return;
    }
    if (z < base - TOLERANCE) {
      layout.report(
        course.id,
        path,
        "the course is below the base of its wall",
      );
      return;
    }
  }
}

/** A rectangle of `width` along `along` and `depth` along `back`, from the middle of its front. */
function rectangle(
  front: Point,
  along: Point,
  back: Point,
  width: number,
  depth: number,
): Edge[] {
  const half = scale(along, width / 2);
  const deep = scale(back, depth);
  return pathEdges(
    [
      sub(front, half),
      add(front, half),
      add(add(front, half), deep),
      add(sub(front, half), deep),
    ],
    true,
  );
}

/** The recesses cut into a space's walls from its side, in plan. */
function recessesOf(
  layout: Layout,
  placed: Placed[],
  space: string,
  z: number,
): Edge[][] {
  return placed
    .filter(
      (p) =>
        p.opening.depth !== undefined &&
        p.spot.space?.id === space &&
        p.front === p.spot.near &&
        p.low <= z &&
        z < p.high,
    )
    .map((p) => {
      const cut = curvedRecess(layout, p);
      if (cut) return cut.outline;
      const { tangent } = stationAt(p.stretch.edge, p.spot.at);
      const into = across(
        p.stretch,
        p.spot.at,
        p.spot.near === "left" ? "right" : "left",
      );
      const face = add(p.centre, scale(into, -openingFace(p)));
      return rectangle(
        face,
        tangent,
        into,
        p.opening.front?.width ?? p.opening.width,
        p.opening.depth ?? 0,
      );
    });
}

/** A free-standing support's footprint in its holder's frame. */
export function supportFootprint(support: FreeSupport): Edge[] | undefined {
  if (support.diameter !== undefined)
    return [circleEdge(support.position, support.diameter / 2)];
  if (support.width === undefined || support.depth === undefined)
    return undefined;
  const along = direction(support.rotation);
  const centre = sub(support.position, scale(left(along), support.depth / 2));
  return rectangle(centre, along, left(along), support.width, support.depth);
}

/** A fixture's footprint in the plot's frame, or `undefined` where it has none to test. */
export function fixtureFootprint(
  layout: Layout,
  placed: Placed[],
  holder: Holder,
  fixture: Fixture,
): Edge[] | undefined {
  const { placing } = fixture;
  const toPlot = (edges: Edge[]) =>
    edges.map((e) => edgeToPlot(holder.frame, e));
  if (placing.by === "position") {
    const footprint = footprintOf(fixture, placing.position, placing.rotation);
    return footprint && toPlot(footprint);
  }
  if (placing.by === "path") return undefined;
  const edge = fixtureEdge(layout, placed, holder, fixture);
  if (edge === undefined) return undefined;
  const { out, tangent, recess } = edge;
  const width = fixture.width ?? 0;
  const radius =
    fixture.diameter === undefined ? undefined : fixture.diameter / 2;
  let offset = radius ?? 0;
  const cut = recess && curvedRecess(layout, recess);
  if (cut) {
    // Move along the normal at the fixture's station until the circle or
    // a rear corner of the box touches the flat back of the recess.
    const reach = radius ?? (width / 2) * Math.abs(dot(tangent, cut.normal));
    offset =
      (dot(sub(cut.back, edge.back), cut.normal) + reach) /
      dot(out, cut.normal);
  }
  const point = add(edge.back, scale(out, offset));
  return radius === undefined
    ? rectangle(point, tangent, out, width, fixture.depth ?? 0)
    : [circleEdge(point, radius)];
}

/** The fixture's seat in plan. A drawing can shorten a recess to fit a faceted wall. */
export function fixtureEdge(
  layout: Layout,
  placed: Placed[],
  holder: Holder,
  fixture: Fixture,
) {
  const { placing } = fixture;
  if (placing.by !== "edge") return undefined;
  const spot = spotOf(layout, placing.on, placing.edge, placing.at);
  const stretch = spot && layout.walls.stretches[spot.stretch];
  if (spot === undefined || stretch === undefined) return undefined;
  const side = sideOf(spot, placing.face);
  const out = across(stretch, spot.at, side);
  const { point, tangent } = stationAt(stretch.edge, spot.at);
  const foot =
    fixture.base === undefined
      ? (spot.space?.floor ?? footOf(stretch, spot.at))
      : heightOut(holder.frame, fixture.base);
  const z = foot + TOLERANCE;
  const face = masonryFace(
    layout,
    stretch,
    spot.at,
    side,
    z,
    thicknessAt(stretch, spot.at, z) / 2,
  );
  // A recess at the fixture's place on the same face sets it back into the wall.
  const recess = placed.find(
    (p) =>
      p.opening.depth !== undefined &&
      p.low <= z &&
      z < p.high &&
      ((p.opening.on === placing.on &&
        p.opening.edge === placing.edge &&
        (p.front === p.spot.near) === (side === spot.near) &&
        Math.abs(p.opening.at - placing.at) <=
          (p.opening.front?.width ?? p.opening.width) / 2) ||
        (p.spot.stretch === spot.stretch &&
          p.front === side &&
          Math.abs(p.spot.at - spot.at) <=
            (p.opening.front?.width ?? p.opening.width) / 2)),
  );
  const back =
    recess === undefined
      ? face
      : openingFace(recess) - (recess.opening.depth ?? 0);
  return {
    foot,
    recess,
    face: add(point, scale(out, face)),
    back: add(point, scale(out, back)),
    out,
    tangent,
  };
}

/** Reports each free-standing support or fixture whose footprint lies outside its space. */
export function checkFootprints(layout: Layout, placed: Placed[]): void {
  for (const holder of allHolders(layout.model)) {
    const check = (
      id: string,
      path: string,
      spaceId: string | undefined,
      footprint: Edge[] | undefined,
      base: number | undefined,
    ) => {
      if (spaceId === undefined || footprint === undefined) return;
      const space = layout.plan.spaceById.get(spaceId);
      if (space === undefined) return;
      const z =
        (base === undefined ? space.floor : base + space.datum) + TOLERANCE;
      const slice = sliceAt(layout.interiors.get(space.id), z);
      if (slice === undefined) return;
      const recesses = recessesOf(layout, placed, space.id, z);
      if (!withinUnion(footprint, [slice.outline, ...recesses])) {
        layout.report(
          id,
          path,
          `the footprint lies outside space "${space.id}"`,
        );
      }
    };
    for (const support of holder.supports.values()) {
      if (support.placing !== "free") continue;
      const footprint = supportFootprint(support);
      check(
        support.id,
        `${support.path}/position`,
        support.in,
        footprint?.map((e) => edgeToPlot(holder.frame, e)),
        support.base,
      );
    }
    for (const fixture of holder.fixtures.values()) {
      const at = fixture.placing.by === "position" ? "/position" : "";
      check(
        fixture.id,
        `${fixture.path}${at}`,
        fixture.in,
        fixtureFootprint(layout, placed, holder, fixture),
        fixture.base,
      );
    }
  }
}
