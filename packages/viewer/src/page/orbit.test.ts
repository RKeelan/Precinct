import { expect, test } from "bun:test";
import {
  MathUtils,
  OrthographicCamera,
  PerspectiveCamera,
  Vector3,
} from "three";
import { directOrbit, OrbitViewCamera } from "./orbit.ts";
import { boundsOf, frameBounds, sightOf, VIEW_CAMERAS } from "./stage.ts";

function surface() {
  const document = Object.assign(new EventTarget(), {
    getRootNode: () => document,
  });
  const canvas = Object.assign(new EventTarget(), {
    ownerDocument: document,
    getRootNode: () => document,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 900, height: 600 }),
    style: {},
    clientWidth: 900,
    clientHeight: 600,
    setPointerCapture() {},
    releasePointerCapture() {},
  });
  return { canvas: canvas as unknown as HTMLElement, document };
}

function pointer(
  target: EventTarget,
  type: string,
  x: number,
  y: number,
  button: number,
) {
  target.dispatchEvent(
    Object.assign(new Event(type), {
      pointerId: 1,
      pointerType: "mouse",
      clientX: x,
      clientY: y,
      button,
    }),
  );
}

test.each([
  [0, 10, 0],
  [3, 6, 8],
])(
  "a parallel right drag follows the pointer at camera (%i, %i, %i)",
  (x, y, z) => {
    const camera = new OrthographicCamera(-6, 6, 4, -4);
    camera.position.set(x, y, z);
    camera.zoom = 1.7;
    camera.updateProjectionMatrix();
    const { canvas, document } = surface();
    const controls = directOrbit(camera, canvas);
    const point = new Vector3(1, -0.5, 2);
    const pixel = () => {
      camera.updateMatrixWorld();
      const projected = point.clone().project(camera);
      return [450 * (projected.x + 1), 300 * (1 - projected.y)] as const;
    };
    const [px, py] = pixel();
    pointer(canvas, "pointerdown", px, py, 2);
    pointer(document, "pointermove", px + 61, py - 37, 2);
    const [movedX, movedY] = pixel();
    expect(movedX).toBeCloseTo(px + 61, 6);
    expect(movedY).toBeCloseTo(py - 37, 6);
    pointer(document, "pointerup", px + 61, py - 37, 2);
    controls.update();
    expect(pixel()[0]).toBeCloseTo(movedX, 6);
    expect(pixel()[1]).toBeCloseTo(movedY, 6);
    controls.dispose();
  },
);

test.each([new PerspectiveCamera(), new OrthographicCamera()])(
  "mouse orbit and wheel zoom apply immediately with %p",
  (camera) => {
    camera.position.set(3, 6, 8);
    const { canvas, document } = surface();
    const controls = directOrbit(camera, canvas);
    const start = camera.position.clone();
    pointer(canvas, "pointerdown", 450, 300, 0);
    pointer(document, "pointermove", 510, 300, 0);
    expect(controls.getAzimuthalAngle()).toBeCloseTo(
      Math.atan2(start.x, start.z) - Math.PI / 5,
      6,
    );
    pointer(document, "pointerup", 510, 300, 0);
    const distance = () => camera.position.length() / camera.zoom;
    const before = distance();
    canvas.dispatchEvent(
      Object.assign(new Event("wheel"), { deltaY: -100, deltaMode: 0 }),
    );
    expect(distance()).toBeLessThan(before);
    const zoomed = camera.position.clone();
    const zoom = camera.zoom;
    controls.update();
    expect(camera.position.distanceTo(zoomed)).toBeCloseTo(0, 9);
    expect(camera.zoom).toBe(zoom);
    controls.dispose();
  },
);

function framedOrbit() {
  const { canvas, document } = surface();
  const orbit = new OrbitViewCamera(canvas);
  const box = (size: number, top = size) =>
    boundsOf([new Vector3(), new Vector3(size, size, size)], 0, top) ?? [];
  const frame = (
    view: Parameters<OrbitViewCamera["frame"]>[0],
    corners = box(10),
    rotation = 0,
    saved?: Parameters<OrbitViewCamera["frame"]>[5],
  ) => {
    orbit.enable(view);
    orbit.frame(view, corners, rotation, 1.5, 0, saved);
  };
  const move = () => {
    pointer(canvas, "pointerdown", 450, 300, 0);
    pointer(document, "pointermove", 510, 265, 0);
    pointer(document, "pointerup", 510, 265, 0);
    canvas.dispatchEvent(
      Object.assign(new Event("wheel"), { deltaY: -200, deltaMode: 0 }),
    );
  };
  return { orbit, frame, box, move, canvas, document };
}

