import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  type BuildingFile,
  build,
  parseBuilding,
  plainLook,
  resolve,
} from "precinct";
import { Vector3 } from "three";
import type { Entrance } from "../report.ts";
import { toPlot, toWorld } from "./stage.ts";
import {
  canStand,
  climbs,
  collides,
  EYE,
  groundUnder,
  isLadder,
  letGo,
  octreeOf,
  press,
  SPEED,
  START,
  startOf,
  Walker,
  wishOf,
} from "./walk.ts";

type Corners = [Vector3, Vector3, Vector3];

/**
 * The two triangles of a flat quadrilateral, given by its corners in the plot's frame, wound so
 * that they face `normal`, in the plot's frame.
 */
function quad(
  corners: [number, number, number][],
  normal: [number, number, number],
): Corners[] {
  const [a, b, c, d] = corners.map(([x, y, z]) => toWorld(x, y, z)) as [
    Vector3,
    Vector3,
    Vector3,
    Vector3,
  ];
  const facing = new Vector3()
    .subVectors(b, a)
    .cross(new Vector3().subVectors(c, a))
    .dot(toWorld(...normal));
  return facing > 0
    ? [
        [a, b, c],
        [a, c, d],
      ]
    : [
        [a, c, b],
        [a, d, c],
      ];
}

/** The faces of a box between two corners in the plot's frame, facing out. */
function box(
  [x0, y0, z0]: [number, number, number],
  [x1, y1, z1]: [number, number, number],
): Corners[] {
  return [
    ...quad(
      [
        [x0, y0, z1],
        [x1, y0, z1],
        [x1, y1, z1],
        [x0, y1, z1],
      ],
      [0, 0, 1],
    ),
    ...quad(
      [
        [x0, y0, z0],
        [x1, y0, z0],
        [x1, y1, z0],
        [x0, y1, z0],
      ],
      [0, 0, -1],
    ),
    ...quad(
      [
        [x0, y0, z0],
        [x1, y0, z0],
        [x1, y0, z1],
        [x0, y0, z1],
      ],
      [0, -1, 0],
    ),
    ...quad(
      [
        [x0, y1, z0],
        [x1, y1, z0],
        [x1, y1, z1],
        [x0, y1, z1],
      ],
      [0, 1, 0],
    ),
    ...quad(
      [
        [x0, y0, z0],
        [x0, y1, z0],
        [x0, y1, z1],
        [x0, y0, z1],
      ],
      [-1, 0, 0],
    ),
    ...quad(
      [
        [x1, y0, z0],
        [x1, y1, z0],
        [x1, y1, z1],
        [x1, y0, z1],
      ],
      [1, 0, 0],
    ),
  ];
}

/** A floor at height 0 from x 0 to 10 and y 0 to 10, in the plot's frame. */
const floor = () => box([0, 0, -0.2], [10, 10, 0]);

/** The keys held to walk forward. */
const forward = { forward: true, back: false, left: false, right: false };

/** Walks a walker from `from`, in the plot's frame, heading `heading`, for `seconds`. */
function walkFor(
  world: ReturnType<typeof octreeOf>,
  from: [number, number, number],
  heading: number,
  seconds: number,
) {
  const walker = new Walker(toWorld(...from));
  for (let t = 0; t < seconds; t += 0.05) {
    walker.update(world, wishOf(forward, heading), 0.05);
  }
  return { walker, at: toPlot(walker.foot) };
}

describe("collides", () => {
  test("leaves out the leaves of doors and gates, and keeps everything else", () => {
    expect(collides({ part: "opening", kind: "door.plank" })).toBe(false);
    expect(collides({ part: "opening", kind: "gate" })).toBe(false);
    expect(collides({ part: "opening", kind: "window.glazed" })).toBe(true);
    expect(collides({ part: "opening", kind: "grille" })).toBe(true);
    expect(collides({ part: "opening" })).toBe(true);
    expect(collides({ part: "wall" })).toBe(true);
    expect(collides({ part: "stair", kind: "flight" })).toBe(true);
  });
});

