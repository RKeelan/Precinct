import { describe, expect, test } from "bun:test";
import { HemisphereLight, OrthographicCamera, Vector3 } from "three";
import {
  boundsOf,
  frameBounds,
  litScene,
  setAspect,
  sightOf,
  toPlot,
  toWorld,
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

  test("stands clear of what lies within reach of the centre, in any direction", () => {
    const corners = boundsOf(
      [toWorld(0, 0, 0), toWorld(2, 2, 2)],
      0,
    ) as Vector3[];
    const camera = new OrthographicCamera();
    const near = frameBounds(camera, corners, sightOf(45, -45, 0), 1);
    const scale = camera.top;
    const distance = camera.position.distanceTo(near);
    expect(camera.far - distance).toBeLessThan(10);

    const centre = frameBounds(camera, corners, sightOf(45, -45, 0), 1, 30);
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
