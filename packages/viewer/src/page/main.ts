/**
 * The page: draws the model the server holds in one of three views (the whole subject from
 * outside, a cutaway from above, or a three-quarters view with its nearest walls hidden) and lists
 * the findings. It follows the server's reports and loads each new model in place of the last,
 * keeping the view, subject and level where they still exist.
 */

import {
  type Material,
  type Mesh,
  type Object3D,
  OrthographicCamera,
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
  VIEW_CAMERAS,
} from "./stage.ts";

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

const renderer = new WebGLRenderer({ canvas, antialias: true });
renderer.localClippingEnabled = true;
const scene = litScene();
const camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 1000);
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
  if (shown === undefined) return;
  const at = shown;
  const { facing, pitch } = VIEW_CAMERAS[choice.view];
  const sight = sightOf(facing, pitch, at.subject.rotation);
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
  controls.update();
}

/** Draws the view as chosen, framing it again where `reframe` is set. */
function apply(reframe: boolean) {
  showControls();
  if (shown === undefined) return;
  const at = shown;
  hidden = nothingHidden();
  if (reframe) frame();
  if (choice.view === "three-quarters") hideNearest();
  show(at);
  draw();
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
  levelField.hidden = choice.view === "whole";
  const level = subject.levels.find((l) => levelKey(l) === choice.level);
  cutField.hidden = choice.view === "whole";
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