describe("climbs and isLadder", () => {
  test("tell a stair's pieces that are climbed from a ladder's, which only stop the walker", () => {
    expect(climbs({ part: "stair", kind: "flight.stone" })).toBe(true);
    expect(climbs({ part: "stair", kind: "newel" })).toBe(true);
    expect(climbs({ part: "stair", kind: "ladder" })).toBe(false);
    expect(climbs({ part: "floor" })).toBe(false);
    expect(isLadder({ part: "stair", kind: "ladder.rope" })).toBe(true);
    expect(isLadder({ part: "stair", kind: "flight" })).toBe(false);
    expect(isLadder({ part: "wall", kind: "ladder" })).toBe(false);
  });
});

describe("wishOf", () => {
  test("walks along the heading at walking speed, and to its right", () => {
    const ahead = toPlot(wishOf(forward, Math.PI / 2));
    expect(ahead[0]).toBeCloseTo(0);
    expect(ahead[1]).toBeCloseTo(SPEED);
    const aside = toPlot(
      wishOf({ ...forward, forward: false, right: true }, Math.PI / 2),
    );
    expect(aside[0]).toBeCloseTo(SPEED);
    expect(aside[1]).toBeCloseTo(0);
    expect(wishOf({ ...forward, back: true }, 0).length()).toBe(0);
  });

  test("walks no faster on a diagonal", () => {
    expect(wishOf({ ...forward, left: true }, 0).length()).toBeCloseTo(SPEED);
  });
});

describe("startOf", () => {
  const door: Entrance = { opening: "door", at: [5, 0.5, 0], out: [0, -1] };

  test("stands in front of the first entrance, facing it", () => {
    const start = startOf([door], undefined, {
      centre: [0, 0],
      floor: 0,
      rotation: 0,
      reach: 10,
    });
    const [x, y, z] = toPlot(start.foot);
    expect(x).toBeCloseTo(5);
    expect(y).toBeCloseTo(0.5 - START);
    expect(z).toBeCloseTo(0);
    expect(start.heading).toBeCloseTo(Math.PI / 2);
  });

  test("stands in the doorway where nothing lies in front of the entrance to stand on", () => {
    // The floor ends at y = 0, 0.5 in front of the entrance.
    const start = startOf([door], octreeOf(floor()), {
      centre: [0, 0],
      floor: 0,
      rotation: 0,
      reach: 10,
    });
    expect(toPlot(start.foot)[1]).toBeCloseTo(0.5);
  });

  test("stands at the centre on the floor, facing +y of the subject, without an entrance", () => {
    const start = startOf([], undefined, {
      centre: [3, 4],
      floor: 0.2,
      rotation: 90,
      reach: 10,
    });
    const [x, y, z] = toPlot(start.foot);
    expect([x, y]).toEqual([3, 4]);
    expect(z).toBeCloseTo(0.2);
    expect(start.heading).toBeCloseTo(Math.PI);
    expect(start.stands).toBe(false);
  });

  test("stands at the nearest place it can where the centre is in a wall", () => {
    // Two rooms either side of a partition 0.15 thick, from x = 4.925 to 5.075.
    const world = octreeOf([...floor(), ...box([4.925, 0, 0], [5.075, 10, 3])]);
    const start = startOf([], world, {
      centre: [5, 5],
      floor: 0,
      rotation: 0,
      reach: 10,
    });
    expect(canStand(world, toWorld(5, 5, 0))).toBe(false);
    expect(start.stands).toBe(true);
    expect(canStand(world, start.foot)).toBe(true);
    const [x, y, z] = toPlot(start.foot);
    // The nearest places clear of the partition are 0.325 from its middle, on the second ring.
    expect(Math.hypot(x - 5, y - 5)).toBeCloseTo(0.5);
    expect(Math.abs(x - 5)).toBeGreaterThan(0.325);
    expect(z).toBeCloseTo(0);
  });

  test("stands at the nearest place it can near an entrance where it cannot stand in front of it", () => {
    // A pillar fills the doorway and the floor beyond it ends at the entrance's sill.
    const world = octreeOf([
      ...box([0, 0.5, -0.2], [10, 10, 0]),
      ...box([4, 0, 0], [6, 1.6, 3]),
    ]);
    const start = startOf([door], world, {
      centre: [0, 0],
      floor: 0,
      rotation: 0,
      reach: 10,
    });
    expect(start.stands).toBe(true);
    expect(canStand(world, start.foot)).toBe(true);
    expect(start.heading).toBeCloseTo(Math.PI / 2);
  });

  test("does not stand where there is nowhere to stand within reach", () => {
    const start = startOf([], octreeOf(box([20, 20, -0.2], [30, 30, 0])), {
      centre: [5, 5],
      floor: 0,
      rotation: 0,
      reach: 2,
    });
    expect(start.stands).toBe(false);
    expect(toPlot(start.foot)).toEqual([5, 5, 0]);
  });
});

