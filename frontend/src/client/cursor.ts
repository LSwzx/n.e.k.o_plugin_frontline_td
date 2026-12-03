// Latest ground and screen cursor positions, updated on pointer move and
// read per frame by the build ghost and HTML overlays. Encapsulated behind
// cursorState so callers never mutate module globals directly.
export interface GroundCursor {
  x: number;
  y: number;
  valid: boolean;
}

export interface ScreenCursor {
  x: number;
  y: number;
}

const groundPoint: GroundCursor = { x: 0, y: 0, valid: false };
let screenPoint: Readonly<ScreenCursor> = { x: 0, y: 0 };
let shiftHeld = false;
const groundListeners = new Set<() => void>();
const screenListeners = new Set<() => void>();

function notifyGround(): void {
  for (const fn of [...groundListeners]) {
    if (groundListeners.has(fn)) {
      fn();
    }
  }
}

function notifyScreen(): void {
  for (const fn of [...screenListeners]) {
    if (screenListeners.has(fn)) {
      fn();
    }
  }
}

export const cursorState = {
  ground(): Readonly<GroundCursor> {
    return groundPoint;
  },
  screen(): Readonly<ScreenCursor> {
    return screenPoint;
  },
  shift(): boolean {
    return shiftHeld;
  },
  setShift(held: boolean): void {
    if (shiftHeld === held) {
      return;
    }
    shiftHeld = held;
    notifyGround();
  },
  setGround(point: { x: number; y: number } | null): void {
    if (point === null) {
      if (!groundPoint.valid) {
        return;
      }
      groundPoint.valid = false;
      notifyGround();
      return;
    }
    if (groundPoint.valid && groundPoint.x === point.x && groundPoint.y === point.y) {
      return;
    }
    groundPoint.x = point.x;
    groundPoint.y = point.y;
    groundPoint.valid = true;
    notifyGround();
  },
  subscribeGround(listener: () => void): () => void {
    groundListeners.add(listener);
    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      groundListeners.delete(listener);
    };
  },
  subscribeScreen(listener: () => void): () => void {
    screenListeners.add(listener);
    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      screenListeners.delete(listener);
    };
  },
  setScreen(x: number, y: number): void {
    if (screenPoint.x === x && screenPoint.y === y) {
      return;
    }
    screenPoint = { x, y };
    notifyScreen();
  },
  reset(): void {
    const groundChanged =
      groundPoint.valid || groundPoint.x !== 0 || groundPoint.y !== 0 || shiftHeld;
    const screenChanged = screenPoint.x !== 0 || screenPoint.y !== 0;
    groundPoint.x = 0;
    groundPoint.y = 0;
    groundPoint.valid = false;
    shiftHeld = false;
    if (screenChanged) {
      screenPoint = { x: 0, y: 0 };
      notifyScreen();
    }
    if (groundChanged) {
      notifyGround();
    }
  },
};
