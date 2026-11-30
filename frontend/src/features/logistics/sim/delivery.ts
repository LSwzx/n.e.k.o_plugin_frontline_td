// Per-demand allocation primitives shared by cycle.ts (ADR 0025 / ADR 0066):
// bottleneck/interception attribution, trunk-first delivery across cascading
// candidate attaches, and local CARGO_RESERVE fallback.
import type { EntityId } from '../../../core/index';
import type { SystemContext } from '../../../kernel/index';
import {
  CARGO_RESERVE,
  SLOT_FROM_RESERVE,
  UNMET_DISCONNECTED,
  UNMET_INTERCEPTED,
  UNMET_NONE,
  UNMET_NO_CAPACITY,
  UNMET_NO_STOCK,
} from '../protocol';
import { INF, firstBrokePayer, qMax, travelCost, treePath, type BudgetTree } from './alloc';
import { CARGO_SLOTS, CargoStore } from './components';
import type { Attach, FactionState, LogisticsEnv } from './env';
import { chargeLastMile, chargeLink, flowTree, type Demand, type DirFlow } from './flow';
import { sget, sset, type CargoView } from './slots';
import type { FactionTopo } from './topology';

export interface DeliveryFailure {
  unmet: number;
  bottleneckId: number;
}

const UNMET_RANK: readonly number[] = [
  0, // UNMET_NONE
  0, // UNMET_NOT_COVERED
  4, // UNMET_NO_STOCK
  1, // UNMET_DISCONNECTED
  2, // UNMET_NO_CAPACITY
  3, // UNMET_INTERCEPTED
];

export function pickBetterFailure(
  cur: DeliveryFailure,
  unmet: number,
  bneckId: number,
): DeliveryFailure {
  const curRank = UNMET_RANK[cur.unmet] ?? 0;
  const nextRank = UNMET_RANK[unmet] ?? 0;
  return nextRank > curRank ? { unmet, bottleneckId: bneckId } : cur;
}

export function pathAllocationCap(
  topo: FactionTopo,
  flow: DirFlow,
  capDir: readonly number[],
  red: readonly number[],
  path: readonly { payer: number; link: number }[],
  attach: Attach,
  nodeLoads: readonly number[],
  dirt: number,
): { capQ: number; bneck: number; intercepted: boolean } {
  let capQ = INF;
  let bneck = attach.node;
  let intercepted = false;
  for (const { payer, link } of path) {
    const l = topo.links[link];
    if (l === undefined) {
      continue;
    }
    // Cap this allocation at the payer's remaining budget share AND
    // the link's remaining intercepted volume for the cycle.
    const payerQ = qMax(flow.budgets[payer] ?? 0, l.cost, nodeLoads[payer] ?? 1, l.m);
    const linkLeft = Math.max(0, (capDir[link] ?? 0) - (flow.vol[link] ?? 0));
    const qm = Math.min(payerQ, linkLeft);
    if (qm < capQ) {
      capQ = qm;
      bneck = payer;
      intercepted = (red[link] ?? 0) > 0 && linkLeft < payerQ;
    }
  }
  if (attach.lastMile > 0) {
    const qm = qMax(
      flow.budgets[attach.node] ?? 0,
      attach.lastMile,
      nodeLoads[attach.node] ?? 1,
      dirt,
    );
    if (qm < capQ) {
      capQ = qm;
      bneck = attach.node;
      intercepted = false;
    }
  }
  return { capQ, bneck, intercepted };
}

