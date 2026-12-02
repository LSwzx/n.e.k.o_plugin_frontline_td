// The single app-level intent router: keyboard, pointer and UI buttons
// all feed dispatch(). Global intents (runtime, modes, tools, camera,
// squads, demolish confirmation, selection commands) are handled here;
// everything else is forwarded to the canvas handler while mounted.
import i18n from 'i18next';
import { useCameraStore } from '../client/camera-store';
import { useInspectorStore } from '../client/inspector-store';
import { targetKeyForHandles, useInteractionStore } from '../client/interaction-store';
import type { IntentDispatch, IntentRouter } from '../client/intent';
import { nextSpeedIndex } from '../client/match-info';
import { useRuntimeStore } from '../client/runtime-store';
import { useSelectionStore } from '../client/selection-store';
import type { SimClient } from '../client/sim-client';
import {
  findOverlappingDraftIdForHandle,
  usePausePlanStore,
} from '../features/construction/ui/index';
import { submitRoadOrder } from '../features/logistics/ui/index';
import {
  digitPress,
  playerSquadTag,
  squadForDigit,
  type DigitPress,
} from '../features/squads/ui/index';
import { useUiStore } from '../client/ui-store';
import type { ContentDb } from '../content/index';
import { readChannel } from '../core/index';
import {
  ActivateCommand,
  CancelCommand,
  DeactivateCommand,
  RoadWorksChannel,
  STATE_BLUEPRINT,
  STATE_WAITING,
  STRUCT_FLAG_REBUILD,
  StructuresChannel,
} from '../features/construction/protocol';
import { classifyCancelSelection } from '../features/construction/rules/index';
import { SquadsChannel, SquadsCreate } from '../features/squads/protocol';
import { SPEED_STEPS } from '../protocol/index';
import { useToastStore } from '../ui/toast-store';

export interface AppIntentRouter extends IntentRouter {
  // Restart also clears the double-press squad-centre tracking.
  resetLastDigit(): void;
}

