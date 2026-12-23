/** The limits of a landmark's drawings, and the report that measures them. */

import type { Finding } from "../findings.ts";
import type { LandmarkClass } from "../format/landmark.ts";
import type { ExteriorPair, Model } from "../look.ts";
import type { BuildingModel, Id } from "../model/types.ts";

export type Level = keyof ExteriorPair;

export const levels = ["near", "mid"] as const satisfies Level[];

export interface DrawingLimits {
  triangles: number;
  materials: number;
}

export interface LandmarkLimits extends Record<Level, DrawingLimits> {
  /** The bytes of the two compressed files together, without their textures. */
  download: number;
  /** The bytes the geometry of both takes in memory. */
  resident: number;
}

/** The most that the drawings of a whole plot may use, by the landmark's class. */
export const landmarkLimits: Readonly<Record<LandmarkClass, LandmarkLimits>> = {
  standard: {
    near: { triangles: 6000, materials: 12 },
    mid: { triangles: 400, materials: 8 },
    download: 128_000,
    resident: 900_000,
  },
  compound: {
    near: { triangles: 13_000, materials: 16 },
    mid: { triangles: 800, materials: 10 },
    download: 256_000,
    resident: 1_800_000,
  },
};

/** What one drawing uses. */
export interface DrawingReport {
  triangles: number;
  /** The number of materials that anything is drawn in. */
  materials: number;
  limits: DrawingLimits;
  /** The triangles in each material, the most first. */
  byMaterial: Record<string, number>;
  /**
   * The triangles of each feature of the building file, the most first. The walls, bays and
   * supports made for a feature count towards it, and so do the copies made of it.
   */
  byFeature: Record<Id, number>;
}

export interface LandmarkReport extends Record<Level, DrawingReport> {
  class: LandmarkClass;
}

/** Counts what the exterior drawings of a building use, against the limits of a class. */
export function landmarkReport(
  building: BuildingModel,
  pair: ExteriorPair,
  landmarkClass: LandmarkClass = "standard",
): LandmarkReport {
  const limits = landmarkLimits[landmarkClass];
  return {
    class: landmarkClass,
    near: drawingReport(building, pair.near, limits.near),
    mid: drawingReport(building, pair.mid, limits.mid),
  };
}

function drawingReport(
  building: BuildingModel,
  { pieces }: Model,
  { triangles, materials }: DrawingLimits,
): DrawingReport {
  const byMaterial = new Map<string, number>();
  const byFeature = new Map<Id, number>();
  let total = 0;
  for (const { feature, material, count } of pieces) {
    if (count === 0) continue;
    const drawn = count / 3;
    total += drawn;
    byMaterial.set(material, (byMaterial.get(material) ?? 0) + drawn);
    const written = writtenFeature(building, feature);
    byFeature.set(written, (byFeature.get(written) ?? 0) + drawn);
  }
  return {
    triangles: total,
    materials: byMaterial.size,
    limits: { triangles, materials },
    byMaterial: mostFirst(byMaterial),
    byFeature: mostFirst(byFeature),
  };
}

/** The feature of the building file that a piece's feature is, is made for or is a copy of. */
function writtenFeature(building: BuildingModel, feature: Id): Id {
  // A feature that the layout makes is named after its own, as in `nave:0:bay-1`.
  const own = feature.split(":")[0] as Id;
  return building.features.get(own)?.copyOf?.id ?? own;
}

function mostFirst(counts: Map<string, number>): Record<string, number> {
  return Object.fromEntries([...counts].sort(([, a], [, b]) => b - a));
}

/** Each limit that the drawings are over. */
export function checkLimits(
  report: Pick<LandmarkReport, "class"> & Record<Level, DrawingLimits>,
): Finding[] {
  const limits = landmarkLimits[report.class];
  return levels.flatMap((level) =>
    (["triangles", "materials"] as const).flatMap((what): Finding[] => {
      const [used, most] = [report[level][what], limits[level][what]];
      if (used <= most) return [];
      return [
        {
          category: "consistency",
          message: `${level} drawing: ${used} ${what}, over the ${report.class} limit of ${most}`,
        },
      ];
    }),
  );
}
