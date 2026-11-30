import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IntentContext, type IntentRouter } from '../../../client/intent';
import type { SimClient, SnapshotPair } from '../../../client/sim-client';
import { loadContent } from '../../../content/index';
import {
  FactionModifiersChannel,
  toFactionId,
  toTick,
  type FactionModifierEntry,
  type Snapshot,
} from '../../../core/index';
import type { HudContext } from '../../../ui/hud-panels';
import { BuildCost, BuildSpeed, ROAD_SEGMENT_TAGS } from '../../construction/protocol';
import { LogisticsNetworkChannel, ROAD_LAYER_ID, type LogisticsNetwork } from '../protocol';

vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla');
  type Creator<T> = import('zustand/vanilla').StateCreator<T>;
  const createImpl = <T,>(createState: Creator<T>) => {
    const api = createStore<T>()(createState);
    const useBound = (selector?: (s: T) => unknown): unknown =>
      selector !== undefined ? selector(api.getState()) : api.getState();
    return Object.assign(useBound, api);
  };
  return {
    create: (<T,>(createState?: Creator<T>) =>
      createState !== undefined
        ? createImpl(createState)
        : (fn: Creator<T>) => createImpl(fn)) as unknown,
  };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (opts === undefined) {
        return key;
      }
      const parts = Object.entries(opts)
        .filter(([k]) => k !== 'defaultValue')
        .map(([k, v]) => `${k}=${String(v)}`);
      return parts.length > 0 ? `${key}:${parts.join(',')}` : key;
    },
  }),
}));

const { useInteractionStore } = await import('../../../client/interaction-store');
const { useRoadToolStore } = await import('./road-tool-store');
const { RoadPanel } = await import('./RoadPanel');

const noopRouter: IntentRouter = {
  dispatch: () => undefined,
  setCanvasHandler: () => undefined,
};

function makeNetwork(): LogisticsNetwork {
  return {
    stock: [],
    nodes: {
      handles: Float64Array.from([1, 2]),
      x: Float32Array.from([1, 5]),
      y: Float32Array.from([1, 1]),
    },
    links: {
      a: Uint16Array.from([0]),
      b: Uint16Array.from([1]),
      outBp: Uint16Array.from([10000]),
      inBp: Uint16Array.from([10000]),
      outSat: Uint8Array.from([0]),
      inSat: Uint8Array.from([0]),
      pathOffsets: Uint32Array.from([0, 4]),
      pathCells: Uint32Array.from([0, 1, 2, 3]),
      m: Uint32Array.from([10000]),
      quotaOut: Int32Array.from([10_000]),
      quotaIn: Int32Array.from([5_000]),
      volOut: Int32Array.from([4_000]),
      volIn: Int32Array.from([2_000]),
      intercept: Uint16Array.from([0]),
    },
    unmet: [],
    unmetExport: [],
    priorities: [],
  };
}

