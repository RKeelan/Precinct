import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { parseBuilding, parseScene, resolve, scene as scenes } from "precinct";
import {
  BoxGeometry,
  type CapsuleGeometry,
  type CircleGeometry,
  DataTexture,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  Scene,
  type Sprite,
  Vector3,
} from "three";
import { Shades } from "./shades.ts";
import { SpaceNames } from "./space-names.ts";
import { toWorld } from "./stage.ts";

const examples = new URL("../../../../examples/", import.meta.url);
const sceneFiles = [
  ...new Bun.Glob("**/*.scene.json").scanSync({ cwd: fileURLToPath(examples) }),
].sort();
const exampleFigures = await Promise.all(
  sceneFiles.map(async (file) => {
    const url = new URL(file, examples);
    const parsed = parseScene(await Bun.file(url).text());
    if (!parsed.ok) throw new Error(`Invalid example scene: ${file}`);
    const building = parseBuilding(
      await Bun.file(new URL(parsed.file.building, url)).text(),
    );
    if (!building.ok) throw new Error(`Invalid building for scene: ${file}`);
    return scenes.resolveScene(parsed.file, resolve(building.file).building)
      .scene.figures;
  }),
);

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
    const camera = new PerspectiveCamera(50, 1, 0.05);
    camera.position.set(0.04, 1.65, 4);
    const scene = new Scene();
    scene.add(shades.group);
    expect(label.visible).toBe(false);
    expect(shades.pick(0, 0, camera)).toBe("visitor");
    for (const [z, alphaTest] of [
      [3.98, 0],
      [2, 0.5],
      [2, 0],
    ] as const) {
      const map =
        alphaTest > 0 ? new DataTexture(new Uint8Array(4), 1, 1) : null;
      const screen = new Mesh(
        new BoxGeometry(2, 4, 0.002),
        new MeshBasicMaterial({ alphaTest, map }),
      );
      screen.position.z = z;
      scene.add(screen);
      scene.updateMatrixWorld(true);
      expect(shades.pick(0, 0, camera)).toBe("visitor");
      scene.remove(screen);
      screen.geometry.dispose();
      screen.material.dispose();
      map?.dispose();
    }
    shades.name("visitor");
    expect(label.visible).toBe(true);
    shades.name(undefined);
    expect(label.visible).toBe(false);
    camera.position.x = 5;
    expect(shades.pick(0, 0, camera)).toBeUndefined();
    camera.position.x = 0.04;
    shades.show(() => false);
    expect(group.visible).toBe(false);
    expect(shades.pick(0, 0, camera)).toBeUndefined();
    shades.show(() => true);
    expect(group.visible).toBe(true);
    const perspective = new PerspectiveCamera(50);
    perspective.position.z = 4;
    perspective.updateMatrixWorld();
    for (const camera of [new OrthographicCamera(), perspective]) {
      shades.fit(camera, 600);
      expect(label.scale.y).toBeGreaterThan(0);
    }
    const visitor = {
      id: "visitor",
      label: "Visitor",
      foot: [0, 0, 0] as [number, number, number],
      height: 1.8,
      facing: 90,
    };
    const near = {
      ...visitor,
      id: "near",
      foot: [0, -1, 0] as [number, number, number],
    };
    for (const figures of [
      [visitor, near],
      [near, visitor],
    ]) {
      shades.set(figures);
      expect(shades.pick(0, 0, camera)).toBe("near");
      shades.show(({ id }) => id !== "near");
      expect(shades.pick(0, 0, camera)).toBe("visitor");
    }
    for (const figures of exampleFigures) {
      for (const figure of figures) {
        shades.set([figure]);
        for (const camera of [
          new PerspectiveCamera(),
          new OrthographicCamera(),
        ]) {
          const target = toWorld(...figure.foot).add(
            new Vector3(0, figure.height * 0.4, 0),
          );
          camera.position.copy(target).add(new Vector3(0, 0, 4));
          camera.lookAt(target);
          expect(shades.pick(0, 0, camera)).toBe(figure.id);
        }
      }
    }
    shades.set([]);
    expect(shades.group.children).toEqual([]);
  } finally {
    shades.dispose();
    if (document === undefined) Reflect.deleteProperty(globalThis, "document");
    else Object.defineProperty(globalThis, "document", document);
  }
});

test("space names retain screen size in plan and lie on the floor in three-quarters", () => {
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
  const names = new SpaceNames();
  try {
    const places = [
      {
        id: "hall",
        text: "Hall",
        at: [1, 2, 3] as [number, number, number],
        area: 4,
        clearance: 1,
      },
    ];
    const camera = new OrthographicCamera(-2, 2, 2, -2);
    names.set(places, true);
    const sprite = names.group.children[0] as Sprite;
    expect(sprite.type).toBe("Sprite");
    expect(sprite.material.depthTest).toBe(false);
    expect(sprite.position.y).toBe(3);
    names.fit(camera, 400, 400);
    const size = sprite.scale.y;
    camera.zoom = 2;
    camera.updateProjectionMatrix();
    names.fit(camera, 400, 400);
    expect(sprite.scale.y).toBeCloseTo(size / 2);
    names.set(places, false);
    const flat = names.group.children[0] as Mesh;
    expect(flat.type).toBe("Mesh");
    const material = flat.material as Sprite["material"];
    expect(material.depthTest).toBe(true);
    expect(material.depthWrite).toBe(false);
    expect(flat.position.toArray()).toEqual([1, 3.002, -2]);
    const positions = flat.geometry.getAttribute("position");
    for (let i = 0; i < positions.count; i++)
      expect(positions.getY(i)).toBeCloseTo(0);
    camera.rotation.y = Math.PI / 3;
    names.fit(camera, 400, 400);
    expect(flat.rotation.y).toBeCloseTo(camera.rotation.y);
    expect(names.group.children).toHaveLength(1);
  } finally {
    names.set([], false);
    if (document === undefined) Reflect.deleteProperty(globalThis, "document");
    else Object.defineProperty(globalThis, "document", document);
  }
});
