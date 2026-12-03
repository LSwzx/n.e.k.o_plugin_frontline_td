// Overlay stack, Esc back hierarchy, escape interceptors, and pause ownership
// bridge tests (ADR 0070).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toTick } from '../core/index';
import type { Intent } from '../input/intents';
import type { PanTracker } from '../input/pan';
import { createPanTracker } from '../input/pan';
import { installPointer } from '../input/pointer';
import { useBoxStore } from './box-store';
import { cursorState } from './cursor';
import { useInspectorStore } from './inspector-store';
import { installOverlayPauseBridge } from './overlay-pause';
import { useOverlayStore } from './overlay-store';
import { useRuntimeStore } from './runtime-store';
import { resetClientState } from './session';
import type { SimClient } from './sim-client';

function makeFakeClient(): SimClient & { speeds: number[]; toggles: number } {
  const speeds: number[] = [];
  const client: SimClient & { speeds: number[]; toggles: number } = {
    speeds,
    toggles: 0,
    start: vi.fn(),
    restart: vi.fn(),
    submit: vi.fn(),
    setSpeedIndex: (index: number) => {
      speeds.push(index);
      const prev = useRuntimeStore.getState().stats;
      if (prev !== null) {
        useRuntimeStore.getState().setStats({
          ...prev,
          speedIndex: index,
          paused: index === 0,
        });
      }
    },
    togglePause: () => {
      client.toggles += 1;
    },
    snapshots: () => ({ previous: null, latest: null, receivedAt: 0, intervalMs: 0 }),
    inspect: vi.fn(),
    inspection: () => null,
    eventsSince: () => ({ events: [], cursor: 0 }),
    subscribe: () => () => undefined,
  };
  return client;
}

describe('overlayStore', () => {
  beforeEach(() => {
    resetClientState();
  });

  it('walks Esc layer by layer: interceptor -> settings -> pause -> empty', () => {
    const store = useOverlayStore.getState();
    store.openPause();
    expect(useOverlayStore.getState().topOverlay()?.id).toBe('pause');

    store.openSettings('graphics');
    expect(useOverlayStore.getState().stack.map((e) => e.id)).toEqual(['pause', 'settings']);
    expect(useOverlayStore.getState().activeTab).toBe('graphics');

    let intercepted = false;
    const unsub = store.registerEscapeInterceptor(() => {
      intercepted = true;
      return true;
    });

    expect(store.consumeEscape()).toBe(true);
    expect(intercepted).toBe(true);
    expect(useOverlayStore.getState().topOverlay()?.id).toBe('settings');
    unsub();

    expect(store.consumeEscape()).toBe(true);
    expect(useOverlayStore.getState().topOverlay()?.id).toBe('pause');

    expect(store.consumeEscape()).toBe(true);
    expect(useOverlayStore.getState().topOverlay()).toBeNull();
    expect(store.consumeEscape()).toBe(false);
  });

  it('normalizes openPause() when settings is on top instead of inverting to [settings, pause]', () => {
    const store = useOverlayStore.getState();
    store.openSettings('controls');
    expect(useOverlayStore.getState().stack.map((e) => e.id)).toEqual(['pause', 'settings']);

    store.openPause();
    expect(useOverlayStore.getState().stack.map((e) => e.id)).toEqual(['pause']);

    // Also preserves non-system overlays underneath when normalizing back to pause.
    store.reset();
    store.pushOverlay({
      id: 'forced-pick',
      blocksInput: true,
      pausesSim: true,
      dismissible: false,
    });
    store.openSettings('graphics');
    expect(useOverlayStore.getState().stack.map((e) => e.id)).toEqual([
      'forced-pick',
      'pause',
      'settings',
    ]);
    store.openPause();
    expect(useOverlayStore.getState().stack.map((e) => e.id)).toEqual(['forced-pick', 'pause']);
  });

  it('closeAll() preserves non-dismissible entries unless forced', () => {
    const store = useOverlayStore.getState();
    store.pushOverlay({
      id: 'forced-pick',
      blocksInput: true,
      pausesSim: true,
      dismissible: false,
    });
    store.openSettings('general');

    store.closeAll();
    expect(useOverlayStore.getState().stack.map((e) => e.id)).toEqual(['forced-pick']);
    expect(useOverlayStore.getState().hasInputBlocker()).toBe(true);

    store.closeAll(true);
    expect(useOverlayStore.getState().stack).toEqual([]);
    expect(useOverlayStore.getState().hasInputBlocker()).toBe(false);
  });
});

