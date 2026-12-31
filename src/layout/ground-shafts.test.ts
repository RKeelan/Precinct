import { describe, expect, test } from "bun:test";
import type { Shaft, SurfaceKind } from "../format/building.ts";
import type { Layout, LayoutPiece, Look, Vec3 } from "../look.ts";
import { fileWith } from "../walls/test-walls.ts";
import { buildLayout } from "./build.ts";
import { shellGaps, trianglesOf } from "./test-closure.ts";
import { resolve } from "./test-order.ts";
import { layOut } from "./test-wall-faces.ts";

/** A look with no kinds, so that every placement is made by its fallback. */
const bare: Look = {
  interface: 1,
  name: "Bare",
  materials: { masonry: { colour: [0.5, 0.5, 0.5] } },
  kinds: {},
};

/** A hall at ground level over a cellar, with a slab 0.3 metres thick between them. */
function overCellar(shafts: Record<string, Shaft>, surface?: SurfaceKind) {
  const outline = { rect: [0, 0, 10, 6] as [number, number, number, number] };
  const file = fileWith({
    levels: { cellar: -3, ground: 0 },
    spaces: {
      cellar: {
        level: "cellar",
        outline,
        ceiling: { kind: "flat", top: -0.3 },
      },
      hall: {
        level: "ground",
        outline,
        ceiling: { kind: "flat", top: 2.8 },
        ...(surface !== undefined && { surface }),
      },
    },
    roofs: { roof: { kind: "flat", over: "hall", eaves: 3 } },
    shafts,
  });
  return resolve(file).building;
}

/** The area of the triangles of the matching pieces whose corners all pass `within`. */
function areaOf(
  layout: Layout,
  matches: (piece: LayoutPiece) => boolean,
  within: (corner: Vec3) => boolean = () => true,
): number {
  let area = 0;
  for (const { corners } of trianglesOf(
    layout.buffers,
    layout.pieces.filter(matches),
  )) {
    if (!corners.every(within)) continue;
    const [a, b, c] = corners;
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
    area +=
      Math.hypot(
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0],
      ) / 2;
  }
  return area;
}

/** The area of floor and ground at height 0. */
const atGround = (layout: Layout) =>
  areaOf(
    layout,
    (p) => p.part === "ground" || p.part === "floor",
    (corner) => Math.abs(corner[2]) < 1e-5,
  );

describe("a shaft up from a cellar", () => {
  test.each([
    ["ends at a floor that the ground carries", "ground", undefined],
    ["passes through a floor that the ground carries", 0.5, undefined],
    ["ends at a floor with a surface of its own", "ground", "stone"],
  ] as const)("cuts the floor once where it %s", (_, to, surface) => {
    const well: Shaft = {
      outline: { rect: [3, 2, 4, 1] },
      from: "cellar",
      to,
    };
    const layout = layOut(overCellar({ well }, surface), "full");
    const whole = layOut(overCellar({}, surface), "full");
    expect(atGround(whole) - atGround(layout)).toBeCloseTo(4, 3);
    const cut = areaOf(layout, (p) => p.feature === "well" && p.part === "cut");
    expect(cut).toBeCloseTo(0.3 * 2 * (4 + 1), 4);
    expect(shellGaps(buildLayout(layout, bare))).toEqual([]);
  });
});

test("a shaft from the solid ground up to ground level is not built", () => {
  const { building } = resolve(
    fileWith({
      spaces: {
        hall: {
          level: "ground",
          outline: { rect: [0, 0, 10, 6] },
          ceiling: { kind: "flat", top: 2.8 },
        },
      },
      roofs: { roof: { kind: "flat", over: "hall", eaves: 3 } },
      shafts: {
        pit: { outline: { rect: [3, 2, 1, 1] }, from: -2, to: "ground" },
      },
    }),
  );
  expect(() => layOut(building, "full")).toThrow(
    "pit: a shaft through the solid ground",
  );
});
