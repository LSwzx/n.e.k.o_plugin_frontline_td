// Vision layer + memory + channel filtering tests (M5 batch B). The
// shared world lives in ./test-world.ts.
import { describe, expect, it } from 'vitest';
import { evaluateStat } from '../../../core/index';
import { restoreSimulation, type SimModule } from '../../../kernel/index';
import { Faction, InWorld } from '../../../kernel/index';
import { StructuresChannel } from '../../construction/protocol';
import type { ConstructionStructures } from '../../construction/protocol';
import { VisionRange } from '../protocol';
import { Vision } from './components';
import {
  DEPOT,
  despawnFirstMover,
  despawnStructure,
  depotStart,
  F1,
  F2,
  HIVE,
  makeWorld,
  OUTPOST,
  robotStart,
  spawnBareStructure,
  spawnRobot,
  structureKinds,
  W,
} from './test-world';

describe('vision layer (M5 batch B)', () => {
  it('stamps visible discs and downgrades to explored when sight leaves', () => {
    // Robot (vision 7) at (4,4); despawns at tick 6 before the tick-10
    // recompute, so its old disc lands on 'explored'.
    const w = makeWorld({
      starts: [robotStart(1, 4, 4)],
      extra: [despawnFirstMover(6)],
    });
    w.run(1);
    let layer = w.layer(F1);
    expect(layer[4 * W + 4]).toBe(2);
    expect(layer[39 * W + 39]).toBe(0);
    w.run(10);
    layer = w.layer(F1);
    // Sight gone: previously visible cells downgrade 2 -> 1, never 0.
    expect(layer[4 * W + 4]).toBe(1);
    expect(layer[39 * W + 39]).toBe(0);
  });

  it('hides hostile units outside vision and shows them inside', () => {
    // F1 robot at (4,4) sees radius 7. F2 crawlers: one at (8,4) inside,
    // one at (35,35) outside.
    const w = makeWorld({
      starts: [robotStart(1, 4, 4), robotStart(2, 8, 4), robotStart(2, 35, 35)],
    });
    w.run(1);
    const dense = w.dense(F1);
    // F1 sees its own robot plus the nearby crawler, not the far one.
    expect(dense.handles.length).toBe(2);
    // F2 sees both own units — plus the F1 robot, which the near
    // crawler's vision exposes (symmetric fog).
    const dense2 = w.dense(F2);
    expect(dense2.handles.length).toBe(3);
    let f1Seen = 0;
    for (let i = 0; i < dense2.handles.length; i++) {
      if (dense2.faction[i] === 1) {
        f1Seen++;
      }
    }
    expect(f1Seen).toBe(1);
  });
});

