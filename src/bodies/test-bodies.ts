/** Small building files for the bodies' tests, and ways to read their bodies. */

import type { BuildingFile, FreeWall } from "../format/building.ts";
import type { Edge } from "../model/edges.ts";
import { resolved } from "../model/test-file.ts";
import { fileWith, round } from "../walls/test-walls.ts";
import { deriveBodies } from "./derive.ts";
import type { Body, BodyEnd } from "./types.ts";

/** A file whose plot holds the free-standing walls given, and an entrance through the first. */
export function wallsFile(
  walls: Record<string, FreeWall>,
  gateAt = 3.5,
): BuildingFile {
  return fileWith(
    {},
    {
      walls,
      openings: {
        gate: {
          on: Object.keys(walls)[0] ?? "",
          edge: 0,
          at: gateAt,
          width: 0.2,
          height: 0.5,
          sill: 0,
          entrance: true,
        },
      },
    },
  );
}

/** A free-standing wall of masonry along a path. */
export function wall(
  path: [number, number][],
  thickness: number,
  top: number,
): FreeWall {
  return { path, construction: "masonry", thickness, top };
}

/** The bodies of a file that resolves with no findings. */
export function bodiesFrom(file: BuildingFile) {
  const result = resolved(file);
  if (!result.ok) {
    throw new Error(
      `the file does not resolve: ${JSON.stringify(result.findings)}`,
    );
  }
  return deriveBodies(result.building);
}

/** The findings of a file's bodies, each as `path: message (feature)`. */
export function bodyFindings(file: BuildingFile): string[] {
  return bodiesFrom(file).findings.map(
    (f) => `${f.path}: ${f.message} (${f.feature})`,
  );
}

/** The bodies of the wall named `name`. */
export function named(bodies: Body[], name: string): Body[] {
  return bodies.filter((b) => b.name === name);
}

/** A body's ends at a node, as `[base, top, left corner, right corner, left covered, right covered]`, rounded. */
export function ends(list: BodyEnd[]): (number | undefined)[][] {
  return list.map((e) => [
    round(e.base),
    e.top === undefined ? undefined : round(e.top),
    round(e.left.corner),
    round(e.right.corner),
    round(e.left.covered),
    round(e.right.covered),
  ]);
}

/** The corners of an outline, rounded, each the start of an edge. */
export function corners(outline: Edge[]): [number, number][] {
  return outline.map((e) => [round(e.start[0]), round(e.start[1])]);
}
