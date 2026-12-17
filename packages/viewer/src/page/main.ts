/**
 * The page: draws the model the server holds in one of four views (a walk at eye height, the whole
 * subject from outside, a cutaway from above, or a three-quarters view with its nearest walls
 * hidden) and lists the findings. Each view works with a mouse and keyboard or by touch. It follows the server's reports and loads each new model in place of the last,
 * keeping the view, subject and level where they still exist.
 */

import {
  type Material,
  type Mesh,
  type Object3D,
  OrthographicCamera,
  PerspectiveCamera,
  TOUCH,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { panelFor, type Report, type Subject } from "../report.ts";
import {
  type Choice,
  cutByRegions,
  defaultCut,
  defaultLevel,
  drawsFeature,
  type Hidden,
  hiddenBy,
  levelKey,
  modelKey,
  planeOf,
  removedByCut,
  settle,
  type View,
} from "./cut.ts";
import { Cut, LoadedModel, type LoadedPiece } from "./model.ts";
import {
  boundsOf,
  frameBounds,
  litScene,
  setAspect,
  sightOf,
  toPlot,
  toWorld,
  VIEW_CAMERAS,
} from "./stage.ts";
import { REACH, TouchWalk, wishOfPush } from "./touch.ts";
import {
  canStand,
  climbs,
  collides,
  type Held,
  isLadder,
  letGo,
  octreeOf,
  press,
  START,
  startOf,
  Walker,
  type World,
  wishOf,
} from "./walk.ts";

const element = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const canvas = element<HTMLCanvasElement>("view");
const panel = element("findings");
const title = element("findings-title");
const note = element("findings-note");
const list = element<HTMLUListElement>("findings-list");
const controlsForm = element<HTMLFormElement>("controls");
const viewSelect = element<HTMLSelectElement>("view-select");
const subjectSelect = element<HTMLSelectElement>("subject-select");
const levelField = element("level-field");
const levelSelect = element<HTMLSelectElement>("level-select");
const cutField = element("cut-field");
const cutRange = element<HTMLInputElement>("cut-range");
const cutValue = element<HTMLOutputElement>("cut-value");
const walkHint = element("walk-hint");
const stick = element("stick");
const knob = element("knob");

const renderer = new WebGLRenderer({ canvas, antialias: true });
renderer.localClippingEnabled = true;
const scene = litScene();
const camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 1000);
const walkCamera = new PerspectiveCamera(60, 1, 0.05, 2000);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
const loader = new GLTFLoader();

/** The model shown: the model of one subject of one build. */
interface Shown {
  /** The identifier of the build's model. */
  id: string;
  /** The key of the subject's model. */
  key: string;
  root: Object3D;
  model: LoadedModel;
  cut: Cut;
  subject: Subject;
}

let shown: Shown | undefined;
let report: Report | undefined;
let connected = true;
/** The identifier of the latest model the page failed to load. */
let failedModel: string | null = null;
/** Whether the user has moved the camera; until then, the view is framed again on each resize. */
let moved = false;
let choice: Choice = { view: "whole", subject: null, level: null, cut: null };
/** Whether a subject has been chosen; until one is, the page shows the first building. */
let subjectChosen = false;
const nothingHidden = (): Hidden => ({ features: new Set(), regions: [] });
let hidden = nothingHidden();

// The page draws a frame only when something has changed: the camera, which goes on changing for a
// few frames after the user lets go while its damping settles, the size, or the model.
let drawing = false;
function draw() {
  if (drawing) return;
  drawing = true;
  requestAnimationFrame(() => {
    drawing = false;
    if (choice.view === "walk") {
      renderer.render(scene, walkCamera);
      return;
    }
    controls.update();
    renderer.render(scene, camera);
  });
}
controls.addEventListener("change", () => {
  if (choice.view === "three-quarters") hideNearest();
  draw();
});
canvas.addEventListener("webglcontextrestored", draw);
controls.addEventListener("start", () => {
  moved = true;
});

function aspect() {
  return canvas.clientWidth / Math.max(canvas.clientHeight, 1);
}

function resize() {
  const { clientWidth: width, clientHeight: height } = canvas;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(width, height, false);
  if (moved || shown === undefined) setAspect(camera, aspect());
  else frame();
  walkCamera.aspect = aspect();
  walkCamera.updateProjectionMatrix();
  draw();
}
// The canvas changes size with the window, and with the controls above it as they wrap.
new ResizeObserver(resize).observe(canvas);

/** The subject chosen, among those of the latest report. */
function chosenSubject(): Subject | undefined {
  return report?.subjects?.find((s) => s.id === choice.subject);
}

