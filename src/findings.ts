/** One problem found in a file. */
export interface Finding {
  /** `schema` where the file does not match its schema, `consistency` where what it describes is inconsistent. */
  category: "schema" | "consistency";
  message: string;
  /** The identifier of the feature concerned. */
  feature?: string;
  /** The place in the file, as a JSON Pointer. */
  path?: string;
  /** `warning` for a finding that does not stop the file being built; any other finding does. */
  severity?: "warning";
}

/** Whether a finding stops the file being built. */
export function isError(finding: Finding): boolean {
  return finding.severity !== "warning";
}

/**
 * A finding as one line of text: its place in the file, `warning: ` for a warning, its message,
 * and the feature concerned, as `precinct validate` prints it.
 */
export function formatFinding({
  path,
  message,
  feature,
  severity,
}: Finding): string {
  const where = path === undefined ? "" : `${path === "" ? "/" : path}: `;
  const warning = severity === "warning" ? "warning: " : "";
  return `${where}${warning}${message}${feature === undefined ? "" : ` (${feature})`}`;
}
