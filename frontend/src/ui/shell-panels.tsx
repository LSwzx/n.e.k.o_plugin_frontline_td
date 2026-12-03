// Shell HUD panels (ADR 0062 step 2): shell-owned panels split into
// small components declared as HudPanelDefs; feature panels live under
// features/*/ui. In-slot `order` values reproduce the pre-registry DOM
// order exactly.
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useInteractionStore, type PrimaryMode } from '../client/interaction-store';
import { useIntentRouter } from '../client/intent';
import {
  primaryKeyForAction,
  useActionPrimaryKey,
  useKeybindingStore,
} from '../client/keybinding-store';
import { useRuntimeStore } from '../client/runtime-store';
import { useSelectionStore } from '../client/selection-store';
import type { SimClient } from '../client/sim-client';
import { subscribeSnapshotClock } from '../client/use-snapshot';
import { localName } from '../content/index';
import { COMMAND_REJECTED } from '../core/index';
import { formatActionKeys } from '../input/keymap';
import { GaugePill } from './GaugePill';
import styles from './HudShell.module.css';
import type { HudPanelDef, HudPanelProps } from './hud-panels';
import { KeyGuideRail } from './KeyGuideRail';
import { RightRail } from './RightRail';
import { ActionButton, SegmentedTabs, TacticalPanel, ToastStack } from './kit/index';
import { useToastStore } from './toast-store';

const PRIMARY_MODES: readonly { mode: PrimaryMode; actionId: string }[] = [
  { mode: 'command', actionId: 'global.mode_command' },
  { mode: 'build', actionId: 'global.mode_build' },
  { mode: 'logistics', actionId: 'global.mode_logistics' },
];

function ModeTabs() {
  const { t } = useTranslation();
  const router = useIntentRouter();
  const primaryMode = useInteractionStore((s) => s.mode);
  const kCmd = useActionPrimaryKey('global.mode_command');
  const kBld = useActionPrimaryKey('global.mode_build');
  const kLog = useActionPrimaryKey('global.mode_logistics');
  const keyLabels = { command: kCmd, build: kBld, logistics: kLog } as const;
  return (
    <TacticalPanel tone="mode" variant="frameless" compact>
      <SegmentedTabs
        size="sm"
        ariaLabel={t('hud.mode_switcher')}
        value={primaryMode}
        items={PRIMARY_MODES.map(({ mode }) => ({
          value: mode,
          label: t(`hud.mode.${mode}`),
          kbd: keyLabels[mode],
        }))}
        onChange={(mode) => {
          router.dispatch({ kind: 'mode.select', mode });
        }}
      />
    </TacticalPanel>
  );
}

// Subscribes to the coalesced 100 ms snapshot clock and resets its cursor
// whenever client.restart() clears latest to null, forwarding each
// COMMAND_REJECTED event's reason to onRejected.
export function installRejectedToastDrain(
  client: SimClient,
  onRejected: (reason: string) => void,
): () => void {
  let cursor = 0;
  const unsubRestart = client.subscribe(() => {
    if (client.snapshots().latest === null) {
      cursor = 0;
    }
  });
  const drain = (): void => {
    const first = client.eventsSince(cursor);
    const delivered = first.cursor < cursor ? client.eventsSince(0) : first;
    cursor = delivered.cursor;
    for (const event of delivered.events) {
      if (event.type === COMMAND_REJECTED.type) {
        const reason = (event.payload as { reason?: string }).reason ?? 'unknown';
        onRejected(reason);
      }
    }
  };
  drain();
  const unsubClock = subscribeSnapshotClock(client, 100, drain);
  return () => {
    unsubClock();
    unsubRestart();
  };
}

// Polls the client event log on the coalesced 100 ms snapshot clock and
// turns COMMAND_REJECTED events into danger toasts.
function ToastsPanel({ ctx }: HudPanelProps) {
  const { t } = useTranslation();
  const router = useIntentRouter();
  const workerError = useRuntimeStore((s) => s.error);
  const items = useToastStore((s) => s.items);

  useEffect(() => {
    return installRejectedToastDrain(ctx.client, (reason) => {
      useToastStore.getState().push(
        'danger',
        t('hud.rejected', {
          reason: t(`reason.${reason}`, { defaultValue: t('hud.reject_reason.other') }),
        }),
      );
    });
  }, [ctx.client, t]);

  return (
    <ToastStack
      workerError={workerError}
      errorPrefix={t('dev.error')}
      items={items}
      restartLabel={t('end.restart')}
      onRestart={() => {
        router.dispatch({ kind: 'runtime.restart' });
      }}
    />
  );
}

