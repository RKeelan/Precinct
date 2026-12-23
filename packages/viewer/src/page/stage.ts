/** The page's scene without a browser: its fill light, and the cameras of its views. */

import {
  Color,
  DirectionalLight,
  HemisphereLight,
  MathUtils,
  type OrthographicCamera,
  type PerspectiveCamera,
  Scene,
  Vector3,
} from "three";
import type { View } from "./cut.ts";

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

/**
 * The facing and pitch, in the subject's frame, each view other than the walk takes until a saved
 * camera or the user moves it. The views from outside all start the same way.
 */
export const VIEW_CAMERAS: Record<
  Exclude<View, "walk">,
  { facing: number; pitch: number }
> = {
  whole: { facing: 45, pitch: -30 },
  parallel: { facing: 45, pitch: -30 },
  "floor-plan": { facing: 90, pitch: -90 },
  "three-quarters": { facing: 45, pitch: -45 },
  free: { facing: 45, pitch: -30 },
};

/**
 * A point or direction in the plot's frame, z up, in the page's world, which is glTF's frame, y
 * up: (x, y, z) becomes (x, z, −y), as the glTF writer turns it.
 */
export function toWorld(x: number, y: number, z: number): Vector3 {
  return new Vector3(x, z, -y);
}

/** A point or direction in the page's world in the plot's frame, z up. */
export function toPlot(v: Vector3): [number, number, number] {
  return [v.x, -v.z, v.y];
}

/** Copies a near-vertical orbit camera's framing and heading to a vertical camera. */
export function verticalPlan(
  plan: OrthographicCamera,
  orbit: OrthographicCamera,
  target: Vector3,
) {
  plan.copy(orbit);
  plan.position.x = target.x;
  plan.position.z = target.z;
  plan.up.set(0, 1, 0).applyQuaternion(orbit.quaternion).setY(0).normalize();
  plan.lookAt(target);
  return plan;
}

/**
 * The line of sight of a camera that looks in plan at `facing` degrees, in a subject's frame
 * turned `rotation` degrees in the plot's, pitched `pitch` degrees above the horizontal. A camera
 * that looks straight down is tilted a hair towards its facing, so that the top of its image lies
 * that way.
 */
export function sightOf(
  facing: number,
  pitch: number,
  rotation: number,
): Vector3 {
  const a = MathUtils.degToRad(facing + rotation);
  const p = MathUtils.degToRad(Math.max(pitch, -89.999));
  return toWorld(
    Math.cos(p) * Math.cos(a),
    Math.cos(p) * Math.sin(a),
    Math.sin(p),
  ).normalize();
}

/**
 * An upright box on the axes of a subject's frame, turned `rotation` degrees in the plot's: its
 * least and greatest coordinates on those axes, with heights in the plot's z.
 */
export interface Box {
  rotation: number;
  min: [number, number, number];
  max: [number, number, number];
}

/** A point of the plot's frame and z on the axes of a frame turned `rotation` degrees in it. */
function turnedInto(
  [x, y, z]: readonly [number, number, number],
  rotation: number,
): [number, number, number] {
  const c = Math.cos(MathUtils.degToRad(rotation));
  const s = Math.sin(MathUtils.degToRad(rotation));
  return [x * c + y * s, -x * s + y * c, z];
}

/**
 * The smallest upright box on the axes of a subject's frame, turned `rotation` degrees in the
 * plot's, that holds these points of the world, with its top no higher than `top` in the plot's
 * z where a cut gives one. Undefined where there are no points.
 */
export function boxOf(
  points: Iterable<Vector3>,
  rotation: number,
  top = Number.POSITIVE_INFINITY,
): Box | undefined {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const point of points) {
    const uvz = turnedInto(toPlot(point), rotation);
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i] as number, uvz[i] as number);
      max[i] = Math.max(max[i] as number, uvz[i] as number);
    }
  }
  if (!Number.isFinite(min[0])) return undefined;
  max[2] = Math.max(min[2], Math.min(max[2], top));
  return { rotation, min, max };
}

