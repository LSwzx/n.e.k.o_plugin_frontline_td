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
import { usePendingPlacementStore } from './pending-placements';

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
    if (!isContentUnlocked(latest, resolved.requiresUnlock)) {
      if (!intent.blueprint) {
        interaction.exitTool();
      }
      const dedupeKey =
        useRuntimeStore.getState().stats?.paused === true ? 'rejected-paused' : 'rejected-locked';
      useToastStore.getState().push(
        'danger',
        i18n.t('hud.rejected', {
          reason: i18n.t('reason.locked', { defaultValue: i18n.t('hud.reject_reason.other') }),
        }),
        dedupeKey,
      );
      return;
    }
    env.client.submit({
      type: PlaceCommand.type,
      payload: { kind, x, y, blueprint: intent.blueprint },
    });
    // Blueprint placement (Shift) stays in place tool; direct placement exits it.
    if (!intent.blueprint) {
      interaction.exitTool();
    }

    // While paused the sim does not step until resume, so surface client-side
    // visual confirmation (or an immediate rejection warning) right away.
    if (useRuntimeStore.getState().stats?.paused === true) {
      if (latest !== null) {
        const view = makePlacementView(
          env.db,
          env.map,
          latest,
          latest.observer,
          undefined,
          usePendingPlacementStore.getState().items,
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
        if (
          code === 'ok' &&
          !intent.blueprint &&
          hasUnitsInFootprint(latest, x, y, resolved.footprint.w, resolved.footprint.h)
        ) {
          code = 'units_in_way';
        }
        if (
          code === 'ok' &&
          !intent.blueprint &&
          ghostBefore !== null &&
          ghostBefore.x === x &&
          ghostBefore.y === y &&
          ghostBefore.code !== 'ok'
        ) {
          code = ghostBefore.code;
        }
        if (code === 'ok') {
          usePendingPlacementStore.getState().enqueue({
            kindId: kind,
            x,
            y,
            w: resolved.footprint.w,
            h: resolved.footprint.h,
            queuedAtTick: Number(latest.tick),
          });
          useToastStore.getState().push('info', i18n.t('hud.queued_paused'), 'queued-paused');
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
      env.client.submit({
        type: CancelCommand.type,
        payload: { targets: [hit.handle] },
      });
    }
  },
});

export const constructionCanvasIntents: readonly CanvasIntentHandlerDef[] = [
  buildPlace,
  demolishClick,
];
