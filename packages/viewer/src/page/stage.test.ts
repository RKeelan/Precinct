import { describe, expect, test } from "bun:test";
import {
  Box3,
  BoxGeometry,
  Frustum,
  HemisphereLight,
  Matrix4,
  Mesh,
  PerspectiveCamera,
  Vector3,
} from "three";
import { frame, litScene } from "./stage.ts";

describe("litScene", () => {
  test("lights the scene with a fill light from the sky and ground", () => {
    const scene = litScene();
    expect(
      scene.children.some((child) => child instanceof HemisphereLight),
    ).toBe(true);
  });
});

describe("frame", () => {
  for (const aspect of [16 / 9, 9 / 19]) {
    test(`keeps the whole model in view at an aspect of ${aspect.toFixed(2)}`, () => {
      const model = new Mesh(new BoxGeometry(6, 9, 16));
      model.position.set(3, 4.5, -8);
      model.updateMatrixWorld();
      const camera = new PerspectiveCamera(45, aspect);
      const target = frame(camera, model);

      expect(target.distanceTo(new Vector3(3, 4.5, -8))).toBeLessThan(1e-9);
      expect(camera.position.y).toBeGreaterThan(target.y);
      camera.updateMatrixWorld();
      const frustum = new Frustum().setFromProjectionMatrix(
        new Matrix4().multiplyMatrices(
          camera.projectionMatrix,
          camera.matrixWorldInverse,
        ),
      );
      const box = new Box3().setFromObject(model);
      for (const x of [box.min.x, box.max.x]) {
        for (const y of [box.min.y, box.max.y]) {
          for (const z of [box.min.z, box.max.z]) {
            expect(frustum.containsPoint(new Vector3(x, y, z))).toBe(true);
          }
        }
      }
    });
  }
});
