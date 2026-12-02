import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IntentContext, type IntentRouter } from '../../../client/intent';
import type { SimClient, SnapshotPair } from '../../../client/sim-client';
import { loadContent, type ContentDb } from '../../../content/index';
import {
  FactionModifiersChannel,
  FactionUnlocksChannel,
  MILLI,
  TICKS_PER_SECOND,
  contentId,
  evaluateStat,
  floorDiv,
  toFactionId,
  toTick,
  type FactionModifierEntry,
  type Snapshot,
} from '../../../core/index';
import type { HudContext } from '../../../ui/hud-panels';
import { BuildCost, BuildSpeed } from '../protocol';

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
const {
  BuildMenuView,
  createBuildMenuPanel,
  sameBuildMenuSnapshot,
  scheduleBuildMenuThumbnails,
  selectBuildMenuSnapshot,
} = await import('./BuildMenu');

const noopRouter: IntentRouter = {
  dispatch: () => undefined,
  setCanvasHandler: () => undefined,
};

describe('scheduleBuildMenuThumbnails', () => {
  const db = loadContent();

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('defers thumbnail rendering to a macrotask and delivers the result once ready', () => {
    const expected = new Map([['frontline_td:turret', 'data:image/png;base64,x']]);
    const renderThumbnails = vi.fn(() => expected);
    const onReady = vi.fn();

    const cancel = scheduleBuildMenuThumbnails(renderThumbnails, db, onReady);
    expect(renderThumbnails).not.toHaveBeenCalled();
    expect(onReady).not.toHaveBeenCalled();

    vi.runAllTimers();
    expect(renderThumbnails).toHaveBeenCalledTimes(1);
    expect(renderThumbnails).toHaveBeenCalledWith(db);
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(onReady).toHaveBeenCalledWith(expected);

    cancel();
  });

  it('cancels pending thumbnail timer when leaving build mode or unmounting before timeout', () => {
    const renderThumbnails = vi.fn(() => new Map<string, string>());
    const onReady = vi.fn();

    const cancel = scheduleBuildMenuThumbnails(renderThumbnails, db, onReady);
    cancel();
    vi.runAllTimers();

    expect(renderThumbnails).not.toHaveBeenCalled();
    expect(onReady).not.toHaveBeenCalled();
  });

  it('does not invoke onReady if cancelled before callback finishes', () => {
    let cancel: () => void = () => undefined;
    const renderThumbnails = vi.fn(() => {
      cancel();
      return new Map([['frontline_td:turret', 'data:image/png;base64,x']]);
    });
    const onReady = vi.fn();

    cancel = scheduleBuildMenuThumbnails(renderThumbnails, db, onReady);
    vi.runAllTimers();

    expect(renderThumbnails).toHaveBeenCalledTimes(1);
    expect(onReady).not.toHaveBeenCalled();
  });
});

