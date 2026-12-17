/**
 * The page: draws the model the server holds, seen from outside with an orbit camera, and lists
 * the findings. It follows the server's reports and loads each new model in place of the last.
 */

import {
  type Material,
  type Mesh,
  type Object3D,
  PerspectiveCamera,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { panelFor, type Report } from "../report.ts";
import { frame, litScene } from "./stage.ts";

const canvas = document.getElementById("view") as HTMLCanvasElement;
const panel = document.getElementById("findings") as HTMLElement;
const title = document.getElementById("findings-title") as HTMLElement;
const note = document.getElementById("findings-note") as HTMLElement;
const list = document.getElementById("findings-list") as HTMLUListElement;

const renderer = new WebGLRenderer({ canvas, antialias: true });
const scene = litScene();
const camera = new PerspectiveCamera(45, 1, 0.1, 1000);
camera.position.set(20, 15, 20);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
const loader = new GLTFLoader();

let shown: { id: string; root: Object3D } | undefined;
let report: Report | undefined;
let connected = true;
/** The identifier of the latest model the page failed to load. */
let failedModel: string | null = null;
/** Whether the user has moved the camera; until then, the view is framed again on each resize. */
let moved = false;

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
controls.addEventListener("change", draw);
canvas.addEventListener("webglcontextrestored", draw);
controls.addEventListener("start", () => {
  moved = true;
});

function frameModel() {
  if (shown === undefined) return;
  controls.target.copy(frame(camera, shown.root));
  controls.update();
}

function resize() {
  const { clientWidth: width, clientHeight: height } = canvas;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  if (!moved) frameModel();
  draw();
}
window.addEventListener("resize", resize);
resize();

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

/** Loads the model with this identifier and puts it in place of the one shown. */
async function load(id: string, pieces: Report["pieces"]) {
  const response = await fetch(`/model.glb?id=${encodeURIComponent(id)}`);
  // A 404 means a newer model has replaced this one, and its report is on its way.
  if (response.status === 404) return;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const gltf = await loader.parseAsync(await response.arrayBuffer(), "");
  if (report?.model !== id) return;
  const root = gltf.scene;
  root.userData.pieces = pieces;
  const first = shown === undefined;
  if (shown !== undefined) {
    scene.remove(shown.root);
    dispose(shown.root);
  }
  scene.add(root);
  shown = { id, root };
  if (first || !moved) frameModel();
  showPanel();
  draw();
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
  if (report.model !== null && report.model !== shown?.id) {
    const id = report.model;
    load(id, report.pieces).catch((error) => {
      console.error(error);
      failedModel = id;
      showPanel();
    });
  }
});
