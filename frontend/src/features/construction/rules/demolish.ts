// Pure demolition/cancellation rules: footprint centering, salvage refund
// calculation, and selection classification shared by sim and client UI.
import type { ContentDb, ResolvedStructure } from '../../../content/index';
import { snapshotFactionStat, type Snapshot } from '../../../core/index';
import {
  BuildCost,
  STATE_BLUEPRINT,
  STATE_OPERATIONAL,
  STATE_SITE,
  STATE_WAITING,
  SalvageRate,
  type ConstructionStructures,
  type RoadWorks,
} from '../protocol';

// Top-left cell of a footprint centered on (groundX, groundY).
export function centeredFootprint(
  groundX: number,
  groundY: number,
  footprint: { w: number; h: number },
): { x: number; y: number } {
  return {
    x: Math.floor(groundX - footprint.w / 2),
    y: Math.floor(groundY - footprint.h / 2),
  };
}

const BASIS_POINTS_ONE = 10000;
const MAX_CARGO_MILLI = 2_000_000_000n;

// Refund slots for a demolished building: build cost x paidCostBp x salvageBp
// (scaled by SalvageRate and capped at maxPaid when snapshot is given).
export function demolishRefund(
  kind: ResolvedStructure,
  snapshot?: Snapshot | null,
  faction?: number,
  paidCostBp?: number,
): { cargo: number; milli: number }[] {
  const bp = kind.build?.salvageBp ?? 0;
  const f = faction ?? snapshot?.observer;
  const hasSnapshot = snapshot !== undefined && snapshot !== null && f !== undefined;
  const costScaleBp =
    paidCostBp !== undefined
      ? paidCostBp
      : hasSnapshot
        ? snapshotFactionStat(snapshot, f, BuildCost, BASIS_POINTS_ONE, kind.tags)
        : BASIS_POINTS_ONE;
  return (kind.build?.cost ?? [])
    .map((c) => {
      const paidBig = (BigInt(c.milli) * BigInt(costScaleBp)) / 10000n;
      const maxPaid = Number(
        paidBig <= 0n ? 0n : paidBig >= MAX_CARGO_MILLI ? MAX_CARGO_MILLI : paidBig,
      );
      const baseSalvage = Number((BigInt(maxPaid) * BigInt(bp)) / 10000n);
      const scaled = hasSnapshot
        ? snapshotFactionStat(snapshot, f, SalvageRate, baseSalvage, kind.tags)
        : baseSalvage;
      return { cargo: c.cargo, milli: Math.min(scaled, maxPaid) };
    })
    .filter((c) => c.milli > 0);
}

// Result of classifying a selection for cancellation or demolition.
type CancelClassification = {
  cancellable: number[];
  operational: number[];
  refunds: { cargo: number; milli: number }[];
};

// Classify selected handles into cancellable targets, operational buildings
// that require demolition confirmation, and aggregated demolition refunds.
export function classifyCancelSelection(
  db: ContentDb,
  structures: ConstructionStructures | null,
  roadWorks: RoadWorks | null,
  observer: number,
  targets: Iterable<number>,
  snapshot?: Snapshot | null,
): CancelClassification {
  const roadSegments = new Set<number>();
  if (roadWorks !== null) {
    for (let i = 0; i < roadWorks.segments.handles.length; i++) {
      const h = roadWorks.segments.handles[i];
      if (h !== undefined) {
        roadSegments.add(h);
      }
    }
  }

  const structureRows = new Map<number, number>();
  if (structures !== null) {
    for (let i = 0; i < structures.handles.length; i++) {
      const h = structures.handles[i];
      if (h !== undefined) {
        structureRows.set(h, i);
      }
    }
  }

  const cancellable: number[] = [];
  const operational: number[] = [];
  const refundByCargo = new Map<number, number>();

  for (const h of new Set(targets)) {
    if (roadSegments.has(h)) {
      cancellable.push(h);
      continue;
    }
    if (structures === null) {
      continue;
    }
    const row = structureRows.get(h);
    if (row === undefined || (structures.faction[row] ?? -1) !== observer) {
      continue;
    }
    const state = structures.state[row] ?? -1;
    if (state === STATE_BLUEPRINT || state === STATE_WAITING) {
      cancellable.push(h);
      continue;
    }
    const kind = db.structures.byIndex(structures.kind[row] ?? 0);
    if (kind?.build === undefined) {
      continue;
    }
    if (state === STATE_SITE) {
      cancellable.push(h);
    } else if (state === STATE_OPERATIONAL) {
      cancellable.push(h);
      operational.push(h);
      const rowPaidBp = structures.paidCostBp[row] ?? BASIS_POINTS_ONE;
      for (const r of demolishRefund(kind, snapshot, observer, rowPaidBp)) {
        refundByCargo.set(r.cargo, (refundByCargo.get(r.cargo) ?? 0) + r.milli);
      }
    }
  }

  const refunds = [...refundByCargo.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([cargo, milli]) => ({ cargo, milli }));

  return { cancellable, operational, refunds };
}
