/** Outlines and paths turned into edges, with the checks on their shape. */

import type * as File from "../format/building.ts";
import type { Scope } from "./context.ts";
import { type Edge, outlineEdges, pathEdges } from "./edges.ts";
import { pointer } from "./pointer.ts";
import { crossesItself, signedArea } from "./shape.ts";
import { coincide, TOLERANCE } from "./tolerance.ts";
import type { Outline, Path } from "./types.ts";
import { distance } from "./vector.ts";

/**
 * Reports each pair of successive points that coincide and each bulge greater than half its chord.
 * Returns whether every edge has a length.
 */
function checkPoints(
  scope: Scope,
  points: File.PathPoint[],
  closed: boolean,
  at: string,
  coincident: (i: number, next: number) => string,
): boolean {
  let sound = true;
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i++) {
    const from = points[i];
    const next = (i + 1) % points.length;
    const to = points[next];
    if (from === undefined || to === undefined) continue;
    const start: [number, number] = [from[0], from[1]];
    const end: [number, number] = [to[0], to[1]];
    if (coincide(start, end)) {
      scope.report(pointer(at, i), coincident(i, next));
      sound = false;
      continue;
    }
    const bulge = from[2];
    if (
      bulge !== undefined &&
      Math.abs(bulge) > distance(start, end) / 2 + TOLERANCE
    ) {
      scope.report(
        pointer(at, i, 2),
        "the bulge is greater than half the chord",
      );
    }
  }
  return sound;
}

/** An outline's edges, after reporting an outline that crosses itself or runs clockwise. */
export function resolveOutline(
  scope: Scope,
  outline: File.Outline,
  at: string,
): Outline {
  const edges = outlineEdges(outline);
  if (!("points" in outline)) return { edges };
  const points = pointer(at, "points");
  const sound = checkPoints(
    scope,
    outline.points,
    true,
    points,
    (i) => `edge ${i} has no length`,
  );
  if (!sound) return { edges };
  if (crossesItself(edges, true)) {
    scope.report(points, "the outline crosses itself");
  } else {
    const area = signedArea(edges);
    if (area < 0) scope.report(points, "the outline runs clockwise");
    else if (area === 0) scope.report(points, "the outline encloses no area");
  }
  return { edges };
}

/**
 * A path's edges, after reporting successive points that coincide and, where `mustNotCross`, a
 * path that crosses itself.
 */
export function resolvePath(
  scope: Scope,
  points: File.PathPoint[],
  closed: boolean,
  at: string,
  mustNotCross: boolean,
): Path {
  const edges: Edge[] = pathEdges(points, closed);
  const sound = checkPoints(
    scope,
    points,
    closed,
    at,
    (i, next) => `points ${i} and ${next} coincide`,
  );
  if (sound && mustNotCross && crossesItself(edges, closed)) {
    scope.report(at, "the path crosses itself");
  }
  return { edges, closed };
}

/** Whether an outline is one whole circle. */
export function isCircle(outline: Outline): boolean {
  const [edge] = outline.edges;
  return (
    outline.edges.length === 1 &&
    edge?.shape === "arc" &&
    Math.abs(Math.abs(edge.sweep) - 2 * Math.PI) < 1e-9
  );
}
