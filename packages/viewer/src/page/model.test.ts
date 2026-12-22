import { describe, expect, spyOn, test } from "bun:test";
import {
  BufferAttribute,
  BufferGeometry,
  Group,
  type Material,
  Mesh,
  type MeshBasicMaterial,
  MeshStandardMaterial,
} from "three";
import { Cut, LoadedModel } from "./model.ts";
import { hiddenBy } from "./cut.ts";

/**
 * A model of one mesh with two pieces, as GLTFLoader gives Precinct's glTF file: a floor of two
 * triangles at a height of 1 and a wall of one triangle reaching 4, the mesh raised by 1.
 */
function loaded() {
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    "position",
    new BufferAttribute(
      new Float32Array([0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 3, 0]),
      3,
    ),
  );
  geometry.setIndex(
    new BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3, 0, 4, 1]), 1),
  );
  const mesh = new Mesh(geometry, new MeshStandardMaterial());
  mesh.position.y = 1;
  mesh.userData.pieces = [
    ["hall", "floor", "inside", 0, 6],
    ["hall:0", "wall", "inside", 6, 3, "plain/panel"],
  ];
  const root = new Group();
  root.add(mesh);
  return { root, mesh, model: new LoadedModel(root) };
}

describe("LoadedModel", () => {
  test("lists the pieces with the height of each one's top in the world", () => {
    const { model } = loaded();
    expect(
      model.pieces.map(({ feature, part, kind, top }) => ({
        feature,
        part,
        kind,
        top,
      })),
    ).toEqual([
      { feature: "hall", part: "floor", kind: undefined, top: 1 },
      { feature: "hall:0", part: "wall", kind: "plain/panel", top: 4 },
    ]);
  });

  test("gives the triangles of the pieces it keeps in the world, as first loaded", () => {
    const { model } = loaded();
    // Drawing only the floor rewrites the mesh's indices, but not the triangles it gives.
    model.show((piece) => piece.part === "floor");
    const triangles = [...model.triangles((piece) => piece.part === "wall")];
    expect(triangles).toHaveLength(1);
    expect(triangles[0]?.map((v) => v.toArray())).toEqual([
      [0, 1, 0],
      [0, 4, 0],
      [1, 1, 0],
    ]);
  });

  test("draws the pieces it keeps and leaves the others out", () => {
    const { model, mesh } = loaded();
    model.show((piece) => piece.part === "wall");
    expect(mesh.geometry.drawRange.count).toBe(3);
    expect([...(mesh.geometry.index?.array ?? []).slice(0, 3)]).toEqual([
      0, 4, 1,
    ]);
    expect(mesh.visible).toBe(true);

    model.show(() => false);
    expect(mesh.visible).toBe(false);

    model.show(() => true);
    expect(mesh.geometry.drawRange.count).toBe(9);
    expect([...(mesh.geometry.index?.array ?? [])]).toEqual([
      0, 1, 2, 0, 2, 3, 0, 4, 1,
    ]);
  });

  test("gives the points of the pieces it keeps in the world", () => {
    const { model } = loaded();
    const points = [...model.points((piece) => piece.part === "wall")];
    expect(points.map((p) => p.toArray())).toEqual([
      [0, 1, 0],
      [0, 4, 0],
      [1, 1, 0],
    ]);
  });
});

