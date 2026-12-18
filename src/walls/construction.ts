import type { ConstructionBand } from "../model/types.ts";

/** The construction at a plot height, taking the upper band at a change unless asked for below. */
export function constructionAt(
  construction: string,
  bands: readonly ConstructionBand[] | undefined,
  height: number,
  below = false,
): string {
  for (const band of bands ?? []) {
    if (below ? band.from >= height - 1e-9 : band.from > height + 1e-9) break;
    construction = band.construction;
  }
  return construction;
}
