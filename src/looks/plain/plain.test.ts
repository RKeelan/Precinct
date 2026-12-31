import { describe, expect, test } from "bun:test";
import { validateBytes } from "gltf-validator";
import { writeGltf } from "../../gltf/write.ts";
import type {
  ArcadePlacement,
  Context,
  CoursePlacement,
  DormerPlacement,
  Facet,
  FacetEdge,
  FixturePlacement,
  FlatCeilingPlacement,
  FlightPlacement,
  Kind,
  MeshBuffers,
  MeshData,
  Model,
  NewelPlacement,
  OpeningPlacement,
  ParapetPlacement,
  Piece,
  Placement,
  RailingPlacement,
  RoofPlacement,
  ShaftPlacement,
  Side,
  SupportPlacement,
  Vec2,
  Vec3,
  VaultPlacement,
} from "../../look.ts";
import { createMeshBuffer } from "../../mesh/buffer.ts";
import {
  appendMesh,
  checkMesh,
  freezeMesh,
  type GrowableMesh,
} from "../../mesh/data.ts";
import look from "./index.ts";

const lods = ["full", "reduced"] as const;
type Lod = (typeof lods)[number];
const marks = ["inside", "outside"] as const;
const tolerance = 1e-6;

/** The base kinds of each group, as the building format lists them. */
const baseKinds: Record<string, string[]> = {
  construction: ["railing"],
  opening: [
    "door",
    "gate",
    "window",
    "louvre",
    "grille",
    "loop",
    "portcullis",
    "drawbridge",
    "niche",
    "fireplace",
  ],
  arcade: ["arcade", "colonnade"],
  support: [
    "column",
    "pier",
    "pilaster",
    "corbel",
    "buttress",
    "flying-buttress",
  ],
  ceiling: ["flat", "barrel", "groin", "rib", "half-dome", "dome"],
  roof: [
    "pitched",
    "flat",
    "pyramid",
    "cone",
    "spire",
    "dome",
    "dormer",
    "parapet",
  ],
  course: ["plinth", "string-course", "cornice"],
  stair: ["flight", "newel", "ladder"],
  shaft: ["hatch", "grille"],
  fixture: [
    "hearth",
    "fire",
    "oven",
    "brazier",
    "lamp",
    "altar",
    "basin",
    "tomb",
    "monument",
    "bell",
    "latrine",
    "well",
    "tank",
    "channel",
    "stable-stall",
    "barrier",
    "target",
    "hanging",
    "pulpit",
    "bench",
    "stall",
    "seat",
    "table",
    "bed",
    "chest",
    "cupboard",
    "shelf",
    "lectern",
    "cask",
    "rack",
    "mat",
    "chimney",
    "smoke-louvre",
    "bell-turret",
    "finial",
  ],
};

function buffers(): MeshBuffers {
  return Object.fromEntries(
    Object.keys(look.materials).map((name) => [name, createMeshBuffer()]),
  );
}

function make(p: Placement, lod: Lod): Context {
  const context: Context = { lod, inside: buffers(), outside: buffers() };
  const kinds = look.kinds[p.group] as Record<string, Kind<Placement>>;
  const kind = kinds[`${p.kind}.${p.variant}`] ?? kinds[p.kind];
  if (!kind) throw new Error(`the look has no kind ${p.group} ${p.kind}`);
  kind.make(p, context, context[p.side]);
  return context;
}

interface Face {
  mark: Side;
  material: string;
  corners: [Vec3, Vec3, Vec3];
  normal: Vec3;
}

function faces(context: Context): Face[] {
  const out: Face[] = [];
  for (const mark of marks) {
    for (const [material, buffer] of Object.entries(context[mark])) {
      const point = (v: number): Vec3 =>
        buffer.positions.slice(3 * v, 3 * v + 3) as Vec3;
      for (let i = 0; i < buffer.indices.length; i += 3) {
        const [a, b, c] = buffer.indices.slice(i, i + 3) as Vec3;
        out.push({
          mark,
          material,
          corners: [point(a), point(b), point(c)],
          normal: buffer.normals.slice(3 * a, 3 * a + 3) as Vec3,
        });
      }
    }
  }
  return out;
}

const origin = { origin: [0, 0, 0] as Vec3, rotation: 0 };

function common(
  feature: string,
  min: Vec3,
  max: Vec3,
  dimensions: Record<string, number> = {},
  side: Side = "inside",
) {
  return {
    feature,
    seed: 0,
    building: "building",
    buildingSeed: 0,
    frame: origin,
    dimensions,
    bounds: { min, max },
    side,
  };
}

function rect(width: number, height: number, drop = 0): Vec2[] {
  return [
    [-width / 2, -drop],
    [width / 2, -drop],
    [width / 2, height - drop],
    [-width / 2, height - drop],
  ];
}

/** A round-headed profile, with its head in `segments` segments. */
function round(width: number, height: number, segments = 8): Vec2[] {
  const r = width / 2;
  const arc = Array.from({ length: segments + 1 }, (_, k): Vec2 => {
    const angle = (Math.PI * k) / segments;
    return [r * Math.cos(angle), height - r + r * Math.sin(angle)];
  });
  return [[-r, 0], [r, 0], ...arc];
}

function pointed(width: number, height: number): Vec2[] {
  const r = width / 2;
  return [
    [-r, 0],
    [r, 0],
    [r, height - 0.6 * width],
    [0, height],
    [-r, height - 0.6 * width],
  ];
}

let openings = 0;
const next = () => {
  openings += 1;
  return openings;
};

function opening(
  kind: OpeningPlacement["kind"],
  filling: Vec2[],
  options: {
    depth?: number;
    inset?: number;
    front?: Vec2[];
    back?: Vec2[] | null;
    side?: Side;
    behind?: Side;
    variant?: string;
    dimensions?: Record<string, number>;
  } = {},
): OpeningPlacement {
  const depth = options.depth ?? 0.6;
  const front = options.front ?? filling;
  const back = options.back === null ? undefined : (options.back ?? filling);
  const all = [...front, ...filling, ...(back ?? [])];
  const xs = all.map((q) => q[0]);
  const zs = all.map((q) => q[1]);
  return {
    ...common(
      `${kind}-${options.variant ?? "base"}-${next()}`,
      [Math.min(...xs), 0, Math.min(...zs)],
      [Math.max(...xs), depth, Math.max(...zs)],
      options.dimensions,
      options.side ?? "outside",
    ),
    group: "opening",
    kind,
    variant: options.variant,
    back: back ? (options.behind ?? "inside") : undefined,
    hole: {
      front,
      filling,
      back,
      head: "flat",
      inset: options.inset ?? depth / 2,
      depth,
      through: back !== undefined,
    },
  };
}

/** A face's mark goes with the way it faces along y: `towards` is the mark of faces towards −y. */
function byY(towards: Side, away: Side) {
  return (mark: Side, normal: Vec3) =>
    towards === away ||
    ((mark !== towards || normal[1] <= tolerance) &&
      (mark !== away || normal[1] >= -tolerance));
}

const box6 = [
  [0, 0],
  [6, 0],
  [6, 4],
  [0, 4],
] as Vec2[];

/** A rectangle in plan from `x0`, `y0` to `x1`, `y1`. */
function span(x0: number, y0: number, x1: number, y1: number): Vec2[] {
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
}

/** Holes through a beamed ceiling over `box6`, whose beams lie at x = 1.5, 3 and 4.5. */
const holed: Record<string, Vec2[][]> = {
  // Across the beam at 3.
  hole: [span(2, 1, 3.2, 2.5)],
  // Across the beam at 1.5, with no beam to the west.
  "hole-west": [span(0.3, 1, 1.8, 2.5)],
  // Across the beam at 1.5 and into the wall.
  "hole-wall": [span(-0.5, 1, 1.8, 2.5)],
  // One across the beam at 3, and one across the beam at 4.5 in the way of its north trimmer.
  holes: [span(2.5, 1, 3.4, 2), span(4.2, 1.5, 4.8, 2.5)],
  // One across the beam at 3, and one between beams, in the way of its south trimmer.
  "hole-between": [span(2.7, 1, 3.4, 2), span(3.6, 0.5, 4.1, 1.5)],
  // One across the beam at 3, and one 0.1 to the north.
  "hole-near": [span(2.7, 1, 3.4, 2), span(2.5, 2.1, 3.5, 2.6)],
  // Two that overlap.
  "hole-over": [span(2.7, 1, 3.4, 2), span(3.2, 1.5, 4.2, 2.5)],
};

