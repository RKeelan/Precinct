import { expect, test } from "bun:test";
import {
  type CapsuleGeometry,
  type CircleGeometry,
  type Mesh,
  OrthographicCamera,
  PerspectiveCamera,
  type Sprite,
  Vector3,
} from "three";
import { Shades } from "./shades.ts";

test("a figure draws a centred body and head and a floor marker facing forward", () => {
  const context = {
    measureText: () => ({ width: 60 }),
    beginPath() {},
    roundRect() {},
    fill() {},
    fillText() {},
  };
  const document = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createElement: () => ({ getContext: () => context }) },
  });
  const shades = new Shades();
  try {
    shades.set([
      {
        id: "visitor",
        label: "Visitor",
        foot: [0, 0, 0],
        height: 1.8,
        facing: 90,
      },
    ]);
    const group = shades.group.children[0];
    if (group === undefined) throw new Error("The figure was not drawn");
    expect(group.children).toHaveLength(4);
    const [body, head, facing, label] = group.children as [
      Mesh<CapsuleGeometry>,
      Mesh,
      Mesh<CircleGeometry>,
      Sprite,
    ];
    expect([
      body.geometry.type,
      head.geometry.type,
      facing.geometry.type,
    ]).toEqual(["CapsuleGeometry", "SphereGeometry", "CircleGeometry"]);
    expect(body.position.x).toBe(0);
    expect(head.position.x).toBe(0);
    expect(facing.position.x).toBeGreaterThan(body.geometry.parameters.radius);
    expect(facing.position.y).toBeCloseTo(0.01);
    expect(facing.geometry.parameters.segments).toBe(3);
    const point = facing.getWorldPosition(new Vector3());
    expect(point.x).toBeCloseTo(0);
    expect(point.z).toBeLessThan(0);
    shades.show(() => false);
    expect(group.visible).toBe(false);
    shades.show(() => true);
    expect(group.visible).toBe(true);
    const perspective = new PerspectiveCamera(50);
    perspective.position.z = 4;
    perspective.updateMatrixWorld();
    for (const camera of [new OrthographicCamera(), perspective]) {
      shades.fit(camera, 600);
      expect(label.scale.y).toBeGreaterThan(0);
    }
    shades.set([]);
    expect(shades.group.children).toEqual([]);
  } finally {
    shades.dispose();
    if (document === undefined) Reflect.deleteProperty(globalThis, "document");
    else Object.defineProperty(globalThis, "document", document);
  }
});
