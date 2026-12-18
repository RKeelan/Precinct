import {
  clearFloor,
  floorArea,
  floorCentre,
  type FloorRegion,
  layOut,
  model as m,
} from "precinct";
import type { SpaceLabel } from "./report.ts";
import { ownerOf } from "./subjects.ts";

/** Lays out the model and gathers interior points on its finished floors. */
export function layoutWithLabels(model: m.BuildingModel) {
  type Anchor = SpaceLabel["anchors"][number] & { unobstructed: boolean };
  const bySpace = new Map<string, Anchor[]>();
  const sizes = new Map<string, number>();
  const regions: FloorRegion[] = [];
  const layout = layOut(model, "full", (region) => regions.push(region));
  for (const region of regions) {
    const { space, height, onGround, feature } = region;
    sizes.set(space, (sizes.get(space) ?? 0) + floorArea(region));
    const clear = clearFloor(region, height, layout.placements);
    const available = clear
      .map(floorCentre)
      .sort((a, b) => b.clearance - a.clearance)[0];
    const unobstructed =
      available !== undefined &&
      (available.clearance >= 0.15 || clear[0] === region);
    const { point, clearance } = unobstructed ? available : floorCentre(region);
    if (clearance <= 0) continue;
    const patches = bySpace.get(space) ?? [];
    patches.push({
      at: [...point, height],
      onGround,
      clearance,
      feature,
      unobstructed,
    });
    bySpace.set(space, patches);
  }
  const labels = m.allHolders(model).flatMap((holder) =>
    [...holder.spaces.values()].flatMap((space): SpaceLabel[] => {
      const anchors = bySpace.get(space.id);
      const levelHolder = m.holderById(model, space.levelHolder);
      const level = levelHolder?.levels.get(space.level);
      if (
        anchors === undefined ||
        levelHolder === undefined ||
        level === undefined
      )
        return [];
      return [
        {
          id: space.id,
          text: space.name ?? space.id,
          owner: ownerOf(model, space.id),
          level: m.heightToPlot(levelHolder, level.height),
          area: sizes.get(space.id) ?? 0,
          anchors: anchors
            .sort(
              (a, b) =>
                Number(b.unobstructed) - Number(a.unobstructed) ||
                b.clearance - a.clearance,
            )
            .map(({ at, onGround, feature, clearance }) => ({
              at,
              onGround,
              feature,
              clearance,
            })),
        },
      ];
    }),
  );
  return { layout, labels };
}