function direction(camera: OrthographicCamera | PerspectiveCamera) {
  return camera.getWorldDirection(new Vector3());
}

test.each([
  ["level", 10, 4, 0],
  ["cut height", 10, 7, 0],
  ["building", 25, 25, 90],
] as const)(
  "changing %s keeps direction and relative zoom",
  (_, size, top, rotation) => {
    const { orbit, frame, box, move } = framedOrbit();
    frame("three-quarters");
    move();
    const aim = direction(orbit.parallel);
    const zoom = orbit.parallel.zoom;
    expect(zoom).toBeGreaterThan(1);
    frame("three-quarters", box(size, top), rotation);
    expect(direction(orbit.parallel).distanceTo(aim)).toBeCloseTo(0, 9);
    expect(orbit.parallel.zoom).toBe(zoom);

    // The lens is still fitted to these bounds before the user's magnification is applied.
    const fitted = new OrthographicCamera();
    frameBounds(fitted, box(size, top), aim, 1.5);
    expect(orbit.parallel.top).toBeCloseTo(fitted.top, 9);
  },
);

const views = ["whole", "floor-plan", "three-quarters", "free"] as const;
type OrbitView = (typeof views)[number];

function setting(orbit: OrbitViewCamera, view: OrbitView) {
  return view === "free"
    ? {
        aim: direction(orbit.perspective),
        scale: orbit.freeControls.getDistance(),
      }
    : { aim: direction(orbit.parallel), scale: orbit.parallel.zoom };
}

function pitchOf(aim: Vector3) {
  return MathUtils.radToDeg(Math.atan2(aim.y, Math.hypot(aim.x, aim.z)));
}

test.each([
  ["whole", -90, 0],
  ["three-quarters", -90, 0],
  ["floor-plan", -90, -90],
  ["free", -90, 90],
] as const)("large drags respect the pitch range in %s", (view, min, max) => {
  const { orbit, frame, canvas, document } = framedOrbit();
  frame(view);
  const initial = setting(orbit, view).aim;
  for (const [dy, limit] of [
    [1200, min],
    [-1200, max],
  ] as const) {
    pointer(canvas, "pointerdown", 450, 300, 0);
    pointer(document, "pointermove", 450, 300 + dy, 0);
    pointer(document, "pointerup", 450, 300 + dy, 0);
    const { aim } = setting(orbit, view);
    const pitch = pitchOf(aim);
    expect(pitch).toBeCloseTo(limit, 2);
    if (view === "floor-plan") {
      expect(aim.distanceTo(initial)).toBeCloseTo(0, 9);
    } else {
      expect(pitch).toBeGreaterThan(min);
      expect(pitch).toBeLessThan(max);
    }
  }
});

test.each(["whole", "three-quarters", "floor-plan"] as const)(
  "%s clamps a saved pitch and keeps the clamped setting on return",
  (view) => {
    const { orbit, frame, box } = framedOrbit();
    for (const [savedPitch, limit] of [
      [-110, -90],
      [45, 0],
    ] as const) {
      frame(view, box(10), 0, {
        choice: { view, subject: null, level: null, cut: null },
        aim: { facing: 10, pitch: savedPitch },
      });
      const { aim } = setting(orbit, view);
      const pitch = pitchOf(aim);
      expect(pitch).toBeCloseTo(view === "floor-plan" ? -90 : limit, 2);
      if (view !== "floor-plan") {
        expect(pitch).toBeGreaterThan(-90);
        expect(pitch).toBeLessThan(0);
      }
      frame("free");
      frame(view);
      expect(setting(orbit, view).aim.distanceTo(aim)).toBeCloseTo(0, 8);
    }
  },
);

test.each(["whole", "three-quarters"] as const)(
  "%s clamps a remembered upward pitch",
  (view) => {
    const { orbit, frame, canvas, document } = framedOrbit();
    frame(view);
    // Record a setting as the controls would with unrestricted rotation.
    orbit.controls.maxPolarAngle = Math.PI;
    pointer(canvas, "pointerdown", 450, 300, 0);
    pointer(document, "pointermove", 450, 150, 0);
    pointer(document, "pointerup", 450, 150, 0);
    expect(pitchOf(direction(orbit.parallel))).toBeGreaterThan(0);

    frame("free");
    frame(view);
    const pitch = pitchOf(direction(orbit.parallel));
    expect(pitch).toBeLessThan(0);
    expect(pitch).toBeCloseTo(0, 2);
  },
);

