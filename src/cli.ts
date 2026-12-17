#!/usr/bin/env bun
/** The `precinct` command. */

import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import type { Finding } from "./findings.ts";
import { parseBuilding, parseScene } from "./format/parse.ts";
import { checkBodies } from "./bodies/derive.ts";
import { writeGltf } from "./gltf/index.ts";
import type { BuildingModel } from "./model/types.ts";
import { drawPlans } from "./plan/index.ts";
import { build } from "./layout/build.ts";
import { UnbuiltError } from "./layout/index.ts";
import plain from "./looks/plain/index.ts";
import { resolve } from "./model/resolve.ts";
import { deriveResolvedWalls } from "./walls/derive.ts";

const usage = [
  "Usage: precinct validate <file>",
  "       precinct build <file> --out <folder>",
  "       precinct plan <file> --out <folder>",
];

/** Runs the command with the given arguments and returns its exit code. */
export async function main(
  args: string[],
  out: (line: string) => void = console.log,
  err: (line: string) => void = console.error,
): Promise<number> {
  const [command, file, ...rest] = args;
  if ((command === "build" || command === "plan") && file !== undefined) {
    const [flag, folder, ...extra] = rest;
    if (flag === "--out" && folder !== undefined && extra.length === 0) {
      const write = command === "build" ? buildFile : planFile;
      return write(file, folder, out, err);
    }
  }
  if (command !== "validate" || file === undefined || rest.length > 0) {
    for (const line of usage) err(line);
    return 2;
  }
  const check = checkerFor(file);
  if (check === undefined) {
    err("The file name must end in .building.json or .scene.json");
    return 2;
  }
  let text: string;
  try {
    text = await Bun.file(file).text();
  } catch (error) {
    err(
      `Cannot read ${file}: ${error instanceof Error ? error.message : error}`,
    );
    return 2;
  }
  const findings = check(text);
  for (const finding of findings) out(formatFinding(finding));
  return findings.length > 0 ? 1 : 0;
}

/**
 * Reads a building file and resolves it, or prints why it cannot be and returns the exit code: 2
 * where the file cannot be read or is not named as a building file, and 1, with its findings,
 * where it is not consistent.
 */
async function readModel(
  file: string,
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<BuildingModel | number> {
  if (!file.endsWith(".building.json")) {
    err("The file name must end in .building.json");
    return 2;
  }
  let text: string;
  try {
    text = await Bun.file(file).text();
  } catch (error) {
    err(
      `Cannot read ${file}: ${error instanceof Error ? error.message : error}`,
    );
    return 2;
  }
  const findings = checkBuilding(text);
  if (findings.length > 0) {
    for (const finding of findings) out(formatFinding(finding));
    return 1;
  }
  const parsed = parseBuilding(text);
  if (!parsed.ok) return 1;
  return resolve(parsed.file).building;
}

/**
 * Builds a building file with the plain look at full detail and writes it to `folder` as a binary
 * glTF file named for the building file. Returns 1, with the findings or what is not built, when
 * the file cannot be built.
 */
async function buildFile(
  file: string,
  folder: string,
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
  const building = await readModel(file, out, err);
  if (typeof building === "number") return building;
  let bytes: Uint8Array;
  try {
    const model = build(building, plain, "full");
    for (const { feature, kind } of model.missing) {
      out(`Missing kind ${kind} (${feature})`);
    }
    bytes = await writeGltf(model);
  } catch (error) {
    if (!(error instanceof UnbuiltError)) throw error;
    err(error.message);
    return 1;
  }
  const path = join(folder, `${basename(file, ".building.json")}.glb`);
  mkdirSync(folder, { recursive: true });
  await Bun.write(path, bytes);
  out(`Wrote ${path}`);
  return 0;
}

/**
 * Draws the plan of each level of a building file and writes each to `folder` as an SVG file
 * named for the building file, the plot, building or wing, and the level.
 */
async function planFile(
  file: string,
  folder: string,
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
  const building = await readModel(file, out, err);
  if (typeof building === "number") return building;
  const name = basename(file, ".building.json");
  const plans = drawPlans(building);
  if (plans.length === 0) {
    out("No level's section passes through a space, wall or mass");
    return 0;
  }
  mkdirSync(folder, { recursive: true });
  for (const plan of plans) {
    const path = join(folder, `${name}.${plan.holder}.${plan.level}.svg`);
    await Bun.write(path, plan.svg);
    out(`Wrote ${path}`);
  }
  return 0;
}

/** The check for a file, chosen by the end of its name: a building file or a scene file. */
export function checkerFor(
  name: string,
): ((text: string) => Finding[]) | undefined {
  if (name.endsWith(".building.json")) return checkBuilding;
  if (name.endsWith(".scene.json")) {
    return (text) => {
      const result = parseScene(text);
      return result.ok ? [] : result.findings;
    };
  }
  return undefined;
}

/** The findings of a building file: its schema errors, or once it matches its schema, its consistency errors. */
function checkBuilding(text: string): Finding[] {
  const parsed = parseBuilding(text);
  if (!parsed.ok) return parsed.findings;
  const resolved = resolve(parsed.file);
  const derived = deriveResolvedWalls(resolved.building);
  const walls = derived?.findings ?? [];
  return [
    ...(resolved.ok ? [] : resolved.findings),
    ...walls,
    ...(derived !== undefined && walls.length === 0
      ? checkBodies(resolved.building, derived.walls)
      : []),
  ];
}

export function formatFinding({ path, message, feature }: Finding): string {
  const where = path === undefined ? "" : `${path === "" ? "/" : path}: `;
  return `${where}${message}${feature === undefined ? "" : ` (${feature})`}`;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