describe("LoadedModel's regions", () => {
  test("reuses a cut when only distant wall regions change", () => {
    const { model, mesh } = loaded();
    const remnant = model.remnants.get(mesh) as Mesh;
    const local = {
      plan: [
        [0.5, -2],
        [2, -2],
        [2, 2],
        [0.5, 2],
      ],
    } as const;
    const distant = {
      plan: [
        [3, 0],
        [4, 0],
        [4, 2],
        [3, 2],
      ],
    } as const;
    model.show(
      () => true,
      [local],
      () => true,
    );
    const first = remnant.geometry;
    let freed = false;
    first.addEventListener("dispose", () => {
      freed = true;
    });
    model.show(
      () => true,
      [distant, structuredClone(local)],
      () => true,
    );
    expect(remnant.geometry).toBe(first);
    expect(freed).toBe(false);
    model.show(
      () => true,
      [distant, { ...local, base: 2 }],
      () => true,
    );
    expect(freed).toBe(true);
    expect(remnant.geometry).not.toBe(first);
    expect(mesh.geometry.drawRange.count).toBe(6);
    model.dispose();
  });

  test("a wall cut leaves the cached floor in the same material intact", () => {
    const { model, mesh } = loaded();
    const floor = {
      plan: [
        [0.5, -2],
        [2, -2],
        [2, 2],
        [0.5, 2],
      ],
      features: ["hall"],
    } as const;
    const wall = { plan: [], features: ["hall:0"], base: 2 } as const;
    const remnant = model.remnants.get(mesh) as Mesh;
    model.show(() => true, [floor]);
    const positions = remnant.geometry.getAttribute("position").array;
    const reads = spyOn(
      mesh.geometry.getAttribute("position") as BufferAttribute,
      "getComponent",
    );
    try {
      model.show(() => true, [wall, floor]);
      const vertices = new Set(reads.mock.calls.map(([index]) => index));
      expect(vertices).toEqual(new Set([0, 4, 1]));
      expect(mesh.geometry.drawRange.count).toBe(0);
      const combined = remnant.geometry.getAttribute("position").array;
      expect(combined.length).toBeGreaterThan(positions.length);
      expect([...combined.slice(0, positions.length)]).toEqual([...positions]);
    } finally {
      reads.mockRestore();
      model.dispose();
    }
  });

  test("changing the piece selector also changes which plan regions apply", () => {
    const { model, mesh } = loaded();
    const regions = [
      { plan: [], features: ["hall:0"], base: 2 },
      {
        plan: [
          [-1, -2],
          [2, -2],
          [2, 2],
          [-1, 2],
        ],
      },
    ] as const;
    const remnant = model.remnants.get(mesh) as Mesh;
    model.show(
      () => true,
      regions,
      () => true,
    );
    expect(remnant.visible).toBe(false);
    model.show(
      () => true,
      regions,
      (p) => p.part === "floor",
    );
    expect(remnant.visible).toBe(true);
    expect(mesh.geometry.drawRange.count).toBe(0);
    model.dispose();
  });
  test("keeps the wall below a neighbour's cut when hiding the exposed part above it", () => {
    for (const neighbour of [0, 1.5, 2, 3.5, 5]) {
      const { model, mesh } = loaded();
      const hidden = hiddenBy(
        [
          {
            features: ["hall:0"],
            normal: [0, -1],
            owner: "hall",
            far: "neighbour",
            base: 0,
            top: 5,
          },
        ],
        null,
        [0, -1],
        (owner) => (owner === "neighbour" ? neighbour : undefined),
      );
      model.show(() => true, hidden.regions);
      const remnant = model.remnants.get(mesh) as Mesh;
      const position = remnant.geometry.getAttribute("position");
      if (neighbour < 1) {
        expect(mesh.geometry.drawRange.count).toBe(6);
        expect(remnant.visible).toBe(false);
      } else if (neighbour < 4) {
        expect(mesh.geometry.drawRange.count).toBe(6);
        expect(remnant.visible).toBe(true);
        const top = Math.max(
          ...Array.from(
            { length: position.count },
            (_, i) => position.getY(i) + mesh.position.y,
          ),
        );
        expect(top).toBeCloseTo(neighbour);
      } else {
        expect(mesh.geometry.drawRange.count).toBe(9);
        expect(remnant.visible).toBe(false);
      }
      model.dispose();
    }
  });
  test("cuts away what lies within a region of the pieces it picks, keeping the rest", () => {
    const { model, mesh } = loaded();
    const remnant = model.remnants.get(mesh) as Mesh;
    // The floor runs from 0 to 1 in x and 0 to 1 in plan y (the world's −z); the region takes x
    // from 0.5 on.
    const region = {
      plan: [
        [0.5, -2],
        [2, -2],
        [2, 2],
        [0.5, 2],
      ] as [number, number][],
    };
    model.show(
      () => true,
      [region],
      (piece) => piece.part === "floor",
    );
    // The wall, not picked, is drawn whole; the floor's two triangles are cut.
    expect(mesh.geometry.drawRange.count).toBe(3);
    expect(remnant.visible).toBe(true);
    const position = remnant.geometry.getAttribute("position");
    for (let i = 0; i < position.count; i++) {
      expect(position.getX(i)).toBeLessThanOrEqual(0.5 + 1e-6);
    }
    let area = 0;
    for (let i = 0; i < position.count; i += 3) {
      const [a, b, c] = [i, i + 1, i + 2].map(
        (k) => [position.getX(k), position.getZ(k)] as const,
      ) as [
        readonly [number, number],
        readonly [number, number],
        readonly [number, number],
      ];
      area +=
        Math.abs(
          (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
        ) / 2;
    }
    expect(area).toBeCloseTo(0.5);

    model.show(() => true);
    expect(mesh.geometry.drawRange.count).toBe(9);
    expect(remnant.visible).toBe(false);
  });

  test("cuts only between a region's heights", () => {
    const { model, mesh } = loaded();
    const plan: [number, number][] = [
      [-1, -2],
      [2, -2],
      [2, 2],
      [-1, 2],
    ];
    // The floor lies at a height of 1, the wall from 1 to 4.
    model.show(
      () => true,
      [{ plan, base: 2 }],
      () => true,
    );
    expect(mesh.geometry.drawRange.count).toBe(6);
    const position = model.remnants
      .get(mesh)
      ?.geometry.getAttribute("position");
    // What is left of the wall below the region is a trapezoid of two triangles.
    expect(position?.count).toBe(6);
    for (let i = 0; i < (position?.count ?? 0); i++) {
      expect(position?.getY(i)).toBeLessThanOrEqual(1 + 1e-6);
    }
    model.show(
      () => true,
      [{ plan, top: 0.5 }],
      () => true,
    );
    expect(mesh.geometry.drawRange.count).toBe(9);
  });

  test("makes nothing new when it shows the same again, and frees what it made", () => {
    const { model, mesh } = loaded();
    const remnant = model.remnants.get(mesh) as Mesh;
    const regions = [
      {
        plan: [
          [0.5, -2],
          [2, -2],
          [2, 2],
          [0.5, 2],
        ] as [number, number][],
      },
    ];
    model.show(
      () => true,
      regions,
      () => true,
    );
    const first = remnant.geometry;
    model.show(() => true);
    model.show(
      () => true,
      regions,
      () => true,
    );
    expect(remnant.geometry).toBe(first);
    let freed = false;
    first.addEventListener("dispose", () => {
      freed = true;
    });
    model.dispose();
    expect(freed).toBe(true);
  });
});

describe("Cut", () => {
  test("moving a cut updates the plane without invalidating the shader", () => {
    const { model, mesh } = loaded();
    const cut = new Cut(model);
    const material = mesh.material as Material;
    cut.set(2, true);
    const version = material.version;
    cut.set(3, true);
    expect(material.clippingPlanes?.[0]?.constant).toBeCloseTo(3);
    expect(material.version).toBe(version);
    cut.set(undefined, false);
    expect(material.version).toBeGreaterThan(version);
    expect(material.clippingPlanes).toBeNull();
    cut.dispose();
    model.dispose();
  });
  test("partitions a shared material by owner and keeps each remnant and back on its owner's plane", () => {
    const { root, mesh, model: original } = loaded();
    const heights = new Map([
      ["hall", 2],
      ["hall:0", 3],
    ]);
    const model = new LoadedModel(root, (feature) => feature);
    const cut = new Cut(model);
    expect(mesh.geometry.drawRange.count).toBe(0);
    expect([...model.points(() => true)]).toEqual([
      ...original.points(() => true),
    ]);
    model.show(
      () => true,
      [
        {
          plan: [
            [0.5, -2],
            [2, -2],
            [2, 2],
            [0.5, 2],
          ],
        },
      ],
      () => true,
    );
    cut.set((owner) => heights.get(owner ?? ""), true);
    const planes = new Set();
    for (const piece of model.pieces) {
      const remnant = model.remnants.get(piece.mesh) as Mesh;
      const plane = (piece.mesh.material as Material).clippingPlanes?.[0];
      planes.add(plane);
      expect(plane?.constant).toBeCloseTo(heights.get(piece.feature) as number);
      expect(remnant.visible).toBe(true);
      for (const surface of [piece.mesh, remnant]) {
        const back = surface.children[0] as Mesh;
        expect(back.visible).toBe(true);
        expect(back.geometry).toBe(surface.geometry);
        expect((surface.material as Material).clippingPlanes?.[0]).toBe(plane);
        expect((back.material as Material).clippingPlanes?.[0]).toBe(plane);
      }
    }
    expect(planes.size).toBe(2);
    expect(
      [
        ...model.points(
          () => true,
          (owner) => heights.get(owner ?? ""),
        ),
      ].map((point) => point.y),
    ).toContain(3);
    cut.set(undefined, false);
    for (const mesh of model.meshes) {
      expect((mesh.material as Material).clippingPlanes).toBeNull();
      expect(mesh.children[0]?.visible).toBe(false);
    }
  });

  test("clips every material at the plane, just below its height, and draws the backs of faces", () => {
    const { model, mesh } = loaded();
    const cut = new Cut(model);
    const material = mesh.material as Material;
    const back = mesh.children[0] as Mesh;
    const backMaterial = back.material as MeshBasicMaterial;
    expect(backMaterial.polygonOffset).toBe(true);
    expect(backMaterial.polygonOffsetFactor).toBe(1);

    cut.set(2, false);
    expect(material.clippingPlanes).toEqual([cut.plane]);
    expect(cut.plane.constant).toBeLessThan(2);
    expect(cut.plane.constant).toBeGreaterThan(1.99);
    expect(back.visible).toBe(true);

    cut.set(undefined, true);
    expect(material.clippingPlanes).toBeNull();
    expect(back.visible).toBe(true);

    cut.set(undefined, false);
    expect(back.visible).toBe(false);
  });

  test("draws the backs of a remnant's latest geometry", () => {
    const { model, mesh } = loaded();
    const cut = new Cut(model);
    const remnant = model.remnants.get(mesh) as Mesh;
    model.show(
      () => true,
      [
        {
          plan: [
            [0.5, -2],
            [2, -2],
            [2, 2],
            [0.5, 2],
          ],
        },
      ],
      () => true,
    );
    cut.set(2, false);
    expect((remnant.children[0] as Mesh).geometry).toBe(remnant.geometry);
  });

  test("draws no backs for glass and water, which are seen through", () => {
    const { model, mesh } = loaded();
    (mesh.material as Material).transparent = true;
    const cut = new Cut(model);
    expect(mesh.children).toEqual([]);
    cut.set(2, false);
    expect((mesh.material as Material).clippingPlanes).toEqual([cut.plane]);
  });

  test("takes away the backs it made", () => {
    const { model, mesh } = loaded();
    const cut = new Cut(model);
    cut.dispose();
    expect(mesh.children).toEqual([]);
  });
});
