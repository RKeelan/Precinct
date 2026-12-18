/** The building model and the functions that work with it. */

export type { Arc, Edge, Segment, Station } from "./edges.ts";
export {
  circleEdge,
  bulgedArc,
  extentAlong,
  outlineEdges,
  pathEdges,
  segment,
  stationAt,
} from "./edges.ts";
export type { Frame } from "./frames.ts";
export {
  compose,
  directionIn,
  directionOut,
  edgeToPlot,
  frameFrom,
  heightIn,
  heightOut,
  movePoint,
  normaliseDegrees,
  outlineToPlot,
  PLOT_FRAME,
  pointIn,
  pointOut,
} from "./frames.ts";
export {
  allHolders,
  defaultsFor,
  feature,
  heightToPlot,
  holderById,
  holderOf,
  isBuilt,
  precinctLevels,
  spaceById,
  toPlot,
} from "./queries.ts";
export { type Placing, partlyOverlap, placePoint, within } from "./region.ts";
export { type ResolveResult, resolve } from "./resolve.ts";
export { centroid, crossesItself, isConvex, signedArea } from "./shape.ts";
export { coincide, near, TOLERANCE } from "./tolerance.ts";
export type * from "./types.ts";
