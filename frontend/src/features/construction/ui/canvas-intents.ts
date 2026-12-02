// Construction canvas intent handlers (ADR 0062 step 4b): build.place
// resolves the ground cell and submits a PlaceCommand; demolish.click
// ray-picks a cancellable target and submits a CancelCommand. Moved
// verbatim from render/input-dispatch.ts.
import i18n from 'i18next';
import { useInteractionStore } from '../../../client/interaction-store';
import {
  defineCanvasIntentHandler,
  type CanvasIntentHandlerDef,
} from '../../../client/canvas-input';
import { pickGround, type Ray } from '../../../client/picking';
import { useRuntimeStore } from '../../../client/runtime-store';
import { HEIGHT_STEP } from '../../../client/world';
import { isContentUnlocked } from '../../../core/index';
import { useToastStore } from '../../../ui/toast-store';
import { CancelCommand, PlaceCommand } from '../protocol';
import {
  centeredFootprint,
  checkFootprint,
  checkRange,
  hasUnitsInFootprint,
  makePlacementView,
  type PlacementRule,
} from '../rules/index';
import { pickDemolishableByRay } from './demolish-pick';
import {
  findOverlappingDraftIdForHandle,
  freedHandlesForSnapshot,
  usePausePlanStore,
} from './pause-plan';

const CLICK_RADIUS_CELLS = 0.6;

const buildPlace = defineCanvasIntentHandler({
  id: 'construction.build_place',
  kind: 'build.place',
  handle(intent, env) {
    const interaction = useInteractionStore.getState();
    if (interaction.tool.kind !== 'place') {
      return;
    }
    const ground = env.groundAt(intent.x, intent.y);
    if (ground === null) {
      return;
    }
    const kind = interaction.tool.structureKindId;
    const resolved = env.db.structures.byId(kind);
    if (resolved === undefined) {
      interaction.exitTool();
      return;
    }
    const ghostBefore = interaction.ghost;
    const { x, y } = centeredFootprint(ground.x, ground.y, resolved.footprint);
    const latest = env.client.snapshots().latest;
    const paused = useRuntimeStore.getState().stats?.paused === true;
    if (!isContentUnlocked(latest, resolved.requiresUnlock)) {
      if (!intent.blueprint) {
        interaction.exitTool();
      }
      const dedupeKey = paused ? 'rejected-paused' : 'rejected-locked';
      useToastStore.getState().push(
        'danger',
        i18n.t('hud.rejected', {
          reason: i18n.t('reason.locked', { defaultValue: i18n.t('hud.reject_reason.other') }),
        }),
        dedupeKey,
      );
      return;
    }

    if (!paused) {
      env.client.submit({
        type: PlaceCommand.type,
        payload: {
          kind,
          x,
          y,
          blueprint: intent.blueprint,
          ...(intent.blueprint ? { activate: true } : {}),
        },
      });
      // Blueprint placement (Shift) stays in place tool; direct placement exits it.
      if (!intent.blueprint) {
        interaction.exitTool();
      }
      return;
    }

    // While paused, validate locally and buffer editable drafts until unpause.
    if (latest !== null) {
      const plan = usePausePlanStore.getState();
      const freedHandles = freedHandlesForSnapshot(latest, latest.observer, plan.cancels);
      const hostileFn = env.isHostile;
      const view = makePlacementView(
        env.db,
        env.map,
        latest,
        latest.observer,
        hostileFn !== undefined ? (f) => hostileFn(latest.observer, f) : undefined,
        plan.placements,
        { blueprint: intent.blueprint, freedHandles },
      );
      const rule: PlacementRule = {
        w: resolved.footprint.w,
        h: resolved.footprint.h,
        node: resolved.node !== undefined,
        connect: resolved.node?.connect ?? 0,
        requiresDeposit: resolved.requiresDeposit ?? -1,
      };
      const fc = checkFootprint(rule, x, y, view);
      let code: string = fc === 'ok' && !intent.blueprint ? checkRange(rule, x, y, view) : fc;
      let unitsBlocking = false;
      if (
        code === 'ok' &&
        !intent.blueprint &&
        hasUnitsInFootprint(latest, x, y, resolved.footprint.w, resolved.footprint.h)
      ) {
        // Transient unit overlap turns direct placement into an activated waiting blueprint.
        unitsBlocking = true;
      }
      if (
        code === 'ok' &&
        !unitsBlocking &&
        !intent.blueprint &&
        ghostBefore !== null &&
        ghostBefore.x === x &&
        ghostBefore.y === y &&
        ghostBefore.code !== 'ok' &&
        ghostBefore.code !== 'units_in_way'
      ) {
        code = ghostBefore.code;
      }
      if (code === 'ok') {
        const asWaitingBlueprint = intent.blueprint || unitsBlocking;
        const added = plan.addPlacement({
          kindId: kind,
          x,
          y,
          w: resolved.footprint.w,
          h: resolved.footprint.h,
          blueprint: asWaitingBlueprint,
          activate: asWaitingBlueprint,
          queuedAtTick: Number(latest.tick),
        });
        if (added !== null) {
          useToastStore.getState().push('info', i18n.t('hud.queued_paused'), 'queued-paused');
          if (!intent.blueprint) {
            interaction.exitTool();
          }
        } else {
          useToastStore.getState().push(
            'warn',
            i18n.t('hud.rejected', {
              reason: i18n.t('reason.reserved', {
                defaultValue: i18n.t('hud.reject_reason.other'),
              }),
            }),
            'rejected-paused',
          );
        }
      } else {
        useToastStore.getState().push(
          'warn',
          i18n.t('hud.rejected', {
            reason: i18n.t(`reason.${code}`, { defaultValue: i18n.t('hud.reject_reason.other') }),
          }),
          'rejected-paused',
        );
      }
    }
  },
});

