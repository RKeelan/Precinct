import { copyPlacement } from "./placement.ts";
/** The plain look's support kinds: prisms and boxes, with profiles for corbels and buttresses. */

import type { Kind, SupportPlacement, Vec2 } from "../../look.ts";
import type { SupportBaseKind } from "../../format/building.ts";
import {
  box,
  into,
  material,
  prism,
  regular,
  type Sink,
  size,
} from "./geometry.ts";

/**
 * A profile in y and z, against a wall at y = 0, extruded along x across the support's `width`.
 * The side against the wall and the side on the foot are left out.
 */
function attached(sink: Sink, p: SupportPlacement, profile: Vec2[]): void {
  const width = size(p, "width");
  prism(sink, profile, (q, x) => [x, q[0], q[1]], -width / 2, width / 2, {
    side: (a, b) => (a[0] === 0 && b[0] === 0) || (a[1] === 0 && b[1] === 0),
  });
}

/** Makes a support in dressed stone. Its foot, and its side against a wall, are left out. */
function support(
  make: (
    p: SupportPlacement,
    sink: Sink,
    sides: number,
    panel: boolean,
  ) => void,
): Kind<SupportPlacement> {
  return {
    make(input, context, buffers) {
      const p = copyPlacement(input);
      make(
        p,
        into(material(buffers, "dressed-stone")),
        context.lod === "full"
          ? 16
          : context.exterior && p.kind === "column"
            ? 4
            : 6,
        context.lod === "reduced" && !!context.exterior,
      );
    },
  };
}

export const supports: Record<SupportBaseKind, Kind<SupportPlacement>> = {
  column: support((p, sink, sides) => {
    const circle = regular(size(p, "diameter") / 2, sides);
    prism(sink, circle, (q, z) => [q[0], q[1], z], 0, size(p, "height"), {
      start: true,
    });
  }),
  pier: support((p, sink) => {
    const w = size(p, "width") / 2;
    const d = size(p, "depth") / 2;
    box(sink, [-w, -d, 0], [w, d, size(p, "height")], ["-z"]);
  }),
  pilaster: support((p, sink, _sides, panel) => {
    const w = size(p, "width") / 2;
    const depth = size(p, "projection");
    box(
      sink,
      [-w, panel ? -Math.min(depth, 0.025) : -depth, 0],
      [w, 0, size(p, "height")],
      panel ? ["-z", "+y", "-x", "+x", "+z"] : ["-z", "+y"],
    );
  }),
  corbel: support((p, sink) => {
    const height = size(p, "height");
    attached(sink, p, [
      [0, 0],
      [0, height],
      [-size(p, "projection"), height],
    ]);
  }),
  buttress: support((p, sink, sides) => {
    const height = size(p, "height");
    const projection = size(p, "projection");
    if (sides === 6) {
      attached(sink, p, [
        [0, 0],
        [0, height],
        [-projection, 0],
      ]);
      return;
    }
    const weathering = Math.min(projection, height / 3);
    attached(sink, p, [
      [0, 0],
      [0, height],
      [-projection, height - weathering],
      [-projection, 0],
    ]);
  }),
  "flying-buttress": support((p, sink) => {
    const height = size(p, "height");
    const span = size(p, "span");
    const depth = Math.min(0.5, height / 3);
    attached(sink, p, [
      [-span, 0],
      [0, height - depth],
      [0, height],
      [-span, depth],
    ]);
  }),
};
