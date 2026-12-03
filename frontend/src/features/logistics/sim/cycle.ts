// Per-cycle allocation (runs every cfg.cycleTicks ticks, offset 0):
// rates first, then two-pass lifeline triage + FIFO outbound demands across
// cascading candidate attaches, reserve fallback, inbound exports,
// non-export lifeline energy modifiers, and link-utilization bookkeeping.
import type { EntityId, FactionId } from '../../../core/index';
import { floorDiv } from '../../../core/index';
import type { SystemContext } from '../../../kernel/index';
import { Faction, OPERATIONAL_EXCLUDE, UnderConstruction } from '../../../kernel/index';
import { Mover, Position } from '../../movement/sim/index';
import {
  LogisticsLoad,
  SLOT_EXPORT,
  SLOT_FROM_RESERVE,
  SupplyUpkeep,
  UNMET_DISCONNECTED,
  UNMET_INTERCEPTED,
  UNMET_NONE,
  UNMET_NOT_COVERED,
  UNMET_NO_CAPACITY,
} from '../protocol';
import {
  INF,
  effectiveVehicles,
  firstBrokePayer,
  fullTree,
  qMax,
  travelCost,
  treePath,
  type BudgetTree,
} from './alloc';
import { candidateAttaches } from './cascade';
import {
  CARGO_SLOTS,
  EMPTY_CARGO,
  EnergyEmptyModifier,
  EnergyLowModifier,
  PowerOutModifier,
  CargoStore,
} from './components';
import {
  deliverDemandToTarget,
  finalizeDemandUnmet,
  pathAllocationCap,
  pickBetterFailure,
  type DeliveryFailure,
} from './delivery';
import type { Attach, FactionState, LogisticsEnv } from './env';
import { interceptReductions } from './intercept';
import {
  chargeLastMile,
  chargeLink,
  collectDemands,
  collectExports,
  flowTree,
  newFlow,
  rankDemands,
  utilization,
  type Demand,
  type DirFlow,
} from './flow';
import { sget, sset, type CargoView } from './slots';
import type { FactionTopo } from './topology';

function applySlotRates(ctx: SystemContext, store: CargoView, faction: number, tick: number): void {
  const fac = ctx.read(Faction);
  for (const id of ctx.query([CargoStore, Faction])) {
    if ((fac.id[id] ?? 0) !== faction) {
      continue;
    }
    store.bottleneck[id] = 0;
    const uc = ctx.has(UnderConstruction, id as EntityId);
    for (let i = 0; i < CARGO_SLOTS; i++) {
      if (sget(store, 'cargo', i, id) === EMPTY_CARGO) {
        continue;
      }
      sset(store, 'flags', i, id, sget(store, 'flags', i, id) & ~SLOT_FROM_RESERVE);
      if (uc) {
        continue;
      }
      const cap = sget(store, 'cap', i, id);
      const amt = sget(store, 'amt', i, id);
      const baseRate = sget(store, 'rate', i, id);
      const rate =
        baseRate < 0 ? -ctx.stat(SupplyUpkeep, id as EntityId, Math.abs(baseRate)) : baseRate;
      const next = Math.min(cap, Math.max(0, amt + rate));
      sset(store, 'amt', i, id, next);
      // since = first drop below full, encoded tick + 1 (0 = none).
      if (amt >= cap && next < cap) {
        sset(store, 'since', i, id, tick + 1);
      } else if (next >= cap) {
        sset(store, 'since', i, id, 0);
      }
    }
  }
}

// Per-link, per-direction volume caps (full payer budget x the
// interception factor). The cap limits the cycle's total carried
// volume, not each individual allocation — otherwise many small
// demands would drain the payer budget at a geometric discount.
function linkVolumeCaps(
  topo: FactionTopo,
  full: BudgetTree,
  fullB: readonly number[],
  red: readonly number[],
  nodeLoads: readonly number[],
  inbound: boolean,
): number[] {
  return topo.links.map((l, i) => {
    const nearerIsA = (full.dist[l.a] ?? INF) <= (full.dist[l.b] ?? INF);
    const payer = inbound ? (nearerIsA ? l.b : l.a) : nearerIsA ? l.a : l.b;
    const factor = Math.max(0, 10000 - (red[i] ?? 0));
    return floorDiv(qMax(fullB[payer] ?? 0, l.cost, nodeLoads[payer] ?? 1, l.m) * factor, 10000);
  });
}

function fillBpOf(store: CargoView, d: Demand): number {
  const cap = Math.max(1, sget(store, 'cap', d.slot, d.id));
  return floorDiv(sget(store, 'amt', d.slot, d.id) * 10000, cap);
}

