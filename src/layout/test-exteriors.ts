/** Values that several tests share, made in steps short enough for a test each. */

import { test } from "bun:test";
import type { Layout, Look } from "../look.ts";
import plain from "../looks/plain/index.ts";
import type { BuildingModel } from "../model/types.ts";
import { drawExteriors } from "./exterior.ts";
import { exteriorLayout, layOut } from "./index.ts";

/** Makes a value when it is first asked for, and keeps it. */
export function once<T>(make: () => T): () => T {
  let made: { value: T } | undefined;
  return () => {
    made ??= { value: make() };
    return made.value;
  };
}

const fullLayouts = new WeakMap<BuildingModel, Layout>();

/** The layout of a model at full detail, which every check of the model shares. */
export function fullLayoutOf(model: BuildingModel): Layout {
  const layout = fullLayouts.get(model) ?? layOut(model, "full");
  fullLayouts.set(model, layout);
  return layout;
}

/** The steps of drawing both exteriors of a building, each taken once. */
export function exteriorSteps(model: () => BuildingModel, look: Look = plain) {
  const layouts = {
    full: once(() => exteriorLayout(model(), "full")),
    reduced: once(() => exteriorLayout(model(), "reduced")),
  };
  return {
    layouts,
    /** Both drawings, as `buildExteriors` makes them. */
    pair: once(() => drawExteriors((lod) => layouts[lod](), look)),
  };
}

/** Lays out each exterior of a building in a test of its own, for the tests after it to draw. */
export function testExteriorLayouts({
  layouts,
}: ReturnType<typeof exteriorSteps>): void {
  for (const lod of ["full", "reduced"] as const)
    test(`the exterior is laid out at ${lod} detail`, () => {
      layouts[lod]();
    });
}
