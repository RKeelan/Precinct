/**
 * The page: draws the model the server holds in one of four views (the subject from any side, a
 * three-quarters view with its nearest walls hidden, a floor plan from above, or a walk at eye
 * height) with a scene's figures, takes up a scene's saved cameras, and lists the findings. Each
 * view works with a mouse and keyboard or by touch. It follows the server's reports and loads each
 * new model in place of the last, keeping the view, subject and level where they still exist.
 */

import {
  type Material,
  type Mesh,
  type Object3D,
  PerspectiveCamera,
  Vector3,
  WebGLRenderer,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { scene as scenes } from "precinct";
import {
  type FileReport,
  modelFilename,
  panelFor,
  type Report,
  type SceneReport,
  type Subject,
  type ViewerReport,
} from "../report.ts";
import {
  buttonOf,
  type Choice,
  cutByRegions,
  cutsOf,
  defaultCut,
  defaultLevel,
  drawsPiece,
  type Hidden,
  hiddenBy,
  labelsFor,
  levelKey,
  modelKey,
  removedByCut,
  settle,
  type View,
} from "./cut.ts";
import { FigureFocus, type Pointer } from "./figure-focus.ts";
import { Cut, LoadedModel, type LoadedPiece } from "./model.ts";
import { isPerspective, type OrbitPose, OrbitViewCamera } from "./orbit.ts";
import {
  drawsFigure,
  type Eye,
  follow,
  type TakenUp,
  takeUp,
} from "./scenes.ts";
import { Shades } from "./shades.ts";
import {
  isArrow,
  nextBuilding,
  nextStorey,
  noteArrow,
  type Shortcut,
  shortcutOf,
  type Turning,
  turnOf,
} from "./shortcuts.ts";
import { SpaceNames } from "./space-names.ts";
import {
  boundsOf,
  boxOf,
  litScene,
  setAspect,
  toPlot,
  toWorld,
  verticalPlan,
} from "./stage.ts";
import { TouchWalk, wishOfPush } from "./touch.ts";
import {
  canStand,
  climbs,
  collides,
  EYE,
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
const bar = document.querySelector(".bar") as HTMLElement;
const controlsForm = element<HTMLFormElement>("controls");
const fileField = element("file-field");
const fileSelect = element<HTMLSelectElement>("file-select");
const sceneSelect = element<HTMLSelectElement>("scene-select");
const cameraSelect = element<HTMLSelectElement>("camera-select");
const moreButton = element<HTMLButtonElement>("more-button");
const more = element("more");
const sceneField = element("scene-field");
const cameraField = element("camera-field");
const viewSelect = element<HTMLFieldSetElement>("view-select");
const viewOptions = viewSelect.querySelectorAll<HTMLInputElement>("input");
const subjectSelect = element<HTMLSelectElement>("subject-select");
const levelField = element("level-field");
const levelSelect = element<HTMLSelectElement>("level-select");
const cutField = element("cut-field");
const cutRange = element<HTMLInputElement>("cut-range");
const cutValue = element<HTMLOutputElement>("cut-value");
const resetView = element<HTMLButtonElement>("reset-view");
const walkHint = element("walk-hint");
const stick = element("stick");
const knob = element("knob");

// Browsers otherwise look for a favicon at the root of the origin.
const icon = document.createElement("link");
icon.rel = "icon";
icon.href = "./favicon.ico";
document.head.append(icon);

const query = new URLSearchParams(location.search);
const renderToken = query.get("render");
if (renderToken !== null) {
  document.body.classList.add("stills");
  canvas.style.width = `${query.get("width")}px`;
  canvas.style.height = `${query.get("height")}px`;
}

const renderer = new WebGLRenderer({ canvas, antialias: true });
renderer.localClippingEnabled = true;
const scene = litScene();
const orbitView = new OrbitViewCamera(canvas);
const {
  parallel: camera,
  perspective: perspectiveCamera,
  controls,
  perspectiveControls,
} = orbitView;
/** The field of view of a walk, in degrees, where a saved camera does not set it. */
const WALK_FOV = 60;
const walkCamera = new PerspectiveCamera(WALK_FOV, 1, 0.05, 2000);
const loader = new GLTFLoader();
const shades = new Shades();
const spaceNames = new SpaceNames();
const focus = new FigureFocus({
  down: startWalkPointer,
  move: moveWalkPointer,
  up: lift,
});
const planCamera = camera.clone();
scene.add(shades.group, spaceNames.group);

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
  heightOf: ReturnType<typeof cutsOf>;
}

let shown: Shown | undefined;
let report: Report | undefined;
let catalog: ViewerReport | undefined;
let fileKey: string | null = null;
let sceneKey = "";
let activeScene: SceneReport | undefined;
const sceneByFile = new Map<string, string>();
let connected = true;
/** The identifier of the latest model the page failed to load. */
let failedModel: string | null = null;
/** Whether the user has moved the camera; until then, the view is framed again on each resize. */
let moved = false;
const defaultChoice: Choice = {
  view: "free",
  subject: null,
  level: null,
  cut: null,
};
let choice = defaultChoice;
/** Whether a subject has been chosen; until one is, the page shows the whole precinct. */
let subjectChosen = false;
const nothingHidden = (): Hidden => ({ features: new Set(), regions: [] });
let hidden = nothingHidden();
let towards: [number, number, number] | undefined;
/**
 * The saved camera taken up, until the user moves the camera or chooses another view, subject,
 * level or cut.
 */
let saved: TakenUp | null = null;
/** The saved camera taken up, as the scene last had it. */
let savedCamera: scenes.Camera | null = null;
let cameraId = "";
/** Whether the walk is yet to be put where the saved camera stands. */
let eyePending = false;

interface ViewState {
  choice: Choice;
  subjectChosen: boolean;
  moved: boolean;
  cameraId: string;
  followed: scenes.Camera | null;
  settings: ReturnType<OrbitViewCamera["useSettings"]>;
  orbit?: OrbitPose;
  eye?: Eye;
}

const views = new Map<string, ViewState>();
let restoring: ViewState | undefined;
let orbitSettings = orbitView.useSettings();
const viewKey = () => JSON.stringify([fileKey, sceneKey]);

function rememberView() {
  if (fileKey === null || restoring !== undefined) return;
  views.set(viewKey(), {
    choice,
    subjectChosen,
    moved,
    cameraId,
    followed: savedCamera,
    settings: orbitSettings,
    ...(shown?.id !== report?.model
      ? {}
      : choice.view !== "walk"
        ? { orbit: orbitView.pose(choice.view) }
        : walking === undefined
          ? {}
          : {
              eye: {
                foot: toPlot(walking.walker.foot),
                height: walking.walker.eyeHeight,
                heading,
                pitch,
                fov: walkCamera.fov,
              },
            }),
  });
}

// The page draws a frame when the camera, size or model changes.
let drawing = false;
function draw() {
  if (drawing) return;
  drawing = true;
  requestAnimationFrame(() => {
    drawing = false;
    drawFrame();
  });
}

function viewedCamera() {
  if (choice.view === "walk") return walkCamera;
  if (isPerspective(choice.view)) return perspectiveCamera;
  if (choice.view !== "floor-plan") return camera;
  // OrbitControls keeps a little away from its pole to preserve the heading. Render vertically.
  return verticalPlan(planCamera, camera, controls.target);
}

function drawFrame() {
  // Several pointer events can move the camera before the next frame.
  if (choice.view === "three-quarters") hideNearest();
  const seen = viewedCamera();
  seen.updateMatrixWorld();
  const mouse = focus.mouse;
  shades.name(mouse === undefined ? focus.tapped : figureAt(mouse, seen));
  shades.fit(seen, canvas.clientHeight);
  if ("isOrthographicCamera" in seen)
    spaceNames.fit(seen, canvas.clientWidth, canvas.clientHeight);
  renderer.render(scene, seen);
}

function figureAt(pointer: Pointer, seen = viewedCamera()) {
  const at = shown;
  if (at === undefined || document.pointerLockElement === canvas)
    return undefined;
  const { left, top, width, height } = canvas.getBoundingClientRect();
  const x = (pointer.clientX - left) / width;
  const y = (pointer.clientY - top) / height;
  if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return undefined;
  return shades.pick(2 * x - 1, 1 - 2 * y, seen);
}

controls.addEventListener("change", draw);
perspectiveControls.addEventListener("change", draw);
canvas.addEventListener("webglcontextrestored", draw);
for (const orbit of [controls, perspectiveControls]) {
  orbit.addEventListener("start", moveCamera);
}

/** Notes that the user moves the camera of a view from outside. */
function moveCamera() {
  moved = true;
  leaveCamera();
}

function aspect() {
  return canvas.clientWidth / Math.max(canvas.clientHeight, 1);
}

function resize() {
  const { clientWidth: width, clientHeight: height } = canvas;
  renderer.setPixelRatio(
    renderToken === null ? Math.min(window.devicePixelRatio, 2) : 1,
  );
  renderer.setSize(width, height, false);
  if (moved || shown === undefined) setAspect(camera, aspect());
  else frame();
  for (const perspective of [walkCamera, perspectiveCamera]) {
    perspective.aspect = aspect();
    perspective.updateProjectionMatrix();
  }
  draw();
}
// The canvas changes size with the window, and with the controls above it as they wrap.
if (renderToken === null) new ResizeObserver(resize).observe(canvas);
else resize();

/** The subjects of the latest report: the whole precinct, each building, and the scene's spaces. */
function allSubjects(): Subject[] {
  return [...(report?.subjects ?? []), ...(activeScene?.spaces ?? [])];
}

/** The subject chosen, among those of the latest report. */
function chosenSubject(): Subject | undefined {
  return allSubjects().find((s) => s.id === choice.subject);
}

/** Whether the view draws a piece, before any wall is hidden. */
function inView(at: Shown, piece: LoadedPiece): boolean {
  if (!drawsPiece(at.subject, piece)) return false;
  const height = at.heightOf(piece.owner);
  return (
    height === undefined ||
    ((at.subject.precinct === undefined || piece.bottom < height - 0.001) &&
      !removedByCut(piece, piece.top, height, at.subject.slabTops))
  );
}

/** Draws the model's pieces as cut by the plane, the hidden walls and the sightlines to floors. */
function show(at: Shown) {
  if (choice.view === "walk") {
    at.model.show(() => true);
    at.cut.set(undefined, false);
    spaceNames.set([], false);
    return;
  }
  const supports = at.model.show(
    (piece) => inView(at, piece) && !hidden.features.has(piece.feature),
    hidden.regions,
    cutByRegions,
    at.model.meshes.some(
      (mesh) =>
        typeof at.heightOf(at.model.owners.get(mesh) ?? null) === "number",
    )
      ? choice.view === "floor-plan"
        ? [0, 0, 1]
        : towards
      : undefined,
    at.heightOf,
  );
  at.cut.set(
    at.heightOf,
    hidden.features.size > 0 || hidden.regions.length > 0,
  );
  spaceNames.set(
    labelsFor(choice, at.subject, supports, at.heightOf.storey),
    choice.view === "floor-plan",
  );
}

/** Sets the hidden walls and sightlines as the three-quarters camera now stands. */
function hideNearest(redraw = true) {
  if (shown === undefined) return;
  const at = shown;
  const direction = toPlot(
    camera.position.clone().sub(controls.target).normalize(),
  );
  const previous = towards;
  if (
    previous !== undefined &&
    direction.every(
      (component, i) => Math.abs(component - (previous[i] ?? 0)) <= 1e-9,
    )
  )
    return;
  towards = direction;
  const [x, y] = direction;
  const length = Math.hypot(x, y) || 1;
  const next = hiddenBy(
    at.subject.edges,
    at.subject.id,
    [x / length, y / length],
    at.subject.precinct === undefined ? undefined : at.heightOf,
  );
  hidden = next;
  if (redraw) show(at);
}

/** The points of the pieces the view draws of the subject's own, before any wall is hidden. */
function ownPoints(at: Shown) {
  return at.model.points(
    (piece) => inView(at, piece) && piece.feature !== at.subject.plot,
    at.subject.precinct === undefined ? undefined : at.heightOf,
  );
}

/** The limit for bounds that use a single uniform plane. */
function boundsTop(at: Shown) {
  return at.subject.precinct === undefined ? at.heightOf(null) : undefined;
}

/**
 * Draws the figures whose feet lie within the subject's bounds and below the plane of the view's
 * cut. Only a floor plan and a three-quarters view are cut.
 */
function showFigures(at: Shown) {
  const bounds = boxOf(ownPoints(at), at.subject.rotation, boundsTop(at));
  shades.show((figure) => {
    const owner =
      at.subject.precinct === undefined ? null : (figure.owner ?? null);
    const height = at.heightOf(owner);
    return drawsFigure(figure, bounds, height);
  });
}

/**
 * Fits the orbit camera to the part of the subject the view draws.
 */
function frame() {
  if (shown === undefined || choice.view === "walk") return;
  const at = shown;
  const corners = boundsOf(ownPoints(at), at.subject.rotation, boundsTop(at));
  if (corners === undefined) {
    if (choice.view === "saved-free" && saved?.free !== undefined) {
      orbitView.frame(
        "saved-free",
        [],
        at.subject.rotation,
        aspect(),
        [],
        saved,
      );
      return;
    }
    if (renderToken !== null) throw new Error("The subject has no bounds");
    return;
  }
  orbitView.frame(
    choice.view,
    corners,
    at.subject.rotation,
    aspect(),
    at.model.points((piece) => inView(at, piece)),
    saved ?? undefined,
  );
}

/** Draws the view as chosen, framing it again where `reframe` is set. */
function apply(reframe: boolean) {
  showControls();
  if (shown === undefined) return;
  const at = shown;
  at.heightOf = cutsOf(choice, at.subject);
  hidden = nothingHidden();
  towards = undefined;
  if (choice.view === "walk") {
    walk(at);
    if (restoring?.eye !== undefined) standAtEye(restoring.eye);
    else if (eyePending && saved?.eye !== undefined) standAtEye(saved.eye);
  } else if (reframe) {
    frame();
    if (restoring?.orbit !== undefined)
      orbitView.restore(choice.view, restoring.orbit);
  }
  restoring = undefined;
  if (choice.view === "three-quarters") hideNearest(false);
  showWalkHint();
  showFigures(at);
  focus.tapped = undefined;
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
  if (renderToken === null && lastFrame === null) {
    lastFrame = performance.now();
    requestAnimationFrame(walkFrame);
  }
  showWalkHint();
}

/** Puts the walker where the saved camera taken up stands, looking as it looks. */
function standAtEye(eye: Eye) {
  if (walking === undefined) return;
  eyePending = false;
  // The walker is held where the camera stands, which may be on a wall walk or a table, until
  // it walks.
  walking.walker.placeAt(toWorld(...eye.foot), true);
  walking.walker.eyeHeight = eye.height;
  walking.stands = true;
  heading = eye.heading;
  pitch = eye.pitch;
  walkCamera.fov = eye.fov;
  walkCamera.updateProjectionMatrix();
  aimWalk(walking.walker.eye);
}

/** Puts the walker where a walk through the model shown starts. */
function startAgain(at: Shown) {
  if (walking === undefined) return;
  walking.walker.eyeHeight = EYE;
  walkCamera.fov = WALK_FOV;
  walkCamera.updateProjectionMatrix();
  const own = boundsOf(
    at.model.points(
      (piece) =>
        drawsPiece(at.subject, piece) && piece.feature !== at.subject.plot,
    ),
    at.subject.rotation,
  );
  const centre = (own ?? []).reduce((sum, c) => sum.add(c), new Vector3());
  centre.divideScalar(Math.max(own?.length ?? 0, 1));
  const [x, y] = toPlot(centre);
  // The bounds' diagonal in plan, from the lowest corner to its opposite on the same height.
  const across =
    own === undefined ? 0 : (own[0] as Vector3).distanceTo(own[6] as Vector3);
  const plotFloors = at.subject.precinct?.levels
    .flatMap(({ heights }) =>
      heights.filter(({ owner }) => owner === null).map(({ height }) => height),
    )
    .sort((a, b) => a - b);
  const floor =
    plotFloors === undefined
      ? defaultLevel(at.subject)?.height
      : (plotFloors.find((height) => height >= -0.001) ?? plotFloors[0]);
  const start = startOf(at.subject.entrances, walking.world, {
    centre: [x, y],
    floor: floor ?? 0,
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
  if (wish.lengthSq() > 0) leaveCamera();
  aimWalk(walker.eye);
  drawFrame();
  requestAnimationFrame(walkFrame);
}

function aimWalk(eye: Vector3) {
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
}

/** Whether touch is in use: from the start on a touch screen, and from any touch until a mouse or pen is used. */
let touching = matchMedia("(pointer: coarse)").matches;
/** Whether a finger has touched the walk's view, after which the hint is not needed. */
let touchedWalk = false;
const fingers = new TouchWalk();

const MOUSE_HINT =
  "Click to look around. Move with ESDF or the arrow keys. Press Esc to release the mouse.";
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
  if (dx !== 0 || dy !== 0) leaveCamera();
  heading -= dx * TURN;
  pitch = Math.max(-1.5, Math.min(1.5, pitch - dy * TURN));
}

// A click locks the pointer, so that the mouse looks around until Esc releases it. Until then, or
// where the pointer cannot be locked, dragging looks around.
// A finger is handled by the touch controls, with no pointer lock.
let dragFrom: [number, number] | null = null;
/** Whether the last press on the view closed the panel under More, which is all its click does. */
let closedMore = false;
document.addEventListener("pointerdown", usePointer, { capture: true });
canvas.addEventListener("pointerdown", (event) => {
  focus.down(event);
  draw();
});
canvas.addEventListener("pointermove", (event) => {
  focus.move(event);
  draw();
});
canvas.addEventListener("pointerup", (event) => {
  focus.up(event, () => figureAt(event));
  draw();
});
canvas.addEventListener("pointercancel", (event) => focus.cancel(event));
canvas.addEventListener("pointerleave", () => {
  focus.mouse = undefined;
  draw();
});
function startWalkPointer(event: PointerEvent): boolean {
  if (choice.view !== "walk") return false;
  if (event.pointerType === "touch") {
    const centre = stickCentre();
    const claimed = fingers.downAt(event, stick.hidden ? undefined : centre);
    canvas.setPointerCapture(event.pointerId);
    touchedWalk = true;
    showWalkHint();
    return claimed;
  }
  dragFrom = [event.clientX, event.clientY];
  return true;
}
function moveWalkPointer(event: PointerEvent) {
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
}
function lift(event: PointerEvent) {
  dragFrom = null;
  fingers.up(event.pointerId);
  showKnob();
}
canvas.addEventListener("click", () => {
  if (choice.view !== "walk" || document.pointerLockElement === canvas) return;
  if (touching || closedMore) return;
  // A browser that cannot lock the pointer rejects the request, and dragging still looks around.
  Promise.resolve(canvas.requestPointerLock()).catch(() => {});
});
document.addEventListener("pointerlockchange", showWalkHint);

/** The arrow keys held down in a view that turns. */
const turning: Turning = {
  ArrowLeft: false,
  ArrowRight: false,
  ArrowUp: false,
  ArrowDown: false,
};
/** When the arrow keys were first held, and the time the view has turned up to, in milliseconds. */
let turnStart = 0;
let turnedTo = 0;
let turnLoop = false;

/** Turns the view for the arrow keys held up to a time. */
function turnUpTo(time: number) {
  if (!orbitView.turns) return;
  const to = Math.max(time, turnedTo);
  const [right, up] = turnOf(
    turning,
    (turnedTo - turnStart) / 1000,
    (to - turnStart) / 1000,
  );
  turnedTo = to;
  if (right === 0 && up === 0) return;
  moveCamera();
  orbitView.turn(right, up);
}

/** Turns the view while an arrow key is held. A key held into a view that does not turn is let go. */
function turnFrame(time: number) {
  if (!orbitView.turns) letGoArrows();
  turnLoop = Object.values(turning).includes(true);
  if (!turnLoop) return;
  turnUpTo(time);
  requestAnimationFrame(turnFrame);
}

function letGoArrows() {
  for (const code of Object.keys(turning)) noteArrow(turning, code, false);
}

/** Takes an arrow key pressed to turn the view, and returns whether it did. */
function turnKey(event: KeyboardEvent) {
  if (!orbitView.turns || !isArrow(event)) return false;
  if (Object.values(turning).includes(true)) turnUpTo(event.timeStamp);
  else turnStart = turnedTo = event.timeStamp;
  noteArrow(turning, event.code, true);
  if (!turnLoop) requestAnimationFrame(turnFrame);
  turnLoop = true;
  return true;
}

// Whether the pointer was used last, and the control that it gave the focus to.
let byPointer = false;
let pointed: EventTarget | null = null;
document.addEventListener(
  "pointerdown",
  ({ target }) => {
    byPointer = true;
    const { activeElement } = document;
    if (target instanceof Node && activeElement?.contains(target))
      pointed = activeElement;
  },
  true,
);
document.addEventListener("keydown", () => (byPointer = false), true);
document.addEventListener("focusin", ({ target }) => {
  pointed = byPointer ? target : null;
});

/**
 * The control that keeps the keys it uses from the page: one that has the focus from the keyboard,
 * or a menu while it is open. One that has the focus from the pointer gives them up, so that the
 * keys move the view or the walker again.
 */
function keeperOf({ target }: KeyboardEvent): Element | null {
  if (!(target instanceof Element)) return null;
  if (target instanceof HTMLSelectElement && isOpen(target)) return target;
  return target === pointed ? null : target.closest("input, select, #findings");
}

document.addEventListener("keydown", (event) => onKey(event, true));
document.addEventListener("keyup", (event) => onKey(event, false));
window.addEventListener("blur", () => {
  letGo(keys);
  letGoArrows();
  fingers.clear();
  showKnob();
});

function onKey(event: KeyboardEvent, down: boolean) {
  const { target } = event;
  // A key goes up in any view, so that none stays held after the view changes.
  if (!down && Object.hasOwn(turning, event.code)) {
    turnUpTo(event.timeStamp);
    noteArrow(turning, event.code, false);
  }
  // A menu does not keep the walk's keys: taking them here stops it choosing with them.
  const inField =
    target instanceof Element &&
    target !== pointed &&
    !!target.closest("input, textarea");
  if (press(keys, event.code, down, choice.view === "walk", inField)) {
    event.preventDefault();
    return;
  }
  const shortcut = shortcutOf(event);
  if (!down || (shortcut === undefined && !isArrow(event))) return;
  const keeper = keeperOf(event);
  if (keeper === null) {
    // The control pointed at would use the key too.
    if (target === pointed && target instanceof HTMLElement) {
      target.blur();
      event.preventDefault();
    }
    if (turnKey(event)) {
      event.preventDefault();
      return;
    }
  }
  if (shortcut === undefined || controlsForm.hidden) return;
  // The numbers are of no use to a control, unless it is an open menu. A closed one, and the view
  // buttons, have no need of the rest either.
  const open = keeper instanceof HTMLSelectElement && isOpen(keeper);
  const scrolls = keeper === cutRange || keeper?.id === "findings";
  if (open || (scrolls && shortcut.choose !== "view")) return;
  event.preventDefault();
  if (!event.repeat) take(shortcut);
}

/** Whether a menu is open, where the browser can tell. */
function isOpen(menu: HTMLSelectElement) {
  return CSS.supports("selector(:open)") && menu.matches(":open");
}

/** Does what a shortcut stands for, as if chosen in the bar. */
function take(shortcut: Shortcut) {
  if (shortcut.choose === "view") {
    const button = viewOptions[shortcut.index];
    if (button === undefined) return;
    // The focus stays on the checked button, where it is among the views, but not in a walk, whose
    // keys it would take.
    if (viewSelect.contains(document.activeElement)) {
      if (button.value === "walk")
        (document.activeElement as HTMLElement).blur();
      else button.focus();
    }
    button.click();
    return;
  }
  const building = shortcut.choose === "building";
  const menu = building ? subjectSelect : levelSelect;
  if (!building && levelField.hidden) return;
  const values = [...menu.options].map((item) => item.value);
  const next = (building ? nextBuilding : nextStorey)(
    values,
    menu.value,
    shortcut.by,
  );
  if (next === undefined || next === menu.value) return;
  menu.value = next;
  menu.dispatchEvent(new Event("change"));
}

/**
 * Keeps the choice to the subjects of the latest report, and shows the chosen subject's model,
 * loading it where the model shown is another.
 */
async function update(reframe: boolean) {
  const subjects = report?.subjects;
  const model = report?.model;
  if (subjects == null || model == null) return;
  choice = settle(choice, allSubjects(), subjectChosen);
  subjectChosen = true;
  orbitView.enable(choice.view);
  const subject = chosenSubject() as Subject;
  const key = modelKey(subject);
  if (shown?.id === model && shown.key === key) {
    shown.subject = subject;
    apply(reframe);
    return;
  }
  try {
    await load(model, key);
  } catch (error) {
    if (renderToken !== null) throw error;
    console.error(error);
    failedModel = model;
    showPanel();
  }
}

function option(value: string, text: string) {
  const element = document.createElement("option");
  element.value = value;
  element.textContent = text;
  return element;
}

/** Shows the controls as the choice and the subjects stand. */
function showControls() {
  const files = catalog?.files ?? [];
  const file = files.find((entry) => entry.key === fileKey);
  controlsForm.hidden = files.length === 0;
  fileField.hidden = files.length < 2;
  fileSelect.replaceChildren(
    ...files.map(({ key, report }) => option(key, report.title ?? report.file)),
  );
  fileSelect.value = fileKey ?? "";
  sceneField.hidden = !file?.scenes.length;
  sceneSelect.replaceChildren(
    option("", "None"),
    ...(file?.scenes ?? []).map((scene) => option(scene.key, scene.label)),
  );
  sceneSelect.value = sceneKey;
  showCameras();
  const subject = chosenSubject();
  if (subject === undefined) return;
  for (const input of viewOptions)
    input.checked = input.value === buttonOf(choice.view);
  // A space is listed while it is the subject, as a saved camera chooses it.
  const listed = [...(report?.subjects ?? [])];
  if (subject.space !== undefined) listed.push(subject);
  subjectSelect.replaceChildren(
    ...listed.map((s) => option(s.id ?? "", s.label)),
  );
  subjectSelect.value = choice.subject ?? "";
  levelSelect.replaceChildren(
    ...(choice.view === "three-quarters" ? [option("", "All levels")] : []),
    ...subject.levels.map((l) => option(levelKey(l), l.label)),
  );
  levelSelect.value = choice.level ?? "";
  // A space is not cut, nor is a subject without levels.
  const above =
    (choice.view === "floor-plan" || choice.view === "three-quarters") &&
    subject.space === undefined &&
    subject.levels.length > 0;
  levelField.hidden = !above;
  const level = subject.levels.find((l) => levelKey(l) === choice.level);
  cutField.hidden = !above;
  cutRange.disabled = level === undefined;
  if (level === undefined) {
    cutValue.textContent = "None";
    return;
  }
  // The slider reaches from just above the level to the top of the subject.
  const baseOf = cutsOf({ ...choice, cut: 0 }, subject);
  let rise = 0;
  for (const piece of shown?.model.pieces ?? []) {
    const base = baseOf(piece.owner);
    if (typeof base === "number" && drawsPiece(subject, piece)) {
      rise = Math.max(rise, piece.top - base);
    }
  }
  cutRange.max = String(Math.max(0.05, Math.ceil(rise * 20) / 20));
  const cut = choice.cut ?? defaultCut(choice.view, subject, level);
  cutRange.value = String(cut ?? cutRange.max);
  cutValue.textContent =
    choice.cut === null &&
    subject.precinct !== undefined &&
    choice.view === "three-quarters"
      ? "Auto"
      : cut === undefined
        ? "None"
        : `${cut.toFixed(2)} m`;
}

/** Lists the scene's saved cameras, showing the one taken up, if any. */
function showCameras() {
  const cameras = activeScene?.cameras ?? [];
  cameraField.hidden = cameras.length === 0;
  cameraSelect.replaceChildren(
    option("", "None"),
    ...cameras.map((c) => option(c.id, c.label)),
  );
  cameraSelect.value = cameras.some((c) => c.id === cameraId) ? cameraId : "";
}

/** Stops following the saved camera taken up, as the user moves or chooses another view. */
function leaveCamera() {
  saved = null;
  savedCamera = null;
  eyePending = false;
}

/**
 * Leaves the saved camera taken up and its name in the menu, and any view yet to be restored, as
 * the user sets up a view. A view from outside goes back from the camera's projection to Free's
 * own.
 */
function dropCamera() {
  leaveCamera();
  restoring = undefined;
  cameraId = "";
  choice = { ...choice, view: buttonOf(choice.view) };
}

cameraSelect.addEventListener("change", () => {
  const camera = activeScene?.cameras.find((c) => c.id === cameraSelect.value);
  closeMore();
  if (camera !== undefined) {
    takeUpCamera(camera);
    return;
  }
  const { view } = choice;
  dropCamera();
  if (choice.view === view) return;
  moved = false;
  update(true);
});

/** Takes up a saved camera: its view, subject, level and cut, and where it stands and looks. */
function takeUpCamera(camera: scenes.Camera) {
  restoring = undefined;
  saved = takeUp(camera);
  savedCamera = camera;
  cameraId = camera.id;
  eyePending = saved.eye !== undefined;
  choice = saved.choice;
  subjectChosen = true;
  moved = false;
  if (choice.view === "walk") {
    if (walking !== undefined) walking.subject = "";
  } else {
    letGo(keys);
    if (document.pointerLockElement === canvas) document.exitPointerLock();
  }
  return update(true);
}

viewSelect.addEventListener("change", (event) => {
  if (event.target instanceof HTMLInputElement) chooseView(event.target);
});
// Free's button is already checked while a saved camera looks from outside, so it does not change.
// Browsers differ on whether Space then clicks it.
viewSelect.addEventListener("click", chooseAgain);
viewSelect.addEventListener("keyup", (event) => {
  if (event.key === " ") chooseAgain(event);
});

/** Chooses the view of a checked button that stands for the saved camera shown. */
function chooseAgain({ target }: Event) {
  if (
    target instanceof HTMLInputElement &&
    target.value === buttonOf(choice.view) &&
    target.value !== choice.view
  )
    chooseView(target);
}

function chooseView(button: HTMLInputElement) {
  dropCamera();
  choice = { ...choice, view: button.value as View, cut: null };
  moved = false;
  if (choice.view === "walk") {
    // The walk starts again in front of the entrance.
    if (walking !== undefined) walking.subject = "";
  } else {
    letGo(keys);
    if (document.pointerLockElement === canvas) document.exitPointerLock();
  }
  update(true);
}
subjectSelect.addEventListener("change", () => {
  dropCamera();
  const id = subjectSelect.value === "" ? null : subjectSelect.value;
  const subject = allSubjects().find((s) => s.id === id);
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
  dropCamera();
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
  dropCamera();
  choice = { ...choice, cut: Number(cutRange.value) };
  update(false);
});
cutRange.addEventListener("change", () => update(true));

resetView.addEventListener("click", () => {
  dropCamera();
  closeMore();
  if (choice.view === "walk") {
    if (walking !== undefined) walking.subject = "";
  } else {
    orbitView.reset(choice.view);
  }
  moved = false;
  update(true);
});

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
    report === undefined
      ? "Precinct"
      : `${report.title ?? report.file} - Precinct`;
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

function clearModel() {
  if (shown === undefined) return;
  shown.cut.dispose();
  shown.model.dispose();
  scene.remove(shown.root);
  dispose(shown.root);
  shown = undefined;
  walking = undefined;
  spaceNames.set([], false);
  focus.tapped = undefined;
  draw();
}

/** Loads a subject's model of the build with this identifier and puts it in place of the one shown. */
async function load(id: string, key: string) {
  const query = new URLSearchParams({ id, subject: key });
  const response = await fetch(
    catalogUrl ? `./${modelFilename(id, key)}` : `./model.glb?${query}`,
  );
  // A 404 means a newer model has replaced this one, and its report is on its way.
  if (!catalogUrl && response.status === 404 && renderToken === null) return;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const gltf = await loader.parseAsync(await response.arrayBuffer(), "");
  const subject = chosenSubject();
  // The page may have moved on to another build or subject while the model loaded.
  if (report?.model !== id || subject === undefined) return;
  if (modelKey(subject) !== key) return;
  const root = gltf.scene;
  const previousWalk = walking;
  clearModel();
  walking = previousWalk;
  scene.add(root);
  const owners =
    key === ""
      ? report.subjects?.find((s) => s.id === null)?.precinct?.owners
      : undefined;
  const model = new LoadedModel(
    root,
    owners === undefined
      ? undefined
      : (feature) =>
          Object.hasOwn(owners, feature) ? (owners[feature] ?? null) : null,
  );
  shown = {
    id,
    key,
    root,
    model,
    cut: new Cut(model),
    subject,
    heightOf: cutsOf(choice, subject),
  };
  apply(true);
  showPanel();
}

/** Closes the panel of controls under More, where it is open. The focus in it goes back to More. */
function closeMore() {
  if (more.matches(":popover-open")) more.hidePopover();
}
more.addEventListener("beforetoggle", (event) => {
  moreButton.ariaExpanded = String(event.newState === "open");
});
// Some versions of Safari on iOS leave a popover open when the page outside it is tapped.
canvas.addEventListener("pointerdown", () => {
  closedMore = more.matches(":popover-open");
  closeMore();
});
new ResizeObserver(() => {
  document.body.style.setProperty("--bar-height", `${bar.offsetHeight}px`);
}).observe(bar);

showWalkHint();

const catalogUrl = document.querySelector<HTMLMetaElement>(
  'meta[name="precinct-catalog"]',
)?.content;
const events = catalogUrl ? null : new EventSource("./events");
events?.addEventListener("open", () => {
  connected = true;
  showPanel();
});
events?.addEventListener("error", () => {
  connected = false;
  showPanel();
});
/** Shows the building and scene chosen in the latest report. */
function select(file: FileReport | undefined, key: string) {
  const next = file?.scenes.find((scene) => scene.key === key);
  const switched =
    fileKey !== (file?.key ?? null) || sceneKey !== (next?.key ?? "");
  if (switched) {
    rememberView();
    fileKey = file?.key ?? null;
    sceneKey = next?.key ?? "";
    if (fileKey !== null) sceneByFile.set(fileKey, sceneKey);
    restoring = views.get(viewKey());
    orbitSettings = orbitView.useSettings(restoring?.settings);
    choice = restoring?.choice ?? defaultChoice;
    subjectChosen = restoring?.subjectChosen ?? false;
    moved = restoring?.moved ?? false;
    cameraId = restoring?.cameraId ?? "";
    savedCamera = restoring?.followed ?? null;
    saved = savedCamera === null ? null : takeUp(savedCamera);
    eyePending = false;
    if (walking !== undefined) walking.subject = "";
    letGo(keys);
    if (document.pointerLockElement === canvas) document.exitPointerLock();
  }
  report = file?.report ?? catalog?.fallback;
  activeScene = next;
  if (report?.model == null) clearModel();
  shades.set(next?.figures ?? []);
  focus.tapped = undefined;
  shades.show(() => false);
  showPanel();
  showControls();
  if (renderToken !== null) {
    events?.close();
    void captureStills(renderToken, next?.cameras ?? []);
    return;
  }
  // The saved camera taken up follows the scene file as it changes.
  if (savedCamera !== null) {
    const updateCamera = follow(savedCamera, next?.cameras ?? []);
    if (updateCamera === "leave") {
      // The view stays where the camera left it, as though the user had moved it there.
      leaveCamera();
      moved = true;
    } else if (updateCamera !== "keep") {
      takeUpCamera(updateCamera);
      return;
    }
  }
  update(switched || !moved);
}

fileSelect.addEventListener("change", () => {
  const file = catalog?.files.find(({ key }) => key === fileSelect.value);
  fileSelect.blur();
  select(file, sceneByFile.get(fileSelect.value) ?? "");
});
sceneSelect.addEventListener("change", () => {
  closeMore();
  select(
    catalog?.files.find(({ key }) => key === fileKey),
    sceneSelect.value,
  );
});

function receive(data: ViewerReport) {
  connected = true;
  catalog = data;
  const current = catalog.files.find(({ key }) => key === fileKey);
  const file =
    current ?? catalog.files.find(({ key }) => key === catalog?.initialFile);
  const key =
    current !== undefined
      ? sceneKey
      : fileKey === null
        ? (catalog.initialScene ?? "")
        : "";
  select(file, key);
}

events?.addEventListener("report", (event) =>
  receive(JSON.parse((event as MessageEvent<string>).data)),
);
if (catalogUrl) {
  fetch(catalogUrl)
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    })
    .then(receive)
    .catch((error) => {
      console.error(error);
      title.textContent = "Could not load precincts";
    });
}