// Why Not merge outbound & inbound:
// Outbound demands and inbound exports differ structurally beyond direction:
// 1. Outbound is gated by warehouse stock (`state.stock`), runs two-pass
//    lifeline triage, falls back across covering nodes' `CARGO_RESERVE` slots
//    via last-mile delivery, and tracks shortages in `state.unmet` /
//    `SLOT_FROM_RESERVE`.
// 2. Inbound ships unbounded into warehouse stock (`state.stock += q`), uses
//    reversed payer direction (`inbound = true`), has no reserve fallback,
//    and tallies failures in `state.unmetExport`.
// Keeping two dedicated loops avoids boolean-flag tangles while sharing
// `pathAllocationCap` and `candidateAttaches` for the genuinely isomorphic math.
function allocateOutbound(
  env: LogisticsEnv,
  ctx: SystemContext,
  store: CargoView,
  topo: FactionTopo,
  state: FactionState,
  full: BudgetTree,
  fullB: readonly number[],
  outF: DirFlow,
  capOut: readonly number[],
  red: readonly number[],
  nodeLoads: readonly number[],
  faction: number,
): void {
  const pos = ctx.read(Position);
  const demands = collectDemands(ctx, store, faction, ctx.tick);
  const attachCache = new Map<number, Attach[]>();
  const attachesFor = (id: number): Attach[] => {
    let list = attachCache.get(id);
    if (list === undefined) {
      list = candidateAttaches(env, ctx, topo, id, pos.x[id] ?? 0, pos.y[id] ?? 0);
      attachCache.set(id, list);
    }
    return list;
  };

  const lifeline: Demand[] = [];
  const rest: Demand[] = [];
  for (const d of demands) {
    if (d.cls === 0) {
      lifeline.push(d);
    } else {
      rest.push(d);
    }
  }

  const sortLifeline = (): void => {
    lifeline.sort(
      (a, b) =>
        fillBpOf(store, a) - fillBpOf(store, b) ||
        a.since - b.since ||
        a.id - b.id ||
        a.slot - b.slot,
    );
  };

  // Pass 1 (lifeline emergency floor): wake critically depleted slots to
  // lowThresholdBp (30%) before any lifeline slot tops up to 100%.
  sortLifeline();
  for (const d of lifeline) {
    const cap = sget(store, 'cap', d.slot, d.id);
    const floorAmt = floorDiv(cap * env.cfg.lowThresholdBp, 10000);
    if (sget(store, 'amt', d.slot, d.id) >= floorAmt) {
      continue;
    }
    const attaches = attachesFor(d.id);
    if (attaches.length === 0) {
      continue;
    }
    deliverDemandToTarget(
      env,
      ctx,
      store,
      topo,
      state,
      full,
      fullB,
      outF,
      capOut,
      red,
      nodeLoads,
      d,
      attaches,
      floorAmt,
    );
  }

  // Pass 2 (lifeline top-up to 100%) and final unmet accounting.
  sortLifeline();
  for (const d of lifeline) {
    const attaches = attachesFor(d.id);
    if (attaches.length === 0) {
      sset(store, 'unmet', d.slot, d.id, UNMET_NOT_COVERED);
      state.unmet[UNMET_NOT_COVERED] = (state.unmet[UNMET_NOT_COVERED] ?? 0) + 1;
      continue;
    }
    const cap = sget(store, 'cap', d.slot, d.id);
    const failure = deliverDemandToTarget(
      env,
      ctx,
      store,
      topo,
      state,
      full,
      fullB,
      outF,
      capOut,
      red,
      nodeLoads,
      d,
      attaches,
      cap,
    );
    finalizeDemandUnmet(ctx, store, state, d, failure);
  }

  // Non-lifeline classes (construction, production, reserve) keep FIFO order.
  rankDemands(rest, state.priorities);
  for (const d of rest) {
    const attaches = attachesFor(d.id);
    if (attaches.length === 0) {
      sset(store, 'unmet', d.slot, d.id, UNMET_NOT_COVERED);
      state.unmet[UNMET_NOT_COVERED] = (state.unmet[UNMET_NOT_COVERED] ?? 0) + 1;
      continue;
    }
    const cap = sget(store, 'cap', d.slot, d.id);
    const failure = deliverDemandToTarget(
      env,
      ctx,
      store,
      topo,
      state,
      full,
      fullB,
      outF,
      capOut,
      red,
      nodeLoads,
      d,
      attaches,
      cap,
    );
    finalizeDemandUnmet(ctx, store, state, d, failure);
  }
}

