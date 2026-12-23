import { describe, expect, test } from "bun:test";
import {
  HemisphereLight,
  OrthographicCamera,
  PerspectiveCamera,
  Vector3,
} from "three";
import {
  boundsOf,
  boxOf,
  frameBounds,
  framePerspective,
  holds,
  placeLooking,
  litScene,
  setAspect,
  sightOf,
  toPlot,
  toWorld,
  verticalPlan,
} from "./stage.ts";

const near = (a: Vector3, b: Vector3) =>
  expect(a.distanceTo(b)).toBeLessThan(1e-6);

describe("litScene", () => {
  test("lights the scene with a fill light from the sky and ground", () => {
    const scene = litScene();
    expect(
      scene.children.some((child) => child instanceof HemisphereLight),
    ).toBe(true);
  });
});

test.each([0, 35, 90, 180, 270])(
  "floor plan looks vertically down with heading %d",
  (heading) => {
    const target = new Vector3(8, 2, 4);
    const orbit = new OrthographicCamera(-4, 4, 2, -2);
    orbit.position.copy(target).addScaledVector(sightOf(heading, -90, 0), -12);
    orbit.lookAt(target);
    orbit.zoom = 2;
    orbit.updateProjectionMatrix();
    const plan = verticalPlan(new OrthographicCamera(), orbit, target);
    near(plan.getWorldDirection(new Vector3()), new Vector3(0, -1, 0));
    near(
      new Vector3(0, 1, 0).applyQuaternion(plan.quaternion),
      sightOf(heading, 0, 0),
    );
    expect(plan.projectionMatrix.elements).toEqual(
      orbit.projectionMatrix.elements,
    );
  },
);

describe("toWorld and toPlot", () => {
  test("turn the plot's z up into the world's y up and back", () => {
    near(toWorld(1, 2, 3), new Vector3(1, 3, -2));
    expect(toPlot(new Vector3(1, 3, -2))).toEqual([1, 2, 3]);
  });
});

describe("sightOf", () => {
  test("looks along the facing in plan, pitched down", () => {
    near(
      sightOf(0, -45, 0),
      toWorld(Math.SQRT1_2, 0, -Math.SQRT1_2).normalize(),
    );
  });

  test("turns the facing by the subject's rotation", () => {
    const [x, y] = toPlot(sightOf(0, 0, 90));
    expect(x).toBeCloseTo(0);
    expect(y).toBeCloseTo(1);
  });

  test("tilts a camera looking straight down a hair towards its facing", () => {
    const [x, y, z] = toPlot(sightOf(90, -90, 0));
    expect(z).toBeCloseTo(-1);
    expect(Math.abs(x)).toBeLessThan(1e-9);
    expect(y).toBeGreaterThan(0);
  });
});

describe("boundsOf", () => {
  const points = [toWorld(0, 0, 0), toWorld(4, 2, 6), toWorld(1, 1, -2)];

  test("holds the points in a box on the plot's axes", () => {
    const corners = boundsOf(points, 0) as Vector3[];
    expect(corners).toHaveLength(8);
    const plot = corners.map(toPlot);
    expect(Math.min(...plot.map((p) => p[0]))).toBeCloseTo(0);
    expect(Math.max(...plot.map((p) => p[0]))).toBeCloseTo(4);
    expect(Math.max(...plot.map((p) => p[1]))).toBeCloseTo(2);
    expect(Math.min(...plot.map((p) => p[2]))).toBeCloseTo(-2);
    expect(Math.max(...plot.map((p) => p[2]))).toBeCloseTo(6);
  });

  test("lowers its top to a cut", () => {
    const plot = (boundsOf(points, 0, 1) as Vector3[]).map(toPlot);
    expect(Math.max(...plot.map((p) => p[2]))).toBeCloseTo(1);
  });

  test("lies on the axes of a turned frame", () => {
    const square = [toWorld(1, 0, 0), toWorld(0, 1, 0), toWorld(-1, 0, 0)];
    const plot = (boundsOf(square, 45) as Vector3[]).map(toPlot);
    // The square's corners lie on the box's sides, so it holds them without growing.
    for (const p of plot) expect(Math.hypot(p[0], p[1])).toBeLessThan(1.01);
  });

  test("is undefined without points", () => {
    expect(boundsOf([], 0)).toBeUndefined();
  });
});