describe('BuildMenu markup', () => {
  const db = loadContent();
  const emptyClient = {
    snapshots: (): SnapshotPair => ({
      previous: null,
      latest: null,
      receivedAt: 0,
      intervalMs: 0,
    }),
    subscribe: () => () => undefined,
  } as unknown as SimClient;
  const ctx = { db, client: emptyClient, map: null, isHostile: () => false } as HudContext;
  const Panel = createBuildMenuPanel();

  beforeEach(() => {
    useInteractionStore.getState().reset();
  });

  afterEach(() => {
    useInteractionStore.getState().reset();
  });

  function renderPanel(): string {
    return renderToStaticMarkup(
      <IntentContext.Provider value={noopRouter}>
        <Panel ctx={ctx} />
      </IntentContext.Provider>,
    );
  }

  it('renders nothing and reads zero snapshots outside build mode', () => {
    const snapshots = vi.fn<() => SnapshotPair>(() => ({
      previous: null,
      latest: null,
      receivedAt: 0,
      intervalMs: 0,
    }));
    const spyClient = {
      snapshots,
      subscribe: vi.fn(() => () => undefined),
    } as unknown as SimClient;
    const spyCtx = { db, client: spyClient, map: null, isHostile: () => false } as HudContext;

    expect(useInteractionStore.getState().mode).toBe('command');
    expect(
      renderToStaticMarkup(
        <IntentContext.Provider value={noopRouter}>
          <Panel ctx={spyCtx} />
        </IntentContext.Provider>,
      ),
    ).toBe('');
    expect(snapshots).not.toHaveBeenCalled();

    useInteractionStore.getState().setMode('logistics');
    expect(
      renderToStaticMarkup(
        <IntentContext.Provider value={noopRouter}>
          <Panel ctx={spyCtx} />
        </IntentContext.Provider>,
      ),
    ).toBe('');
    expect(snapshots).not.toHaveBeenCalled();
  });

  it('renders categories, demolish button, and buildable structure cards in build mode', () => {
    useInteractionStore.getState().setMode('build');
    const html = renderPanel();

    expect(html).toContain('build.category.all');
    expect(html).toContain('build.category.military');
    expect(html).toContain('build.category.logistics');
    expect(html).toContain('build.category.production');
    expect(html).toContain('build.demolish_btn');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('structure.turret');
    expect(html).not.toContain('<img');
  });

  it('marks demolish button pressed when demolish tool is active and marks selected card when place is active', () => {
    useInteractionStore.getState().enterDemolish();
    const demolishHtml = renderPanel();
    expect(demolishHtml).toContain('build.demolish_btn');
    expect(demolishHtml).toContain('aria-pressed="true"');

    useInteractionStore.getState().enterPlace('frontline_td:turret');
    const placeHtml = renderPanel();
    expect(placeHtml).toContain('structure.turret');
    expect(placeHtml).toContain('aria-pressed="true"');
  });

  it('filters buildable cards by category and renders thumbnail images when populated', () => {
    const thumbs = new Map([['frontline_td:turret', 'data:image/png;base64,thumb']]);
    const html = renderToStaticMarkup(
      <BuildMenuView
        db={db}
        category="military"
        onCategoryChange={() => undefined}
        tool={{ kind: 'none' }}
        thumbs={thumbs}
        dispatch={() => undefined}
      />,
    );

    expect(html).toContain('structure.turret');
    expect(html).toContain('src="data:image/png;base64,thumb"');
    expect(html).not.toContain('structure.depot');
  });

  it('filters requiresUnlock structures via FactionUnlocksChannel and scales cost/time via BuildCost & BuildSpeed', () => {
    const turret = db.structures.byId('frontline_td:turret');
    if (turret === undefined) {
      throw new Error('turret missing');
    }
    const gatedTurret = {
      ...turret,
      requiresUnlock: contentId('frontline_td:unlock.turret'),
    };
    const gatedDb: ContentDb = {
      ...db,
      structures: {
        ...db.structures,
        list: db.structures.list.map((s) => (s.id === turret.id ? gatedTurret : s)),
        byId: (id) => (id === turret.id ? gatedTurret : db.structures.byId(id)),
        byIndex: (idx) => (idx === turret.index ? gatedTurret : db.structures.byIndex(idx)),
      },
    };

    const modifiers: FactionModifierEntry[] = [
      {
        domain: 'test',
        stat: BuildCost.id,
        op: 'rate_bp',
        value: -5000,
        source: 'test.discount',
        tags: ['frontline_td:kind.structure'],
        visibility: 'faction',
      },
      {
        domain: 'test',
        stat: BuildSpeed.id,
        op: 'rate_bp',
        value: 10000,
        source: 'test.speedup',
        tags: ['frontline_td:role.turret'],
        visibility: 'faction',
      },
    ];

    const lockedSnap: Snapshot = {
      tick: toTick(1),
      observer: toFactionId(1),
      channels: {
        [FactionModifiersChannel.id]: { epoch: 1, byFaction: { 1: modifiers } },
        [FactionUnlocksChannel.id]: { epoch: 1, unlocks: [] },
      },
      events: [],
      layers: {},
      changedLayers: [],
    };
    const unlockedSnap: Snapshot = {
      ...lockedSnap,
      channels: {
        [FactionModifiersChannel.id]: { epoch: 1, byFaction: { 1: modifiers } },
        [FactionUnlocksChannel.id]: { epoch: 2, unlocks: ['frontline_td:unlock.turret'] },
      },
    };

    const lockedHtml = renderToStaticMarkup(
      <BuildMenuView
        db={gatedDb}
        category="military"
        onCategoryChange={() => undefined}
        tool={{ kind: 'none' }}
        thumbs={null}
        dispatch={() => undefined}
        snapshot={lockedSnap}
      />,
    );
    expect(lockedHtml).not.toContain('structure.turret');

    const unlockedHtml = renderToStaticMarkup(
      <BuildMenuView
        db={gatedDb}
        category="military"
        onCategoryChange={() => undefined}
        tool={{ kind: 'none' }}
        thumbs={null}
        dispatch={() => undefined}
        snapshot={unlockedSnap}
      />,
    );
    expect(unlockedHtml).toContain('structure.turret');

    const baseCostMilli = turret.build?.cost[0]?.milli ?? 0;
    const costBp = evaluateStat(BuildCost, 10000, 0, -5000, []);
    const scaledMilli = floorDiv(baseCostMilli * costBp, 10000);
    const expectedCostStr =
      scaledMilli % MILLI === 0
        ? String(scaledMilli / MILLI)
        : String(Number((scaledMilli / MILLI).toFixed(2)));
    const baseTicks = turret.build?.timeTicks ?? 1;
    const speedMilli = evaluateStat(BuildSpeed, MILLI, 0, 10000, []);
    const expectedSec =
      Math.max(1, Math.ceil((baseTicks * MILLI) / Math.max(1, speedMilli))) / TICKS_PER_SECOND;
    const expectedSecStr = Number.isInteger(expectedSec)
      ? String(expectedSec)
      : expectedSec.toFixed(1);

    expect(unlockedHtml).toContain(`${expectedCostStr} cargo.`);
    expect(unlockedHtml).toContain(`build.time_sec:s=${expectedSecStr}`);

    // Also verify createBuildMenuPanel reads snapshot from ctx.client via useSnapshotValue.
    const pair: SnapshotPair = {
      previous: null,
      latest: unlockedSnap,
      receivedAt: 0,
      intervalMs: 0,
    };
    const fakeClient = {
      snapshots: () => pair,
      subscribe: () => () => undefined,
    } as unknown as SimClient;
    useInteractionStore.getState().setMode('build');
    const panelHtml = renderToStaticMarkup(
      <IntentContext.Provider value={noopRouter}>
        <Panel ctx={{ db: gatedDb, client: fakeClient, map: null, isHostile: () => false }} />
      </IntentContext.Provider>,
    );
    expect(panelHtml).toContain('structure.turret');
    expect(panelHtml).toContain(`build.time_sec:s=${expectedSecStr}`);
  });

  it('uses base=10000 for BuildCost add modifiers, rounds effectiveTicks up with min 1, and detects restarted epoch=1 channel references', () => {
    const turret = db.structures.byId('frontline_td:turret');
    if (turret === undefined || turret.build === undefined || turret.build.cost[0] === undefined) {
      throw new Error('turret build missing');
    }
    const baseCostMilli = turret.build.cost[0].milli;
    // An add=-5000 on BuildCost (base=10000) halves cost; with base=c.milli it would be distorted.
    const addModifiers: FactionModifierEntry[] = [
      {
        domain: 'test',
        stat: BuildCost.id,
        op: 'add',
        value: -5000,
        source: 'test.flat_cost_bp',
        tags: ['frontline_td:kind.structure'],
        visibility: 'faction',
      },
      {
        domain: 'test',
        stat: BuildSpeed.id,
        op: 'rate_bp',
        value: 500_000,
        source: 'test.hyper_speed',
        tags: ['frontline_td:role.turret'],
        visibility: 'faction',
      },
    ];
    const snapA: Snapshot = {
      tick: toTick(1),
      observer: toFactionId(1),
      channels: {
        [FactionModifiersChannel.id]: { epoch: 1, byFaction: { 1: addModifiers } },
        [FactionUnlocksChannel.id]: { epoch: 1, unlocks: [] },
      },
      events: [],
      layers: {},
      changedLayers: [],
    };
    const html = renderToStaticMarkup(
      <BuildMenuView
        db={db}
        category="military"
        onCategoryChange={() => undefined}
        tool={{ kind: 'none' }}
        thumbs={null}
        dispatch={() => undefined}
        snapshot={snapA}
      />,
    );
    const expectedHalfMilli = floorDiv(baseCostMilli * 5000, 10000);
    const expectedHalfStr =
      expectedHalfMilli % MILLI === 0
        ? String(expectedHalfMilli / MILLI)
        : String(Number((expectedHalfMilli / MILLI).toFixed(2)));
    expect(html).toContain(`${expectedHalfStr} cargo.`);
    // Hyper-boosted speed still takes at least 1 tick (0.1s), never 0s.
    expect(html).toContain(`build.time_sec:s=${(1 / TICKS_PER_SECOND).toFixed(1)}`);
    expect(html).not.toContain('build.time_sec:s=0<');

    // Fractional 500 milli renders 0.5 (not 0), and speedMilli <= 0 renders '—' (not 5000s).
    const fractionalTurret = {
      ...turret,
      build: {
        ...turret.build,
        cost: [{ cargo: turret.build.cost[0].cargo, milli: 500 }],
      },
    };
    const fractionalDb: ContentDb = {
      ...db,
      structures: {
        ...db.structures,
        list: db.structures.list.map((s) => (s.id === turret.id ? fractionalTurret : s)),
        byId: (id) => (id === turret.id ? fractionalTurret : db.structures.byId(id)),
        byIndex: (idx) => (idx === turret.index ? fractionalTurret : db.structures.byIndex(idx)),
      },
    };
    const zeroSpeedSnap: Snapshot = {
      ...snapA,
      channels: {
        [FactionModifiersChannel.id]: {
          epoch: 1,
          byFaction: {
            1: [
              {
                domain: 'test',
                stat: BuildSpeed.id,
                op: 'mult_bp',
                value: -10000,
                source: 'test.stalled',
                tags: ['frontline_td:role.turret'],
                visibility: 'faction',
              },
            ],
          },
        },
        [FactionUnlocksChannel.id]: { epoch: 1, unlocks: [] },
      },
    };
    const stalledHtml = renderToStaticMarkup(
      <BuildMenuView
        db={fractionalDb}
        category="military"
        onCategoryChange={() => undefined}
        tool={{ kind: 'none' }}
        thumbs={null}
        dispatch={() => undefined}
        snapshot={zeroSpeedSnap}
      />,
    );
    expect(stalledHtml).toContain('0.5 cargo.');
    expect(stalledHtml).toContain('>—<');
    expect(stalledHtml).not.toContain('5000');

    // Rapid restart resetting epoch to 1 must invalidate slice when channel reference changes.
    const snapB: Snapshot = {
      ...snapA,
      channels: {
        [FactionModifiersChannel.id]: { epoch: 1, byFaction: { 1: [] } },
        [FactionUnlocksChannel.id]: { epoch: 1, unlocks: [] },
      },
    };
    const sliceA = selectBuildMenuSnapshot({
      previous: null,
      latest: snapA,
      receivedAt: 0,
      intervalMs: 0,
    });
    const sliceSame = selectBuildMenuSnapshot({
      previous: null,
      latest: snapA,
      receivedAt: 10,
      intervalMs: 10,
    });
    const sliceRestarted = selectBuildMenuSnapshot({
      previous: null,
      latest: snapB,
      receivedAt: 20,
      intervalMs: 10,
    });
    expect(sameBuildMenuSnapshot(sliceA, sliceSame)).toBe(true);
    expect(sameBuildMenuSnapshot(sliceA, sliceRestarted)).toBe(false);
  });
});