function allocateInbound(
  env: LogisticsEnv,
  ctx: SystemContext,
  store: CargoView,
  topo: FactionTopo,
  state: FactionState,
  full: BudgetTree,
  fullB: readonly number[],
  inF: DirFlow,
  capIn: readonly number[],
  red: readonly number[],
  nodeLoads: readonly number[],
  faction: number,
): void {
  const { dirt } = env;
  const pos = ctx.read(Position);
  for (const e of collectExports(ctx, store, faction)) {
    const attaches = ctx.has(Position, e.id as EntityId)
      ? candidateAttaches(env, ctx, topo, e.id, pos.x[e.id] ?? 0, pos.y[e.id] ?? 0)
      : (() => {
          const single = env.attachOf(ctx, topo, e.id, 0, 0);
          return single === null ? [] : [single];
        })();
    if (attaches.length === 0) {
      sset(store, 'unmet', e.slot, e.id, UNMET_NOT_COVERED);
      state.unmetExport[UNMET_NOT_COVERED] = (state.unmetExport[UNMET_NOT_COVERED] ?? 0) + 1;
      continue;
    }

    let failure: DeliveryFailure = { unmet: UNMET_NONE, bottleneckId: 0 };
    for (const attach of attaches) {
      if (sget(store, 'amt', e.slot, e.id) <= 0) {
        break;
      }
      while (sget(store, 'amt', e.slot, e.id) > 0) {
        const tree = flowTree(inF, topo, true);
        if (tree.reachable[attach.node] !== 1) {
          if (full.reachable[attach.node] === 1) {
            const broke = firstBrokePayer(topo, full, attach.node, true, inF.budgets);
            failure = pickBetterFailure(
              failure,
              UNMET_NO_CAPACITY,
              topo.nodes[broke < 0 ? attach.node : broke]?.id ?? 0,
            );
          } else {
            failure = pickBetterFailure(
              failure,
              UNMET_DISCONNECTED,
              topo.nodes[attach.node]?.id ?? 0,
            );
          }
          break;
        }
        const path = treePath(topo, tree, attach.node, true);
        if (path === null) {
          failure = pickBetterFailure(
            failure,
            UNMET_DISCONNECTED,
            topo.nodes[attach.node]?.id ?? 0,
          );
          break;
        }
        const { capQ, bneck, intercepted } = pathAllocationCap(
          topo,
          inF,
          capIn,
          red,
          path,
          attach,
          nodeLoads,
          dirt,
        );
        const q = Math.min(sget(store, 'amt', e.slot, e.id), capQ);
        if (q <= 0) {
          failure = pickBetterFailure(
            failure,
            intercepted ? UNMET_INTERCEPTED : UNMET_NO_CAPACITY,
            topo.nodes[bneck]?.id ?? 0,
          );
          break;
        }
        sset(store, 'amt', e.slot, e.id, sget(store, 'amt', e.slot, e.id) - q);
        state.stock[e.cargo] = (state.stock[e.cargo] ?? 0) + q;
        for (const { payer, link } of path) {
          const l = topo.links[link];
          if (l === undefined) {
            continue;
          }
          chargeLink(inF, fullB, payer, link, travelCost(l.cost, q, nodeLoads[payer] ?? 1, l.m), q);
        }
        if (attach.lastMile > 0) {
          chargeLastMile(
            inF,
            attach.node,
            travelCost(attach.lastMile, q, nodeLoads[attach.node] ?? 1, dirt),
          );
        }
      }
    }

    if (sget(store, 'amt', e.slot, e.id) <= 0) {
      sset(store, 'unmet', e.slot, e.id, UNMET_NONE);
    } else {
      const unmet = failure.unmet === UNMET_NONE ? UNMET_NO_CAPACITY : failure.unmet;
      sset(store, 'unmet', e.slot, e.id, unmet);
      state.unmetExport[unmet] = (state.unmetExport[unmet] ?? 0) + 1;
      if ((store.bottleneck[e.id] ?? 0) === 0 && failure.bottleneckId > 0) {
        const bh = ctx.handleOf(failure.bottleneckId as EntityId);
        store.bottleneck[e.id] = bh === null ? 0 : Number(bh);
      }
    }
  }
}

