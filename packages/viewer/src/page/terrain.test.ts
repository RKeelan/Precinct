import { expect, test } from "bun:test";
import { build, parseBuilding, plainLook, resolve, writeGltf } from "precinct";
import { type Mesh, Ray, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { LoadedModel } from "./model.ts";
import { sightOf, toPlot } from "./stage.ts";

const fixture = await Bun.file(
  new URL(
    "../../../../src/test-fixtures/sunken-room.building.json",
    import.meta.url,
  ),
).json();

type Corners = [Vector3, Vector3, Vector3];

/** The triangles that the visible meshes draw. */
function drawnTriangles(meshes: Mesh[]): Corners[] {
  return meshes.flatMap(({ visible, geometry, matrixWorld }) => {
    if (!visible) return [];
    const { index, drawRange } = geometry;
    const position = geometry.getAttribute("position");
    const corner = (i: number) =>
      new Vector3()
        .fromBufferAttribute(position, index?.getX(i) ?? i)
        .applyMatrix4(matrixWorld);
    const end = Math.min(
      index?.count ?? position.count,
      drawRange.start + drawRange.count,
    );
    const triangles: Corners[] = [];
    for (let i = drawRange.start; i + 2 < end; i += 3)
      triangles.push([corner(i), corner(i + 1), corner(i + 2)]);
    return triangles;
  });
}

/**
 * Tells whether a ray from a point in one direction meets any of the triangles, from either side, as
 * three's `Raycaster` does. A triangle is tested only if its bounds, seen along the rays, hold the
 * point.
 */
function rayTester(triangles: Corners[], direction: Vector3) {
  const across = new Vector3(0, 1, 0).cross(direction);
  if (across.lengthSq() < 1e-6) across.set(1, 0, 0).cross(direction);
  across.normalize();
  const up = direction.clone().cross(across).normalize();
  // Room for rounding.
  const margin = 1e-6;
  const bounds = new Float64Array(4 * triangles.length);
  for (const [i, corners] of triangles.entries()) {
    const us = corners.map((p) => p.dot(across));
    const vs = corners.map((p) => p.dot(up));
    bounds[4 * i] = Math.min(...us) - margin;
    bounds[4 * i + 1] = Math.max(...us) + margin;
    bounds[4 * i + 2] = Math.min(...vs) - margin;
    bounds[4 * i + 3] = Math.max(...vs) + margin;
  }
  const met = new Vector3();
  return (origin: Vector3, far = Infinity): boolean => {
    const ray = new Ray(origin, direction);
    const [u, v] = [origin.dot(across), origin.dot(up)];
    for (let i = 0; i < bounds.length; i += 4) {
      if (
        u < (bounds[i] as number) ||
        u > (bounds[i + 1] as number) ||
        v < (bounds[i + 2] as number) ||
        v > (bounds[i + 3] as number)
      )
        continue;
      const [a, b, c] = triangles[i / 4] as Corners;
      if (ray.intersectTriangle(a, b, c, false, met) === null) continue;
      const distance = origin.distanceTo(met);
      if (distance >= 0.0001 && distance <= far) return true;
    }
    return false;
  };
}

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
        const down = new Vector3(0, -1, 0);
        const away = towards.clone().negate();
        /** Tests of what the model draws now, with sightlines towards a camera. */
        const testsOf = (camera: Vector3) => {
          scene.updateMatrixWorld(true);
          const drawn = drawnTriangles([
            ...model.meshes,
            ...model.remnants.values(),
          ]);
          const hitsAway = rayTester(drawn, away);
          const hitsBelow = rayTester(drawn, down);
          return {
            hitsCamera: rayTester(drawn, camera),
            hitsBelow,
            probe: (point: Vector3) =>
              hitsAway(point.clone().addScaledVector(towards, 0.01), 0.02) ||
              hitsBelow(point.clone().addScaledVector(down, -0.01), 0.02),
          };
        };
        model.show(keep);
        const uncut = testsOf(towards);
        expect(samples.some((point) => uncut.hitsCamera(point))).toBe(true);
        const untouched = retained.filter(uncut.probe);
        expect(untouched.length).toBeGreaterThan(0);
        for (const pitch of [-0.1, -10, -20, -35, -60, -89.9]) {
          const camera = sightOf(facing, pitch, 0).negate();
          const supports = model.show(keep, [], undefined, toPlot(camera));
          const cut = testsOf(camera);
          const view = `${floor.feature}, facing ${facing}, pitch ${pitch}`;
          expect(
            samples.filter((point) => cut.hitsCamera(point)).length,
            view,
          ).toBe(0);
          expect(untouched.every(cut.probe), view).toBe(true);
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
              const beneath = cut.hitsBelow(
                point.clone().addScaledVector(down, -0.001),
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
