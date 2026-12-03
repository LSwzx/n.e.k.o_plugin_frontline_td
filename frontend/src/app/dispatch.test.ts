// App-level intent router tests (ADR 0048): mode selection, camera
// auto-sync & lock, escape priority order, command-only squad digits,
// dual-mode demolish confirmation, road tool toggle/confirm, and canvas
// forwarding.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCameraStore } from '../client/camera-store';
import { useInspectorStore } from '../client/inspector-store';
import { DEMOLISH_CONFIRM_MS, useInteractionStore } from '../client/interaction-store';
import { useOverlayStore } from '../client/overlay-store';
import { useRuntimeStore } from '../client/runtime-store';
import { useSelectionStore } from '../client/selection-store';
import { resetClientState } from '../client/session';
import type { SimClient, SnapshotPair } from '../client/sim-client';
import { useUiStore } from '../client/ui-store';
import { loadContent } from '../content/index';
import type { Snapshot } from '../core/index';
import {
  ActivateCommand,
  CancelCommand,
  DeactivateCommand,
  PlaceCommand,
  STATE_BLUEPRINT,
  STATE_OPERATIONAL,
  STATE_WAITING,
  STRUCT_FLAG_REBUILD,
  StructuresChannel,
  UpgradeLinksCommand,
} from '../features/construction/protocol';
import { usePausePlanStore } from '../features/construction/ui/index';
import { LogisticsNetworkChannel } from '../features/logistics/protocol';
import { useRoadToolStore } from '../features/logistics/ui/index';
import { SquadsChannel, SquadsCreate } from '../features/squads/protocol';
import type { Intent } from '../input/intents';
import { createIntentRouter } from './dispatch';

function fakeClient(
  latest: Snapshot | null,
): SimClient & { submitted: { type: string; payload: unknown }[] } {
  const submitted: { type: string; payload: unknown }[] = [];
  return {
    submitted,
    start: vi.fn(),
    restart: vi.fn(),
    submit: (command) => {
      submitted.push(command);
    },
    setSpeedIndex: vi.fn(),
    togglePause: vi.fn(),
    snapshots: (): SnapshotPair => ({ previous: null, latest, receivedAt: 0, intervalMs: 0 }),
    inspect: vi.fn(),
    inspection: () => null,
    eventsSince: () => ({ events: [], cursor: 0 }),
    subscribe: () => () => undefined,
  };
}

const db = loadContent();

function structureIndex(id: string): number {
  const s = db.structures.byId(id);
  if (s === undefined) {
    throw new Error(`missing structure '${id}'`);
  }
  return s.index;
}

