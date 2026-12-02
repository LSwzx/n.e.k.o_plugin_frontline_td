// Entity lifecycle shared by the module's systems and the cancel
// command: blueprint -> site conversion, site cancel refund and
// demolition completion.
import type { ContentDb } from '../../../content/index';
import type { EntityHandle, EntityId, FactionId } from '../../../core/index';
import type { SystemContext } from '../../../kernel/index';
import { Faction } from '../../../kernel/index';
import { Position } from '../../movement/sim/index';
import { SalvageRate } from '../protocol';
import { Blueprint, Structure } from './components';
import type { ConstructionEnv } from './env';
import { setFootprintBlocked } from './env';
import { removeBlueprint, siteRefund, spawnRuin, spawnSalvage, spawnStructure } from './spawn';

// Start a site's build for a blueprint: move its reservation to
// occupancy, spawn the site entity, despawn the blueprint.
export function startSite(
  env: ConstructionEnv,
  db: ContentDb,
  ctx: SystemContext,
  id: number,
  handle: EntityHandle,
): void {
  const bp = ctx.read(Blueprint);
  const fac = ctx.read(Faction);
  const kind = db.structures.byIndex(bp.kind[id] ?? 0);
  if (kind === undefined) {
    return;
  }
  const faction = (fac.id[id] ?? 0) as FactionId;
  const x = bp.x[id] ?? 0;
  const y = bp.y[id] ?? 0;
  removeBlueprint(env, ctx, id, handle);
  spawnStructure(env, ctx, faction, kind, x, y, 'site');
}

const MAX_CARGO_MILLI = 2_000_000_000n;

// Finish a demolition: free the footprint, spawn the salvage refund,
// despawn the building.
export function finishDemolition(
  env: ConstructionEnv,
  db: ContentDb,
  ctx: SystemContext,
  id: number,
  handle: EntityHandle,
): void {
  const st = ctx.read(Structure);
  const fac = ctx.read(Faction);
  const pos = ctx.read(Position);
  const kind = db.structures.byIndex(st.kind[id] ?? 0);
  if (kind !== undefined) {
    const sx = st.x[id] ?? 0;
    const sy = st.y[id] ?? 0;
    const paidCostBp = st.paidCostBp[id] ?? 10000;
    const salvageBp = kind.build?.salvageBp ?? 0;
    const refunds = (kind.build?.cost ?? [])
      .map((c) => {
        const paidBig = (BigInt(c.milli) * BigInt(paidCostBp)) / 10000n;
        const maxPaid = Number(
          paidBig <= 0n ? 0n : paidBig >= MAX_CARGO_MILLI ? MAX_CARGO_MILLI : paidBig,
        );
        const baseSalvage = Number((BigInt(maxPaid) * BigInt(salvageBp)) / 10000n);
        const scaled = ctx.stat(SalvageRate, id as EntityId, baseSalvage);
        return { cargo: c.cargo, milli: Math.min(scaled, maxPaid) };
      })
      .filter((r) => r.milli > 0);
    spawnSalvage(ctx, (fac.id[id] ?? 0) as FactionId, pos.x[id] ?? 0, pos.y[id] ?? 0, refunds);
    // Capture points never vanish from the map: demolishing a buildable
    // capture structure collapses it back into a neutral blocking ruin.
    if (kind.capture !== undefined) {
      spawnRuin(env, ctx, kind, sx, sy);
    } else {
      env.pendingDespawn.add(id);
      setFootprintBlocked(env, kind, sx, sy, false);
    }
  }
  ctx.despawn(handle);
}

// Refund pile for a cancelled build site (delivered materials only).
export function cancelSite(
  env: ConstructionEnv,
  db: ContentDb,
  ctx: SystemContext,
  id: number,
  handle: EntityHandle,
): void {
  const st = ctx.read(Structure);
  const fac = ctx.read(Faction);
  const pos = ctx.read(Position);
  const kind = db.structures.byIndex(st.kind[id] ?? 0);
  if (kind !== undefined) {
    const sx = st.x[id] ?? 0;
    const sy = st.y[id] ?? 0;
    spawnSalvage(
      ctx,
      (fac.id[id] ?? 0) as FactionId,
      pos.x[id] ?? 0,
      pos.y[id] ?? 0,
      siteRefund(ctx, id),
    );
    if (kind.capture !== undefined) {
      spawnRuin(env, ctx, kind, sx, sy);
    } else {
      env.pendingDespawn.add(id);
      setFootprintBlocked(env, kind, sx, sy, false);
    }
  }
  ctx.despawn(handle);
}
