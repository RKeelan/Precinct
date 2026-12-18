import { expect, test } from "bun:test";
import { floorCentre, floorClearance } from "precinct";
import { boxesOverlap, labelSize, layoutPlanLabels } from "./label-layout.ts";

const measure = (text: string) => text.length * 20;

test("wraps a long space name that would overlap its neighbour on one line", () => {
  const narrow = {
    id: "store",
    text: "Linen store",
    area: 2,
    x: 0,
    y: 0,
    radius: 37,
  };
  const adjacent = {
    id: "study",
    text: "Study",
    area: 3,
    x: 72,
    y: 0,
    radius: 34,
  };
  const singleLine = (label: typeof narrow) => ({
    ...label,
    width: (labelSize([label.text], measure).width * 27) / 60,
    height: 27,
  });
  expect(boxesOverlap(singleLine(narrow), singleLine(adjacent))).toBe(true);
  const [study, store] = layoutPlanLabels([narrow, adjacent], measure);
  expect(store?.lines).toEqual(["Linen", "store"]);
  expect(store?.blockedBy).toBeUndefined();
  expect(study?.blockedBy).toBeUndefined();
});

test("a label wider than its clearance at a narrow junction stays on the clear floor", () => {
  const floor: Parameters<typeof floorCentre>[0] = {
    outer: [
      [0, 0],
      [4, 0],
      [4, 4],
      [2, 4],
      [2, 10],
      [0, 10],
    ],
    holes: [
      [
        [0.25, 0.25],
        [3.75, 0.25],
        [3.75, 3.75],
        [0.25, 3.75],
      ],
    ],
    sample: [1, 7],
  };
  const {
    point: [x, y],
    clearance,
  } = floorCentre(floor);
  const zoom = 21;
  const radius = clearance * zoom;
  const text = "Upper landing";
  const oldWidth = (labelSize([text], measure).width * 27) / 60;
  const distance = floorClearance(floor);
  expect(distance([x - oldWidth / (2 * zoom), y])).toBeLessThan(0);
  const [label] = layoutPlanLabels(
    [{ id: "landing", text, area: 8, x: x * zoom, y: y * zoom, radius }],
    measure,
  );
  if (label === undefined) throw new Error("Missing label");
  expect(Math.hypot(label.box.width, label.box.height) / 2).toBeLessThanOrEqual(
    radius + 1e-8,
  );
  for (const dx of [-label.box.width, label.box.width])
    for (const dy of [-label.box.height, label.box.height])
      expect(
        distance([x + dx / (2 * zoom), y + dy / (2 * zoom)]),
      ).toBeGreaterThanOrEqual(-1e-8);
});

test("overlapping floors show the larger space until zoom separates the names", () => {
  const labels = [
    { id: "small", text: "Study", area: 5, x: 11, y: 0, radius: 40 },
    { id: "large", text: "Office", area: 10, x: 0, y: 0, radius: 40 },
  ];
  expect(
    layoutPlanLabels(labels, measure).map(({ blockedBy }) => blockedBy),
  ).toEqual([undefined, "large"]);
  expect(
    layoutPlanLabels(
      labels.map((label) => ({
        ...label,
        x: label.x * 10 + 57,
        y: label.y * 10 + 70,
        radius: label.radius * 10,
      })),
      measure,
    ).map(({ blockedBy }) => blockedBy),
  ).toEqual([undefined, undefined]);
});