test.each(views)("gestures in %s change only that view", (view) => {
  const { orbit, frame, move } = framedOrbit();
  frame(view);
  const initial = setting(orbit, view);
  move();
  const moved = setting(orbit, view);
  expect(moved.scale).not.toBeCloseTo(initial.scale, 8);
  if (view !== "floor-plan")
    expect(moved.aim.distanceTo(initial.aim)).toBeGreaterThan(0.1);

  const fitted = framedOrbit();
  fitted.frame("free");
  for (const other of views) {
    if (other === view) continue;
    frame(other);
    const { facing, pitch } = VIEW_CAMERAS[other];
    const actual = setting(orbit, other);
    expect(actual.aim.distanceTo(sightOf(facing, pitch, 0))).toBeCloseTo(0, 8);
    expect(actual.scale).toBeCloseTo(
      other === "free" ? fitted.orbit.freeControls.getDistance() : 1,
      8,
    );
  }
  orbit.enable("walk");
  move();
  frame(view);
  const restored = setting(orbit, view);
  expect(restored.aim.distanceTo(moved.aim)).toBeCloseTo(0, 8);
  expect(restored.scale).toBeCloseTo(moved.scale, 8);
});

test("switching parallel views ends the previous view's drag", () => {
  const { orbit, frame, canvas, document } = framedOrbit();
  frame("whole");
  pointer(canvas, "pointerdown", 450, 300, 0);
  frame("three-quarters");
  const aim = direction(orbit.parallel);
  pointer(document, "pointermove", 510, 265, 0);
  pointer(document, "pointerup", 510, 265, 0);
  expect(direction(orbit.parallel).distanceTo(aim)).toBeCloseTo(0, 9);
});

test("taking up a saved camera and resetting use the chosen frame", () => {
  const { orbit, frame, box, move } = framedOrbit();
  frame("three-quarters");
  move();
  frame("three-quarters", box(25), 90, {
    choice: { view: "three-quarters", subject: null, level: null, cut: null },
    aim: { facing: 10, pitch: -65 },
  });
  expect(direction(orbit.parallel).distanceTo(sightOf(10, -65, 0))).toBeCloseTo(
    0,
    9,
  );
  expect(orbit.parallel.zoom).toBe(1);

  frame("whole");
  frame("three-quarters", box(25), 90);
  expect(direction(orbit.parallel).distanceTo(sightOf(10, -65, 0))).toBeCloseTo(
    0,
    9,
  );

  orbit.reset("three-quarters");
  frame("three-quarters", box(25), 90);
  expect(
    direction(orbit.parallel).distanceTo(sightOf(45, -45, 90)),
  ).toBeCloseTo(0, 9);
  expect(orbit.parallel.zoom).toBe(1);
  expect(
    orbit.controls.target.distanceTo(new Vector3(12.5, 12.5, 12.5)),
  ).toBeCloseTo(0, 9);
});

test("resetting the floor plan keeps a previously adjusted three-quarters view", () => {
  const { orbit, frame, move } = framedOrbit();
  frame("three-quarters");
  move();
  const previous = setting(orbit, "three-quarters");
  frame("floor-plan");
  move();
  expect(orbit.parallel.zoom).toBeGreaterThan(1);
  orbit.reset("floor-plan");
  frame("floor-plan");
  expect(orbit.parallel.zoom).toBe(1);
  frame("three-quarters");
  expect(direction(orbit.parallel).distanceTo(previous.aim)).toBeCloseTo(0, 9);
  expect(orbit.parallel.zoom).toBe(previous.scale);
});

test("a saved free camera keeps its position, target and field of view", () => {
  const { orbit, frame, box, move } = framedOrbit();
  frame("whole");
  move();
  const whole = setting(orbit, "whole");
  frame("free", box(25), 90, {
    choice: { view: "free", subject: null, level: null, cut: null },
    free: { position: [2, 4, 9], target: [1, 3, 0], fov: 60 },
  });
  expect(
    orbit.perspective.position.distanceTo(new Vector3(2, 9, -4)),
  ).toBeCloseTo(0, 9);
  expect(orbit.freeControls.target.toArray()).toEqual([1, 0, -3]);
  expect(orbit.perspective.fov).toBe(60);
  const aim = direction(orbit.perspective);
  const distance = orbit.freeControls.getDistance();
  frame("whole");
  expect(direction(orbit.parallel).distanceTo(whole.aim)).toBeCloseTo(0, 9);
  expect(orbit.parallel.zoom).toBe(whole.scale);
  frame("free", box(50), 90);
  expect(direction(orbit.perspective).distanceTo(aim)).toBeCloseTo(0, 9);
  expect(orbit.freeControls.getDistance()).toBeCloseTo(
    (2 * distance * Math.tan(Math.PI / 6)) / Math.tan((25 * Math.PI) / 180),
    9,
  );
});
