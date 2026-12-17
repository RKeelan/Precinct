import { describe, expect, test } from "bun:test";
import { toPlot } from "./stage.ts";
import { pushOf, REACH, TouchWalk, wishOfPush } from "./touch.ts";
import { SPEED } from "./walk.ts";

describe("pushOf", () => {
  test("does nothing near the joystick's centre", () => {
    expect(pushOf(0, 0)).toEqual({ ahead: 0, aside: 0 });
    expect(pushOf(REACH * 0.1, -REACH * 0.1)).toEqual({ ahead: 0, aside: 0 });
  });

  test("pushes ahead up the screen and to the right across it", () => {
    expect(pushOf(0, -REACH)).toEqual({ ahead: 1, aside: 0 });
    const right = pushOf(REACH, 0);
    expect(right.aside).toBe(1);
    expect(right.ahead).toBeCloseTo(0);
    const back = pushOf(0, REACH);
    expect(back.ahead).toBe(-1);
  });

  test("pushes harder the further the finger is from the centre, up to the knob's reach", () => {
    const half = pushOf(0, -REACH * 0.575);
    expect(half.ahead).toBeCloseTo(0.5);
    expect(pushOf(0, -REACH * 3)).toEqual({ ahead: 1, aside: 0 });
    const slant = pushOf(REACH * 2, -REACH * 2);
    expect(Math.hypot(slant.ahead, slant.aside)).toBeCloseTo(1);
  });
});

describe("wishOfPush", () => {
  test("stands still with no push", () => {
    expect(wishOfPush({ ahead: 0, aside: 0 }, 1).length()).toBe(0);
  });

  test("walks along the heading, and to its right, at a speed in proportion to the push", () => {
    const ahead = toPlot(wishOfPush({ ahead: 1, aside: 0 }, Math.PI / 2));
    expect(ahead[0]).toBeCloseTo(0);
    expect(ahead[1]).toBeCloseTo(SPEED);
    const right = toPlot(wishOfPush({ ahead: 0, aside: 0.5 }, Math.PI / 2));
    expect(right[0]).toBeCloseTo(SPEED / 2);
    expect(right[1]).toBeCloseTo(0);
  });
});

describe("TouchWalk", () => {
  const centre: [number, number] = [80, 600];

  test("moves with a finger on the joystick, and draws the knob under it within its reach", () => {
    const fingers = new TouchWalk();
    fingers.down(1, 80, 600, true, centre);
    expect(fingers.holding).toBe(true);
    expect(fingers.move(1, 80, 600 - REACH)).toEqual([0, 0]);
    expect(fingers.push).toEqual({ ahead: 1, aside: 0 });
    expect(fingers.knob).toEqual([0, -REACH]);
    fingers.move(1, 80, 600 - 3 * REACH);
    expect(fingers.knob).toEqual([0, -REACH]);
    fingers.up(1);
    expect(fingers.holding).toBe(false);
    expect(fingers.push).toEqual({ ahead: 0, aside: 0 });
    expect(fingers.knob).toEqual([0, 0]);
  });

  test("looks with a finger elsewhere, by how far it moves", () => {
    const fingers = new TouchWalk();
    fingers.down(2, 300, 300, false, centre);
    expect(fingers.move(2, 310, 295)).toEqual([10, -5]);
    expect(fingers.move(2, 312, 295)).toEqual([2, 0]);
    expect(fingers.push).toEqual({ ahead: 0, aside: 0 });
    fingers.up(2);
    expect(fingers.move(2, 400, 400)).toEqual([0, 0]);
  });

  test("moves and looks at once with two fingers", () => {
    const fingers = new TouchWalk();
    fingers.down(1, 80, 600, true, centre);
    fingers.down(2, 300, 300, false, centre);
    fingers.move(1, 80 + REACH, 600);
    expect(fingers.move(2, 290, 300)).toEqual([-10, 0]);
    expect(fingers.push.aside).toBe(1);
  });

  test("gives the joystick to one finger at a time, and lets the second look", () => {
    const fingers = new TouchWalk();
    fingers.down(1, 80, 600, true, centre);
    fingers.down(2, 90, 590, true, centre);
    expect(fingers.move(2, 100, 590)).toEqual([10, 0]);
    expect(fingers.push).toEqual({ ahead: 0, aside: 0 });
  });

  test("lifts every finger at once", () => {
    const fingers = new TouchWalk();
    fingers.down(1, 80, 600, true, centre);
    fingers.down(2, 300, 300, false, centre);
    fingers.move(1, 80, 500);
    fingers.clear();
    expect(fingers.holding).toBe(false);
    expect(fingers.move(2, 310, 300)).toEqual([0, 0]);
  });
});
