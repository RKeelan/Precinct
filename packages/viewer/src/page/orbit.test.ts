import { describe, expect, test } from "bun:test";
import {
  MathUtils,
  OrthographicCamera,
  PerspectiveCamera,
  Vector3,
} from "three";
import { directOrbit, isPerspective, OrbitViewCamera } from "./orbit.ts";
import {
  boundsOf,
  frameBounds,
  framePerspective,
  sightOf,
  VIEW_CAMERAS,
} from "./stage.ts";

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
    orbit.frame(view, corners, rotation, 1.5, [], saved);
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

const views = [
  "free",
  "saved-whole",
  "floor-plan",
  "three-quarters",
  "saved-free",
] as const;
type OrbitView = (typeof views)[number];

function setting(orbit: OrbitViewCamera, view: OrbitView) {
  return isPerspective(view)
    ? {
        aim: direction(orbit.perspective),
        scale: orbit.perspectiveControls.getDistance(),
      }
    : { aim: direction(orbit.parallel), scale: orbit.parallel.zoom };
}

function pitchOf(aim: Vector3) {
  return MathUtils.radToDeg(Math.atan2(aim.y, Math.hypot(aim.x, aim.z)));
}

test.each([
  ["free", -90, 90],
  ["saved-whole", -90, 0],
  ["three-quarters", -90, 0],
  ["floor-plan", -90, -90],
  ["saved-free", -90, 90],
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

test.each(["saved-whole", "three-quarters", "floor-plan"] as const)(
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
      frame("saved-free");
      frame(view);
      expect(setting(orbit, view).aim.distanceTo(aim)).toBeCloseTo(0, 8);
    }
  },
);

test.each(["saved-whole", "three-quarters"] as const)(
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

    frame("saved-free");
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
  fitted.frame("saved-free");
  for (const other of views) {
    if (other === view) continue;
    frame(other);
    const { facing, pitch } = VIEW_CAMERAS[other];
    const actual = setting(orbit, other);
    expect(actual.aim.distanceTo(sightOf(facing, pitch, 0))).toBeCloseTo(0, 8);
    expect(actual.scale).toBeCloseTo(
      isPerspective(other) ? fitted.orbit.perspectiveControls.getDistance() : 1,
      8,
    );
  }
  orbit.enable("walk");
  move();
  frame(view);
  const restored = setting(orbit, view);
  expect(restored.aim.distanceTo(moved.aim)).toBeCloseTo(0, 8);
  // A perspective view keeps its magnification relative to the fit from the new direction.
  const fit = isPerspective(view)
    ? framePerspective(
        fitted.orbit.perspective,
        fitted.box(10),
        moved.aim,
        1.5,
      ).distanceTo(fitted.orbit.perspective.position) / initial.scale
    : 1;
  expect(restored.scale).toBeCloseTo(moved.scale * fit, 8);
});

test("switching parallel views ends the previous view's drag", () => {
  const { orbit, frame, canvas, document } = framedOrbit();
  frame("saved-whole");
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

  frame("free");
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
  frame("saved-whole");
  move();
  const whole = setting(orbit, "saved-whole");
  frame("saved-free", box(25), 90, {
    choice: { view: "saved-free", subject: null, level: null, cut: null },
    free: { position: [2, 4, 9], target: [1, 3, 0], fov: 60 },
  });
  expect(
    orbit.perspective.position.distanceTo(new Vector3(2, 9, -4)),
  ).toBeCloseTo(0, 9);
  expect(orbit.perspectiveControls.target.toArray()).toEqual([1, 0, -3]);
  expect(orbit.perspective.fov).toBe(60);
  const aim = direction(orbit.perspective);
  const distance = orbit.perspectiveControls.getDistance();
  frame("saved-whole");
  expect(direction(orbit.parallel).distanceTo(whole.aim)).toBeCloseTo(0, 9);
  expect(orbit.parallel.zoom).toBe(whole.scale);
  frame("saved-free", box(50), 90);
  expect(direction(orbit.perspective).distanceTo(aim)).toBeCloseTo(0, 9);
  expect(orbit.perspectiveControls.getDistance()).toBeCloseTo(
    (2 * distance * Math.tan(Math.PI / 6)) / Math.tan((25 * Math.PI) / 180),
    9,
  );
});