function plane(at: Shown): number | undefined {
  return planeOf(choice, at.subject);
}

/** Whether the view draws a piece, before any wall is hidden. */
function inView(at: Shown, piece: LoadedPiece): boolean {
  if (!drawsFeature(at.subject, piece.feature)) return false;
  const height = plane(at);
  return (
    height === undefined ||
    !removedByCut(piece, piece.top, height, at.subject.slabTops)
  );
}

/** Draws the pieces the view draws, less what the hidden walls take away. */
function show(at: Shown) {
  if (choice.view === "walk") {
    at.model.show(() => true);
    at.cut.set(undefined, false);
    return;
  }
  at.model.show(
    (piece) => inView(at, piece) && !hidden.features.has(piece.feature),
    hidden.regions,
    cutByRegions,
  );
  at.cut.set(plane(at), hidden.features.size > 0);
}

/** Hides the walls nearest the camera in a three-quarters view, as the camera now stands. */
function hideNearest() {
  if (shown === undefined) return;
  const at = shown;
  const [x, y] = toPlot(camera.position.clone().sub(controls.target));
  const length = Math.hypot(x, y) || 1;
  const next = hiddenBy(at.subject.edges, at.subject.id, [
    x / length,
    y / length,
  ]);
  if ([...next.features].join() === [...hidden.features].join()) return;
  hidden = next;
  show(at);
}

/** Frames the view's camera on the subject, as the view takes it up. */
function frame() {
  if (shown === undefined || choice.view === "walk") return;
  const at = shown;
  const { facing, pitch: tilt } = VIEW_CAMERAS[choice.view];
  const sight = sightOf(facing, tilt, at.subject.rotation);
  const corners = boundsOf(
    at.model.points(
      (piece) => inView(at, piece) && piece.feature !== at.subject.plot,
    ),
    at.subject.rotation,
    plane(at),
  );
  if (corners === undefined) return;
  // The camera stands clear of everything drawn, the plot's ground included, as it turns.
  const centre = corners
    .reduce((sum, corner) => sum.add(corner), new Vector3())
    .divideScalar(corners.length);
  let reach = 0;
  for (const point of at.model.points((piece) => inView(at, piece))) {
    reach = Math.max(reach, point.distanceTo(centre));
  }
  controls.target.copy(frameBounds(camera, corners, sight, aspect(), reach));
  controls.enableRotate = choice.view !== "cutaway";
  // A cutaway does not turn, so one finger moves it instead.
  controls.touches.ONE = choice.view === "cutaway" ? TOUCH.PAN : TOUCH.ROTATE;
  controls.update();
}

/** Draws the view as chosen, framing it again where `reframe` is set. */
function apply(reframe: boolean) {
  showControls();
  if (shown === undefined) return;
  const at = shown;
  hidden = nothingHidden();
  controls.enabled = choice.view !== "walk";
  if (choice.view === "walk") {
    walk(at);
  } else if (reframe) {
    frame();
  }
  if (choice.view === "three-quarters") hideNearest();
  showWalkHint();
  show(at);
  draw();
}

/** A walk through the model shown: the octree of what the walker collides with, and the walker. */
interface Walking {
  model: LoadedModel;
  /** The subject the walk is through, by the key of its model and its identifier. */
  subject: string;
  world: World;
  walker: Walker;
  /** The height in the world below which a walker has fallen out of the model. */
  floor: number;
  /** Whether the walk started where the walker could stand. */
  stands: boolean;
}

let walking: Walking | undefined;
/** The walker's heading in plan, in radians from +x of the plot, and the pitch of its eye. */
let heading = 0;
let pitch = 0;
const keys: Held = { forward: false, back: false, left: false, right: false };
/** The time of the last frame of a walk, or null while no walk is drawn. */
let lastFrame: number | null = null;

/**
 * Takes up a walk through the model shown. A new model gets a new octree, built here rather than
 * as each frame is drawn; the walker keeps its place where it can still stand there, and otherwise
 * starts again in front of the subject's entrance.
 */
