/** How a newel stair winds between its exits, as building.md's Stairs section gives it. */

/**
 * The least a newel climbs in any whole turn: 2.0 m of headroom above a tread, the least that
 * England's Approved Document K allows over a stair, under the stair above it, up to 0.2 m thick.
 */
export const TURN_CLIMB = 2.2;

/**
 * The least going of a newel's treads at their centre line, from BS 5395-2's least for a small
 * private stair.
 */
export const LEAST_GOING = 0.145;

/** The most rise of a newel's step, from BS 5395-2's most for a small private stair. */
const MOST_RISE = 0.22;

/** The steps a newel takes to climb `rise`: as few as keep each within BS 5395-2's most rise. */
export function stepsOf(rise: number): number {
  return Math.max(1, Math.ceil(rise / MOST_RISE - 1e-9));
}

/** The climb in a whole turn that a newel winds to where its rise allows. */
const USUAL_CLIMB = 2.8;

/** The angles a newel winds through between its exits, and the least it climbs in a whole turn. */
export interface Winding {
  /** For each exit after the first, the angle in degrees the stair winds through to reach it. */
  sweeps: number[];
  /** The least the stair climbs in any whole turn, or infinity where it winds less than a turn. */
  climb: number;
}

/**
 * How a newel winds that serves `heights`, with its exits in the directions `exits`, in degrees,
 * turning clockwise when `clockwise` is true.
 */
export function windingOf(
  heights: readonly number[],
  exits: readonly number[],
  clockwise: boolean,
): Winding {
  const turn = clockwise ? -1 : 1;
  const rises: number[] = [];
  const bases: number[] = [];
  for (let i = 1; i < heights.length; i++) {
    rises.push((heights[i] ?? 0) - (heights[i - 1] ?? 0));
    const from = exits[i - 1] ?? 0;
    const to = exits[i] ?? from;
    const part = (((turn * (to - from)) % 360) + 360) % 360;
    bases.push(part < 1 ? part + 360 : part);
  }
  const turns = rises.map((rise, i) => {
    const base = bases[i] as number;
    const most = Math.floor(((rise * 360) / TURN_CLIMB - base) / 360);
    const off = (n: number) =>
      Math.abs((rise * 360) / (base + 360 * n) - USUAL_CLIMB);
    let best = 0;
    for (let n = 1; n <= most; n++) if (off(n) < off(best)) best = n;
    return best;
  });
  const sweepsOf = () =>
    bases.map((base, i) => base + 360 * (turns[i] as number));
  let climb = leastClimb(rises, sweepsOf());
  // Fewer whole turns where two exits' windings together leave too little headroom, taken first
  // from the flattest winding.
  while (climb < TURN_CLIMB - 1e-9) {
    const sweeps = sweepsOf();
    const pitch = (i: number) => (rises[i] as number) / (sweeps[i] as number);
    let flattest = -1;
    turns.forEach((n, i) => {
      if (n > 0 && (flattest < 0 || pitch(i) < pitch(flattest))) flattest = i;
    });
    if (flattest < 0) break;
    turns[flattest] = (turns[flattest] as number) - 1;
    climb = leastClimb(rises, sweepsOf());
  }
  return { sweeps: sweepsOf(), climb };
}

/**
 * The least going of the treads of a newel `diameter` across, winding through `sweeps` in degrees
 * as it climbs `rises`. A tread's going is its length on the circle midway between the centre and
 * the rim, with as few steps to each rise as keep each step's rise within BS 5395-2's most.
 */
export function leastGoing(
  diameter: number,
  heights: readonly number[],
  sweeps: readonly number[],
): number {
  const centre = diameter / 4;
  return Math.min(
    ...sweeps.map((sweep, i) => {
      const rise = (heights[i + 1] ?? 0) - (heights[i] ?? 0);
      const steps = stepsOf(rise);
      return (((sweep * Math.PI) / 180) * centre) / steps;
    }),
  );
}

/**
 * The least a stair climbs in a whole turn, winding through `sweeps` in degrees as it climbs
 * `rises`, evenly within each: infinity where it winds through less than a whole turn.
 */
function leastClimb(
  rises: readonly number[],
  sweeps: readonly number[],
): number {
  const angles = [0];
  const heights = [0];
  sweeps.forEach((sweep, i) => {
    angles.push((angles[i] as number) + sweep);
    heights.push((heights[i] as number) + (rises[i] as number));
  });
  const total = angles[angles.length - 1] as number;
  if (total < 360 - 1e-9) return Number.POSITIVE_INFINITY;
  const height = (angle: number) => {
    let k = 1;
    while (k < angles.length - 1 && (angles[k] as number) < angle) k++;
    const a0 = angles[k - 1] as number;
    const a1 = angles[k] as number;
    const h0 = heights[k - 1] as number;
    const h1 = heights[k] as number;
    return h0 + ((h1 - h0) * (angle - a0)) / (a1 - a0);
  };
  // The climb is least where either end of the turn is at a change of pitch.
  const starts = angles
    .flatMap((a) => [a, a - 360])
    .filter((a) => a >= -1e-9 && a <= total - 360 + 1e-9);
  return Math.min(
    ...starts.map(
      (a) => height(Math.min(a + 360, total)) - height(Math.max(a, 0)),
    ),
  );
}