function GaugePanel() {
  return <GaugePill />;
}

// Demolish confirmation (danger) or the active secondary-tool banner
// (mode): mutually exclusive, matching the pre-registry JSX.
function ToolBannerPanel() {
  const { t } = useTranslation();
  const router = useIntentRouter();
  const tool = useInteractionStore((s) => s.tool);
  const demolishConfirm = useInteractionStore((s) => s.demolishConfirm);
  const resolvedBindings = useKeybindingStore((s) => s.resolved);
  const escKey = primaryKeyForAction(resolvedBindings, 'global.escape');
  const roadConfirmKeys = formatActionKeys(resolvedBindings, 'logistics.road_confirm');
  const demolishKeys = formatActionKeys(resolvedBindings, 'build.demolish');

  const toolBannerText = (() => {
    switch (tool.kind) {
      case 'place': {
        const name = localName(tool.structureKindId);
        return t('hud.tool.place', {
          name: t(`structure.${name}`, { defaultValue: name }),
        });
      }
      case 'demolish':
        return t('hud.tool.demolish');
      case 'road':
        return t('hud.tool.road').replace('Enter', roadConfirmKeys);
      case 'none':
        return null;
    }
  })();

  if (demolishConfirm !== null) {
    const demolishConfirmPrompt = t('hud.demolish_confirm_prompt', {
      count: demolishConfirm.targets.length,
    }).replace('C/Del', demolishKeys);
    return (
      <TacticalPanel tone="danger" variant="capsule">
        <div className={styles['bannerRow']}>
          <span className={styles['bannerTextDanger']}>{demolishConfirmPrompt}</span>
          <ActionButton
            size="sm"
            variant="danger"
            onClick={() => {
              router.dispatch({ kind: 'demolish.confirm' });
            }}
          >
            {t('hud.demolish_confirm_btn')}
          </ActionButton>
          <ActionButton
            size="sm"
            variant="ghost"
            onClick={() => {
              useInteractionStore.getState().clearDemolishConfirm();
            }}
          >
            {t('hud.demolish_cancel_btn')}
          </ActionButton>
        </div>
      </TacticalPanel>
    );
  }
  if (toolBannerText === null) {
    return null;
  }
  return (
    <TacticalPanel tone="mode" variant="capsule">
      <div className={styles['bannerRow']}>
        <span className={styles['bannerTextInfo']}>{toolBannerText}</span>
        <ActionButton
          size="sm"
          variant="ghost"
          kbd={escKey}
          onClick={() => {
            router.dispatch({ kind: 'tool.exit' });
          }}
        >
          {t('hud.tool.exit')}
        </ActionButton>
      </div>
    </TacticalPanel>
  );
}

function GhostWarnPanel() {
  const { t } = useTranslation();
  const tool = useInteractionStore((s) => s.tool);
  const ghost = useInteractionStore((s) => s.ghost);
  if (tool.kind !== 'place' || ghost === null || ghost.code === 'ok') {
    return null;
  }
  return (
    <TacticalPanel tone="warn" variant="capsule">
      <span className={styles['bannerTextWarn']}>
        {t(`reason.${ghost.code}`, { defaultValue: ghost.code })}
      </span>
    </TacticalPanel>
  );
}

function SelectionBadgePanel() {
  const { t } = useTranslation();
  const selected = useSelectionStore((s) => s.selected);
  return (
    <TacticalPanel tone="mode" variant="capsule">
      <span className={styles['selectionBadge']}>
        {t('hud.selected', { count: selected.size })}
      </span>
    </TacticalPanel>
  );
}

function KeyGuidePanel() {
  return <KeyGuideRail />;
}

function RightRailPanel() {
  return <RightRail />;
}

export const SHELL_HUD_PANELS: readonly HudPanelDef[] = [
  { id: 'shell.modeTabs', slot: 'topLeft', order: 10, Component: ModeTabs },
  { id: 'shell.toasts', slot: 'topLeft', order: 30, Component: ToastsPanel },
  { id: 'shell.gauge', slot: 'topCenter', order: 10, Component: GaugePanel },
  { id: 'shell.toolBanner', slot: 'topCenter', order: 30, Component: ToolBannerPanel },
  { id: 'shell.ghostWarn', slot: 'topCenter', order: 40, Component: GhostWarnPanel },
  { id: 'shell.selectionBadge', slot: 'bottomLeft', order: 20, Component: SelectionBadgePanel },
  { id: 'shell.keyGuideRail', slot: 'middleLeft', order: 10, Component: KeyGuidePanel },
  { id: 'shell.rightRail', slot: 'middleRight', order: 10, Component: RightRailPanel },
];