const demolishClick = defineCanvasIntentHandler({
  id: 'construction.demolish_click',
  kind: 'demolish.click',
  handle(intent, env) {
    const { width: mapWidth, height: mapHeight } = env.map.grid;
    const ray: Ray = env.rayAt(intent.x, intent.y);
    const ground = pickGround(ray, env.heights, mapWidth, mapHeight);
    const paused = useRuntimeStore.getState().stats?.paused === true;
    if (
      paused &&
      ground !== null &&
      usePausePlanStore.getState().removePlacementAt(ground.x, ground.y)
    ) {
      useToastStore.getState().push('info', i18n.t('hud.pause_undone'), 'pause-undone');
      return;
    }
    const latest = env.client.snapshots().latest;
    const observer = latest?.observer ?? -1;
    const hit = pickDemolishableByRay(
      env.db,
      { width: mapWidth, height: mapHeight },
      env.heights,
      HEIGHT_STEP,
      ray,
      ground,
      latest,
      observer,
      CLICK_RADIUS_CELLS,
    );
    if (hit !== null) {
      if (paused) {
        const plan = usePausePlanStore.getState();
        if (plan.cancels.includes(hit.handle)) {
          const blockingDraftId = findOverlappingDraftIdForHandle(
            latest,
            env.db,
            plan.placements,
            hit.handle,
          );
          if (blockingDraftId !== null && plan.removePlacementById(blockingDraftId)) {
            useToastStore.getState().push('info', i18n.t('hud.pause_undone'), 'pause-undone');
            return;
          }
        }
        const op = plan.toggleCancel(hit.handle);
        useToastStore
          .getState()
          .push(
            'info',
            i18n.t(op === 'added' ? 'hud.queued_paused' : 'hud.pause_undone'),
            op === 'added' ? 'queued-paused' : 'pause-undone',
          );
      } else {
        env.client.submit({
          type: CancelCommand.type,
          payload: { targets: [hit.handle] },
        });
      }
    }
  },
});

export const constructionCanvasIntents: readonly CanvasIntentHandlerDef[] = [
  buildPlace,
  demolishClick,
];
