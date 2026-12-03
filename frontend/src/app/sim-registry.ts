// Module and RNG-stream registry assembled by the app (ADR 0019/0023).
// createSimModules wires the full feature set; modes add their own
// modules (victory, probes) on top via their registry entries.
import type { ContentDb } from '../content/index';
import type { ResolvedMap } from '../content/index';
import type { EntityId } from '../core/index';
import {
  Weapon,
  createCombatModule,
  healthFraction,
  roadSegmentParts as combatRoadParts,
  structureParts as combatStructureParts,
  unitParts as combatUnitParts,
} from '../features/combat/sim/index';
import { captureRuinParts, createCaptureModule } from '../features/capture/sim/index';
import { createConstructionModule } from '../features/construction/sim/index';
import {
  createLogisticsModule,
  roadSegmentParts as logisticsRoadParts,
  structureParts,
  unitParts,
} from '../features/logistics/sim/index';
import { createMovementModule } from '../features/movement/sim/index';
import { createPathingModule } from '../features/pathing/sim/index';
import {
  createProductionModule,
  structureParts as productionStructureParts,
} from '../features/production/sim/index';
import { createSquadsModule } from '../features/squads/sim/index';
import { createTerrainModule } from '../features/terrain/sim/index';
import { TRAITS_RNG_ID } from '../features/traits/sim/index';
import { createUnitsModule } from '../features/units/sim/index';
import {
  createVisionModule,
  structureVisionParts,
  unitVisionParts,
} from '../features/vision/sim/index';
import type { FactionStart } from '../features/units/sim/index';
import type { SimModule } from '../kernel/index';
import { CONTROLLER_STREAM_ID } from '../kernel/index';

// Content integrity: a missing cargo id is a pack bug, not a value to
// default — squads' resupply reads would silently degrade on -1.
function requireCargoIndex(db: ContentDb, id: string): number {
  const cargo = db.cargos.byId(id);
  if (cargo === undefined) {
    throw new Error(`content db is missing required cargo '${id}'`);
  }
  return cargo.index;
}

export interface SimModulesResult {
  modules: SimModule[];
  // Exposed so mode modules (assault probes) can use its public queries.
  logistics: ReturnType<typeof createLogisticsModule>;
}

export interface SimModulesOptions {
  // Per-faction fog mode from the match setup (M5); absent = all fog.
  vision?: ReadonlyMap<number, 'fog' | 'omniscient'>;
  // Initial unowned capture ruins spawned on match start (ADR 0069).
  neutralRuins?: readonly { kind: number; x: number; y: number }[];
}

export function createSimModules(
  db: ContentDb,
  map: ResolvedMap,
  starts: readonly FactionStart[],
  options: SimModulesOptions = {},
): SimModulesResult {
  // JS instantiation order below only wires injected APIs/callbacks before
  // createSimulation() runs; actual tick ordering comes from PHASES
  // (kernel/phases.ts) across phases and from the returned `modules[]`
  // registration order within shared phases, onStart, and state restore.

  // Must register before pathing in `modules[]`: on restore, terrain's
  // blocked overlay loads before pathing.load resets derived caches.
  // Pathing invalidates on runtime changes via terrain.api.onBlockedChange.
  const terrain = createTerrainModule(map.grid, db.surfaces.list);
  const pathing = createPathingModule(terrain.api, db.movementClasses.list.length);
  terrain.api.onBlockedChange((cells) => {
    pathing.api.invalidateCells(cells);
  });
  const movement = createMovementModule(terrain.api, pathing.api);
  // Instantiated before construction only to pass its API reference (and
  // structureParts) into construction; their systems run in distinct PHASES
  // ('logistics' vs 'construction'), independent of modules[] order.
  // healthBp comes from combat's healthFraction (logistics must not import combat).
  const logistics = createLogisticsModule(db, terrain.api, {
    starts,
    healthBp: healthFraction,
    hasWeapon: (ctx, id) => ctx.has(Weapon, id),
  });
  terrain.api.onBlockedChange((cells, blocked) => {
    logistics.blockersChanged(cells, blocked);
  });
  // Instantiated before construction, units, capture, and squads only to
  // inject vision.api.visible at creation time; vision.module registers
  // last in `modules[]` so vision.recompute runs after capture.progress
  // within 'capture_fog'.
  const omniscient = new Set<number>();
  for (const [f, mode] of options.vision ?? []) {
    if (mode === 'omniscient') {
      omniscient.add(f);
    }
  }
  const vision = createVisionModule(db, map.grid, { omniscient });
  // Must register before units in `modules[]`: construction.onStart blocks
  // initial structure footprints immediately so units.onStart spiral-spawns
  // movers around them.
  const construction = createConstructionModule(db, terrain.api, logistics, {
    structureParts: [
      structureParts,
      productionStructureParts,
      combatStructureParts,
      structureVisionParts,
    ],
    // Road segments: logistics site slots + FixedAttach, combat hp/hitbox.
    segmentParts: [logisticsRoadParts, combatRoadParts],
    ruinParts: [captureRuinParts],
    starts,
    ...(options.neutralRuins !== undefined ? { neutralRuins: options.neutralRuins } : {}),
    healthBp: healthFraction,
    visible: vision.api.visible,
    explored: vision.api.explored,
    rememberedOccupied: vision.api.rememberedOccupied,
  });
  const units = createUnitsModule(
    db,
    terrain.api,
    starts,
    [unitParts, combatUnitParts, unitVisionParts],
    {
      hpBp: healthFraction,
      energyBp: (ctx, id) => logistics.energyBp(ctx, id as EntityId),
      visible: vision.api.visible,
    },
  );
  const production = createProductionModule(db);
  // Must register after movement and construction in `modules[]`: within
  // 'cleanup', movement.release_dead and construction.free_dead read
  // combat.died and enqueue their structural ops before combat.despawn's
  // mass despawn (despawn order sets the entity free-list and future IDs).
  const combat = createCombatModule();
  const capture = createCaptureModule(db, { visible: vision.api.visible });
  // Squads read combat's public queries, logistics coverage and pathing;
  // they order units through movement intents only.
  const squads = createSquadsModule({
    db,
    terrain: terrain.api,
    pathing: pathing.api,
    logistics,
    combat,
    energyCargo: requireCargoIndex(db, 'frontline_td:energy'),
    visible: vision.api.visible,
  });
  return {
    logistics,
    // Why Not declarative `after:` constraints: keeping the flat 11-module
    // `modules[]` array alongside explicit assertions in `sim-order.test.ts`
    // makes all four registration-order invariants (terrain -> pathing state
    // load, construction -> units onStart, movement/construction -> combat in
    // cleanup, capture -> vision in capture_fog) statically auditable without
    // introducing a topological-sort framework into the kernel.
    modules: [
      terrain.module,
      pathing.module,
      movement,
      logistics,
      construction,
      units,
      production,
      combat,
      squads,
      capture,
      vision.module,
    ],
  };
}

export const RNG_STREAMS = [
  { id: CONTROLLER_STREAM_ID, purpose: 'per-faction controller decisions' },
  { id: TRAITS_RNG_ID, purpose: 'trait offer rolls (ADR 0071)' },
] as const;
