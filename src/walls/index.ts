/** The derived walls of a building model, and the roof surfaces they rise to. */

export {
  checkWalls,
  type DeriveResult,
  deriveResolvedWalls,
  deriveWalls,
} from "./derive.ts";
export {
  heightAt,
  highest,
  type Knot,
  lowest,
  type Profile,
} from "./profiles.ts";
export {
  covers,
  highestAlong,
  highestAt,
  type Plane,
  planeHeight,
  type RoofSurface,
  roofSurface,
  roofSurfaces,
  surfaceAlong,
} from "./roofs.ts";
export type * from "./types.ts";