describe('vision memory (M5 batch B)', () => {
  it('records a seen structure, keeps it unseen, drops it when seen gone', () => {
    // F1 robot at (25,30) sees the F2 depot at (30,30) (footprint cells
    // 30-31 are within radius 7). The robot despawns at tick 6, the depot
    // at tick 12 while invisible, then a new robot re-exposes the cell.
    const w = makeWorld({
      starts: [robotStart(1, 25, 30), depotStart(2, 30, 30)],
      extra: [despawnFirstMover(6), despawnStructure(DEPOT.index, 12), spawnRobot(25, 30, 16)],
    });
    w.run(1);
    // Visible now: the depot is in the structures channel, not memory.
    expect(structureKinds(w.structures(F1), DEPOT.index)).toBe(1);
    expect(structureKinds(w.memory(F1), DEPOT.index)).toBe(0);
    w.run(11);
    // Robot gone: depot leaves the structures channel but stays in memory.
    expect(structureKinds(w.structures(F1), DEPOT.index)).toBe(0);
    expect(structureKinds(w.memory(F1), DEPOT.index)).toBe(1);
    w.run(7);
    // Depot was destroyed unseen (tick 12): the memory entry persists —
    // the replacement robot's disc has not recomputed yet.
    expect(structureKinds(w.memory(F1), DEPOT.index)).toBe(1);
    // After the next recompute the empty footprint is visible: the
    // stale entry is dropped.
    w.run(5);
    expect(structureKinds(w.memory(F1), DEPOT.index)).toBe(0);
  });

  it('keeps an unscouted dead memory row isolated when a newly visible structure recycles its entity id (ADR 0040)', () => {
    // F1 scout1 at (25,30) sees F2 depot A at (30,30); F1 scout2 spawns at (4,4) watching (5,5).
    // Tick 6: scout1 despawns -> depot A leaves sight and enters VisionMemoryChannel.
    // Tick 12: depot A despawns unseen at (30,30).
    // Tick 13: depot B spawns in full sight at (5,5), recycling depot A's raw EntityId.
    // With handle-keyed vision memory, visible B must not overwrite/erase remembered A at (30,30).
    const w = makeWorld({
      starts: [robotStart(1, 25, 30), depotStart(2, 30, 30)],
      extra: [
        spawnRobot(4, 4, 2),
        despawnFirstMover(6),
        despawnStructure(DEPOT.index, 12),
        spawnBareStructure(DEPOT.index, 5, 5, 13),
      ],
    });
    w.run(11);
    const memBefore = w.memory(F1);
    expect(structureKinds(memBefore, DEPOT.index)).toBe(1);
    expect(memBefore.x[0]).toBe(30);
    expect(memBefore.y[0]).toBe(30);

    // Run past tick 16 vision recompute (every 5 ticks: 1, 6, 11, 16).
    w.run(7);
    // Depot B at (5,5) is live and visible in StructuresChannel; old remembered A at (30,30) persists untouched.
    const st = w.structures(F1);
    expect(structureKinds(st, DEPOT.index)).toBe(1);
    expect(st.x[0]).toBe(5);
    const memAfter = w.memory(F1);
    expect(structureKinds(memAfter, DEPOT.index)).toBe(1);
    expect(memAfter.x[0]).toBe(30);
    expect(memAfter.y[0]).toBe(30);

    // Save/restore mid-state preserves identical determinism hashes.
    const saved = w.sim.serialize();
    const b = makeWorld({
      starts: [robotStart(1, 25, 30), depotStart(2, 30, 30)],
      extra: [
        spawnRobot(4, 4, 2),
        despawnFirstMover(6),
        despawnStructure(DEPOT.index, 12),
        spawnBareStructure(DEPOT.index, 5, 5, 13),
      ],
    });
    const restored = restoreSimulation(b.config, b.modules, saved);
    w.run(5);
    for (let i = 0; i < 5; i++) {
      restored.step();
    }
    expect(restored.hash()).toBe(w.sim.hash());
  });

  it('drops a stale row even when the dead entity id was reused', () => {
    // The remembered depot dies unseen (tick 12) and a replacement
    // structure spawns elsewhere (tick 13) — entity ids recycle, so the
    // stale check must go through the stored handle, not the id.
    const w = makeWorld({
      starts: [robotStart(1, 25, 30), depotStart(2, 30, 30)],
      extra: [
        despawnFirstMover(6),
        despawnStructure(DEPOT.index, 12),
        spawnBareStructure(DEPOT.index, 35, 5, 13),
        spawnRobot(25, 30, 16),
      ],
    });
    w.run(12);
    // Recorded while visible, dead out of sight: the row persists.
    expect(structureKinds(w.memory(F1), DEPOT.index)).toBe(1);
    // The replacement entity may reuse the freed id; either way the old
    // footprint is re-exposed at the next recompute and the stale row
    // (dead handle) is dropped. The reused id's own structure shows up
    // in memory only once IT has been seen — it never is here.
    w.run(12);
    expect(structureKinds(w.memory(F1), DEPOT.index)).toBe(0);
  });

  it('seeds landmark structures of every other faction at the first tick', () => {
    // Landmarks far outside all vision: F2 hive + F1 outpost.
    const w = makeWorld({
      starts: [
        robotStart(1, 4, 4),
        { faction: F2, structures: [{ kind: HIVE.index, x: 30, y: 30 }] },
        { faction: F1, structures: [{ kind: OUTPOST.index, x: 4, y: 20 }] },
      ],
    });
    w.run(1);
    expect(structureKinds(w.memory(F1), HIVE.index)).toBe(1);
    expect(structureKinds(w.memory(F2), OUTPOST.index)).toBe(1);
  });
});

describe('omniscient + save/restore (M5 batch B)', () => {
  it('omniscient observers see all units regardless of fog', () => {
    const w = makeWorld({
      omniscient: new Set([2]),
      starts: [robotStart(1, 4, 4), robotStart(2, 35, 35)],
    });
    w.run(1);
    expect(w.dense(F2).handles.length).toBe(2);
    expect(w.dense(F1).handles.length).toBe(1);
  });

  it('memory and layer survive save/restore with identical hashes', () => {
    const a = makeWorld({
      starts: [robotStart(1, 25, 30), depotStart(2, 30, 30)],
    });
    a.run(7);
    const saved = a.sim.serialize();
    const b = makeWorld({
      starts: [robotStart(1, 25, 30), depotStart(2, 30, 30)],
    });
    const restored = restoreSimulation(b.config, b.modules, saved);
    a.run(13);
    for (let i = 0; i < 13; i++) {
      restored.step();
    }
    expect(restored.hash()).toBe(a.sim.hash());
    // The depot is visible throughout, so parity shows in the
    // structures channel (memory rows only list non-visible entries).
    const st = restored.snapshot(F1).channels[StructuresChannel.id] as ConstructionStructures;
    expect(structureKinds(st, DEPOT.index)).toBe(1);
  });
});

