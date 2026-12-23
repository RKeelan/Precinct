import { describe, expect, test } from "bun:test";
import type { scene } from "precinct";
import { drawsFigure, follow, takeUp } from "./scenes.ts";
import type { Box } from "./stage.ts";

const named = { id: "it", label: "It" };
const level = { holder: "house", name: "ground", height: 0.2 };

describe("takeUp", () => {
  test("takes up a camera at eye height as a walk through the whole precinct", () => {
    const taken = takeUp({
      ...named,
      view: "eye",
      foot: [1, 2, 0.2],
      eyeHeight: 1.5,
      facing: 90,
      pitch: -30,
      fov: 50,
    });
    expect(taken.choice).toEqual({
      view: "walk",
      subject: null,
      level: null,
      cut: null,
    });
    expect(taken.eye?.foot).toEqual([1, 2, 0.2]);
    expect(taken.eye?.height).toBe(1.5);
    expect(taken.eye?.heading).toBeCloseTo(Math.PI / 2);
    expect(taken.eye?.pitch).toBeCloseTo(-Math.PI / 6);
    expect(taken.eye?.fov).toBe(50);
  });

  test("takes up a free camera as a free view of the whole precinct", () => {
    const taken = takeUp({
      ...named,
      view: "free",
      position: [0, 0, 5],
      target: [3, 0, 1],
      fov: 60,
    });
    expect(taken).toEqual({
      choice: { view: "saved-free", subject: null, level: null, cut: null },
      free: { position: [0, 0, 5], target: [3, 0, 1], fov: 60 },
    });
  });

  test("takes up a floor plan at its level, with its cut or the view's default", () => {
    const camera: scene.FloorPlanCamera = {
      ...named,
      view: "floor-plan",
      of: "house",
      level,
      facing: 180,
    };
    expect(takeUp(camera)).toEqual({
      choice: {
        view: "floor-plan",
        subject: "house",
        level: "house/ground",
        cut: null,
      },
      aim: { facing: 180, pitch: -90 },
    });
    expect(takeUp({ ...camera, cut: 1.5 }).choice.cut).toBe(1.5);
  });

  test("takes up a three-quarters view of a building, cut or not, or of a space", () => {
    const camera: scene.ThreeQuartersCamera = {
      ...named,
      view: "three-quarters",
      of: "house",
      facing: 135,
      pitch: -40,
    };
    expect(takeUp(camera)).toEqual({
      choice: {
        view: "three-quarters",
        subject: "house",
        level: null,
        cut: null,
      },
      aim: { facing: 135, pitch: -40 },
    });
    expect(takeUp({ ...camera, level, cut: 2 }).choice).toMatchObject({
      level: "house/ground",
      cut: 2,
    });
    expect(takeUp({ ...camera, space: "kitchen" }).choice.subject).toBe(
      "kitchen",
    );
  });

  test("takes up a whole view of its subject in parallel projection", () => {
    expect(
      takeUp({ ...named, view: "whole", of: null, facing: 60, pitch: -20 }),
    ).toEqual({
      choice: { view: "saved-whole", subject: null, level: null, cut: null },
      aim: { facing: 60, pitch: -20 },
    });
  });
});

describe("drawsFigure", () => {
  const figure = (foot: scene.Position): scene.Figure => ({
    ...named,
    foot,
    height: 1.7,
    facing: 0,
  });
  const bounds: Box = { rotation: 0, min: [0, 0, -2], max: [5, 8, 3] };

  test("draws a figure whose foot lies within the subject's bounds", () => {
    expect(drawsFigure(figure([2, 2, 0.2]), bounds, undefined)).toBe(true);
    expect(drawsFigure(figure([2, 9, 0]), bounds, undefined)).toBe(false);
    expect(drawsFigure(figure([2, 2, 0.2]), undefined, undefined)).toBe(false);
  });

  test("draws a figure whose foot is below the plane, whole, and none at or above it", () => {
    expect(drawsFigure(figure([2, 2, 0.2]), bounds, 1.4)).toBe(true);
    expect(drawsFigure(figure([2, 2, -2]), bounds, 1.4)).toBe(true);
    expect(drawsFigure(figure([2, 2, 3]), bounds, 3)).toBe(false);
  });
});

describe("follow", () => {
  const whole: scene.WholeCamera = {
    ...named,
    view: "whole",
    of: null,
    facing: 60,
    pitch: -20,
  };

  test("keeps a camera the scene still has as it was", () => {
    expect(follow(whole, [{ ...whole }])).toBe("keep");
  });

  test("takes up again a camera the scene has changed", () => {
    const turned = { ...whole, facing: 90 };
    expect(follow(whole, [turned])).toBe(turned);
  });

  test("leaves a camera the scene no longer has", () => {
    expect(follow(whole, [{ ...whole, id: "other" }])).toBe("leave");
    expect(follow(whole, [])).toBe("leave");
  });
});