/**
 * What is wrong with the framing of a beamed ceiling over `outline` round `holes`: each bar of
 * timber that reaches into a hole or leaves the outline, and each end of a bar that does not meet
 * other bars or the wall across the whole of its width.
 */
function misframed(
  outline: readonly Vec2[],
  holes: readonly Vec2[][],
  made: Context,
): string[] {
  // Each bar is a box whose corners no other bar shares.
  const key = (p: Vec3) => p.map((v) => v.toFixed(5)).join(",");
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let at = k;
    while (parent.get(at) !== at) at = parent.get(at) as string;
    return at;
  };
  const corners = new Map<string, Vec3>();
  for (const { material, corners: c } of faces(made)) {
    if (material !== "timber") continue;
    for (const q of c) {
      if (!parent.has(key(q))) parent.set(key(q), key(q));
      corners.set(key(q), q);
    }
    parent.set(find(key(c[1])), find(key(c[0])));
    parent.set(find(key(c[2])), find(key(c[0])));
  }
  const bars = new Map<string, { min: Vec2; max: Vec2 }>();
  for (const [k, q] of corners) {
    const bar = bars.get(find(k)) ?? { min: [q[0], q[1]], max: [q[0], q[1]] };
    bar.min = [Math.min(bar.min[0], q[0]), Math.min(bar.min[1], q[1])];
    bar.max = [Math.max(bar.max[0], q[0]), Math.max(bar.max[1], q[1])];
    bars.set(find(k), bar);
  }
  const onWall = (q: Vec2) =>
    outline.some((a, i) => {
      const b = outline[(i + 1) % outline.length] as Vec2;
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      const t = ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (dx * dx + dy * dy);
      if (t < -1e-9 || t > 1 + 1e-9) return false;
      return Math.hypot(a[0] + t * dx - q[0], a[1] + t * dy - q[1]) < 1e-6;
    });
  const inOutline = (q: Vec2) => {
    let crossings = 0;
    outline.forEach((a, i) => {
      const b = outline[(i + 1) % outline.length] as Vec2;
      if (a[1] > q[1] !== b[1] > q[1]) {
        const x = a[0] + ((q[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1]);
        if (q[0] < x) crossings++;
      }
    });
    return crossings % 2 === 1;
  };
  const found: string[] = [];
  const all = [...bars.values()];
  for (const bar of all) {
    const name = `${bar.min.map((v) => v.toFixed(2))}..${bar.max.map((v) => v.toFixed(2))}`;
    for (const hole of holes) {
      const { min, max } = {
        min: [
          Math.min(...hole.map((q) => q[0])),
          Math.min(...hole.map((q) => q[1])),
        ],
        max: [
          Math.max(...hole.map((q) => q[0])),
          Math.max(...hole.map((q) => q[1])),
        ],
      };
      if (
        [0, 1].every(
          (k) =>
            (bar.min[k] as number) < (max[k] as number) - 1e-6 &&
            (bar.max[k] as number) > (min[k] as number) + 1e-6,
        )
      ) {
        found.push(`${name} reaches into a hole`);
      }
    }
    const long = bar.max[0] - bar.min[0] >= bar.max[1] - bar.min[1] ? 0 : 1;
    const box: Vec2[] = [
      bar.min,
      [bar.max[0], bar.min[1]],
      bar.max,
      [bar.min[0], bar.max[1]],
    ];
    const centre: Vec2 = [
      (bar.min[0] + bar.max[0]) / 2,
      (bar.min[1] + bar.max[1]) / 2,
    ];
    const inside = (q: Vec2) =>
      [0, 1].every(
        (k) =>
          (bar.min[k] as number) + 1e-6 < (q[k] as number) &&
          (q[k] as number) < (bar.max[k] as number) - 1e-6,
      );
    if (
      ![...box, centre].every((q) => onWall(q) || inOutline(q)) ||
      outline.some(inside)
    ) {
      found.push(`${name} leaves the outline`);
    }
    const [across0, across1] = [
      bar.min[1 - long],
      bar.max[1 - long],
    ] as number[];
    for (const at of [bar.min[long], bar.max[long]] as number[]) {
      // An end rests where the whole of its width meets other bars or the wall.
      const points = [0, 0.25, 0.5, 0.75, 1].map((f): Vec2 => {
        const across =
          (across0 as number) + f * ((across1 as number) - (across0 as number));
        return long === 0 ? [at, across] : [across, at];
      });
      const rests = points.every(
        (end) =>
          onWall(end) ||
          all.some(
            (other) =>
              other !== bar &&
              [0, 1].every(
                (k) =>
                  (other.min[k] as number) - 1e-6 <= (end[k] as number) &&
                  (end[k] as number) <= (other.max[k] as number) + 1e-6,
              ),
          ),
      );
      if (!rests) {
        found.push(
          `${name} has a loose end at ${long === 0 ? "x" : "y"} = ${at.toFixed(2)}`,
        );
      }
    }
  }
  return found;
}

/** A T-shaped outline, with its bar along the south. */
const tee = [
  [0, 0],
  [7, 0],
  [7, 1.5],
  [4.5, 1.5],
  [4.5, 4],
  [2.5, 4],
  [2.5, 1.5],
  [0, 1.5],
] as Vec2[];

/** An L-shaped outline, which has points that see the whole of every edge. */
const ell = [
  [0, 0],
  [6, 0],
  [6, 2],
  [2, 2],
  [2, 5],
  [0, 5],
] as Vec2[];

/** A U-shaped outline, which has no point that sees the whole of every edge. */
const you = [
  [0, 0],
  [6, 0],
  [6, 4],
  [4, 4],
  [4, 1],
  [2, 1],
  [2, 4],
  [0, 4],
] as Vec2[];

function circle(radius: number, sides: number, centre: Vec2 = [0, 0]): Vec2[] {
  return Array.from({ length: sides }, (_, k): Vec2 => {
    const angle = (2 * Math.PI * k) / sides;
    return [
      centre[0] + radius * Math.cos(angle),
      centre[1] + radius * Math.sin(angle),
    ];
  });
}

function vault(
  kind: VaultPlacement["kind"],
  outline: Vec2[],
  extra: Partial<VaultPlacement> = {},
): VaultPlacement {
  const xs = outline.map((q) => q[0]);
  const ys = outline.map((q) => q[1]);
  return {
    ...common(
      `vault-${kind}`,
      [Math.min(...xs), Math.min(...ys), 3],
      [Math.max(...xs), Math.max(...ys), 5],
    ),
    group: "ceiling",
    kind,
    outline,
    springing: 3,
    top: 5,
    open: [],
    ...extra,
  };
}

function facet(points: Vec3[], edges: FacetEdge[], below: Side | null): Facet {
  return { points, edges, below };
}

const gable: Facet[] = [
  facet(
    [
      [0, 0, 4],
      [6, 0, 4],
      [6, 2, 5.5],
      [0, 2, 5.5],
    ],
    ["eaves", "verge", "ridge", "verge"],
    "inside",
  ),
  facet(
    [
      [0, 2, 5.5],
      [6, 2, 5.5],
      [6, 4, 4],
      [0, 4, 4],
    ],
    ["ridge", "verge", "eaves", "verge"],
    null,
  ),
];

/** The four triangles of a pyramid over the square from (0, 0) to (4, 4), with its apex at 6. */
const pyramid: Facet[] = [0, 1, 2, 3].map((i) => {
  const corners: Vec2[] = [
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
  ];
  const a = corners[i] as Vec2;
  const b = corners[(i + 1) % 4] as Vec2;
  return facet(
    [
      [a[0], a[1], 4],
      [b[0], b[1], 4],
      [2, 2, 6],
    ],
    ["eaves", "hip", "hip"],
    i === 0 ? "outside" : null,
  );
});

