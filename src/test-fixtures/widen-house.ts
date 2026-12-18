import { mock } from "bun:test";
import house from "../../examples/house.building.json";

const wider = structuredClone(house);
const [x, y, width = 0, depth] = wider.plot.outline.rect;
wider.plot.outline.rect = [x ?? 0, y ?? 0, width + 0.25, depth ?? 0];
mock.module("../../examples/house.building.json", () => ({ default: wider }));