describe("press", () => {
  test("holds a key down only in a walk, away from the menus", () => {
    const held = { forward: false, back: false, left: false, right: false };
    expect(press(held, "KeyE", true, false, false)).toBe(false);
    expect(held.forward).toBe(false);
    expect(press(held, "ArrowUp", true, true, true)).toBe(false);
    expect(held.forward).toBe(false);
    expect(press(held, "ArrowUp", true, true, false)).toBe(true);
    expect(held.forward).toBe(true);
    expect(press(held, "KeyQ", true, true, false)).toBe(false);
  });

  test.each([
    ["KeyE", "forward"],
    ["KeyS", "left"],
    ["KeyD", "back"],
    ["KeyF", "right"],
    ["ArrowUp", "forward"],
    ["ArrowLeft", "left"],
    ["ArrowDown", "back"],
    ["ArrowRight", "right"],
  ])("moves %s %s", (code, direction) => {
    const idle = { forward: false, back: false, left: false, right: false };
    const held = { ...idle };
    expect(press(held, code, true, true, false)).toBe(true);
    expect(held).toEqual({ ...idle, [direction]: true });
  });

  test.each(["KeyW", "KeyA"])("ignores %s during a walk", (code) => {
    const idle = { forward: false, back: false, left: false, right: false };
    const held = { ...idle };
    expect(press(held, code, true, true, false)).toBe(false);
    expect(held).toEqual(idle);
  });

  test("lets a key go wherever it goes up, and lets every key go at once", () => {
    const held = { forward: true, back: false, left: true, right: false };
    expect(press(held, "KeyE", false, false, false)).toBe(false);
    expect(held.forward).toBe(false);
    expect(press(held, "ArrowLeft", false, true, true)).toBe(false);
    expect(held.left).toBe(false);
    const all = { forward: true, back: true, left: true, right: true };
    letGo(all);
    expect(Object.values(all)).toEqual([false, false, false, false]);
  });
});

describe("groundUnder and canStand", () => {
  const world = octreeOf([...floor(), ...box([4, 4, 0], [6, 6, 3])]);

  test("find the floor under a point, and up to a step above it", () => {
    expect(groundUnder(world, toWorld(1, 1, 0.5))).toBeCloseTo(0);
    expect(groundUnder(world, toWorld(1, 1, -0.2))).toBeCloseTo(0);
    expect(groundUnder(world, toWorld(11, 1, 0))).toBeUndefined();
  });

  test("stand clear of everything, over a floor near enough below", () => {
    expect(canStand(world, toWorld(1, 1, 0))).toBe(true);
    expect(canStand(world, toWorld(3.9, 5, 0))).toBe(false);
    expect(canStand(world, toWorld(1, 1, 3))).toBe(false);
    expect(canStand(world, toWorld(1, 1, 3), 4)).toBe(true);
  });
});

