/** The check of a building file as a whole, as `precinct validate` runs it. */

import { checkBodies } from "./bodies/derive.ts";
import type { Finding } from "./findings.ts";
import { parseBuilding } from "./format/parse.ts";
import { resolve } from "./model/resolve.ts";
import { deriveResolvedWalls } from "./walls/derive.ts";

/**
 * The findings of a building file: its schema errors, or once it matches its schema, its
 * consistency errors and warnings, including those of its walls and bodies. A file whose findings
 * are all warnings can be built.
 */
export function checkBuilding(text: string): Finding[] {
  const parsed = parseBuilding(text);
  if (!parsed.ok) return parsed.findings;
  const resolved = resolve(parsed.file);
  const derived = deriveResolvedWalls(resolved.building);
  const walls = derived?.findings ?? [];
  return [
    ...resolved.findings,
    ...walls,
    ...(derived !== undefined && walls.length === 0
      ? checkBodies(resolved.building, derived.walls)
      : []),
  ];
}
