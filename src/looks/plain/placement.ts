type Mutable<T> = T extends object
  ? { -readonly [K in keyof T]: Mutable<T[K]> }
  : T;

/** Copies placement geometry for use by the plain look's polygon routines. */
export function copyPlacement<T>(placement: T): Mutable<T> {
  return structuredClone(placement) as Mutable<T>;
}