describe('intent router', () => {
  beforeEach(() => {
    resetClientState();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('handles mode selection and camera sync/lock toggles', () => {
    const router = createIntentRouter({ client: fakeClient(null), db });
    expect(useInteractionStore.getState().mode).toBe('command');
    expect(useCameraStore.getState().mode).toBe('spectate');

    router.dispatch({ kind: 'mode.select', mode: 'build' });
    expect(useInteractionStore.getState().mode).toBe('build');
    expect(useCameraStore.getState().mode).toBe('tactical');

    router.dispatch({ kind: 'mode.select', mode: 'command' });
    expect(useInteractionStore.getState().mode).toBe('command');
    expect(useCameraStore.getState().mode).toBe('spectate');

    router.dispatch({ kind: 'camera.toggle_lock' });
    expect(useCameraStore.getState().locked).toBe(true);
    router.dispatch({ kind: 'mode.select', mode: 'logistics' });
    expect(useInteractionStore.getState().mode).toBe('logistics');
    expect(useCameraStore.getState().mode).toBe('spectate');

    router.dispatch({ kind: 'camera.toggle_mode' });
    expect(useCameraStore.getState().mode).toBe('tactical');

    router.dispatch({ kind: 'camera.orbit_px', dx: 100, dy: -20 });
    expect(useCameraStore.getState().yaw).toBeCloseTo(0.55, 6);
    expect(useCameraStore.getState().pitchOffsetDeg).toBe(0);

    router.dispatch({ kind: 'camera.toggle_mode' });
    router.dispatch({ kind: 'camera.orbit_px', dx: 100, dy: -20 });
    expect(useCameraStore.getState().yaw).toBeCloseTo(1.1, 6);
    expect(useCameraStore.getState().pitchOffsetDeg).toBeCloseTo(-5, 6);

    router.dispatch({ kind: 'camera.reset_orientation' });
    expect(useCameraStore.getState().yaw).toBe(0);
    expect(useCameraStore.getState().pitchOffsetDeg).toBe(0);
  });

  it('handles build.select, road.toggle, and tool.exit', () => {
    const router = createIntentRouter({ client: fakeClient(null), db });
    router.dispatch({ kind: 'build.select', kindId: 'frontline_td:turret' });
    expect(useInteractionStore.getState().mode).toBe('build');
    expect(useInteractionStore.getState().tool).toEqual({
      kind: 'place',
      structureKindId: 'frontline_td:turret',
    });
    expect(useCameraStore.getState().mode).toBe('tactical');

    router.dispatch({ kind: 'road.toggle' });
    expect(useInteractionStore.getState().mode).toBe('logistics');
    expect(useInteractionStore.getState().tool).toEqual({ kind: 'road' });

    router.dispatch({ kind: 'road.toggle' });
    expect(useInteractionStore.getState().tool).toEqual({ kind: 'none' });

    router.dispatch({ kind: 'build.select', kindId: 'frontline_td:turret' });
    router.dispatch({ kind: 'tool.exit' });
    expect(useInteractionStore.getState().tool).toEqual({ kind: 'none' });
  });

  it('resolves escape in priority order: overlay -> demolish confirm -> tool -> pinned -> open pause menu', () => {
    const router = createIntentRouter({ client: fakeClient(null), db });
    useInteractionStore.getState().enterPlace('frontline_td:turret');
    useInteractionStore.getState().armDemolishConfirm([9], 1000);
    useInspectorStore.getState().pin({ kind: 'own_unit', handle: 7 });

    // (1) Clears demolishConfirm first.
    router.dispatch({ kind: 'escape' });
    expect(useInteractionStore.getState().demolishConfirm).toBeNull();
    expect(useInteractionStore.getState().tool.kind).toBe('place');

    // (2) Exits active tool next, leaving pinned untouched.
    router.dispatch({ kind: 'escape' });
    expect(useInteractionStore.getState().tool).toEqual({ kind: 'none' });
    expect(useInspectorStore.getState().pinned).toEqual({ kind: 'own_unit', handle: 7 });

    // (3) Unpins inspector next.
    router.dispatch({ kind: 'escape' });
    expect(useInspectorStore.getState().pinned).toBeNull();

    // (4) Clean battlefield opens the Pause Hub; settings -> pause -> closed walks back step by step.
    router.dispatch({ kind: 'escape' });
    expect(useOverlayStore.getState().topOverlay()?.id).toBe('pause');

    router.dispatch({ kind: 'ui.open_settings', tab: 'controls' });
    expect(useOverlayStore.getState().topOverlay()?.id).toBe('settings');

    router.dispatch({ kind: 'escape' });
    expect(useOverlayStore.getState().topOverlay()?.id).toBe('pause');

    router.dispatch({ kind: 'escape' });
    expect(useOverlayStore.getState().topOverlay()).toBeNull();
    expect(useUiStore.getState().keymapHelpOpen).toBe(false);
  });

  it('ignores system menu and escape when match has ended', () => {
    const router = createIntentRouter({
      client: fakeClient(null),
      db,
      isMatchEnded: () => true,
    });
    router.dispatch({ kind: 'escape' });
    router.dispatch({ kind: 'ui.open_pause_menu' });
    expect(useOverlayStore.getState().topOverlay()).toBeNull();
  });

  it('toggles keymap help and unpins inspector via direct intents', () => {
    const router = createIntentRouter({ client: fakeClient(null), db });
    // The key guide starts collapsed (visual-languages); K toggles it.
    expect(useUiStore.getState().keymapHelpOpen).toBe(false);
    router.dispatch({ kind: 'ui.toggle_keymap_help' });
    expect(useUiStore.getState().keymapHelpOpen).toBe(true);
    router.dispatch({ kind: 'ui.toggle_keymap_help' });
    expect(useUiStore.getState().keymapHelpOpen).toBe(false);
    useInspectorStore.getState().pin({ kind: 'ruin', handle: 42 });
    router.dispatch({ kind: 'inspector.unpin' });
    expect(useInspectorStore.getState().pinned).toBeNull();
  });

  it('gates squad.digit to command mode, updates inspector, and centers on double-press', () => {
    const latest = {
      observer: 1,
      channels: {
        [SquadsChannel.id]: {
          squads: [
            {
              id: 5,
              faction: 1,
              tag: 'player:1',
              members: [101, 102],
              centroid: { x: 18, y: 24 },
              strength: 2,
              phase: 'holding',
              order: { kind: 'idle' },
            },
            {
              id: 6,
              faction: 1,
              tag: 'player:2',
              members: [201],
              centroid: { x: 8, y: 12 },
              strength: 1,
              phase: 'holding',
              order: { kind: 'idle' },
            },
          ],
        },
      },
      layers: {},
      events: [],
      tick: 0,
    } as unknown as Snapshot;
    const client = fakeClient(latest);
    const router = createIntentRouter({ client, db });

    // Ignored outside command mode.
    router.dispatch({ kind: 'mode.select', mode: 'build' });
    router.dispatch({ kind: 'squad.digit', digit: 1, ctrl: false });
    expect(useSelectionStore.getState().selected.size).toBe(0);
    expect(useInspectorStore.getState().pinned).toBeNull();

    // build.category_digit is a reserved no-op in F1.
    router.dispatch({ kind: 'build.category_digit', slot: 1 });
    expect(useSelectionStore.getState().selected.size).toBe(0);

    // Back to command mode: bare digit selects members and pins multi_own.
    router.dispatch({ kind: 'mode.select', mode: 'command' });
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    router.dispatch({ kind: 'squad.digit', digit: 1, ctrl: false });
    expect([...useSelectionStore.getState().selected]).toEqual([101, 102]);
    expect(useInspectorStore.getState().pinned).toEqual({ kind: 'multi_own', count: 2 });

    // Double-press within window centers camera.
    vi.spyOn(performance, 'now').mockReturnValue(1150);
    router.dispatch({ kind: 'squad.digit', digit: 1, ctrl: false });
    expect(useCameraStore.getState().center).toEqual({ x: 18, y: 24 });

    // Single-member squad pins own_unit.
    vi.spyOn(performance, 'now').mockReturnValue(2000);
    router.dispatch({ kind: 'squad.digit', digit: 2, ctrl: false });
    expect([...useSelectionStore.getState().selected]).toEqual([201]);
    expect(useInspectorStore.getState().pinned).toEqual({ kind: 'own_unit', handle: 201 });

    // Ctrl+digit creates a squad from current selection.
    router.dispatch({ kind: 'squad.digit', digit: 3, ctrl: true });
    expect(client.submitted).toHaveLength(1);
    expect(client.submitted[0]?.type).toBe(SquadsCreate.type);
    expect(client.submitted[0]?.payload).toEqual({ units: [201], tag: 'player:3' });
  });

  it('implements D3 dual-mode demolish in build mode only', () => {
    const turretIdx = structureIndex('frontline_td:turret');
    const latest = {
      observer: 1,
      channels: {
        [StructuresChannel.id]: {
          handles: new Float64Array([10, 20]),
          kind: new Uint16Array([turretIdx, turretIdx]),
          x: new Uint16Array([2, 6]),
          y: new Uint16Array([2, 6]),
          faction: new Uint16Array([1, 1]),
          state: new Uint8Array([STATE_BLUEPRINT, STATE_OPERATIONAL]),
          progressBp: new Uint16Array([0, 10000]),
          hpBp: new Uint16Array([10000, 10000]),
          paidCostBp: new Uint32Array([10000, 10000]),
        },
      },
      layers: {},
      events: [],
      tick: 0,
    } as unknown as Snapshot;
    const client = fakeClient(latest);
    const router = createIntentRouter({ client, db });

    // Ignored outside build mode.
    router.dispatch({ kind: 'demolish.press' });
    expect(useInteractionStore.getState().tool).toEqual({ kind: 'none' });

    // Enter build mode with empty selection -> toggles demolish tool on/off.
    router.dispatch({ kind: 'mode.select', mode: 'build' });
    router.dispatch({ kind: 'demolish.press' });
    expect(useInteractionStore.getState().tool).toEqual({ kind: 'demolish' });
    router.dispatch({ kind: 'demolish.press' });
    expect(useInteractionStore.getState().tool).toEqual({ kind: 'none' });

    // Blueprint selected -> cancels immediately without confirmation.
    useSelectionStore.getState().setSelection(new Set([10]), false);
    router.dispatch({ kind: 'demolish.press' });
    expect(client.submitted).toHaveLength(1);
    expect(client.submitted[0]).toEqual({
      type: CancelCommand.type,
      payload: { targets: [10] },
    });
    expect(useInteractionStore.getState().demolishConfirm).toBeNull();

    // Operational building selected -> arms 2.5s confirmation on 1st press, cancels on 2nd.
    useSelectionStore.getState().setSelection(new Set([20]), false);
    vi.spyOn(performance, 'now').mockReturnValue(5000);
    router.dispatch({ kind: 'demolish.press' });
    expect(client.submitted).toHaveLength(1);
    expect(useInteractionStore.getState().demolishConfirm?.targets).toEqual([20]);

    // Expired confirmation re-arms instead of submitting.
    vi.spyOn(performance, 'now').mockReturnValue(5000 + DEMOLISH_CONFIRM_MS + 1);
    router.dispatch({ kind: 'demolish.press' });
    expect(client.submitted).toHaveLength(1);
    expect(useInteractionStore.getState().demolishConfirm?.expiresAt).toBe(
      5000 + DEMOLISH_CONFIRM_MS + 1 + DEMOLISH_CONFIRM_MS,
    );

    // Second press within window submits CancelCommand and clears confirm.
    vi.spyOn(performance, 'now').mockReturnValue(5000 + DEMOLISH_CONFIRM_MS + 500);
    router.dispatch({ kind: 'demolish.press' });
    expect(client.submitted).toHaveLength(2);
    expect(client.submitted[1]).toEqual({
      type: CancelCommand.type,
      payload: { targets: [20] },
    });
    expect(useInteractionStore.getState().demolishConfirm).toBeNull();

    // Explicit demolish.confirm button submits while armed and valid.
    vi.spyOn(performance, 'now').mockReturnValue(10_000);
    router.dispatch({ kind: 'demolish.press' });
    expect(useInteractionStore.getState().demolishConfirm).not.toBeNull();
    vi.spyOn(performance, 'now').mockReturnValue(11_000);
    router.dispatch({ kind: 'demolish.confirm' });
    expect(client.submitted).toHaveLength(3);
    expect(client.submitted[2]).toEqual({
      type: CancelCommand.type,
      payload: { targets: [20] },
    });
    expect(useInteractionStore.getState().demolishConfirm).toBeNull();
  });

  it('auto-cancels demolishConfirm on selection change and 2.5s timeout', () => {
    const turretIdx = structureIndex('frontline_td:turret');
    const latest = {
      observer: 1,
      channels: {
        [StructuresChannel.id]: {
          handles: new Float64Array([20, 30]),
          kind: new Uint16Array([turretIdx, turretIdx]),
          x: new Uint16Array([2, 8]),
          y: new Uint16Array([2, 8]),
          faction: new Uint16Array([1, 1]),
          state: new Uint8Array([STATE_OPERATIONAL, STATE_OPERATIONAL]),
          progressBp: new Uint16Array([10000, 10000]),
          hpBp: new Uint16Array([10000, 10000]),
          paidCostBp: new Uint32Array([10000, 10000]),
        },
      },
      layers: {},
      events: [],
      tick: 0,
    } as unknown as Snapshot;
    const client = fakeClient(latest);
    const router = createIntentRouter({ client, db });

    router.dispatch({ kind: 'mode.select', mode: 'build' });
    useSelectionStore.getState().setSelection(new Set([20]), false);
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    router.dispatch({ kind: 'demolish.press' });
    expect(useInteractionStore.getState().demolishConfirm?.targets).toEqual([20]);

    // Switching selection to operational building B (30) clears confirm for A (20).
    useSelectionStore.getState().setSelection(new Set([30]), false);
    expect(useInteractionStore.getState().demolishConfirm).toBeNull();
    router.dispatch({ kind: 'demolish.confirm' });
    expect(client.submitted).toHaveLength(0);

    // Pressing C again arms B (30) instead of cancelling A (20).
    vi.useFakeTimers();
    vi.spyOn(performance, 'now').mockReturnValue(2000);
    router.dispatch({ kind: 'demolish.press' });
    expect(useInteractionStore.getState().demolishConfirm?.targets).toEqual([30]);
    expect(client.submitted).toHaveLength(0);

    // Waiting > DEMOLISH_CONFIRM_MS clears demolishConfirm automatically.
    vi.advanceTimersByTime(DEMOLISH_CONFIRM_MS + 1);
    expect(useInteractionStore.getState().demolishConfirm).toBeNull();
    router.dispatch({ kind: 'demolish.confirm' });
    expect(client.submitted).toHaveLength(0);
  });

  it('forwards unhandled intents to the registered canvas handler', () => {
    const router = createIntentRouter({ client: fakeClient(null), db });
    const seen: Intent[] = [];
    router.setCanvasHandler((intent) => {
      seen.push(intent);
    });
    router.dispatch({ kind: 'camera.pan_px', prevX: 0, prevY: 0, x: 4, y: -2 });
    router.dispatch({ kind: 'select.click', x: 10, y: 20, additive: false });
    expect(seen.map((i) => i.kind)).toEqual(['camera.pan_px', 'select.click']);
    // Global intents never reach the canvas.
    router.dispatch({ kind: 'tool.exit' });
    expect(seen).toHaveLength(2);
    // Unregistering drops canvas intents silently.
    router.setCanvasHandler(null);
    router.dispatch({ kind: 'camera.pan_px', prevX: 0, prevY: 0, x: 1, y: 1 });
    expect(seen).toHaveLength(2);
  });

  it('road.confirm submits upgrade_links at the content road level', () => {
    const latest = {
      observer: 1,
      channels: {
        [LogisticsNetworkChannel.id]: {
          nodes: { handles: [10, 20] },
          links: { a: [0], b: [1], pathOffsets: [0, 2], pathCells: [0, 1] },
        },
      },
      layers: {},
      events: [],
      tick: 0,
    } as unknown as Snapshot;
    const client = fakeClient(latest);
    const router = createIntentRouter({ client, db });
    useInteractionStore.getState().enterRoad();
    useRoadToolStore.getState().setRoadSel([{ a: 10, b: 20 }]);
    router.dispatch({ kind: 'road.confirm' });
    expect(client.submitted).toHaveLength(1);
    const command = client.submitted[0];
    expect(command?.type).toBe(UpgradeLinksCommand.type);
    const payload = command?.payload as { links: unknown[]; level: number };
    expect(payload.level).toBe(1);
    expect(payload.links).toEqual([{ a: 10, b: 20 }]);
    // Selection cleared; stays in road tool.
    expect(useRoadToolStore.getState().roadSel).toEqual([]);
    expect(useInteractionStore.getState().tool).toEqual({ kind: 'road' });
  });

  it('road.confirm with an empty selection submits nothing', () => {
    const client = fakeClient(null);
    const router = createIntentRouter({ client, db });
    useInteractionStore.getState().enterRoad();
    router.dispatch({ kind: 'road.confirm' });
    expect(client.submitted).toHaveLength(0);
  });

  it('selection.activate filters to own dormant blueprints and submits ActivateCommand', () => {
    const turretIdx = structureIndex('frontline_td:turret');
    const latest = {
      observer: 1,
      channels: {
        [StructuresChannel.id]: {
          handles: new Float64Array([11, 22, 33]),
          kind: new Uint16Array([turretIdx, turretIdx, turretIdx]),
          x: new Uint16Array([2, 4, 6]),
          y: new Uint16Array([2, 4, 6]),
          faction: new Uint16Array([1, 1, 1]),
          state: new Uint8Array([STATE_BLUEPRINT, STATE_BLUEPRINT, STATE_OPERATIONAL]),
          progressBp: new Uint16Array([0, 0, 10000]),
          hpBp: new Uint16Array([10000, 10000, 10000]),
          paidCostBp: new Uint32Array([10000, 10000, 10000]),
        },
      },
      layers: {},
      events: [],
      tick: 1,
    } as unknown as Snapshot;
    const client = fakeClient(latest);
    const router = createIntentRouter({ client, db });
    useSelectionStore.getState().setSelection(new Set([11, 22, 33]), false);
    router.dispatch({ kind: 'selection.activate' });
    expect(client.submitted).toHaveLength(1);
    expect(client.submitted[0]?.type).toBe(ActivateCommand.type);
    expect(client.submitted[0]?.payload).toEqual({ blueprints: [11, 22] });
  });

  it('runtime.restart invokes optional onRestart callback', () => {
    const onRestart = vi.fn();
    const withCb = createIntentRouter({ client: fakeClient(null), db, onRestart });
    withCb.dispatch({ kind: 'runtime.restart' });
    expect(onRestart).toHaveBeenCalledTimes(1);

    const withoutCb = createIntentRouter({ client: fakeClient(null), db });
    expect(() => {
      withoutCb.dispatch({ kind: 'runtime.restart' });
    }).not.toThrow();
  });

  it('queues build/activate/deactivate/cancel during pause, supports Ctrl+Z undo, and flushes on resume', () => {
    const turretIdx = structureIndex('frontline_td:turret');
    const latest = {
      observer: 1,
      channels: {
        [StructuresChannel.id]: {
          handles: new Float64Array([10, 11, 20]),
          kind: new Uint16Array([turretIdx, turretIdx, turretIdx]),
          x: new Uint16Array([2, 4, 6]),
          y: new Uint16Array([2, 4, 6]),
          faction: new Uint16Array([1, 1, 1]),
          state: new Uint8Array([STATE_BLUEPRINT, STATE_WAITING, STATE_OPERATIONAL]),
          progressBp: new Uint16Array([0, 0, 10000]),
          hpBp: new Uint16Array([10000, 10000, 10000]),
          paidCostBp: new Uint32Array([10000, 10000, 10000]),
          flags: new Uint8Array([STRUCT_FLAG_REBUILD, 0, 0]),
        },
      },
      layers: {},
      events: [],
      tick: 5,
    } as unknown as Snapshot;
    const client = fakeClient(latest);
    const router = createIntentRouter({ client, db });

    useRuntimeStore.getState().setStats({
      tick: 5 as never,
      speedIndex: 0,
      paused: true,
      tickRate: 0,
      entityCount: 0,
      systems: [],
      probes: {},
    });

    usePausePlanStore.getState().addPlacement({
      kindId: 'frontline_td:turret',
      x: 10,
      y: 10,
      w: 1,
      h: 1,
      blueprint: true,
      activate: true,
      queuedAtTick: 5,
    });
    router.dispatch({ kind: 'build.rebuild_all' });
    useSelectionStore.getState().setSelection(new Set([11]), false);
    router.dispatch({ kind: 'selection.deactivate' });
    // Undo removes the deactivate action while keeping rebuild_all and placement.
    router.dispatch({ kind: 'pause.undo' });
    expect(client.submitted).toHaveLength(0);

    // Unpausing flushes Cancel -> Place -> Activate before togglePause runs.
    const togglePauseSpy = vi.spyOn(client, 'togglePause');
    router.dispatch({ kind: 'runtime.toggle_pause' });
    expect(client.submitted.map((c) => c.type)).toEqual([PlaceCommand.type, ActivateCommand.type]);
    expect(client.submitted[1]?.payload).toEqual({ blueprints: [10] });
    expect(togglePauseSpy).toHaveBeenCalledTimes(1);

    // Running selection.deactivate filters to own STATE_WAITING blueprints and submits immediately.
    const latestWaiting = {
      observer: 1,
      channels: {
        [StructuresChannel.id]: {
          handles: new Float64Array([11]),
          kind: new Uint16Array([turretIdx]),
          x: new Uint16Array([4]),
          y: new Uint16Array([4]),
          faction: new Uint16Array([1]),
          state: new Uint8Array([STATE_WAITING]),
          progressBp: new Uint16Array([0]),
          hpBp: new Uint16Array([10000]),
          paidCostBp: new Uint32Array([10000]),
        },
      },
      layers: {},
      events: [],
      tick: 6,
    } as unknown as Snapshot;
    const client2 = fakeClient(latestWaiting);
    const router2 = createIntentRouter({ client: client2, db });
    useRuntimeStore.getState().setStats({
      tick: 6 as never,
      speedIndex: 1,
      paused: false,
      tickRate: 20,
      entityCount: 0,
      systems: [],
      probes: {},
    });
    router2.dispatch({ kind: 'selection.deactivate' });
    expect(client2.submitted[0]?.type).toBe(DeactivateCommand.type);
  });

  it('flushes on runtime.set_speed, keeps cancelled rebuilds untouched, and prevents activate/draft stomps', () => {
    const turretIdx = structureIndex('frontline_td:turret');
    const latest = {
      observer: 1,
      channels: {
        [StructuresChannel.id]: {
          handles: new Float64Array([10, 11]),
          kind: new Uint16Array([turretIdx, turretIdx]),
          x: new Uint16Array([2, 6]),
          y: new Uint16Array([2, 6]),
          faction: new Uint16Array([1, 1]),
          state: new Uint8Array([STATE_BLUEPRINT, STATE_BLUEPRINT]),
          progressBp: new Uint16Array([0, 0]),
          hpBp: new Uint16Array([10000, 10000]),
          paidCostBp: new Uint32Array([10000, 10000]),
          flags: new Uint8Array([STRUCT_FLAG_REBUILD, STRUCT_FLAG_REBUILD]),
        },
      },
      layers: {},
      events: [],
      tick: 5,
    } as unknown as Snapshot;
    const client = fakeClient(latest);
    const router = createIntentRouter({ client, db });
    useRuntimeStore.getState().setStats({
      tick: 5 as never,
      speedIndex: 0,
      paused: true,
      tickRate: 0,
      entityCount: 0,
      systems: [],
      probes: {},
    });

    // Cancel handle 10 while paused and queue a replacement draft on (2,2).
    usePausePlanStore.getState().toggleCancel(10);
    usePausePlanStore.getState().addPlacement({
      kindId: 'frontline_td:turret',
      x: 2,
      y: 2,
      w: 1,
      h: 1,
      blueprint: true,
      activate: true,
      queuedAtTick: 5,
    });

    // Rebuild All activates ONLY handle 11 (never un-cancels 10!).
    router.dispatch({ kind: 'build.rebuild_all' });
    expect(usePausePlanStore.getState().cancels).toEqual([10]);
    expect(usePausePlanStore.getState().activates).toEqual([11]);

    // Selecting both 10 & 11 and activating does NOT un-cancel 10 because a draft sits on (2,2).
    useSelectionStore.getState().setSelection(new Set([10, 11]), false);
    router.dispatch({ kind: 'selection.activate' });
    expect(usePausePlanStore.getState().cancels).toEqual([10]);

    // Toggling deactivate on 11 while paused undoes the pending activation cleanly.
    useSelectionStore.getState().setSelection(new Set([11]), false);
    router.dispatch({ kind: 'selection.deactivate' });
    expect(usePausePlanStore.getState().activates).toEqual([]);
    expect(usePausePlanStore.getState().deactivates).toEqual([]);

    // Resuming via speed selector (runtime.set_speed) flushes Cancel -> Place atomically.
    const speedSpy = vi.spyOn(client, 'setSpeedIndex');
    router.dispatch({ kind: 'runtime.set_speed', index: 2 });
    expect(client.submitted.map((c) => c.type)).toEqual([CancelCommand.type, PlaceCommand.type]);
    expect(speedSpy).toHaveBeenCalledWith(2);
  });

  it('guards paused selection.deactivate against overlapping drafts and chunks unpaused rebuild_all at 256', () => {
    const turretIdx = structureIndex('frontline_td:turret');
    const latestWaiting = {
      observer: 1,
      channels: {
        [StructuresChannel.id]: {
          handles: new Float64Array([10]),
          kind: new Uint16Array([turretIdx]),
          x: new Uint16Array([2]),
          y: new Uint16Array([2]),
          faction: new Uint16Array([1]),
          state: new Uint8Array([STATE_WAITING]),
          progressBp: new Uint16Array([0]),
          hpBp: new Uint16Array([10000]),
          paidCostBp: new Uint32Array([10000]),
        },
      },
      layers: {},
      events: [],
      tick: 5,
    } as unknown as Snapshot;
    const client = fakeClient(latestWaiting);
    const router = createIntentRouter({ client, db });
    useRuntimeStore.getState().setStats({
      tick: 5 as never,
      speedIndex: 0,
      paused: true,
      tickRate: 0,
      entityCount: 0,
      systems: [],
      probes: {},
    });

    // Cancel waiting handle 10 and queue an overlapping draft on (2,2).
    usePausePlanStore.getState().toggleCancel(10);
    usePausePlanStore.getState().addPlacement({
      kindId: 'frontline_td:turret',
      x: 2,
      y: 2,
      w: 1,
      h: 1,
      blueprint: true,
      activate: false,
      queuedAtTick: 5,
    });

    useSelectionStore.getState().setSelection(new Set([10]), false);
    router.dispatch({ kind: 'selection.deactivate' });
    // Overlapping draft must keep handle 10 cancelled rather than stripping it.
    expect(usePausePlanStore.getState().cancels).toEqual([10]);
    expect(usePausePlanStore.getState().deactivates).toEqual([]);

    // Unpaused rebuild_all with 300 rebuild blueprints chunks ActivateCommand to <=256 handles.
    usePausePlanStore.getState().reset();
    const count = 300;
    const latestMany = {
      observer: 1,
      channels: {
        [StructuresChannel.id]: {
          handles: Float64Array.from({ length: count }, (_, idx) => idx + 1),
          kind: new Uint16Array(count).fill(turretIdx),
          x: new Uint16Array(count),
          y: new Uint16Array(count),
          faction: new Uint16Array(count).fill(1),
          state: new Uint8Array(count).fill(STATE_BLUEPRINT),
          progressBp: new Uint16Array(count),
          hpBp: new Uint16Array(count).fill(10000),
          paidCostBp: new Uint32Array(count).fill(10000),
          flags: new Uint8Array(count).fill(STRUCT_FLAG_REBUILD),
        },
      },
      layers: {},
      events: [],
      tick: 6,
    } as unknown as Snapshot;
    const clientMany = fakeClient(latestMany);
    const routerMany = createIntentRouter({ client: clientMany, db });
    useRuntimeStore.getState().setStats({
      tick: 6 as never,
      speedIndex: 1,
      paused: false,
      tickRate: 20,
      entityCount: 0,
      systems: [],
      probes: {},
    });
    routerMany.dispatch({ kind: 'build.rebuild_all' });
    expect(clientMany.submitted).toHaveLength(2);
    expect((clientMany.submitted[0]?.payload as { blueprints: number[] }).blueprints).toHaveLength(
      256,
    );
    expect((clientMany.submitted[1]?.payload as { blueprints: number[] }).blueprints).toHaveLength(
      44,
    );
  });
});
