// Runtime cascading service coverage and live-energy resupply queries
// (ADR 0066): resolves all covering operational nodes ordered by
// (lastMile, node.id) using `topo.multiCovered` for O(1) single-node fast paths.
import type { EntityId } from '../../../core/index';
import type { SystemContext } from '../../../kernel/index';
import { CARGO_RESERVE } from '../protocol';
import { CARGO_SLOTS, CargoStore, FixedAttach, LogisticsNode, SiteStore } from './components';
import type { Attach, LogisticsEnv } from './env';
import { sget } from './slots';
import type { FactionTopo } from './topology';

export function candidateAttaches(
  env: LogisticsEnv,
  ctx: SystemContext,
  topo: FactionTopo,
  id: number,
  px: number,
  py: number,
): Attach[] {
  const primary = env.attachOf(ctx, topo, id, px, py);
  if (primary === null) {
    return [];
  }
  // FixedAttach, operational self-nodes, and under-construction sites bind
  // strictly to one structural attach target.
  const eid = id as EntityId;
  if (
    ctx.has(FixedAttach, eid) ||
    (ctx.has(SiteStore, eid) && ctx.has(LogisticsNode, eid)) ||
    topo.nodes.some((n) => n.id === id)
  ) {
    return [primary];
  }
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  if (ix < 0 || iy < 0 || ix >= env.terrain.width || iy >= env.terrain.height) {
    return [primary];
  }
  const cell = iy * env.terrain.width + ix;
  if ((topo.multiCovered[cell] ?? 0) === 0) {
    return [primary];
  }
  const cx = ix + 0.5;
  const cy = iy + 0.5;
  const list: Attach[] = [];
  for (let i = 0; i < topo.nodes.length; i++) {
    const node = topo.nodes[i];
    if (node === undefined || node.service <= 0) {
      continue;
    }
    const dx = cx - node.x;
    const dy = cy - node.y;
    if (Math.abs(dx) > node.service || Math.abs(dy) > node.service) {
      continue;
    }
    const d2 = dx * dx + dy * dy;
    if (d2 <= node.service * node.service) {
      list.push({ node: i, lastMile: Math.floor(Math.sqrt(d2) * 10) });
    }
  }
  list.sort(
    (a, b) =>
      a.lastMile - b.lastMile || (topo.nodes[a.node]?.id ?? 0) - (topo.nodes[b.node]?.id ?? 0),
  );
  return list.length > 0 ? list : [primary];
}

export function nodeCanSupplyEnergy(
  env: LogisticsEnv,
  ctx: SystemContext,
  topo: FactionTopo,
  nodeIdx: number,
  lastMile: number,
): boolean {
  const node = topo.nodes[nodeIdx];
  if (node === undefined) {
    return false;
  }
  if (node.vehicles <= 0 && lastMile > 0) {
    return false;
  }
  if ((topo.warehouseReachable[nodeIdx] ?? 0) === 1) {
    return true;
  }
  const nodeId = node.id as EntityId;
  if (!ctx.has(CargoStore, nodeId)) {
    return false;
  }
  const store = ctx.read(CargoStore);
  for (let i = 0; i < CARGO_SLOTS; i++) {
    if (
      sget(store, 'cargo', i, node.id) === env.energyIdx &&
      sget(store, 'cls', i, node.id) === CARGO_RESERVE &&
      sget(store, 'amt', i, node.id) > 0
    ) {
      return true;
    }
  }
  return false;
}

export function isCellResupplyLive(
  env: LogisticsEnv,
  ctx: SystemContext,
  topo: FactionTopo,
  x: number,
  y: number,
): boolean {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  if (ix < 0 || iy < 0 || ix >= env.terrain.width || iy >= env.terrain.height) {
    return false;
  }
  const cell = iy * env.terrain.width + ix;
  if ((topo.covered[cell] ?? 0) === 0) {
    return false;
  }
  const n0 = topo.attach[cell] ?? -1;
  if (n0 >= 0 && nodeCanSupplyEnergy(env, ctx, topo, n0, topo.attachCost[cell] ?? 0)) {
    return true;
  }
  if ((topo.multiCovered[cell] ?? 0) === 0) {
    return false;
  }
  const cx = ix + 0.5;
  const cy = iy + 0.5;
  for (let i = 0; i < topo.nodes.length; i++) {
    if (i === n0) {
      continue;
    }
    const node = topo.nodes[i];
    if (node === undefined || node.service <= 0) {
      continue;
    }
    const dx = cx - node.x;
    const dy = cy - node.y;
    if (Math.abs(dx) > node.service || Math.abs(dy) > node.service) {
      continue;
    }
    const d2 = dx * dx + dy * dy;
    if (d2 <= node.service * node.service) {
      if (nodeCanSupplyEnergy(env, ctx, topo, i, Math.floor(Math.sqrt(d2) * 10))) {
        return true;
      }
    }
  }
  return false;
}