const cone: Facet[] = circle(2, 12, [2, 2]).map((a, i, all) => {
  const b = all[(i + 1) % all.length] as Vec2;
  return facet(
    [
      [a[0], a[1], 4],
      [b[0], b[1], 4],
      [2, 2, 7],
    ],
    ["eaves", "seam", "seam"],
    "inside",
  );
});

/** A ring of a dome round an oculus, from radius 2 at height 4 to radius 1 at height 5. */
const dome: Facet[] = circle(2, 8, [2, 2]).map((a, i, all) => {
  const b = all[(i + 1) % all.length] as Vec2;
  const inner = (q: Vec2): Vec3 => [2 + (q[0] - 2) / 2, 2 + (q[1] - 2) / 2, 5];
  return facet(
    [[a[0], a[1], 4], [b[0], b[1], 4], inner(b), inner(a)],
    ["eaves", "seam", "cut", "seam"],
    "inside",
  );
});

/** A gable roof whose verges lean in from the eaves to a ridge shorter than them. */
const skew: Facet[] = [
  facet(
    [
      [0, 0, 4],
      [6, 0, 4],
      [5, 2, 5.5],
      [1, 2, 5.5],
    ],
    ["eaves", "verge", "ridge", "verge"],
    "inside",
  ),
  facet(
    [
      [1, 2, 5.5],
      [5, 2, 5.5],
      [6, 4, 4],
      [0, 4, 4],
    ],
    ["ridge", "verge", "eaves", "verge"],
    null,
  ),
];

const flatRoof: Facet[] = [
  facet(
    [
      [0, 0, 5],
      [6, 0, 5],
      [6, 4, 5],
      [0, 4, 5],
    ],
    ["verge", "verge", "wall", "verge"],
    null,
  ),
];

function roof(
  kind: RoofPlacement["kind"],
  facets: Facet[],
  overhang = 0.3,
  variant?: string,
  feature = "",
): RoofPlacement {
  const points = facets.flatMap((f) => f.points);
  const xs = points.map((q) => q[0]);
  const ys = points.map((q) => q[1]);
  const zs = points.map((q) => q[2]);
  // The faces of a roof are checked against the region `roofRegion` gives, not these bounds.
  return {
    ...common(
      `roof-${kind}-${variant ?? "base"}${feature}`,
      [Math.min(...xs) - overhang, Math.min(...ys) - overhang, Math.min(...zs)],
      [
        Math.max(...xs) + overhang,
        Math.max(...ys) + overhang,
        Math.max(...zs) + 0.5,
      ],
      { overhang },
      "outside",
    ),
    group: "roof",
    kind,
    variant,
    facets,
    outline: facets.flatMap((f) => f.points.map((q): Vec2 => [q[0], q[1]])),
  };
}

function support(
  kind: SupportPlacement["kind"],
  min: Vec3,
  max: Vec3,
  dimensions: Record<string, number>,
): SupportPlacement {
  return {
    ...common(`support-${kind}`, min, max, dimensions),
    group: "support",
    kind,
  };
}

function fixture(
  kind: FixturePlacement["kind"],
  round: boolean,
): FixturePlacement {
  const dimensions: Record<string, number> = round
    ? { diameter: 0.8, height: 0.9 }
    : { width: 1.2, depth: 0.6, height: 0.9 };
  const [x, y] = round ? [0.4, 0.4] : [0.6, 0.3];
  return {
    ...common(`fixture-${kind}`, [-x, -y, 0], [x, y, 0.9], dimensions),
    group: "fixture",
    kind,
    light: ["hearth", "fire", "oven", "brazier", "lamp"].includes(kind),
  };
}

function course(
  kind: CoursePlacement["kind"],
  runs: Vec3[][],
): CoursePlacement {
  return {
    ...common(
      `course-${kind}-${runs[0]?.length}`,
      [-0.3, -0.3, 0],
      [6.3, 4.3, 1.5],
    ),
    group: "course",
    kind,
    runs,
    base: kind === "plinth" ? 0 : undefined,
  };
}

interface Case {
  placement: Placement;
  /** The levels of detail at which the kind may append nothing. */
  empty?: Lod[];
  /** Whether a face of a mark may face the way its normal does. */
  faces?: (mark: Side, normal: Vec3) => boolean;
  /** Whether the kind must close the hole at reduced detail. */
  closes?: boolean;
}

const doorway = rect(1, 2.1);

