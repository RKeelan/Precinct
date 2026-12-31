import { describe, expect, setDefaultTimeout, test } from "bun:test";
import plain from "../looks/plain/index.ts";
import { build } from "./build.ts";
import { buildExteriors } from "./exterior.ts";
import { openEdges, trianglesOf } from "./test-closure.ts";
import {
  massed,
  type Rect,
  roofs,
  testMassesBeneath,
} from "./test-mass-sides.ts";
import {
  buriedFaces,
  faultyMasses,
  missingUndersides,
  modelOf,
} from "./test-outdoor.ts";
import { overlappingFaces } from "./test-overlaps.ts";
import { onPlot, range } from "./test-ranges.ts";

// Building both drawings and following the sightlines can take several seconds on a busy machine.
setDefaultTimeout(60_000);

describe("a pier beneath masonry that closes a room at the roof", () => {
  function checkPier(
    roof: keyof typeof roofs,
    x: number,
    width: number,
    bottom: number,
    top: number,
  ) {
    const file = massed(roofs[roof], "roof", 6, 0);
    file.buildings.range.masses = {
      cap: {
        outline: { rect: [2, 1, 2, 1] },
        bottom: 0,
        top: 6,
        construction: "masonry",
        mode: "subtractive",
      },
      pier: {
        outline: { rect: [x, 1, width, 1] },
        bottom,
        top,
        construction: "masonry",
        mode: "additive",
      },
    };
    const model = modelOf(file);
    const full = build(model, plain, "full");
    expect(missingUndersides(full, model)).toEqual([]);
    expect(buriedFaces(full, model)).toEqual([]);
    expect(
      overlappingFaces(full).filter(({ parts }) =>
        parts.every((part) => part.startsWith("mass/")),
      ),
    ).toEqual([]);
  }

  for (const [roof, width, top] of [
    ["a flat roof", 1.5, 6],
    ["a roof of one slope", 2, 4.6],
    ["a cone", 0.6, 6],
    ["a cone", 1.5, 6],
  ] as const) {
    test(`under ${roof}, with a pier ${width} m wide and ${top} m high`, () => {
      checkPier(roof, 2, width, 0, top);
    });
  }

  test("the foot of a pier that starts at the flat roof inside the cap is drawn once", () => {
    checkPier("a flat roof", 2, 1, 3.6, 6);
  });

  test("the foot of a pier that starts at the flat roof beside the cap is drawn once", () => {
    checkPier("a flat roof", 4.5, 1, 3.6, 6);
  });
});

describe("a narrow strip of masonry at the roof", () => {
  for (const beside of ["partition", "pier"]) {
    for (const mm of [1, 2]) {
      test(`the underside projects ${mm} mm past a ${beside}`, () => {
        const file = massed(roofs["a flat roof"], "roof", 6, 0);
        // The partition is 400 mm thick, centred on x = 7.
        const edge = beside === "partition" ? 6.8 : 4;
        const mass = (x: number, mode: string) => ({
          outline: { rect: [x, 1, 1, 1] as Rect },
          bottom: 0,
          top: 6,
          construction: "masonry",
          mode,
        });
        file.buildings.range.masses = {
          cap: mass(edge - mm / 1000, "subtractive"),
        };
        if (beside === "pier")
          file.buildings.range.masses.pier = mass(edge, "additive");
        const model = modelOf(file);
        const full = build(model, plain, "full");
        expect(
          openEdges(
            trianglesOf(full.buffers, full.pieces),
            1e-4,
            (edge) => edge.part === "mass",
          ),
        ).toEqual([]);
        expect(buriedFaces(full, model)).toEqual([]);
      });
    }
  }
});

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
