// ADR 0066 logistics rules: two-pass lifeline triage (30% floor before
// top-up), FIFO preservation for non-lifeline classes, overlapping node
// cascading (trunk-first then local reserve fallback, symmetric inbound),
// multi-slot bottleneck preservation, and failure-reason ranking.
import { describe, expect, it } from 'vitest';
import { CARGO_CONSTRUCTION, CARGO_PRODUCTION, CARGO_RESERVE, SLOT_EXPORT } from '../protocol';
import {
  CYCLE,
  ENERGY,
  F1,
  consumerParts,
  makeWorld,
  nodeParts,
  run,
  storeInit,
} from './test-world';
import { DB } from './test-world';

const AMMO = DB.cargos.byId('frontline_td:ammo')?.index ?? -1;
const W = 80;
const H = 40;
const FLAT = Array.from({ length: H }, () => '.'.repeat(W));
const WAREHOUSE = { connect: 600, service: 10, vehicles: 20, warehouse: true };

describe('logistics triage and cascading coverage (ADR 0066)', () => {
  it('lifeline two-pass triage wakes a 0% consumer to 30% before topping an 80% consumer to 100%', () => {
    // Warehouse covers both directly (lastMile > 0) with only 6 units in stock:
    // unit A has 16/20 (80%, older request since=1), unit B has 0/20 (0%, newer since=5).
    // Pass 1 brings B up to 30% (6 units -> full stock); FIFO would have given 4 to A first.
    const w = makeWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(10, 10, WAREHOUSE) },
        {
          parts: consumerParts(
            12,
            10,
            storeInit([{ cargo: ENERGY, cap: 20_000, amt: 16_000, cls: 0, since: 1 }]),
          ),
        },
        {
          parts: consumerParts(
            13,
            10,
            storeInit([{ cargo: ENERGY, cap: 20_000, amt: 0, cls: 0, since: 5 }]),
          ),
        },
      ],
      starts: [{ faction: F1, stock: new Map([[ENERGY, 6]]) }],
    });
    run(w.sim, CYCLE);
    expect(w.inspect(1)?.slots[0]?.amount).toBe(16_000);
    expect(w.inspect(1)?.slots[0]?.unmet).toBe('no_stock');
    expect(w.inspect(2)?.slots[0]?.amount).toBe(6_000);
    expect(w.inspect(2)?.slots[0]?.unmet).toBe('no_stock');
    // Each unmet lifeline slot counted exactly once across both passes.
    expect(w.network().unmet[2]).toBe(2);
  });

  it('lifeline two-pass triage also applies when drawing from isolated node CARGO_RESERVE', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [
        {
          parts: nodeParts(
            10,
            10,
            { connect: 5, service: 10, vehicles: 8 },
            storeInit([{ cargo: ENERGY, cap: 20_000, amt: 6_000, cls: CARGO_RESERVE }]),
          ),
        },
        {
          parts: consumerParts(
            12,
            10,
            storeInit([{ cargo: ENERGY, cap: 20_000, amt: 16_000, cls: 0, since: 1 }]),
          ),
        },
        {
          parts: consumerParts(
            13,
            10,
            storeInit([{ cargo: ENERGY, cap: 20_000, amt: 0, cls: 0, since: 5 }]),
          ),
        },
      ],
    });
    run(w.sim, CYCLE);
    expect(w.inspect(1)?.slots[0]?.amount).toBe(16_000);
    expect(w.inspect(2)?.slots[0]?.amount).toBe(6_000);
    expect(w.inspect(2)?.slots[0]?.fromReserve).toBe(true);
    expect(w.inspect(0)?.slots[0]?.amount).toBe(0);
  });

  it('construction and production preserve strict FIFO to 100% without 30% triage', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(10, 10, WAREHOUSE) },
        {
          parts: consumerParts(
            12,
            10,
            storeInit([
              { cargo: ENERGY, cap: 10_000, amt: 8_000, cls: CARGO_CONSTRUCTION, since: 1 },
            ]),
          ),
        },
        {
          parts: consumerParts(
            13,
            10,
            storeInit([{ cargo: ENERGY, cap: 10_000, amt: 0, cls: CARGO_CONSTRUCTION, since: 5 }]),
          ),
        },
        {
          parts: consumerParts(
            14,
            10,
            storeInit([{ cargo: ENERGY, cap: 10_000, amt: 0, cls: CARGO_PRODUCTION, since: 1 }]),
          ),
        },
      ],
      starts: [{ faction: F1, stock: new Map([[ENERGY, 2]]) }],
    });
    run(w.sim, CYCLE);
    expect(w.inspect(1)?.slots[0]?.amount).toBe(10_000);
    expect(w.inspect(2)?.slots[0]?.amount).toBe(0);
    expect(w.inspect(3)?.slots[0]?.amount).toBe(0);
  });

  it('overlapping cascade: serves from warehouse via secondary node before touching disconnected primary reserve', () => {
    // Nearest node (index 1, at x=24) is disconnected from warehouse (connect=5)
    // but holds emergency reserve (10u). Secondary node (index 2, at x=28) IS
    // connected to warehouse (x=4). Consumer at (25, 10) is nearer node 1, so it
    // must pull from warehouse via node 2 and leave node 1 reserve untouched.
    const w = makeWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 10, { connect: 300, service: 8, vehicles: 12, warehouse: true }) },
        {
          parts: nodeParts(
            24,
            10,
            { connect: 5, service: 6, vehicles: 8 },
            storeInit([{ cargo: ENERGY, cap: 20_000, amt: 10_000, cls: CARGO_RESERVE }]),
          ),
        },
        { parts: nodeParts(28, 10, { connect: 300, service: 8, vehicles: 8 }) },
        {
          parts: consumerParts(25, 10, storeInit([{ cargo: ENERGY, cap: 5_000, cls: 0 }])),
        },
      ],
      starts: [{ faction: F1, stock: new Map([[ENERGY, 20]]) }],
    });
    run(w.sim, CYCLE);
    expect(w.inspect(3)?.slots[0]?.amount).toBe(5_000);
    expect(w.inspect(3)?.slots[0]?.fromReserve).toBe(false);
    // Disconnected node emergency reserve remains untouched.
    expect(w.inspect(1)?.slots[0]?.amount).toBe(10_000);
    // Live connected node is reported in attachedNode.
    expect(w.inspect(3)?.attachedNode).toBe(Number(w.handles[2]));
  });

  it('overlapping reserve cascade (station + supply_depot): falls back across covering reserves and clears fromReserve on full idle cycle', () => {
    // Consumer at (25, 10) is closer to node 0 (energy reserve only, disconnected)
    // than node 1 (ammo reserve 10u, disconnected). Under trunk cut it draws
    // ammo from node 1's reserve and marks fromReserve=true; next cycle when idle
    // full it resets fromReserve=false and bottleneck=0.
    const w = makeWorld({
      rows: FLAT,
      entities: [
        {
          parts: nodeParts(
            24,
            10,
            { connect: 5, service: 6, vehicles: 8 },
            storeInit([{ cargo: ENERGY, cap: 20_000, amt: 10_000, cls: CARGO_RESERVE }]),
          ),
        },
        {
          parts: nodeParts(
            28,
            10,
            { connect: 5, service: 10, vehicles: 4 },
            storeInit([{ cargo: AMMO, cap: 20_000, amt: 10_000, cls: CARGO_RESERVE }]),
          ),
        },
        {
          parts: consumerParts(25, 10, storeInit([{ cargo: AMMO, cap: 5_000, cls: 0 }])),
        },
      ],
    });
    run(w.sim, CYCLE);
    expect(w.inspect(2)?.slots[0]?.amount).toBe(5_000);
    expect(w.inspect(2)?.slots[0]?.fromReserve).toBe(true);
    expect(w.inspect(1)?.slots[0]?.amount).toBe(5_000);

    // On the next cycle the slot is already full (idle), so stale flags clear.
    run(w.sim, CYCLE);
    expect(w.inspect(2)?.slots[0]?.fromReserve).toBe(false);
  });

  it('inbound symmetric cascade: ships exports via secondary connected node when nearest node is disconnected', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 10, { connect: 300, service: 8, vehicles: 12, warehouse: true }) },
        { parts: nodeParts(24, 10, { connect: 5, service: 6, vehicles: 8 }) },
        {
          parts: nodeParts(28, 10, { connect: 300, service: 8, vehicles: 12 }),
        },
        {
          parts: consumerParts(
            25,
            10,
            storeInit([
              { cargo: ENERGY, cap: 20_000, amt: 5_000, cls: CARGO_PRODUCTION, flags: SLOT_EXPORT },
            ]),
          ),
        },
      ],
    });
    run(w.sim, CYCLE);
    expect(w.inspect(3)?.slots[0]?.amount).toBe(0);
    expect(w.inspect(3)?.slots[0]?.unmet).toBe('none');
    expect(w.network().stock[ENERGY]).toBe(5_000);
  });

  it('multi-slot entity preserves the failing slot bottleneck even when a second slot succeeds', () => {
    // Disconnected relay holds AMMO reserve (slot 0 succeeds via reserve) while
    // ENERGY slot cannot be supplied -> entity retains disconnected bottleneck handle.
    const w = makeWorld({
      rows: FLAT,
      entities: [
        {
          parts: nodeParts(
            12,
            10,
            { connect: 5, service: 8, vehicles: 8 },
            storeInit([{ cargo: AMMO, cap: 20_000, amt: 10_000, cls: CARGO_RESERVE }]),
          ),
        },
        {
          parts: consumerParts(
            14,
            10,
            storeInit([
              { cargo: ENERGY, cap: 5_000, cls: 0 },
              { cargo: AMMO, cap: 5_000, cls: 0 },
            ]),
          ),
        },
      ],
    });
    run(w.sim, CYCLE);
    const sec = w.inspect(1);
    expect(sec?.slots[0]?.unmet).toBe('disconnected');
    expect(sec?.slots[1]?.unmet).toBe('none');
    expect(sec?.slots[1]?.fromReserve).toBe(true);
    expect(sec?.bottleneck).toBe(Number(w.handles[0]));
    expect(sec?.bottleneckAt).toEqual({ x: 12, y: 10 });
  });

  it('prefers higher diagnostic unmet rank across overlapping nodes (no_stock beats disconnected)', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 10, { connect: 300, service: 8, vehicles: 12, warehouse: true }) },
        // Nearest covering node is disconnected.
        { parts: nodeParts(24, 10, { connect: 5, service: 6, vehicles: 8 }) },
        // Secondary covering node reaches the warehouse (which has 0 stock).
        { parts: nodeParts(28, 10, { connect: 300, service: 8, vehicles: 8 }) },
        { parts: consumerParts(25, 10, storeInit([{ cargo: ENERGY, cap: 5_000, cls: 0 }])) },
      ],
    });
    run(w.sim, CYCLE);
    expect(w.inspect(3)?.slots[0]?.unmet).toBe('no_stock');
  });
});
