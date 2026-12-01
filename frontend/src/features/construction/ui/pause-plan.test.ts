import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetClientState } from '../../../client/session';
import type { SimClient, SnapshotPair } from '../../../client/sim-client';
import { toFactionId, toTick, type Snapshot } from '../../../core/index';
import {
  ActivateCommand,
  CancelCommand,
  DeactivateCommand,
  PlaceCommand,
  STATE_BLUEPRINT,
  STATE_OPERATIONAL,
  STATE_SITE,
  STATE_WAITING,
  StructuresChannel,
} from '../protocol';
import { freedHandlesForSnapshot, usePausePlanStore } from './pause-plan';

function makeSnapshot(
  tick: number,
  rows: { handle: number; state: number; faction?: number }[],
): Snapshot {
  const n = rows.length;
  return {
    tick: toTick(tick),
    observer: toFactionId(1),
    channels: {
      [StructuresChannel.id]: {
        handles: Float64Array.from(rows.map((r) => r.handle)),
        kind: new Uint16Array(n),
        x: new Uint16Array(n),
        y: new Uint16Array(n),
        faction: Uint16Array.from(rows.map((r) => r.faction ?? 1)),
        state: Uint8Array.from(rows.map((r) => r.state)),
        progressBp: new Uint16Array(n),
        hpBp: new Uint16Array(n),
        paidCostBp: new Uint32Array(n),
      },
    },
    events: [],
    layers: {},
    changedLayers: [],
  };
}

function fakeClient(): { client: SimClient; submitted: { type: string; payload: unknown }[] } {
  const submitted: { type: string; payload: unknown }[] = [];
  const client: SimClient = {
    start: vi.fn(),
    restart: vi.fn(),
    submit: (cmd) => {
      submitted.push(cmd);
    },
    setSpeedIndex: vi.fn(),
    togglePause: vi.fn(),
    snapshots: (): SnapshotPair => ({
      previous: null,
      latest: null,
      receivedAt: 0,
      intervalMs: 0,
    }),
    inspect: vi.fn(),
    inspection: () => null,
    eventsSince: () => ({ events: [], cursor: 0 }),
    subscribe: () => () => undefined,
  };
  return { client, submitted };
}

