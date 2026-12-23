/** Builds a building file for the viewer, as `precinct build` does, and never throws. */

import { basename } from "node:path";
import {
  type BuildingFile,
  buildLayout,
  checkBuilding,
  formatFinding,
  formatMissingKind,
  isError,
  type Look,
  type model as m,
  type Piece,
  parseBuilding,
  plainLook,
  resolve,
  UnbuiltError,
  walls,
  writeGltf,
} from "precinct";
import { readSource, type Source } from "./discovery.ts";
import type { Subject } from "./report.ts";
import { layoutWithLabels } from "./floor-labels.ts";
import { subjectOf } from "./subjects.ts";

/** The outcome of building a building file. */
export type Outcome =
  | {
      built: true;
      /**
       * The model of each subject as a binary glTF file, keyed by the building's identifier, or by
       * an empty string for the whole precinct. A building that could not be built alone has none.
       */
      glbs: Map<string, Uint8Array>;
      /** The whole precinct's record of pieces. */
      pieces: Piece[];
      /** The whole precinct first, then each building. */
      subjects: Subject[];
      /** The building model, and the walls derived from it. */
      model: m.BuildingModel;
      walls: walls.Walls;
      /**
       * The kinds the look does not have, and the buildings that could not be built alone, one
       * line each.
       */
      findings: string[];
    }
  | {
      built: false;
      /**
       * Why the file did not build, one line each: the validator's findings, what the layout does
       * not build, or why the file could not be read or built.
       */
      findings: string[];
      /** The building model, where the file has no errors but could not be built. */
      model?: m.BuildingModel;
    };

export interface BuildOptions {
  /**
   * The name of a file that cannot be read, since the reason goes to the page and the file's full
   * path should not. The default is the file's name.
   */
  label?: string;
  /** What the file holds, where it has been read already. */
  source?: Source;
  /** The look the building is made with. The default is the plain look. */
  look?: Look;
  textureSize?: number;
}

/**
 * Builds a building file with a look at full detail and writes it as a binary glTF file. Where it
 * cannot, the outcome says why, rather than throwing.
 */
export async function buildFile(
  path: string,
  {
    label = basename(path),
    source,
    look = plainLook,
    textureSize,
  }: BuildOptions = {},
): Promise<Outcome> {
  const read = source ?? (await readSource(path));
  if ("reason" in read) return failed(`Cannot read ${label}${read.reason}`);
  const { text } = read;
  let building: m.BuildingModel | undefined;
  try {
    // A file with no errors always parses.
    const checked = checkBuilding(text);
    const parsed = parseBuilding(text);
    if (checked.some(isError) || !parsed.ok) {
      return { built: false, findings: checked.map(formatFinding) };
    }
    building = resolve(parsed.file).building;
    const { layout, labels } = layoutWithLabels(building);
    const model = buildLayout(layout, look);
    const derived = walls.deriveWalls(building).walls;
    const glbs = new Map([["", await writeGltf(model, { textureSize })]]);
    const subjects = [subjectOf(building, null, derived, model.pieces, labels)];
    const findings = new Set([
      ...checked.map(formatFinding),
      ...model.missing.map(formatMissingKind),
    ]);
    for (const id of building.buildings.keys()) {
      const alone = await buildAlone(parsed.file, id, look, textureSize);
      if ("reason" in alone) {
        findings.add(
          `Showing ${id} from the whole precinct: it does not build alone (${alone.reason})`,
        );
        subjects.push(subjectOf(building, id, derived, model.pieces, labels));
        continue;
      }
      glbs.set(id, alone.glb);
      for (const finding of alone.findings) findings.add(finding);
      subjects.push(alone.subject);
    }
    return {
      built: true,
      glbs,
      pieces: model.pieces,
      subjects,
      model: building,
      walls: derived,
      findings: [...findings],
    };
  } catch (error) {
    if (error instanceof UnbuiltError) {
      return {
        built: false,
        findings: error.unbuilt.map(
          ({ feature, what }) => `Not built yet: ${what} (${feature})`,
        ),
        ...(building === undefined ? {} : { model: building }),
      };
    }
    return {
      ...failed(`The builder failed: ${messageOf(error)}`),
      ...(building === undefined ? {} : { model: building }),
    };
  }
}

/**
 * A file of one building, built without the rest of the precinct: the plot keeps its outline,
 * frontage, north, surface and levels, so the building stands on the plot's earth, and loses its
 * features; the other buildings are left out.
 */
export function aloneFile(file: BuildingFile, id: string): BuildingFile {
  const { outline, frontage, north, surface, name, levels } = file.plot;
  const entry = file.buildings?.[id];
  return {
    ...file,
    plot: {
      outline,
      frontage,
      ...(name === undefined ? {} : { name }),
      ...(north === undefined ? {} : { north }),
      ...(surface === undefined ? {} : { surface }),
      ...(levels === undefined ? {} : { levels }),
    },
    buildings: entry === undefined ? {} : { [id]: entry },
  };
}

/**
 * Builds one building of a file alone, as `aloneFile` gives it, or says why it cannot: the first
 * finding of the file it makes, or what the layout does not build.
 */
export async function buildAlone(
  file: BuildingFile,
  id: string,
  look: Look,
  textureSize?: number,
): Promise<
  { glb: Uint8Array; subject: Subject; findings: string[] } | { reason: string }
> {
  const text = JSON.stringify(aloneFile(file, id));
  // A file with no errors always parses.
  const [finding] = checkBuilding(text).filter(isError);
  const parsed = parseBuilding(text);
  if (finding !== undefined || !parsed.ok) {
    return { reason: finding === undefined ? "" : formatFinding(finding) };
  }
  const building = resolve(parsed.file).building;
  try {
    const { layout, labels } = layoutWithLabels(building);
    const model = buildLayout(layout, look);
    return {
      glb: await writeGltf(model, { textureSize }),
      findings: model.missing.map(formatMissingKind),
      subject: subjectOf(
        building,
        id,
        walls.deriveWalls(building).walls,
        undefined,
        labels,
      ),
    };
  } catch (error) {
    if (error instanceof UnbuiltError) {
      const [first] = error.unbuilt;
      return { reason: `not built yet: ${first?.what} (${first?.feature})` };
    }
    throw error;
  }
}

function failed(line: string): Outcome {
  return { built: false, findings: [line] };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
