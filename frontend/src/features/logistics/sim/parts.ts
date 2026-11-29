// Spawn-part factories injected into other features' spawn sites: units
// get their store profile (e.g. the robot's lifeline battery) and the
// construction site/complete phases get node + store components.
import type { ResolvedStoreProfile, ResolvedStructure, ResolvedUnit } from '../../../content/index';
import type { ComponentRef, SpawnInit } from '../../../kernel/index';
import { Position } from '../../movement/sim/index';
import {
  CARGO_CONSTRUCTION,
  MAX_CARGO_MILLI,
  SLOT_EXPORT,
  SLOT_SITE,
  SLOT_SPAWN_FILLED,
} from '../protocol';
import {
  CARGO_SLOTS,
  CargoStore,
  EMPTY_CARGO,
  FixedAttach,
  Interceptor,
  LogisticsNode,
  SiteStore,
} from './components';
import { fixedAttachInit } from './roads';

type Part = readonly [ComponentRef, Record<string, number>?];

const MAX_CARGO_MILLI_BIG = BigInt(MAX_CARGO_MILLI);

function clampCargoMilliBig(v: bigint): number {
  return Number(v > MAX_CARGO_MILLI_BIG ? MAX_CARGO_MILLI_BIG : v < 0n ? 0n : v);
}

function clampCargoMilli(v: number): number {
  if (!Number.isFinite(v) || v <= 0) {
    return 0;
  }
  const t = Math.trunc(v);
  return t > MAX_CARGO_MILLI ? MAX_CARGO_MILLI : t;
}

function cargoStoreInit(
  profiles: readonly ResolvedStoreProfile[],
  opts: { filled: boolean; site: boolean; tick: number },
): Record<string, number> {
  const values: Record<string, number> = { bottleneck: 0 };
  for (let i = 0; i < CARGO_SLOTS; i++) {
    const p = profiles[i];
    const isExport = p?.export === true;
    const baseCap = p?.capacityMilli ?? 0;
    const spawnFilled = opts.filled && p !== undefined && !isExport && baseCap > 0;
    const amt = opts.filled ? baseCap : 0;
    values[`cargo${i}`] = p === undefined ? EMPTY_CARGO : p.cargo;
    values[`baseCap${i}`] = baseCap;
    values[`cap${i}`] = baseCap;
    values[`amt${i}`] = amt;
    values[`cls${i}`] = p?.cls ?? 0;
    values[`flags${i}`] =
      (isExport ? SLOT_EXPORT : 0) |
      (opts.site ? SLOT_SITE : 0) |
      (spawnFilled ? SLOT_SPAWN_FILLED : 0);
    // since = tick + 1 (0 = none): every slot spawned non-full is an open
    // demand from birth, except export buffers which carry no demand.
    values[`since${i}`] = p !== undefined && !isExport && amt < baseCap ? opts.tick + 1 : 0;
    values[`rate${i}`] = p?.rateMilliPerCycle ?? 0;
    values[`unmet${i}`] = 0;
  }
  return values;
}

// A unit's declared store profile becomes its CargoStore; the robot's
// lifeline battery (energy 60, −0.05/s) is defined in the pack. Units
// with an `interceptor` content block also get the E2 corridor
// interception component.
export function unitParts(unit: ResolvedUnit): SpawnInit {
  const init: Part[] = [];
  const stores = unit.stores ?? [];
  if (stores.length > 0) {
    init.push([CargoStore, cargoStoreInit(stores, { filled: true, site: false, tick: 0 })]);
  }
  if (unit.interceptor !== undefined) {
    init.push([Interceptor, { strengthBp: unit.interceptor.strengthBp }]);
  }
  return init;
}

