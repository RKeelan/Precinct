/**
 * The types of a landmark export request as it is written, following `schema/landmark-v1.json`.
 * See `docs/specs/landmark.md`.
 */

import type { Id, Point } from "./building.ts";

export interface LandmarkFile {
  $schema?: string;
  version: 1;
  /** The path of the building file, relative to the request's folder. */
  building: string;
  /** Which limits the drawings of the plot are held to. The default is `standard`. */
  class?: LandmarkClass;
  members?: Record<Id, MemberRequest>;
  /** The members each public entrance serves, by the identifier of its opening or passage. */
  thresholds?: Record<Id, ThresholdRequest>;
  crossing?: CrossingRequest;
}

export type LandmarkClass = "standard" | "compound";

export interface MemberRequest {
  /**
   * A polygon in the plot's frame that holds the member's part of the occupied plan. Without it, the
   * member is the building it is named after.
   */
  region?: Point[];
  /** The spaces whose floors are usable. */
  floors?: Id[];
  /** The height of the member's floor zero above the plot's ground. */
  datum?: number;
  storeys?: number;
}

export interface ThresholdRequest {
  /** The members the entrance serves. */
  serves: Id[];
  /** For an unfilled passage, the edge of the space it is named after. */
  edge?: number;
  /** For an unfilled passage, the distance of its middle from the start of the edge. */
  at?: number;
}

export interface CrossingRequest {
  /** The middle of the deck at each abutment, in the plot's frame and z. */
  anchors: [Position, Position];
  /** The direction of the approach at each anchor, away from the bridge. */
  out?: [Point, Point];
  /** The usable width of the deck. */
  width: number;
}

/** A position in the plot's frame and z. */
export type Position = [x: number, y: number, z: number];
