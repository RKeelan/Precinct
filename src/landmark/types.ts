/**
 * The placement record of a landmark: the data shared by its two exterior drawings, in the plot's
 * frame and z, in metres. See `docs/specs/landmark.md`.
 */

import type { Vec2, Vec3 } from "../look.ts";

export interface PlacementRecord {
  origin: Vec3;
  /** The minimum and maximum corners of the box round both drawings. */
  bounds: [Vec3, Vec3];
  /** The plot's outline, anticlockwise. */
  plot: Vec2[];
  /** The index in `plot` of the start of the principal frontage. */
  frontage: number;
  /** The outward unit normal of the principal frontage. */
  facing: Vec2;
  members: Record<string, LandmarkMember>;
  thresholds: Record<string, LandmarkThreshold>;
  coverage: LandmarkCoverage[];
  crossing?: LandmarkCrossing;
}

/** One occupied range. */
export interface LandmarkMember {
  /** Its part of the occupied plan, anticlockwise. */
  ring: Vec2[];
  /** The height of its floor zero above the plot's ground. */
  datum: number;
  /** The height of its highest finished roof surface, or of its structure where it has no roof, above `datum`. */
  height: number;
  /** The number of usable storeys above ground. */
  storeys: number;
  /** The area of its usable floors, in square metres. */
  floorArea: number;
}

/** A public entrance. */
export interface LandmarkThreshold {
  /** The middle of the sill at the outward face of the wall. */
  at: Vec3;
  /** The horizontal unit normal, away from the building. */
  out: Vec2;
  /** The members reached by it. */
  serves: string[];
}

export type CoverageLayer = "ground" | "paving" | "water";

/** A surface the drawings supply in place of the receiver's own. */
export interface LandmarkCoverage {
  layer: CoverageLayer;
  /** Its outside boundary, anticlockwise. */
  outer: Vec3[];
  /** Its cutouts, each clockwise. */
  holes: Vec3[][];
}

/** The deck of a bridge. */
export interface LandmarkCrossing {
  /** The middle of the deck at each abutment. */
  anchors: [Vec3, Vec3];
  /** The horizontal unit direction of the approach at each anchor, away from the bridge. */
  out: [Vec2, Vec2];
  /** The usable width of the deck. */
  width: number;
}
