import { describe, expect, setDefaultTimeout, test } from "bun:test";
import plain from "../looks/plain/index.ts";
import { build } from "./build.ts";
import { buildExteriors } from "./exterior.ts";
import {
  massed,
  type Rect,
  roofs,
  testMassesBeneath,
} from "./test-mass-sides.ts";
import { faultyMasses, modelOf } from "./test-outdoor.ts";
import { onPlot, range } from "./test-ranges.ts";

// Building both drawings and following the sightlines can take several seconds on a busy machine.
setDefaultTimeout(60_000);

describe("masses that end partway along walls that rise to the roof are closed", () => {
  testMassesBeneath("a roof with gables", "a roof of one slope", "a flat roof");

  test("where a side crosses the face of a wall at a shallow angle", () => {
    // The east side crosses the partition's east face, 7.2 m along, over about 2.5 m.
    const file = massed(
      roofs["a roof with gables"],
      { kind: "flat", top: 3 },
      4.7,
      0,
    );
    const skewed = {
      points: [
        [6.4, 1],
        [7.17, 1],
        [7.23, 5.6],
        [6.4, 5.6],
      ],
    };
    const { masses } = file.buildings.range;
    const model = modelOf({
      ...file,
      buildings: {
        ...file.buildings,
        range: {
          ...file.buildings.range,
          masses: { skewed: { ...masses["partition-low"], outline: skewed } },
        },
      },
    });
    expect(faultyMasses(build(model, plain, "full"), model)).toEqual([]);
  });

  test("beside a wall with a sloping foot", () => {
    const { store } = range().buildings.range.spaces;
    const mass = (rect: Rect, top: number) => ({
      outline: { rect },
      bottom: 0,
      top,
      construction: "masonry",
    });
    const model = modelOf(
      onPlot({
        ...range().buildings.range,
        origin: [16, 14],
        spaces: { store },
        openings: {},
        // The foot of the wall passes through the sides of one mass and the top of the other.
        walls: {
          fence: {
            path: [
              [1, -4],
              [9, -4],
            ],
            construction: "masonry",
            thickness: 0.4,
            base: [0, 1.6],
            top: 3,
          },
        },
        masses: {
          side: mass([4, -4.6, 1.5, 0.5], 2),
          top: mass([5.5, -4.3, 2, 0.8], 1.1),
        },
        roofs: {
          roof: { kind: "flat", outline: store.outline, eaves: 3.3 },
        },
      }),
    );
    expect(faultyMasses(build(model, plain, "full"), model)).toEqual([]);
    const { near, mid } = buildExteriors(model, plain);
    for (const drawing of [near, mid])
      expect(faultyMasses(drawing, model, true)).toEqual([]);
  });
});
