import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanvasInputEnv } from '../../../client/canvas-input';
import { useInteractionStore } from '../../../client/interaction-store';
import { useRuntimeStore } from '../../../client/runtime-store';
import { resetClientState } from '../../../client/session';
import type { SimClient, SnapshotPair } from '../../../client/sim-client';
import { loadContent, type ContentDb } from '../../../content/index';
import { proto01 } from '../../../content/frontline_td/maps/proto_01';
import {
  FactionUnlocksChannel,
  contentId,
  toFactionId,
  toTick,
  type Snapshot,
} from '../../../core/index';
import type { RuntimeStats } from '../../../protocol/index';
import { useToastStore } from '../../../ui/toast-store';
import { PlaceCommand } from '../protocol';
import { SERVICE_LAYER_ID } from '../../logistics/protocol';
import { TERRAIN_HEIGHT_LAYER_ID, TERRAIN_SURFACE_LAYER_ID } from '../../terrain/protocol';
import { constructionCanvasIntents } from './canvas-intents';
import { usePausePlanStore } from './pause-plan';

vi.mock('i18next', () => ({
  default: {
    t: (key: string, opts?: Record<string, unknown>) =>
      typeof opts?.['reason'] === 'string' ? `${key}:${opts['reason']}` : key,
  },
}));

const db = loadContent();
const mapOrUndef = db.maps.byId(proto01.id);
if (mapOrUndef === undefined) {
  throw new Error('proto_01 missing');
}
const map = mapOrUndef;
const buildPlaceHandler = constructionCanvasIntents.find((h) => h.kind === 'build.place');
if (buildPlaceHandler === undefined) {
  throw new Error('build.place handler missing');
}

function makeGatedDb(): { gatedDb: ContentDb; turretId: string } {
  const turret = db.structures.byId('frontline_td:turret');
  if (turret === undefined) {
    throw new Error('turret missing');
  }
  const gatedTurret = { ...turret, requiresUnlock: contentId('frontline_td:unlock.turret') };
  const gatedDb: ContentDb = {
    ...db,
    structures: {
      ...db.structures,
      list: db.structures.list.map((s) => (s.id === turret.id ? gatedTurret : s)),
      byId: (id) => (id === turret.id ? gatedTurret : db.structures.byId(id)),
      byIndex: (idx) => (idx === turret.index ? gatedTurret : db.structures.byIndex(idx)),
    },
  };
  return { gatedDb, turretId: turret.id };
}

function makeEnv(
  customDb: ContentDb,
  snapshot: Snapshot | null,
): { env: CanvasInputEnv; submit: ReturnType<typeof vi.fn> } {
  const submit = vi.fn();
  const client: SimClient = {
    start: vi.fn(),
    restart: vi.fn(),
    submit,
    setSpeedIndex: vi.fn(),
    togglePause: vi.fn(),
    snapshots: (): SnapshotPair => ({
      previous: null,
      latest: snapshot,
      receivedAt: 0,
      intervalMs: 0,
    }),
    inspect: vi.fn(),
    inspection: () => null,
    eventsSince: () => ({ events: [], cursor: 0 }),
    subscribe: () => () => undefined,
  };
  const env: CanvasInputEnv = {
    client,
    db: customDb,
    map,
    heights: map.grid.heights,
    rayAt: () => ({ origin: { x: 19.5, y: 10, z: 39.5 }, dir: { x: 0, y: -1, z: 0 } }),
    groundAt: () => ({ x: 20, y: 40 }),
    project: () => ({ x: 0, y: 0, inFront: true }),
  };
  return { env, submit };
}

function snapshotWithUnlocks(unlocks: readonly string[]): Snapshot {
  const service = new Uint8Array(map.grid.width * map.grid.height).fill(1);
  return {
    tick: toTick(5),
    observer: toFactionId(1),
    channels: {
      [FactionUnlocksChannel.id]: { epoch: 1, unlocks },
    },
    events: [],
    layers: {
      [TERRAIN_HEIGHT_LAYER_ID]: map.grid.heights,
      [TERRAIN_SURFACE_LAYER_ID]: map.grid.surfaces,
      [`${SERVICE_LAYER_ID}#1`]: service,
    },
    changedLayers: [],
  };
}

