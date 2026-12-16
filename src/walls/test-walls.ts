/** Small building files for the walls' tests, and ways to read their walls. */

import type { BuildingEntry, BuildingFile, Plot } from "../format/building.ts";
import { resolved } from "../model/test-file.ts";
import { deriveWalls } from "./derive.ts";
import { heightAt } from "./profiles.ts";
import type { Band, Stretch, Walls } from "./types.ts";

/** A file with one building, `house`, at the plot's origin, written by `house`. */
export function fileWith(
  house: Partial<BuildingEntry>,
  plot: Partial<Plot> = {},
): BuildingFile {
  return {
    version: 1,
    id: "test",
    types: {
      walls: {
        stone: { construction: "masonry", thickness: 0.5 },
        stud: { construction: "timber-frame", thickness: 0.15 },
        neighbour: { construction: "masonry", thickness: 0.5, party: true },
      },
    },
    defaults: { wall: "stone", partition: "stud" },
    plot: {
      outline: { rect: [-20, -20, 60, 60] },
      frontage: [0],
      levels: { yard: 0 },
      ...plot,
    },
    buildings: {
      house: { origin: [0, 0], levels: { ground: 0 }, ...house },
    },
  };
}

/** The walls of a file that resolves with no findings. */
export function derived(file: BuildingFile) {
  const result = resolved(file);
  if (!result.ok) {
    throw new Error(
      `the file does not resolve: ${JSON.stringify(result.findings)}`,
    );
  }
  return deriveWalls(result.building);
}

/** The findings of a file's walls, each as `path: message (feature)`. */
export function wallFindings(file: BuildingFile): string[] {
  return derived(file).findings.map(
    (f) => `${f.path}: ${f.message} (${f.feature})`,
  );
}

export function round(z: number): number {
  return Math.round(z * 1000) / 1000;
}

/** A band's base and top at the middle of its stretch, rounded to the millimetre. */
export function bandHeights(stretch: Stretch, band: Band): [number, number] {
  const middle = stretch.edge.length / 2;
  const top =
    band.top === undefined
      ? Number.POSITIVE_INFINITY
      : heightAt(band.top, middle);
  return [round(heightAt(band.base, middle)), round(top)];
}

/** The stretch that the wall named `name` stands on, or the stretch an edge named so runs over. */
export function stretchNamed(walls: Walls, name: string): Stretch {
  const stretch = walls.stretches.find(
    (s) =>
      s.edges.some((e) => e.name === name) ||
      s.bands.some((b) => b.stands.is !== "open" && b.stands.name === name),
  );
  if (stretch === undefined)
    throw new Error(`no stretch has a wall named ${name}`);
  return stretch;
}

/** Each band of the wall named `name`: its base and top at the middle of its stretch, and what stands. */
export function wallNamed(
  walls: Walls,
  name: string,
): { heights: [number, number]; construction?: string; is: string }[] {
  return walls.stretches.flatMap((s) =>
    s.bands
      .filter((b) => b.stands.is !== "open" && b.stands.name === name)
      .map((b) => {
        const entry: {
          heights: [number, number];
          construction?: string;
          is: string;
        } = {
          heights: bandHeights(s, b),
          is: b.stands.is,
        };
        if (b.stands.is === "wall")
          entry.construction = b.stands.wall.construction;
        return entry;
      }),
  );
}
