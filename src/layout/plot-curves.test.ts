import { describe, expect, test } from "bun:test";
import type { BuildingFile } from "../format/building.ts";
import { parseBuilding } from "../format/parse.ts";
import {
  along,
  type Curve,
  curvedPlot,
  type Features,
  shapes,
  strip,
} from "../landmark/test-curved-plots.ts";
import type { Arc } from "../model/edges.ts";
import { type Frame, outlineToPlot, pointOut } from "../model/frames.ts";
import { resolve } from "../model/resolve.ts";
import type { Id } from "../model/types.ts";
import { polar } from "../model/vector.ts";
import { contextOf } from "./context.ts";
import { type Detail, pathPoints, stepOf } from "./facet.ts";
import { exteriorLayout } from "./index.ts";

function modelOf(file: BuildingFile) {
  const parsed = parseBuilding(file);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.findings));
  return resolve(parsed.file).building;
}

describe("a curve is divided finely where its chord would cross", () => {
  // The chord of a reduced curve this long lies 0.9 m from its arc, away from the centre.
  const edge: Curve = { centre: [0, 60], radius: 48, from: -78, to: -102 };
  const detailOf = (features: Features, change = (_: BuildingFile) => {}) => {
    const { file } = curvedPlot(
      [[-10, 0], [10, 0], ...along(edge)],
      structuredClone(features),
    );
    change(file);
    return contextOf(modelOf(file), "reduced", true).lod;
  };
  // What stands beside the edge is near the middle of a step, where a chord is deepest.
  const middle: [number, number] = [-79.5, -82];
  const step = Math.floor((-80 * Math.PI) / 180 / stepOf("reduced"));
  /** Whether a circle some way inside the plot's edge is fine there. */
  const isFine = ({ isFine }: Detail, inset: number) => {
    const circle: Arc = {
      shape: "arc",
      start: [0, 0],
      end: [0, 0],
      centre: edge.centre,
      radius: edge.radius + inset,
      startAngle: 0,
      sweep: 2 * Math.PI,
      length: 0,
    };
    return isFine?.(circle, step);
  };
  // Within the plot by less than a chord's depth, so that what has this face is fine itself.
  const face = 0.7;
  const room: Features["rooms"] = {
    lodge: {
      outline: [
        [6.4, 7],
        [9.6, 7],
        [9.6, 12.05],
        [6.4, 12.05],
      ],
      door: 0,
    },
  };

  const beside: Record<string, () => Detail> = {
    "a wall": () =>
      detailOf({
        walls: {
          precinct: {
            path: along(edge, face - 0.2, { from: -79.5, to: -82 }),
            thickness: 0.4,
            top: 2,
          },
        },
      }),
    "a mass": () =>
      detailOf({
        masses: {
          bastion: {
            outline: { points: strip(edge, [face, 3], middle) },
            top: 2,
          },
        },
      }),
    "a space": () =>
      detailOf({
        yards: { yard: { points: strip(edge, [face, 3], middle) } },
      }),
    "a floor area": () =>
      detailOf({ yards: { yard: { rect: [6.4, 8, 3.2, 4.2] } } }, (file) => {
        const yard = file.plot.spaces?.yard;
        if (yard === undefined) throw new Error("The plot has no yard");
        yard.areas = {
          border: {
            outline: { points: strip(edge, [face, 2], middle) },
            rise: 0.15,
          },
        };
      }),
    "a roof": () =>
      detailOf({ rooms: room }, (file) => {
        const roofs = file.buildings?.lodge?.roofs;
        if (roofs === undefined) throw new Error("The lodge has no roof");
        roofs["lodge-roof"] = {
          kind: "flat",
          outline: { points: strip(edge, [face, 3], middle) },
          eaves: 3.4,
        };
      }),
  };

  test("the plot's edge", () => {
    const plain = detailOf({});
    expect(isFine(plain, 0.8)).toBe(true);
    expect(isFine(plain, 1.3)).toBe(false);
  });

  for (const [what, detail] of Object.entries(beside))
    test(`${what} that is itself divided finely`, () => {
      const lod = detail();
      expect(isFine(lod, face)).toBe(true);
      expect(isFine(lod, 1.3)).toBe(true);
      // Its other side is clear of the edge, and 2 m further in there is nothing to cross.
      expect(isFine(lod, 5)).toBe(false);
    });

  test("the roof and the rest of a building with straight walls leave a curve coarse", () => {
    expect(isFine(detailOf({ rooms: room }), 1.3)).toBe(false);
    expect(
      isFine(detailOf({ yards: { yard: { rect: [6.4, 8, 3.2, 4.2] } } }), 1.3),
    ).toBe(false);
  });
});

test("the facets of a wall keep its measure where only its faces are divided finely", () => {
  const { curve, outline } = shapes["one side that bulges out"] as {
    curve: Curve;
    outline: ReturnType<typeof along>;
  };
  const { file } = curvedPlot(outline, {
    walls: {
      precinct: { path: along(curve, 0.25), thickness: 0.5, top: 2.4 },
    },
  });
  for (const lod of ["full", "reduced"] as const) {
    const { layout } = exteriorLayout(modelOf(file), lod);
    const scales = layout.wallFaces
      .map(({ face }) => face)
      .filter(({ feature }) => feature === "precinct")
      .map(({ run }) => run.scale);
    expect(scales.length).toBeGreaterThan(20);
    // The centreline is a little longer than the inner face and shorter than the outer one.
    expect(Math.min(...scales)).toBeGreaterThan(0.95);
    expect(Math.max(...scales)).toBeLessThan(1.05);
  }
});

test("a path of a building that is moved and turned has the points of the plot's curve", () => {
  const { curve, outline } = shapes["one side that bulges in"] as {
    curve: Curve;
    outline: ReturnType<typeof along>;
  };
  const place = { rotation: 31, offset: [40, -25] as [number, number] };
  const { file } = curvedPlot(
    outline,
    {
      rooms: {
        lodge: { outline: strip(curve, [0.2, 4], [-60, -120]), door: 2 },
      },
    },
    place,
  );
  const model = modelOf(file);
  const { frame } = model.buildings.get("lodge" as Id) as { frame: Frame };
  expect(frame.origin).not.toEqual([0, 0]);
  const [arc] = curvedArc(curve);
  const paths = { edges: [arc] };
  const whole = outlineToPlot(frame, paths).edges;
  for (const lod of [
    contextOf(model, "reduced", true).lod,
    { level: "full" },
    { level: "reduced" },
  ] as Detail[]) {
    const own = pathPoints(frame, paths.edges, lod).map((p) =>
      pointOut(frame, p),
    );
    const plots = pathPoints(model.plot.frame, whole, lod);
    expect(own).toHaveLength(plots.length);
    own.forEach(([x, y], i) => {
      expect(x).toBeCloseTo(plots[i]?.[0] as number, 9);
      expect(y).toBeCloseTo(plots[i]?.[1] as number, 9);
    });
  }
});

/** The arc 0.6 m within the plot along a curve. */
function curvedArc({ centre, radius, from, to }: Curve): [Arc] {
  const [a, b] = [from, to].map((degrees) => (degrees * Math.PI) / 180) as [
    number,
    number,
  ];
  const r = radius - Math.sign(to - from) * 0.6;
  const at = (angle: number): [number, number] => {
    const [x, y] = polar(angle);
    return [centre[0] + x * r, centre[1] + y * r];
  };
  return [
    {
      shape: "arc",
      start: at(a),
      end: at(b),
      centre,
      radius: r,
      startAngle: a,
      sweep: b - a,
      length: r * Math.abs(b - a),
    },
  ];
}