function walk(at: Shown) {
  const subject = `${at.key}/${at.subject.id ?? ""}`;
  if (walking?.model !== at.model) {
    const began = performance.now();
    const world = octreeOf(
      at.model.triangles((piece) => collides(piece) && piece.part !== "stair"),
      at.model.triangles(climbs),
      at.model.triangles(isLadder),
    );
    console.info(
      `Built the collision octree in ${Math.round(performance.now() - began)} ms`,
    );
    const corners =
      boundsOf(
        at.model.points(() => true),
        0,
      ) ?? [];
    const floor = Math.min(...corners.map((c) => c.y)) - 10;
    const before = walking;
    walking = {
      model: at.model,
      subject,
      world,
      walker: before?.walker ?? new Walker(new Vector3()),
      floor,
      stands: before?.stands ?? false,
    };
    const kept =
      before !== undefined &&
      before.subject === subject &&
      canStand(world, before.walker.foot, 2);
    if (!kept) startAgain(at);
  } else if (walking.subject !== subject) {
    walking.subject = subject;
    startAgain(at);
  }
  if (lastFrame === null) {
    lastFrame = performance.now();
    requestAnimationFrame(walkFrame);
  }
  showWalkHint();
}

/** Puts the walker where a walk through the model shown starts. */
function startAgain(at: Shown) {
  if (walking === undefined) return;
  const own = boundsOf(
    at.model.points(
      (piece) =>
        drawsFeature(at.subject, piece.feature) &&
        piece.feature !== at.subject.plot,
    ),
    at.subject.rotation,
  );
  const centre = (own ?? []).reduce((sum, c) => sum.add(c), new Vector3());
  centre.divideScalar(Math.max(own?.length ?? 0, 1));
  const [x, y] = toPlot(centre);
  // The bounds' diagonal in plan, from the lowest corner to its opposite on the same height.
  const across =
    own === undefined ? 0 : (own[0] as Vector3).distanceTo(own[6] as Vector3);
  const start = startOf(at.subject.entrances, walking.world, {
    centre: [x, y],
    floor: defaultLevel(at.subject)?.height ?? 0,
    rotation: at.subject.rotation,
    reach: across + START,
  });
  walking.stands = start.stands;
  walking.walker.placeAt(start.foot);
  heading = start.heading;
  pitch = 0;
}

/** Moves the walker on to the time of this frame and draws it, while the walk is the view. */
function walkFrame(time: number) {
  if (choice.view !== "walk" || walking === undefined) {
    lastFrame = null;
    return;
  }
  const seconds = (time - (lastFrame ?? time)) / 1000;
  lastFrame = time;
  const { walker, world } = walking;
  const push = fingers.push;
  const wish =
    push.ahead === 0 && push.aside === 0
      ? wishOf(keys, heading)
      : wishOfPush(push, heading);
  walker.update(world, wish, seconds);
  if (walker.foot.y < walking.floor && shown !== undefined) {
    // A walker that fell from where it could stand starts again; one that never could stays put.
    if (walking.stands) startAgain(shown);
    else {
      walker.foot.y = walking.floor;
      walker.velocity.set(0, 0, 0);
    }
  }
  const eye = walker.eye;
  walkCamera.position.copy(eye);
  walkCamera.up.set(0, 1, 0);
  walkCamera.lookAt(
    eye.add(
      toWorld(
        Math.cos(pitch) * Math.cos(heading),
        Math.cos(pitch) * Math.sin(heading),
        Math.sin(pitch),
      ),
    ),
  );
  renderer.render(scene, walkCamera);
  requestAnimationFrame(walkFrame);
}

/** Whether touch is in use: from the start on a touch screen, and from any touch until a mouse or pen is used. */
let touching = matchMedia("(pointer: coarse)").matches;
/** Whether a finger has touched the walk's view, after which the hint is not needed. */
let touchedWalk = false;
const fingers = new TouchWalk();

const MOUSE_HINT =
  "Click to look around. Move with WASD or the arrow keys. Press Esc to release the mouse.";
const TOUCH_HINT = "Use the joystick to move. Drag to look around.";

function showWalkHint() {
  const walkView = choice.view === "walk";
  if (touching) document.body.dataset.touch = "";
  else delete document.body.dataset.touch;
  walkHint.textContent = touching ? TOUCH_HINT : MOUSE_HINT;
  walkHint.hidden =
    !walkView ||
    (touching ? touchedWalk : document.pointerLockElement === canvas);
  stick.hidden = !walkView || !touching;
  if (!walkView) fingers.clear();
  showKnob();
}

function showKnob() {
  const [x, y] = fingers.knob;
  knob.style.transform = `translate(${x}px, ${y}px)`;
}

/** The joystick's centre, in client pixels. */
function stickCentre(): [number, number] {
  const box = stick.getBoundingClientRect();
  return [box.left + box.width / 2, box.top + box.height / 2];
}

/** Notes the kind of pointer used, showing or hiding the touch controls when it changes. */
function usePointer(event: PointerEvent) {
  const touch = event.pointerType === "touch";
  if (touch === touching) return;
  touching = touch;
  showWalkHint();
}

