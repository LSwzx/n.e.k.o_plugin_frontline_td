// Construction pause-plan & bulk blueprint actions (ADR 0069): keeps
// construction state classification, overlapping-draft guards, and 256-handle
// command chunking out of the global app intent router.
import i18n from 'i18next';
import { targetKeyForHandles, useInteractionStore } from '../../../client/interaction-store';
import { useRuntimeStore } from '../../../client/runtime-store';
import { useSelectionStore } from '../../../client/selection-store';
import type { SimClient } from '../../../client/sim-client';
import type { ContentDb } from '../../../content/index';
import { readChannel } from '../../../core/index';
import { useToastStore } from '../../../ui/toast-store';
import {
  ActivateCommand,
  CancelCommand,
  DeactivateCommand,
  RoadWorksChannel,
  STATE_BLUEPRINT,
  STATE_WAITING,
  STRUCT_FLAG_REBUILD,
  StructuresChannel,
  type ConstructionStructures,
} from '../protocol';
import { classifyCancelSelection } from '../rules/index';
import { findOverlappingDraftIdForHandle, usePausePlanStore } from './pause-plan';

const MAX_BLUEPRINTS_PER_COMMAND = 256;

function isPaused(): boolean {
  return useRuntimeStore.getState().stats?.paused === true;
}

function submitChunkedBlueprints(
  client: SimClient,
  commandType: string,
  blueprints: readonly number[],
): void {
  for (let i = 0; i < blueprints.length; i += MAX_BLUEPRINTS_PER_COMMAND) {
    client.submit({
      type: commandType,
      payload: { blueprints: blueprints.slice(i, i + MAX_BLUEPRINTS_PER_COMMAND) },
    });
  }
}

export function submitOrQueueCancel(client: SimClient, targets: readonly number[]): void {
  if (isPaused()) {
    const added = usePausePlanStore.getState().queueCancels(targets);
    if (added > 0) {
      useToastStore.getState().push('info', i18n.t('hud.queued_paused'), 'queued-paused');
    }
    return;
  }
  client.submit({ type: CancelCommand.type, payload: { targets: [...targets] } });
}

export function handleDemolishPress(client: SimClient, db: ContentDb): void {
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
    submitOrQueueCancel(client, cancellable);
    interaction.clearDemolishConfirm();
    return;
  }
  const now = performance.now();
  const key = targetKeyForHandles(cancellable);
  const confirm = interaction.demolishConfirm;
  if (confirm !== null && now <= confirm.expiresAt && confirm.targetKey === key) {
    submitOrQueueCancel(client, cancellable);
    interaction.clearDemolishConfirm();
  } else {
    interaction.armDemolishConfirm(cancellable, now);
  }
}

function ownStructureStates(
  structures: ConstructionStructures,
  observer: number,
): Map<number, number> {
  const stateByHandle = new Map<number, number>();
  for (let i = 0; i < structures.handles.length; i++) {
    if ((structures.faction[i] ?? 0) === observer) {
      const h = structures.handles[i];
      if (h !== undefined) {
        stateByHandle.set(h, structures.state[i] ?? 0);
      }
    }
  }
  return stateByHandle;
}

export function activateSelectedBlueprints(client: SimClient, db: ContentDb): void {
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
  const stateByHandle = ownStructureStates(structures, observer);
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
    submitChunkedBlueprints(client, ActivateCommand.type, blueprints);
  }
}

export function deactivateSelectedBlueprints(client: SimClient, db: ContentDb): void {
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
  const stateByHandle = ownStructureStates(structures, observer);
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
    submitChunkedBlueprints(client, DeactivateCommand.type, blueprints);
  }
}

export function rebuildAllBlueprints(client: SimClient): void {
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
    submitChunkedBlueprints(client, ActivateCommand.type, targets);
  }
}
