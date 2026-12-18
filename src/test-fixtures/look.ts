import type { Look } from "../look.ts";
import plain from "../looks/plain/index.ts";

export default {
  ...plain,
  name: "Test look",
  materials: {
    ...plain.materials,
    masonry: {
      colour: [0.25, 0.5, 0.75],
      texture: {
        metres: 1,
        size: 128,
        draw: (size) => new Uint8ClampedArray(size * size * 4).fill(255),
      },
    },
  },
  kinds: { ...plain.kinds, opening: {} },
} satisfies Look;
