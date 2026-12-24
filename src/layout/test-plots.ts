/** Random plots with pools and banks, round rooms at different heights with every kind of edge. */

import type { BuildingFile } from "../format/building.ts";
import { randomOf } from "./test-coverage.ts";

const surfaces = ["water", "stone", "grass", "gravel", "timber"];
type Rect = [number, number, number, number];
const rises = [-1.2, -0.6, -0.3, -0.2, 0.2, 0.4];

/**
 * A plot 30 m by 24 m with a yard or two, and a building of one or two rooms side by side. The rooms
 * stand in the ground, on it or clear of it, with arcades, colonnades, low walls, whole walls, open
 * edges and an opening that nothing fills. Masses and walls stand over the pools in the rooms, free,
 * against a wall or across an open edge, and some rooms are over a smaller cellar. No plot has an
 * entrance, and some have other faults.
 */
export function randomPlot(seed: number): BuildingFile {
  const random = randomOf(seed * 7919 + 13);
  for (let i = 0; i < 5; i++) random();
  const chance = (p: number) => random() < p;
  const pick = <T>(values: readonly T[]): T =>
    values[Math.floor(random() * values.length)] as T;
  /** A length between two others, in steps of half a metre. */
  const length = (low: number, high: number) =>
    low + 0.5 * Math.floor(random() * (2 * (high - low) + 1));
  const wall = {
    construction: "masonry",
    thickness: pick([0.3, 0.4, 0.4, 0.6]),
  };

  /** An area within a rectangle, with the box round it. */
  const boxedAreaIn = (x: number, y: number, width: number, depth: number) => {
    const [w, d] = [length(1, width), length(1, depth)];
    const radius = Math.min(width, depth) / 2;
    const round = chance(0.25);
    const box = round
      ? [x, y, 2 * radius, 2 * radius]
      : [x + length(0, width - w), y + length(0, depth - d), w, d];
    return {
      box: box as Rect,
      area: {
        outline: round
          ? { circle: [x + radius, y + radius, radius] }
          : { rect: box },
        rise: pick(rises),
        surface: pick(surfaces),
      },
    };
  };
  const areaIn = (x: number, y: number, width: number, depth: number) =>
    boxedAreaIn(x, y, width, depth).area;
  const row = (kind: string) => ({
    arcade: {
      kind,
      pattern: [{ count: 2 }],
      support: pick([
        // Off the half-metre grid, so that no pier has a side in the plane of a wall or a mass.
        { kind: "pier", width: 0.45, depth: 0.45 },
        { kind: "column", diameter: 0.35 },
      ]),
      height: 2.4,
      ...(kind === "arcade" ? { wall } : {}),
    },
  });
  const edge = () =>
    pick([
      () => "open",
      () => "open",
      () => null,
      () => null,
      () => ({ wall, top: 0.6 }),
      () => row("arcade"),
      () => row("colonnade"),
    ])();

  const [width, depth] = [length(3, 6), length(3, 5)];
  const levels: Record<string, number> = {
    ground: 0,
    one: pick([-1, -0.5, -0.3, -0.2, 0, 0.2, 0.35, 0.8]),
  };
  const two = chance(0.6);
  const edges = [edge(), two ? pick([edge(), "open"]) : edge(), edge(), edge()];
  const floor = levels.one as number;
  const sump = chance(0.5) ? boxedAreaIn(0, 0, width, depth) : undefined;
  const spaces: Record<string, object> = {
    one: {
      level: "one",
      outline: { rect: [0, 0, width, depth] },
      edges,
      ceiling: "roof",
      surface: pick(surfaces),
      areas: sump ? { sump: sump.area } : {},
    },
  };
  if (two) {
    levels.two = pick([levels.one as number, 0, -0.4, 0.3, -0.8]);
    spaces.two = {
      level: "two",
      outline: { rect: [width, 0, 3, depth] },
      edges: [edge(), edge(), edge(), null],
      ceiling: "roof",
      surface: pick(surfaces),
    };
  }
  const blank = edges.indexOf(null);
  const way = {
    on: "one",
    edge: blank,
    at: (blank % 2 ? depth : width) / 2,
    width: 1.2,
    height: 1.8,
  };

  const [x, y] = [length(0, 12), length(0, 9)];
  const [w, d] = [length(6, 30 - x), length(6, 24 - y)];
  const yard = (left: number, across: number) => ({
    level: "ground",
    ceiling: "none",
    outline: { rect: [left, y, across, d] },
    surface: pick(surfaces),
    areas: chance(0.75)
      ? { [`area-${left * 2}`]: areaIn(left, y, across, d) }
      : {},
  });
  const plotMasses = chance(0.3)
    ? {
        pier: {
          construction: "masonry",
          outline: { rect: [length(10, 19), length(7, 13), 1, 1.5] },
          bottom: pick([0, -0.2, -1]),
          top: pick([0.3, 0.5, 1]),
        },
      }
    : {};
  const origin = [12, 9] as const;
  const rotation = chance(0.25) ? pick([17, 45, 90, 180]) : 0;

  /** Masonry over an area in the floor of the first room, as a part of the house or of the plot. */
  const masonryOver = ([left, front, across, along]: Rect): {
    house?: object;
    plot?: object;
  } => {
    const [x, middle] = [left + across / 2, front + along / 2];
    // At the floor, within its slab, and below it.
    const foot = floor + pick([0, -0.1, -0.45]);
    const solid = { construction: "masonry", top: floor + 0.95 };
    // Along the wall on the front edge, with no foot of its own.
    if (front === 0 && edges[0] === null && chance(0.5)) {
      const path = [
        [x - 0.45, 0],
        [x + 0.45, 0],
      ];
      return {
        house: { walls: { screen: { ...solid, path, thickness: 0.2 } } },
      };
    }
    if (chance(0.3)) {
      const path = [
        [x - 0.35, middle - 0.3],
        [x + 0.35, middle + 0.3],
      ];
      const screen = { ...solid, path, thickness: 0.2, base: foot };
      return { house: { walls: { screen } } };
    }
    // Free, across the front edge, and against the back one.
    const [y, d] = pick([
      [middle - 0.35, 0.7],
      [-0.55, 1.5],
      [depth - 0.95, 0.95],
    ]) as [number, number];
    const ofPlot = rotation === 0 && chance(0.4);
    const [dx, dy] = ofPlot ? origin : [0, 0];
    const plinth = {
      ...solid,
      // A room cuts away what a subtractive mass has above the floor.
      mode: foot === floor ? pick(["additive", "subtractive"]) : "additive",
      outline: { rect: [dx + x - 0.35, dy + y, 0.7, d] },
      bottom: foot,
    };
    return ofPlot ? { plot: { plinth } } : { house: { masses: { plinth } } };
  };
  const masonry =
    sump !== undefined && chance(0.75) ? masonryOver(sump.box) : undefined;
  if (chance(0.3)) {
    // Beneath the floor and its area, with a slab between them.
    const top = Math.min(floor, floor + (sump?.area.rise ?? 0), 0) - 0.45;
    levels.cellar = -4;
    spaces.cellar = {
      level: "cellar",
      outline: {
        rect: [0.55 + 0.5 * length(0, width - 3), 0.65, 1.7, depth - 1.4],
      },
      edges: { wall: { ...wall, thickness: 0.3 }, top },
      ceiling: { kind: "flat", top },
    };
  }
  // An opening can't pass through masonry that stands across it.
  const openings =
    masonry === undefined && blank >= 0 && chance(0.5) ? { way } : {};

  return {
    version: 1,
    id: "plot",
    name: "Plot",
    title: "Plot",
    defaults: { wall, partition: wall, surface: "stone" },
    plot: {
      outline: { rect: [0, 0, 30, 24] },
      frontage: [0],
      surface: "grass",
      levels: { ground: 0 },
      spaces: {
        yard: yard(x, w),
        ...(x + w <= 27 && chance(0.5)
          ? { other: yard(x + w, 30 - x - w) }
          : {}),
      },
      masses: { ...plotMasses, ...masonry?.plot },
    },
    buildings: {
      house: {
        origin,
        rotation,
        levels,
        spaces,
        roofs: Object.fromEntries(
          Object.keys(spaces)
            .filter((over) => over !== "cellar")
            .map((over) => [
              `roof-${over}`,
              { kind: "flat", over, eaves: 3.6 },
            ]),
        ),
        openings,
        ...masonry?.house,
      },
    },
  } as unknown as BuildingFile;
}