export function createIntentRouter(deps: {
  client: SimClient;
  db: ContentDb;
  onRestart?: (() => void) | undefined;
}): AppIntentRouter {
  const { client, db } = deps;
  let canvas: IntentDispatch | null = null;
  let lastDigit: DigitPress | null = null;

  const isPaused = (): boolean => useRuntimeStore.getState().stats?.paused === true;

  const submitChunkedBlueprints = (commandType: string, blueprints: readonly number[]): void => {
    const MAX_BLUEPRINTS_PER_COMMAND = 256;
    for (let i = 0; i < blueprints.length; i += MAX_BLUEPRINTS_PER_COMMAND) {
      client.submit({
        type: commandType,
        payload: { blueprints: blueprints.slice(i, i + MAX_BLUEPRINTS_PER_COMMAND) },
      });
    }
  };

  const submitOrQueueCancel = (targets: readonly number[]): void => {
    if (isPaused()) {
      const added = usePausePlanStore.getState().queueCancels(targets);
      if (added > 0) {
        useToastStore.getState().push('info', i18n.t('hud.queued_paused'), 'queued-paused');
      }
      return;
    }
    client.submit({ type: CancelCommand.type, payload: { targets: [...targets] } });
  };

  const dispatch: IntentDispatch = (intent) => {
    switch (intent.kind) {
      case 'runtime.toggle_pause':
        if (isPaused()) {
          usePausePlanStore.getState().flush(client);
        }
        client.togglePause();
        return;
      case 'runtime.restart':
        deps.onRestart?.();
        return;
      case 'runtime.speed_step': {
        const stats = useRuntimeStore.getState().stats;
        const curIndex = stats?.speedIndex ?? 1;
        const index = nextSpeedIndex(curIndex, intent.delta, SPEED_STEPS.length);
        if (isPaused() && index > 0) {
          usePausePlanStore.getState().flush(client);
        }
        client.setSpeedIndex(index);
        return;
      }
      case 'runtime.set_speed':
        if (isPaused() && intent.index > 0) {
          usePausePlanStore.getState().flush(client);
        }
        client.setSpeedIndex(intent.index);
        return;
      case 'pause.undo':
        if (isPaused() && usePausePlanStore.getState().undo()) {
          useToastStore.getState().push('info', i18n.t('hud.pause_undone'), 'pause-undone');
        }
        return;
      case 'mode.select':
        useInteractionStore.getState().setMode(intent.mode);
        useCameraStore.getState().syncForPrimaryMode(intent.mode);
        return;
      case 'tool.exit':
        useInteractionStore.getState().exitTool();
        return;
      case 'escape': {
        const interaction = useInteractionStore.getState();
        if (interaction.tool.kind !== 'none') {
          interaction.exitTool();
          return;
        }
        const inspector = useInspectorStore.getState();
        if (inspector.pinned !== null) {
          inspector.unpin();
        }
        return;
      }
      case 'squad.digit': {
        if (useInteractionStore.getState().mode !== 'command') {
          return;
        }
        const latest = client.snapshots().latest;
        const squads = readChannel(latest, SquadsChannel)?.squads ?? [];
        const observer = latest?.observer ?? -1;
        if (intent.ctrl) {
          // Ctrl+digit: create/re-bind a squad from the current selection.
          const selected = [...useSelectionStore.getState().selected];
          if (selected.length > 0) {
            client.submit({
              type: SquadsCreate.type,
              payload: { units: selected, tag: playerSquadTag(intent.digit) },
            });
          }
          return;
        }
        const bound = squadForDigit(squads, observer, intent.digit);
        if (bound?.members === undefined) {
          return;
        }
        const press = digitPress(lastDigit, intent.digit, performance.now());
        lastDigit = press.last;
        if (press.action === 'center') {
          useCameraStore.getState().setCenter(bound.centroid);
        } else {
          useSelectionStore.getState().setSelection(new Set(bound.members), false);
          const inspector = useInspectorStore.getState();
          if (bound.members.length === 1) {
            const single = bound.members[0];
            if (single !== undefined) {
              inspector.pin({ kind: 'own_unit', handle: single });
            }
          } else if (bound.members.length > 1) {
            inspector.pin({ kind: 'multi_own', count: bound.members.length });
          } else {
            inspector.unpin();
          }
        }
        return;
      }
      case 'build.category_digit':
        // Intentionally reserved for build category slots in a later batch.
        return;
      case 'dev.toggle_panel':
        useUiStore.getState().toggleDebugPanel();
        return;
      case 'camera.toggle_mode':
        useCameraStore.getState().toggleMode();
        return;
      case 'camera.toggle_lock':
        useCameraStore.getState().toggleLocked();
        return;
      case 'camera.orbit_px':
        useCameraStore.getState().orbitBy(intent.dx * 0.0055, intent.dy * 0.25);
        return;
      case 'camera.reset_orientation':
        useCameraStore.getState().resetOrientation();
        return;
      case 'ui.toggle_keymap_help':
        useUiStore.getState().toggleKeymapHelp();
        return;
      case 'overlay.toggle_logistics':
        useUiStore.getState().toggleLogisticsOverlay();
        return;
      case 'inspector.unpin':
        useInspectorStore.getState().unpin();
        return;
      case 'build.select':
        useInteractionStore.getState().enterPlace(intent.kindId);
        useCameraStore.getState().syncForPrimaryMode('build');
        return;
      case 'demolish.press': {
        const interaction = useInteractionStore.getState();
        if (interaction.mode !== 'build') {
          return;
        }
        const latest = client.snapshots().latest;
        const observer = latest?.observer ?? -1;
        const roadWorks = readChannel(latest, RoadWorksChannel);
        const selected = useSelectionStore.getState().selected;
        const { cancellable, operational } = classifyCancelSelection(
          db,
          readChannel(latest, StructuresChannel),
          roadWorks,
          observer,
          selected,
        );
        if (cancellable.length === 0) {
          if (interaction.tool.kind === 'demolish') {
            interaction.exitTool();
          } else {
            interaction.enterDemolish();
          }
          return;
        }
        if (operational.length === 0) {
          submitOrQueueCancel(cancellable);
          interaction.clearDemolishConfirm();
          return;
        }
        const now = performance.now();
        const key = targetKeyForHandles(cancellable);
        const confirm = interaction.demolishConfirm;
        if (confirm !== null && now <= confirm.expiresAt && confirm.targetKey === key) {
          submitOrQueueCancel(cancellable);
          interaction.clearDemolishConfirm();
        } else {
          interaction.armDemolishConfirm(cancellable, now);
        }
        return;
      }
      case 'demolish.confirm': {
        const interaction = useInteractionStore.getState();
        const confirm = interaction.demolishConfirm;
        if (confirm === null) {
          return;
        }
        const now = performance.now();
        if (now <= confirm.expiresAt) {
          submitOrQueueCancel(confirm.targets);
        }
        interaction.clearDemolishConfirm();
        return;
      }
      case 'road.toggle': {
        const interaction = useInteractionStore.getState();
        if (interaction.tool.kind === 'road') {
          interaction.exitTool();
        } else {
          interaction.enterRoad();
          useCameraStore.getState().syncForPrimaryMode('logistics');
        }
        return;
      }
      case 'road.confirm':
        submitRoadOrder(client, db);
        return;
      case 'selection.activate': {
        const selected = [...useSelectionStore.getState().selected];
        if (selected.length === 0) {
          return;
        }
        const latest = client.snapshots().latest;
        const observer = latest?.observer ?? -1;
        const structures = readChannel(latest, StructuresChannel);
        if (structures === null) {
          return;
        }
        const stateByHandle = new Map<number, number>();
        for (let i = 0; i < structures.handles.length; i++) {
          if ((structures.faction[i] ?? 0) === observer) {
            const h = structures.handles[i];
            if (h !== undefined) {
              stateByHandle.set(h, structures.state[i] ?? 0);
            }
          }
        }
        if (isPaused()) {
          const plan = usePausePlanStore.getState();
          const deactivateSet = new Set(plan.deactivates);
          const cancelSet = new Set(plan.cancels);
          const toActivate: number[] = [];
          let changed = 0;
          for (const h of selected) {
            const st = stateByHandle.get(h);
            if (st === STATE_WAITING && deactivateSet.has(h)) {
              plan.toggleDeactivate(h);
              changed += 1;
            } else if (st === STATE_BLUEPRINT) {
              if (
                cancelSet.has(h) &&
                findOverlappingDraftIdForHandle(latest, db, plan.placements, h) !== null
              ) {
                continue;
              }
              toActivate.push(h);
            }
          }
          if (toActivate.length > 0) {
            changed += plan.queueActivates(toActivate);
          }
          if (changed > 0) {
            useToastStore.getState().push('info', i18n.t('hud.queued_paused'), 'queued-paused');
          }
        } else {
          const blueprints = selected.filter((h) => stateByHandle.get(h) === STATE_BLUEPRINT);
          submitChunkedBlueprints(ActivateCommand.type, blueprints);
        }
        return;
      }
      case 'selection.deactivate': {
        const selected = [...useSelectionStore.getState().selected];
        if (selected.length === 0) {
          return;
        }
        const latest = client.snapshots().latest;
        const observer = latest?.observer ?? -1;
        const structures = readChannel(latest, StructuresChannel);
        if (structures === null) {
          return;
        }
        const stateByHandle = new Map<number, number>();
        for (let i = 0; i < structures.handles.length; i++) {
          if ((structures.faction[i] ?? 0) === observer) {
            const h = structures.handles[i];
            if (h !== undefined) {
              stateByHandle.set(h, structures.state[i] ?? 0);
            }
          }
        }
        if (isPaused()) {
          const plan = usePausePlanStore.getState();
          const activateSet = new Set(plan.activates);
          const cancelSet = new Set(plan.cancels);
          const toDeactivate: number[] = [];
          let changed = 0;
          for (const h of selected) {
            const st = stateByHandle.get(h);
            if (st === STATE_BLUEPRINT && activateSet.has(h)) {
              plan.toggleActivate(h);
              changed += 1;
            } else if (st === STATE_WAITING) {
              if (
                cancelSet.has(h) &&
                findOverlappingDraftIdForHandle(latest, db, plan.placements, h) !== null
              ) {
                continue;
              }
              toDeactivate.push(h);
            }
          }
          if (toDeactivate.length > 0) {
            changed += plan.queueDeactivates(toDeactivate);
          }
          if (changed > 0) {
            useToastStore.getState().push('info', i18n.t('hud.queued_paused'), 'queued-paused');
          }
        } else {
          const blueprints = selected.filter((h) => stateByHandle.get(h) === STATE_WAITING);
          submitChunkedBlueprints(DeactivateCommand.type, blueprints);
        }
        return;
      }
      case 'build.rebuild_all': {
        const latest = client.snapshots().latest;
        const observer = latest?.observer ?? -1;
        const structures = readChannel(latest, StructuresChannel);
        if (structures === null) {
          return;
        }
        const paused = isPaused();
        const plan = usePausePlanStore.getState();
        const skip = paused ? new Set([...plan.cancels, ...plan.activates]) : null;
        const targets: number[] = [];
        for (let i = 0; i < structures.handles.length; i++) {
          if (
            (structures.faction[i] ?? 0) === observer &&
            (structures.state[i] ?? 0) === STATE_BLUEPRINT &&
            ((structures.flags?.[i] ?? 0) & STRUCT_FLAG_REBUILD) !== 0
          ) {
            const h = structures.handles[i];
            if (h !== undefined && (skip === null || !skip.has(h))) {
              targets.push(h);
            }
          }
        }
        if (targets.length === 0) {
          return;
        }
        if (paused) {
          if (plan.queueActivates(targets) > 0) {
            useToastStore.getState().push('info', i18n.t('hud.queued_paused'), 'queued-paused');
          }
        } else {
          submitChunkedBlueprints(ActivateCommand.type, targets);
        }
        return;
      }
      default:
        // Canvas-dependent intents (camera raycasts, cursor tracking,
        // picks, build placement, demolish clicks, road clicks, move orders)
        // go to the registered canvas handler — dropped until the canvas mounts.
        canvas?.(intent);
    }
  };

  return {
    dispatch,
    setCanvasHandler: (handler) => {
      canvas = handler;
    },
    resetLastDigit: () => {
      lastDigit = null;
    },
  };
}
