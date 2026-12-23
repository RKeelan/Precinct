import { expect, test } from "bun:test";
import {
  isArrow,
  nextBuilding,
  nextStorey,
  noteArrow,
  shortcutOf,
  type Turning,
  turnOf,
} from "./shortcuts.ts";
import { type Held, press } from "./walk.ts";

const plain = {
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
};
const codes = [
  "Digit1",
  "Digit2",
  "Digit3",
  "Digit4",
  "Home",
  "End",
  "PageUp",
  "PageDown",
];

test("each shortcut does something of its own, and only without a modifier", () => {
  const found = codes.map((code) => shortcutOf({ ...plain, code }));
  expect(found).not.toContain(undefined);
  expect(new Set(found.map((s) => JSON.stringify(s))).size).toBe(codes.length);
  for (const code of codes)
    for (const modifier of Object.keys(plain))
      expect(shortcutOf({ ...plain, code, [modifier]: true })).toBeUndefined();
  expect(shortcutOf({ ...plain, code: "Digit5" })).toBeUndefined();
});

test("an arrow key with a modifier is left to the browser", () => {
  expect(isArrow({ ...plain, code: "ArrowLeft" })).toBe(true);
  expect(isArrow({ ...plain, code: "KeyE" })).toBe(false);
  for (const modifier of Object.keys(plain))
    expect(isArrow({ ...plain, code: "ArrowLeft", [modifier]: true })).toBe(
      false,
    );
});

test("no shortcut takes a key of the walk", () => {
  const held: Held = { forward: false, back: false, left: false, right: false };
  for (const code of codes)
    expect(press(held, code, true, true, false)).toBe(false);
});

test("the buildings go round from either end", () => {
  const buildings = ["", "church", "gatehouse"];
  expect(nextBuilding(buildings, "", 1)).toBe("church");
  expect(nextBuilding(buildings, "gatehouse", 1)).toBe("");
  expect(nextBuilding(buildings, "", -1)).toBe("gatehouse");
  expect(nextBuilding(buildings, "barn", 1)).toBeUndefined();
});

test("the levels stop at the top and bottom, with all levels above the highest", () => {
  const plan = ["cellar", "ground", "upper"];
  expect(nextStorey(plan, "ground", 1)).toBe("upper");
  expect(nextStorey(plan, "ground", -1)).toBe("cellar");
  expect(nextStorey(plan, "upper", 1)).toBeUndefined();
  expect(nextStorey(plan, "cellar", -1)).toBeUndefined();
  const threeQuarters = ["", ...plan];
  expect(nextStorey(threeQuarters, "upper", 1)).toBe("");
  expect(nextStorey(threeQuarters, "", 1)).toBeUndefined();
  expect(nextStorey(threeQuarters, "", -1)).toBe("upper");
  expect(nextStorey(threeQuarters, "cellar", -1)).toBeUndefined();
});

test("the arrow keys held turn the view, and opposite ones cancel", () => {
  const held: Turning = {
    ArrowLeft: false,
    ArrowRight: false,
    ArrowUp: false,
    ArrowDown: false,
  };
  expect(turnOf(held, 0, 1)).toEqual([0, 0]);
  expect(noteArrow(held, "ArrowRight", true)).toBe(true);
  expect(noteArrow(held, "ArrowUp", true)).toBe(true);
  expect(noteArrow(held, "KeyE", true)).toBe(false);
  const [right, up] = turnOf(held, 0, 1);
  expect(right).toBeGreaterThan(0);
  expect(up).toBe(right);
  noteArrow(held, "ArrowLeft", true);
  noteArrow(held, "ArrowUp", false);
  noteArrow(held, "ArrowDown", true);
  expect(turnOf(held, 0, 1)).toEqual([0, -up]);
});

test("a tap turns the view a little, and a held key speeds up to a steady rate", () => {
  const held: Turning = {
    ArrowLeft: false,
    ArrowRight: true,
    ArrowUp: false,
    ArrowDown: false,
  };
  const degrees = (from: number, to: number) =>
    (turnOf(held, from, to)[0] * 180) / Math.PI;
  expect(degrees(0, 0.08)).toBeLessThan(5);
  let last = 0;
  for (let i = 0; i < 5; i++) {
    const step = degrees(i / 10, (i + 1) / 10);
    expect(step).toBeGreaterThan(last);
    last = step;
  }
  expect(degrees(0.5, 1.5)).toBeCloseTo(180);
  expect(degrees(3, 4)).toBeCloseTo(180);
  // The turn does not depend on how often the page draws.
  let sum = 0;
  for (let i = 0; i < 60; i++) sum += degrees(i / 60, (i + 1) / 60);
  expect(sum).toBeCloseTo(degrees(0, 1));
});
