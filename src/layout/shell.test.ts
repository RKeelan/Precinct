import { expect, test } from "bun:test";
import type { Vec3 } from "../look.ts";
import { checkMesh } from "../mesh/data.ts";
import { Shell } from "./shell.ts";
import { openEdges, trianglesOf } from "./test-closure.ts";

test("leaves out triangles that single precision flattens or turns over", () => {
  // The step between neighbouring numbers in single precision from 16 to 32.
  const step = 2 ** -19;
  /** A triangle 2 m tall, with its corners the given numbers of steps along from 16. */
  const tall = (foot: number, middle: number, head: number) =>
    [
      [16 + foot * step, 0, 0],
      [16 + middle * step, 0, 1],
      [16 + head * step, 0, 2],
    ] as [Vec3, Vec3, Vec3];
  const shell = new Shell();
  const write = (triangle: [Vec3, Vec3, Vec3]) =>
    shell.triangles(
      { buffer: "stone", feature: "wall", part: "wall", side: "outside" },
      [triangle],
      [0, -1, 0],
      ([x, , z]) => [x, z],
    );
  write(tall(0, 1e6, 0));
  write(tall(0.4, 0.45, 0.4));
  write(tall(0.6, 1.2, 1.6));
  const { stone } = shell.finish().buffers;
  if (stone === undefined) throw new Error("the shell has no faces");
  expect(stone.indices).toHaveLength(3);
  expect(checkMesh(stone)).toEqual([]);
});

type Triangle = [Vec3, Vec3, Vec3];

function dividedReveal(reveal: Triangle, ...walls: Triangle[]) {
  const shell = new Shell();
  shell.shareRevealEdges("door");
  for (const [part, triangles] of [
    ["reveal", [reveal]],
    ["wall", walls],
  ] as const)
    shell.triangles(
      { buffer: "stone", feature: "door", part, side: "outside" },
      triangles,
      [0, -1, 0],
      ([x, , z]) => [x, z],
    );
  const { buffers, pieces } = shell.finish();
  expect(Object.values(buffers).flatMap(checkMesh)).toEqual([]);
  return trianglesOf(buffers, pieces);
}

function divideFoot(left: number, right: number) {
  return dividedReveal(
    [
      [40, 0, 0],
      [41, 0, 0],
      [40, 0, 1],
    ],
    [
      [left, 0, 0],
      [40.5, 0, -1],
      [right, 0, 0],
    ],
  ).filter(({ piece }) => piece.part === "reveal");
}

test("a split that rounds onto either end leaves the reveal whole", () => {
  // Farther from the end than the seam tolerance, but less than half a float32 step.
  expect(divideFoot(40.0000012, 41)).toHaveLength(1);
  expect(divideFoot(40, 40.9999988)).toHaveLength(1);
});

test("a valid split survives a rejected split on the same edge", () => {
  expect(divideFoot(40.0000012, 40.5)).toHaveLength(2);
  expect(divideFoot(40.5, 40.9999988)).toHaveLength(2);
});

test("a split that would reverse one triangle in single precision leaves the reveal whole", () => {
  // In steps of single precision, the midpoint rounds to 1 and the opposite corner to 4.
  const point = (steps: number, z: number): Vec3 => [
    128 + steps * 2 ** -16,
    0,
    z,
  ];
  expect(
    dividedReveal(
      [point(0, 0), point(2.9, 2), point(3.6, 3)],
      [point(1.45, 1), [129, 0, 1], point(2.9, 2)],
    ).filter(({ piece }) => piece.part === "reveal"),
  ).toHaveLength(1);
});

test("a split on a second edge keeps both seams closed after rounding", () => {
  const point = (steps: number, z: number): Vec3 => [
    4096 + steps * 2 ** -11,
    0,
    z,
  ];
  const a = point(0, 0);
  const b = point(2.9, 2);
  const c = point(3.6, 3);
  // Splitting AB at P alone turns APC over. Splitting AC at Q divides it into two sound triangles.
  const p = point(1.45, 1);
  const q = point(0.48, 0.4);
  const right: Vec3 = [4097, 0, 1];
  const left: Vec3 = [4095, 0, 1];
  const triangles = dividedReveal(
    [a, b, c],
    [a, p, right],
    [p, b, right],
    [a, q, left],
    [q, c, left],
  );
  // Only BC has no wall beside it.
  expect(
    openEdges(
      triangles,
      1e-4,
      (edge) => edge.part === "reveal" && !(edge.a[2] === 2 && edge.b[2] === 3),
    ),
  ).toEqual([]);
});
