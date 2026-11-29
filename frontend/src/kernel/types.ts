import type {
  CommandDef,
  CommandEnvelope,
  EntityHandle,
  EntityId,
  EventDef,
  FactionId,
  FactionModifierInput,
  FactionRelation,
  Inspection,
  IntentDef,
  RngState,
  Serializable,
  Snapshot,
  SnapshotChannelDef,
  SnapshotEventEntry,
  Tick,
} from '../core/index';
import type {
  ComponentRef,
  ComponentWriter,
  FieldArray,
  FieldMap,
  ReadonlyNumberArray,
} from './components';
import type { GridLayerRef, GridLayerWriter } from './layers';
import type { Phase } from './phases';
import type { ModifierSource, StatRef } from './stats';

export type ReadView<F extends FieldMap> = {
  readonly [K in keyof F]: ReadonlyNumberArray;
};
export type WriteView<F extends FieldMap> = { [K in keyof F]: FieldArray };
export type FieldValues<F extends FieldMap> = { [K in keyof F]: number };
export type SpawnInit = readonly (readonly [ComponentRef, Partial<FieldValues<FieldMap>>?])[];

type AnyChannelDef = EventDef<never> | IntentDef<never>;
type ReadonlyUint32Array = Readonly<Uint32Array>;

// A domain writer token: only the module that claimed the modifier domain can
// replace or clear its faction modifier entries. Created by SimBuilder.claimModifierDomain.
export interface ModifierDomainWriter {
  readonly id: string;
  readonly ownerId: string;
}

// A domain writer token: only the module that claimed the unlock domain can
// update its faction unlock ids. Created by SimBuilder.claimUnlockDomain.
export interface UnlockDomainWriter {
  readonly id: string;
  readonly ownerId: string;
}

// The context a system / effect / command handler / snapshot builder sees.
export interface SystemContext {
  readonly tick: Tick;
  read<F extends FieldMap>(ref: ComponentRef<F>): ReadView<F>;
  read<P extends Serializable>(def: EventDef<P> | IntentDef<P>): P[];
  write<F extends FieldMap>(writer: ComponentWriter<F>): WriteView<F>;
  has<F extends FieldMap>(ref: ComponentRef<F>, id: EntityId): boolean;
  resolve(handle: EntityHandle): EntityId | null;
  // Inverse of resolve: current handle for a live id, null for a dead one.
  handleOf(id: EntityId): EntityHandle | null;
  isValid(handle: EntityHandle): boolean;
  spawn(init: SpawnInit): EntityHandle;
  despawn(handle: EntityHandle): void;
  addComponent<F extends FieldMap>(
    writer: ComponentWriter<F>,
    handle: EntityHandle,
    values?: Partial<FieldValues<F>>,
  ): void;
  removeComponent<F extends FieldMap>(writer: ComponentWriter<F>, handle: EntityHandle): void;
  query(include: readonly ComponentRef[], exclude?: readonly ComponentRef[]): ReadonlyUint32Array;
  emit<P extends Serializable>(def: EventDef<P> | IntentDef<P>, payload: P): void;
  schedule(
    type: string,
    delayTicks: number,
    params: Serializable,
    handles: readonly EntityHandle[],
  ): void;
  rng(id: string): RngState;
  factions(): readonly FactionId[];
  relation(a: FactionId, b: FactionId): FactionRelation;
  isHostile(a: FactionId, b: FactionId): boolean;
  layer(ref: GridLayerRef, faction?: FactionId): ReadonlyNumberArray;
  writeLayer(writer: GridLayerWriter, faction?: FactionId): FieldArray;
  reject(reason: string): void;
  ownedBy(handle: EntityHandle, faction: FactionId): boolean;
  // Interns a set of SubjectTags into a canonical u16 table index (0 for empty).
  internTags(tags: readonly string[]): number;
  // Returns the canonical sorted unique tags interned for an entity.
  tagsOf(id: EntityId): readonly string[];
  // Replaces all faction modifier entries owned by `writer` for `faction`.
  setModifierDomain(
    writer: ModifierDomainWriter,
    faction: FactionId,
    entries: readonly FactionModifierInput[],
  ): void;
  // Clears faction modifier entries owned by `writer` (for one faction, or all if omitted).
  clearModifierDomain(writer: ModifierDomainWriter, faction?: FactionId): void;
  // Replaces all unlock ids owned by `writer` for `faction`.
  setUnlockDomain(
    writer: UnlockDomainWriter,
    faction: FactionId,
    unlockedIds: readonly string[],
  ): void;
  // Returns true when `unlockId` is undefined or unlocked for `faction` in any domain.
  isUnlocked(faction: FactionId, unlockId: string | undefined): boolean;
  // Monotonic counter incremented whenever any modifier domain changes.
  modifierEpoch(): number;
  // Count of live entity-level ModifierRef components currently attached for `stat`.
  entityModifierCount(stat: StatRef): number;
  // Monotonic counter incremented when any live structural change applies.
  structuralRevision(): number;
  // Effective stat for a faction from `base` using active faction domain modifiers matching `tags`.
  factionStat(faction: FactionId, stat: StatRef, base: number, tags?: readonly string[]): number;
  // Effective stat for an entity: combines matching faction domain modifiers
  // and entity-level ModifierRef components via evaluateStat.
  stat(stat: StatRef, id: EntityId, base: number): number;
  // Returns true if the live entity carries any entity-level ModifierRef for `stat`.
  hasEntityModifier(stat: StatRef, id: EntityId): boolean;
  // The entity's active modifiers (entity + matching faction) sorted canonically.
  modifiersOf(id: EntityId): readonly ModifierSource[];
}