test("a drag in a saved free view does not carry over to Free", () => {
  const { orbit, frame, canvas, document } = framedOrbit();
  frame("saved-free");
  pointer(canvas, "pointerdown", 450, 300, 0);
  frame("free");
  const aim = direction(orbit.perspective);
  pointer(document, "pointermove", 510, 265, 0);
  pointer(document, "pointerup", 510, 265, 0);
  expect(direction(orbit.perspective).distanceTo(aim)).toBeCloseTo(0, 9);
});

describe("Free's near plane", () => {
  const depths = (camera: PerspectiveCamera, points: readonly Vector3[]) => {
    const sight = direction(camera);
    return points.map((p) => p.clone().sub(camera.position).dot(sight));
  };
  const expected = (camera: PerspectiveCamera, points: readonly Vector3[]) =>
    Math.max(0.05, Math.min(...depths(camera, points)) / 10);

  test.each([
    ["precinct", 60, 45, 20],
    ["flat", 40, 30, 0],
    ["tower", 8, 8, 40],
    ["small", 1, 0.5, 0.5],
  ] as const)("lies in front of a fitted %s", (_, x, y, z) => {
    const corners = boundsOf([new Vector3(), new Vector3(x, z, -y)], 0) ?? [];
    for (const facing of [0, 45, 200]) {
      for (const pitch of [-90, -30, -1, 30, 90]) {
        const { orbit, frame } = framedOrbit();
        frame("free", corners, 0, {
          choice: { view: "free", subject: null, level: null, cut: null },
          aim: { facing, pitch },
        });
        const { near } = orbit.perspective;
        expect(near).toBeCloseTo(expected(orbit.perspective, corners), 9);
        expect(near).toBeLessThan(
          Math.min(...depths(orbit.perspective, corners)),
        );
      }
    }
  });

  test("moves as the view zooms and turns", () => {
    const { orbit, frame, box, move, canvas } = framedOrbit();
    const corners = box(60, 20);
    frame("free", corners);
    const fitted = orbit.perspective.near;
    expect(fitted).toBeGreaterThan(1);
    const zoom = (deltaY: number) =>
      canvas.dispatchEvent(
        Object.assign(new Event("wheel"), { deltaY, deltaMode: 0 }),
      );
    const nears: number[] = [];
    for (let i = 0; i < 60; i++) {
      zoom(-200);
      nears.push(orbit.perspective.near);
      expect(orbit.perspective.near).toBeCloseTo(
        expected(orbit.perspective, corners),
        9,
      );
    }
    expect(nears[0]).toBeLessThan(fitted);
    // Among the buildings, the plane is as close as in a walk.
    expect(nears.at(-1)).toBe(0.05);
    for (let i = 0; i < 90; i++) zoom(200);
    expect(orbit.perspective.near).toBeGreaterThan(fitted);
    const before = orbit.perspective.near;
    move();
    expect(orbit.perspective.near).not.toBe(before);
    expect(orbit.perspective.near).toBeCloseTo(
      expected(orbit.perspective, corners),
      9,
    );
    // The projection has the plane too.
    const { near, far, projectionMatrix } = orbit.perspective;
    expect(projectionMatrix.elements[14]).toBeCloseTo(
      (-2 * far * near) / (far - near),
      6,
    );
  });

  test("allows for everything drawn, not only the subject's bounds", () => {
    const { orbit, box } = framedOrbit();
    const corners = box(10);
    orbit.enable("free");
    orbit.frame("free", corners, 0, 1.5, corners);
    const { position } = orbit.perspective;
    const close = position
      .clone()
      .addScaledVector(direction(orbit.perspective), 2);
    expect(orbit.perspective.near).toBeGreaterThan(0.2);
    orbit.frame("free", corners, 0, 1.5, [...corners, close]);
    expect(orbit.perspective.near).toBeCloseTo(0.2, 9);
  });

  test("leaves a saved free camera's where it was", () => {
    const { orbit, frame, box, move } = framedOrbit();
    frame("free", box(60));
    expect(orbit.perspective.near).toBeGreaterThan(0.05);
    frame("saved-free", box(60), 0, {
      choice: { view: "saved-free", subject: null, level: null, cut: null },
      free: { position: [-90, -90, 60], target: [30, -30, 0], fov: 50 },
    });
    expect(orbit.perspective.near).toBe(0.05);
    move();
    expect(orbit.perspective.near).toBe(0.05);
  });

  test("follows a view that is restored", () => {
    const { orbit, frame, box } = framedOrbit();
    const corners = box(60);
    frame("free", corners);
    const pose = orbit.pose("free");
    pose.position.sub(pose.target).multiplyScalar(2).add(pose.target);
    orbit.restore("free", pose);
    expect(orbit.perspective.near).toBeCloseTo(
      expected(orbit.perspective, corners),
      9,
    );
  });
});

