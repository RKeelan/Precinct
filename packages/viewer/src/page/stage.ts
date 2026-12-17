/** The page's scene without a browser: its fill light and the outside view that frames a model. */

import {
  Box3,
  Color,
  DirectionalLight,
  HemisphereLight,
  MathUtils,
  type Object3D,
  type PerspectiveCamera,
  Scene,
  Sphere,
  Vector3,
} from "three";

/** The colour behind the model, which the page's background matches. */
export const sky = new Color(0xc9d6e0);

/**
 * A scene lit by a flat fill light: an even light from the sky and the ground, with a weak light
 * from one side so that faces turned different ways read apart. It casts no shadows.
 */
export function litScene(): Scene {
  const scene = new Scene();
  scene.background = sky;
  scene.add(new HemisphereLight(0xffffff, 0x8c8577, 2.2));
  const side = new DirectionalLight(0xffffff, 1.2);
  side.position.set(-0.6, 1, 0.8);
  scene.add(side);
  return scene;
}

/** The direction from the model to the camera of the outside view: from above one corner. */
const outside = new Vector3(1, 0.7, 1.2).normalize();

/**
 * Places a camera to see the whole of a model from outside, from above one corner, and returns the
 * point it looks at. The camera's aspect must be set first.
 */
export function frame(camera: PerspectiveCamera, model: Object3D): Vector3 {
  const sphere = new Box3()
    .setFromObject(model)
    .getBoundingSphere(new Sphere());
  const radius = Math.max(sphere.radius, 1);
  const vertical = MathUtils.degToRad(camera.fov) / 2;
  const horizontal = Math.atan(Math.tan(vertical) * camera.aspect);
  const distance = (radius / Math.sin(Math.min(vertical, horizontal))) * 1.05;
  camera.position.copy(sphere.center).addScaledVector(outside, distance);
  camera.near = distance / 1000;
  camera.far = distance * 10;
  camera.lookAt(sphere.center);
  camera.updateProjectionMatrix();
  return sphere.center.clone();
}
