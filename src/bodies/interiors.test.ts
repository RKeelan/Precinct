import { describe, expect, test } from "bun:test";
import { round } from "../walls/test-walls.ts";
import { fileWith } from "../walls/test-walls.ts";
import { bodiesFrom, corners, wall } from "./test-bodies.ts";

const door = {
  on: "room",
  edge: 0,
  at: 2,
  width: 0.9,
  height: 2,
  entrance: true,
};

describe("clear interiors", () => {
  test("a rectangle's is its outline less half the wall on each edge", () => {
    const { bodies, findings } = bodiesFrom(
      fileWith({
        spaces: {
          room: {
            level: "ground",
            outline: { rect: [0, 0, 6, 4] },
            ceiling: { kind: "flat", top: 3 },
          },
        },
        roofs: { roof: { kind: "flat", over: "room", eaves: 3.5 } },
        openings: { door },
      }),
    );
    expect(findings).toEqual([]);
    const interior = bodies.interiors.find((i) => i.space === "room");
    expect(interior?.slices.map((s) => [s.base, s.top])).toEqual([[0, 3]]);
    expect(corners(interior?.slices[0]?.outline ?? [])).toEqual([
      [0.25, 0.25],
      [5.75, 0.25],
      [5.75, 3.75],
      [0.25, 3.75],
    ]);
  });

  test("an apse's follows the curve of its wall's face", () => {
    const { bodies, findings } = bodiesFrom(
      fileWith({
        spaces: {
          room: {
            level: "ground",
            outline: {
              points: [
                [0, 0],
                [4, 0],
                [4, 6, 2],
                [0, 6],
              ],
            },
            ceiling: { kind: "flat", top: 3 },
          },
        },
        roofs: { roof: { kind: "flat", over: "room", eaves: 3.5 } },
        openings: { door },
      }),
    );
    expect(findings).toEqual([]);
    const outline =
      bodies.interiors.find((i) => i.space === "room")?.slices[0]?.outline ??
      [];
    expect(outline.map((e) => e.shape)).toEqual([
      "segment",
      "segment",
      "arc",
      "segment",
    ]);
    expect(corners(outline)).toEqual([
      [0.25, 0.25],
      [3.75, 0.25],
      [3.75, 6],
      [0.25, 6],
    ]);
    const apse = outline[2];
    expect(apse?.shape === "arc" && [round(apse.radius), apse.centre]).toEqual([
      1.75,
      [2, 6],
    ]);
  });

  test("a space's is cut where the thickness on its edges changes with height", () => {
    const { bodies } = bodiesFrom(
      fileWith({
        spaces: {
          room: {
            level: "ground",
            outline: { rect: [0, 0, 6, 4] },
            edges: [{ wall: "stone", top: 1 }, "stone", "stone", "stone"],
            ceiling: { kind: "flat", top: 3 },
          },
        },
        roofs: { roof: { kind: "flat", over: "room", eaves: 3.5 } },
        openings: { door: { ...door, edge: 2, at: 3 } },
      }),
    );
    const interior = bodies.interiors.find((i) => i.space === "room");
    expect(
      interior?.slices.map((s) => [s.base, s.top, corners(s.outline)[0]]),
    ).toEqual([
      [0, 1, [0.25, 0.25]],
      [1, 3, [0.25, 0]],
    ]);
  });

  test("a face cut where another wall meets it is one edge of the interior", () => {
    const { bodies } = bodiesFrom(
      fileWith(
        {
          spaces: {
            room: {
              level: "ground",
              outline: { rect: [0, 0, 6, 4] },
              ceiling: { kind: "flat", top: 3 },
            },
          },
          roofs: { roof: { kind: "flat", over: "room", eaves: 3.5 } },
          openings: { door: { ...door, at: 4.5 } },
        },
        {
          walls: {
            fence: wall(
              [
                [3, -3],
                [3, -0.25],
              ],
              0.2,
              2,
            ),
          },
        },
      ),
    );
    const interior = bodies.interiors.find((i) => i.space === "room");
    expect(corners(interior?.slices[0]?.outline ?? [])).toEqual([
      [0.25, 0.25],
      [5.75, 0.25],
      [5.75, 3.75],
      [0.25, 3.75],
    ]);
  });
});
