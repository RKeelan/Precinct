import { describe, expect, setDefaultTimeout, test } from "bun:test";
import plain from "../looks/plain/index.ts";
import { cross, sub } from "../mesh/vec3.ts";
import { build, buildLayout } from "./build.ts";
import { buildExteriors } from "./exterior.ts";
import { layOut } from "./index.ts";
import { openEdges, shellGaps, trianglesOf } from "./test-closure.ts";
import {
  massed,
  type Rect,
  roofs,
  testMassesBeneath,
} from "./test-mass-sides.ts";
import { checkRoofMasonry } from "./test-masonry.ts";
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
    checkJoint(file);
  }

  function checkJoint(file: ReturnType<typeof massed>) {
    const model = modelOf(file);
    const layout = layOut(model, "full");
    const full = buildLayout(layout, plain);
    expect(missingUndersides(full, model)).toEqual([]);
    expect(buriedFaces(full, model)).toEqual([]);
    expect(
      overlappingFaces(full).filter(({ parts }) =>
        parts.every((part) => part.startsWith("mass/") || part === "roof/roof"),
      ),
    ).toEqual([]);
    expect(checkRoofMasonry(model, layout, []).length).toBeGreaterThan(0);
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

  test("the aprons meet across a narrow gap between a pier and a cap", () => {
    checkPier("a flat roof", 4.1, 1, 0, 3.74);
  });

  test("the cap's upstand does not duplicate the face of a pier 5 mm wider", () => {
    checkPier("a flat roof", 2, 2.005, 0, 6);
  });

  test("a bend along a ridge has a single upstand", () => {
    const file = massed(roofs["a roof with gables"], "roof", 7, 0);
    // The north face is 5 mm from the ridge at y = 3.
    file.buildings.range.masses = {
      pier: {
        outline: { rect: [2, 1.995, 2, 1] },
        bottom: 0,
        top: 7,
        construction: "masonry",
        mode: "additive",
      },
    };
    checkJoint(file);
  });

  test("a sloping bend meets the top of a short pier without duplicating the upstand", () => {
    const steep = { kind: "pitched", slopes: [50, null, null, null] };
    const file = massed(steep, "roof", 7, 0);
    const block = {
      outline: { rect: [2, 1, 2, 4] as Rect },
      bottom: 0,
      construction: "masonry",
    };
    file.buildings.range.masses = {
      low: { ...block, top: 7.5, mode: "additive" },
      tall: { ...block, top: 11, mode: "subtractive" },
    };
    checkJoint(file);
  });

  test("the full height of the flashing shows above a shorter pier", () => {
    const file = massed(roofs["a flat roof"], "roof", 6, 0);
    const block = {
      outline: { rect: [2, 1, 2, 1] as Rect },
      bottom: 0,
      construction: "masonry",
    };
    file.buildings.range.masses = {
      low: { ...block, top: 3.76, mode: "additive" },
      tall: { ...block, top: 6, mode: "subtractive" },
    };
    const model = modelOf(file);
    const full = build(model, plain, "full");
    let apron = 0;
    let upstand = 0;
    for (const {
      piece,
      corners: [a, b, c],
    } of trianglesOf(full.buffers, full.pieces)) {
      if (
        piece.feature !== "roof" ||
        piece.material !== "lead" ||
        Math.min(a[2], b[2], c[2]) < 3.6 + 0.08 + 0.005 - 1e-5
      )
        continue;
      const normal = cross(sub(b, a), sub(c, a));
      if (Math.abs(normal[2]) < 1e-8) upstand += Math.hypot(...normal) / 2;
      else apron += Math.abs(normal[2]) / 2;
    }
    // Six metres of joint, with the bend 5 mm from the masonry.
    expect(apron).toBeCloseTo(6 * (0.15 - 0.005), 4);
    expect(upstand).toBeCloseTo(6 * 0.15, 4);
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

describe("a lower roof and its masonry against a wall corner", () => {
  const { store } = range().buildings.range.spaces;
  const model = modelOf(
    onPlot({
      ...range().buildings.range,
      spaces: { store },
      openings: {},
      masses: {
        block: {
          outline: { rect: [-3, 0, 3, 6.2] },
          bottom: 0,
          top: 2.5,
          construction: "masonry",
        },
      },
      roofs: {
        low: { kind: "flat", over: "block", eaves: 2.5 },
        high: { kind: "flat", over: "store", eaves: 3.5 },
      },
    }),
  );
  const full = build(model, plain, "full");

  test("the top of the mass stops at the corner", () => {
    expect(shellGaps(full, 1e-4, ({ part }) => part === "mass")).toEqual([]);
  });

  test("the covering clears the corner and covers the exposed masonry", () => {
    expect(overlappingFaces(full)).toEqual([]);
    let area = 0;
    for (const {
      piece,
      corners: [a, b, c],
    } of trianglesOf(full.buffers, full.pieces)) {
      if (piece.feature === "low")
        area += Math.max(0, cross(sub(b, a), sub(c, a))[2]) / 2;
    }
    // The 0.4 m wall covers 0.2 m of the block, right to the end of the return.
    expect(area).toBeCloseTo(2.8 * 6.2, 4);
  });
});

describe("a mass across the end of a partition at the eaves", () => {
  for (const roof of ["a cone", "a dome"] as const) {
    test(`the wall tops meet the masonry under ${roof}`, () => {
      const file = massed(roofs[roof], "roof", 6, 27);
      // The curved wall ends at the eaves. The partition continues up to the roof.
      file.buildings.range.masses = {
        block: {
          outline: { rect: [3, 6.8, 1.5, 1.4] },
          bottom: 0,
          top: 4.2,
          mode: "subtractive",
          construction: "masonry",
        },
      };
      const full = build(modelOf(file), plain, "full");
      expect(
        openEdges(
          trianglesOf(full.buffers, full.pieces),
          1e-4,
          ({ part }) => part === "mass" || part === "wall",
        ),
      ).toEqual([]);
    });
  }
});

describe("a mass crossing a sloping wall", () => {
  for (const roof of ["a cone", "a dome"] as const) {
    test(`the partition meets the mass under ${roof}`, () => {
      const file = massed(roofs[roof], "roof", 6, 0);
      file.buildings.range.masses = {
        block: {
          outline: { rect: [3, 1, 2, 2] },
          bottom: 0,
          top: 4.7,
          mode: "subtractive",
          construction: "masonry",
        },
      };
      const full = build(modelOf(file), plain, "full");
      expect(
        openEdges(
          trianglesOf(full.buffers, full.pieces),
          1e-4,
          (edge) => edge.part === "mass",
        ),
      ).toEqual([]);
    });
  }

  function crossing(
    fence: object,
    block: object,
    adjoining: object = {},
    rooms: object = {},
  ) {
    const { store } = range().buildings.range.spaces;
    const model = modelOf(
      onPlot({
        ...range().buildings.range,
        origin: [16, 14],
        spaces: { store: { ...store, edges: ["open", null, null, null] } },
        openings: {},
        walls: {
          fence: { construction: "masonry", thickness: 0.4, ...fence },
          ...adjoining,
        },
        masses: {
          block: { construction: "masonry", mode: "subtractive", ...block },
        },
        roofs: { roof: { kind: "flat", outline: store.outline, eaves: 3.3 } },
        ...rooms,
      }),
    );
    return build(model, plain, "full");
  }

  function exposedArea(full: ReturnType<typeof crossing>) {
    let area = 0;
    for (const {
      piece,
      corners: [a, b, c],
    } of trianglesOf(full.buffers, full.pieces)) {
      if (piece.feature !== "fence") continue;
      const [x, y, z] = cross(sub(b, a), sub(c, a));
      if (Math.hypot(x, y) > 1e-6) area += Math.abs(z) / 2;
    }
    return area;
  }

  function checkClosed(full: ReturnType<typeof crossing>) {
    expect(
      openEdges(
        trianglesOf(full.buffers, full.pieces),
        1e-4,
        ({ feature }) => feature === "fence" || feature === "block",
      ),
    ).toEqual([]);
  }

  for (const [end, bottom, top] of [
    ["top", 0, 3],
    ["top", 3, 4.5],
    ["foot", 0, 1.5],
    ["foot", 1.5, 4.5],
  ] as const) {
    test(`the sloping ${end} meets a mass from ${bottom} to ${top} m`, () => {
      const full = crossing(
        {
          path: [
            [1, -4],
            [9, -4],
          ],
          base: end === "foot" ? [2.5, 0.5] : 0,
          top: end === "foot" ? 4 : [2, 4],
        },
        { outline: { rect: [3, -4.6, 4, 1.2] }, bottom, top },
      );
      checkClosed(full);
      // The block hides 2 m of the 8 m slope. Measure its exposed area in plan.
      expect(exposedArea(full)).toBeCloseTo(6 * 0.4, 4);
    });
  }

  test("a room cuts the mass along part of the wall's width", () => {
    const full = crossing(
      {
        path: [
          [1, -0.1],
          [4, -0.1],
        ],
        base: 0,
        top: [1, 2],
      },
      { outline: { rect: [1.5, -0.6, 2, 1.2] }, bottom: 0, top: 2.5 },
    );
    checkClosed(full);
    expect(exposedArea(full)).toBeCloseTo(3 * 0.4 - 2 * 0.3, 4);
  });

  test("the slope enters masonry at the ceiling of a room cut from it", () => {
    const full = crossing(
      {
        path: [
          [1, 3],
          [4, 3],
        ],
        base: 0,
        top: [2, 4],
      },
      { outline: { rect: [1.5, 2.4, 2, 1.2] }, bottom: 0, top: 5 },
    );
    expect(exposedArea(full)).toBeCloseTo(2 * 0.4, 4);
  });

  test("an upper floor limits which roof cuts the mass", () => {
    const { store } = range().buildings.range.spaces;
    const full = crossing(
      {
        path: [
          [1, 2.9],
          [4, 2.9],
        ],
        base: 0,
        top: [2.4, 2.8],
      },
      { outline: { rect: [1.5, 2.4, 2, 1.2] }, bottom: 0, top: 3.1 },
      {},
      {
        spaces: {
          store: { ...store, ceiling: "roof" },
          loft: {
            level: "upper",
            outline: { rect: [0.5, 0.5, 4, 2.5] },
            edges: ["open", "open", "open", "open"],
            ceiling: "roof",
          },
        },
        roofs: {
          low: { kind: "flat", outline: store.outline, eaves: 2 },
          high: { kind: "flat", outline: store.outline, eaves: 4.2 },
        },
      },
    );
    expect(exposedArea(full)).toBeCloseTo(3 * 0.4 - 2 * 0.3, 4);
  });

  function mitre(bottom: number, top: number) {
    return crossing(
      {
        path: [
          [1, -4],
          [9, -4],
        ],
        base: [2, 4],
        top: 5,
      },
      { outline: { rect: [0.5, -4.6, 2, 1.2] }, bottom, top },
      {
        neighbour: {
          path: [
            [1, -4],
            [-1, -1],
          ],
          construction: "masonry",
          thickness: 0.1,
          base: bottom,
          top: 5,
        },
      },
    );
  }

  test("the mitre beyond the sloping foot rests on the mass", () => {
    checkClosed(mitre(0, 2));
  });

  test("a mitre and a mass with the same foot have one underside", () => {
    expect(
      overlappingFaces(mitre(2, 3)).filter(
        ({ parts }) =>
          parts.includes("mass/block") && parts.includes("wall/fence"),
      ),
    ).toEqual([]);
  });

  test("where the wall levels off at the top of the mass, the top is drawn once", () => {
    const { store } = range().buildings.range.spaces;
    const outline = { rect: [0, -6, 10, 4] };
    const full = crossing(
      {
        path: [
          [1, -4],
          [9, -4],
        ],
        base: 0,
      },
      { outline: { rect: [3, -4.6, 4, 1.2] }, bottom: 0, top: 3.1 },
      {},
      {
        roofs: {
          roof: { kind: "flat", outline: store.outline, eaves: 3.3 },
          pitched: {
            kind: "pitched",
            outline,
            eaves: 1,
            slopes: [null, null, null, 21],
          },
          flat: { kind: "flat", outline, eaves: 3.1 },
        },
      },
    );
    checkClosed(full);
    expect(
      overlappingFaces(full).filter(
        ({ parts }) =>
          parts.includes("mass/block") && parts.includes("wall/fence"),
      ),
    ).toEqual([]);
  });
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
