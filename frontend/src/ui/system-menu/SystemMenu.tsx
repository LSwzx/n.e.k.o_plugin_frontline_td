// Universal System Pause Menu & Settings Workspace (ADR 0070):
// - D3 Frameless Editorial Pause (seamless dark left scrim + floating clean typography)
// - D1 Apple HIG Frosted Light Settings (unified left-anchored sheet, 0px nav-rail shift,
//   grouped pure-white cards, clear sunlit right battlefield; Controls expands right edge only)
// - Symmetric left-axis enter/exit motion driven by overlay store transitions
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { SettingsTabId } from '../../input/intents';
import { useActionPrimaryKey } from '../../client/keybinding-store';
import { formatClock } from '../../client/match-info';
import { useOverlayStore } from '../../client/overlay-store';
import { useRuntimeStore } from '../../client/runtime-store';
import { IconChevronLeft } from '../icons';
import { cx } from '../kit/index';
import { SETTINGS_SECTIONS } from './sections';
import styles from './SystemMenu.module.css';

export interface SystemMenuProps {
  readonly onRestart: () => void;
  readonly mapName?: string | undefined;
  readonly pauseDraftCount?: number | undefined;
}

type OverlayView = 'pause' | 'settings';
type MotionDir = 'open' | 'forward' | 'back';

interface LeavingLayer {
  readonly view: OverlayView;
  readonly tab: SettingsTabId;
  readonly willResumeOnClose: boolean;
  readonly tick: number;
}

const HUB_ITEMS = ['resume', 'settings', 'restart'] as const;
const EXIT_DURATION_MS = 185;
const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.closest('[inert], [hidden]') === null && el.tabIndex >= 0,
  );
}

function toOverlayView(id: string | undefined): OverlayView | null {
  return id === 'pause' || id === 'settings' ? id : null;
}

function buildTelemetry(mapName: string | undefined, tick: number): string {
  const clock = formatClock(Math.max(0, tick));
  if (mapName !== undefined && mapName.length > 0) {
    return `${mapName.toUpperCase()}  ·  ${clock}`;
  }
  return clock;
}

