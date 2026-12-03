// Build menu (ADR 0048 / ADR 0049, bottomCenter): shown only in build
// primary mode (F2). Filters buildable structures by category and
// provides the [C] Demolish tool toggle inside a flow TacticalPanel.
import { useEffect, useMemo, useState, type FunctionComponent } from 'react';
import { useTranslation } from 'react-i18next';
import { useIntentRouter, type IntentDispatch } from '../../../client/intent';
import { useInteractionStore, type SecondaryTool } from '../../../client/interaction-store';
import { primaryKeyForAction, useKeybindingStore } from '../../../client/keybinding-store';
import { useRuntimeStore } from '../../../client/runtime-store';
import type { SnapshotPair } from '../../../client/sim-client';
import { useSnapshotValue } from '../../../client/use-snapshot';
import { formatActionKeys } from '../../../input/keymap';
import { usePausePlanStore } from './pause-plan';
import { localName, type ContentDb } from '../../../content/index';
import {
  FactionModifiersChannel,
  FactionUnlocksChannel,
  MILLI,
  TICKS_PER_SECOND,
  floorDiv,
  isContentUnlocked,
  readChannel,
  snapshotFactionStat,
  type FactionModifiersSnapshot,
  type FactionUnlocksSnapshot,
  type Snapshot,
} from '../../../core/index';
import type { HudPanelProps } from '../../../ui/hud-panels';
import { ActionButton, SegmentedTabs, TacticalPanel, cx } from '../../../ui/kit/index';
import { BUILD_CATEGORIES, type BuildCategory } from '../content';
import {
  BuildCost,
  BuildSpeed,
  STATE_BLUEPRINT,
  STRUCT_FLAG_REBUILD,
  StructuresChannel,
} from '../protocol';
import styles from './BuildMenu.module.css';

export type ThumbnailRenderer = (db: ContentDb) => ReadonlyMap<string, string>;

type CategoryFilter = 'all' | BuildCategory;

interface BuildMenuSnapshotSlice {
  readonly snapshot: Snapshot | null;
  readonly observer: number;
  readonly modifiers: FactionModifiersSnapshot | null;
  readonly unlocks: FactionUnlocksSnapshot | null;
  readonly modifiersEpoch: number;
  readonly unlocksEpoch: number;
  readonly rebuildCount: number;
}

export function selectBuildMenuSnapshot(pair: SnapshotPair): BuildMenuSnapshotSlice {
  const snapshot = pair.latest;
  if (snapshot === null) {
    return {
      snapshot: null,
      observer: 0,
      modifiers: null,
      unlocks: null,
      modifiersEpoch: 0,
      unlocksEpoch: 0,
      rebuildCount: 0,
    };
  }
  const modifiers = readChannel(snapshot, FactionModifiersChannel);
  const unlocks = readChannel(snapshot, FactionUnlocksChannel);
  const structures = readChannel(snapshot, StructuresChannel);
  let rebuildCount = 0;
  if (structures !== null) {
    for (let i = 0; i < structures.handles.length; i++) {
      if (
        (structures.faction[i] ?? 0) === snapshot.observer &&
        (structures.state[i] ?? 0) === STATE_BLUEPRINT &&
        ((structures.flags?.[i] ?? 0) & STRUCT_FLAG_REBUILD) !== 0
      ) {
        rebuildCount += 1;
      }
    }
  }
  return {
    snapshot,
    observer: snapshot.observer,
    modifiers,
    unlocks,
    modifiersEpoch: modifiers?.epoch ?? 0,
    unlocksEpoch: unlocks?.epoch ?? 0,
    rebuildCount,
  };
}

export function sameBuildMenuSnapshot(
  a: BuildMenuSnapshotSlice,
  b: BuildMenuSnapshotSlice,
): boolean {
  return (
    a.observer === b.observer &&
    a.modifiers === b.modifiers &&
    a.unlocks === b.unlocks &&
    a.modifiersEpoch === b.modifiersEpoch &&
    a.unlocksEpoch === b.unlocksEpoch &&
    a.rebuildCount === b.rebuildCount &&
    (a.snapshot === null) === (b.snapshot === null)
  );
}