describe("Walker", () => {
  test("falls onto a floor and stands with its eye at eye height", () => {
    const world = octreeOf(floor());
    const walker = new Walker(toWorld(5, 5, 2));
    for (let t = 0; t < 2; t += 0.05) walker.update(world, new Vector3(), 0.05);
    expect(walker.onFloor).toBe(true);
    expect(toPlot(walker.foot)[2]).toBeCloseTo(0);
    expect(toPlot(walker.eye)[2]).toBeCloseTo(EYE);
  });

  test("held where it is put, stays there until it walks, and then falls", () => {
    const world = octreeOf(floor());
    const walker = new Walker(new Vector3());
    walker.placeAt(toWorld(5, 5, 2), true);
    for (let t = 0; t < 1; t += 0.05) walker.update(world, new Vector3(), 0.05);
    expect(toPlot(walker.foot)).toEqual([5, 5, 2]);
    expect(walker.held).toBe(true);
    for (let t = 0; t < 2; t += 0.05)
      walker.update(world, toWorld(1, 0, 0), 0.05);
    expect(walker.held).toBe(false);
    expect(toPlot(walker.foot)[0]).toBeGreaterThan(5);
    expect(toPlot(walker.foot)[2]).toBeCloseTo(0);
    walker.placeAt(toWorld(5, 5, 2));
    expect(walker.held).toBe(false);
  });

  test("walks up and down steps of 0.2", () => {
    // Three steps up from x = 4, 0.3 deep, to a landing at 0.6, and three down from x = 6.4.
    const steps = [0, 1, 2].map((n) =>
      box([4 + n * 0.3, 0, 0], [7 - n * 0.3, 10, 0.2 * (n + 1)]),
    );
    const world = octreeOf([...floor(), ...steps.flat()]);
    const up = walkFor(world, [1, 5, 0], 0, 2);
    expect(up.at[0]).toBeGreaterThan(4.6);
    expect(up.at[2]).toBeCloseTo(0.6);
    const over = walkFor(world, [1, 5, 0], 0, 4);
    expect(over.at[0]).toBeGreaterThan(8);
    expect(over.at[2]).toBeCloseTo(0);
    expect(over.walker.onFloor).toBe(true);
  });

  test("is stopped by a wall, and slides along it", () => {
    const world = octreeOf([...floor(), ...box([6, 0, 0], [6.5, 10, 3])]);
    const stopped = walkFor(world, [1, 5, 0], 0, 3);
    expect(stopped.at[0]).toBeLessThan(6);
    expect(stopped.at[0]).toBeGreaterThan(5.5);
    const slid = walkFor(world, [5, 2, 0], Math.PI / 4, 3);
    expect(slid.at[0]).toBeLessThan(6);
    expect(slid.at[1]).toBeGreaterThan(5);
  });

  test("falls down a shaft to the floor below", () => {
    // The floor at 0 has a hole from x 4 to 6, over a floor at -3.
    const world = octreeOf([
      ...box([0, 0, -0.2], [4, 10, 0]),
      ...box([6, 0, -0.2], [10, 10, 0]),
      ...box([0, 0, -3.2], [10, 10, -3]),
    ]);
    const { walker, at } = walkFor(world, [1, 5, 0], 0, 3);
    expect(at[2]).toBeCloseTo(-3);
    expect(walker.onFloor).toBe(true);
  });

  test("walks up a gentle slope, and is stopped by a steep one", () => {
    // A slope rising from x = 4 at 0.2 above the floor, as a roof's eaves might, to 10 at its pitch.
    const slope = (pitch: number) => {
      const top = 0.2 + 6 * Math.tan((pitch * Math.PI) / 180);
      return octreeOf([
        ...floor(),
        ...quad(
          [
            [4, 0, 0.2],
            [10, 0, top],
            [10, 10, top],
            [4, 10, 0.2],
          ],
          [
            -Math.sin((pitch * Math.PI) / 180),
            0,
            Math.cos((pitch * Math.PI) / 180),
          ],
        ),
      ]);
    };
    const gentle = walkFor(slope(10), [1, 5, 0], 0, 4);
    expect(gentle.at[0]).toBeGreaterThan(8);
    expect(gentle.at[2]).toBeGreaterThan(0.6);
    for (const pitch of [30, 60, 75, 85]) {
      const steep = walkFor(slope(pitch), [1, 5, 0], 0, 4);
      expect(steep.at[0]).toBeLessThan(4.1);
      expect(steep.at[2]).toBeLessThan(0.25);
      // Walking at it slantwise, the walker slides along its foot.
      const slant = walkFor(slope(pitch), [1, 2, 0], Math.PI / 4, 4);
      expect(slant.at[0]).toBeLessThan(4.1);
      expect(slant.at[1]).toBeGreaterThan(5);
    }
  });

  test("falls through a hatch it walks across, however narrow, and does not land on its far edge", () => {
    for (const width of [0.3, 0.45, 0.6, 1]) {
      // A floor at 0 with a hatch from x = 5 across `width`, over a floor at -2.8 reaching on past it.
      const world = octreeOf([
        ...box([0, 0, -0.2], [5, 10, 0]),
        ...box([5 + width, 0, -0.2], [10, 10, 0]),
        ...box([0, 0, -3], [20, 10, -2.8]),
      ]);
      const { walker, at } = walkFor(world, [3, 5, 0], 0, 4);
      expect(at[2]).toBeCloseTo(-2.8);
      expect(walker.onFloor).toBe(true);
    }
  });

  test("puts the walker in a new place, standing still", () => {
    const walker = new Walker(toWorld(0, 0, 0));
    walker.velocity.set(1, 1, 1);
    walker.placeAt(toWorld(1, 2, 3));
    expect(toPlot(walker.foot)).toEqual([1, 2, 3]);
    expect(walker.velocity.length()).toBe(0);
  });
});