describe('installOverlayPauseBridge', () => {
  let panTracker: PanTracker;

  beforeEach(() => {
    resetClientState();
    panTracker = createPanTracker();
  });

  it('auto-pauses running sim via setSpeedIndex(0), clears transient input, and restores exact speed on close', () => {
    useRuntimeStore.getState().setStats({
      tick: toTick(100),
      speedIndex: 2,
      paused: false,
      tickRate: 40,
      entityCount: 10,
      systems: [],
      probes: {},
    });
    panTracker.handleKeyDown('KeyW');
    useBoxStore.getState().setBox({ x0: 1, y0: 2, x1: 3, y1: 4 });
    useInspectorStore.getState().setHovered({ kind: 'cell', x: 5, y: 6 });
    cursorState.setShift(true);

    const client = makeFakeClient();
    const bridge = installOverlayPauseBridge({ client, panTracker });

    useOverlayStore.getState().openPause();
    expect(client.speeds).toEqual([0]);
    expect(client.toggles).toBe(0);
    expect(useOverlayStore.getState().willResumeOnClose).toBe(true);
    expect(panTracker.panVector()).toEqual({ x: 0, y: 0 });
    expect(useBoxStore.getState().box).toBeNull();
    expect(useInspectorStore.getState().hovered).toBeNull();
    expect(cursorState.shift()).toBe(false);

    useOverlayStore.getState().openSettings('controls');
    expect(client.speeds).toEqual([0]);

    useOverlayStore.getState().closeAll();
    expect(client.speeds).toEqual([0, 2]);
    expect(useOverlayStore.getState().willResumeOnClose).toBe(false);
    bridge.dispose();
  });

  it('preserves pre-existing Space tactical pause across menu open/close', () => {
    useRuntimeStore.getState().setStats({
      tick: toTick(50),
      speedIndex: 0,
      paused: true,
      tickRate: 0,
      entityCount: 5,
      systems: [],
      probes: {},
    });
    const client = makeFakeClient();
    const bridge = installOverlayPauseBridge({ client, panTracker });

    useOverlayStore.getState().openPause();
    expect(client.speeds).toEqual([]);
    expect(useOverlayStore.getState().willResumeOnClose).toBe(false);

    useOverlayStore.getState().closeAll();
    expect(client.speeds).toEqual([]);
    expect(useRuntimeStore.getState().stats?.paused).toBe(true);
    bridge.dispose();
  });

  it('cancels auto-resume when document hides while menu is open (ADR 0032)', () => {
    useRuntimeStore.getState().setStats({
      tick: toTick(100),
      speedIndex: 3,
      paused: false,
      tickRate: 60,
      entityCount: 10,
      systems: [],
      probes: {},
    });
    const client = makeFakeClient();
    const bridge = installOverlayPauseBridge({ client, panTracker });

    useOverlayStore.getState().openPause();
    expect(useOverlayStore.getState().willResumeOnClose).toBe(true);

    bridge.onVisibilityHidden();
    expect(useOverlayStore.getState().willResumeOnClose).toBe(false);

    useOverlayStore.getState().closeAll();
    expect(client.speeds).toEqual([0]);
    bridge.dispose();
  });

  it('cancelAutoResume prevents match-end or WebGL-loss closeAll from unpausing behind modal', () => {
    useRuntimeStore.getState().setStats({
      tick: toTick(120),
      speedIndex: 2,
      paused: false,
      tickRate: 40,
      entityCount: 10,
      systems: [],
      probes: {},
    });
    const client = makeFakeClient();
    const bridge = installOverlayPauseBridge({ client, panTracker });

    useOverlayStore.getState().openPause();
    expect(client.speeds).toEqual([0]);
    expect(useOverlayStore.getState().willResumeOnClose).toBe(true);

    bridge.cancelAutoResume();
    useOverlayStore.getState().closeAll(true);
    expect(client.speeds).toEqual([0]);
    expect(useRuntimeStore.getState().stats?.paused).toBe(true);
    expect(useOverlayStore.getState().willResumeOnClose).toBe(false);
    bridge.dispose();
  });

  it('onRestart before resetClientState prevents unpausing old sim on Pause Hub restart', () => {
    useRuntimeStore.getState().setStats({
      tick: toTick(200),
      speedIndex: 2,
      paused: false,
      tickRate: 40,
      entityCount: 12,
      systems: [],
      probes: {},
    });
    const client = makeFakeClient();
    const bridge = installOverlayPauseBridge({ client, panTracker });

    useOverlayStore.getState().openPause();
    expect(client.speeds).toEqual([0]);

    bridge.onRestart();
    resetClientState();
    expect(client.speeds).toEqual([0]);
    expect(useOverlayStore.getState().stack).toEqual([]);
    bridge.dispose();
  });

  it('cancels active canvas pointer capture and suppresses events when overlay blocks input', () => {
    const listeners = new Map<string, EventListener>();
    const captured = new Set<number>();
    const released: number[] = [];
    const target = {
      addEventListener(type: string, listener: EventListener) {
        listeners.set(type, listener);
      },
      removeEventListener(type: string) {
        listeners.delete(type);
      },
      setPointerCapture(id: number) {
        captured.add(id);
      },
      hasPointerCapture(id: number) {
        return captured.has(id);
      },
      releasePointerCapture(id: number) {
        captured.delete(id);
        released.push(id);
      },
    };
    const intents: Intent[] = [];
    const pointer = installPointer(
      target,
      (intent) => intents.push(intent),
      (box) => {
        useBoxStore.getState().setBox(box);
      },
      (event) => ({ x: event.clientX, y: event.clientY }),
      {
        blurTarget: null,
        isBlocked: () => useOverlayStore.getState().hasInputBlocker(),
      },
    );

    const onInputBlocked = vi.fn(() => {
      pointer.cancel();
    });
    const client = makeFakeClient();
    const bridge = installOverlayPauseBridge({ client, panTracker, onInputBlocked });

    // Start a box-select drag on the canvas.
    listeners.get('pointerdown')?.({
      button: 0,
      pointerId: 42,
      clientX: 10,
      clientY: 10,
      shiftKey: false,
      preventDefault() {},
    } as unknown as Event);
    listeners.get('pointermove')?.({
      clientX: 80,
      clientY: 90,
      shiftKey: false,
    } as unknown as Event);
    expect(captured.has(42)).toBe(true);
    expect(useBoxStore.getState().box).toEqual({ x0: 10, y0: 10, x1: 80, y1: 90 });

    // Opening Pause mid-drag releases capture, clears box, and ignores subsequent pointerup/wheel.
    useOverlayStore.getState().openPause();
    expect(onInputBlocked).toHaveBeenCalledTimes(1);
    expect(released).toEqual([42]);
    expect(captured.has(42)).toBe(false);
    expect(useBoxStore.getState().box).toBeNull();

    // Navigating deeper to Settings does not re-fire onInputBlocked.
    useOverlayStore.getState().openSettings('controls');
    expect(onInputBlocked).toHaveBeenCalledTimes(1);

    listeners.get('pointermove')?.({
      clientX: 120,
      clientY: 120,
      shiftKey: false,
    } as unknown as Event);
    listeners.get('pointerup')?.({
      button: 0,
      clientX: 120,
      clientY: 120,
      shiftKey: false,
      preventDefault() {},
    } as unknown as Event);
    listeners.get('wheel')?.({
      deltaY: 100,
      clientX: 120,
      clientY: 120,
      shiftKey: false,
      preventDefault() {},
    } as unknown as Event);
    expect(intents).toEqual([]);

    pointer.detach();
    bridge.dispose();
  });
});
