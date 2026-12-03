// Held-key camera navigation (M2 C5, ADR 0060/0070): WASD + arrow keys pan
// continuously and Q / E rotate horizontal yaw while held. Reads live
// bindings from `keymap.ts` when provided so camera keys are rebindable and
// stop cleanly whenever a blocking modal overlay opens.
import { resolveKeybindings, type PanBindings } from './keymap';

const DEFAULT_PAN_BINDINGS: PanBindings = resolveKeybindings().pan;

function isTextEntryTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== 'object') {
    return false;
  }
  const el = target as { isContentEditable?: boolean; tagName?: string };
  if (el.isContentEditable === true) {
    return true;
  }
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
}

export interface PanTracker {
  handleKeyDown(code: string): void;
  handleKeyUp(code: string): void;
  // Normalized pan direction in screen axes (+x right, +y down/backward).
  panVector(): { x: number; y: number };
  // Continuous yaw direction (-1 for Q / CCW, +1 for E / CW, 0 if balanced).
  yawDelta(): number;
  reset(): void;
}

export function createPanTracker(
  getBindings: () => PanBindings = () => DEFAULT_PAN_BINDINGS,
): PanTracker {
  const held = new Set<string>();
  return {
    handleKeyDown(code) {
      const bindings = getBindings();
      if (Object.hasOwn(bindings.pan, code) || Object.hasOwn(bindings.rotate, code)) {
        held.add(code);
      }
    },
    handleKeyUp(code) {
      held.delete(code);
    },
    panVector() {
      const bindings = getBindings();
      let x = 0;
      let y = 0;
      for (const code of held) {
        const dir = bindings.pan[code];
        if (dir !== undefined) {
          x += dir.x;
          y += dir.y;
        }
      }
      const len = Math.hypot(x, y);
      return len === 0 ? { x: 0, y: 0 } : { x: x / len, y: y / len };
    },
    yawDelta() {
      const bindings = getBindings();
      let dir = 0;
      for (const code of held) {
        dir += bindings.rotate[code] ?? 0;
      }
      return dir;
    },
    reset() {
      held.clear();
    },
  };
}

export function installPanTracking(
  target: Pick<HTMLElement, 'addEventListener' | 'removeEventListener'>,
  tracker: PanTracker,
  isBlocked?: () => boolean,
): () => void {
  const down = (event: Event): void => {
    const ev = event as KeyboardEvent;
    if (
      isBlocked?.() === true ||
      isTextEntryTarget(ev.target) ||
      ev.ctrlKey ||
      ev.metaKey ||
      ev.altKey
    ) {
      return;
    }
    tracker.handleKeyDown(ev.code);
  };
  const up = (event: Event): void => {
    tracker.handleKeyUp((event as KeyboardEvent).code);
  };
  const blur = (): void => {
    tracker.reset();
  };
  target.addEventListener('keydown', down);
  target.addEventListener('keyup', up);
  target.addEventListener('blur', blur);
  return () => {
    target.removeEventListener('keydown', down);
    target.removeEventListener('keyup', up);
    target.removeEventListener('blur', blur);
  };
}
