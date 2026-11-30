// Assault birth-fill and pre-tick-0 sync tests: verifies +50% and +250%
// CargoCapacity modifiers spawn robots at 100% energy without
// EnergyLowModifier while preserving warehouse energy stock at Tick 0,
// and verifies pre-tick-0 sim.snapshot() reflects scaled Health and CargoStore.
import { describe, expect, it } from 'vitest';
import { loadContent } from '../../content/index';
import {
  MILLI,
  readChannel,
  toFactionId,
  type EntityHandle,
  type EntityId,
  type FactionModifierInput,
} from '../../core/index';
import { COMBAT_INSPECTOR_ID, MaxHealth } from '../../features/combat/protocol';
import {
  Weapon,
  createCombatModule,
  healthFraction,
  structureParts as combatStructureParts,
  unitParts as combatUnitParts,
} from '../../features/combat/sim/index';
import { createConstructionModule } from '../../features/construction/sim/index';
import {
  CargoCapacity,
  LOGISTICS_INSPECTOR_ID,
  type LogisticsInspection,
} from '../../features/logistics/protocol';
import {
  createLogisticsModule,
  structureParts as logisticsStructureParts,
  unitParts as logisticsUnitParts,
} from '../../features/logistics/sim/index';
import { createMovementModule } from '../../features/movement/sim/index';
import { createPathingModule } from '../../features/pathing/sim/index';
import {
  createProductionModule,
  structureParts as productionStructureParts,
} from '../../features/production/sim/index';
import { createTerrainModule } from '../../features/terrain/sim/index';
import { DenseUnitsChannel } from '../../features/units/protocol';
import { createUnitsModule, type FactionStart } from '../../features/units/sim/index';
import { createSimulation, type SimConfig } from '../../kernel/index';
import { must } from '../../testing/index';
import { assaultModules } from './index';
import { defaultSetup } from './setup';

const DB = loadContent();
const ENERGY = must(DB.cargos.byId('frontline_td:energy'), 'energy cargo').index;
const F1 = toFactionId(1);
const F2 = toFactionId(2);

function buildAssaultSim(f1Modifiers: readonly FactionModifierInput[]) {
  const setup = defaultSetup(1);
  const map = must(DB.maps.byId(setup.mapId ?? ''), 'assault map');
  const starts: FactionStart[] = setup.factions.map((f) => {
    const stock = new Map<number, number>();
    for (const [cid, units] of Object.entries(f.start?.stock ?? {})) {
      const cargo = DB.cargos.byId(cid);
      if (cargo !== undefined) {
        stock.set(cargo.index, units);
      }
    }
    return {
      faction: f.id,
      structures: (f.start?.structures ?? []).map((s) => ({
        kind: must(DB.structures.byId(s.structure), s.structure).index,
        x: s.x,
        y: s.y,
      })),
      units: (f.start?.units ?? []).map((u) => ({
        kind: must(DB.units.byId(u.unit), u.unit).index,
        x: u.x,
        y: u.y,
        count: u.count,
      })),
      stock,
    };
  });

  const terrain = createTerrainModule(map.grid, DB.surfaces.list);
  const pathing = createPathingModule(terrain.api, DB.movementClasses.list.length);
  terrain.api.onBlockedChange((cells) => {
    pathing.api.invalidateCells(cells);
  });
  const movement = createMovementModule(terrain.api, pathing.api);
  const logistics = createLogisticsModule(DB, terrain.api, {
    starts,
    healthBp: healthFraction,
    hasWeapon: (ctx, id) => ctx.has(Weapon, id),
  });
  terrain.api.onBlockedChange((cells, blocked) => {
    logistics.blockersChanged(cells, blocked);
  });
  const construction = createConstructionModule(DB, terrain.api, logistics, {
    structureParts: [logisticsStructureParts, productionStructureParts, combatStructureParts],
    starts,
    healthBp: healthFraction,
  });
  const units = createUnitsModule(DB, terrain.api, starts, [logisticsUnitParts, combatUnitParts], {
    hpBp: healthFraction,
    energyBp: (ctx, id) => logistics.energyBp(ctx, id as EntityId),
  });
  const production = createProductionModule(DB);
  const combat = createCombatModule();
  const modeMods = assaultModules({ db: DB, map, factions: [F1, F2], logistics });

  const config: SimConfig = {
    seed: 1,
    factions: [{ id: F1, modifiers: f1Modifiers }, { id: F2 }],
    relations: [{ a: F1, b: F2, relation: 'hostile' }],
    grid: { width: map.width, height: map.height },
    rngStreams: [],
    controllers: [],
  };
  const sim = createSimulation(config, [
    terrain.module,
    pathing.module,
    movement,
    logistics,
    construction,
    units,
    production,
    combat,
    ...modeMods,
  ]);
  return { sim, logistics };
}

