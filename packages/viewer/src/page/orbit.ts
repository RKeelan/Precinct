import {
  MathUtils,
  OrthographicCamera,
  PerspectiveCamera,
  TOUCH,
  type Vector3,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { View } from "./cut.ts";
import type { TakenUp } from "./scenes.ts";
import {
  frameBounds,
  framePerspective,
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

export interface OrbitPose {
  position: Vector3;
  target: Vector3;
  zoom: number;
  fov: number;
}

// See docs/specs/scene.md. Keep a small margin at open endpoints and at the
// floor plan's lower pole, where a slight tilt preserves the camera's facing.
const PITCH_LIMITS: Record<OrbitView, readonly [number, number]> = {
  whole: [-89.999, -0.001],
  "floor-plan": [-89.999, -89.999],
  "three-quarters": [-89.999, -0.001],
  free: [-Infinity, Infinity],
};

const FREE_FOV = 50;
const fieldScale = (fov: number) =>
  Math.tan(MathUtils.degToRad(FREE_FOV / 2)) /
  Math.tan(MathUtils.degToRad(fov / 2));

/** Orbit cameras with a viewing direction and relative magnification for each view. */
export class OrbitViewCamera {
  readonly parallel = new OrthographicCamera(-1, 1, 1, -1, 0.01, 1000);
  readonly perspective = new PerspectiveCamera(FREE_FOV, 1, 0.05, 2000);
  readonly controls: OrbitControls;
  readonly freeControls: OrbitControls;
  #settings = new Map<OrbitView, OrbitSetting>();
  #freeDistance = 1;
  #selectedView: View = "whole";
  #framedView: OrbitView | undefined;

  constructor(canvas: HTMLElement) {
    this.controls = directOrbit(this.parallel, canvas);
    this.freeControls = directOrbit(this.perspective, canvas);
    this.enable("whole");
    this.controls.addEventListener("change", () =>
      this.#controlsChanged(this.controls),
    );
    this.freeControls.addEventListener("change", () =>
      this.#controlsChanged(this.freeControls),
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
    this.controls.enabled = framed && view !== "free";
    this.freeControls.enabled = framed && view === "free";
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
      zoom: view === "free" ? this.perspective.zoom : this.parallel.zoom,
      fov: this.perspective.fov,
    };
  }

  restore(view: OrbitView, pose: OrbitPose) {
    const controls = this.#controlsFor(view);
    const camera = view === "free" ? this.perspective : this.parallel;
    camera.position.copy(pose.position);
    controls.target.copy(pose.target);
    camera.zoom = pose.zoom;
    if (view === "free") {
      this.perspective.fov = pose.fov;
      this.perspective.far = Math.max(
        this.perspective.far,
        controls.getDistance() * 2,
      );
    }
    camera.updateProjectionMatrix();
    controls.update();
    this.#remember(view);
  }

  #controlsChanged(controls: OrbitControls) {
    const view = this.#framedView;
    if (view === undefined || view !== this.#selectedView) return;
    if (controls !== this.#controlsFor(view) || !controls.enabled) return;
    this.#remember(view);
  }

  #controlsFor(view: OrbitView) {
    return view === "free" ? this.freeControls : this.controls;
  }

  #remember(view: OrbitView) {
    const controls = this.#controlsFor(view);
    const [x, y, z] = toPlot(
      controls.target.clone().sub(controls.object.position),
    );
    this.#settings.set(view, {
      facing: MathUtils.radToDeg(Math.atan2(y, x)),
      pitch: MathUtils.radToDeg(Math.atan2(z, Math.hypot(x, y))),
      zoom:
        view === "free"
          ? (this.#freeDistance / controls.getDistance()) *
            fieldScale(this.perspective.fov)
          : this.parallel.zoom,
    });
  }

  frame(
    view: OrbitView,
    corners: readonly Vector3[],
    rotation: number,
    aspect: number,
    reach: number,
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
    const sight = sightOf(facing, pitch, 0);
    const controls = this.#controlsFor(view);
    // Polar angle is measured from +Y to the offset from target to camera.
    controls.minPolarAngle = MathUtils.degToRad(Math.max(0, 90 + minPitch));
    controls.maxPolarAngle = MathUtils.degToRad(Math.min(180, 90 + maxPitch));
    controls.enableRotate = minPitch !== maxPitch;
    controls.touches.ONE = controls.enableRotate ? TOUCH.ROTATE : TOUCH.PAN;
    if (view === "free") {
      const camera = this.perspective;
      camera.fov = FREE_FOV;
      controls.target.copy(framePerspective(camera, corners, sight, aspect));
      this.#freeDistance = controls.getDistance();
      const free = cameraSaved?.free;
      if (free === undefined) {
        camera.position
          .sub(controls.target)
          .divideScalar(zoom)
          .add(controls.target);
        camera.far = Math.max(
          camera.far,
          controls.getDistance() + this.#freeDistance * 2,
        );
      } else {
        controls.target.copy(toWorld(...free.target));
        placeLooking(camera, toWorld(...free.position), controls.target);
        camera.fov = free.fov;
      }
      camera.updateProjectionMatrix();
    } else {
      controls.target.copy(
        frameBounds(this.parallel, corners, sight, aspect, reach),
      );
      this.parallel.zoom = zoom;
      this.parallel.updateProjectionMatrix();
    }
    controls.update();
    this.#remember(view);
    this.#framedView = view;
    this.enable(this.#selectedView);
  }
}
