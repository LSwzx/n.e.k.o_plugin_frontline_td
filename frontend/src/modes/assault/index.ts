// Assault mode entry: setup, mode-owned sim modules, the director
// controller and the ended predicate the runtime uses to freeze the
// clock. Only app/ imports this.
import { readChannel } from '../../core/index';
import type { Snapshot } from '../../core/index';
import type { ContentDb, ResolvedMap } from '../../content/index';
import type { FactionId } from '../../core/index';
import type { LogisticsModule } from '../../features/logistics/sim/index';
import type { Controller, SimModule } from '../../kernel/index';
import { AssaultChannel } from './protocol';
import type { AssaultState } from './protocol';
import { ASSAULT_MODE_ID, defaultSetup, requirePoint } from './setup';
import { createDirectorController } from './director';
import type { VictoryOptions } from './victory';
import { createVictoryModule } from './victory';
import { createAssaultProbesModule } from './probes';
import { createTraitsModule } from '../../features/traits/sim/index';

// Mode-wiring context passed to assaultModules by src/app/.
export interface AssaultModeContext {
  db: ContentDb;
  map: ResolvedMap;
  factions: readonly FactionId[];
  logistics: LogisticsModule;
}

// Trait rewards are paid in material (ADR 0071); a pack without it is a
// content bug, not something to degrade around silently.
const REWARD_CARGO_ID = 'frontline_td:material';

// Create the assault mode sim modules (victory checks, match probes and the
// per-layer trait offers the director schedules).
export function assaultModules(ctx: AssaultModeContext, options: VictoryOptions = {}): SimModule[] {
  const rewardCargo = ctx.db.cargos.byId(REWARD_CARGO_ID)?.index;
  if (rewardCargo === undefined) {
    throw new Error(`assault: content pack is missing cargo '${REWARD_CARGO_ID}'`);
  }
  return [
    createVictoryModule(options),
    createAssaultProbesModule(ctx.db, ctx.logistics, ctx.factions),
    createTraitsModule({ db: ctx.db, logistics: ctx.logistics, rewardCargo }),
  ];
}

// Create the deterministic assault AI director controller for `faction`.
export function assaultDirector(
  faction: FactionId,
  ctx: { db: ContentDb; map: ResolvedMap; hostile: ReadonlySet<number> },
): Controller {
  return createDirectorController({
    faction,
    db: ctx.db,
    rally: requirePoint(ctx.map, 'enemy_rally'),
    hostile: ctx.hostile,
  });
}

// Predicate checking whether the assault match has ended in `snapshot`.
export function assaultEnded(snapshot: Snapshot): boolean {
  return (readChannel(snapshot, AssaultChannel)?.ended ?? 0) === 1;
}

// Re-export assault mode identifier, default match setup, and snapshot channel.
export { ASSAULT_MODE_ID, defaultSetup, AssaultChannel };
// Re-export assault match state type.
export type { AssaultState };