describe("frameBounds", () => {
  for (const aspect of [16 / 9, 9 / 19]) {
    test(`keeps every corner inside the margin at an aspect of ${aspect.toFixed(2)}`, () => {
      const corners = boundsOf(
        [toWorld(0, 0, 0), toWorld(6, 11, 8)],
        0,
      ) as Vector3[];
      const camera = new OrthographicCamera();
      const sight = sightOf(45, -45, 0);
      const centre = frameBounds(camera, corners, sight, aspect);

      near(centre, toWorld(3, 5.5, 4));
      camera.updateMatrixWorld();
      const margin = 0.05 * Math.min(aspect, 1);
      let fills = 0;
      for (const corner of corners) {
        const p = corner.clone().project(camera);
        // Normalized device coordinates run from −1 to 1 across the image.
        expect(Math.abs(p.x) * (aspect / 2)).toBeLessThanOrEqual(
          aspect / 2 - margin + 1e-9,
        );
        expect(Math.abs(p.y) / 2).toBeLessThanOrEqual(0.5 - margin + 1e-9);
        expect(Math.abs(p.z)).toBeLessThan(1);
        fills = Math.max(
          fills,
          Math.abs(p.x) * (aspect / 2) - (aspect / 2 - margin),
          Math.abs(p.y) / 2 - (0.5 - margin),
        );
      }
      // The image is as large as it can be: some corner touches the margin.
      expect(fills).toBeCloseTo(0);
    });
  }

  test("stands clear of everything drawn, in any direction", () => {
    const corners = boundsOf(
      [toWorld(0, 0, 0), toWorld(2, 2, 2)],
      0,
    ) as Vector3[];
    const camera = new OrthographicCamera();
    const near = frameBounds(camera, corners, sightOf(45, -45, 0), 1);
    const scale = camera.top;
    const distance = camera.position.distanceTo(near);
    expect(camera.far - distance).toBeLessThan(10);

    const centre = frameBounds(camera, corners, sightOf(45, -45, 0), 1, [
      near.clone().add(new Vector3(30, 0, 0)),
    ]);
    // The scale is the bounds', but nothing within 30 of the centre is behind the camera or
    // beyond its far plane, whichever way it turns.
    expect(camera.top).toBeCloseTo(scale);
    const standing = camera.position.distanceTo(centre);
    expect(standing).toBeGreaterThan(30);
    expect(camera.far - standing).toBeGreaterThan(30);
  });
});

describe("setAspect", () => {
  test("keeps the image's height and widens it", () => {
    const camera = new OrthographicCamera(-1, 1, 2, -2);
    setAspect(camera, 2);
    expect(camera.left).toBe(-4);
    expect(camera.right).toBe(4);
    expect(camera.top).toBe(2);
  });
});

describe("boxOf and holds", () => {
  const points = [toWorld(0, 0, 0), toWorld(4, 2, 3)];

  test("hold the points of the box, to a millimetre, and no others", () => {
    const box = boxOf(points, 0, 2);
    expect(box).toEqual({ rotation: 0, min: [0, 0, 0], max: [4, 2, 2] });
    if (box === undefined) return;
    expect(holds(box, [2, 1, 1])).toBe(true);
    expect(holds(box, [4.0005, 2, 2])).toBe(true);
    expect(holds(box, [2, 1, 2.5])).toBe(false);
    expect(holds(box, [-0.1, 1, 1])).toBe(false);
  });

  test("lie on the axes of a turned frame", () => {
    const box = boxOf(points, 90);
    if (box === undefined) throw new Error("no box");
    expect(box.min[0]).toBeCloseTo(0);
    expect(box.max[0]).toBeCloseTo(2);
    expect(box.min[1]).toBeCloseTo(-4);
    expect(holds(box, [3, 1, 1])).toBe(true);
    expect(holds(box, [3, 3, 1])).toBe(false);
  });

  test("give no box for no points", () => {
    expect(boxOf([], 0)).toBeUndefined();
  });
});

