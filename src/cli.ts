#!/usr/bin/env bun
/** The `precinct` command. */

import type { Finding } from "./findings.ts";
import { parseBuilding, parseScene } from "./format/parse.ts";

const usage = "Usage: precinct validate <file>";

/** Runs the command with the given arguments and returns its exit code. */
export async function main(
  args: string[],
  out: (line: string) => void = console.log,
  err: (line: string) => void = console.error,
): Promise<number> {
  const [command, file, ...rest] = args;
  if (command !== "validate" || file === undefined || rest.length > 0) {
    err(usage);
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

/** The check for a file, chosen by the end of its name: a building file or a scene file. */
export function checkerFor(
  name: string,
): ((text: string) => Finding[]) | undefined {
  const parser = name.endsWith(".building.json")
    ? parseBuilding
    : name.endsWith(".scene.json")
      ? parseScene
      : undefined;
  if (parser === undefined) return undefined;
  return (text) => {
    const result = parser(text);
    return result.ok ? [] : result.findings;
  };
}

export function formatFinding({ path, message, feature }: Finding): string {
  const where = path === undefined ? "" : `${path === "" ? "/" : path}: `;
  return `${where}${message}${feature === undefined ? "" : ` (${feature})`}`;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