describe('RoadPanel', () => {
  const db = loadContent();

  beforeEach(() => {
    useInteractionStore.getState().reset();
    useRoadToolStore.getState().reset();
  });

  afterEach(() => {
    useInteractionStore.getState().reset();
    useRoadToolStore.getState().reset();
  });

  it('renders nothing and reads zero snapshots outside logistics mode', () => {
    const snapshots = vi.fn<() => SnapshotPair>(() => ({
      previous: null,
      latest: null,
      receivedAt: 0,
      intervalMs: 0,
    }));
    const client = {
      snapshots,
      subscribe: vi.fn(() => () => undefined),
    } as unknown as SimClient;
    const ctx = { db, client, map: null, isHostile: () => false } as HudContext;

    expect(useInteractionStore.getState().mode).toBe('command');
    const html = renderToStaticMarkup(
      <IntentContext.Provider value={noopRouter}>
        <RoadPanel ctx={ctx} />
      </IntentContext.Provider>,
    );
    expect(html).toBe('');
    expect(snapshots).not.toHaveBeenCalled();

    useInteractionStore.getState().setMode('build');
    const buildHtml = renderToStaticMarkup(
      <IntentContext.Provider value={noopRouter}>
        <RoadPanel ctx={ctx} />
      </IntentContext.Provider>,
    );
    expect(buildHtml).toBe('');
    expect(snapshots).not.toHaveBeenCalled();
  });

  it('scales road upgrade cell costs and build time by BuildCost and BuildSpeed modifiers matching ROAD_SEGMENT_TAGS', () => {
    const modifiers: FactionModifierEntry[] = [
      {
        domain: 'test',
        stat: BuildCost.id,
        op: 'add',
        value: -5000,
        source: 'test.road_discount',
        tags: [ROAD_SEGMENT_TAGS[0]],
        visibility: 'faction',
      },
      {
        domain: 'test',
        stat: BuildSpeed.id,
        op: 'rate_bp',
        value: 10000,
        source: 'test.road_speedup',
        tags: [ROAD_SEGMENT_TAGS[0]],
        visibility: 'faction',
      },
    ];
    const snap: Snapshot = {
      tick: toTick(5),
      observer: toFactionId(1),
      channels: {
        [LogisticsNetworkChannel.id]: makeNetwork(),
        [FactionModifiersChannel.id]: { epoch: 1, byFaction: { 1: modifiers } },
      },
      events: [],
      layers: {
        [ROAD_LAYER_ID]: new Uint8Array(16),
      },
      changedLayers: [],
    };
    const client = {
      snapshots: () => ({ previous: null, latest: snap, receivedAt: 0, intervalMs: 0 }),
      subscribe: () => () => undefined,
    } as unknown as SimClient;
    const ctx = { db, client, map: null, isHostile: () => false } as HudContext;

    useInteractionStore.getState().enterRoad();
    useRoadToolStore.getState().setRoadSel([{ a: 1, b: 2 }]);

    const html = renderToStaticMarkup(
      <IntentContext.Provider value={noopRouter}>
        <RoadPanel ctx={ctx} />
      </IntentContext.Provider>,
    );
    // 4 cells * 1 material * 5000/10000 = 2 material; 4 cells * 5 ticks * 1000 / 2000 / 20 = 0.5s.
    expect(html).toContain('road.cells:n=4');
    expect(html).toContain('road.cost:n=2,cargo=cargo.material');
    expect(html).toContain('road.time:s=0.5');

    // Fractional cost (e.g. 1 cell -> 0.5) and stalled BuildSpeed <= 0 -> '—'.
    const stalledSnap: Snapshot = {
      ...snap,
      channels: {
        [LogisticsNetworkChannel.id]: makeNetwork(),
        [FactionModifiersChannel.id]: {
          epoch: 2,
          byFaction: {
            1: [
              {
                domain: 'test',
                stat: BuildCost.id,
                op: 'add',
                value: -5000,
                source: 'test.road_discount',
                tags: [ROAD_SEGMENT_TAGS[0]],
                visibility: 'faction',
              },
              {
                domain: 'test',
                stat: BuildSpeed.id,
                op: 'mult_bp',
                value: -10000,
                source: 'test.stalled',
                tags: [ROAD_SEGMENT_TAGS[0]],
                visibility: 'faction',
              },
            ],
          },
        },
      },
      layers: {
        // 3 of 4 cells already paved to level 1 -> only 1 cell to pave.
        [ROAD_LAYER_ID]: Uint8Array.from([1, 1, 1, 0]),
      },
    };
    const stalledClient = {
      snapshots: () => ({ previous: null, latest: stalledSnap, receivedAt: 0, intervalMs: 0 }),
      subscribe: () => () => undefined,
    } as unknown as SimClient;
    const stalledHtml = renderToStaticMarkup(
      <IntentContext.Provider value={noopRouter}>
        <RoadPanel ctx={{ db, client: stalledClient, map: null, isHostile: () => false }} />
      </IntentContext.Provider>,
    );
    expect(stalledHtml).toContain('road.cells:n=1');
    expect(stalledHtml).toContain('road.cost:n=0.5,cargo=cargo.material');
    expect(stalledHtml).toContain('>—<');
    expect(stalledHtml).not.toContain('road.time');
  });

  it('computes high-cost road previews via BigInt and clamps at 2_000_000_000 milli without RangeError', () => {
    // 4 cells * 1_500_000_000 milli * 2_000_000 bp / 10_000 > MAX_SAFE_INTEGER;
    // floorDiv would throw RangeError, BigInt computes cleanly and clamps to 2_000_000_000 (2_000_000 units).
    const highCostDb = {
      ...db,
      logistics: {
        ...db.logistics,
        roadLevels: db.logistics.roadLevels.map((lvl, idx) =>
          idx === 1 && lvl.cost !== undefined && lvl.cost[0] !== undefined
            ? { ...lvl, cost: [{ cargo: lvl.cost[0].cargo, milli: 1_500_000_000 }] }
            : lvl,
        ),
      },
    };
    const snap: Snapshot = {
      tick: toTick(5),
      observer: toFactionId(1),
      channels: {
        [LogisticsNetworkChannel.id]: makeNetwork(),
        [FactionModifiersChannel.id]: {
          epoch: 1,
          byFaction: {
            1: [
              {
                domain: 'test',
                stat: BuildCost.id,
                op: 'add',
                value: 990_000,
                source: 'test.road_surcharge',
                tags: [ROAD_SEGMENT_TAGS[0]],
                visibility: 'faction',
              },
              {
                domain: 'test',
                stat: BuildCost.id,
                op: 'mult_bp',
                value: 10000,
                source: 'test.road_double',
                tags: [ROAD_SEGMENT_TAGS[0]],
                visibility: 'faction',
              },
            ],
          },
        },
      },
      events: [],
      layers: {
        [ROAD_LAYER_ID]: new Uint8Array(16),
      },
      changedLayers: [],
    };
    const client = {
      snapshots: () => ({ previous: null, latest: snap, receivedAt: 0, intervalMs: 0 }),
      subscribe: () => () => undefined,
    } as unknown as SimClient;
    const ctx = { db: highCostDb, client, map: null, isHostile: () => false } as HudContext;

    useInteractionStore.getState().enterRoad();
    useRoadToolStore.getState().setRoadSel([{ a: 1, b: 2 }]);

    const html = renderToStaticMarkup(
      <IntentContext.Provider value={noopRouter}>
        <RoadPanel ctx={ctx} />
      </IntentContext.Provider>,
    );
    expect(html).toContain('road.cells:n=4');
    expect(html).toContain('road.cost:n=2000000,cargo=cargo.material');
  });
});
