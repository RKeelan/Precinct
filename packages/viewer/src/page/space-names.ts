import {
  Group,
  Mesh,
  MeshBasicMaterial,
  type OrthographicCamera,
  PlaneGeometry,
  Quaternion,
  Sprite,
  SpriteMaterial,
  Vector3,
} from "three";
import type { labelsFor } from "./cut.ts";
import { LABEL_FONT, layoutPlanLabels } from "./label-layout.ts";
import { labelTexture } from "./shades.ts";
import { toWorld } from "./stage.ts";

type Name = Mesh<PlaneGeometry, MeshBasicMaterial> | Sprite;
type Label = ReturnType<typeof labelsFor>[number];
const FLOOR_OFFSET = 0.002;

/** Places both views in the same world frame as the exported floor. */
export function spaceNamePosition(at: Label["at"], plan: boolean) {
  return toWorld(at[0], at[1], at[2] + (plan ? 0 : FLOOR_OFFSET));
}

/** Space names lie on the floor in three-quarters and face the camera in floor plans. */
export class SpaceNames {
  readonly group = new Group();
  readonly #plane = new PlaneGeometry().rotateX(-Math.PI / 2);
  #names = new Map<
    string,
    { label: Label; object: Name; aspect: number; lines: string }
  >();
  #placement = "";

  set(labels: ReturnType<typeof labelsFor>, plan: boolean) {
    const placement = JSON.stringify([plan, labels]);
    if (this.#placement === placement) return;
    this.#placement = placement;
    for (const { object } of this.#names.values()) {
      object.removeFromParent();
      object.material.map?.dispose();
      object.material.dispose();
    }
    this.#names.clear();
    for (const label of labels) {
      const { id, text, at } = label;
      const { map, aspect } = labelTexture([text]);
      const options = {
        map,
        transparent: true,
        depthWrite: false,
        depthTest: !plan,
      };
      const object = plan
        ? new Sprite(new SpriteMaterial(options))
        : new Mesh(this.#plane, new MeshBasicMaterial(options));
      object.position.copy(spaceNamePosition(at, plan));
      object.renderOrder = 1;
      this.group.add(object);
      this.#names.set(id, {
        label,
        object,
        aspect,
        lines: JSON.stringify([text]),
      });
    }
  }

  #measurements = new Map<string, number>();
  #context?: CanvasRenderingContext2D;

  #measure = (text: string) => {
    const measured = this.#measurements.get(text);
    if (measured !== undefined) return measured;
    this.#context ??= document
      .createElement("canvas")
      .getContext("2d") as CanvasRenderingContext2D;
    const context = this.#context;
    context.font = LABEL_FONT;
    const width = context.measureText(text).width;
    this.#measurements.set(text, width);
    return width;
  };

  fit(camera: OrthographicCamera, width: number, height: number) {
    const pixelsPerMetre =
      (Math.max(height, 1) * camera.zoom) / (camera.top - camera.bottom);
    const plan = [];
    const right = new Vector3(1, 0, 0).applyQuaternion(
      camera.getWorldQuaternion(new Quaternion()),
    );
    for (const { label, object, aspect } of this.#names.values()) {
      if (object instanceof Sprite) {
        const { x, y } = object.position.clone().project(camera);
        plan.push({
          ...label,
          x: (x * width) / 2,
          y: (y * height) / 2,
          radius: label.clearance * pixelsPerMetre,
        });
      } else {
        const height = Math.min(
          0.3,
          2 / aspect,
          (2 * label.clearance) / Math.hypot(aspect, 1),
        );
        object.scale.set(aspect * height, 1, height);
        object.rotation.y = Math.atan2(-right.z, right.x);
      }
    }
    for (const { box, lines, blockedBy } of layoutPlanLabels(
      plan,
      this.#measure,
    )) {
      const name = this.#names.get(box.id);
      if (name === undefined) continue;
      const { object } = name;
      object.visible = blockedBy === undefined;
      if (!object.visible) continue;
      const key = JSON.stringify(lines);
      if (name.lines !== key) {
        object.material.map?.dispose();
        object.material.map = labelTexture(lines).map;
        name.lines = key;
      }
      object.scale.set(
        box.width / pixelsPerMetre,
        box.height / pixelsPerMetre,
        1,
      );
    }
  }
}
