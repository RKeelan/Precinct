/**
 * The types of a scene file as it is written, following `schema/scene-v1.json`.
 * See `docs/specs/scene.md`.
 */

import type { Height, Id, Point } from "./building.ts";

export interface SceneFile {
  $schema?: string;
  version: 1;
  id: Id;
  name?: string;
  /** The path of the building file, relative to the scene file's folder. */
  building: string;
  figures?: Record<Id, Figure>;
  cameras?: Record<Id, Camera>;
  light?: Light;
}

/** Where a figure or a camera at eye height stands. */
export type Place = { base?: Height } & (
  { in: Id; position?: Point } | { position: Point; frame?: Id }
);

export type Figure = {
  name?: string;
  height?: number;
  facing?: number;
} & Place;

export type Camera =
  EyeCamera | FloorPlanCamera | ThreeQuartersCamera | WholeCamera | FreeCamera;

export type EyeCamera = {
  name?: string;
  view: "eye";
  eyeHeight?: number;
  facing?: number;
  pitch?: number;
  fov?: number;
} & Place;

export interface FloorPlanCamera {
  name?: string;
  view: "floor-plan";
  of?: Id;
  level: Id;
  /** The height of the cut above the level. */
  cut?: number;
  facing?: number;
}

export interface ThreeQuartersCamera {
  name?: string;
  view: "three-quarters";
  of?: Id;
  level?: Id;
  /** The height of the cut above the level, written only with `level`. */
  cut?: number;
  facing?: number;
  pitch?: number;
}

export interface WholeCamera {
  name?: string;
  view: "whole";
  of?: Id;
  facing?: number;
  pitch?: number;
}

export interface FreeCamera {
  name?: string;
  view: "free";
  frame?: Id;
  position: Point;
  height: Height;
  target: Point;
  targetHeight: Height;
  fov?: number;
}

export interface Light {
  /** The time of day in local solar time, `HH:MM` on a 24-hour clock. */
  time?: string;
}
