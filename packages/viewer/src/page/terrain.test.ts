import { expect, test } from "bun:test";
import { build, parseBuilding, plainLook, resolve, writeGltf } from "precinct";
import { DoubleSide, type Material, Raycaster, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { LoadedModel } from "./model.ts";
import { sightOf, toPlot } from "./stage.ts";

const fixture = await Bun.file(
  new URL(
    "../../../../src/test-fixtures/sunken-room.building.json",
    import.meta.url,
  ),
).json();

test.each([
  ["rectangular", { rect: [0, 0, 3, 3] }],
  [
    "concave",
    {
      points: [
        [0, 0],
        [3, 0],
        [3, 3],
        [2, 3],
        [2, 1],
        [0, 1],
      ],
    },
  ],
  ["round", { circle: [1.5, 1.5, 1.5] }],
] as const)(
  "terrain clears the visible volume of a %s sunken space",
  async (_, outline) => {
    const file = structuredClone(fixture);
    file.buildings.range.spaces.store.outline = outline;
    const parsed = parseBuilding(JSON.stringify(file));
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.findings));
    const { building } = resolve(parsed.file);
    const glb = await writeGltf(build(building, plainLook, "full"));
    const { scene } = await new GLTFLoader().parseAsync(
      new Uint8Array(glb).buffer,
      "",
    );
    const model = new LoadedModel(scene);
    for (const mesh of model.meshes)
      (mesh.material as Material).side = DoubleSide;

    const floors = model.pieces.filter(
      (piece) => piece.part === "floor" && piece.top < 0,
    );
    expect(floors.map((floor) => floor.feature)).toContain("store");
    for (const floor of floors) {
      const keep = (piece: (typeof model.pieces)[number]) =>
        piece === floor || piece.part === "earth" || piece.part === "ground";
      const triangles = [...model.triangles((piece) => piece === floor)];
      const planSamples = triangles.flatMap(([a, b, c]) => {
        const centre = a.clone().add(b).add(c).divideScalar(3);
        // Edge midpoints just inside each triangle include points along the inner wall faces.
        return [
          centre,
          ...[a, b, c].map((point, i, corners) =>
            point
              .clone()
              .lerp(corners[(i + 1) % 3] as Vector3, 0.5)
              .lerp(centre, 0.02),
          ),
        ];
      });
      const samples = planSamples.flatMap((point) =>
        [0, 0.25, 0.5, 0.75, 0.99, 1].map((fraction) => {
          const sample = point.clone();
          sample.y *= 1 - fraction;
          return sample;
        }),
      );
      const terrain = [
        ...model.triangles((piece) => keep(piece) && piece !== floor),
      ];
      expect(samples.length).toBeGreaterThan(0);
      for (const facing of [0, 45, 90, 135, 180, 225, 270, 315]) {
        const towards = sightOf(facing, -10, 0).negate();
        const forward = new Vector3(towards.x, 0, towards.z).normalize();
        const back = Math.min(...triangles.flat().map((p) => p.dot(forward)));
        const retained = terrain
          .map(([a, b, c]) => a.clone().add(b).add(c).divideScalar(3))
          .filter(
            (p) => p.y < floor.top - 0.01 || p.dot(forward) < back - 0.01,
          );
        expect(retained.length).toBeGreaterThan(0);
        const hits = (point: Vector3, direction: Vector3, far = Infinity) =>
          new Raycaster(point, direction, 0.0001, far).intersectObjects(
            [...model.meshes, ...model.remnants.values()].filter(
              (mesh) => mesh.visible,
            ),
            false,
          ).length > 0;
        const down = new Vector3(0, -1, 0);
        const probe = (point: Vector3) =>
          hits(
            point.clone().addScaledVector(towards, 0.01),
            towards.clone().negate(),
            0.02,
          ) || hits(point.clone().addScaledVector(down, -0.01), down, 0.02);
        model.show(keep);
        scene.updateMatrixWorld(true);
        expect(samples.some((point) => hits(point, towards))).toBe(true);
        const untouched = retained.filter(probe);
        expect(untouched.length).toBeGreaterThan(0);
        for (const pitch of [-0.1, -10, -20, -35, -60, -89.9]) {
          const towards = sightOf(facing, pitch, 0).negate();
          const supports = model.show(keep, [], undefined, toPlot(towards));
          scene.updateMatrixWorld(true);
          const view = `${floor.feature}, facing ${facing}, pitch ${pitch}`;
          expect(
            samples.filter((point) => hits(point, towards)).length,
            view,
          ).toBe(0);
          expect(untouched.every(probe), view).toBe(true);
          for (const piece of model.pieces.filter(
            (piece) => piece.part === "ground",
          )) {
            for (const [a, b, c] of model.triangles(
              (candidate) => candidate === piece,
            )) {
              const point = a.add(b).add(c).divideScalar(3);
              const anchor = {
                at: toPlot(point),
                onGround: true,
                feature: piece.feature,
              };
              const beneath = hits(
                point.clone().addScaledVector(down, -0.001),
                down,
                0.002,
              );
              expect(supports(anchor), view).toBe(beneath);
            }
          }
        }
      }
    }
    model.dispose();
  },
  20_000,
);
