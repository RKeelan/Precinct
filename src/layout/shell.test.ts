import { expect, test } from "bun:test";
import type { Vec3 } from "../look.ts";
import { checkMesh } from "../mesh/data.ts";
import { Shell } from "./shell.ts";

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