// Site-phase store init: one empty slot per build-cost cargo, class
// construction so it competes with other construction demands.
// baseCap is 0 so CargoCapacity epoch sync never alters build-site slots.
function siteStoreInit(
  kind: ResolvedStructure,
  tick: number,
  costScaleBp = 10000,
): Record<string, number> {
  const cost = kind.build?.cost ?? [];
  const values: Record<string, number> = { bottleneck: 0 };
  for (let i = 0; i < CARGO_SLOTS; i++) {
    const c = cost[i];
    const capBig =
      c === undefined
        ? 0n
        : (BigInt(Math.trunc(c.milli)) * BigInt(Math.trunc(costScaleBp))) / 10000n;
    const cap = clampCargoMilliBig(capBig);
    values[`cargo${i}`] = c === undefined ? EMPTY_CARGO : c.cargo;
    values[`baseCap${i}`] = 0;
    values[`cap${i}`] = cap;
    values[`amt${i}`] = 0;
    values[`cls${i}`] = c === undefined ? 0 : CARGO_CONSTRUCTION;
    values[`flags${i}`] = c === undefined ? 0 : SLOT_SITE;
    values[`since${i}`] = cap > 0 ? tick + 1 : 0;
    values[`rate${i}`] = 0;
    values[`unmet${i}`] = 0;
  }
  return values;
}

// A CargoStore whose filled slots are pure export buffers (cargo, amt =
// cap = refund, export flag, since = tick + 1). Used by construction's
// salvage piles so the store layout stays logistics-owned.
// baseCap is 0 so CargoCapacity epoch sync never alters salvage piles.
export function exportStoreInit(
  refunds: readonly { cargo: number; milli: number }[],
  tick: number,
): Record<string, number> {
  const values: Record<string, number> = { bottleneck: 0 };
  for (let i = 0; i < CARGO_SLOTS; i++) {
    const r = refunds[i];
    const milli = r === undefined ? 0 : clampCargoMilli(r.milli);
    values[`cargo${i}`] = r === undefined ? EMPTY_CARGO : r.cargo;
    values[`baseCap${i}`] = 0;
    values[`cap${i}`] = milli;
    values[`amt${i}`] = milli;
    values[`cls${i}`] = 0;
    values[`flags${i}`] = r === undefined ? 0 : SLOT_EXPORT;
    values[`since${i}`] = r === undefined ? 0 : tick + 1;
    values[`rate${i}`] = 0;
    values[`unmet${i}`] = 0;
  }
  return values;
}

// Structure spawn parts for the two phases. `site` places a SiteStore
// marker with one demand slot per build cost cargo; `complete` places
// the operational store profile. The node sits at the footprint centre.
export function structureParts(
  kind: ResolvedStructure,
  x: number,
  y: number,
  phase: 'site' | 'complete',
  tick: number,
  costScaleBp = 10000,
): SpawnInit {
  const init: Part[] = [[Position, { x: x + kind.footprint.w / 2, y: y + kind.footprint.h / 2 }]];
  if (kind.node !== undefined) {
    init.push([
      LogisticsNode,
      {
        connect: kind.node.connect,
        service: kind.node.service,
        vehicles: kind.node.vehicles,
        warehouse: kind.node.warehouse ? 1 : 0,
        w: kind.footprint.w,
        h: kind.footprint.h,
      },
    ]);
  }
  init.push([
    CargoStore,
    phase === 'site'
      ? siteStoreInit(kind, tick, costScaleBp)
      : cargoStoreInit(kind.stores ?? [], { filled: false, site: false, tick }),
  ]);
  if (phase === 'site') {
    init.push([SiteStore, { kind: kind.index, converted: 0 }]);
  }
  return init;
}

// Road-segment parts (E1): construction-class site slots for the
// segment's material cost and a FixedAttach pinning it to the project's
// upstream node. Structural param type — the full desc lives in
// construction's protocol (no cross-feature type import).
export function roadSegmentParts(
  desc: { cost: readonly { cargo: number; milli: number }[]; node: number; lastMile: number },
  tick: number,
): SpawnInit {
  const values: Record<string, number> = { bottleneck: 0 };
  for (let i = 0; i < CARGO_SLOTS; i++) {
    const c = desc.cost[i];
    values[`cargo${i}`] = c === undefined ? EMPTY_CARGO : c.cargo;
    values[`baseCap${i}`] = 0;
    values[`cap${i}`] = c?.milli ?? 0;
    values[`amt${i}`] = 0;
    values[`cls${i}`] = c === undefined ? 0 : CARGO_CONSTRUCTION;
    values[`flags${i}`] = c === undefined ? 0 : SLOT_SITE;
    values[`since${i}`] = c === undefined ? 0 : tick + 1;
    values[`rate${i}`] = 0;
    values[`unmet${i}`] = 0;
  }
  return [
    [CargoStore, values],
    [FixedAttach, fixedAttachInit(desc.node, desc.lastMile)],
  ];
}
