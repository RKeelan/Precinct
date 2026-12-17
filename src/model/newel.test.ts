import { describe, expect, test } from "bun:test";
import { leastGoing, TURN_CLIMB, windingOf } from "./newel.ts";

describe("windingOf", () => {
  test("winds from one exit to the next, with whole turns more to climb about 2.8 m in each", () => {
    expect(windingOf([0, 2.8], [0, 0], false)).toEqual({
      sweeps: [360],
      climb: 2.8,
    });
    // A quarter turn and two whole turns more, 7.2 m in 810 degrees: 3.2 m in a whole turn.
    const tall = windingOf([0, 7.2], [0, 90], false);
    expect(tall.sweeps).toEqual([810]);
    expect(tall.climb).toBeCloseTo(3.2);
  });

  test("chooses the whole turns whose climb in a turn is nearest 2.8 m", () => {
    // 6.86 m in two whole turns climbs 3.43 m in each, and in three, 2.29 m.
    const { sweeps, climb } = windingOf([0, 6.86], [0, 0], false);
    expect(sweeps).toEqual([1080]);
    expect(climb).toBeCloseTo(2.287);
  });

  test("turns either way", () => {
    expect(windingOf([0, 1], [0, 90], false).sweeps).toEqual([90]);
    expect(windingOf([0, 1], [0, 90], true).sweeps).toEqual([270]);
  });

  test("leaves out a whole turn that would bring a turn's climb below 2.2 m", () => {
    // From 270 degrees to 90 over 2.8 m: 540 degrees would climb 1.87 m in a turn.
    expect(windingOf([0, 2.8], [270, 90], false)).toEqual({
      sweeps: [180],
      climb: Number.POSITIVE_INFINITY,
    });
  });

  test("leaves out whole turns where two windings together climb too little in a turn", () => {
    // 1 m over 300 degrees, then 5 m over 60 degrees and two whole turns more, would climb
    // 1.38 m from 0 degrees round to 360, and with one whole turn more, 1.71 m.
    const { sweeps, climb } = windingOf([0, 1, 6], [0, 300, 0], false);
    expect(sweeps).toEqual([300, 60]);
    expect(climb).toBeCloseTo(6);
    const three = windingOf([0, 3, 9], [0, 180, 90], false);
    expect(three.sweeps).toEqual([180, 630]);
    expect(three.climb).toBeGreaterThanOrEqual(TURN_CLIMB);
  });

  test("gives the least climb in a turn where no winding leaves enough headroom", () => {
    expect(windingOf([0, 2], [0, 0], false)).toEqual({
      sweeps: [360],
      climb: 2,
    });
    // 1 m over 300 degrees and 1 m over 300 more: 1.2 m from 0 degrees round to 360.
    expect(windingOf([0, 1, 2], [0, 300, 240], false).climb).toBeCloseTo(1.2);
  });
});

describe("leastGoing", () => {
  test("measures each tread on the circle midway between the centre and the rim", () => {
    // Half a turn at 0.35 m, over 2.8 m in 13 steps of no more than 0.22 m.
    expect(leastGoing(1.4, [0, 2.8], [180])).toBeCloseTo((Math.PI * 0.35) / 13);
  });

  test("gives the least of each winding's going", () => {
    expect(leastGoing(1.4, [0, 2.8, 5.6], [360, 180])).toBeCloseTo(
      (Math.PI * 0.35) / 13,
    );
  });
});