export function deliverDemandToTarget(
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
  d: Demand,
  attaches: readonly Attach[],
  targetAmt: number,
): DeliveryFailure {
  const { dirt } = env;
  let failure: DeliveryFailure = { unmet: UNMET_NONE, bottleneckId: 0 };
  let need = targetAmt - sget(store, 'amt', d.slot, d.id);
  if (need <= 0) {
    return failure;
  }

  // Stage A: exhaust trunk routes from warehouse across all covering nodes
  // before touching any local reserve.
  let outOfStock = false;
  for (const attach of attaches) {
    if (need <= 0 || outOfStock) {
      break;
    }
    while (need > 0) {
      if ((state.stock[d.cargo] ?? 0) <= 0) {
        if (full.reachable[attach.node] === 1) {
          failure = pickBetterFailure(failure, UNMET_NO_STOCK, 0);
          outOfStock = true;
        } else {
          failure = pickBetterFailure(
            failure,
            UNMET_DISCONNECTED,
            topo.nodes[attach.node]?.id ?? 0,
          );
        }
        break;
      }
      const tree = flowTree(outF, topo, false);
      if (tree.reachable[attach.node] !== 1) {
        if (full.reachable[attach.node] === 1) {
          const broke = firstBrokePayer(topo, full, attach.node, false, outF.budgets);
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
      const path = treePath(topo, tree, attach.node, false);
      if (path === null) {
        failure = pickBetterFailure(failure, UNMET_DISCONNECTED, topo.nodes[attach.node]?.id ?? 0);
        break;
      }
      const { capQ, bneck, intercepted } = pathAllocationCap(
        topo,
        outF,
        capOut,
        red,
        path,
        attach,
        nodeLoads,
        dirt,
      );
      const q = Math.min(need, capQ, state.stock[d.cargo] ?? 0);
      if (q <= 0) {
        failure = pickBetterFailure(
          failure,
          intercepted ? UNMET_INTERCEPTED : UNMET_NO_CAPACITY,
          topo.nodes[bneck]?.id ?? 0,
        );
        break;
      }
      sset(store, 'amt', d.slot, d.id, sget(store, 'amt', d.slot, d.id) + q);
      state.stock[d.cargo] = (state.stock[d.cargo] ?? 0) - q;
      need -= q;
      for (const { payer, link } of path) {
        const l = topo.links[link];
        if (l === undefined) {
          continue;
        }
        chargeLink(outF, fullB, payer, link, travelCost(l.cost, q, nodeLoads[payer] ?? 1, l.m), q);
      }
      if (attach.lastMile > 0) {
        chargeLastMile(
          outF,
          attach.node,
          travelCost(attach.lastMile, q, nodeLoads[attach.node] ?? 1, dirt),
        );
      }
    }
  }

  // Stage B: reserve fallback across all covering nodes, paying last mile only.
  for (const attach of attaches) {
    if (need <= 0) {
      break;
    }
    const nodeId = topo.nodes[attach.node]?.id;
    if (nodeId === undefined || !ctx.has(CargoStore, nodeId as EntityId)) {
      continue;
    }
    for (let i = 0; i < CARGO_SLOTS && need > 0; i++) {
      if (nodeId === d.id && i === d.slot) {
        continue;
      }
      if (sget(store, 'cargo', i, nodeId) !== d.cargo) {
        continue;
      }
      if (sget(store, 'cls', i, nodeId) !== CARGO_RESERVE) {
        continue;
      }
      const avail = sget(store, 'amt', i, nodeId);
      if (avail <= 0) {
        continue;
      }
      const qm =
        attach.lastMile > 0
          ? qMax(outF.budgets[attach.node] ?? 0, attach.lastMile, nodeLoads[attach.node] ?? 1, dirt)
          : INF;
      const q2 = Math.min(need, avail, qm);
      if (q2 <= 0) {
        failure = pickBetterFailure(failure, UNMET_NO_CAPACITY, nodeId);
        continue;
      }
      sset(store, 'amt', i, nodeId, avail - q2);
      sset(store, 'amt', d.slot, d.id, sget(store, 'amt', d.slot, d.id) + q2);
      sset(store, 'flags', d.slot, d.id, sget(store, 'flags', d.slot, d.id) | SLOT_FROM_RESERVE);
      if (attach.lastMile > 0) {
        chargeLastMile(
          outF,
          attach.node,
          travelCost(attach.lastMile, q2, nodeLoads[attach.node] ?? 1, dirt),
        );
      }
      need -= q2;
    }
  }

  return failure;
}

export function finalizeDemandUnmet(
  ctx: SystemContext,
  store: CargoView,
  state: FactionState,
  d: Demand,
  failure: DeliveryFailure,
): void {
  const cap = sget(store, 'cap', d.slot, d.id);
  const amt = sget(store, 'amt', d.slot, d.id);
  if (amt >= cap) {
    sset(store, 'unmet', d.slot, d.id, UNMET_NONE);
    return;
  }
  const unmet = failure.unmet === UNMET_NONE ? UNMET_NO_STOCK : failure.unmet;
  sset(store, 'unmet', d.slot, d.id, unmet);
  state.unmet[unmet] = (state.unmet[unmet] ?? 0) + 1;
  if ((store.bottleneck[d.id] ?? 0) === 0 && failure.bottleneckId > 0) {
    const bh = ctx.handleOf(failure.bottleneckId as EntityId);
    store.bottleneck[d.id] = bh === null ? 0 : Number(bh);
  }
}
