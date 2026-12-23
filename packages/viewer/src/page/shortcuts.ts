/** The page's keyboard shortcuts: keys that change the view, building and level, and that turn the view. */

/** The view buttons by position, or the menu a key moves along and which way. */
export type Shortcut =
  | { choose: "view"; index: number }
  | { choose: "building" | "level"; by: 1 | -1 };

/** Shortcuts for physical keys, by `KeyboardEvent.code`, so that they keep their places on any layout. */
const SHORTCUTS: Record<string, Shortcut> = {
  Digit1: { choose: "view", index: 0 },
  Digit2: { choose: "view", index: 1 },
  Digit3: { choose: "view", index: 2 },
  Digit4: { choose: "view", index: 3 },
  Home: { choose: "building", by: -1 },
  End: { choose: "building", by: 1 },
  PageUp: { choose: "level", by: 1 },
  PageDown: { choose: "level", by: -1 },
};

/** A key press, as far as the shortcuts look at it. */
type Press = Pick<
  KeyboardEvent,
  "code" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey"
>;

const isPlain = (press: Press) =>
  !(press.altKey || press.ctrlKey || press.metaKey || press.shiftKey);

/** The shortcut a key press stands for, if any. A key pressed with a modifier is left to the browser. */
export function shortcutOf(press: Press): Shortcut | undefined {
  return isPlain(press) ? SHORTCUTS[press.code] : undefined;
}

/** The building before or after `current` in the menu, which goes round from either end. */
export function nextBuilding(
  buildings: readonly string[],
  current: string,
  by: 1 | -1,
): string | undefined {
  const { length } = buildings;
  const at = buildings.indexOf(current);
  return at < 0 ? undefined : buildings[(at + by + length) % length];
}

/**
 * The level above or below `current`, among a menu's values from the lowest up. A menu that offers
 * all levels does so as "", which counts as above the highest.
 */
export function nextStorey(
  levels: readonly string[],
  current: string,
  by: 1 | -1,
): string | undefined {
  const rising = [...levels].sort(
    (a, b) => Number(a === "") - Number(b === ""),
  );
  const at = rising.indexOf(current);
  return at < 0 ? undefined : rising[at + by];
}

/** The arrow keys held down to turn the view. */
export type Turning = Record<
  "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown",
  boolean
>;

/** Whether a key press is of an arrow key without a modifier. */
export function isArrow(press: Press): boolean {
  return isPlain(press) && press.code.startsWith("Arrow");
}

/** How fast an arrow key turns the view when it is pressed, in radians a second, so that a tap turns it a little. */
const FIRST_SPEED = Math.PI / 4;

/** How fast an arrow key turns the view once it has been held for `SPEED_UP` seconds. */
const TURN_SPEED = Math.PI;
const SPEED_UP = 0.5;

/** How far the view has turned after a key is held for some seconds, in radians. */
function turnedAfter(seconds: number): number {
  const rising = Math.min(seconds, SPEED_UP);
  return (
    TURN_SPEED * seconds -
    (TURN_SPEED - FIRST_SPEED) * (rising - rising ** 2 / (2 * SPEED_UP))
  );
}

/** Notes a key going down or up among the arrow keys, and returns whether it is one. */
export function noteArrow(held: Turning, code: string, down: boolean): boolean {
  if (!Object.hasOwn(held, code)) return false;
  held[code as keyof Turning] = down;
  return true;
}

/**
 * How far the camera goes to the right and up about its subject between two times, in radians. The
 * times are in seconds since the keys were first held.
 */
export function turnOf(
  held: Turning,
  from: number,
  to: number,
): [number, number] {
  const angle = turnedAfter(to) - turnedAfter(from);
  return [
    (Number(held.ArrowRight) - Number(held.ArrowLeft)) * angle,
    (Number(held.ArrowUp) - Number(held.ArrowDown)) * angle,
  ];
}