export interface SystemSpec {
  id: string;
  phase: Phase;
  everyTicks?: number;
  offset?: number;
  reads?: readonly AnyChannelDef[];
  emits?: readonly AnyChannelDef[];
  run: (ctx: SystemContext) => void;
}

export type EffectHandler = (
  ctx: SystemContext,
  params: Serializable,
  handles: readonly EntityHandle[],
) => void;

export type CommandHandler<P> = (ctx: SystemContext, payload: P, issuer: FactionId) => void;

// Per-observer visibility predicate injected into snapshot channel
// builders (M5 fog): vision wires its layer query in app/; filtered
// features declare it optional and default to all-visible.
export type VisibilityQuery = (
  ctx: SystemContext,
  observer: FactionId,
  x: number,
  y: number,
) => boolean;

export interface Controller {
  readonly faction: FactionId;
  decide(input: {
    tick: Tick;
    snapshot: Snapshot;
    rng: RngState;
    issue(type: string, payload: unknown): void;
  }): void;
  // Optional persistence: save() is serialized into the sim state keyed
  // by controller faction (it enters the state hash) and load() runs on
  // restore before the first step. A controller that implements these
  // must keep ALL mutable state inside them — nothing outside save/load.
  save?(): Serializable;
  load?(data: Serializable): void;
}

