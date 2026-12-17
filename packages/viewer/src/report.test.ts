import { describe, expect, test } from "bun:test";
import { panelFor, type Report } from "./report.ts";

const built: Report = {
  file: "house.building.json",
  built: true,
  model: "a",
  pieces: [],
  subjects: null,
  findings: [],
};

describe("panelFor", () => {
  test("says it is loading before the first report", () => {
    expect(panelFor(undefined, true)).toEqual({
      title: "Loading…",
      note: "",
      lines: [],
    });
  });

  test("says there are no findings when the file built cleanly", () => {
    expect(panelFor(built, true)).toEqual({
      title: "No findings",
      note: "",
      lines: [],
    });
  });

  test("counts and lists the findings of a file that built", () => {
    const report = { ...built, findings: ["Missing kind well (yard-well)"] };
    expect(panelFor(report, true)).toEqual({
      title: "Findings (1)",
      note: "",
      lines: ["Missing kind well (yard-well)"],
    });
  });

  test("says the build failed, and whether an older model is shown", () => {
    const failed = { ...built, built: false, findings: ["Invalid JSON"] };
    expect(panelFor(failed, true)).toEqual({
      title: "Build failed",
      note: "Showing the last successful build.",
      lines: ["Invalid JSON"],
    });
    expect(panelFor({ ...failed, model: null }, true).note).toBe("");
  });

  test("says it is reconnecting while the stream is down, keeping the findings", () => {
    const report = { ...built, findings: ["Missing kind well (yard-well)"] };
    expect(panelFor(report, false)).toEqual({
      title: "Reconnecting…",
      note: "",
      lines: ["Missing kind well (yard-well)"],
    });
    expect(panelFor(undefined, false).lines).toEqual([]);
  });

  test("says the model failed to load, keeping the findings", () => {
    const report = { ...built, findings: ["Missing kind well (yard-well)"] };
    expect(panelFor(report, true, "a")).toEqual({
      title: "Failed to load model",
      note: "",
      lines: ["Missing kind well (yard-well)"],
    });
  });

  test("ignores a failed load of a model the report no longer names", () => {
    expect(panelFor({ ...built, model: "b" }, true, "a").title).toBe(
      "No findings",
    );
  });

  test("says the build failed rather than that the model failed to load", () => {
    const failed = { ...built, built: false, findings: ["Invalid JSON"] };
    expect(panelFor(failed, true, "a")).toEqual({
      title: "Build failed",
      note: "Showing the last successful build.",
      lines: ["Invalid JSON"],
    });
  });
});
