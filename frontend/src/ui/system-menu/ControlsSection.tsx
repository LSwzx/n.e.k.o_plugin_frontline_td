// Controls & Keybindings settings section (ADR 0070):
// - Up to 3 chords per action (1 primary + 2 secondary) in strict 3-column grid
// - Rebindable WASD/Arrows/Q/E camera keys (single bare key)
// - Tactile physical keycaps, live search, collapsible squad 1-9 group
// - Conflict highlight + scroll + one-click atomic Swap + conflict-safe reset
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useKeybindingStore } from '../../client/keybinding-store';
import { useOverlayStore } from '../../client/overlay-store';
import type { PrimaryMode } from '../../input/intents';
import {
  actionById,
  chordForEvent,
  formatChord,
  isBindableCode,
  KEY_ACTIONS,
  MAX_CHORDS_PER_ACTION,
  MOUSE_GESTURE_ENTRIES,
  type KeybindingAction,
  type KeybindingOverrides,
} from '../../input/keymap';
import { IconChevronRight, IconClose, IconLock, IconPlus, IconSearch } from '../icons';
import { cx } from '../kit/index';
import styles from './ControlsSection.module.css';
import { FieldSegmented, SettingsHeader, type SegmentedOption } from './MenuControls';
import menuStyles from './SystemMenu.module.css';

type CategoryFilter = 'all' | 'global' | 'camera' | PrimaryMode;

interface CaptureTarget {
  readonly actionId: string;
  readonly slotIndex: number;
}

interface NoticeState {
  readonly message: string;
  readonly conflictActionId?: string | undefined;
  readonly conflictSlotIndex?: number | undefined;
  readonly swapOverrides?: KeybindingOverrides | undefined;
  readonly forceResetOverrides?: KeybindingOverrides | undefined;
}

const FALLBACK_ESC_CHORD = { code: 'Escape' } as const;

const CATEGORIES: readonly { readonly id: CategoryFilter; readonly labelKey: string }[] = [
  { id: 'all', labelKey: 'build.category.all' },
  { id: 'global', labelKey: 'keybindings.filter.global' },
  { id: 'camera', labelKey: 'keybindings.filter.camera' },
  { id: 'command', labelKey: 'hud.mode.command' },
  { id: 'build', labelKey: 'hud.mode.build' },
  { id: 'logistics', labelKey: 'hud.mode.logistics' },
];

const CATEGORY_ORDER: readonly KeybindingAction['category'][] = [
  'global',
  'camera',
  'command',
  'build',
  'logistics',
];

function categoryTitleKey(category: KeybindingAction['category']): string {
  if (category === 'global') {
    return 'keybindings.filter.global';
  }
  if (category === 'camera') {
    return 'keybindings.filter.camera';
  }
  return `hud.mode.${category}`;
}

function isSquadDigitAction(action: KeybindingAction): boolean {
  return (
    action.id.startsWith('command.squad_select.') || action.id.startsWith('command.squad_create.')
  );
}

function actionDisplayLabel(action: KeybindingAction, translate: (key: string) => string): string {
  if (isSquadDigitAction(action)) {
    const digit = action.id.split('.').pop() ?? '';
    return `${translate(action.descKey)} ${digit}`;
  }
  return translate(action.descKey);
}