const cases: Case[] = [
  ...[
    opening("door", doorway),
    opening("door", round(1.6, 2.8), {
      variant: "plank",
      depth: 0.8,
      inset: 0.5,
      front: round(2.2, 3.1),
      dimensions: { leaves: 2 },
    }),
    opening("gate", rect(2.4, 2.4), { dimensions: { leaves: 2 } }),
    opening("window", pointed(1.2, 2.2), {
      depth: 0.7,
      dimensions: { lights: 2 },
    }),
    opening("window", rect(0.8, 1.4), {
      variant: "glazed",
      inset: 0,
      back: rect(1.4, 1.8, 0.2),
      side: "inside",
      behind: "outside",
    }),
    opening("window", doorway, { variant: "shuttered" }),
    opening("louvre", round(1, 2)),
    opening("door", doorway, { front: round(1.4, 2.4), inset: 0.3 }),
    opening("grille", rect(0.6, 0.8)),
    opening("loop", rect(0.3, 1.4), { depth: 1.5 }),
    opening("portcullis", round(3, 4), { depth: 2 }),
    opening("drawbridge", rect(3, 4), { depth: 2, inset: 0.2 }),
  ].map((placement): Case => ({
    placement,
    faces: byY(placement.side, placement.back ?? placement.side),
    closes: placement.side !== placement.back,
  })),
  ...[
    opening("gate", doorway, { behind: "outside" }),
    opening("window", doorway, { side: "inside", behind: "inside" }),
  ].map((placement): Case => ({ placement })),
  {
    placement: opening("niche", pointed(0.5, 0.7), {
      depth: 0.35,
      inset: 0,
      back: null,
      side: "inside",
    }),
  },
  {
    placement: opening("fireplace", rect(1.4, 1.2), {
      inset: 0,
      back: null,
      side: "inside",
    }),
  },
  ...(
    [
      ["arcade", round(3, 4), 2.5, "inside", "outside"],
      ["colonnade", rect(3, 3), 3, "outside", "outside"],
    ] as const
  ).map(([kind, profile, springing, side, back]): Case => {
    const placement: ArcadePlacement = {
      ...common(`bay-${kind}`, [-1.5, -0.4, 0], [1.5, 0.4, 4], {}, side),
      group: "arcade",
      kind,
      back,
      profile,
      springing,
      thickness: 0.8,
    };
    return { placement, empty: ["reduced"], faces: byY(back, side) };
  }),
  {
    placement: support("column", [-0.25, -0.25, 0], [0.25, 0.25, 3], {
      diameter: 0.5,
      height: 3,
    }),
  },
  {
    placement: support("pier", [-0.4, -0.3, 0], [0.4, 0.3, 3], {
      width: 0.8,
      depth: 0.6,
      height: 3,
    }),
  },
  {
    placement: support("pilaster", [-0.25, -0.2, 0], [0.25, 0, 3], {
      width: 0.5,
      projection: 0.2,
      height: 3,
    }),
  },
  {
    placement: support("corbel", [-0.15, -0.3, 0], [0.15, 0, 0.4], {
      width: 0.3,
      projection: 0.3,
      height: 0.4,
    }),
  },
  {
    placement: support("buttress", [-0.4, -1.2, 0], [0.4, 0, 4.6], {
      width: 0.8,
      projection: 1.2,
      height: 4.6,
    }),
  },
  {
    placement: support("flying-buttress", [-0.25, -3, 0], [0.25, 0, 4], {
      width: 0.5,
      span: 3,
      height: 4,
    }),
  },
  ...(["beamed", "coffered"] as const).flatMap((variant) =>
    [box6, ell, you].map((outline, i): Case => ({
      placement: {
        ...common(`ceiling-flat-${variant}-${i}`, [0, 0, 3.5], [6, 5, 4]),
        group: "ceiling",
        kind: "flat",
        variant,
        outline,
        top: 4,
        holes: [],
      } satisfies FlatCeilingPlacement,
      empty: variant === "beamed" ? ["reduced"] : ["full", "reduced"],
    })),
  ),
  ...Object.entries(holed).map(([name, holes]): Case => ({
    placement: {
      ...common(`ceiling-flat-beamed-${name}`, [0, 0, 3.5], [6, 4, 4]),
      group: "ceiling",
      kind: "flat",
      variant: "beamed",
      outline: box6,
      top: 4,
      holes,
    } satisfies FlatCeilingPlacement,
    empty: ["reduced"],
  })),
  ...[
    vault("barrel", box6, {
      axis: 0,
      open: [
        { edge: 3, side: "outside" },
        { edge: 1, side: "inside" },
      ],
    }),
    vault(
      "barrel",
      [
        [0, 0],
        [6, 0],
        [6, 2],
        [2, 2],
        [2, 5],
        [0, 5],
      ],
      {
        axis: 90,
        feature: "vault-barrel-l",
        open: [{ edge: 0, side: "outside" }],
      },
    ),
    vault("groin", box6, {
      compartments: [
        [
          [0, 0],
          [3, 0],
          [3, 4],
          [0, 4],
        ],
        [
          [3, 0],
          [6, 0],
          [6, 4],
          [3, 4],
        ],
      ],
      open: [{ edge: 0, side: "outside" }],
    }),
    vault("rib", box6, { variant: "sexpartite" }),
    {
      ...vault("half-dome", [[-3, 0], [3, 0], ...circle(3, 16).slice(1, 8)]),
      bounds: { min: [-3, 0, 3], max: [3, 3, 5] },
      openSide: [0],
      open: [{ edge: 0, side: "outside" }],
    } satisfies VaultPlacement,
    {
      ...vault("dome", circle(3, 16), { oculus: circle(0.5, 8) }),
    },
    ...(["barrel", "groin", "rib", "half-dome", "dome"] as const).flatMap(
      (kind) =>
        (
          [
            ["ell", ell],
            ["you", you],
          ] as const
        ).map(([shape, outline]) =>
          vault(kind, outline, {
            feature: `vault-${kind}-${shape}`,
            axis: kind === "barrel" ? 90 : undefined,
            openSide: kind === "half-dome" ? [0] : undefined,
            open: [
              { edge: 0, side: "outside" },
              { edge: 2, side: "inside" },
            ],
          }),
        ),
    ),
  ].map((placement): Case => ({
    placement,
    faces: (mark, normal) =>
      mark === placement.side || Math.abs(normal[2]) < tolerance,
  })),
  ...[
    roof("pitched", gable),
    roof("pitched", gable, 0, "slate"),
    {
      ...roof("flat", flatRoof, 0, "lead"),
      abutments: [
        {
          start: [6, 4],
          end: [0, 4],
          limitStart: false,
          limitEnd: false,
          clearance: 0.5,
          flashing: [
            [6, 4],
            [0, 4],
          ],
        },
      ],
    } satisfies RoofPlacement,
    roof("pyramid", pyramid),
    roof("spire", pyramid, 0),
    roof("pitched", skew, 0.3, undefined, "-skew"),
    roof("cone", cone, 0.2, "thatch"),
    roof("dome", dome),
  ].map((placement): Case => ({
    placement,
    faces: (mark, normal) => mark === "outside" || normal[2] < 0,
  })),
  {
    placement: {
      ...common(
        "dormer",
        [-0.6, 0, 0],
        [0.6, 1.5, 1.5],
        { width: 1.2, height: 1.5 },
        "outside",
      ),
      group: "roof",
      kind: "dormer",
      pitch: 45,
    } satisfies DormerPlacement,
  },
  ...[
    [
      [0, 0, 5],
      [6, 0, 5],
      [6, 4, 5],
      [0, 4, 5],
      [0, 0, 5],
    ],
    [
      [6, 0, 3],
      [0, 0, 3.5],
    ],
  ].map((run, i): Case => ({
    placement: {
      ...common(
        `parapet-${i}`,
        [0, i === 0 ? 0 : -0.3, 3],
        [6, 4, 6],
        { height: 1 },
        "outside",
      ),
      group: "roof",
      kind: "parapet",
      run: run as Vec3[],
      thickness: 0.3,
    } satisfies ParapetPlacement,
  })),
  ...(["plinth", "string-course", "cornice"] as const).flatMap((kind) =>
    [
      [
        [
          [0, 0, 1],
          [6, 0, 1],
          [6, 4, 1],
        ],
        [
          [0, 4, 1],
          [0, 2, 1],
        ],
      ],
      [
        [
          [0, 0, 1],
          [6, 0, 1],
          [6, 4, 1],
          [0, 4, 1],
          [0, 0, 1],
        ],
      ],
    ].map((runs): Case => ({
      placement: course(kind, runs as Vec3[][]),
      empty: ["reduced"],
    })),
  ),
  ...[undefined, "timber"].map((variant): Case => ({
    placement: {
      ...common(`flight-${variant}`, [0, -0.5, 0], [3.5, 3, 3.6], {
        width: 1,
      }),
      group: "stair",
      kind: "flight",
      variant,
      path: [
        [0, 0, 0],
        [3, 0, 1.8],
        [3, 3, 3.6],
      ],
    } satisfies FlightPlacement,
  })),
  {
    placement: {
      ...common("flight-turning-45", [0, -0.75, 0], [5.6, 2.6, 3.6], {
        width: 1,
      }),
      group: "stair",
      kind: "flight",
      path: [
        [0, 0, 0],
        [3, 0, 1.8],
        [3 + 3 * Math.SQRT1_2, 3 * Math.SQRT1_2, 3.6],
      ],
    } satisfies FlightPlacement,
  },
  {
    placement: {
      ...common("ladder", [0, -0.25, 0], [0.8, 0.25, 3], { width: 0.5 }),
      group: "stair",
      kind: "ladder",
      path: [
        [0, 0, 0],
        [0.8, 0, 3],
      ],
    } satisfies FlightPlacement,
  },
  ...[false, true].map((clockwise): Case => ({
    placement: {
      ...common(`newel-${clockwise}`, [-1, -1, 0], [1, 1, 9], {
        diameter: 2,
      }),
      group: "stair",
      kind: "newel",
      clockwise,
      // Half a turn to the first exit, then on to the second through one more whole turn or two.
      stops: [
        { height: 0, direction: 0, sweep: 0, steps: 0 },
        { height: 3, direction: 180, sweep: 180, steps: 14 },
        { height: 9, direction: 90, sweep: clockwise ? 810 : 630, steps: 28 },
      ],
    } satisfies NewelPlacement,
  })),
  ...(["hatch", "grille"] as const).flatMap((kind) =>
    (
      [
        [rect(1, 1.4), "inside", "inside"],
        [ell, "inside", "inside"],
        [you, "inside", "inside"],
        [rect(1, 1.4), "inside", "outside"],
        [you, "outside", "inside"],
      ] as const
    ).map(([outline, side, back], i): Case => {
      const xs = outline.map((q) => q[0]);
      const ys = outline.map((q) => q[1]);
      const placement: ShaftPlacement = {
        ...common(
          `shaft-${kind}-${i}`,
          [Math.min(...xs), Math.min(...ys), 2.7],
          [Math.max(...xs), Math.max(...ys), 3],
          {},
          side,
        ),
        group: "shaft",
        kind,
        outline: [...outline],
        top: 3,
        back,
      };
      return {
        placement,
        faces: (mark, normal) =>
          normal[2] > tolerance
            ? mark === side
            : normal[2] < -tolerance
              ? mark === back
              : true,
        closes: side !== back,
      };
    }),
  ),
  ...(baseKinds.fixture as FixturePlacement["kind"][]).flatMap((kind, i) =>
    [false, true]
      .filter((round) => !round || i % 3 === 0)
      .map((round): Case => ({
        placement: fixture(kind, round),
        empty: ["fire", "brazier", "lamp", "finial"].includes(kind)
          ? ["reduced"]
          : [],
      })),
  ),
  ...(["channel", "barrier"] as const).map((kind): Case => ({
    placement: {
      ...common(`path-${kind}`, [-0.15, -0.15, 0], [3.15, 2, 0.15], {
        width: 0.3,
        height: 0.15,
      }),
      group: "fixture",
      kind,
      light: false,
      path: [
        [0, 0, 0],
        [3, 0, 0],
        [3, 2, 0],
      ],
    },
  })),
  {
    placement: {
      ...common("railing-straight", [0, -0.05, 0], [4, 0.05, 1]),
      group: "construction",
      kind: "railing",
      back: "outside",
      thickness: 0.1,
      runs: [
        {
          foot: [
            [0, 0, 0],
            [4, 0, 0],
          ],
          top: [
            [0, 0, 1],
            [4, 0, 1],
          ],
        },
      ],
    } satisfies RailingPlacement,
    faces: byY("outside", "inside"),
  },
  {
    placement: {
      ...common("railing-closed", [-0.05, -0.05, 0], [4.05, 3.05, 1]),
      group: "construction",
      kind: "railing",
      back: "inside",
      thickness: 0.1,
      runs: [
        {
          foot: [
            [0, 0, 0],
            [4, 0, 0],
            [4, 3, 0],
            [0, 3, 0],
            [0, 0, 0],
          ],
          top: [
            [0, 0, 1],
            [4, 0, 1],
            [4, 3, 1],
            [0, 3, 1],
            [0, 0, 1],
          ],
        },
      ],
    } satisfies RailingPlacement,
  },
  {
    placement: {
      ...common("railing-turning", [0, -0.05, 0], [4.05, 6, 1.2]),
      group: "construction",
      kind: "railing",
      back: "inside",
      thickness: 0.1,
      runs: [
        {
          foot: [
            [0, 0, 0],
            [4, 0, 0],
            [4, 3, 0.2],
          ],
          top: [
            [0, 0, 1],
            [4, 0, 1],
            [4, 3, 1.2],
          ],
        },
        {
          foot: [
            [4, 4, 0],
            [4, 6, 0],
          ],
          top: [
            [4, 4, 1],
            [4, 6, 1],
          ],
        },
      ],
    } satisfies RailingPlacement,
  },
];

