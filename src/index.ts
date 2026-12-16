/** Precinct's version, as in package.json. */
export const version = "0.1.0";

export type { Finding } from "./findings.ts";
export type * from "./format/building.ts";
export { type ParseResult, parseBuilding, parseScene } from "./format/parse.ts";
export type * from "./format/scene.ts";
export type * from "./look.ts";
export * as model from "./model/index.ts";
export { type ResolveResult, resolve } from "./model/resolve.ts";
export * as walls from "./walls/index.ts";
