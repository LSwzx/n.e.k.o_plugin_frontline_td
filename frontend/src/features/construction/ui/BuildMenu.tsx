// Build menu (ADR 0048 / ADR 0049, bottomCenter): shown only in build
// primary mode (F2). Filters buildable structures by category and
// provides the [C] Demolish tool toggle inside a flow TacticalPanel.
import { useEffect, useMemo, useState, type FunctionComponent } from 'react';
import { useTranslation } from 'react-i18next';
import { useIntentRouter, type IntentDispatch } from '../../../client/intent';
import { useInteractionStore, type SecondaryTool } from '../../../client/interaction-store';
import { localName, type ContentDb } from '../../../content/index';
import { TICKS_PER_SECOND } from '../../../core/index';
import type { HudPanelProps } from '../../../ui/hud-panels';
import { ActionButton, SegmentedTabs, TacticalPanel, cx } from '../../../ui/kit/index';
import { BUILD_CATEGORIES, type BuildCategory } from '../content';
import styles from './BuildMenu.module.css';

export type ThumbnailRenderer = (db: ContentDb) => ReadonlyMap<string, string>;

type CategoryFilter = 'all' | BuildCategory;

function formatBuildSeconds(ticks: number): string {
  const sec = ticks / TICKS_PER_SECOND;
  return Number.isInteger(sec) ? String(sec) : sec.toFixed(1);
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
}

export function BuildMenuView({
  db,
  category,
  onCategoryChange,
  tool,
  thumbs,
  dispatch,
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

  const buildables = db.structures.list.filter(
    (s) => s.build !== undefined && (category === 'all' || s.build.category === category),
  );
  const demolishing = tool.kind === 'demolish';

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
        <ActionButton
          size="sm"
          kbd="C"
          variant={demolishing ? 'danger' : 'default'}
          aria-pressed={demolishing}
          title={t('build.demolish_hint')}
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
          const cost = build.cost
            .map((c) => {
              const cargoId = db.cargos.byIndex(c.cargo)?.id ?? String(c.cargo);
              const cargoKey = localName(cargoId);
              return `${Math.floor(c.milli / 1000)} ${t(`cargo.${cargoKey}`, { defaultValue: cargoKey })}`;
            })
            .join(' · ');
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
                <span className={styles['time']}>
                  {t('build.time_sec', { s: formatBuildSeconds(build.timeTicks) })}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </TacticalPanel>
  );
}

export function createBuildMenuPanel(
  renderThumbnails?: ThumbnailRenderer,
): FunctionComponent<HudPanelProps> {
  return function BuildMenu({ ctx }: HudPanelProps) {
    const { db } = ctx;
    const router = useIntentRouter();
    const mode = useInteractionStore((s) => s.mode);
    const tool = useInteractionStore((s) => s.tool);
    const [category, setCategory] = useState<CategoryFilter>('all');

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

    return (
      <BuildMenuView
        db={db}
        category={category}
        onCategoryChange={setCategory}
        tool={tool}
        thumbs={thumbs}
        dispatch={router.dispatch}
      />
    );
  };
}