/** Whether the ray from `from` along y, towards +y for `towards` 1 and −y for −1, crosses a triangle. */
function crosses(corners: [Vec3, Vec3, Vec3], x: number, z: number): boolean {
  const s = corners.map((c, i) => {
    const d = corners[(i + 1) % 3] as Vec3;
    return (d[0] - c[0]) * (z - c[2]) - (d[2] - c[2]) * (x - c[0]);
  });
  return s.every((v) => v >= -tolerance) || s.every((v) => v <= tolerance);
}

const flat = (q: Vec3): Vec2 => [q[0], q[1]];
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Vec2, b: Vec2) => a[0] * b[1] - a[1] * b[0];
const unit = (v: Vec2): Vec2 => {
  const length = Math.hypot(v[0], v[1]);
  return [v[0] / length, v[1] / length];
};
/** The normal on the right of the direction from `a` to `b`. */
const right = (a: Vec2, b: Vec2) => unit([b[1] - a[1], a[0] - b[0]]);
const leftOf = (a: Vec2, b: Vec2) => unit([a[1] - b[1], b[0] - a[0]]);
const near = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9;
const slack = 1e-5;

function toSegment(q: Vec2, a: Vec2, b: Vec2): number {
  const ab = sub(b, a);
  const t = Math.min(Math.max(dot(sub(q, a), ab) / dot(ab, ab), 0), 1);
  return Math.hypot(q[0] - a[0] - t * ab[0], q[1] - a[1] - t * ab[1]);
}