describe('VisionRange stat scaling', () => {
  it('scales unit sight radius logarithmically with diminishing returns', () => {
    // Robot at (20,20) has base vision 7: cell (29,20) is dx=9 (>7), cell (31,20) is dx=11.
    // +10000 rate_bp on log(scaleBp: 5000, pivotBp: 10000) -> +3465 bp -> floor(7 * 1.3465) = 9.
    const w1 = makeWorld({
      starts: [robotStart(1, 20, 20)],
      modifiers: {
        1: [{ stat: VisionRange.id, op: 'rate_bp', value: 10000, source: 'test:optics_1' }],
      },
    });
    w1.run(1);
    const l1 = w1.layer(F1);
    expect(l1[20 * W + 29]).toBe(2);
    expect(l1[20 * W + 30]).toBe(0);

    // +30000 rate_bp -> ln(4)*5000 ≈ 6931 bp -> floor(7 * 1.6931) = 11 (sublinear vs 28).
    const w2 = makeWorld({
      starts: [robotStart(1, 20, 20)],
      modifiers: {
        1: [{ stat: VisionRange.id, op: 'rate_bp', value: 30000, source: 'test:optics_2' }],
      },
    });
    w2.run(1);
    const l2 = w2.layer(F1);
    expect(l2[20 * W + 31]).toBe(2);
    expect(l2[20 * W + 32]).toBe(0);
  });

  it('scales operational structure sight radius, clamps positive vision to >= 1, and preserves 0', () => {
    // Depot at (20,20) has 2x2 footprint (centre 21,21) and base vision 4.
    // +10000 rate_bp -> floor(4 * 1.3465) = 5 -> cell (26,21) is visible.
    const zeroVisionEntity: SimModule = {
      id: 'frontline_td:test.zero_vision',
      install(builder) {
        builder.onStart((ctx) => {
          ctx.spawn([[Faction, { id: 1 }], [InWorld], [Vision, { radius: 0, x: 5, y: 5 }]]);
        });
      },
    };
    const w = makeWorld({
      starts: [depotStart(1, 20, 20)],
      modifiers: {
        1: [{ stat: VisionRange.id, op: 'rate_bp', value: 10000, source: 'test:tower_optics' }],
      },
      extra: [zeroVisionEntity],
    });
    w.run(1);
    const layer = w.layer(F1);
    expect(layer[21 * W + 26]).toBe(2);
    // Zero-radius Vision stays 0 (not clamped up to min 1).
    expect(layer[5 * W + 5]).toBe(0);

    // Extreme negative modifier clamps positive base vision to min 1 (own cell still visible).
    const wMin = makeWorld({
      starts: [robotStart(1, 20, 20)],
      modifiers: {
        1: [{ stat: VisionRange.id, op: 'add', value: -100, source: 'test:blind' }],
      },
    });
    wMin.run(1);
    const lMin = wMin.layer(F1);
    expect(lMin[20 * W + 20]).toBe(2);
    expect(lMin[20 * W + 21]).toBe(2);
    expect(lMin[20 * W + 22]).toBe(0);
  });

  it('picks up dynamic modifier domain updates on the next recompute', () => {
    const dynamicBonus: SimModule = {
      id: 'frontline_td:test.dynamic_vision',
      install(builder) {
        const writer = builder.claimModifierDomain('test:dynamic_vision');
        builder.system({
          id: 'frontline_td:test.dynamic_vision.step',
          phase: 'command',
          run(ctx) {
            if (ctx.tick === 3) {
              ctx.setModifierDomain(writer, F1, [
                { stat: VisionRange.id, op: 'add', value: 3, source: 'test:radar' },
              ]);
            }
          },
        });
      },
    };
    const w = makeWorld({
      starts: [robotStart(1, 20, 20)],
      extra: [dynamicBonus],
    });
    w.run(1);
    expect(w.layer(F1)[20 * W + 29]).toBe(0);
    // Recompute runs every 5 ticks (ticks 1, 6, ...). Tick 3 sets +3 -> radius 10 at tick 6.
    w.run(5);
    expect(w.layer(F1)[20 * W + 30]).toBe(2);
  });

  it('caps VisionRange at 256 and clamps sim disc radius to w + h', () => {
    expect(evaluateStat(VisionRange, 100, 1000, 0, [])).toBe(256);

    // On a 40x40 grid, an uncapped +500 add modifier evaluates to 256 in VisionRange,
    // and the sim clamps the stamped disc radius to w + h (80) without blowing up.
    const w = makeWorld({
      starts: [robotStart(1, 0, 0)],
      modifiers: {
        1: [{ stat: VisionRange.id, op: 'add', value: 500, source: 'test:orbital_scan' }],
      },
    });
    w.run(1);
    const layer = w.layer(F1);
    expect(layer[0]).toBe(2);
    expect(layer[(W - 1) * W + (W - 1)]).toBe(2);
  });
});
