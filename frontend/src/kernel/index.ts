// Component definition primitives and writer types.
export { defineComponent } from './components';
export type { ComponentRef, ComponentWriter, ReadonlyNumberArray } from './components';
// Grid layer definition primitives and writer types.
export { defineGridLayer } from './layers';
export type { GridLayerWriter } from './layers';
// Kernel contract components attached to world entities.
export { Faction, InWorld, OPERATIONAL_EXCLUDE, SubjectTags, UnderConstruction } from './contracts';
// Stat, modifier, and curve evaluation exports.
export { allStatDefs, defineModifier, defineStat, evaluateStat, getStatDef } from './stats';
// Queued controller helper for player/AI command injection.
export { createQueuedController } from './controllers';
export type { QueuedController } from './controllers';
// Simulation lifecycle entry points.
export { createSimulation, restoreSimulation } from './simulation';
// Deterministic scenario runner helper.
export { runScenario } from './scenario';
// RNG stream id reserved for controller decisions.
export { CONTROLLER_STREAM_ID } from './internals';
// Kernel builder, context, config, manifest, and domain writer types.
export type {
  Controller,
  ModifierDomainWriter,
  SimBuilder,
  SimConfig,
  Simulation,
  SimModule,
  SpawnInit,
  SystemContext,
  UnlockDomainWriter,
  VisibilityQuery,
  WriteView,
} from './types';