function PauseHubCard({
  onRestart,
  mapName,
  pauseDraftCount = 0,
  dir,
  isLeaving,
  frozenWillResume,
  frozenTick,
}: SystemMenuProps & {
  readonly dir: MotionDir;
  readonly isLeaving: boolean;
  readonly frozenWillResume?: boolean | undefined;
  readonly frozenTick?: number | undefined;
}) {
  const { t } = useTranslation();
  const liveWillResume = useOverlayStore((s) => s.willResumeOnClose);
  const escKey = useActionPrimaryKey('global.escape');
  const liveTick = useRuntimeStore((s) => s.stats?.tick ?? 0);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const cardRef = useRef<HTMLElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([null, null, null]);
  const cancelConfirmRef = useRef<HTMLButtonElement>(null);
  const wasConfirmRef = useRef(false);

  const willResumeOnClose = frozenWillResume ?? liveWillResume;
  const tick = frozenTick ?? liveTick;

  useEffect(() => {
    if (isLeaving) {
      return;
    }
    itemRefs.current[0]?.focus();
  }, [isLeaving]);

  useEffect(() => {
    if (isLeaving) {
      return;
    }
    if (confirmRestart) {
      wasConfirmRef.current = true;
      cancelConfirmRef.current?.focus();
    } else if (wasConfirmRef.current) {
      wasConfirmRef.current = false;
      itemRefs.current[2]?.focus();
    }
  }, [confirmRestart, isLeaving]);

  useEffect(() => {
    if (!confirmRestart || isLeaving) {
      return;
    }
    return useOverlayStore.getState().registerEscapeInterceptor(() => {
      setConfirmRestart(false);
      return true;
    });
  }, [confirmRestart, isLeaving]);

  useEffect(() => {
    if (confirmRestart || isLeaving) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) {
        return;
      }
      if (event.code === 'ArrowDown') {
        event.preventDefault();
        const next = (focusedIndex + 1) % HUB_ITEMS.length;
        setFocusedIndex(next);
        itemRefs.current[next]?.focus();
      } else if (event.code === 'ArrowUp') {
        event.preventDefault();
        const next = (focusedIndex - 1 + HUB_ITEMS.length) % HUB_ITEMS.length;
        setFocusedIndex(next);
        itemRefs.current[next]?.focus();
      } else if (event.code === 'Enter') {
        const target = event.target;
        if (target instanceof HTMLButtonElement && cardRef.current?.contains(target) === true) {
          return;
        }
        event.preventDefault();
        itemRefs.current[focusedIndex]?.click();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [confirmRestart, focusedIndex, isLeaving]);

  const tacticalPaused = !willResumeOnClose;
  const telemetry = buildTelemetry(mapName, tick);
  const showStatusLine = tacticalPaused || pauseDraftCount > 0;
  const motionClass = isLeaving
    ? styles['pauseExit']
    : dir === 'back'
      ? styles['pauseEnterBack']
      : styles['pauseEnterOpen'];

  return (
    <aside ref={cardRef} className={cx(styles['pauseFloat'], motionClass)}>
      {showStatusLine && (
        <div className={styles['statusLine']}>
          {tacticalPaused && <span>{t('menu.status_tactical_pause')}</span>}
          {pauseDraftCount > 0 && (
            <span className={styles['draftPill']}>
              {t('menu.pending_drafts', { count: pauseDraftCount })}
            </span>
          )}
        </div>
      )}

      <div className={styles['hubTelemetry']}>{telemetry}</div>
      <h1 className={styles['hubTitle']}>{t('menu.paused_title')}</h1>

      <div className={styles['hubActions']}>
        <button
          ref={(el) => {
            itemRefs.current[0] = el;
          }}
          type="button"
          className={cx(
            styles['hubPrimaryBtn'],
            focusedIndex === 0 && styles['hubPrimaryBtnActive'],
          )}
          onFocus={() => {
            setFocusedIndex(0);
          }}
          onMouseEnter={() => {
            setFocusedIndex(0);
          }}
          onClick={() => {
            useOverlayStore.getState().closeAll();
          }}
        >
          <span>{t(willResumeOnClose ? 'menu.resume' : 'menu.return_tactical_pause')}</span>
          <span className={styles['escPill']}>{escKey}</span>
        </button>

        <button
          ref={(el) => {
            itemRefs.current[1] = el;
          }}
          type="button"
          className={cx(styles['hubRowBtn'], focusedIndex === 1 && styles['hubRowBtnActive'])}
          onFocus={() => {
            setFocusedIndex(1);
          }}
          onMouseEnter={() => {
            setFocusedIndex(1);
          }}
          onClick={() => {
            useOverlayStore.getState().openSettings();
          }}
        >
          <span>{t('menu.settings')}</span>
        </button>

        {confirmRestart ? (
          <div className={styles['confirmBox']} role="alert">
            <p className={styles['confirmText']}>{t('menu.restart_confirm_hint')}</p>
            <div className={styles['confirmRow']}>
              <button
                ref={cancelConfirmRef}
                type="button"
                className={styles['pauseConfirmCancel']}
                onClick={() => {
                  setConfirmRestart(false);
                }}
              >
                {t('menu.cancel')}
              </button>
              <button
                type="button"
                className={styles['pauseConfirmDanger']}
                onClick={() => {
                  setConfirmRestart(false);
                  onRestart();
                }}
              >
                {t('menu.restart_confirm_btn')}
              </button>
            </div>
          </div>
        ) : (
          <button
            ref={(el) => {
              itemRefs.current[2] = el;
            }}
            type="button"
            className={cx(
              styles['hubRowBtn'],
              styles['hubRowDanger'],
              focusedIndex === 2 && styles['hubRowBtnActive'],
              focusedIndex === 2 && styles['hubRowDangerActive'],
            )}
            onFocus={() => {
              setFocusedIndex(2);
            }}
            onMouseEnter={() => {
              setFocusedIndex(2);
            }}
            onClick={() => {
              setConfirmRestart(true);
            }}
          >
            <span>{t('menu.restart')}</span>
          </button>
        )}
      </div>
    </aside>
  );
}

function SettingsWorkspace({
  tab,
  isLeaving,
}: {
  readonly tab: SettingsTabId;
  readonly isLeaving: boolean;
}) {
  const { t } = useTranslation();
  const escKey = useActionPrimaryKey('global.escape');
  const isWide = tab === 'controls';
  const section = SETTINGS_SECTIONS.find((entry) => entry.id === tab) ?? SETTINGS_SECTIONS[0];
  const tabRefs = useRef<Partial<Record<SettingsTabId, HTMLButtonElement | null>>>({});

  useEffect(() => {
    if (isLeaving) {
      return;
    }
    tabRefs.current[useOverlayStore.getState().activeTab]?.focus();
  }, [isLeaving]);

  const handleTabListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const currentIndex = SETTINGS_SECTIONS.findIndex((entry) => entry.id === section?.id);
    if (currentIndex < 0) {
      return;
    }
    let nextIndex: number | null = null;
    if (event.key === 'ArrowDown') {
      nextIndex = (currentIndex + 1) % SETTINGS_SECTIONS.length;
    } else if (event.key === 'ArrowUp') {
      nextIndex = (currentIndex - 1 + SETTINGS_SECTIONS.length) % SETTINGS_SECTIONS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = SETTINGS_SECTIONS.length - 1;
    }
    if (nextIndex === null) {
      return;
    }
    const target = SETTINGS_SECTIONS[nextIndex];
    if (target === undefined) {
      return;
    }
    event.preventDefault();
    useOverlayStore.getState().setSettingsTab(target.id);
    tabRefs.current[target.id]?.focus();
  };

  return (
    <div
      className={cx(
        styles['settingsFrame'],
        isWide && styles['settingsFrameWide'],
        isLeaving ? styles['settingsExit'] : styles['settingsEnter'],
      )}
    >
      <aside className={styles['navRail']} data-settings-nav={isLeaving ? undefined : 'true'}>
        <button
          type="button"
          className={styles['backBtn']}
          onClick={() => {
            useOverlayStore.getState().popDismissible();
          }}
        >
          <span className={styles['backLabel']}>
            <IconChevronLeft size={12} />
            <span>{t('settings.back_to_pause')}</span>
          </span>
          <span className={styles['railEscPill']}>{escKey}</span>
        </button>

        <div className={styles['navCaption']}>{t('settings.title')}</div>

        <div
          className={styles['navList']}
          role="tablist"
          aria-orientation="vertical"
          aria-label={t('settings.title')}
          onKeyDown={handleTabListKeyDown}
        >
          {SETTINGS_SECTIONS.map((entry) => {
            const selected = entry.id === section?.id;
            return (
              <button
                key={entry.id}
                ref={(el) => {
                  tabRefs.current[entry.id] = el;
                }}
                id={isLeaving ? undefined : `settings-tab-${entry.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={isLeaving ? undefined : 'settings-tabpanel'}
                className={cx(styles['navItem'], selected && styles['navItemActive'])}
                onClick={() => {
                  useOverlayStore.getState().setSettingsTab(entry.id);
                }}
              >
                <span>{t(entry.labelKey, { defaultValue: entry.labelKey })}</span>
              </button>
            );
          })}
        </div>
      </aside>

      <main className={styles['workspaceMain']}>
        <div
          id={isLeaving ? undefined : 'settings-tabpanel'}
          className={styles['contentScroll']}
          role="tabpanel"
          aria-labelledby={
            isLeaving || section === undefined ? undefined : `settings-tab-${section.id}`
          }
        >
          {section !== undefined && <section.Component />}
        </div>
      </main>
    </div>
  );
}

export function SystemMenu(props: SystemMenuProps) {
  const { t } = useTranslation();
  const stack = useOverlayStore((s) => s.stack);
  const activeTab = useOverlayStore((s) => s.activeTab);
  const activeView = toOverlayView(stack[stack.length - 1]?.id);
  const isOpen = activeView !== null;

  const [dir, setDir] = useState<MotionDir>('open');
  const [leaving, setLeaving] = useState<LeavingLayer | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    let timer: number | undefined;
    const unsub = useOverlayStore.subscribe((next, prev) => {
      const nextView = toOverlayView(next.stack[next.stack.length - 1]?.id);
      const prevView = toOverlayView(prev.stack[prev.stack.length - 1]?.id);
      if (nextView === prevView) {
        return;
      }

      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }

      const reduced =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      if (prevView === null && nextView !== null) {
        if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
          previousFocusRef.current = document.activeElement;
        }
        setLeaving(null);
        setDir('open');
        return;
      }

      if (prevView === 'pause' && nextView === 'settings') {
        setDir('forward');
      } else if (prevView === 'settings' && nextView === 'pause') {
        setDir('back');
      }

      if (reduced || prevView === null) {
        setLeaving(null);
        return;
      }

      setLeaving({
        view: prevView,
        tab: prev.activeTab,
        willResumeOnClose: prev.willResumeOnClose,
        tick: useRuntimeStore.getState().stats?.tick ?? 0,
      });
      timer = window.setTimeout(() => {
        setLeaving(null);
        timer = undefined;
      }, EXIT_DURATION_MS);
    });

    return () => {
      unsub();
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
    };
  }, []);

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      wasOpenRef.current = true;
      if (
        previousFocusRef.current === null &&
        typeof document !== 'undefined' &&
        document.activeElement instanceof HTMLElement
      ) {
        previousFocusRef.current = document.activeElement;
      }
    } else if (!isOpen && wasOpenRef.current) {
      wasOpenRef.current = false;
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev !== null && prev.isConnected) {
        prev.focus();
      }
    }
  }, [isOpen]);

  useEffect(() => {
    if (activeView === null) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab' || event.defaultPrevented) {
        return;
      }
      const container = dialogRef.current;
      if (container === null) {
        return;
      }
      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (first === undefined || last === undefined) {
        return;
      }
      const active = document.activeElement;
      const inside = active instanceof HTMLElement && container.contains(active);
      if (event.shiftKey) {
        if (!inside || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!inside || active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [activeView]);

  if (activeView === null && leaving === null) {
    return null;
  }

  const isClosingAll = activeView === null;

  return (
    <div
      ref={dialogRef}
      className={cx(styles['backdrop'], isClosingAll && styles['backdropExiting'])}
      role="dialog"
      aria-modal="true"
      aria-label={t(activeView === 'settings' ? 'settings.title' : 'menu.paused_title')}
      data-system-overlay={activeView ?? undefined}
      onClick={(e) => {
        if (!isClosingAll && e.target === e.currentTarget) {
          useOverlayStore.getState().consumeEscape();
        }
      }}
    >
      <div
        className={cx(styles['scrimPause'], activeView === 'pause' && styles['scrimVisible'])}
        aria-hidden="true"
      />
      <div
        className={cx(styles['scrimSettings'], activeView === 'settings' && styles['scrimVisible'])}
        aria-hidden="true"
      />

      {leaving !== null && (
        <div className={styles['leavingLayer']} aria-hidden="true" inert>
          {leaving.view === 'settings' ? (
            <SettingsWorkspace tab={leaving.tab} isLeaving />
          ) : (
            <PauseHubCard
              {...props}
              dir="open"
              isLeaving
              frozenWillResume={leaving.willResumeOnClose}
              frozenTick={leaving.tick}
            />
          )}
        </div>
      )}

      {activeView === 'settings' && <SettingsWorkspace tab={activeTab} isLeaving={false} />}
      {activeView === 'pause' && <PauseHubCard {...props} dir={dir} isLeaving={false} />}
    </div>
  );
}
