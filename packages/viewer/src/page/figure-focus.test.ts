import { expect, test } from "bun:test";
import { FigureFocus } from "./figure-focus.ts";
import { REACH, TouchWalk } from "./touch.ts";

test("mouse movement tracks hover and clears a touch selection", () => {
  const focus = new FigureFocus();
  const pointer = {
    pointerId: 1,
    pointerType: "touch",
    clientX: 50,
    clientY: 10,
  };
  focus.down(pointer);
  focus.up(pointer, () => "figure");
  expect(focus.tapped).toBe("figure");
  expect(focus.mouse).toBeUndefined();
  const mouse = { ...pointer, pointerType: "mouse" };
  focus.move(mouse);
  expect(focus.mouse).toBe(mouse);
  expect(focus.tapped).toBeUndefined();
  focus.down(pointer);
  expect(focus.mouse).toBeUndefined();
});

test("controls claim a press before it can become a figure tap", () => {
  const walk = new TouchWalk();
  const centre: [number, number] = [100, 100];
  const pointer = {
    pointerId: 1,
    pointerType: "touch",
    clientX: 100,
    clientY: 100,
  };
  const hit = () => "figure";
  const fail = () => {
    throw new Error("Claimed press picked a figure");
  };
  const focus = new FigureFocus({
    down: (press: typeof pointer) => walk.downAt(press, centre),
    move: (press) => {
      walk.move(press.pointerId, press.clientX, press.clientY);
    },
    up: (press) => walk.up(press.pointerId),
  });
  for (const dx of [0, REACH, REACH * 2]) {
    const press = { ...pointer, clientX: pointer.clientX + dx };
    focus.down(press);
    expect(walk.holding).toBe(true);
    focus.up(press, fail);
    expect(walk.holding).toBe(false);
    expect(focus.tapped).toBeUndefined();
  }
  focus.down(pointer);
  focus.cancel(pointer);
  expect(walk.holding).toBe(false);
  focus.up(pointer, fail);
  const other = new FigureFocus({ down: () => true, move() {}, up() {} });
  other.down(pointer);
  other.up(pointer, fail);
  const outside = { ...pointer, clientX: pointer.clientX + REACH * 2 + 1 };
  focus.down(outside);
  expect(walk.holding).toBe(false);
  focus.up(outside, hit);
  expect(focus.tapped).toBe("figure");
});

test("only completed single-finger taps pick names", () => {
  const focus = new FigureFocus();
  const touch = {
    pointerId: 1,
    pointerType: "touch",
    clientX: 50,
    clientY: 10,
  };
  const second = { ...touch, pointerId: 2 };
  const distant = { ...touch, clientX: 59 };
  const hit = () => "figure";
  const fail = () => {
    throw new Error("A gesture picked a figure");
  };
  focus.down(touch);
  focus.move(distant);
  focus.up(touch, fail);
  focus.down(touch);
  focus.up(distant, fail);
  focus.down(touch);
  focus.down(second);
  focus.up(second, fail);
  focus.up(touch, fail);
  focus.down(touch);
  focus.cancel(touch);
  focus.up(touch, fail);
  focus.up({ ...touch, pointerType: "mouse" }, fail);
  expect(focus.tapped).toBeUndefined();
  for (const expected of ["figure", undefined, "figure", undefined]) {
    focus.down(touch);
    focus.up(
      { ...touch, clientX: 53 },
      expected === undefined && focus.tapped !== undefined
        ? () => undefined
        : hit,
    );
    expect(focus.tapped).toBe(expected);
  }
  focus.down(touch);
  focus.up(touch, hit);
  focus.down(touch);
  focus.up(touch, hit);
  expect(focus.tapped).toBeUndefined();
});
