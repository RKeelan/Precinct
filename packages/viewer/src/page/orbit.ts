import {
  MathUtils,
  OrthographicCamera,
  PerspectiveCamera,
  Spherical,
  TOUCH,
  Vector3,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { View } from "./cut.ts";
import type { TakenUp } from "./scenes.ts";
import {
  boundsOf,
  frameBounds,
  framePerspective,
  NEAR,
  placeLooking,
  sightOf,
  toPlot,
  toWorld,
  VIEW_CAMERAS,
} from "./stage.ts";

/** Controls that apply each gesture directly, with panning in screen pixels. */
export function directOrbit(
  camera: OrthographicCamera | PerspectiveCamera,
  canvas: HTMLElement,
): OrbitControls {
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = false;
  controls.screenSpacePanning = true;
  controls.panSpeed = 1;
  return controls;
}

type OrbitView = Exclude<View, "walk">;
type OrbitSetting = { facing: number; pitch: number; zoom: number };

/** Whether a view from above or outside is drawn in perspective rather than parallel projection. */
export const isPerspective = (view: View) =>
  view === "free" || view === "saved-free";

export interface OrbitPose {
  position: Vector3;
  target: Vector3;
  zoom: number;
  fov: number;
}

// See docs/specs/scene.md. Keep a small margin at open endpoints and at the
// floor plan's lower pole, where a slight tilt preserves the camera's facing.
const PITCH_LIMITS: Record<OrbitView, readonly [number, number]> = {
  free: [-Infinity, Infinity],
  "saved-free": [-Infinity, Infinity],
  "saved-whole": [-89.999, -0.001],
  "floor-plan": [-89.999, -89.999],
  "three-quarters": [-89.999, -0.001],
};

const PERSPECTIVE_FOV = 50;
const fieldScale = (fov: number) =>
  Math.tan(MathUtils.degToRad(PERSPECTIVE_FOV / 2)) /
  Math.tan(MathUtils.degToRad(fov / 2));

/** Orbit cameras with a viewing direction and relative magnification for each view. */
export class OrbitViewCamera {
  readonly parallel = new OrthographicCamera(-1, 1, 1, -1, 0.01, 1000);
  readonly perspective = new PerspectiveCamera(PERSPECTIVE_FOV, 1, NEAR, 2000);
  readonly controls: OrbitControls;
  readonly perspectiveControls: OrbitControls;
  #settings = new Map<OrbitView, OrbitSetting>();
  #fittedDistance = 1;
  /** The corners of a box that holds everything a view in perspective draws. */
  #drawn: readonly Vector3[] = [];
  #selectedView: View = "free";
  #framedView: OrbitView | undefined;

  constructor(canvas: HTMLElement) {
    this.controls = directOrbit(this.parallel, canvas);
    this.perspectiveControls = directOrbit(this.perspective, canvas);
    this.enable("free");
    this.controls.addEventListener("change", () =>
      this.#controlsChanged(this.controls),
    );
    this.perspectiveControls.addEventListener("change", () =>
      this.#controlsChanged(this.perspectiveControls),
    );
  }

  enable(view: View) {
    if (
      view !== this.#selectedView &&
      this.#selectedView === this.#framedView
    ) {
      // A drag that began in the previous view must end before the controls are reused.
      const controls = this.#controlsFor(this.#framedView);
      const canvas = controls.domElement;
      if (canvas !== null) controls.connect(canvas);
    }
    this.#selectedView = view;
    const framed = view === this.#framedView;
    this.controls.enabled = framed && !isPerspective(view);
    this.perspectiveControls.enabled = framed && isPerspective(view);
  }

  reset(view: OrbitView) {
    this.#settings.delete(view);
    if (this.#framedView === view) {
      this.#framedView = undefined;
      this.enable(this.#selectedView);
    }
  }

  useSettings(settings = new Map<OrbitView, OrbitSetting>()) {
    this.#settings = settings;
    this.#framedView = undefined;
    this.enable(this.#selectedView);
    return settings;
  }

  pose(view: OrbitView): OrbitPose {
    const controls = this.#controlsFor(view);
    return {
      position: controls.object.position.clone(),
      target: controls.target.clone(),
      zoom: isPerspective(view) ? this.perspective.zoom : this.parallel.zoom,
      fov: this.perspective.fov,
    };
  }

  restore(view: OrbitView, pose: OrbitPose) {
    const controls = this.#controlsFor(view);
    const camera = isPerspective(view) ? this.perspective : this.parallel;
    camera.position.copy(pose.position);
    controls.target.copy(pose.target);
    camera.zoom = pose.zoom;
    if (isPerspective(view)) {
      this.perspective.fov = pose.fov;
    }
    camera.updateProjectionMatrix();
    controls.update();
    this.#settle(view);
  }

  /** Whether the view on screen is one that turns, as a floor plan is not. */
  get turns() {
    return this.#turning !== undefined;
  }

  get #turning(): OrbitControls | undefined {
    return [this.controls, this.perspectiveControls].find(
      (controls) => controls.enabled && controls.enableRotate,
    );
  }

  /**
   * Moves the camera to its right and up by these angles in radians, about the point it looks at
   * and within the view's range of pitch.
   */
  turn(right: number, up: number) {
    const controls = this.#turning;
    if (controls === undefined) return;
    const { object, target, minPolarAngle, maxPolarAngle } = controls;
    const from = new Spherical().setFromVector3(
      object.position.clone().sub(target),
    );
    from.theta += right;
    from.phi = MathUtils.clamp(from.phi - up, minPolarAngle, maxPolarAngle);
    from.makeSafe();
    object.position.setFromSpherical(from).add(target);
    controls.update();
  }

  #controlsChanged(controls: OrbitControls) {
    const view = this.#framedView;
    if (view === undefined || view !== this.#selectedView) return;
    if (controls !== this.#controlsFor(view) || !controls.enabled) return;
    this.#settle(view);
  }

  /** Brings what depends on where a view's camera stands up to date, once it has moved. */
  #settle(view: OrbitView) {
    this.#remember(view);
    if (isPerspective(view)) this.#fitDepth(view);
  }

  /**
   * Keeps everything a perspective view draws between its near and far planes. Free's near plane
   * is a tenth of the way to the nearest thing drawn, which leaves room for a figure that stands
   * out of the box. The depth buffer then tells apart faces that lie close together on a distant
   * subject.
   */
  #fitDepth(view: OrbitView) {
    if (this.#drawn.length === 0) return;
    const camera = this.perspective;
    const sight = camera.getWorldDirection(new Vector3());
    const depths = this.#drawn.map((corner) =>
      corner.clone().sub(camera.position).dot(sight),
    );
    camera.near =
      view === "free" ? Math.max(NEAR, Math.min(...depths) / 10) : NEAR;
    camera.far = Math.max(2000, Math.max(...depths) * 1.1);
    camera.updateProjectionMatrix();
  }

  #controlsFor(view: OrbitView) {
    return isPerspective(view) ? this.perspectiveControls : this.controls;
  }

  #remember(view: OrbitView) {
    const controls = this.#controlsFor(view);
    const [x, y, z] = toPlot(
      controls.target.clone().sub(controls.object.position),
    );
    this.#settings.set(view, {
      facing: MathUtils.radToDeg(Math.atan2(y, x)),
      pitch: MathUtils.radToDeg(Math.atan2(z, Math.hypot(x, y))),
      zoom: isPerspective(view)
        ? (this.#fittedDistance / controls.getDistance()) *
          fieldScale(this.perspective.fov)
        : this.parallel.zoom,
    });
  }

  /** Fits a view to the corners of its subject's bounds, given every point the view draws. */
  frame(
    view: OrbitView,
    corners: readonly Vector3[],
    rotation: number,
    aspect: number,
    drawn: Iterable<Vector3>,
    saved?: TakenUp,
  ) {
    // Ignore change events while OrbitControls synchronise with the new frame.
    this.#framedView = undefined;
    const defaults = VIEW_CAMERAS[view];
    const cameraSaved = saved?.choice.view === view ? saved : undefined;
    const setting =
      cameraSaved === undefined ? this.#settings.get(view) : undefined;
    const facing =
      cameraSaved?.aim?.facing ?? setting?.facing ?? defaults.facing + rotation;
    const [minPitch, maxPitch] = PITCH_LIMITS[view];
    const pitch = MathUtils.clamp(
      cameraSaved?.aim?.pitch ?? setting?.pitch ?? defaults.pitch,
      minPitch,
      maxPitch,
    );
    const zoom = setting?.zoom ?? 1;
    const free = cameraSaved?.free;
    const sight =
      free === undefined
        ? sightOf(facing, pitch, 0)
        : toWorld(...free.target)
            .sub(toWorld(...free.position))
            .normalize();
    const controls = this.#controlsFor(view);
    // Polar angle is measured from +Y to the offset from target to camera.
    controls.minPolarAngle = MathUtils.degToRad(Math.max(0, 90 + minPitch));
    controls.maxPolarAngle = MathUtils.degToRad(Math.min(180, 90 + maxPitch));
    controls.enableRotate = minPitch !== maxPitch;
    controls.touches.ONE = controls.enableRotate ? TOUCH.ROTATE : TOUCH.PAN;
    if (isPerspective(view)) {
      const camera = this.perspective;
      camera.fov = PERSPECTIVE_FOV;
      controls.target.copy(framePerspective(camera, corners, sight, aspect));
      this.#fittedDistance = controls.getDistance();
      if (free === undefined) {
        camera.position
          .sub(controls.target)
          .divideScalar(zoom)
          .add(controls.target);
      } else {
        controls.target.copy(toWorld(...free.target));
        placeLooking(camera, toWorld(...free.position), controls.target);
        camera.fov = free.fov;
      }
      camera.updateProjectionMatrix();
    } else {
      controls.target.copy(
        frameBounds(this.parallel, corners, sight, aspect, drawn),
      );
      this.parallel.zoom = zoom;
      this.parallel.updateProjectionMatrix();
    }
    controls.update();
    if (isPerspective(view)) {
      this.#drawn = boundsOf(drawn, rotation) ?? corners;
    }
    this.#settle(view);
    this.#framedView = view;
    this.enable(this.#selectedView);
  }
}