describe('PausePlanStore (editable active-pause planning buffer)', () => {
  beforeEach(() => {
    resetClientState();
  });

  afterEach(() => {
    resetClientState();
  });

  it('adds, dedupes overlaps, removes drafts locally, and supports undo', () => {
    const store = usePausePlanStore.getState();
    const id1 = store.addPlacement({
      kindId: 'frontline_td:station',
      x: 10,
      y: 10,
      w: 2,
      h: 2,
      blueprint: false,
      activate: false,
      queuedAtTick: 5,
    });
    expect(id1).toBeGreaterThan(0);

    // Overlapping draft at (11,11) is rejected cleanly.
    const dup = store.addPlacement({
      kindId: 'frontline_td:turret',
      x: 11,
      y: 11,
      w: 1,
      h: 1,
      blueprint: true,
      activate: true,
      queuedAtTick: 5,
    });
    expect(dup).toBeNull();

    const id2 = store.addPlacement({
      kindId: 'frontline_td:turret',
      x: 14,
      y: 10,
      w: 1,
      h: 1,
      blueprint: true,
      activate: true,
      queuedAtTick: 5,
    });
    expect(id2).toBeGreaterThan(0);
    expect(usePausePlanStore.getState().placements).toHaveLength(2);

    // Undo reverts the second placement while leaving the first intact.
    expect(store.undo()).toBe(true);
    expect(usePausePlanStore.getState().placements).toHaveLength(1);
    expect(usePausePlanStore.getState().placements[0]?.x).toBe(10);

    // Right-click / demolish hit removes remaining draft immediately.
    expect(store.removePlacementAt(11.5, 11.5)).toBe(true);
    expect(usePausePlanStore.getState().placements).toHaveLength(0);
    expect(store.undo()).toBe(false);
  });

  it('keeps cancel/activate/deactivate mutually exclusive and reverts handle patches on undo', () => {
    const store = usePausePlanStore.getState();
    expect(store.toggleActivate(101)).toBe('added');
    expect(usePausePlanStore.getState().activates).toEqual([101]);

    // Switching same handle to cancel drops it from activates.
    expect(store.toggleCancel(101)).toBe('added');
    expect(usePausePlanStore.getState().cancels).toEqual([101]);
    expect(usePausePlanStore.getState().activates).toEqual([]);

    // Undo restores the previous activate list.
    expect(store.undo()).toBe(true);
    expect(usePausePlanStore.getState().cancels).toEqual([]);
    expect(usePausePlanStore.getState().activates).toEqual([101]);
  });

  it('freedHandlesForSnapshot frees pre-completion blueprints/sites only, not operational buildings', () => {
    const snap = makeSnapshot(3, [
      { handle: 10, state: STATE_BLUEPRINT },
      { handle: 11, state: STATE_WAITING },
      { handle: 12, state: STATE_SITE },
      { handle: 13, state: STATE_OPERATIONAL },
      { handle: 14, state: STATE_BLUEPRINT, faction: 2 },
    ]);
    const freed = freedHandlesForSnapshot(snap, 1, [10, 11, 12, 13, 14]);
    expect(freed.has(10)).toBe(true);
    expect(freed.has(11)).toBe(true);
    expect(freed.has(12)).toBe(true);
    expect(freed.has(13)).toBe(false);
    expect(freed.has(14)).toBe(false);
  });

  it('flushes deterministically in Cancel -> Place -> Activate -> Deactivate order and prunes on tick advance', () => {
    const store = usePausePlanStore.getState();
    store.addPlacement({
      kindId: 'frontline_td:station',
      x: 10,
      y: 10,
      w: 2,
      h: 2,
      blueprint: true,
      activate: true,
      queuedAtTick: 8,
    });
    store.queueCancels([50]);
    store.queueActivates([60]);
    store.queueDeactivates([70]);

    const { client, submitted } = fakeClient();
    store.flush(client);

    expect(submitted.map((c) => c.type)).toEqual([
      CancelCommand.type,
      PlaceCommand.type,
      ActivateCommand.type,
      DeactivateCommand.type,
    ]);
    expect(submitted[1]?.payload).toEqual({
      kind: 'frontline_td:station',
      x: 10,
      y: 10,
      blueprint: true,
      activate: true,
    });
    expect(usePausePlanStore.getState().hasUnflushed()).toBe(false);
    // Flushed placement markers remain visible through K + 1 (when QueuedController
    // pops the command) and prune once tick reaches flushTick + 2 (when it executes).
    expect(usePausePlanStore.getState().placements).toHaveLength(1);
    store.pruneExecuted(8);
    expect(usePausePlanStore.getState().placements).toHaveLength(1);
    store.pruneExecuted(9);
    expect(usePausePlanStore.getState().placements).toHaveLength(1);
    store.pruneExecuted(10);
    expect(usePausePlanStore.getState().placements).toHaveLength(0);
  });

  it('chunks large handle batches to <=256, tracks flushTick from latest snapshot, and resets on session reset', () => {
    const store = usePausePlanStore.getState();
    const many = Array.from({ length: 300 }, (_, i) => i + 1);
    store.queueCancels(many);
    store.addPlacement({
      kindId: 'frontline_td:station',
      x: 10,
      y: 10,
      w: 2,
      h: 2,
      blueprint: true,
      activate: false,
      queuedAtTick: 5,
    });

    const submitted: { type: string; payload: unknown }[] = [];
    const client: SimClient = {
      start: vi.fn(),
      restart: vi.fn(),
      submit: (cmd) => {
        submitted.push(cmd);
      },
      setSpeedIndex: vi.fn(),
      togglePause: vi.fn(),
      snapshots: (): SnapshotPair => ({
        previous: null,
        // Simulate an in-flight tick advancing latest.tick from 5 -> 7 before unpause flush.
        latest: makeSnapshot(7, []),
        receivedAt: 0,
        intervalMs: 0,
      }),
      inspect: vi.fn(),
      inspection: () => null,
      eventsSince: () => ({ events: [], cursor: 0 }),
      subscribe: () => () => undefined,
    };

    store.flush(client);
    const cancels = submitted.filter((c) => c.type === CancelCommand.type);
    expect(cancels).toHaveLength(2);
    expect((cancels[0]?.payload as { targets: number[] }).targets).toHaveLength(256);
    expect((cancels[1]?.payload as { targets: number[] }).targets).toHaveLength(44);

    // Prune waits until flushTick(7) + 2 = 9, NOT queuedAtTick(5) + 2 = 7.
    store.pruneExecuted(7);
    expect(usePausePlanStore.getState().placements).toHaveLength(1);
    store.pruneExecuted(8);
    expect(usePausePlanStore.getState().placements).toHaveLength(1);
    store.pruneExecuted(9);
    expect(usePausePlanStore.getState().placements).toHaveLength(0);

    // Session reset clears populated store cleanly.
    store.queueActivates([1, 2]);
    resetClientState();
    expect(usePausePlanStore.getState().hasUnflushed()).toBe(false);
    expect(usePausePlanStore.getState().activates).toEqual([]);
  });
});