function makeStats(paused: boolean): RuntimeStats {
  return {
    tick: toTick(5),
    speedIndex: paused ? 0 : 1,
    paused,
    tickRate: 0,
    entityCount: 0,
    systems: [],
    probes: {},
  };
}

describe('constructionCanvasIntents unlock gating', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetClientState();
  });

  afterEach(() => {
    resetClientState();
    vi.useRealTimers();
  });

  it('blocks PlaceCommand, pendingPlacement, and queued toast when locked while paused', () => {
    const { gatedDb, turretId } = makeGatedDb();
    const { env, submit } = makeEnv(gatedDb, snapshotWithUnlocks([]));
    useRuntimeStore.getState().setStats(makeStats(true));
    useInteractionStore.getState().enterPlace(turretId);

    buildPlaceHandler.handle({ kind: 'build.place', x: 100, y: 100, blueprint: false }, env, 1000);

    expect(submit).not.toHaveBeenCalled();
    expect(usePausePlanStore.getState().placements).toHaveLength(0);
    expect(useToastStore.getState().items).toEqual([
      expect.objectContaining({
        tone: 'danger',
        text: 'hud.rejected:reason.locked',
      }),
    ]);
  });

  it('blocks PlaceCommand and pushes danger toast when locked while running', () => {
    const { gatedDb, turretId } = makeGatedDb();
    const { env, submit } = makeEnv(gatedDb, snapshotWithUnlocks([]));
    useRuntimeStore.getState().setStats(makeStats(false));
    useInteractionStore.getState().enterPlace(turretId);

    buildPlaceHandler.handle({ kind: 'build.place', x: 100, y: 100, blueprint: true }, env, 1000);

    expect(submit).not.toHaveBeenCalled();
    expect(useToastStore.getState().items).toEqual([
      expect.objectContaining({
        tone: 'danger',
        text: 'hud.rejected:reason.locked',
      }),
    ]);
  });

  it('buffers paused placement in PausePlanStore without submitting until unpause, and supports immediate cancel', () => {
    const { gatedDb, turretId } = makeGatedDb();
    const { env, submit } = makeEnv(gatedDb, snapshotWithUnlocks(['frontline_td:unlock.turret']));
    useRuntimeStore.getState().setStats(makeStats(true));
    useInteractionStore.getState().enterPlace(turretId);

    buildPlaceHandler.handle({ kind: 'build.place', x: 100, y: 100, blueprint: false }, env, 1000);

    expect(submit).not.toHaveBeenCalled();
    expect(usePausePlanStore.getState().placements).toHaveLength(1);
    expect(usePausePlanStore.getState().placements[0]).toMatchObject({
      kindId: turretId,
      x: 19,
      y: 39,
      blueprint: false,
    });
    expect(useToastStore.getState().items).toEqual([
      expect.objectContaining({
        tone: 'info',
        text: 'hud.queued_paused',
      }),
    ]);

    // Demolish click on the buffered paused draft removes it locally without touching the sim.
    const demolishClick = constructionCanvasIntents.find((h) => h.kind === 'demolish.click');
    demolishClick?.handle({ kind: 'demolish.click', x: 100, y: 100 }, env, 1050);
    expect(usePausePlanStore.getState().placements).toHaveLength(0);
    expect(submit).not.toHaveBeenCalled();
  });

  it('submits PlaceCommand with activate: true for Shift+Click blueprints when running', () => {
    const { gatedDb, turretId } = makeGatedDb();
    const { env, submit } = makeEnv(gatedDb, snapshotWithUnlocks(['frontline_td:unlock.turret']));
    useRuntimeStore.getState().setStats(makeStats(false));
    useInteractionStore.getState().enterPlace(turretId);

    buildPlaceHandler.handle({ kind: 'build.place', x: 100, y: 100, blueprint: true }, env, 1000);

    expect(submit).toHaveBeenCalledWith({
      type: PlaceCommand.type,
      payload: { kind: turretId, x: 19, y: 39, blueprint: true, activate: true },
    });
  });
});
