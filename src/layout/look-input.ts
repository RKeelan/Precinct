/** Freezes the copies supplied to look callbacks during tests. */
export function lookInput<T>(input: T): T {
  const copy = structuredClone(input);
  return typeof process !== "undefined" && process.env.NODE_ENV === "test"
    ? freeze(copy)
    : copy;
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const member of Object.values(value)) freeze(member);
    Object.freeze(value);
  }
  return value;
}

export function thrownMessage(error: unknown): string {
  try {
    return String(error instanceof Error ? error.message : error);
  } catch {
    return "could not read the thrown value";
  }
}
