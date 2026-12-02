// Energy blackout is a hard stop (ADR 0067 / ADR 0068): an empty battery
// means the unit cannot move, and no speed bonus may revive it. Before this
// pin the empty penalty was a x0.1 factor, so a +30% bonus walked a
// blacked-out robot again.
import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import type { EntityHandle, FactionModifierInput } from '../../../core/index';
import { evaluateStat, toTick } from '../../../core/index';
import type { SimModule } from '../../../kernel/index';
import { MoveCommand, MoveSpeed, Position } from '../../movement/sim/index';
import { CYCLE, ENERGY, F1, buildWorld, moverParts, nodeParts, run, storeInit } from './test-world';

const db = loadContent();
// 2.5 cells/s in MoveSpeed's milli-cells/s scale.
const BASE_MILLI_PER_SEC = 2500;
// +30% speed, delivered through the stat's own response curve (rate_bp stage).
const SPEED_BONUS_BP = 3000;
// Flat +0.8 cells/s, the `add` stage.
const SPEED_BONUS_ADD = 800;
const FLAT = Array.from({ length: 16 }, () => '.'.repeat(48));
const WAREHOUSE = { connect: 240, service: 120, vehicles: 8, warehouse: true };

describe('energy blackout is a hard stop', () => {
  it('zeroes MoveSpeed when the battery is empty', () => {
    const speed = evaluateStat(MoveSpeed, BASE_MILLI_PER_SEC, 0, 0, [db.logistics.emptySpeedBp]);
    expect(speed).toBe(0);
  });

  it('cannot be revived by a rate_bp speed bonus', () => {
    const speed = evaluateStat(MoveSpeed, BASE_MILLI_PER_SEC, 0, SPEED_BONUS_BP, [
      db.logistics.emptySpeedBp,
    ]);
    expect(speed).toBe(0);
  });

  it('cannot be revived by a mult_bp speed bonus', () => {
    // Faction-level bonuses land in the same multiplicative stage as the
    // blackout factor, so the product stays zero regardless of order.
    const speed = evaluateStat(MoveSpeed, BASE_MILLI_PER_SEC, 0, 0, [
      db.logistics.emptySpeedBp,
      SPEED_BONUS_BP,
    ]);
    expect(speed).toBe(0);
  });

  it('cannot be revived by an additive speed bonus', () => {
    const speed = evaluateStat(MoveSpeed, BASE_MILLI_PER_SEC, SPEED_BONUS_ADD, 0, [
      db.logistics.emptySpeedBp,
    ]);
    expect(speed).toBe(0);
  });

  it('keeps the low-battery band mobile so a limping unit can still reach cover', () => {
    const speed = evaluateStat(MoveSpeed, BASE_MILLI_PER_SEC, 0, 0, [db.logistics.lowSpeedBp]);
    expect(speed).toBeGreaterThan(0);
  });

  it('prevents movement in Simulation even under simultaneous add, rate_bp, and mult_bp buffs', () => {
    const buffs: readonly FactionModifierInput[] = [
      { stat: MoveSpeed.id, op: 'add', value: 2000, source: 'frontline_td:test.add_buff' },
      { stat: MoveSpeed.id, op: 'rate_bp', value: 50000, source: 'frontline_td:test.rate_buff' },
      { stat: MoveSpeed.id, op: 'mult_bp', value: 5000, source: 'frontline_td:test.mult_buff' },
    ];
    const posProbe = (handles: readonly EntityHandle[]): SimModule => ({
      id: 'frontline_td:test.energy_stop_probe',
      install(builder) {
        builder.probe('frontline_td:test.mover_x', (ctx) => {
          const id = ctx.resolve(handles[1] ?? (0 as EntityHandle));
          return id === null ? 0 : (ctx.read(Position).x[id] ?? 0);
        });
      },
    });
    const buildCase = (amt: number) => {
      const w = buildWorld({
        rows: FLAT,
        entities: [
          { parts: nodeParts(4, 4, WAREHOUSE) },
          { parts: moverParts(6, 6, storeInit([{ cargo: ENERGY, cap: 60000, amt, cls: 0 }])) },
        ],
        factionModifiers: new Map([[1, buffs]]),
      });
      w.modules.push(posProbe(w.handles));
      w.open();
      run(w.sim, CYCLE);
      w.sim.submit({
        tick: toTick(w.sim.tick + 1),
        issuer: F1,
        type: MoveCommand.type,
        payload: { units: [w.handles[1] ?? (0 as EntityHandle)], x: 40, y: 6 },
      });
      const startX = w.sim.probes()['frontline_td:test.mover_x'] ?? 0;
      run(w.sim, 15);
      return (w.sim.probes()['frontline_td:test.mover_x'] ?? 0) - startX;
    };

    expect(buildCase(60000)).toBeGreaterThan(1.5);
    expect(buildCase(0)).toBe(0);
  });
});
