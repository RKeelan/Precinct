export const LABEL_FONT = "600 40px system-ui, sans-serif";
export const LABEL_PADDING = 16;
export const LABEL_LINE_HEIGHT = 44;
export const LABEL_HEIGHT = 60;
const PLAN_HEIGHT = 27;

type Measure = (text: string) => number;

export function labelSize(lines: readonly string[], measure: Measure) {
  return {
    width: Math.ceil(Math.max(...lines.map(measure)) + 2 * LABEL_PADDING),
    height: LABEL_HEIGHT + (lines.length - 1) * LABEL_LINE_HEIGHT,
  };
}

export interface PlanLabel {
  id: string;
  text: string;
  area: number;
  x: number;
  y: number;
  radius: number;
}

export interface LabelBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function boxesOverlap(a: LabelBox, b: LabelBox) {
  return (
    2 * Math.abs(a.x - b.x) < a.width + b.width &&
    2 * Math.abs(a.y - b.y) < a.height + b.height
  );
}

/** Fits the entire label inside the anchor's clear circle, in CSS pixels. */
function fitLabel(text: string, radius: number, measure: Measure) {
  const words = text.trim().split(/\s+/);
  const nominal = PLAN_HEIGHT / LABEL_HEIGHT;
  const fit = (lines: string[]) => {
    const { width, height } = labelSize(lines, measure);
    const scale = Math.min(nominal, (2 * radius) / Math.hypot(width, height));
    return { lines, width: width * scale, height: height * scale, scale };
  };
  let best = fit([text]);
  for (let count = 2; count <= words.length && best.scale < nominal; count++) {
    const height = nominal * (LABEL_HEIGHT + (count - 1) * LABEL_LINE_HEIGHT);
    // Use the chord at the top and bottom of the box, where the circle is narrowest.
    const width =
      Math.sqrt(Math.max(0, 4 * radius ** 2 - height ** 2)) / nominal;
    const lines: string[] = [];
    for (const word of words) {
      const index = lines.length - 1;
      const line = lines[index];
      const combined = `${line} ${word}`;
      if (line !== undefined && labelSize([combined], measure).width <= width)
        lines[index] = combined;
      else lines.push(word);
    }
    const wrapped = fit(lines);
    if (wrapped.scale > best.scale) best = wrapped;
  }
  return best;
}

/** Resolves collisions in screen coordinates, giving larger spaces first choice. */
export function layoutPlanLabels(
  labels: readonly PlanLabel[],
  measure: Measure,
) {
  const shown: (LabelBox & { id: string })[] = [];
  return [...labels]
    .sort((a, b) => b.area - a.area || a.id.localeCompare(b.id))
    .map(({ id, text, x, y, radius }) => {
      const { lines, width, height } = fitLabel(text, radius, measure);
      const box = { id, x, y, width, height };
      const blockedBy = shown.find((other) => boxesOverlap(box, other))?.id;
      if (blockedBy === undefined) shown.push(box);
      return { box, lines, blockedBy };
    });
}