describe('assault CargoCapacity birth-fill and pre-tick-0 sync', () => {
  it.each([
    { label: '+50%', rateBp: 5000, expectedCap: 90_000 },
    { label: '+250%', rateBp: 25000, expectedCap: 210_000 },
  ])(
    '$label CargoCapacity spawns robots at 100% energy without EnergyLowModifier and preserves 100_000 warehouse energy at Tick 0',
    ({ rateBp, expectedCap }) => {
      const { sim, logistics } = buildAssaultSim([
        {
          stat: CargoCapacity.id,
          op: 'rate_bp',
          value: rateBp,
          source: 'frontline_td:test.assault_cap',
        },
        {
          stat: MaxHealth.id,
          op: 'rate_bp',
          value: 5000,
          source: 'frontline_td:test.assault_hp',
        },
      ]);

      // Pre-tick-0 snapshot (before any sim.step) already reflects scaled Health & CargoStore.
      const preSnap = sim.snapshot(F1);
      const preDense = readChannel(preSnap, DenseUnitsChannel);
      expect(preDense).not.toBeNull();
      const f1Robots: number[] = [];
      if (preDense !== null) {
        for (let i = 0; i < preDense.handles.length; i++) {
          if (preDense.faction[i] === Number(F1)) {
            f1Robots.push(preDense.handles[i] ?? 0);
            expect(preDense.energyBp[i]).toBe(10000);
            expect(preDense.hpBp[i]).toBe(10000);
          }
        }
      }
      expect(f1Robots).toHaveLength(24);
      const firstHandle = f1Robots[0] as EntityHandle;
      const preCombat = sim.inspect(F1, firstHandle)?.sections[COMBAT_INSPECTOR_ID] as
        { hp: number; max: number } | undefined;
      expect(preCombat?.hp).toBe(75 * MILLI);
      expect(preCombat?.max).toBe(75 * MILLI);

      const preLog = sim.inspect(F1, firstHandle)?.sections[LOGISTICS_INSPECTOR_ID] as
        LogisticsInspection | undefined;
      expect(preLog?.slots[0]?.capacity).toBe(expectedCap);
      expect(preLog?.slots[0]?.amount).toBe(expectedCap);
      expect(logistics.stockOf(F1)[ENERGY]).toBe(100_000);

      // Step through Tick 0 (which runs the first logistics cycle):
      // robots have 0 demand, so zero energy is drained from warehouse stock
      // (main_base adds +2_000 from generation, keeping stock >= 100_000) and no
      // robot receives EnergyLowModifier.
      sim.step();
      expect(logistics.stockOf(F1)[ENERGY]).toBeGreaterThanOrEqual(100_000);
      for (const h of f1Robots) {
        const insp = sim.inspect(F1, h as EntityHandle);
        expect(insp?.modifiers.some((m) => m.source.includes('energy_low'))).toBe(false);
        const log = insp?.sections[LOGISTICS_INSPECTOR_ID] as LogisticsInspection | undefined;
        expect(log?.slots[0]?.capacity).toBe(expectedCap);
        expect(log?.slots[0]?.amount).toBe(expectedCap);
      }
    },
  );
});
