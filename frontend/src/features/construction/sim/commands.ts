// Command handlers: place, activate, cancel. Every command validates
// all of its inputs before mutating anything; invalid or foreign
// handles are skipped and an all-invalid batch rejects 'no_targets'.
import type { ContentDb, ResolvedStructure } from '../../../content/index';
import type { EntityHandle } from '../../../core/index';
import { MILLI } from '../../../core/index';
import type { SimBuilder } from '../../../kernel/index';
import { Faction, InWorld } from '../../../kernel/index';
import {
  ActivateCommand,
  CancelCommand,
  DeactivateCommand,
  PlaceCommand,
  WAITING_NONE,
  WAITING_UNITS_IN_WAY,
  waitingReasonCode,
} from '../protocol';
import { checkFootprint, checkRange } from '../rules/index';
import {
  Blueprint,
  Construction,
  MODE_BUILD,
  MODE_DEMOLISH,
  ORIGIN_MANUAL,
  RoadSegment,
  Structure,
} from './components';
import type { ConstructionEnv } from './env';
import { placementRule, placementView } from './env';
import { cancelSite } from './lifecycle';
import { cancelRoadSegment } from './roads';
import {
  buildBlocker,
  moversInside,
  removeBlueprint,
  spawnBlueprint,
  spawnStructure,
  visibleOrKnownOccupied,
} from './spawn';

