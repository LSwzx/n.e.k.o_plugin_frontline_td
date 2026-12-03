// Sim pause ownership bridge for the overlay stack (ADR 0070):
// remembers whether the sim was running before a pausing overlay opened
// via idempotent `setSpeedIndex(0)`, preserves pre-existing Space tactical
// pause & PausePlanStore drafts across menu open/close, and clears any
// auto-resume when the page goes hidden (ADR 0032).
import type { PanTracker } from '../input/pan';
import { useBoxStore } from './box-store';
import { cursorState } from './cursor';
import { useInspectorStore } from './inspector-store';
import { useOverlayStore } from './overlay-store';
import { useRuntimeStore } from './runtime-store';
import type { SimClient } from './sim-client';

export interface OverlayPauseBridge {
  cancelAutoResume(): void;
  onVisibilityHidden(): void;
  onRestart(): void;
  dispose(): void;
}

export function clearTransientInput(panTracker: PanTracker): void {
  panTracker.reset();
  useBoxStore.getState().setBox(null);
  useInspectorStore.getState().setHovered(null);
  cursorState.setShift(false);
}

export function installOverlayPauseBridge({
  client,
  panTracker,
  onInputBlocked,
}: {
  readonly client: SimClient;
  readonly panTracker: PanTracker;
  readonly onInputBlocked?: () => void;
}): OverlayPauseBridge {
  let prevBlocked = useOverlayStore.getState().hasInputBlocker();
  let prevPauseLock = useOverlayStore.getState().hasSimPauseLock();
  let savedSpeedIndex: number | null = null;

  const unsub = useOverlayStore.subscribe(() => {
    const state = useOverlayStore.getState();
    const blocked = state.hasInputBlocker();
    if (!prevBlocked && blocked) {
      clearTransientInput(panTracker);
      onInputBlocked?.();
    }
    prevBlocked = blocked;

    const pauseLock = state.hasSimPauseLock();
    if (!prevPauseLock && pauseLock) {
      prevPauseLock = pauseLock;
      const stats = useRuntimeStore.getState().stats;
      if (stats === null) {
        // Boot race before the first worker stats message arrives: assume 1x running.
        savedSpeedIndex = 1;
        client.setSpeedIndex(0);
      } else if (!stats.paused && stats.speedIndex > 0) {
        savedSpeedIndex = stats.speedIndex;
        client.setSpeedIndex(0);
      } else {
        // Already in Space tactical pause: keep paused and do not overwrite savedSpeedIndex.
        savedSpeedIndex = null;
      }
      state.setWillResumeOnClose(savedSpeedIndex !== null);
    } else if (prevPauseLock && !pauseLock) {
      prevPauseLock = pauseLock;
      const speedToRestore = savedSpeedIndex;
      savedSpeedIndex = null;
      state.setWillResumeOnClose(false);
      if (speedToRestore !== null) {
        client.setSpeedIndex(speedToRestore);
      }
    } else {
      prevPauseLock = pauseLock;
    }
  });

  const cancelAutoResume = (): void => {
    if (savedSpeedIndex !== null) {
      savedSpeedIndex = null;
      useOverlayStore.getState().setWillResumeOnClose(false);
    }
  };

  return {
    cancelAutoResume,
    onVisibilityHidden(): void {
      cancelAutoResume();
    },
    onRestart(): void {
      savedSpeedIndex = null;
      prevBlocked = false;
      prevPauseLock = false;
      useOverlayStore.getState().setWillResumeOnClose(false);
    },
    dispose(): void {
      unsub();
    },
  };
}
