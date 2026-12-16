/** One problem found in a file. */
export interface Finding {
  /** `schema` where the file does not match its schema, `consistency` where what it describes is inconsistent. */
  category: "schema" | "consistency";
  message: string;
  /** The identifier of the feature concerned. */
  feature?: string;
  /** The place in the file, as a JSON Pointer. */
  path?: string;
}