/** Whether a box holds a point of the plot's frame and z, to within a millimetre. */
export function holds(
  box: Box,
  point: readonly [number, number, number],
): boolean {
  const uvz = turnedInto(point, box.rotation);
  return uvz.every(
    (value, i) =>
      value >= (box.min[i] as number) - 0.001 &&
      value <= (box.max[i] as number) + 0.001,
  );
}

/**
 * The corners, in the world, of the smallest upright box on the axes of a subject's frame, turned
 * `rotation` degrees in the plot's, that holds these points of the world, with its top no higher
 * than `top` in the plot's z where a cut gives one. Undefined where there are no points.
 */
export function boundsOf(
  points: Iterable<Vector3>,
  rotation: number,
  top = Number.POSITIVE_INFINITY,
): Vector3[] | undefined {
  const box = boxOf(points, rotation, top);
  if (box === undefined) return undefined;
  const { min, max } = box;
  const c = Math.cos(MathUtils.degToRad(rotation));
  const s = Math.sin(MathUtils.degToRad(rotation));
  const corners: Vector3[] = [];
  for (const u of [min[0], max[0]] as number[]) {
    for (const v of [min[1], max[1]] as number[]) {
      for (const z of [min[2], max[2]] as number[]) {
        corners.push(toWorld(u * c - v * s, u * s + v * c, z));
      }
    }
  }
  return corners;
}

/** The margin between the bounds and each side of the image, as a share of its shorter side. */
const MARGIN = 0.05;

/**
 * Places an orthographic camera to look along `sight` through the centre of the bounds, as large
 * in scale as it can be with every corner inside the image, clear of each side by 5% of the
 * image's shorter side, and returns the centre. The camera's image has the given aspect. It
 * stands back far enough, and sees far enough, that none of the points `drawn` is clipped as it
 * turns about the centre.
 */
export function frameBounds(
  camera: OrthographicCamera,
  corners: readonly Vector3[],
  sight: Vector3,
  aspect: number,
  drawn: Iterable<Vector3> = [],
): Vector3 {
  const centre = new Vector3();
  for (const corner of corners) centre.add(corner);
  centre.divideScalar(Math.max(corners.length, 1));
  const radius = Math.max(
    1,
    ...corners.map((corner) => corner.distanceTo(centre)),
  );
  let reach = radius;
  for (const point of drawn) {
    reach = Math.max(reach, point.distanceTo(centre));
  }
  const far = reach + 1;
  const distance = Math.max(radius * 3, far);
  camera.up.set(0, 1, 0);
  camera.position.copy(centre).addScaledVector(sight, -distance);
  camera.lookAt(centre);
  camera.updateMatrixWorld();
  let width = 0;
  let height = 0;
  for (const corner of corners) {
    const p = corner.clone().applyMatrix4(camera.matrixWorldInverse);
    width = Math.max(width, Math.abs(p.x));
    height = Math.max(height, Math.abs(p.y));
  }
  const margin = MARGIN * Math.min(aspect, 1);
  // The world's length of the image's height.
  const scale = Math.max(
    width / (aspect / 2 - margin),
    height / (1 / 2 - margin),
    1e-3,
  );
  camera.top = scale / 2;
  camera.bottom = -scale / 2;
  setAspect(camera, aspect);
  camera.zoom = 1;
  camera.near = 0.01;
  camera.far = distance + far;
  camera.updateProjectionMatrix();
  return centre;
}

/**
 * The height of the ground under a subject with these corners: the plot's zero, or the foot of a
 * subject that stands higher. For a subject underground, it is the subject's middle.
 */
export function groundOf(corners: readonly Vector3[]): number {
  if (corners.length === 0) return 0;
  const heights = corners.map((corner) => corner.y);
  const foot = Math.min(...heights);
  return Math.min((foot + Math.max(...heights)) / 2, Math.max(foot, 0));
}

/** The least distance in front of a perspective camera at which it draws, in metres. */
export const NEAR = 0.05;

