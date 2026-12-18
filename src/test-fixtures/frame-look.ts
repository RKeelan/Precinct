import type {
  Look,
  LookInput,
  WallDressing,
  WallFace,
  WallPanel,
} from "../look.ts";
import { rectangle } from "../layout/wall-faces.ts";

export function frame(face: LookInput<WallFace>): WallDressing {
  const { run } = face;
  const width = Math.max(...face.outline.map((p) => p[0]));
  const top = Math.max(...face.outline.map((p) => p[1]));
  const panels: WallPanel[] = [];
  const timber = {
    material: "oak",
    projection: Math.min(0.045, face.projection),
  };
  const keep = (panel: WallPanel) => {
    const [a, b, c] = panel.outline;
    if (a === undefined || b === undefined || c === undefined) return;
    if (
      face.holes.some(
        ({ profile }) =>
          Math.min(...profile.map((p) => p[0])) < b[0] &&
          Math.max(...profile.map((p) => p[0])) > a[0] &&
          Math.min(...profile.map((p) => p[1])) < c[1] &&
          Math.max(...profile.map((p) => p[1])) > a[1],
      )
    )
      return;
    panels.push(panel);
  };
  const bays = Math.max(1, Math.round(run.length / 1.4));
  for (let i = 1; i < bays; i++) {
    const x =
      (((i * run.length) / bays - run.start) * run.direction) / run.scale;
    if (x < -0.1 || x > width + 0.1) continue;
    keep({ ...timber, outline: rectangle(x - 0.08, x + 0.08, 0, top) });
  }
  for (const x of [0, width]) {
    const junction = face.junctions.find(
      (j) =>
        (j.kind === "corner" || j.kind === "end") &&
        Math.abs(j.x - x) <=
          Math.max(...j.walls.map((w) => w.thickness)) + 0.06,
    );
    if (junction === undefined) continue;
    const direction = x === 0 ? 1 : -1;
    const inner = x + 0.16 * direction;
    keep({
      ...timber,
      outline: rectangle(
        Math.min(x, inner),
        Math.max(x, inner),
        Math.max(0, junction.bottom),
        Math.min(top, junction.top),
      ),
    });
  }
  const rails = new Set(face.storeys.map((s) => s.floor));
  rails.add(0.08);
  for (const z of [...rails].sort((a, b) => a - b)) {
    keep({ ...timber, outline: rectangle(0, width, z - 0.06, z + 0.06) });
  }
  return { field: { material: "plaster" }, panels };
}

export const frameLook: Look = {
  interface: 1,
  name: "Frame",
  materials: {
    masonry: { colour: [0.5, 0.5, 0.5] },
    earth: { colour: [0.3, 0.2, 0.1] },
    plaster: { colour: [0.9, 0.9, 0.9] },
    oak: { colour: [0.4, 0.3, 0.2] },
  },
  constructions: {
    masonry: { material: "masonry", dress: frame },
    "timber-frame": { material: "masonry", dress: frame },
  },
  kinds: {},
};