/** The house example. */
async function house(): Promise<BuildingFile> {
  const path = join(
    import.meta.dir,
    "..",
    "..",
    "..",
    "..",
    "examples",
    "house.building.json",
  );
  return (await Bun.file(path).json()) as BuildingFile;
}

/** The octree of what a walker collides with in a building file built with the plain look. */
function worldOf(file: BuildingFile) {
  const parsed = parseBuilding(file);
  if (!parsed.ok) throw new Error("the file does not parse");
  const model = build(resolve(parsed.file).building, plainLook, "full");
  const triangles: Corners[] = [];
  const stairs: Corners[] = [];
  const ladders: Corners[] = [];
  for (const piece of model.pieces) {
    if (!collides(piece)) continue;
    const buffer = model.buffers[piece.material];
    if (buffer === undefined) continue;
    const corner = (i: number) => {
      const v = buffer.indices[i] as number;
      return toWorld(
        buffer.positions[3 * v] as number,
        buffer.positions[3 * v + 1] as number,
        buffer.positions[3 * v + 2] as number,
      );
    };
    const into = climbs(piece) ? stairs : isLadder(piece) ? ladders : triangles;
    for (let i = piece.start; i < piece.start + piece.count; i += 3) {
      into.push([corner(i), corner(i + 1), corner(i + 2)]);
    }
  }
  return octreeOf(triangles, stairs, ladders);
}

