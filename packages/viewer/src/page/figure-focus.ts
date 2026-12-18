/** A tap can move this far in CSS pixels before it becomes a drag. */
const TAP_SLOP = 8;

export interface Pointer {
  pointerId: number;
  pointerType: string;
  clientX: number;
  clientY: number;
}

interface PointerControl<P extends Pointer> {
  /** Whether the control claims this press immediately. */
  down(pointer: P): boolean;
  move(pointer: P): void;
  up(pointer: P): void;
}

/** Dispatches pointers to the active control and tracks unclaimed figure taps. */
export class FigureFocus<P extends Pointer = Pointer> {
  mouse: Pointer | undefined;
  tapped: string | undefined;
  readonly #touches = new Set<number>();
  #start: Pointer | undefined;

  constructor(private readonly control?: PointerControl<P>) {}

  down(pointer: P) {
    const claimed = this.control?.down(pointer) ?? false;
    if (pointer.pointerType !== "touch") return;
    this.mouse = undefined;
    this.#touches.add(pointer.pointerId);
    this.#start = !claimed && this.#touches.size === 1 ? pointer : undefined;
  }

  move(pointer: P) {
    this.control?.move(pointer);
    this.#track(pointer);
  }

  #track(pointer: P) {
    if (pointer.pointerType === "mouse") {
      this.mouse = pointer;
      this.tapped = undefined;
    }
    const start = this.#start;
    if (
      start?.pointerId === pointer.pointerId &&
      Math.hypot(
        start.clientX - pointer.clientX,
        start.clientY - pointer.clientY,
      ) > TAP_SLOP
    ) {
      this.#start = undefined;
    }
  }

  up(pointer: P, hit: () => string | undefined) {
    if (pointer.pointerType === "touch") this.#track(pointer);
    if (
      pointer.pointerType === "touch" &&
      this.#start?.pointerId === pointer.pointerId
    ) {
      const id = hit();
      this.tapped = this.tapped === id ? undefined : id;
    }
    this.cancel(pointer);
  }

  cancel(pointer: P) {
    this.control?.up(pointer);
    this.#touches.delete(pointer.pointerId);
    if (this.#start?.pointerId === pointer.pointerId) this.#start = undefined;
  }
}
