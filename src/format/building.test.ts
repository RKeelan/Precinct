import { expect, test } from "bun:test";
import type { FreeWall, Opening } from "./building.ts";

// These are checked by `bun check`: each `@ts-expect-error` fails the check if its line compiles.

test("an opening names a type or states a hole, not both", () => {
  const typed: Opening = { on: "hall", edge: 0, at: 1, type: "door" };
  const stated: Opening = { on: "hall", edge: 0, at: 1, width: 1, height: 2 };
  // @ts-expect-error A typed opening states none of the type's properties.
  const both: Opening = { on: "hall", edge: 0, at: 1, type: "door", width: 1 };
  expect([typed, stated, both]).toHaveLength(3);
});

test("a free-standing wall names a type or states a construction, not both", () => {
  const typed: FreeWall = {
    path: [
      [0, 0],
      [1, 0],
    ],
    type: "rubble",
  };
  const stated: FreeWall = {
    path: [
      [0, 0],
      [1, 0],
    ],
    construction: "masonry",
    thickness: 0.5,
  };
  const both: FreeWall = {
    path: [
      [0, 0],
      [1, 0],
    ],
    type: "rubble",
    // @ts-expect-error A typed wall states no construction.
    construction: "masonry",
    thickness: 0.5,
  };
  expect([typed, stated, both]).toHaveLength(3);
});