describe("a walk through the house", () => {
  test("goes up the main stair from the hall to the first floor, and in at the front door", async () => {
    const world = worldOf(await house());
    // The stair rises north from the hall's floor at 0.2, at y = 1.25, to the first floor at 3.
    const { walker, at } = walkFor(world, [0.95, 0.8, 0.2], Math.PI / 2, 4);
    expect(at[2]).toBeCloseTo(3);
    expect(at[1]).toBeGreaterThan(4.25);
    expect(walker.onFloor).toBe(true);
    // Through the front door from its doorway into the hall, whose leaf does not collide.
    const inside = walkFor(world, [2.25, 0.25, 0.2], Math.PI / 2, 0.5);
    expect(inside.at[1]).toBeGreaterThan(1);
  });

  // The stair climbs 2.8 in 16 steps over `run`, down to a going of 0.03.
  test.each([1.8, 1, 0.5])(
    "goes up a main stair that climbs over %p m",
    async (run) => {
      const file = await house();
      const building = file.buildings?.house;
      if (building?.stairs === undefined || building.shafts === undefined) {
        throw new Error("the house has no stair");
      }
      Object.assign(building.stairs["main-stair"] as object, {
        path: [
          [0.7, 1],
          [0.7, 1 + run],
        ],
      });
      Object.assign(building.shafts.stairwell as object, {
        outline: { rect: [0.25, 1, 0.9, run] },
        from: "ground",
      });
      delete building.stairs["cellar-stair"];
      const { at } = walkFor(worldOf(file), [0.7, 0.6, 0.2], Math.PI / 2, 4);
      expect(at[2]).toBeCloseTo(3);
      expect(at[1]).toBeGreaterThan(1.5 + run);
    },
  );

  test("is stopped by a ladder, which it does not climb", async () => {
    const file = await house();
    const building = file.buildings?.house;
    if (building === undefined) throw new Error("the house is missing");
    // A ladder in place of the main stair, rising north from y = 1.25 in the plot to the first
    // floor at the edge of its hatch, 0.6 on.
    building.stairs = {
      ladder: {
        kind: "ladder",
        in: "hall",
        path: [
          [0.7, 1],
          [0.7, 1.6],
        ],
        width: 0.5,
        serves: ["ground", "first"],
      },
    } as typeof building.stairs;
    building.shafts = {
      hatch: {
        outline: { rect: [0.25, 1, 0.9, 0.6] },
        from: "ground",
        to: "first",
      },
    } as typeof building.shafts;
    const world = worldOf(file);
    let highest = 0.2;
    const walker = new Walker(toWorld(0.95, 0.5, 0.2));
    for (let t = 0; t < 3; t += 1 / 60) {
      walker.update(world, wishOf(forward, Math.PI / 2), 1 / 60);
      highest = Math.max(highest, toPlot(walker.foot)[2]);
    }
    const [, y, z] = toPlot(walker.foot);
    expect(highest).toBeCloseTo(0.2);
    expect(z).toBeCloseTo(0.2);
    expect(y).toBeLessThan(1.4);
    expect(walker.onFloor).toBe(true);
  });

  test.each([
    ["anticlockwise with its head over its foot", false, [270, 270]],
    ["clockwise with its head over its foot", true, [270, 270]],
    ["anticlockwise with its head opposite its foot", false, [270, 90]],
    ["clockwise with its head opposite its foot", true, [270, 90]],
  ] as const)(
    "goes round and up a newel stair, %s, under the hall's beamed ceiling",
    async (_, clockwise, exits) => {
      const file = await house();
      const building = file.buildings?.house;
      if (building?.stairs === undefined || building.shafts === undefined) {
        throw new Error("the house has no stair");
      }
      // A newel stair 1.4 across in the hall, from its foot on the south to its head above it or
      // on the north, its centre at (2.45, 2.75) in the plot, from the building's origin at
      // (0.25, 0.25), in a well through the beamed ceiling and the chamber's floor.
      Object.assign(building.stairs, {
        newel: {
          kind: "newel",
          in: "hall",
          position: [2.2, 2.5],
          diameter: 1.4,
          clockwise,
          exits,
          serves: ["ground", "first"],
        },
      });
      Object.assign(building.shafts, {
        well: {
          outline: { rect: [1.5, 1.8, 1.4, 1.4] },
          from: "ground",
          to: "first",
        },
      });
      const world = worldOf(file);
      const turn = clockwise ? -1 : 1;
      const walker = new Walker(toWorld(2.45 - turn * 0.2, 1.65, 0.2));
      let highest = 0;
      for (let t = 0; t < 12; t += 1 / 60) {
        // Steer round the stair, half-way between the post and the outside.
        const [x, y] = toPlot(walker.foot);
        const angle = Math.atan2(y - 2.75, x - 2.45) + turn * 0.6;
        const heading = Math.atan2(
          2.75 + 0.4 * Math.sin(angle) - y,
          2.45 + 0.4 * Math.cos(angle) - x,
        );
        walker.update(world, wishOf(forward, heading), 1 / 60);
        highest = Math.max(highest, toPlot(walker.foot)[2]);
      }
      expect(highest).toBeCloseTo(3);
    },
  );

  test("goes from the hall down the cellar stair, under the main stair, to the cellar floor", async () => {
    const world = worldOf(await house());
    // The cellar stair falls south from the hall's floor at 0.2, at y = 4.25 in the plot, to the
    // cellar's floor at -2.3, under the main stair, which rises south to north over it.
    const { walker, at } = walkFor(world, [0.95, 4.9, 0.2], -Math.PI / 2, 4);
    expect(at[2]).toBeCloseTo(-2.3);
    expect(at[1]).toBeLessThan(1.25);
    expect(walker.onFloor).toBe(true);
  });
});
