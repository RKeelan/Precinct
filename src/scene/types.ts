/**
 * A scene as it is drawn: its figures and saved cameras placed in the plot's frame and z, with
 * their defaults filled in. See `docs/specs/scene.md`.
 */

import type { Id } from "../format/building.ts";

/** A position in the plot's frame, with its height in the plot's z. */
export type Position = [number, number, number];

export interface Scene {
  id: Id;
  name?: string;
  figures: Figure[];
  cameras: Camera[];
  /** The time of day in local solar time, `HH:MM`, where the scene states one. */
  time?: string;
}

/** What every figure and camera has: its identifier, and its name or its identifier. */
interface Named {
  id: Id;
  label: string;
}

export interface Figure extends Named {
  /** The building whose frame or space places the figure, if any. */
  owner?: Id;
  /** Where its foot is. */
  foot: Position;
  height: number;
  /** The direction it faces in plan, in degrees in the plot's frame. */
  facing: number;
}

export type Camera =
  EyeCamera | FloorPlanCamera | ThreeQuartersCamera | WholeCamera | FreeCamera;

export interface EyeCamera extends Named {
  view: "eye";
  /** Where the person stands. */
  foot: Position;
  eyeHeight: number;
  /** The direction it looks in plan, in degrees in the plot's frame. */
  facing: number;
  pitch: number;
  fov: number;
}

/** The level a cut is made above. */
export interface CutLevel {
  /** The building or wing that holds the level, or an empty string for a precinct level. */
  holder: Id;
  name: string;
  /** The level's height in the plot's z. */
  height: number;
}

export interface FloorPlanCamera extends Named {
  view: "floor-plan";
  /** The building shown, or null for the whole precinct. */
  of: Id | null;
  level: CutLevel;
  /** The height of the plane above the level, absent for the view's default. */
  cut?: number;
  /** The direction in plan towards the top of the image, in degrees in the plot's frame. */
  facing: number;
}

export interface ThreeQuartersCamera extends Named {
  view: "three-quarters";
  /**
   * The building shown, or null for the whole precinct. For a space, the building that holds it,
   * or null where the plot does.
   */
  of: Id | null;
  /** The space shown, where the subject is a space. */
  space?: Id;
  /** The level the cut is made above, absent where the subject is not cut. */
  level?: CutLevel;
  /** The height of the plane above the level, absent for the view's default. */
  cut?: number;
  /** The direction it looks in plan, in degrees in the plot's frame. */
  facing: number;
  pitch: number;
}

export interface WholeCamera extends Named {
  view: "whole";
  /** The building shown, or null for the whole precinct. */
  of: Id | null;
  /** The direction it looks in plan, in degrees in the plot's frame. */
  facing: number;
  pitch: number;
}

export interface FreeCamera extends Named {
  view: "free";
  position: Position;
  target: Position;
  fov: number;
}