export interface SimBuilder {
  // Declares that this module owns the component: it is registered
  // eagerly so the manifest always lists it (components spawned with an
  // entity but never field-written still have an owner). Kernel contract
  // components cannot be owned; two modules owning one ref throws.
  // claimWriter implies ownership of non-kernel components.
  ownComponent<F extends FieldMap>(ref: ComponentRef<F>): void;
  claimWriter<F extends FieldMap>(ref: ComponentRef<F>): ComponentWriter<F>;
  claimLayerWriter(ref: GridLayerRef): GridLayerWriter;
  claimModifierDomain(id: string): ModifierDomainWriter;
  claimUnlockDomain(id: string): UnlockDomainWriter;
  system(spec: SystemSpec): void;
  effect(
    type: string,
    phase: Phase,
    handler: EffectHandler,
    opts?: { emits?: readonly AnyChannelDef[] },
  ): void;
  command<P>(
    def: CommandDef<P>,
    handler: CommandHandler<P>,
    opts?: { emits?: readonly AnyChannelDef[] },
  ): void;
  snapshotChannel<T>(
    def: SnapshotChannelDef<T>,
    build: (ctx: SystemContext, observer: FactionId) => T,
  ): void;
  state(id: string, hooks: { save(): Serializable; load(data: Serializable): void }): void;
  probe(id: string, fn: (ctx: SystemContext) => number): void;
  // Runs once after all modules are installed, in createSimulation only (not
  // on restore). Queued structural ops are applied after the last hook, so
  // onStart entities exist before tick 0. emit/read/schedule/reject throw
  // inside a hook. Hooks run in registration order.
  onStart(fn: (ctx: SystemContext) => void): void;
  // Runs right after structural ops apply in createSimulation and at the end
  // of every tick (not on restoreSimulation). Write-enabled for components;
  // structural ops, message channels, and domain writes throw inside it.
  onAfterStructural(fn: (ctx: SystemContext) => void): void;
  // Binds an applicability predicate for `stat` so ctx.modifiersOf includes
  // faction modifiers for `stat` only when at least one bound predicate holds.
  bindStat(stat: StatRef, applicability: (ctx: SystemContext, id: EntityId) => boolean): void;
  // Contributes a section to Simulation.inspect for entities this module
  // explains (returns null to omit). Runs read-only: emit/read/schedule/
  // reject/write/spawn/despawn/add/remove throw inside the callback.
  inspector(
    id: string,
    fn: (ctx: SystemContext, entity: EntityId, observer: FactionId) => Serializable | null,
  ): void;
}

export interface SimModule {
  id: string;
  install(builder: SimBuilder): void;
}

export interface SimConfig {
  seed: number;
  factions: readonly {
    id: FactionId;
    vision?: 'fog' | 'omniscient';
    unlocks?: readonly string[];
    modifiers?: readonly FactionModifierInput[];
  }[];
  relations: readonly { a: FactionId; b: FactionId; relation: FactionRelation }[];
  grid: { width: number; height: number };
  rngStreams: readonly { id: string; purpose: string }[];
  controllers: readonly Controller[];
  timer?: () => number;
  initialEntityCapacity?: number;
}

// Read-only structural manifest of a built simulation: what was
// registered, by whom, in which order. Plain data in deterministic
// order (phases, then registration order); no functions.
export interface SimManifest {
  phases: readonly string[];
  modules: {
    id: string;
    systems: {
      id: string;
      phase: string;
      everyTicks: number;
      offset: number;
      reads: string[];
      emits: string[];
    }[];
    commands: { id: string; emits: string[] }[];
    effects: { id: string; emits: string[] }[];
    channels: string[];
    states: string[];
    inspectors: string[];
    probes: string[];
    modifierDomains: string[];
    unlockDomains: string[];
  }[];
  components: {
    id: string;
    fields: Record<string, string>;
    owner: string | null;
    writer: string | null;
  }[];
  layers: { id: string; type: string; perFaction: boolean; writer: string | null }[];
  messages: { type: string; kind: 'event' | 'intent' | 'command'; visibility?: string }[];
}

export interface Simulation {
  readonly tick: Tick;
  step(): void;
  submit(envelope: CommandEnvelope): void;
  snapshot(observer: FactionId): Snapshot;
  // Events visible to `observer` emitted during the last completed tick —
  // the same visibility filter as Snapshot.events, without building any
  // snapshot channels (used by the runtime to accumulate multi-tick
  // events between posts).
  tickEvents(observer: FactionId): SnapshotEventEntry[];
  // Static registration manifest: does not advance or mutate the sim.
  describe(): SimManifest;
  // Layer keys written during the last completed tick, without building a
  // snapshot (used by the runtime's delta transport).
  changedLayers(): readonly string[];
  commandLog(): CommandEnvelope[];
  timings(): Record<string, { count: number; total: number }>;
  probes(): Record<string, number>;
  serialize(): Serializable;
  hash(): string;
  // Read-only explanation for the UI: null when the handle is invalid or not
  // owned by the observer. Does not advance or mutate the sim.
  inspect(observer: FactionId, handle: EntityHandle): Inspection | null;
}