function syncEnergyModifiers(
  env: LogisticsEnv,
  ctx: SystemContext,
  store: CargoView,
  faction: number,
): void {
  const { cfg, energyIdx, lowW, emptyW, powerOutW } = env;
  if (energyIdx < 0) {
    return;
  }
  const fac = ctx.read(Faction);
  for (const id of ctx.query([CargoStore, Faction], OPERATIONAL_EXCLUDE)) {
    if ((fac.id[id] ?? 0) !== faction) {
      continue;
    }
    // Scope to non-export lifeline energy slots only so depots, power plants,
    // factories and mines never catch MoveSpeed or PowerOut penalties.
    let eSlot = -1;
    for (let i = 0; i < CARGO_SLOTS; i++) {
      if (
        sget(store, 'cargo', i, id) === energyIdx &&
        sget(store, 'cls', i, id) === 0 &&
        (sget(store, 'flags', i, id) & SLOT_EXPORT) === 0 &&
        sget(store, 'cap', i, id) > 0
      ) {
        eSlot = i;
        break;
      }
    }
    if (eSlot < 0) {
      continue;
    }
    const eid = id as EntityId;
    const handle = ctx.handleOf(eid);
    if (handle === null) {
      continue;
    }
    const amt = sget(store, 'amt', eSlot, id);
    const cap = sget(store, 'cap', eSlot, id);
    const empty = amt === 0;
    const low = !empty && amt < floorDiv(cap * cfg.lowThresholdBp, 10000);

    if (ctx.has(Mover, eid)) {
      if (empty) {
        if (!ctx.has(EnergyEmptyModifier, eid)) {
          ctx.addComponent(emptyW, handle, { value: cfg.emptySpeedBp });
        } else if ((ctx.read(EnergyEmptyModifier).value[id] ?? 0) !== cfg.emptySpeedBp) {
          ctx.write(emptyW).value[id] = cfg.emptySpeedBp;
        }
      } else if (ctx.has(EnergyEmptyModifier, eid)) {
        ctx.removeComponent(emptyW, handle);
      }
      if (low && !ctx.has(EnergyLowModifier, eid)) {
        ctx.addComponent(lowW, handle, { value: cfg.lowSpeedBp });
      } else if (!low && ctx.has(EnergyLowModifier, eid)) {
        ctx.removeComponent(lowW, handle);
      }
    }

    if (env.hasWeapon(ctx, eid)) {
      if (empty && !ctx.has(PowerOutModifier, eid)) {
        ctx.addComponent(powerOutW, handle, { value: -10000 });
      } else if (!empty && ctx.has(PowerOutModifier, eid)) {
        ctx.removeComponent(powerOutW, handle);
      }
    }
  }
}

export function runCycle(env: LogisticsEnv, ctx: SystemContext, faction: number): void {
  const { cfg, healthBp, cargoW } = env;
  const topo = env.topos.get(faction);
  const state = env.stateOf(faction);
  state.unmet.fill(0);
  state.unmetExport.fill(0);
  if (topo === undefined) {
    return;
  }
  const store = ctx.write(cargoW);
  applySlotRates(ctx, store, faction, ctx.tick);

  // Per-node budgets (outbound and inbound are independent).
  const eff = topo.nodes.map((n) =>
    effectiveVehicles(n.vehicles, healthBp(ctx, n.id as EntityId), cfg.hpBandsBp),
  );
  const fullB = eff.map((v) => v * cfg.vehicleTravelPerCycle);
  const outF = newFlow(fullB, topo.links.length);
  const inF = newFlow(fullB, topo.links.length);
  // Full-graph tree: reachability, bottleneck paths, link-payer direction.
  const full = fullTree(topo);
  // Corridor interception: per-link quota reduction in bp this cycle.
  const red = interceptReductions(env, ctx, topo, faction as FactionId);
  const nodeLoads = topo.nodes.map((n) =>
    Math.max(1, ctx.stat(LogisticsLoad, n.id as EntityId, cfg.vehicleLoadMilli)),
  );
  const capOut = linkVolumeCaps(topo, full, fullB, red, nodeLoads, false);
  const capIn = linkVolumeCaps(topo, full, fullB, red, nodeLoads, true);

  allocateOutbound(
    env,
    ctx,
    store,
    topo,
    state,
    full,
    fullB,
    outF,
    capOut,
    red,
    nodeLoads,
    faction,
  );
  allocateInbound(env, ctx, store, topo, state, full, fullB, inF, capIn, red, nodeLoads, faction);
  syncEnergyModifiers(env, ctx, store, faction);

  // Link utilization bookkeeping.
  const outU = utilization(outF, topo, full, fullB, false);
  const inU = utilization(inF, topo, full, fullB, true);
  state.outBp = outU.bp;
  state.outSat = outU.sat;
  state.inBp = inU.bp;
  state.inSat = inU.sat;
  // Per-link quota (full-budget capacity, interception applied) and the
  // volume actually carried this cycle, per direction.
  state.quotaOut = capOut;
  state.quotaIn = capIn;
  state.volOut = outF.vol;
  state.volIn = inF.vol;
  state.intercept = red;
}
