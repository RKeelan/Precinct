import { expect, test } from "bun:test";
import type { Box } from "../walls/box.ts";
import { BoxIndex } from "./box-index.ts";
import { randomOf } from "./test-coverage.ts";

test("an index finds every box that meets another, in order", () => {
  const random = randomOf(4127);
  for (let count = 0; count < 70; count++) {
    const boxOf = (): Box => {
      const [x, y] = [20 * random(), 20 * random()];
      return { min: [x, y], max: [x + 6 * random(), y + 6 * random()] };
    };
    const boxes = Array.from({ length: count }, (_, i): Box =>
      i % 9 === 4
        ? { min: [-Infinity, 3], max: [Infinity, Infinity] }
        : boxOf(),
    );
    const index = new BoxIndex(boxes);
    for (let k = 0; k < 20; k++) {
      const { min, max } = boxOf();
      const from = Math.floor(random() * (count + 1));
      const met = boxes.flatMap((box, at) =>
        at >= from &&
        [0, 1].every(
          (axis) =>
            (box.min[axis] as number) <= (max[axis] as number) + 0.005 &&
            (box.max[axis] as number) >= (min[axis] as number) - 0.005,
        )
          ? [at]
          : [],
      );
      expect([...index.meeting({ min, max }, from)]).toEqual(met);
    }
  }
});