/**
 * Places a perspective camera to look along `sight`, as close as it can be with every corner of the
 * bounds inside the image, clear of each side by 5% of the image's shorter side, and with the
 * corners' extent centred in the image. The camera's image has the given aspect.
 *
 * Returns the point on the line of sight for the camera to turn about. It is as near as it can be
 * to the upright line through the centre of the bounds, so that the subject turns in place, but
 * not below the ground, so that a camera held above that point stays above the ground too.
 */
export function framePerspective(
  camera: PerspectiveCamera,
  corners: readonly Vector3[],
  sight: Vector3,
  aspect: number,
): Vector3 {
  const centre = new Vector3();
  for (const corner of corners) centre.add(corner);
  centre.divideScalar(Math.max(corners.length, 1));
  placeLooking(camera, centre.clone().sub(sight), centre);
  const right = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  const up = new Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  // Each corner from the centre, along the image's two axes and into its depth.
  const points = (corners.length === 0 ? [centre] : corners).map((corner) => {
    const from = corner.clone().sub(centre);
    return { across: [from.dot(right), from.dot(up)], depth: from.dot(sight) };
  });
  const pairs = points.flatMap((a) => points.map((b) => [a, b] as const));
  const half = Math.tan(MathUtils.degToRad(camera.fov / 2));
  const margin = 2 * MARGIN * Math.min(aspect, 1);
  // The slopes from the line of sight to the margins at the sides, and at the top and bottom.
  const slopes = [half * (aspect - margin), half * (1 - margin)];
  camera.near = NEAR;
  // Two corners fit between opposite margins once the camera is this far back from the centre.
  // Even a subject without extent is kept clear of the near plane.
  let distance = 2 * NEAR - Math.min(...points.map((p) => p.depth));
  slopes.forEach((slope, axis) => {
    for (const [a, b] of pairs) {
      const span = (a.across[axis] as number) - (b.across[axis] as number);
      distance = Math.max(distance, (span / slope - a.depth - b.depth) / 2);
    }
  });
  // From that distance, the narrowest slope that holds every pair of corners meets the outermost
  // corners on both sides, so the line of sight midway between them centres the image.
  const [x, y] = slopes.map((_, axis) => {
    const across = (point: (typeof points)[number]) =>
      point.across[axis] as number;
    const slope = Math.max(
      ...pairs.map(
        ([a, b]) =>
          (across(a) - across(b)) / (a.depth + b.depth + 2 * distance),
      ),
    );
    return Math.max(
      ...points.map((p) => across(p) - slope * (p.depth + distance)),
    );
  }) as [number, number];
  const offset = right.multiplyScalar(x).addScaledVector(up, y);
  const level = Math.hypot(sight.x, sight.z);
  let along =
    level === 0 ? 0 : -(offset.x * sight.x + offset.z * sight.z) / level ** 2;
  if (sight.y < 0) {
    along = Math.min(
      along,
      (groundOf(corners) - centre.y - offset.y) / sight.y,
    );
  }
  along = Math.max(along, -distance / 2);
  const target = centre.add(offset).addScaledVector(sight, along);
  placeLooking(
    camera,
    target.clone().addScaledVector(sight, -distance - along),
    target,
  );
  camera.aspect = aspect;
  camera.far = Math.max(2000, 4 * distance);
  camera.updateProjectionMatrix();
  return target;
}

/** Stands a camera at a point of the world, looking at another, with no roll. */
export function placeLooking(
  camera: PerspectiveCamera | OrthographicCamera,
  position: Vector3,
  target: Vector3,
) {
  camera.up.set(0, 1, 0);
  camera.position.copy(position);
  camera.lookAt(target);
  camera.updateMatrixWorld();
}

/** Fits an orthographic camera's image to an aspect, keeping its height. */
export function setAspect(camera: OrthographicCamera, aspect: number) {
  const half = (camera.top - camera.bottom) / 2;
  camera.left = -half * aspect;
  camera.right = half * aspect;
  camera.updateProjectionMatrix();
}