function inPolygon(q: Vec2, polygon: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i] as Vec2;
    const b = polygon[(i + 1) % polygon.length] as Vec2;
    if (toSegment(q, a, b) <= slack) return true;
    if (
      a[1] > q[1] !== b[1] > q[1] &&
      q[0] < a[0] + ((q[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1])
    ) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Whether `q` is in the strip `width` wide on the side `normal` of the edge from `a` to `b`, between
 * the line through `a` along `ma` and the line through `b` along `mb`.
 */
function inStrip(
  q: Vec2,
  a: Vec2,
  b: Vec2,
  normal: Vec2,
  ma: Vec2,
  mb: Vec2,
  width: number,
): boolean {
  const d = dot(sub(q, a), normal);
  const sameSide = (p: Vec2, m: Vec2, toward: Vec2) =>
    cross(m, sub(q, p)) * Math.sign(cross(m, sub(toward, p))) >= -slack;
  return (
    d >= -slack &&
    d <= width + slack &&
    sameSide(a, ma, b) &&
    sameSide(b, mb, a)
  );
}

/** The bisector of the corner between two strips whose normals are `n1` and `n2`. */
const bisector = (n1: Vec2, n2: Vec2) => unit([n1[0] + n2[0], n1[1] + n2[1]]);

/**
 * The region the building format gives a roof's covering: on or up to 0.5 m above a facet, and
 * beyond the outline only within `overhang` of an eaves edge, square to it, mitred against a
 * neighbouring eaves edge.
 */
function roofRegion(p: RoofPlacement): (q: Vec3) => boolean {
  const overhang = p.dimensions.overhang ?? 0;
  const edges = p.facets.flatMap((f) =>
    f.points.map((point, i) => ({
      facet: f,
      a: flat(point),
      b: flat(f.points[(i + 1) % f.points.length] as Vec3),
      type: f.edges[i],
    })),
  );
  const eaves = edges.filter((e) => e.type === "eaves");
  return (q) =>
    p.facets.some((f) => {
      const [o, u, v] = f.points as [Vec3, Vec3, Vec3];
      const n = [
        (u[1] - o[1]) * (v[2] - o[2]) - (u[2] - o[2]) * (v[1] - o[1]),
        (u[2] - o[2]) * (v[0] - o[0]) - (u[0] - o[0]) * (v[2] - o[2]),
        (u[0] - o[0]) * (v[1] - o[1]) - (u[1] - o[1]) * (v[0] - o[0]),
      ] as Vec3;
      const surface =
        o[2] - (n[0] * (q[0] - o[0]) + n[1] * (q[1] - o[1])) / n[2];
      if (q[2] < surface - slack || q[2] > surface + 0.5 + slack) return false;
      const plan = flat(q);
      if (inPolygon(plan, f.points.map(flat))) return true;
      return eaves
        .filter((e) => e.facet === f)
        .some(({ a, b }) => {
          const normal = right(a, b);
          const before = eaves.find((e) => near(e.b, a));
          const after = eaves.find((e) => near(e.a, b));
          return inStrip(
            plan,
            a,
            b,
            normal,
            before ? bisector(right(before.a, before.b), normal) : normal,
            after ? bisector(normal, right(after.a, after.b)) : normal,
            overhang,
          );
        });
    });
}

/** The strip of a parapet's thickness on the left of its run, mitred at each corner. */
function parapetRegion(p: ParapetPlacement): (q: Vec3) => boolean {
  const run = p.run.map(flat);
  const closed = run.length > 3 && near(run[0] as Vec2, run.at(-1) as Vec2);
  const path = closed ? run.slice(0, -1) : run;
  const count = closed ? path.length : path.length - 1;
  const at = (i: number) => path[(i + path.length) % path.length] as Vec2;
  const normal = (i: number) => leftOf(at(i), at(i + 1));
  return (q) =>
    q[2] >= p.bounds.min[2] - slack &&
    q[2] <= p.bounds.max[2] + slack &&
    Array.from({ length: count }, (_, i) => i).some((i) =>
      inStrip(
        flat(q),
        at(i),
        at(i + 1),
        normal(i),
        closed || i > 0 ? bisector(normal(i - 1), normal(i)) : normal(i),
        closed || i < count - 1
          ? bisector(normal(i), normal(i + 1))
          : normal(i),
        p.thickness,
      ),
    );
}

function cylinder(radius: number, p: Placement): (q: Vec3) => boolean {
  return (q) =>
    Math.hypot(q[0], q[1]) <= radius + slack &&
    q[2] >= p.bounds.min[2] - slack &&
    q[2] <= p.bounds.max[2] + slack;
}

/** The region a placement's faces must keep within: its exact shape where it has one. */
function region(p: Placement): (q: Vec3) => boolean {
  const { min, max } = p.bounds;
  const inBox = (q: Vec3) =>
    ([0, 1, 2] as const).every(
      (k) => q[k] >= min[k] - tolerance && q[k] <= max[k] + tolerance,
    );
  const diameter = p.dimensions.diameter;
  switch (p.group) {
    case "ceiling":
    case "shaft":
      return (q) => inBox(q) && inPolygon(flat(q), p.outline);
    case "roof":
      if (p.kind === "parapet") return parapetRegion(p);
      if (p.kind === "dormer") return inBox;
      return roofRegion(p);
    case "support":
      return p.kind === "column" ? cylinder(size(diameter) / 2, p) : inBox;
    case "stair":
      return p.kind === "newel" ? cylinder(size(diameter) / 2, p) : inBox;
    case "fixture":
      return diameter !== undefined && !p.path
        ? cylinder(diameter / 2, p)
        : inBox;
    default:
      return inBox;
  }
}

function size(value: number | undefined): number {
  if (value === undefined) throw new Error("a dimension is missing");
  return value;
}

/**
 * The planes a placement leaves out on purpose, as a test of a point, where it is a solid closed
 * apart from them.
 */
function solid(p: Placement): ((q: Vec3) => boolean) | undefined {
  const at = (z: number) => (q: Vec3) => Math.abs(q[2] - z) < slack;
  switch (p.group) {
    case "support":
      return p.kind === "column" || p.kind === "pier"
        ? at(0)
        : (q) => at(0)(q) || Math.abs(q[1]) < slack;
    case "stair": {
      if (p.kind === "newel") return at(0);
      const zs = p.path.map((q) => q[2]);
      const lo = at(Math.min(...zs));
      const hi = at(Math.max(...zs));
      return p.kind === "ladder" ? (q) => lo(q) || hi(q) : lo;
    }
    case "construction": {
      const top = Math.max(...p.runs.flatMap((r) => r.foot.map((q) => q[2])));
      return (q) => q[2] <= top + slack;
    }
    case "course": {
      const base = p.base;
      return (q) =>
        (base !== undefined && at(base)(q)) ||
        p.runs.some((run) =>
          run.some(
            (a, i) =>
              i > 0 &&
              toSegment(flat(q), flat(run[i - 1] as Vec3), flat(a)) < slack,
          ),
        );
    }
    case "roof":
      if (p.kind !== "parapet") return undefined;
      return (q) => q[2] <= Math.max(...p.run.map((r) => r[2])) + slack;
    case "fixture":
      return at(0);
    default:
      return undefined;
  }
}

/** The edges of the triangles used by an odd number of them, apart from those `exempt` covers. */
function unmatched(all: Face[], exempt: (q: Vec3) => boolean): Vec3[][] {
  const key = (q: Vec3) =>
    q.map((v) => (Math.round(v * 1e4) / 1e4 || 0).toFixed(4)).join(",");
  const edges = new Map<string, { count: number; ends: Vec3[] }>();
  for (const f of all) {
    f.corners.forEach((a, i) => {
      const b = f.corners[(i + 1) % 3] as Vec3;
      const [ka, kb] = [key(a), key(b)];
      if (ka === kb) return;
      const k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      const edge = edges.get(k) ?? { count: 0, ends: [a, b] };
      edge.count += 1;
      edges.set(k, edge);
    });
  }
  return [...edges.values()]
    .filter((e) => e.count % 2 === 1 && !e.ends.every(exempt))
    .map((e) => e.ends);
}

function area(corners: [Vec3, Vec3, Vec3]): number {
  const [a, b, c] = corners;
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  return (
    Math.hypot(
      (u[1] as number) * (v[2] as number) - (u[2] as number) * (v[1] as number),
      (u[2] as number) * (v[0] as number) - (u[0] as number) * (v[2] as number),
      (u[0] as number) * (v[1] as number) - (u[1] as number) * (v[0] as number),
    ) / 2
  );
}

/** Whether the triangle covers the point (x, y) in plan. */
function covers(corners: [Vec3, Vec3, Vec3], x: number, y: number): boolean {
  const s = corners.map((c, i) => {
    const d = corners[(i + 1) % 3] as Vec3;
    return (d[0] - c[0]) * (y - c[1]) - (d[1] - c[1]) * (x - c[0]);
  });
  return s.every((v) => v >= -tolerance) || s.every((v) => v <= tolerance);
}

function name(c: Case): string {
  const p = c.placement;
  return `${p.group} ${p.kind}${p.variant ? `.${p.variant}` : ""} (${p.feature})`;
}

describe("the plain look", () => {
  test("is a look of interface 1 named Plain", () => {
    expect(look.interface).toBe(1);
    expect(look.name).toBe("Plain");
  });

  test("has masonry, earth and its ceiling among its materials, each a flat colour", () => {
    for (const name of ["masonry", "earth", look.ceiling as string]) {
      expect(look.materials[name]).toBeDefined();
    }
    for (const [name, material] of Object.entries(look.materials)) {
      expect(name).toMatch(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/);
      expect(material.texture).toBeUndefined();
      for (const c of material.colour) {
        expect(c).toBeGreaterThanOrEqual(0);
        expect(c).toBeLessThanOrEqual(1);
      }
    }
    expect(look.materials.glass?.opacity).toBeLessThan(1);
    expect(look.materials.water?.opacity).toBeLessThan(1);
  });

  test("maps every construction and surface base kind to a material of its own", () => {
    const constructions = [
      "masonry",
      "timber-frame",
      "timber",
      "earth",
      "railing",
    ];
    const surfaces = [
      "earth",
      "grass",
      "gravel",
      "stone",
      "tile",
      "timber",
      "water",
    ];
    for (const [map, names] of [
      [look.constructions ?? {}, constructions],
      [look.surfaces ?? {}, surfaces],
    ] as const) {
      expect(Object.keys(map).sort()).toEqual([...names].sort());
      const materials = Object.values(map).map((entry) =>
        typeof entry === "string" ? entry : entry.material,
      );
      expect(new Set(materials).size).toBe(materials.length);
      for (const material of materials) {
        expect(look.materials[material]).toBeDefined();
      }
    }
  });

  test("has a kind for every base kind of every group", () => {
    for (const [group, names] of Object.entries(baseKinds)) {
      const kinds = look.kinds[group as Placement["group"]] ?? {};
      expect(Object.keys(kinds).sort()).toEqual([...names].sort());
    }
  });

  test("is tested with every base kind of every group", () => {
    for (const [group, names] of Object.entries(baseKinds)) {
      const tested = new Set(
        cases
          .filter((c) => c.placement.group === group)
          .map((c): string => c.placement.kind),
      );
      expect([...tested].sort()).toEqual([...names].sort());
    }
  });

  describe.each(cases.map((c) => [name(c), c] as const))("%s", (_, c) => {
    const p = c.placement;
    test.each(lods)(
      "makes valid faces within its bounds at %s detail",
      (lod) => {
        const context = make(p, lod);
        for (const mark of marks) {
          for (const buffer of Object.values(context[mark])) {
            expect(checkMesh(buffer)).toEqual([]);
          }
        }
        const all = faces(context);
        if (!c.empty?.includes(lod)) expect(all.length).toBeGreaterThan(0);
        const inside = region(p);
        const outside = all.filter((f) => !f.corners.every(inside));
        expect(outside.map((f) => f.corners)).toEqual([]);
        const allowed = c.faces ?? ((mark: Side) => mark === p.side);
        const astray = all.filter((f) => !allowed(f.mark, f.normal));
        expect(astray).toEqual([]);
      },
    );

    const exempt = solid(p);
    if (exempt) {
      test.each(lods)("makes a closed solid at %s detail", (lod) => {
        expect(unmatched(faces(make(p, lod)), exempt)).toEqual([]);
      });
    }

    if (p.group === "ceiling" && p.kind !== "flat") {
      test.each(lods)(
        "gives each face over an open edge that edge's side at %s detail",
        (lod) => {
          const wrong = faces(make(p, lod)).filter((f) => {
            if (Math.abs(f.normal[2]) > tolerance) return false;
            const edge = p.open.find(({ edge }) => {
              const a = p.outline[edge] as Vec2;
              const b = p.outline[(edge + 1) % p.outline.length] as Vec2;
              return f.corners.every((q) => toSegment(flat(q), a, b) < slack);
            });
            return f.mark !== (edge?.side ?? p.side);
          });
          expect(wrong).toEqual([]);
        },
      );
    }

    if (c.closes && p.group === "shaft") {
      test("closes the shaft towards the outside with opaque faces at reduced detail", () => {
        const towards = p.side === "outside" ? 1 : -1;
        const all = faces(make(p, "reduced")).filter(
          (f) =>
            f.mark === "outside" &&
            f.normal[2] * towards > 0 &&
            (look.materials[f.material]?.opacity ?? 1) === 1,
        );
        const { min, max } = p.bounds;
        for (let x = min[0] + 0.05; x < max[0]; x += 0.1) {
          for (let y = min[1] + 0.05; y < max[1]; y += 0.1) {
            if (!inPolygon([x, y], p.outline)) continue;
            const hit = all.some((f) => covers(f.corners, x, y));
            expect({ x, y, hit }).toEqual({ x, y, hit: true });
          }
        }
      });
    }

    if (c.closes && p.group === "opening") {
      test("closes the hole towards the outside with opaque faces at reduced detail", () => {
        const all = faces(make(p, "reduced")).filter(
          (f) =>
            f.mark === "outside" &&
            (look.materials[f.material]?.opacity ?? 1) === 1,
        );
        const towards = p.side === "outside" ? -1 : 1;
        const profile = p.hole.filling;
        const n = profile.length;
        const cx = profile.reduce((s, q) => s + q[0], 0) / n;
        const cz = profile.reduce((s, q) => s + q[1], 0) / n;
        const samples: Vec2[] = [
          [cx, cz],
          ...profile.map((q): Vec2 => [
            cx + 0.95 * (q[0] - cx),
            cz + 0.95 * (q[1] - cz),
          ]),
        ];
        for (const [x, z] of samples) {
          const hit = all.some(
            (f) => f.normal[1] * towards > 0 && crosses(f.corners, x, z),
          );
          expect({ x, z, hit }).toEqual({ x, z, hit: true });
        }
      });
    }
  });

  test("keeps the frame symmetric where a round window springs from the sill", () => {
    const window = opening("window", round(1, 0.5));
    const glass = faces(make(window, "full"))
      .filter((face) => face.material === "glass")
      .flatMap((face) => face.corners);
    const xs = glass.map(([x]) => x);
    expect(Math.max(...xs)).toBeCloseTo(-Math.min(...xs), 6);
    expect(Math.max(...xs)).toBeLessThan(0.44);
    expect(Math.min(...glass.map(([, , z]) => z))).toBeCloseTo(0.06, 6);
  });

  test("meets the reveals with a leaf where the front and the filling differ in their points", () => {
    const p = cases.find(
      (c) =>
        c.placement.group === "opening" &&
        c.placement.kind === "door" &&
        c.placement.hole.front.length !== c.placement.hole.filling.length,
    )?.placement as OpeningPlacement;
    const front = faces(make(p, "full")).filter(
      (f) => f.material === "door" && f.normal[1] < -0.99,
    );
    const leaf = front.reduce((s, f) => s + area(f.corners), 0);
    const [x0, z0] = p.hole.filling[0] as Vec2;
    const [x1, z1] = p.hole.filling[2] as Vec2;
    const filling = Math.abs((x1 - x0) * (z1 - z0));
    expect(leaf).toBeGreaterThan(filling + 0.01);
  });

  test("fills the bounds of a fixture, with no face under it", () => {
    for (const c of cases) {
      const p = c.placement;
      if (p.group !== "fixture" || p.path || c.empty?.length) continue;
      const all = faces(make(p, "full"));
      const corners = all.flatMap((f) => f.corners);
      for (const k of [0, 2] as const) {
        const values = corners.map((q) => q[k]);
        expect([Math.min(...values), Math.max(...values)]).toEqual([
          expect.closeTo(p.bounds.min[k], 6),
          expect.closeTo(p.bounds.max[k], 6),
        ]);
      }
      expect(all.filter((f) => f.normal[2] < -0.99)).toEqual([]);
    }
  });

  test.each(["groin", "rib"] as const)(
    "raises a %s vault from its corners to its top at the middle of each side",
    (kind) => {
      for (const lod of lods) {
        const points = faces(make(vault(kind, box6), lod)).flatMap(
          (f) => f.corners,
        );
        const heights = (x: number, y: number) =>
          points
            .filter((q) => Math.hypot(q[0] - x, q[1] - y) < tolerance)
            .map((q) => q[2]);
        for (const [x, y] of box6)
          expect(Math.min(...heights(x, y))).toBeCloseTo(3, 5);
        for (const [x, y] of [
          [3, 0],
          [6, 2],
          [3, 4],
          [0, 2],
        ] as const)
          expect(Math.max(...heights(x, y))).toBeCloseTo(5, 5);
      }
    },
  );

  test("closes the rail of a closed run, and sets no post across another", () => {
    const p = cases.find((c) => c.placement.feature === "railing-closed")
      ?.placement as RailingPlacement;
    for (const lod of lods) {
      const all = faces(make(p, lod));
      const corner = all.some(
        (f) => f.normal[2] > 0.99 && covers(f.corners, -0.02, -0.02),
      );
      expect(corner).toBe(true);
      const tops = all
        .filter((f) => f.normal[2] > 0.99 && f.corners[0][2] < 0.99)
        .map((f) => {
          const xs = f.corners.map((q) => q[0]);
          const ys = f.corners.map((q) => q[1]);
          return [Math.min(...xs), Math.min(...ys)] as Vec2;
        })
        .filter((q, i, list) => list.findIndex((r) => near(r, q)) === i);
      const crossing = tops.filter((q, i) =>
        tops.some(
          (r, j) =>
            j !== i &&
            Math.abs(q[0] - r[0]) < 0.05 - tolerance &&
            Math.abs(q[1] - r[1]) < 0.05 - tolerance,
        ),
      );
      expect(crossing).toEqual([]);
    }
  });

  test("makes the same faces each time", () => {
    for (const c of cases) {
      expect(faces(make(c.placement, "full"))).toEqual(
        faces(make(c.placement, "full")),
      );
    }
  });

  test("gives a model that the glTF writer writes and the Khronos validator accepts", async () => {
    const chosen = cases
      .map((c) => c.placement)
      .filter((p) =>
        [
          "door-base-1",
          "window-base-4",
          "roof-pitched-base",
          "support-column",
          "newel-false",
          "vault-dome",
          "fixture-bench",
          "railing-turning",
        ].includes(p.feature),
      )
      .map((p, i) => ({
        ...p,
        frame: { origin: [i * 8, 0, 0] as Vec3, rotation: 30 * i },
      }));
    expect(chosen.length).toBe(8);
    const meshes: Record<string, GrowableMesh> = {};
    const pieces: Piece[] = [];
    for (const p of chosen) {
      const context = make(p as Placement, "full");
      for (const mark of marks) {
        for (const [material, buffer] of Object.entries(context[mark])) {
          if (buffer.indices.length === 0) continue;
          meshes[material] ??= {
            positions: [],
            normals: [],
            uvs: [],
            colours: [],
            indices: [],
          };
          const range = appendMesh(meshes[material], buffer, p.frame);
          pieces.push({
            feature: p.feature,
            part: p.group,
            kind: p.kind,
            material,
            side: mark,
            ...range,
          });
        }
      }
    }
    const model: Model = {
      lod: "full",
      materials: look.materials,
      buffers: Object.fromEntries(
        Object.entries(meshes).map(([k, m]): [string, MeshData] => [
          k,
          freezeMesh(m),
        ]),
      ),
      pieces,
      missing: [],
    };
    const bytes = await writeGltf(model);
    const report = await validateBytes(bytes, {
      format: "glb",
      maxIssues: 0,
    });
    expect(report.issues.messages).toEqual([]);
  });
});

/** The heights at which faces facing `way` in z cross the vertical line through `x`, `y`, each once. */
function heightsAt(
  context: Context,
  x: number,
  y: number,
  way: 1 | -1,
): number[] {
  const out: number[] = [];
  for (const { corners, normal } of faces(context)) {
    if (normal[2] * way < 0.5) continue;
    const [a, b, c] = corners;
    const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (Math.abs(d) < 1e-12) continue;
    const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / d;
    const v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / d;
    if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue;
    const z = u * a[2] + v * b[2] + (1 - u - v) * c[2];
    // A line along the edge two triangles share crosses both.
    if (!out.some((w) => Math.abs(w - z) < 1e-9)) out.push(z);
  }
  return out;
}

describe("the plain look's stairs and beams", () => {
  const flight = (path: Vec3[]): FlightPlacement => ({
    ...common("flight", [0, -0.5, 0], [3.5, 3.5, 3.6], { width: 1 }),
    group: "stair",
    kind: "flight",
    path,
  });

  test.each(lods)(
    "leave the space under a flight open, under a soffit its waist below the roots of its steps, at %s detail",
    (lod) => {
      const made = make(
        flight([
          [0, 0, 0],
          [3, 0, 1.8],
        ]),
        lod,
      );
      // At x = 2 the roots of the steps are at 1.2, and a waist of 0.15 square to a pitch of 3
      // in 1.8 lies 0.175 below them.
      expect(heightsAt(made, 2, 0, -1)).toEqual([expect.closeTo(1.025, 3)]);
      expect(Math.min(...heightsAt(made, 2, 0, 1))).toBeGreaterThan(1.2 - 1e-6);
      // Near its foot, where the soffit would reach below the floor, the flight stands on it.
      expect(heightsAt(made, 0.1, 0, -1)).toEqual([expect.closeTo(0, 6)]);
    },
  );

  test("make a newel's steps as many as each stop gives", () => {
    const made = make(
      {
        ...common("newel-steps", [-0.7, -0.7, 0], [0.7, 0.7, 2.8], {
          diameter: 1.4,
        }),
        group: "stair",
        kind: "newel",
        clockwise: false,
        stops: [
          { height: 0, direction: 0, sweep: 0, steps: 0 },
          { height: 2.8, direction: 0, sweep: 360, steps: 13 },
        ],
      } satisfies NewelPlacement,
      "full",
    );
    const treads = new Set(
      faces(made)
        .filter(({ normal }) => normal[2] > 0.5)
        .map(({ corners }) => corners[0][2].toFixed(4)),
    );
    expect(treads.size).toBe(13);
  });

  test("make a landing a slab as deep as the flights' soffits", () => {
    const made = make(
      flight([
        [0, 0, 0],
        [3, 0, 1.8],
        [3, 3, 3.6],
      ]),
      "full",
    );
    expect(heightsAt(made, 3, 0, -1)).toEqual([expect.closeTo(1.625, 3)]);
    expect(heightsAt(made, 3, 0, 1)).toEqual([expect.closeTo(1.8, 6)]);
  });

  const beamed = (name: string) =>
    make(
      cases.find((c) => c.placement.feature === `ceiling-flat-beamed-${name}`)
        ?.placement as Placement,
      "full",
    );

  test("stop beams at the edge of a hole, and trim the hole on the sides they stop at", () => {
    const made = beamed("hole");
    const inside = faces(made).filter(({ corners }) => {
      const x = (corners[0][0] + corners[1][0] + corners[2][0]) / 3;
      const y = (corners[0][1] + corners[1][1] + corners[2][1]) / 3;
      return x > 2 + 1e-6 && x < 3.2 - 1e-6 && y > 1 + 1e-6 && y < 2.5 - 1e-6;
    });
    expect(inside).toEqual([]);
    // The beam at x = 3 stops at y = 1 and y = 2.5, where trimmers run from the beam at 1.5 to the
    // one at 4.5.
    expect(heightsAt(made, 3, 0.5, -1)).toEqual([expect.closeTo(3.75, 6)]);
    expect(heightsAt(made, 2.5, 0.9, -1)).toEqual([expect.closeTo(3.75, 6)]);
    expect(heightsAt(made, 4, 2.6, -1)).toEqual([expect.closeTo(3.75, 6)]);
    expect(heightsAt(made, 3, 1.75, -1)).toEqual([]);
  });

  test.each(["hole-west", "hole-wall"])(
    "run a trimmer to the wall where no beam passes it, at a %s",
    (name) => {
      const made = beamed(name);
      expect(heightsAt(made, 0.05, 0.9, -1)).toEqual([expect.closeTo(3.75, 6)]);
      expect(heightsAt(made, -0.05, 0.9, -1)).toEqual([]);
      expect(heightsAt(made, 2.5, 2.6, -1)).toEqual([expect.closeTo(3.75, 6)]);
    },
  );

  test("grow an opening to the end of a wall that would bear only part of its trimmer", () => {
    // The hole's south trimmer would straddle the end of the U's west arm at y = 1.
    const holes = [span(1.3, 1.01, 1.8, 1.8)];
    const made = make(
      {
        ...common("ceiling-flat-beamed-corner", [0, 0, 3.5], [6, 4, 4]),
        group: "ceiling",
        kind: "flat",
        variant: "beamed",
        outline: you,
        top: 4,
        holes,
      } satisfies FlatCeilingPlacement,
      "full",
    );
    expect(misframed(you, holes, made)).toEqual([]);
    // The trimmer lies south of y = 1 and runs on to the beam at 3.
    expect(heightsAt(made, 2.5, 0.9, -1)).toEqual([expect.closeTo(3.75, 6)]);
    expect(heightsAt(made, 1.9, 1.005, -1)).toEqual([]);
  });

  test("frame holes whose framing would meet as one opening", () => {
    const made = beamed("holes");
    // The first hole's north trimmer would end in the second hole, so the two are framed as one,
    // with trimmers from the beam at 1.5 to the wall.
    for (const [x, y] of [
      [1.6, 0.9],
      [5.9, 0.9],
      [1.6, 2.6],
      [5.9, 2.6],
    ]) {
      expect(heightsAt(made, x as number, y as number, -1)).toEqual([
        expect.closeTo(3.75, 6),
      ]);
    }
    for (const [x, y] of [
      [3, 1.5],
      [4.5, 2],
      [4.5, 1.2],
    ]) {
      expect(heightsAt(made, x as number, y as number, -1)).toEqual([]);
    }
  });

  test.each(Object.keys(holed))(
    "keep timber out of the holes and rest every beam and trimmer on another or a wall, at %s",
    (name) => {
      expect(misframed(box6, holed[name] as Vec2[][], beamed(name))).toEqual(
        [],
      );
    },
  );

  test("keep timber out of the holes and rest every beam and trimmer on another or a wall, for holes anywhere", () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (const outline of [box6, ell, you, tee] as Vec2[][]) {
      for (let trial = 0; trial < 200; trial++) {
        const holes = Array.from(
          { length: 1 + Math.floor(random() * 6) },
          () => {
            const [x, y] = [random() * 6.4 - 0.4, random() * 4.4 - 0.4];
            return span(
              x,
              y,
              x + 0.3 + random() * 1.2,
              y + 0.3 + random() * 1.2,
            );
          },
        );
        const placement: FlatCeilingPlacement = {
          ...common("ceiling-flat-beamed-random", [0, 0, 3.5], [6, 4, 4]),
          group: "ceiling",
          kind: "flat",
          variant: "beamed",
          outline,
          top: 4,
          holes,
        };
        const found = misframed(outline, holes, make(placement, "full"));
        expect({ holes, found }).toEqual({ holes, found: [] });
      }
    }
  });
});
