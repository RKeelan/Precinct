import { describe, setDefaultTimeout } from "bun:test";
import { massed, roofs, testMasses } from "./test-mass-sides.ts";
import { onPlot, range } from "./test-ranges.ts";

// Building both drawings of a dome can take several seconds on a busy machine.
setDefaultTimeout(60_000);

describe("masses that end partway along walls that rise to a dome are closed", () => {
  // A dome has many facets, so each building has one mass, which keeps the tests short.
  const flat = { kind: "flat", top: 3 };
  describe.each([
    ["through the round wall", "wall-through", "roof"],
    ["against the partition, over a flat ceiling", "partition-low", flat],
    ["through the partition", "partition-through", "roof"],
  ])("%s", (_, id, ceiling) => {
    const { range: building } = massed(
      roofs["a dome"],
      ceiling,
      4.7,
      27,
    ).buildings;
    const mass = building.masses[id];
    testMasses(onPlot({ ...building, masses: { [id]: mass } }));
  });

  describe("where two outlines cross the side of the mass a hair apart", () => {
    // The round wall and the partition meet along a slanting line, which crosses the side of the
    // mass. Their outlines put one end of it 0.00000004 m apart.
    const half = (from: number, to: number) => ({
      level: "ground",
      outline: {
        points: [
          [3, from, 3],
          [3, to],
        ],
      },
      ceiling: "roof",
    });
    testMasses(
      onPlot({
        ...range().buildings.range,
        origin: [16, 14],
        rotation: 90,
        spaces: { hall: half(6, 0), store: half(0, 6) },
        openings: {},
        masses: {
          mass: {
            outline: {
              points: [
                [1.23, 0.154],
                [2.91, 0.154],
                [2.91, 0.776],
                [1.23, 0.776],
              ],
            },
            bottom: 0,
            top: 4.7,
            construction: "masonry",
          },
        },
        roofs: {
          roof: {
            kind: "dome",
            outline: { circle: [3, 3, 3] },
            eaves: 3.6,
            rise: 2,
          },
        },
      }),
    );
  });
});