export function ControlsSection() {
  const { t } = useTranslation();
  const overrides = useKeybindingStore((s) => s.overrides);
  const resolved = useKeybindingStore((s) => s.resolved);
  const [filter, setFilter] = useState<CategoryFilter>('all');
  const [search, setSearch] = useState('');
  const [squadsExpanded, setSquadsExpanded] = useState(() =>
    KEY_ACTIONS.some(
      (a) => isSquadDigitAction(a) && useKeybindingStore.getState().overrides[a.id] !== undefined,
    ),
  );
  const [capturing, setCapturing] = useState<CaptureTarget | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // Register Esc interceptor while capturing, confirming reset-all, or filtering by search
  // so Esc steps out of inner sub-states cleanly before leaving Settings.
  useEffect(() => {
    if (capturing === null && !confirmResetAll && search.length === 0) {
      return;
    }
    return useOverlayStore.getState().registerEscapeInterceptor(() => {
      if (capturing !== null) {
        setCapturing(null);
        return true;
      }
      if (confirmResetAll) {
        setConfirmResetAll(false);
        return true;
      }
      if (search.length > 0) {
        setSearch('');
        return true;
      }
      return false;
    });
  }, [capturing, confirmResetAll, search]);

  useEffect(() => {
    if (capturing === null) {
      return;
    }
    const captureSlotAttr = `[data-capture-slot="${capturing.actionId}:${capturing.slotIndex}"]`;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) {
        return;
      }
      if (event.code === 'Escape') {
        setCapturing(null);
        return;
      }
      if (!isBindableCode(event.code)) {
        return;
      }
      const chord = chordForEvent(event);
      const res = useKeybindingStore
        .getState()
        .bindSlot(capturing.actionId, capturing.slotIndex, chord);

      if (res.status === 'ok') {
        setCapturing(null);
        setNotice(null);
        return;
      }
      if (res.status === 'rejected') {
        const keyLabel = formatChord(chord);
        const msg =
          res.reason === 'held_requires_bare'
            ? t('keybindings.held_single_key', { key: keyLabel })
            : t('keybindings.reserved', { key: keyLabel });
        setNotice({ message: msg });
        return;
      }
      const other = actionById(res.conflict.actionId);
      if (other !== undefined && isSquadDigitAction(other)) {
        setSquadsExpanded(true);
      }
      const otherLabel =
        other === undefined
          ? res.conflict.actionId
          : actionDisplayLabel(other, (key) => t(key, { defaultValue: key }));
      setNotice({
        message: t('keybindings.conflict', {
          key: formatChord(chord),
          action: otherLabel,
        }),
        conflictActionId: res.conflict.actionId,
        conflictSlotIndex: res.conflict.slotIndex,
        swapOverrides: res.canSwap ? res.swapOverrides : undefined,
      });
    };
    const onBlur = (): void => {
      setCapturing(null);
    };
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Element && target.closest(captureSlotAttr) !== null) {
        return;
      }
      setCapturing(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [capturing, t]);

  useEffect(() => {
    const targetId = notice?.conflictActionId;
    if (targetId === undefined) {
      return;
    }
    rootRef.current
      ?.querySelector<HTMLElement>(`[data-keybinding-action="${targetId}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [notice?.conflictActionId]);

  const translateKey = (key: string): string => t(key, { defaultValue: key });
  const categoryItems: readonly SegmentedOption<CategoryFilter>[] = CATEGORIES.map((c) => ({
    value: c.id,
    label: translateKey(c.labelKey),
  }));

  const needle = search.trim().toLowerCase();
  const matchingActions = KEY_ACTIONS.filter((action) => {
    if (action.hiddenInSettings === true) {
      return false;
    }
    if (filter !== 'all' && action.category !== filter) {
      return false;
    }
    if (needle.length === 0) {
      return true;
    }
    const label = actionDisplayLabel(action, translateKey).toLowerCase();
    const chords = resolved.byAction.get(action.id) ?? action.chords;
    const keyHit = chords.some((c) => formatChord(c).toLowerCase().includes(needle));
    return label.includes(needle) || keyHit || action.id.toLowerCase().includes(needle);
  });

  const squadActions = matchingActions.filter(isSquadDigitAction);
  const collapseSquads =
    filter === 'all' && needle.length === 0 && squadActions.length > 0 && !squadsExpanded;

  const displayedActions = collapseSquads
    ? matchingActions.filter((a) => !isSquadDigitAction(a))
    : matchingActions;

  const groups: {
    readonly category: KeybindingAction['category'];
    readonly actions: KeybindingAction[];
  }[] = [];
  for (const cat of CATEGORY_ORDER) {
    const list = displayedActions.filter((a) => a.category === cat);
    if (list.length > 0) {
      groups.push({ category: cat, actions: list });
    }
  }

  return (
    <div ref={rootRef} className={styles['root']}>
      <SettingsHeader
        title={t('settings.controls.title')}
        actions={
          confirmResetAll ? (
            <div className={styles['noticeActions']}>
              <button
                type="button"
                className={styles['higBtnGhost']}
                onClick={() => {
                  setConfirmResetAll(false);
                }}
              >
                {t('menu.cancel')}
              </button>
              <button
                type="button"
                className={styles['higBtnDanger']}
                onClick={() => {
                  useKeybindingStore.getState().resetAll();
                  setConfirmResetAll(false);
                  setCapturing(null);
                  setNotice(null);
                }}
              >
                {t('keybindings.reset_all_confirm')}
              </button>
            </div>
          ) : (
            <button
              type="button"
              className={menuStyles['resetTextBtn']}
              onClick={() => {
                setConfirmResetAll(true);
              }}
            >
              {t('keybindings.reset_all')}
            </button>
          )
        }
      />

      <div className={styles['toolbar']}>
        <label className={styles['searchWrap']}>
          <IconSearch size={13} />
          <input
            type="search"
            value={search}
            placeholder={t('keybindings.search_placeholder')}
            aria-label={t('keybindings.search_placeholder')}
            className={styles['searchInput']}
            onFocus={() => {
              setCapturing(null);
            }}
            onChange={(e) => {
              setSearch(e.target.value);
            }}
          />
          {search.length > 0 && (
            <button
              type="button"
              className={styles['searchClear']}
              aria-label={t('keybindings.search_clear')}
              onClick={() => {
                setSearch('');
              }}
            >
              <IconClose size={10} />
            </button>
          )}
        </label>

        <FieldSegmented<CategoryFilter>
          ariaLabel={t('settings.controls.title')}
          value={filter}
          items={categoryItems}
          onChange={setFilter}
        />
      </div>

      <div className={styles['srOnly']} role="status" aria-live="polite" aria-atomic="true">
        {capturing !== null ? t('keybindings.press') : (notice?.message ?? '')}
      </div>

      {notice !== null && (
        <div className={styles['noticeBar']} role="alert">
          <span>{notice.message}</span>
          <div className={styles['noticeActions']}>
            {notice.swapOverrides !== undefined && (
              <button
                type="button"
                className={styles['swapBtn']}
                onClick={() => {
                  if (notice.swapOverrides !== undefined) {
                    useKeybindingStore.getState().commitOverrides(notice.swapOverrides);
                  }
                  setCapturing(null);
                  setNotice(null);
                }}
              >
                {t('keybindings.swap_btn')}
              </button>
            )}
            {notice.forceResetOverrides !== undefined && (
              <button
                type="button"
                className={styles['higBtnDanger']}
                onClick={() => {
                  if (notice.forceResetOverrides !== undefined) {
                    useKeybindingStore.getState().commitOverrides(notice.forceResetOverrides);
                  }
                  setNotice(null);
                }}
              >
                {t('keybindings.force_reset_btn')}
              </button>
            )}
          </div>
        </div>
      )}

      {groups.length > 0 && (
        <div className={styles['gridHead']} aria-hidden="true">
          <span>{t('keybindings.col_action')}</span>
          <span>{t('keybindings.col_slots')}</span>
          <span className={styles['gridHeadOps']}>{t('keybindings.col_ops')}</span>
        </div>
      )}

      {groups.length === 0 && !collapseSquads && (
        <div className={styles['emptyState']}>{t('keybindings.no_matches')}</div>
      )}

      {groups.map((group) => {
        const groupTitle = translateKey(categoryTitleKey(group.category));
        return (
          <section key={group.category} className={styles['group']}>
            <h3 className={styles['groupTitle']}>{groupTitle}</h3>
            <div className={styles['groupCard']}>
              {group.actions.map((action) => {
                const chords = resolved.byAction.get(action.id) ?? action.chords;
                const changed = overrides[action.id] !== undefined;
                const label = actionDisplayLabel(action, translateKey);
                const rowCapturing = capturing?.actionId === action.id;
                const rowConflict = notice?.conflictActionId === action.id;
                const locked = action.bindable === false;
                const escChord = chords[0] ?? FALLBACK_ESC_CHORD;
                const addCapturing =
                  capturing !== null &&
                  capturing.actionId === action.id &&
                  capturing.slotIndex === chords.length;

                return (
                  <div
                    key={action.id}
                    data-keybinding-action={action.id}
                    className={cx(
                      styles['row'],
                      rowCapturing && styles['rowCapturing'],
                      rowConflict && styles['rowConflict'],
                    )}
                  >
                    <div className={styles['labelWrap']}>
                      {changed && <span className={styles['dirtyDot']} aria-hidden="true" />}
                      <span className={styles['label']} title={label}>
                        {label}
                      </span>
                    </div>

                    <div className={styles['slotsGrid']}>
                      {locked ? (
                        <span className={styles['lockBadge']} title={t('keybindings.locked_hint')}>
                          <IconLock size={11} locked />
                          <span>{formatChord(escChord)}</span>
                        </span>
                      ) : (
                        <>
                          {chords.map((entry, idx) => {
                            const slotCapturing =
                              capturing !== null &&
                              capturing.actionId === action.id &&
                              capturing.slotIndex === idx;
                            const chordText = formatChord(entry);
                            const changeAria = `${t('keybindings.change_aria', { action: label })} (${idx + 1}: ${chordText})`;
                            const clearAria = `${t('keybindings.clear_slot_aria', { action: label })} (${idx + 1}: ${chordText})`;
                            return (
                              <span key={`${action.id}:${idx}`} className={styles['slotChip']}>
                                <button
                                  type="button"
                                  data-capture-slot={`${action.id}:${idx}`}
                                  className={cx(
                                    styles['slotBtn'],
                                    idx > 0 && styles['slotBtnAlt'],
                                    slotCapturing && styles['slotBtnCapturing'],
                                    rowConflict &&
                                      idx === (notice.conflictSlotIndex ?? 0) &&
                                      styles['slotBtnConflict'],
                                  )}
                                  aria-pressed={slotCapturing}
                                  aria-label={changeAria}
                                  title={slotCapturing ? t('keybindings.press') : chordText}
                                  onClick={() => {
                                    setCapturing(
                                      slotCapturing
                                        ? null
                                        : { actionId: action.id, slotIndex: idx },
                                    );
                                    setNotice(null);
                                  }}
                                >
                                  {slotCapturing ? t('keybindings.press') : chordText}
                                </button>
                                {chords.length > 1 && (
                                  <button
                                    type="button"
                                    className={styles['slotClear']}
                                    aria-label={clearAria}
                                    onClick={() => {
                                      useKeybindingStore.getState().clearSlot(action.id, idx);
                                      setCapturing(null);
                                      setNotice(null);
                                    }}
                                  >
                                    <IconClose size={9} />
                                  </button>
                                )}
                              </span>
                            );
                          })}
                          {chords.length < MAX_CHORDS_PER_ACTION && (
                            <button
                              type="button"
                              data-capture-slot={`${action.id}:${chords.length}`}
                              className={cx(
                                styles['addBtn'],
                                addCapturing && styles['addBtnCapturing'],
                              )}
                              aria-label={t('keybindings.add_slot_aria', { action: label })}
                              title={
                                addCapturing
                                  ? t('keybindings.press')
                                  : t('keybindings.add_slot_aria', { action: label })
                              }
                              onClick={() => {
                                setCapturing(
                                  addCapturing
                                    ? null
                                    : { actionId: action.id, slotIndex: chords.length },
                                );
                                setNotice(null);
                              }}
                            >
                              {addCapturing ? t('keybindings.press') : <IconPlus size={11} />}
                            </button>
                          )}
                        </>
                      )}
                    </div>

                    <div className={styles['resetCell']}>
                      {changed && (
                        <button
                          type="button"
                          className={styles['resetBtn']}
                          aria-label={t('keybindings.reset_action_aria', { action: label })}
                          onClick={() => {
                            const res = useKeybindingStore.getState().resetAction(action.id);
                            if (res.status === 'conflict') {
                              const blocker = actionById(res.conflict.actionId);
                              if (blocker !== undefined && isSquadDigitAction(blocker)) {
                                setSquadsExpanded(true);
                              }
                              setNotice({
                                message: t('keybindings.reset_conflict', {
                                  action:
                                    blocker === undefined
                                      ? res.conflict.actionId
                                      : actionDisplayLabel(blocker, translateKey),
                                }),
                                conflictActionId: res.conflict.actionId,
                                conflictSlotIndex: res.conflict.slotIndex,
                                forceResetOverrides: res.forceOverrides,
                              });
                            } else {
                              setNotice(null);
                            }
                          }}
                        >
                          {t('keybindings.reset')}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}

      {filter === 'all' && needle.length === 0 && squadActions.length > 0 && (
        <button
          type="button"
          className={styles['squadToggleBtn']}
          aria-expanded={!collapseSquads}
          onClick={() => {
            setSquadsExpanded((v) => !v);
          }}
        >
          <span className={styles['squadToggleTitle']}>
            <span
              className={cx(
                styles['squadChevron'],
                !collapseSquads && styles['squadChevronExpanded'],
              )}
              aria-hidden="true"
            >
              <IconChevronRight size={12} />
            </span>
            <span>{t('keybindings.squad_group_title')}</span>
          </span>
          <span className={styles['squadToggleMeta']}>
            <span>{t('keybindings.squad_group_count', { count: squadActions.length })}</span>
            <span>{t(collapseSquads ? 'keybindings.expand' : 'keybindings.collapse')}</span>
          </span>
        </button>
      )}

      <div className={styles['gestureCard']}>
        <h3 className={styles['groupTitle']}>{t('keybindings.mouse_gestures')}</h3>
        <div className={styles['groupCard']}>
          {MOUSE_GESTURE_ENTRIES.map((g) => {
            const gestureLabel = translateKey(g.descKey);
            return (
              <div key={`${g.groupKey}:${g.descKey}`} className={styles['gestureRow']}>
                <span className={styles['label']} title={gestureLabel}>
                  {gestureLabel}
                </span>
                <span className={styles['gestureKeycap']}>{g.keys}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