function formatBuildSeconds(ticks: number): string {
  const sec = ticks / TICKS_PER_SECOND;
  return Number.isInteger(sec) ? String(sec) : sec.toFixed(1);
}

function formatCargoUnits(milli: number): string {
  return milli % MILLI === 0 ? String(milli / MILLI) : String(Number((milli / MILLI).toFixed(2)));
}

// Defers thumbnail offscreen rendering to a macrotask so entering build
// mode paints immediately, and cancels cleanly if the panel leaves build
// mode or unmounts before the timer fires.
export function scheduleBuildMenuThumbnails(
  renderThumbnails: ThumbnailRenderer,
  db: ContentDb,
  onReady: (rendered: ReadonlyMap<string, string>) => void,
): () => void {
  let alive = true;
  const id = setTimeout(() => {
    const rendered = renderThumbnails(db);
    if (alive) {
      onReady(rendered);
    }
  }, 0);
  return () => {
    alive = false;
    clearTimeout(id);
  };
}

export interface BuildMenuViewProps {
  readonly db: ContentDb;
  readonly category: CategoryFilter;
  readonly onCategoryChange: (next: CategoryFilter) => void;
  readonly tool: SecondaryTool;
  readonly thumbs: ReadonlyMap<string, string> | null;
  readonly dispatch: IntentDispatch;
  readonly snapshot?: Snapshot | null;
}

export function BuildMenuView({
  db,
  category,
  onCategoryChange,
  tool,
  thumbs,
  dispatch,
  snapshot = null,
}: BuildMenuViewProps) {
  const { t } = useTranslation();

  const categoryTabs = useMemo(
    (): { value: CategoryFilter; label: string }[] => [
      { value: 'all', label: t('build.category.all') },
      ...BUILD_CATEGORIES.map((c) => ({
        value: c,
        label: t(`build.category.${c}`),
      })),
    ],
    [t],
  );

  const paused = useRuntimeStore((s) => s.stats?.paused === true);
  const resolvedBindings = useKeybindingStore((s) => s.resolved);
  const demolishKey = primaryKeyForAction(resolvedBindings, 'build.demolish');
  const demolishKeys = formatActionKeys(resolvedBindings, 'build.demolish');
  const demolishHint = t('build.demolish_hint').replace('(C / Del)', `(${demolishKeys})`);
  const pauseCancels = usePausePlanStore((s) => s.cancels);
  const pauseActivates = usePausePlanStore((s) => s.activates);
  const observer = snapshot?.observer ?? 0;
  const buildables = db.structures.list.filter(
    (s) =>
      s.build !== undefined &&
      isContentUnlocked(snapshot, s.requiresUnlock) &&
      (category === 'all' || s.build.category === category),
  );
  const demolishing = tool.kind === 'demolish';
  let rebuildCount = 0;
  const structures = readChannel(snapshot, StructuresChannel);
  if (structures !== null) {
    const skip = paused ? new Set([...pauseCancels, ...pauseActivates]) : null;
    for (let i = 0; i < structures.handles.length; i++) {
      const h = structures.handles[i] ?? 0;
      if (
        (structures.faction[i] ?? 0) === observer &&
        (structures.state[i] ?? 0) === STATE_BLUEPRINT &&
        ((structures.flags?.[i] ?? 0) & STRUCT_FLAG_REBUILD) !== 0 &&
        (skip === null || !skip.has(h))
      ) {
        rebuildCount += 1;
      }
    }
  }

  return (
    <TacticalPanel tone="mode" variant="frameless" compact className={styles['panel']}>
      <div className={styles['toolbar']}>
        <SegmentedTabs<CategoryFilter>
          size="sm"
          items={categoryTabs}
          value={category}
          onChange={onCategoryChange}
          ariaLabel={t('hud.mode.build')}
        />
        {rebuildCount > 0 && (
          <ActionButton
            size="sm"
            variant="primary"
            onClick={() => {
              dispatch({ kind: 'build.rebuild_all' });
            }}
          >
            {t('build.rebuild_all', { count: rebuildCount })}
          </ActionButton>
        )}
        <ActionButton
          size="sm"
          kbd={demolishKey}
          variant={demolishing ? 'danger' : 'default'}
          aria-pressed={demolishing}
          title={demolishHint}
          onClick={() => {
            dispatch({ kind: 'demolish.press' });
          }}
        >
          {t('build.demolish_btn')}
        </ActionButton>
      </div>
      <div className={styles['grid']}>
        {buildables.map((kind) => {
          const name = localName(kind.id);
          const build = kind.build;
          if (build === undefined) {
            return null;
          }
          const costBp = snapshotFactionStat(snapshot, observer, BuildCost, 10000, kind.tags);
          const cost = build.cost
            .map((c) => {
              const cargoId = db.cargos.byIndex(c.cargo)?.id ?? String(c.cargo);
              const cargoKey = localName(cargoId);
              const scaledMilli = floorDiv(c.milli * costBp, 10000);
              return `${formatCargoUnits(scaledMilli)} ${t(`cargo.${cargoKey}`, { defaultValue: cargoKey })}`;
            })
            .join(' · ');
          const speedMilli = snapshotFactionStat(snapshot, observer, BuildSpeed, MILLI, kind.tags);
          const timeText =
            speedMilli <= 0
              ? '—'
              : t('build.time_sec', {
                  s: formatBuildSeconds(
                    Math.max(1, Math.ceil((build.timeTicks * MILLI) / speedMilli)),
                  ),
                });
          const selected = tool.kind === 'place' && tool.structureKindId === kind.id;
          return (
            <button
              key={kind.id}
              type="button"
              title={cost}
              aria-pressed={selected}
              onClick={() => {
                dispatch(
                  selected ? { kind: 'tool.exit' } : { kind: 'build.select', kindId: kind.id },
                );
              }}
              className={cx(styles['card'], selected && styles['cardActive'])}
            >
              {thumbs?.get(kind.id) !== undefined && (
                <img className={styles['thumb']} src={thumbs.get(kind.id)} alt="" />
              )}
              <div className={styles['cardHeader']}>
                <span className={styles['name']}>
                  {t(`structure.${name}`, { defaultValue: name })}
                </span>
                <span className={styles['footprint']}>
                  {t('build.footprint', { w: kind.footprint.w, h: kind.footprint.h })}
                </span>
              </div>
              <div className={styles['meta']}>
                <span className={styles['cost']}>{cost}</span>
                <span className={styles['time']}>{timeText}</span>
              </div>
            </button>
          );
        })}
      </div>
    </TacticalPanel>
  );
}

