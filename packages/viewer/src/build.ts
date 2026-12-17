/** Builds a building file for the viewer, as `precinct build` does, and never throws. */

import { basename } from "node:path";
import {
  build,
  checkBuilding,
  formatFinding,
  type Look,
  type Piece,
  parseBuilding,
  plainLook,
  resolve,
  UnbuiltError,
  writeGltf,
} from "precinct";

/** The outcome of building a building file. */
export type Outcome =
  | {
      built: true;
      /** The model as a binary glTF file. */
      glb: Uint8Array;
      pieces: Piece[];
      /** The kinds the look does not have, one line each. */
      findings: string[];
    }
  | {
      built: false;
      /**
       * Why the file did not build, one line each: the validator's findings, what the layout does
       * not build, or why the file could not be read or built.
       */
      findings: string[];
    };

export interface BuildOptions {
  /**
   * The name of a file that cannot be read, since the reason goes to the page and the file's full
   * path should not. The default is the file's name.
   */
  label?: string;
  /** The look the building is made with. The default is the plain look. */
  look?: Look;
}

/**
 * Builds a building file with a look at full detail and writes it as a binary glTF file. Where it
 * cannot, the outcome says why, rather than throwing.
 */
export async function buildFile(
  path: string,
  { label = basename(path), look = plainLook }: BuildOptions = {},
): Promise<Outcome> {
  let text: string;
  try {
    text = await Bun.file(path).text();
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    const reason = typeof code === "string" ? ` (${code})` : "";
    return failed(`Cannot read ${label}${reason}`);
  }
  try {
    // A file with no findings always parses.
    const findings = checkBuilding(text);
    const parsed = parseBuilding(text);
    if (findings.length > 0 || !parsed.ok) {
      return { built: false, findings: findings.map(formatFinding) };
    }
    const model = build(resolve(parsed.file).building, look, "full");
    const glb = await writeGltf(model);
    return {
      built: true,
      glb,
      pieces: model.pieces,
      findings: model.missing.map(
        ({ feature, kind }) => `Missing kind ${kind} (${feature})`,
      ),
    };
  } catch (error) {
    if (error instanceof UnbuiltError) {
      return {
        built: false,
        findings: error.unbuilt.map(
          ({ feature, what }) => `Not built yet: ${what} (${feature})`,
        ),
      };
    }
    return failed(`The builder failed: ${messageOf(error)}`);
  }
}

function failed(line: string): Outcome {
  return { built: false, findings: [line] };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
