import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  type BuildingFile,
  build,
  checkBuilding,
  clearFloor,
  floorClearance,
  floorCentre,
  FLOOR_CENTRE_TOLERANCE,
  type FloorRegion,
  layOut,
  model as m,
  parseBuilding,
  plainLook,
  resolve,
  UnbuiltError,
  walls,
  writeGltf,
} from "precinct";
import { type Material, type Mesh, Raycaster, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { aloneFile } from "./build.ts";
import { layoutWithLabels } from "./floor-labels.ts";
import {
  type Choice,
  CUT_CLEARANCE,
  cutsOf,
  hiddenBy,
  labelsFor,
  levelKey,
} from "./page/cut.ts";
import { Cut, LoadedModel } from "./page/model.ts";
import { toWorld } from "./page/stage.ts";
import { spaceNamePosition } from "./page/space-names.ts";
import { boxesOverlap, layoutPlanLabels } from "./page/label-layout.ts";
import { ownerOf, spaceSubjectOf, subjectOf } from "./subjects.ts";

const examples = join(import.meta.dir, "..", "..", "..", "examples");

const fileOf = async (name: string) =>
  (await Bun.file(join(examples, name)).json()) as BuildingFile;

function modelOf(file: BuildingFile) {
  const text = JSON.stringify(file);
  expect(checkBuilding(text)).toEqual([]);
  const parsed = parseBuilding(text);
  if (!parsed.ok) throw new Error("The file does not parse");
  return resolve(parsed.file).building;
}

const subjectFor = (file: BuildingFile, id: string | null) => {
  const model = modelOf(file);
  return subjectOf(model, id, walls.deriveWalls(model).walls);
};

const houseFile = await fileOf("house.building.json");
const house = modelOf(houseFile);
const precinct = subjectFor(houseFile, null);
const alone = subjectFor(aloneFile(houseFile, "house"), "house");
const church = modelOf(await fileOf("parish-church.building.json"));
const tower = subjectOf(church, "church", walls.deriveWalls(church).walls);

const hidden = (back: readonly [number, number]) =>
  hiddenBy(alone.edges, "house", back);

describe("subjectOf", () => {
  test("takes the whole precinct at its combined levels", () => {
    expect(precinct).toMatchObject({ id: null, label: "Whole precinct" });
    expect(precinct.levels.map((l) => l.name)).toEqual([
      "basement",
      "street",
      "ground",
      "first",
      "eaves",
    ]);
    expect(precinct.owners).toBeUndefined();
  });

  test("takes a building at its own levels, lowest first", () => {
    expect(alone).toMatchObject({ id: "house", label: "house", rotation: 0 });
    expect(alone.levels.map((l) => l.name)).toEqual([
      "basement",
      "ground",
      "first",
      "eaves",
    ]);
    expect(alone.levels[1]?.height).toBeCloseTo(0.2);
  });

  test("lists a building's wings' levels with its own, labelled with the wing", () => {
    const heights = tower.levels.map((l) => l.height);
    expect(heights).toEqual([...heights].sort((a, b) => a - b));
    expect(tower.levels).toContainEqual({
      holder: "tower",
      name: "belfry-floor",
      label: "belfry-floor (tower)",
      height: 14.2,
    });
  });

  test("gives the building each feature belongs to where it is drawn from the precinct's model", () => {
    const pieces = build(house, plainLook, "full").pieces;
    const filtered = subjectOf(
      house,
      "house",
      walls.deriveWalls(house).walls,
      pieces,
    );
    expect(filtered.owners?.hall).toBe("house");
    expect(filtered.owners?.["hall:0"]).toBe("house");
    expect(filtered.owners?.yard).toBeNull();
  });

  test("gives the top of the floor slab over each ceiling", () => {
    expect(alone.slabTops.hall).toBeCloseTo(3);
    expect(alone.slabTops.cellar).toBeCloseTo(0.2);
  });
});

const fixtureFiles = new Bun.Glob("**/*.building.json");

test("both views move a kitchen name off a table covering its original anchor", () => {
  const regions: FloorRegion[] = [];
  layOut(house, "full", (region) => regions.push(region));
  const kitchen = regions.find(({ space }) => space === "kitchen");
  const building = house.buildings.get("house");
  if (kitchen === undefined || building === undefined)
    throw new Error("Missing kitchen");
  const { point } = floorCentre(kitchen);
  const file = structuredClone(houseFile);
  const room = file.buildings?.house?.spaces?.kitchen;
  const table = file.buildings?.house?.fixtures?.["kitchen-table"];
  if (room === undefined || table === undefined)
    throw new Error("Missing kitchen or table");
  room.areas = {
    platform: { outline: { rect: [0.75, 5.75, 0.75, 0.75] }, rise: 0.15 },
  };
  Object.assign(table, {
    position: m
      .pointIn(building.frame, point)
      .map((coordinate) => Math.round(coordinate * 1000) / 1000),
    width: 1,
    depth: 1,
  });
  const model = modelOf(file);
  const { labels, layout } = layoutWithLabels(model);
  expect(
    labels
      .find(({ id }) => id === "kitchen")
      ?.anchors.map(({ feature }) => feature),
  ).toEqual(["kitchen", "platform"]);
  const subject = subjectOf(
    model,
    "house",
    walls.deriveWalls(model).walls,
    layout.pieces,
    labels,
  );
  const level = subject.levels.find(({ name }) => name === "ground");
  if (level === undefined) throw new Error("Missing ground floor");
  const anchors = (["floor-plan", "three-quarters"] as const).map(
    (view) =>
      labelsFor(
        { view, level: levelKey(level), subject: "house", cut: null },
        subject,
        () => true,
      ).find(({ id }) => id === "kitchen")?.at,
  );
  expect(anchors[0]).toEqual(anchors[1]);
  const anchor = anchors[0];
  if (anchor === undefined) throw new Error("Missing kitchen label");
  expect(
    Math.max(Math.abs(anchor[0] - point[0]), Math.abs(anchor[1] - point[1])),
  ).toBeGreaterThan(0.5);
});
const fixtures = [examples, join(examples, "..", "src", "test-fixtures")]
  .flatMap((cwd) => [...fixtureFiles.scanSync({ cwd, absolute: true })])
  .sort();

function assertPlanLayout(labels: ReturnType<typeof labelsFor>) {
  const measure = (text: string) => text.length * 22;
  const shownAt = (zoom: number) =>
    new Set(
      layoutPlanLabels(
        labels.map((label) => ({
          ...label,
          x: label.at[0] * zoom,
          y: -label.at[1] * zoom,
          radius: label.clearance * zoom,
        })),
        measure,
      )
        .filter(({ blockedBy }) => blockedBy === undefined)
        .map(({ box }) => box.id),
    );
  const atHighZoom = shownAt(4096);
  for (const zoom of [4, 12, 32, 96]) {
    const laidOut = layoutPlanLabels(
      labels.map((label) => ({
        ...label,
        x: label.at[0] * zoom + 10,
        y: -label.at[1] * zoom - 15,
        radius: label.clearance * zoom,
      })),
      measure,
    );
    const visible = laidOut.filter(({ blockedBy }) => blockedBy === undefined);
    for (const [i, { box }] of visible.entries()) {
      expect(
        visible.slice(i + 1).every((other) => !boxesOverlap(box, other.box)),
      ).toBe(true);
    }
    for (const { box, blockedBy } of laidOut) {
      const label = labels.find(({ id }) => id === box.id);
      if (label === undefined) throw new Error("Missing label");
      expect(Math.hypot(box.width, box.height) / 2).toBeLessThanOrEqual(
        label.clearance * zoom + 1e-8,
      );
      if (blockedBy === undefined) continue;
      const blocker = visible.find((other) => other.box.id === blockedBy);
      if (blocker === undefined)
        throw new Error("Hidden label has no visible blocker");
      expect(boxesOverlap(box, blocker.box)).toBe(true);
      expect(
        labels.find(({ id }) => id === blockedBy)?.area,
      ).toBeGreaterThanOrEqual(label.area);
      expect(atHighZoom.has(box.id)).toBe(true);
    }
  }
}
for (const path of fixtures) {
  const file = (await Bun.file(path).json()) as BuildingFile;
  describe(`${file.id}, laid out`, () => {
    // A large building takes seconds to lay out, so the tests share the layouts.
    let model: m.BuildingModel;
    const regions: FloorRegion[] = [];
    /** Undefined for a file with unsupported construction, which still takes part in the level checks. */
    let laidOut: ReturnType<typeof layoutWithLabels> | undefined;
    beforeAll(() => {
      model = modelOf(file);
    });
    beforeAll(() => {
      try {
        laidOut = layoutWithLabels(model);
      } catch (error) {
        if (!(error instanceof UnbuiltError)) throw error;
      }
    });
    beforeAll(() => {
      if (laidOut) layOut(model, "full", (region) => regions.push(region));
    });

    test("every finished floor has an interior label on its storey", () => {
      if (!laidOut) return;
      const { labels, layout } = laidOut;
      const derived = walls.deriveWalls(model).walls;
      const precinct = subjectOf(model, null, derived, undefined, labels);
      const subjects = [
        precinct,
        ...[...model.buildings.keys()].map((id) =>
          subjectOf(model, id, derived, layout.pieces, labels),
        ),
      ];
      const inside = (point: [number, number], ring: [number, number][]) =>
        m.placePoint(
          point,
          ring.map((p, i) =>
            m.segment(p, ring[(i + 1) % ring.length] as [number, number]),
          ),
        ) === "inside";
      const spaces = m
        .allHolders(model)
        .flatMap((holder) => [...holder.spaces.values()]);
      expect(new Set(labels.map(({ id }) => id))).toEqual(
        new Set(regions.map(({ space }) => space)),
      );
      for (const label of labels) {
        const space = spaces.find(({ id }) => id === label.id);
        if (space === undefined) throw new Error("Missing space");
        expect(label.text).toBe(space.name ?? space.id);
        const holder = m.holderById(model, space.holder);
        if (holder === undefined) throw new Error("Missing space holder");
        const outline = m.outlineToPlot(holder.frame, space.outline).edges;
        for (const {
          at: [x, y, height],
          onGround,
          feature,
          clearance,
        } of label.anchors) {
          expect(m.placePoint([x, y], outline)).toBe("inside");
          const region = regions.find(
            (region) =>
              region.space === space.id &&
              region.height === height &&
              region.onGround === onGround &&
              region.feature === feature &&
              inside([x, y], region.outer) &&
              !region.holes.some((hole) => inside([x, y], hole)),
          );
          if (region === undefined)
            throw new Error("Anchor has no supporting floor");
          const available = clearFloor(region, height, layout.placements);
          const freeDistance = Math.max(
            ...available.map((patch) => floorClearance(patch)([x, y])),
          );
          const usesClearFloor = Math.abs(clearance - freeDistance) < 1e-8;
          if (!usesClearFloor)
            expect(floorClearance(region)([x, y])).toBeCloseTo(clearance, 8);
          for (const patch of usesClearFloor ? available : [region]) {
            const distance = floorClearance(patch);
            const xs = patch.outer.map(([u]) => u);
            const ys = patch.outer.map(([, v]) => v);
            const left = Math.min(...xs);
            const bottom = Math.min(...ys);
            const tolerance = clearance + FLOOR_CENTRE_TOLERANCE + 1e-8;
            // Independently bound the clearance throughout the patch with a quadtree.
            // A cell's signed distance can increase by at most its half-diagonal.
            const check = (
              x: number,
              y: number,
              w: number,
              h: number,
            ): void => {
              const sampled = distance([x, y]);
              expect(sampled).toBeLessThanOrEqual(tolerance);
              if (sampled + Math.hypot(w, h) <= tolerance) return;
              for (const dx of [-w / 2, w / 2])
                for (const dy of [-h / 2, h / 2])
                  check(x + dx, y + dy, w / 2, h / 2);
            };
            const w = (Math.max(...xs) - left) / 2;
            const h = (Math.max(...ys) - bottom) / 2;
            check(left + w, bottom + h, w, h);
          }
        }
        const single = spaceSubjectOf(model, space.id, derived, "", labels);
        expect(
          labelsFor(
            {
              view: "three-quarters",
              level: null,
              cut: null,
              subject: single.id,
            },
            single,
            (anchor) => !anchor.onGround,
          ).map(({ id }) => id),
        ).toEqual(
          label.anchors.some((anchor) => !anchor.onGround) ? [space.id] : [],
        );
        for (const anchor of label.anchors) {
          expect(
            labelsFor(
              {
                view: "three-quarters",
                level: null,
                cut: null,
                subject: single.id,
              },
              single,
              (candidate) => candidate === anchor,
            ),
          ).toEqual([
            {
              id: label.id,
              text: label.text,
              at: anchor.at,
              area: label.area,
              clearance: anchor.clearance,
            },
          ]);
        }
      }
      for (const subject of subjects) {
        for (const level of subject.levels) {
          for (const view of ["floor-plan", "three-quarters"] as const) {
            for (const cut of [null, 0, 0.0015, 100] as const) {
              const choice = {
                view,
                subject: subject.id,
                level: levelKey(level),
                cut,
              };
              const plane = cutsOf(choice, subject);
              const expected = new Set<string>();
              for (const space of spaces) {
                const owner = ownerOf(model, space.id);
                if (subject.id !== null && subject.id !== owner) continue;
                const holder = m.holderById(model, space.levelHolder);
                const declared = holder?.levels.get(space.level);
                if (holder === undefined || declared === undefined) continue;
                const height = m.heightToPlot(holder, declared.height);
                const local = subject.precinct?.levels.flatMap((entry) =>
                  entry.heights
                    .filter((h) => h.owner === owner)
                    .map((h) => ({ name: entry.name, height: h.height })),
                );
                const base =
                  local === undefined
                    ? level.height
                    : (local.find((entry) => entry.name === level.name)
                        ?.height ??
                      (local.some((entry) => entry.height <= level.height)
                        ? Math.max(
                            ...local
                              .filter((entry) => entry.height <= level.height)
                              .map((entry) => entry.height),
                          )
                        : owner === null
                          ? undefined
                          : Math.min(...local.map((entry) => entry.height))));
                if (base === undefined) continue;
                if (Math.abs(height - base) > 0.001) continue;
                if (
                  regions.some(
                    (region) =>
                      region.space === space.id &&
                      !(region.onGround && subject.owners !== undefined) &&
                      region.height <
                        (plane(region.onGround ? null : owner) ?? Infinity) -
                          0.002,
                  )
                )
                  expected.add(space.id);
              }
              const shown = labelsFor(choice, subject, (anchor) => {
                if (anchor.onGround && subject.owners !== undefined)
                  return false;
                const height = plane(
                  anchor.onGround ? null : ownerOf(model, anchor.feature),
                );
                return anchor.at[2] < (height ?? Infinity) - CUT_CLEARANCE;
              });
              expect(new Set(shown.map(({ id }) => id))).toEqual(expected);
              expect(shown).toHaveLength(expected.size);
              if (view === "floor-plan") assertPlanLayout(shown);
            }
          }
        }
        for (const view of [
          "walk",
          "free",
          "saved-whole",
          "saved-free",
          "three-quarters",
        ] as const) {
          expect(
            labelsFor(
              { view, subject: subject.id, level: null, cut: null },
              subject,
              () => true,
            ),
          ).toEqual([]);
        }
      }
    });

    test("exported pieces and their back faces use their owner's plane", async () => {
      if (!laidOut) return;
      const { labels } = laidOut;
      const built = build(model, plainLook, "full");
      const subject = subjectOf(
        model,
        null,
        walls.deriveWalls(model).walls,
        built.pieces,
      );
      // Parse the real export without textures so GLTFLoader needs no browser image APIs.
      const materials = Object.fromEntries(
        Object.entries(built.materials).map(
          ([name, { texture: _, ...material }]) => [name, material],
        ),
      );
      const glb = await writeGltf({ ...built, materials });
      const { scene } = await new GLTFLoader().parseAsync(
        Uint8Array.from(glb).buffer,
        "",
      );
      const loaded = new LoadedModel(
        scene,
        (feature) => subject.precinct?.owners[feature] ?? null,
      );
      const supportsAll = loaded.show(() => true);
      scene.updateMatrixWorld(true);
      for (const { anchors } of labels) {
        for (const anchor of anchors) {
          expect(supportsAll(anchor)).toBe(true);
          for (const plan of [true, false]) {
            const drawn = spaceNamePosition(anchor.at, plan);
            expect([drawn.x, -drawn.z]).toEqual(anchor.at.slice(0, 2));
            const ray = new Raycaster(
              drawn.add(new Vector3(0, 0.001, 0)),
              new Vector3(0, -1, 0),
              0,
              0.004,
            );
            expect(
              ray.intersectObjects(loaded.meshes, false).length,
            ).toBeGreaterThan(0);
          }
        }
      }
      const cut = new Cut(loaded);
      const heightOf = (owner: string | null) => (owner === null ? 0 : 5);
      cut.set(heightOf, false);
      const counts = (
        pieces: readonly { feature: string; part: string; count: number }[],
        owner: (index: number) => string | null,
      ) => {
        const sums = new Map<string, number>();
        pieces.forEach(({ feature, part, count }, index) => {
          const key = JSON.stringify([feature, part, owner(index)]);
          sums.set(key, (sums.get(key) ?? 0) + count);
        });
        return sums;
      };
      expect(
        counts(loaded.pieces, (i) => loaded.pieces[i]?.owner ?? null),
      ).toEqual(
        counts(built.pieces, (i) => {
          const piece = built.pieces[i];
          if (piece === undefined) throw new Error("Missing exported piece");
          return ownerOf(model, piece.facingSpace ?? piece.feature);
        }),
      );
      for (const piece of loaded.pieces) {
        const plane = (piece.mesh.material as Material).clippingPlanes?.[0];
        expect(plane?.constant).toBeCloseTo(heightOf(piece.owner));
        const remnant = loaded.remnants.get(piece.mesh);
        if (remnant === undefined) throw new Error("Missing remnant");
        for (const surface of [piece.mesh, remnant]) {
          const material = surface.material as Material;
          expect(material.clippingPlanes?.[0]).toBe(plane);
          if (!material.transparent) {
            const back = surface.children[0] as Mesh;
            expect((back.material as Material).clippingPlanes?.[0]).toBe(plane);
          }
        }
      }
      const ground = labels.flatMap(({ anchors }) =>
        anchors.filter((anchor) => anchor.onGround),
      );
      const keep = (piece: (typeof loaded.pieces)[number]) =>
        piece.part === "ground" || (piece.part === "floor" && piece.top < 0);
      for (const direction of [
        [0, 0, 1],
        [1, 0, 1],
        [-1, 0, 1],
        [0, 1, 1],
        [0, -1, 1],
      ] as const) {
        const supports = loaded.show(keep, [], undefined, direction);
        scene.updateMatrixWorld(true);
        const drawn = [...loaded.meshes, ...loaded.remnants.values()].filter(
          (mesh) => mesh.visible,
        );
        for (const anchor of ground) {
          const above = toWorld(...anchor.at).add(new Vector3(0, 0.001, 0));
          const ray = new Raycaster(above, new Vector3(0, -1, 0), 0, 0.002);
          expect(supports(anchor)).toBe(
            ray.intersectObjects(drawn, false).length > 0,
          );
        }
      }
      cut.dispose();
      loaded.dispose();
    });
  });

  test(`${file.id}: precinct names and planes follow all local heights`, () => {
    const model = modelOf({
      ...file,
      plot: { ...file.plot, levels: { ...file.plot.levels, "cut-shared": 15 } },
      buildings: {
        ...file.buildings,
        "cut-low": {
          origin: [0, 0],
          levels: { "cut-shared": 10, "cut-tie": 10, "cut-upper": 12 },
        },
        "cut-high": {
          origin: [0, 0],
          datum: 2,
          levels: { "cut-local": { as: "cut-shared", height: 9 } },
        },
        "cut-fallback": {
          origin: [0, 0],
          levels: { "cut-base": 9, "cut-next": 13 },
        },
        "cut-above": { origin: [0, 0], levels: { "cut-above-base": 14 } },
        "cut-equal": { origin: [0, 0], levels: { "cut-equal-base": 10 } },
        "cut-empty": { origin: [0, 0] },
      },
    });
    const subject = subjectOf(model, null, walls.deriveWalls(model).walls);
    const expected = new Map<string, number>();
    const choice: Choice = {
      view: "floor-plan",
      subject: null,
      level: "/cut-shared",
      cut: 0.5,
    };
    for (const holder of m.allHolders(model)) {
      for (const local of holder.levels.values()) {
        const name = local.as ?? local.name;
        const height = m.heightToPlot(holder, local.height);
        expected.set(name, Math.min(height, expected.get(name) ?? Infinity));
        const owner =
          holder.sort === "plot"
            ? null
            : holder.sort === "wing"
              ? (holder as m.Wing).building
              : holder.id;
        if (owner !== null)
          expect(
            cutsOf({ ...choice, level: `/${name}` }, subject)(owner),
          ).toBeCloseTo(height + 0.5);
      }
    }
    expect(subject.levels.map((level) => [level.name, level.height])).toEqual(
      [...expected].sort(([a, x], [b, y]) => x - y || (a < b ? -1 : 1)),
    );
    expect(subject.levels.map(levelKey)).not.toContain("/cut-local");
    const cut = cutsOf(choice, subject);
    expect(cut("cut-low")).toBe(10.5);
    expect(cut("cut-high")).toBe(11.5);
    expect(cut("cut-fallback")).toBe(9.5);
    expect(cut("cut-equal")).toBe(10.5);
    expect(cut("cut-above")).toBe(cut(null));
    expect(cut("cut-empty")).toBe(cut(null));
    expect(cutsOf({ ...choice, cut: null }, subject)("cut-high")).toBe(12.2);
    const quarters = cutsOf(
      { ...choice, view: "three-quarters", cut: null },
      subject,
    );
    expect(quarters("cut-low")).toBe(12);
    expect(quarters("cut-fallback")).toBe(13);
    expect(quarters("cut-high")).toBeUndefined();
    expect(quarters("cut-above")).toBe(quarters(null));
    expect(
      cutsOf({ ...choice, view: "free" }, subject)("cut-above"),
    ).toBeUndefined();
    for (const level of subject.levels) {
      for (const view of ["floor-plan", "three-quarters"] as const) {
        for (const offset of [null, 0.5, 3]) {
          const plane = cutsOf(
            { ...choice, view, cut: offset, level: levelKey(level) },
            subject,
          );
          for (const owner of model.buildings.keys()) {
            const height = plane(owner);
            if (height !== undefined)
              expect(plane(null) ?? Infinity).toBeLessThanOrEqual(height);
            const qualifies = subject.precinct?.levels.some((local) =>
              local.heights.some(
                (entry) =>
                  entry.owner === owner &&
                  (local.name === level.name || entry.height <= level.height),
              ),
            );
            if (!qualifies) {
              expect(height).toBe(plane(null));
              const local =
                subject.precinct?.levels.flatMap(({ heights }) =>
                  heights
                    .filter((entry) => entry.owner === owner)
                    .map(({ height }) => height),
                ) ?? [];
              expect(plane.storey(owner).base).toBe(
                local.length ? Math.min(...local) : undefined,
              );
            }
          }
        }
      }
    }
  });

  test(`${file.id}: precinct aliases must be unique within each cut group`, () => {
    const duplicate = { height: 3, as: "cut-base" };
    const changed: BuildingFile = {
      ...file,
      plot: {
        ...file.plot,
        levels: { ...file.plot.levels, "cut-base": 1, "cut-other": duplicate },
      },
      buildings: {
        ...file.buildings,
        "cut-building": {
          origin: [0, 0],
          levels: { "cut-base": 1 },
          wings: {
            "cut-wing": { origin: [0, 0], levels: { "cut-other": duplicate } },
          },
        },
      },
    };
    expect(
      checkBuilding(JSON.stringify(changed))
        .filter((finding) => finding.message.includes("both map"))
        .map((finding) => finding.path),
    ).toEqual([
      "/plot/levels/cut-other/as",
      "/buildings/cut-building/wings/cut-wing/levels/cut-other/as",
    ]);
  });
}

describe("the entrances a walk starts at", () => {
  test("are a building's own, at the centre of the hole's sill, facing out through the front", () => {
    // The front door is 2 m along the hall's front edge, from the building's origin at
    // (0.25, 0.25), and the hall's floor is at the ground level of 0.2.
    expect(alone.entrances).toHaveLength(1);
    const [door] = alone.entrances;
    expect(door?.opening).toBe("front-door");
    expect(door?.at[0]).toBeCloseTo(2.25);
    expect(door?.at[1]).toBeCloseTo(0.25);
    expect(door?.at[2]).toBeCloseTo(0.2);
    expect(door?.out).toEqual([0, -1]);
  });

  test("are the buildings' for a precinct whose plot holds none", () => {
    expect(precinct.entrances.map((e) => e.opening)).toEqual(["front-door"]);
  });

  test("are the plot's for a precinct whose plot holds one, on a path facing its front", () => {
    const subject = subjectOf(church, null, walls.deriveWalls(church).walls);
    expect(subject.entrances.map((e) => e.opening)).toEqual([
      "churchyard-gate",
    ]);
    // The gate is on the west side of the churchyard wall, with its front, on the right of the
    // wall's path, to the west.
    const [gate] = subject.entrances;
    expect(gate?.out[0]).toBeCloseTo(-1);
    expect(gate?.out[1]).toBeCloseTo(0);
  });
});

describe("the walls a subject may hide", () => {
  test("hide an outer wall with what stands on it, and never a wall between two rooms", () => {
    const front = hidden([0, -1]).features;
    expect(front.has("hall:0")).toBe(true);
    expect(front.has("front-door")).toBe(true);
    expect(front.has("hall-window")).toBe(true);
    for (const back of [
      [0, -1],
      [0, 1],
      [1, 0],
      [-1, 0],
    ] as const) {
      expect(hidden(back).features.has("hall:2")).toBe(false);
    }
  });

  test("hide a fixture placed on the far side of a hidden wall", () => {
    const fire = houseFile.buildings?.house?.fixtures?.["kitchen-fire"];
    const withBench: BuildingFile = {
      ...houseFile,
      plot: {
        ...houseFile.plot,
        fixtures: {
          ...houseFile.plot.fixtures,
          "yard-fire": { ...fire, in: "yard", on: "yard", edge: 0, at: 2 },
        } as BuildingFile["plot"]["fixtures"],
      },
    };
    const subject = subjectFor(withBench, null);
    expect(hiddenBy(subject.edges, null, [0, 1]).features).toContain(
      "yard-fire",
    );
  });

  test("give a hidden wall's region, run on through the walls that turn from it", () => {
    const west = alone.edges.find((e) => e.features.includes("hall:3"));
    const xs = west?.region?.map((p) => p[0]) ?? [];
    const ys = west?.region?.map((p) => p[1]) ?? [];
    // The wall is 0.5 thick on x = 0.25, from the front wall's centreline at y = 0.25 to the
    // partition at y = 5.25, which carries it straight on.
    expect(Math.min(...xs)).toBeCloseTo(-0.001);
    expect(Math.max(...xs)).toBeCloseTo(0.501);
    expect(Math.min(...ys)).toBeCloseTo(-0.001);
    expect(Math.max(...ys)).toBeCloseTo(5.25);
  });

  test("give a hidden wall's region the heights of its band", () => {
    // A cellar under the kitchen only: its south wall stands under the partition between the hall
    // and the kitchen, which a view that hides the cellar's wall keeps.
    const building = houseFile.buildings?.house;
    const halfCellar: BuildingFile = {
      ...houseFile,
      buildings: {
        house: {
          ...building,
          spaces: {
            ...building?.spaces,
            cellar: {
              ...building?.spaces?.cellar,
              outline: { rect: [0, 5, 5.5, 3.5] },
            },
          },
          stairs: {
            ...building?.stairs,
            "cellar-stair": {
              ...building?.stairs?.["cellar-stair"],
              path: [
                [4.4, 5.3],
                [4.4, 7.3],
              ],
            },
          },
          shafts: {
            ...building?.shafts,
            "cellar-well": {
              outline: { rect: [3.95, 5.3, 0.9, 2] },
              from: "basement",
              to: "ground",
            },
          },
        } as NonNullable<BuildingFile["buildings"]>[string],
      },
    };
    const subject = subjectFor(aloneFile(halfCellar, "house"), "house");
    const south = subject.edges.find((e) => e.features.includes("cellar:0"));
    expect(south?.base).toBeCloseTo(-2.601);
    expect(south?.top).toBeCloseTo(-0.099);
    // Run on at each end through the cellar's side walls only, not the ground floor's walls,
    // which stand above it.
    const xs = south?.region?.map((p) => p[0]) ?? [];
    expect(Math.min(...xs)).toBeCloseTo(-0.001);
    expect(Math.max(...xs)).toBeCloseTo(6.001);
    const kept = hiddenBy(subject.edges, "house", [
      -Math.SQRT1_2,
      -Math.SQRT1_2,
    ]);
    expect(kept.features.has("hall:2")).toBe(false);
    expect(kept.regions.some((r) => r.top === south?.top)).toBe(true);
    // The ground floor's west wall carries on straight past the cellar's corner.
    const west = subject.edges.find((e) => e.features.includes("hall:3"));
    expect(Math.max(...(west?.region?.map((p) => p[1]) ?? []))).toBeCloseTo(
      5.25,
    );
    expect(west?.base).toBeCloseTo(-0.101);
  });

  test("never include a free-standing wall", () => {
    const features = new Set(tower.edges.flatMap((e) => e.features));
    expect(features.has("churchyard-wall")).toBe(false);
  });

  test("never include a circle, though nodes cut it into stretches", () => {
    const features = tower.edges.flatMap((e) => e.features);
    expect(features.filter((f) => f.startsWith("tower-stair:"))).toEqual([]);
  });
});

describe("ownerOf", () => {
  test("gives a wing's features to its building and the plot's to none", () => {
    expect(ownerOf(church, "tower-stair")).toBe("church");
    expect(ownerOf(church, "church")).toBe("church");
    expect(ownerOf(church, "churchyard")).toBeNull();
    expect(ownerOf(church, "nowhere")).toBeNull();
  });
});

describe("a space as a subject", () => {
  const kitchen = spaceSubjectOf(
    house,
    "kitchen",
    walls.deriveWalls(house).walls,
    "house",
  );

  test("draws the space, what stands on its edges and what is placed in it", () => {
    expect(kitchen).toMatchObject({
      id: "kitchen",
      label: "kitchen",
      rotation: 0,
      levels: [],
      entrances: [],
    });
    expect(kitchen.space?.building).toBe("house");
    expect(kitchen.space?.model).toBe("house");
    expect(new Set(kitchen.space?.features)).toEqual(
      new Set([
        "kitchen",
        "hall:2",
        "kitchen-door",
        "kitchen:1",
        "kitchen-fireplace",
        "kitchen-fire",
        "kitchen:2",
        "back-door",
        "kitchen-window",
        "kitchen:3",
        "kitchen-table",
      ]),
    );
  });

  test("may hide the wall on each of its edges, whatever lies beyond it", () => {
    expect(
      kitchen.edges.every((e) => e.owner === "kitchen" && e.far === undefined),
    ).toBe(true);
    const hidden = hiddenBy(kitchen.edges, "kitchen", [0, -1]);
    expect(hidden.features).toEqual(new Set(["hall:2", "kitchen-door"]));
  });

  test("of the plot belongs to no building, and is drawn from the precinct's model", () => {
    const yard = spaceSubjectOf(
      house,
      "yard",
      walls.deriveWalls(house).walls,
      "",
    );
    expect(yard.space?.building).toBeNull();
    expect(yard.space?.features).toContain("yard-well");
  });
});
