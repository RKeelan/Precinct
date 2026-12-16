/** JSON Pointers (RFC 6901) into a building file. */

/** `base` followed by each segment, escaped. */
export function pointer(
  base: string,
  ...segments: (string | number)[]
): string {
  return segments.reduce<string>(
    (path, segment) =>
      `${path}/${String(segment).replaceAll("~", "~0").replaceAll("/", "~1")}`,
    base,
  );
}

/** The value at a JSON Pointer in `root`, or `undefined` where there is none. */
export function valueAt(root: unknown, path: string): unknown {
  let value = root;
  for (const segment of path.split("/").slice(1)) {
    if (typeof value !== "object" || value === null) return undefined;
    const key = segment.replaceAll("~1", "/").replaceAll("~0", "~");
    if (!Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}