export function registerConstructionCommands(
  builder: SimBuilder,
  env: ConstructionEnv,
  db: ContentDb,
): void {
  builder.command(PlaceCommand, (ctx, payload, issuer) => {
    const kind = db.structures.byId(payload.kind);
    if (kind === undefined || kind.build === undefined) {
      ctx.reject('not_buildable');
      return;
    }
    if (!ctx.isUnlocked(issuer, kind.requiresUnlock)) {
      ctx.reject('locked');
      return;
    }
    const rule = placementRule(kind);
    const view = placementView(env, ctx, issuer, -1, payload.blueprint);
    const fc = checkFootprint(rule, payload.x, payload.y, view);
    if (fc !== 'ok') {
      if (
        !payload.blueprint &&
        fc === 'occupied' &&
        env.visible !== undefined &&
        !visibleOrKnownOccupied(env, ctx, issuer, kind, payload.x, payload.y, env.visible)
      ) {
        ctx.reject('no_vision');
        return;
      }
      ctx.reject(fc);
      return;
    }
    if (!payload.blueprint) {
      const rc = checkRange(rule, payload.x, payload.y, view);
      if (rc !== 'ok') {
        ctx.reject(rc);
        return;
      }
      if (moversInside(ctx, kind, payload.x, payload.y)) {
        // Transient unit blockage converts smoothly into an activated waiting
        // blueprint so the site auto-spawns as soon as the cells clear.
        spawnBlueprint(env, ctx, issuer, kind, payload.x, payload.y, {
          activated: 1,
          orderTick: ctx.tick,
          origin: ORIGIN_MANUAL,
          waitingReason: WAITING_UNITS_IN_WAY,
        });
        return;
      }
      spawnStructure(env, ctx, issuer, kind, payload.x, payload.y, 'site');
    } else {
      const activate = payload.activate === true;
      const waitingReason = activate
        ? waitingReasonCode(buildBlocker(env, ctx, issuer, kind, payload.x, payload.y))
        : WAITING_NONE;
      spawnBlueprint(env, ctx, issuer, kind, payload.x, payload.y, {
        activated: activate ? 1 : 0,
        orderTick: activate ? ctx.tick : 0,
        origin: ORIGIN_MANUAL,
        waitingReason,
      });
    }
  });

  builder.command(ActivateCommand, (ctx, payload, issuer) => {
    const bp = ctx.read(Blueprint);
    const fac = ctx.read(Faction);
    const targets: number[] = [];
    let sawLocked = false;
    for (const h of new Set(payload.blueprints)) {
      const id = ctx.resolve(h as EntityHandle);
      if (
        id === null ||
        !ctx.has(Blueprint, id) ||
        (fac.id[id] ?? 0) !== issuer ||
        (bp.activated[id] ?? 0) !== 0
      ) {
        continue;
      }
      const kind = db.structures.byIndex(bp.kind[id] ?? 0);
      if (!ctx.isUnlocked(issuer, kind?.requiresUnlock)) {
        sawLocked = true;
        continue;
      }
      targets.push(id);
    }
    if (targets.length === 0) {
      ctx.reject(sawLocked ? 'locked' : 'no_targets');
      return;
    }
    const w = ctx.write(env.blueprintW);
    for (const id of targets) {
      const kind = db.structures.byIndex(bp.kind[id] ?? 0);
      w.activated[id] = 1;
      w.orderTick[id] = ctx.tick;
      w.waitingReason[id] =
        kind !== undefined
          ? waitingReasonCode(
              buildBlocker(env, ctx, issuer, kind, bp.x[id] ?? 0, bp.y[id] ?? 0, id),
            )
          : WAITING_NONE;
    }
  });

  builder.command(DeactivateCommand, (ctx, payload, issuer) => {
    const bp = ctx.read(Blueprint);
    const fac = ctx.read(Faction);
    const targets: number[] = [];
    for (const h of new Set(payload.blueprints)) {
      const id = ctx.resolve(h as EntityHandle);
      if (
        id === null ||
        !ctx.has(Blueprint, id) ||
        (fac.id[id] ?? 0) !== issuer ||
        (bp.activated[id] ?? 0) !== 1
      ) {
        continue;
      }
      targets.push(id);
    }
    if (targets.length === 0) {
      ctx.reject('no_targets');
      return;
    }
    const w = ctx.write(env.blueprintW);
    for (const id of targets) {
      w.activated[id] = 0;
      w.orderTick[id] = 0;
      w.waitingReason[id] = WAITING_NONE;
    }
  });

  builder.command(CancelCommand, (ctx, payload, issuer) => {
    const st = ctx.read(Structure);
    const fac = ctx.read(Faction);
    const cons = ctx.read(Construction);
    // Classify first, then mutate: nothing changes while validating.
    const blueprints: { id: number; handle: EntityHandle }[] = [];
    const sites: { id: number; handle: EntityHandle }[] = [];
    const segments: { id: number; handle: EntityHandle }[] = [];
    const demolish: { id: number; handle: EntityHandle; kind: ResolvedStructure }[] = [];
    for (const h of new Set(payload.targets)) {
      const handle = h as EntityHandle;
      const id = ctx.resolve(handle);
      if (id === null || (fac.id[id] ?? -1) !== issuer) {
        continue;
      }
      if (ctx.has(RoadSegment, id)) {
        segments.push({ id, handle });
        continue;
      }
      // A demolition already queued this tick: the component lands at
      // tick end, so without this set the same handle would classify as
      // finished again.
      if (env.pendingDemolish.has(id)) {
        continue;
      }
      if (ctx.has(Blueprint, id)) {
        blueprints.push({ id, handle });
        continue;
      }
      if (!ctx.has(Structure, id) || !ctx.has(InWorld, id)) {
        continue;
      }
      // Entities without Construction have no mode field at all —
      // do not read a default-0 array value as MODE_BUILD.
      const mode = ctx.has(Construction, id) ? (cons.mode[id] ?? 0) : -1;
      if (mode === MODE_DEMOLISH) {
        continue; // already being demolished: no-op for this handle
      }
      const kind = db.structures.byIndex(st.kind[id] ?? 0);
      if (kind === undefined || kind.build === undefined) {
        continue;
      }
      if (mode === MODE_BUILD) {
        sites.push({ id, handle });
      } else {
        demolish.push({ id, handle, kind });
      }
    }
    if (blueprints.length + sites.length + segments.length + demolish.length === 0) {
      ctx.reject('no_targets');
      return;
    }
    for (const t of blueprints) {
      removeBlueprint(env, ctx, t.id, t.handle);
    }
    for (const t of sites) {
      cancelSite(env, db, ctx, t.id, t.handle);
    }
    for (const t of segments) {
      cancelRoadSegment(env, ctx, t.id, t.handle);
    }
    for (const t of demolish) {
      env.pendingDemolish.add(t.id);
      ctx.addComponent(env.ucW, t.handle);
      const demolishTicks = Math.max(1, t.kind.build?.demolishTicks ?? 1);
      ctx.addComponent(env.constructionW, t.handle, {
        progress: 0,
        total: demolishTicks * MILLI,
        mode: MODE_DEMOLISH,
        startHpBp: 10000,
      });
    }
  });
}