/** How far the eye turns for each pixel the mouse moves, in radians. */
const TURN = 0.0025;

function look(dx: number, dy: number) {
  heading -= dx * TURN;
  pitch = Math.max(-1.5, Math.min(1.5, pitch - dy * TURN));
}

// A click locks the pointer, so that the mouse looks around until Esc releases it. Until then, or
// where the pointer cannot be locked, dragging looks around.
// A finger is handled by the touch controls, with no pointer lock.
let dragFrom: [number, number] | null = null;
document.addEventListener("pointerdown", usePointer, { capture: true });
canvas.addEventListener("pointerdown", (event) => {
  if (choice.view !== "walk") return;
  if (event.pointerType === "touch") {
    const centre = stickCentre();
    const [dx, dy] = [event.clientX - centre[0], event.clientY - centre[1]];
    // A finger takes the joystick anywhere on its ring, or a little beyond it.
    const onStick = !stick.hidden && Math.hypot(dx, dy) <= REACH * 2;
    fingers.down(
      event.pointerId,
      event.clientX,
      event.clientY,
      onStick,
      centre,
    );
    canvas.setPointerCapture(event.pointerId);
    touchedWalk = true;
    showWalkHint();
    return;
  }
  dragFrom = [event.clientX, event.clientY];
});
canvas.addEventListener("pointermove", (event) => {
  if (choice.view !== "walk") return;
  if (event.pointerType === "touch") {
    const [dx, dy] = fingers.move(
      event.pointerId,
      event.clientX,
      event.clientY,
    );
    look(dx, dy);
    showKnob();
    return;
  }
  if (document.pointerLockElement === canvas) {
    look(event.movementX, event.movementY);
  } else if (dragFrom !== null) {
    look(event.clientX - dragFrom[0], event.clientY - dragFrom[1]);
    dragFrom = [event.clientX, event.clientY];
  }
});
function lift(event: PointerEvent) {
  dragFrom = null;
  fingers.up(event.pointerId);
  showKnob();
}
canvas.addEventListener("pointerup", lift);
canvas.addEventListener("pointercancel", lift);
canvas.addEventListener("click", () => {
  if (choice.view !== "walk" || document.pointerLockElement === canvas) return;
  if (touching) return;
  // A browser that cannot lock the pointer rejects the request, and dragging still looks around.
  Promise.resolve(canvas.requestPointerLock()).catch(() => {});
});
document.addEventListener("pointerlockchange", showWalkHint);

document.addEventListener("keydown", (event) => onKey(event, true));
document.addEventListener("keyup", (event) => onKey(event, false));
window.addEventListener("blur", () => {
  letGo(keys);
  fingers.clear();
  showKnob();
});

function onKey(event: KeyboardEvent, down: boolean) {
  const { target } = event;
  // A menu does not keep the walk's keys: taking them here stops it choosing with them.
  const inField =
    target instanceof Element && !!target.closest("input, textarea");
  if (press(keys, event.code, down, choice.view === "walk", inField)) {
    event.preventDefault();
  }
}

/**
 * Keeps the choice to the subjects of the latest report, and shows the chosen subject's model,
 * loading it where the model shown is another.
 */
function update(reframe: boolean) {
  const subjects = report?.subjects;
  const model = report?.model;
  if (subjects == null || model == null) return;
  choice = settle(choice, subjects, subjectChosen);
  subjectChosen = true;
  const subject = chosenSubject() as Subject;
  const key = modelKey(subject);
  if (shown?.id === model && shown.key === key) {
    shown.subject = subject;
    apply(reframe);
    return;
  }
  load(model, key).catch((error) => {
    console.error(error);
    failedModel = model;
    showPanel();
  });
}

function option(value: string, text: string) {
  const element = document.createElement("option");
  element.value = value;
  element.textContent = text;
  return element;
}

