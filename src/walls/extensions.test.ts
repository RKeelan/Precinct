import { describe, expect, test } from "bun:test";
import house from "../../examples/house.building.json";
import { parseBuilding } from "../format/parse.ts";
import { resolve } from "../model/resolve.ts";
import { deriveWalls } from "./derive.ts";
import { derived, fileWith, round } from "./test-walls.ts";

/** The stretches of the free-standing wall `id`, as `[from, to, start, end]`. */
function stretchesOf(
  walls: ReturnType<typeof deriveWalls>["walls"],
  id: string,
) {
  return walls.stretches
    .filter((s) => s.freeWall?.wall === id)
    .map((s) => [
      round(s.freeWall?.from ?? 0),
      round(s.freeWall?.to ?? 0),
      s.edge.start.map(round),
      s.edge.end.map(round),
    ]);
}

describe("free-standing walls that end in another wall", () => {
  test("a screen ending on a wall's face runs on to the wall's centreline", () => {
    const { walls, findings } = derived(
      fileWith({
        spaces: {
          room: {
            level: "ground",
            outline: { rect: [0, 0, 6, 4] },
            ceiling: { kind: "flat", top: 3 },
          },
        },
        roofs: { roof: { kind: "flat", over: "room", eaves: 3.5 } },
        walls: {
          screen: {
            path: [
              [3, 0.25],
              [3, 2],
            ],
            construction: "timber",
            thickness: 0.1,
            top: 2,
          },
        },
      }),
    );
    expect(findings).toEqual([]);
    // The path's one segment runs on from the face to the centreline, as one stretch.
    expect(stretchesOf(walls, "screen")).toEqual([
      [-0.25, 1.75, [3, 0], [3, 2]],
    ]);
    // The room's south wall is cut where the screen meets it.
    const node = walls.nodes.findIndex(
      (p) => round(p[0]) === 3 && round(p[1]) === 0,
    );
    expect(walls.adjacency[node]?.length).toBe(3);
  });

  test("a path that ends clear of any wall's body is not continued", () => {
    const { walls } = derived(
      fileWith(
        {},
        {
          walls: {
            screen: {
              path: [
                [3, 0.5],
                [3, 2],
              ],
              construction: "timber",
              thickness: 0.1,
              top: 2,
            },
            other: {
              path: [
                [0, 0],
                [6, 0],
              ],
              construction: "masonry",
              thickness: 0.5,
              top: 2,
            },
          },
        },
      ),
    );
    expect(stretchesOf(walls, "screen")).toEqual([[0, 1.5, [3, 0.5], [3, 2]]]);
  });

  test("the house's yard wall, which ends on the back wall's centreline, is not continued", () => {
    const parsed = parseBuilding(house);
    if (!parsed.ok) throw new Error("the example does not parse");
    const resolved = resolve(parsed.file);
    if (!resolved.ok) throw new Error("the example does not resolve");
    const { walls } = deriveWalls(resolved.building);
    expect(
      stretchesOf(walls, "yard-wall").every(
        ([from, to]) => (from as number) >= 0 && (to as number) <= 7,
      ),
    ).toBe(true);
  });
});