describe("framePerspective", () => {
  const subjects = {
    precinct: [60, 45, 20],
    flat: [40, 30, 0],
    tower: [8, 8, 40],
    tiny: [0.5, 0.3, 0.4],
  } as const;
  const boxOfSize = ([x, y, z]: readonly [number, number, number]) =>
    boundsOf([toWorld(3, -7, 0), toWorld(3 + x, y - 7, z)], 0) as Vector3[];

  for (const [name, size] of Object.entries(subjects)) {
    test.each([1280 / 755, 390 / 737, 1])(
      `centres a ${name} subject and fills the image to the margin at an aspect of %d`,
      (aspect) => {
        const corners = boxOfSize(size);
        for (const facing of [45, 90, 200]) {
          for (const pitch of [-89.999, -60, -30, -5, 20]) {
            const state = `facing ${facing}, pitch ${pitch}`;
            const camera = new PerspectiveCamera(50, 1);
            const sight = sightOf(facing, pitch, 0);
            const target = framePerspective(camera, corners, sight, aspect);
            expect(camera.aspect).toBe(aspect);
            // The camera keeps its direction, and turns about a point ahead of it.
            near(camera.getWorldDirection(new Vector3()), sight);
            near(target.clone().sub(camera.position).normalize(), sight);

            const image = corners.map((corner) => {
              const p = corner.clone().project(camera);
              expect(Math.abs(p.z), state).toBeLessThan(1);
              // In shares of the image's height, from its centre.
              return [(p.x * aspect) / 2, p.y / 2] as const;
            });
            const margin = 0.05 * Math.min(aspect, 1);
            const gaps = ([aspect, 1] as const).map((length, axis) => {
              const along = image.map((p) => p[axis] as number);
              const [low, high] = [Math.min(...along), Math.max(...along)];
              expect(low + high, state).toBeCloseTo(0, 6);
              return length / 2 - high - margin;
            });
            expect(Math.min(...gaps), state).toBeCloseTo(0, 6);
          }
        }
      },
    );
  }

  test("turns about the upright line through the subject's centre", () => {
    const corners = boxOfSize([20, 20, 30]);
    for (const pitch of [-60, -30, -5]) {
      const camera = new PerspectiveCamera(50, 1);
      const sight = sightOf(45, pitch, 0);
      const target = framePerspective(camera, corners, sight, 1.7);
      expect(target.x).toBeCloseTo(13);
      expect(target.z).toBeCloseTo(-3);
    }
  });

  test("turns about a point no lower than the ground", () => {
    const camera = new PerspectiveCamera(50, 1);
    const sight = sightOf(45, -30, 0);
    const heightFor = (z0: number, z1: number) =>
      framePerspective(
        camera,
        boundsOf([toWorld(0, 0, z0), toWorld(60, 60, z1)], 0) as Vector3[],
        sight,
        1.7,
      ).y;
    // The ground is the plot's zero over a cellar, and a raised subject's own foot.
    expect(heightFor(0, 10)).toBeCloseTo(0);
    expect(heightFor(-3, 10)).toBeCloseTo(0);
    expect(heightFor(5, 15)).toBeCloseTo(5);
  });

  test("stands clear of a subject without extent, or without bounds", () => {
    const camera = new PerspectiveCamera(50, 1);
    const sight = sightOf(45, -30, 0);
    for (const corners of [[], [new Vector3()]]) {
      near(framePerspective(camera, corners, sight, 1), new Vector3());
      expect(camera.position.length()).toBeGreaterThan(camera.near);
    }
  });
});

describe("placeLooking", () => {
  test("stands a camera at a point, looking at another, upright", () => {
    const camera = new PerspectiveCamera();
    placeLooking(camera, new Vector3(0, 2, 5), new Vector3(0, 2, 0));
    near(camera.position, new Vector3(0, 2, 5));
    near(camera.getWorldDirection(new Vector3()), new Vector3(0, 0, -1));
  });
});