/** Shows the controls as the choice and the subjects stand. */
function showControls() {
  const subject = chosenSubject();
  if (subject === undefined) return;
  controlsForm.hidden = false;
  viewSelect.value = choice.view;
  subjectSelect.replaceChildren(
    ...(report?.subjects ?? []).map((s) => option(s.id ?? "", s.label)),
  );
  subjectSelect.value = choice.subject ?? "";
  levelSelect.replaceChildren(
    ...(choice.view === "three-quarters" ? [option("", "None")] : []),
    ...subject.levels.map((l) => option(levelKey(l), l.label)),
  );
  levelSelect.value = choice.level ?? "";
  const above = choice.view !== "whole" && choice.view !== "walk";
  levelField.hidden = !above;
  const level = subject.levels.find((l) => levelKey(l) === choice.level);
  cutField.hidden = !above;
  cutRange.disabled = level === undefined;
  if (level === undefined) {
    cutValue.textContent = "None";
    return;
  }
  // The slider reaches from just above the level to the top of the subject.
  let top = level.height;
  for (const piece of shown?.model.pieces ?? []) {
    if (drawsFeature(subject, piece.feature)) top = Math.max(top, piece.top);
  }
  cutRange.max = String(
    Math.max(0.05, Math.ceil((top - level.height) * 20) / 20),
  );
  const cut = choice.cut ?? defaultCut(choice.view, subject, level);
  cutRange.value = String(cut ?? cutRange.max);
  cutValue.textContent = cut === undefined ? "None" : `${cut.toFixed(2)} m`;
}

viewSelect.addEventListener("change", () => {
  choice = { ...choice, view: viewSelect.value as View, cut: null };
  moved = false;
  if (choice.view === "walk") {
    // The walk starts again in front of the entrance.
    if (walking !== undefined) walking.subject = "";
    // The arrow keys move the walker, rather than choosing another view.
    viewSelect.blur();
  } else {
    letGo(keys);
    if (document.pointerLockElement === canvas) document.exitPointerLock();
  }
  update(true);
});
subjectSelect.addEventListener("change", () => {
  const id = subjectSelect.value === "" ? null : subjectSelect.value;
  const subject = report?.subjects?.find((s) => s.id === id);
  const first = subject === undefined ? undefined : defaultLevel(subject);
  choice = {
    ...choice,
    subject: id,
    level: first === undefined ? null : levelKey(first),
    cut: null,
  };
  moved = false;
  // The arrow keys move the walker, rather than choosing another subject.
  if (choice.view === "walk") subjectSelect.blur();
  update(true);
});
levelSelect.addEventListener("change", () => {
  choice = {
    ...choice,
    level: levelSelect.value === "" ? null : levelSelect.value,
    cut: null,
  };
  moved = false;
  update(true);
});
// While the slider is dragged, the cut follows it; when it is let go, the view is framed again.
cutRange.addEventListener("input", () => {
  choice = { ...choice, cut: Number(cutRange.value) };
  update(false);
});
cutRange.addEventListener("change", () => update(!moved));

function showPanel() {
  const {
    title: heading,
    note: text,
    lines,
  } = panelFor(report, connected, failedModel);
  title.textContent = heading;
  note.textContent = text;
  list.replaceChildren(
    ...lines.map((line) => {
      const item = document.createElement("li");
      item.textContent = line;
      return item;
    }),
  );
  panel.dataset.state = report?.built === false ? "failed" : "";
  document.title =
    report === undefined ? "Precinct" : `${report.file} - Precinct`;
}

function dispose(root: Object3D) {
  root.traverse((object) => {
    const mesh = object as Mesh;
    if (mesh.geometry === undefined) return;
    mesh.geometry.dispose();
    const materials: Material[] = Array.isArray(mesh.material)
      ? mesh.material
      : [mesh.material];
    for (const material of materials) {
      for (const value of Object.values(material)) {
        if (value?.isTexture) value.dispose();
      }
      material.dispose();
    }
  });
}

/** Loads a subject's model of the build with this identifier and puts it in place of the one shown. */
async function load(id: string, key: string) {
  const query = new URLSearchParams({ id, subject: key });
  const response = await fetch(`/model.glb?${query}`);
  // A 404 means a newer model has replaced this one, and its report is on its way.
  if (response.status === 404) return;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const gltf = await loader.parseAsync(await response.arrayBuffer(), "");
  const subject = chosenSubject();
  // The page may have moved on to another build or subject while the model loaded.
  if (report?.model !== id || subject === undefined) return;
  if (modelKey(subject) !== key) return;
  const root = gltf.scene;
  if (shown !== undefined) {
    shown.cut.dispose();
    shown.model.dispose();
    scene.remove(shown.root);
    dispose(shown.root);
  }
  scene.add(root);
  const model = new LoadedModel(root);
  shown = { id, key, root, model, cut: new Cut(model), subject };
  apply(!moved);
  showPanel();
}

showWalkHint();

const events = new EventSource("/events");
events.addEventListener("open", () => {
  connected = true;
  showPanel();
});
events.addEventListener("error", () => {
  connected = false;
  showPanel();
});
events.addEventListener("report", (event) => {
  connected = true;
  report = JSON.parse((event as MessageEvent<string>).data) as Report;
  showPanel();
  update(!moved);
});