function BuildMenuConnected({
  ctx,
  thumbs,
}: {
  readonly ctx: HudPanelProps['ctx'];
  readonly thumbs: ReadonlyMap<string, string> | null;
}) {
  const { db, client } = ctx;
  const router = useIntentRouter();
  const tool = useInteractionStore((s) => s.tool);
  const [category, setCategory] = useState<CategoryFilter>('all');
  const { snapshot } = useSnapshotValue(
    client,
    selectBuildMenuSnapshot,
    sameBuildMenuSnapshot,
    100,
  );

  return (
    <BuildMenuView
      db={db}
      category={category}
      onCategoryChange={setCategory}
      tool={tool}
      thumbs={thumbs}
      dispatch={router.dispatch}
      snapshot={snapshot}
    />
  );
}

export function createBuildMenuPanel(
  renderThumbnails?: ThumbnailRenderer,
): FunctionComponent<HudPanelProps> {
  return function BuildMenu({ ctx }: HudPanelProps) {
    const { db } = ctx;
    const mode = useInteractionStore((s) => s.mode);

    // Structure thumbnails render lazily on first entry into build mode
    // via the injected renderer (wired in app/hud-panels.tsx); ui/ never
    // imports render/ or three.
    const [thumbsState, setThumbsState] = useState<{
      db: ContentDb;
      map: ReadonlyMap<string, string>;
    } | null>(null);
    const thumbs = thumbsState?.db === db ? thumbsState.map : null;

    useEffect(() => {
      if (mode !== 'build' || renderThumbnails === undefined || thumbs !== null) {
        return;
      }
      return scheduleBuildMenuThumbnails(renderThumbnails, db, (rendered) => {
        setThumbsState({ db, map: rendered });
      });
    }, [mode, db, thumbs]);

    if (mode !== 'build') {
      return null;
    }

    return <BuildMenuConnected ctx={ctx} thumbs={thumbs} />;
  };
}