test("Free turns about the middle of its subject, from above it to below", () => {
  const { orbit, frame, box, canvas, document } = framedOrbit();
  const corners = box(60, 20);
  frame("free", corners);
  const middle = new Vector3(30, 10, 30);
  const { position } = orbit.perspective;
  const { target } = orbit.perspectiveControls;
  const distance = position.distanceTo(middle);
  expect(target.distanceTo(middle)).toBeCloseTo(0, 9);
  expect(position.y).toBeGreaterThan(20);
  pointer(canvas, "pointerdown", 450, 300, 0);
  pointer(document, "pointermove", 450, 50, 0);
  pointer(document, "pointerup", 450, 50, 0);
  expect(position.y).toBeLessThan(0);
  expect(pitchOf(direction(orbit.perspective))).toBeGreaterThan(20);
  expect(target.distanceTo(middle)).toBeCloseTo(0, 9);
  expect(position.distanceTo(middle)).toBeCloseTo(distance, 9);
  // The view stays below for another building.
  frame("free", box(30));
  expect(position.y).toBeLessThan(0);
});

test.each(["free", "saved-whole", "three-quarters"] as const)(
  "turning %s moves the camera right and up about its target, within the pitch range",
  (view) => {
    const { orbit, frame } = framedOrbit();
    frame(view);
    expect(orbit.turns).toBe(true);
    const camera = isPerspective(view) ? orbit.perspective : orbit.parallel;
    const { target } = isPerspective(view)
      ? orbit.perspectiveControls
      : orbit.controls;
    const from = camera.position.clone();
    const centre = target.clone();
    const distance = from.distanceTo(centre);
    const side = new Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    const pitch = pitchOf(direction(camera));
    orbit.turn(0.1, 0.2);
    expect(camera.position.clone().sub(from).dot(side)).toBeGreaterThan(0);
    expect(camera.position.y).toBeGreaterThan(from.y);
    expect(pitchOf(direction(camera))).toBeCloseTo(
      pitch - MathUtils.radToDeg(0.2),
      6,
    );
    expect(target.distanceTo(centre)).toBe(0);
    expect(camera.position.distanceTo(centre)).toBeCloseTo(distance, 9);
    // The view keeps its direction when it is framed again.
    const aim = direction(camera);
    frame(view);
    expect(direction(camera).distanceTo(aim)).toBeCloseTo(0, 8);
    orbit.turn(0, -9);
    expect(pitchOf(direction(camera))).toBeCloseTo(view === "free" ? 90 : 0, 2);
    orbit.turn(0, 9);
    expect(pitchOf(direction(camera))).toBeCloseTo(-90, 2);
  },
);

test("a floor plan and a walk do not turn", () => {
  const { orbit, frame } = framedOrbit();
  frame("floor-plan");
  const before = orbit.parallel.position.clone();
  expect(orbit.turns).toBe(false);
  orbit.turn(1, 1);
  expect(orbit.parallel.position.distanceTo(before)).toBe(0);
  frame("free");
  orbit.enable("walk");
  expect(orbit.turns).toBe(false);
});

test.each(["free", "saved-free"] as const)(
  "the far plane stays beyond the subject as %s zooms out",
  (view) => {
    const { orbit, frame, box, canvas } = framedOrbit();
    const corners = box(60);
    frame(view, corners);
    expect(orbit.perspective.far).toBe(2000);
    for (let i = 0; i < 120; i++)
      canvas.dispatchEvent(
        Object.assign(new Event("wheel"), { deltaY: 200, deltaMode: 0 }),
      );
    expect(orbit.perspectiveControls.getDistance()).toBeGreaterThan(5000);
    orbit.perspective.updateMatrixWorld();
    for (const corner of corners)
      expect(
        Math.abs(corner.clone().project(orbit.perspective).z),
      ).toBeLessThan(1);
  },
);
