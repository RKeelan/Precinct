/**
 * Touch controls for a walk: a joystick at the lower left that moves the walker, faster the further
 * it is pushed, and a drag anywhere else that turns the walker's eye. Each finger keeps the part it
 * went down on, so one can move while another looks.
 */

import { Vector3 } from "three";
import type { Pointer } from "./figure-focus.ts";
import { toWorld } from "./stage.ts";
import { SPEED } from "./walk.ts";

/** How far the joystick's knob travels from its centre, in CSS pixels. */
export const REACH = 36;

/** The part of the knob's travel, from the centre, that does nothing, so a resting thumb stands still. */
const DEAD = 0.15;

/** How the joystick is pushed: ahead and to the right, each from -1 to 1, together no more than 1. */
export interface Push {
  ahead: number;
  aside: number;
}

const still: Push = { ahead: 0, aside: 0 };

/**
 * How the joystick is pushed by a finger `dx`, `dy` CSS pixels from its centre, with y down the
 * screen: up the screen is ahead. The push grows from nothing at the edge of the dead part to its
 * full at the knob's reach, and stays full beyond it.
 */
export function pushOf(dx: number, dy: number, reach = REACH): Push {
  const length = Math.hypot(dx, dy);
  const dead = DEAD * reach;
  if (length <= dead) return still;
  const amount = Math.min(1, (length - dead) / (reach - dead));
  return { ahead: (-dy / length) * amount, aside: (dx / length) * amount };
}

/**
 * The velocity in the world of a walker heading `heading` radians from +x of the plot, given how
 * the joystick is pushed: the walker's speed in proportion to the push.
 */
export function wishOfPush({ ahead, aside }: Push, heading: number): Vector3 {
  if (ahead === 0 && aside === 0) return new Vector3();
  // In the plot's frame: ahead along the heading, and to the right a quarter-turn clockwise.
  const fx = Math.cos(heading);
  const fy = Math.sin(heading);
  const x = ahead * fx + aside * fy;
  const y = ahead * fy - aside * fx;
  return toWorld(x * SPEED, y * SPEED, 0);
}

/**
 * The fingers on a walk's view: at most one on the joystick, whose centre is `centre`, and any
 * number elsewhere, each of which turns the eye as it moves.
 */
export class TouchWalk {
  #stick: {
    id: number;
    centre: [number, number];
    at: [number, number];
  } | null = null;
  #looks = new Map<number, [number, number]>();

  /** Dispatches a press and claims the area on and immediately around the joystick. */
  downAt(
    { pointerId, clientX, clientY }: Pointer,
    centre?: [number, number],
  ): boolean {
    const onStick =
      centre !== undefined &&
      Math.hypot(clientX - centre[0], clientY - centre[1]) <= REACH * 2;
    this.down(pointerId, clientX, clientY, onStick, centre ?? [0, 0]);
    return onStick;
  }

  /**
   * A finger goes down at `x`, `y`. It takes the joystick, centred at `centre`, where `onStick`
   * is set and no other finger has it, and otherwise looks.
   */
  down(
    id: number,
    x: number,
    y: number,
    onStick: boolean,
    centre: [number, number],
  ): void {
    if (onStick && this.#stick === null) {
      this.#stick = { id, centre, at: [x, y] };
    } else {
      this.#looks.set(id, [x, y]);
    }
  }

  /** A finger moves to `x`, `y`: how far it turns the eye, in CSS pixels across and down. */
  move(id: number, x: number, y: number): [number, number] {
    if (this.#stick?.id === id) {
      this.#stick.at = [x, y];
      return [0, 0];
    }
    const from = this.#looks.get(id);
    if (from === undefined) return [0, 0];
    this.#looks.set(id, [x, y]);
    return [x - from[0], y - from[1]];
  }

  /** A finger lifts, or the browser takes it away. */
  up(id: number): void {
    if (this.#stick?.id === id) this.#stick = null;
    this.#looks.delete(id);
  }

  /** Lifts every finger. */
  clear(): void {
    this.#stick = null;
    this.#looks.clear();
  }

  /** Whether a finger is on the joystick. */
  get holding(): boolean {
    return this.#stick !== null;
  }

  /** How the joystick is pushed. */
  get push(): Push {
    if (this.#stick === null) return still;
    const { centre, at } = this.#stick;
    return pushOf(at[0] - centre[0], at[1] - centre[1]);
  }

  /** Where the knob is drawn, from the joystick's centre in CSS pixels: under the finger, within its reach. */
  get knob(): [number, number] {
    if (this.#stick === null) return [0, 0];
    const { centre, at } = this.#stick;
    const [dx, dy] = [at[0] - centre[0], at[1] - centre[1]];
    const scale = Math.min(1, REACH / Math.max(Math.hypot(dx, dy), 1e-9));
    return [dx * scale, dy * scale];
  }
}
