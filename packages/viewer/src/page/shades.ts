/**
 * A scene's figures as the page draws them: each an upright, semi-transparent shade of its height,
 * with a mark on the floor towards its facing and a label with its name over its head.
 */

import {
  type BufferGeometry,
  CanvasTexture,
  CapsuleGeometry,
  CircleGeometry,
  Group,
  Mesh,
  MeshLambertMaterial,
  type OrthographicCamera,
  type PerspectiveCamera,
  Raycaster,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Vector2,
  Vector3,
} from "three";
import type { scene } from "precinct";
import { toWorld } from "./stage.ts";
import {
  LABEL_FONT,
  LABEL_LINE_HEIGHT,
  LABEL_PADDING,
  labelSize,
} from "./label-layout.ts";

/** The height of a label's text on the screen, in CSS pixels. */
const LABEL_HEIGHT = 18;
/** A figure as drawn: its shade and its label. */
interface Shade {
  figure: scene.Figure;
  group: Group;
  label: Sprite;
  /** The label's width over its height. */
  aspect: number;
}

/** The upright body, round head and floor marker that make up a shade. */
function shadeForm(
  h: number,
  material: MeshLambertMaterial,
): [Mesh<CapsuleGeometry>, Mesh<SphereGeometry>, Mesh<CircleGeometry>] {
  const part = <G extends BufferGeometry>(
    geometry: G,
    x: number,
    y: number,
  ) => {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(x, y, 0);
    mesh.renderOrder = 1;
    return mesh;
  };
  const radius = 0.12 * h;
  const head = 0.07 * h;
  return [
    part(new CapsuleGeometry(radius, 0.8 * h - 2 * radius, 4, 16), 0, 0.4 * h),
    part(new SphereGeometry(head, 16, 12), 0, h - head),
    part(
      new CircleGeometry(0.1 * h, 3).rotateX(-Math.PI / 2),
      radius + 0.12 * h,
      0.01,
    ),
  ];
}

export class Shades {
  readonly group = new Group();
  readonly #ray = new Raycaster();
  readonly #material = new MeshLambertMaterial({
    color: 0xc8553d,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  });
  #shades: Shade[] = [];

  /** Draws these figures in place of those drawn. */
  set(figures: readonly scene.Figure[]) {
    this.dispose();
    this.#shades = figures.map((figure) => this.#shadeOf(figure));
    for (const shade of this.#shades) this.group.add(shade.group);
  }

  /** Shows the figures the view draws, and hides the others. */
  show(draws: (figure: scene.Figure) => boolean) {
    for (const shade of this.#shades) shade.group.visible = draws(shade.figure);
  }

  name(id: string | undefined) {
    for (const shade of this.#shades)
      shade.label.visible = shade.figure.id === id;
  }

  /** Picks the nearest drawn figure at a point in normalized device coordinates. */
  pick(x: number, y: number, camera: PerspectiveCamera | OrthographicCamera) {
    camera.updateMatrixWorld();
    this.group.updateWorldMatrix(true, true);
    this.#ray.setFromCamera(new Vector2(x, y), camera);
    return this.#hit(this.#ray);
  }

  #hit(ray: Raycaster) {
    let nearest: string | undefined;
    let distance = Infinity;
    for (const { figure, group } of this.#shades) {
      if (!group.visible) continue;
      const hit = ray.intersectObjects(group.children.slice(0, 2), false)[0];
      if (hit === undefined || hit.distance >= distance) continue;
      nearest = figure.id;
      distance = hit.distance;
    }
    return nearest;
  }

  /** Sizes each label to the same height on the screen, for a camera whose image is `pixels` tall. */
  fit(camera: PerspectiveCamera | OrthographicCamera, pixels: number) {
    const at = new Vector3();
    for (const { label, aspect } of this.#shades) {
      let span: number;
      if ("isPerspectiveCamera" in camera && camera.isPerspectiveCamera) {
        label.getWorldPosition(at);
        const distance = at.applyMatrix4(camera.matrixWorldInverse).z;
        const tan = Math.tan(((camera.fov / 2) * Math.PI) / 180);
        span = (2 * Math.abs(distance) * tan) / camera.zoom;
      } else {
        const ortho = camera as OrthographicCamera;
        span = (ortho.top - ortho.bottom) / ortho.zoom;
      }
      const height = (span / Math.max(pixels, 1)) * LABEL_HEIGHT * 1.5;
      label.scale.set(height * aspect, height, 1);
    }
  }

  /** Frees what the figures drawn hold. */
  dispose() {
    for (const shade of this.#shades) {
      this.group.remove(shade.group);
      shade.group.traverse((object) => {
        (object as Mesh).geometry?.dispose();
      });
      shade.label.material.map?.dispose();
      shade.label.material.dispose();
    }
    this.#shades = [];
  }

  #shadeOf(figure: scene.Figure): Shade {
    const h = figure.height;
    const group = new Group();
    // The mark on the floor points along +x, which the group turns to the facing.
    group.add(...shadeForm(h, this.#material));
    const { sprite, aspect } = labelOf(figure.label);
    sprite.visible = false;
    sprite.position.set(0, h + 0.08, 0);
    group.add(sprite);
    group.position.copy(toWorld(...figure.foot));
    group.rotation.y = (figure.facing * Math.PI) / 180;
    return { figure, group, label: sprite, aspect };
  }
}

/** A label with a figure's name, drawn on a pale ground, which stands upright over a point. */
function labelOf(text: string): { sprite: Sprite; aspect: number } {
  const { map, aspect } = labelTexture([text]);
  const sprite = new Sprite(
    new SpriteMaterial({ map, transparent: true, depthWrite: false }),
  );
  sprite.center.set(0.5, 0);
  sprite.renderOrder = 2;
  return { sprite, aspect };
}

/** Draws a name on a pale ground. */
export function labelTexture(lines: readonly string[]) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d") as CanvasRenderingContext2D;
  context.font = LABEL_FONT;
  const { width, height } = labelSize(
    lines,
    (text) => context.measureText(text).width,
  );
  canvas.width = width;
  canvas.height = height;
  context.font = LABEL_FONT;
  context.fillStyle = "rgba(255, 255, 255, 0.85)";
  context.beginPath();
  context.roundRect(0, 0, width, height, 12);
  context.fill();
  context.fillStyle = "#1d2329";
  context.textBaseline = "middle";
  for (const [i, line] of lines.entries()) {
    context.fillText(
      line,
      LABEL_PADDING,
      height / 2 + (i - (lines.length - 1) / 2) * LABEL_LINE_HEIGHT,
    );
  }
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  return { map, aspect: canvas.width / canvas.height };
}
