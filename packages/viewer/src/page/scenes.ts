/**
 * A scene's figures and saved cameras on the page, without a browser: which figures a view draws,
 * and what the page sets as it takes up a saved camera. See "Figures" and "Cameras" in
 * `docs/specs/scene.md`.
 */

import type { scene } from "precinct";
import { type Choice, levelKey } from "./cut.ts";
import { type Box, holds } from "./stage.ts";

/** Where the camera of a view from above looks: its facing in plan in the plot's frame, and its pitch, in degrees. */
export interface Aim {
  facing: number;
  pitch: number;
}

/** Where a walk stands and looks as it takes up a camera at eye height. */
export interface Eye {
  /** Where the walker stands, in the plot's frame and z. */
  foot: scene.Position;
  /** The height of the eye above the foot. */
  height: number;
  /** The direction the walker looks in plan, in radians from +x of the plot. */
  heading: number;
  /** The pitch of its eye, in radians. */
  pitch: number;
  /** The vertical field of view, in degrees. */
  fov: number;
}

/** What the page sets as it takes up a saved camera. */
export interface TakenUp {
  choice: Choice;
  /** Where a view from above looks. */
  aim?: Aim;
  /** Where a walk stands and looks. */
  eye?: Eye;
  /** Where a free view stands and looks, in the plot's frame and z. */
  free?: Pick<scene.FreeCamera, "position" | "target" | "fov">;
}

const radians = (degrees: number) => (degrees * Math.PI) / 180;

/**
 * What the page sets to take up a saved camera. A camera at eye height is taken up as a walk, and
 * it and a free camera draw the whole precinct. A floor plan's cut and a three-quarters view's are
 * left to the view's default where the camera states none.
 */
export function takeUp(camera: scene.Camera): TakenUp {
  const none = { level: null, cut: null };
  switch (camera.view) {
    case "eye":
      return {
        choice: { view: "walk", subject: null, ...none },
        eye: {
          foot: camera.foot,
          height: camera.eyeHeight,
          heading: radians(camera.facing),
          pitch: radians(camera.pitch),
          fov: camera.fov,
        },
      };
    case "free": {
      const { position, target, fov } = camera;
      return {
        choice: { view: "saved-free", subject: null, ...none },
        free: { position, target, fov },
      };
    }
    case "whole":
      return {
        choice: { view: "saved-whole", subject: camera.of, ...none },
        aim: { facing: camera.facing, pitch: camera.pitch },
      };
    case "floor-plan":
      return {
        choice: {
          view: "floor-plan",
          subject: camera.of,
          level: levelKey(camera.level),
          cut: camera.cut ?? null,
        },
        aim: { facing: camera.facing, pitch: -90 },
      };
    case "three-quarters":
      return {
        choice: {
          view: "three-quarters",
          subject: camera.space ?? camera.of,
          level: camera.level === undefined ? null : levelKey(camera.level),
          cut: camera.cut ?? null,
        },
        aim: { facing: camera.facing, pitch: camera.pitch },
      };
  }
}

/**
 * Whether a view draws a figure: where its foot lies within the subject's bounds, and below the
 * plane of the view's cut where there is one. A figure so drawn is drawn whole, though it rise
 * through the plane.
 */
export function drawsFigure(
  figure: scene.Figure,
  bounds: Box | undefined,
  plane: number | undefined,
): boolean {
  if (bounds === undefined || !holds(bounds, figure.foot)) return false;
  return plane === undefined || figure.foot[2] < plane - 0.001;
}

/**
 * What becomes of the saved camera taken up when a new report comes: it is left where the scene no
 * longer has it, taken up again where the scene has changed it, and otherwise kept as it is.
 */
export function follow(
  taken: scene.Camera,
  cameras: readonly scene.Camera[],
): "keep" | "leave" | scene.Camera {
  const now = cameras.find((camera) => camera.id === taken.id);
  if (now === undefined) return "leave";
  return JSON.stringify(now) === JSON.stringify(taken) ? "keep" : now;
}
