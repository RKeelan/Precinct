/**
 * The report the server sends the page after each build, and what the page's findings panel shows
 * for it. The server and the page share this module, so it imports only types.
 */

import type { Piece } from "precinct";

/** What the server knows of the building file after its latest build. */
export interface Report {
  /** The building file's name, without its folder. */
  file: string;
  /** Whether the file as it stands built. */
  built: boolean;
  /**
   * The identifier of the model the server holds, which is the latest that built, or null when
   * none has. Each build that succeeds makes a new identifier, and the page fetches the model
   * from `/model.glb?id=<identifier>`.
   */
  model: string | null;
  /** The record of pieces of the model the server holds. */
  pieces: Piece[];
  /**
   * The findings of the file as it stands, one line each: the validator's findings, what the
   * layout does not build, the kinds the look does not have, or why the file could not be read or
   * built.
   */
  findings: string[];
}

/** What the findings panel shows. */
export interface Panel {
  title: string;
  /** A note under the title, or an empty string. */
  note: string;
  lines: string[];
}

/**
 * The findings panel for a report, or for no report yet, given whether the page is connected and
 * the identifier of the latest model it failed to load, if any.
 */
export function panelFor(
  report: Report | undefined,
  connected: boolean,
  failedModel: string | null = null,
): Panel {
  if (!connected) {
    return { title: "Reconnecting…", note: "", lines: report?.findings ?? [] };
  }
  if (report === undefined) return { title: "Loading…", note: "", lines: [] };
  const { built, model, findings } = report;
  if (!built) {
    return {
      title: "Build failed",
      note: model === null ? "" : "Showing the last successful build.",
      lines: findings,
    };
  }
  if (model !== null && model === failedModel) {
    return { title: "Failed to load model", note: "", lines: findings };
  }
  if (findings.length === 0) {
    return { title: "No findings", note: "", lines: [] };
  }
  return { title: `Findings (${findings.length})`, note: "", lines: findings };
}