/** Takes up and captures one camera at a time, keeping its model and frame together. */
async function captureStills(token: string, cameras: readonly scenes.Camera[]) {
  for (const camera of cameras) {
    const query = new URLSearchParams({ token, camera: camera.id });
    try {
      await takeUpCamera(camera);
      if (
        shown === undefined ||
        saved === null ||
        choice.subject !== saved.choice.subject ||
        (saved.choice.level !== null && choice.level !== saved.choice.level) ||
        eyePending
      ) {
        throw new Error("The viewer could not take up the camera");
      }
      await new Promise<void>((ready) => requestAnimationFrame(() => ready()));
      // Capture in the same turn as drawing, before WebGL clears the drawing buffer.
      drawFrame();
      if (renderer.getContext().isContextLost()) {
        throw new Error("The WebGL context was lost");
      }
      const png = await new Promise<Blob | null>((ready) =>
        canvas.toBlob(ready, "image/png"),
      );
      if (png === null) throw new Error("Could not encode the PNG");
      const response = await fetch(`./stills?${query}`, {
        method: "POST",
        body: png,
      });
      if (!response.ok) throw new Error(await response.text());
    } catch (error) {
      query.set("error", "");
      await fetch(`./stills?${query}`, {
        method: "POST",
        body: error instanceof Error ? error.message : String(error),
      });
      return;
    }
  }
}
