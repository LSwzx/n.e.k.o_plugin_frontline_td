// Production module: one construction-phase system converts inputs into
// outputs inside the structure's own CargoStore via logistics intents.
// Recipes come from the structure kind's resolved producer profile.
import type { ContentDb } from '../../../content/index';
import { floorDiv, MILLI, toFactionId } from '../../../core/index';
import type { EntityId, FactionId } from '../../../core/index';
import type { SimModule, SystemContext } from '../../../kernel/index';
import { Faction, InWorld, OPERATIONAL_EXCLUDE, UnderConstruction } from '../../../kernel/index';
import { ConsumeIntent, DepositIntent, SLOT_EXPORT } from '../../logistics/protocol';
import { CARGO_SLOTS, CargoStore, sget } from '../../logistics/sim/index';
import type { CargoRead } from '../../logistics/sim/index';
import { Position } from '../../movement/sim/index';
import { SpawnIntent } from '../../units/protocol';
import {
  PRODUCTION_INSPECTOR_ID,
  ProductionSpeed,
  type ProductionInspection,
  type ProductionStateName,
} from '../protocol';
import { Producer } from './components';

// Total amount of a cargo across the store's slots.
function storeAmount(store: CargoRead, id: number, cargo: number): number {
  let total = 0;
  for (let i = 0; i < CARGO_SLOTS; i++) {
    if (sget(store, 'cargo', i, id) === cargo) {
      total += sget(store, 'amt', i, id);
    }
  }
  return total;
}

// True when some export slot can take the full output amount.
function hasExportRoom(store: CargoRead, id: number, cargo: number, milli: number): boolean {
  for (let i = 0; i < CARGO_SLOTS; i++) {
    if (
      sget(store, 'cargo', i, id) === cargo &&
      (sget(store, 'flags', i, id) & SLOT_EXPORT) !== 0 &&
      sget(store, 'amt', i, id) + milli <= sget(store, 'cap', i, id)
    ) {
      return true;
    }
  }
  return false;
}

// Scan unitOutput starting at `cycle % len` and pick the first unlocked unit.
function pickUnlockedUnit(
  db: ContentDb,
  ctx: SystemContext,
  faction: FactionId,
  unitOutput: readonly string[],
  cycle: number,
): { baseIdx: number; chosenIdx: number; offset: number; unitId: string } | null {
  const len = unitOutput.length;
  const baseIdx = cycle % len;
  for (let offset = 0; offset < len; offset++) {
    const chosenIdx = (baseIdx + offset) % len;
    const unitId = unitOutput[chosenIdx];
    const unitKind = unitId !== undefined ? db.units.byId(unitId) : undefined;
    if (unitId !== undefined && ctx.isUnlocked(faction, unitKind?.requiresUnlock)) {
      return { baseIdx, chosenIdx, offset, unitId };
    }
  }
  return null;
}

export function createProductionModule(db: ContentDb): SimModule {
  return {
    id: 'frontline_td:production',
    install(builder) {
      const producerW = builder.claimWriter(Producer);
      builder.bindStat(
        ProductionSpeed,
        (ctx, id) => ctx.has(Producer, id) && !ctx.has(UnderConstruction, id),
      );

      // Per tick: idle producers check inputs and output room, emit
      // ConsumeIntent and start; running producers count up and emit
      // DepositIntent when done.
      builder.system({
        id: 'frontline_td:production.craft',
        phase: 'construction',
        emits: [ConsumeIntent, DepositIntent, SpawnIntent],
        run(ctx) {
          const prod = ctx.write(producerW);
          const prodR = ctx.read(Producer);
          const store = ctx.read(CargoStore);
          const pos = ctx.read(Position);
          const fac = ctx.read(Faction);
          for (const id of ctx.query([Producer, InWorld, CargoStore], OPERATIONAL_EXCLUDE)) {
            const kind = db.structures.byIndex(prodR.kind[id] ?? 0);
            const recipe = kind?.producer;
            const handle = ctx.handleOf(id as EntityId);
            if (recipe === undefined || handle === null || kind === undefined) {
              continue;
            }
            // Cycle length: ramp step function on match tick (latest
            // entry with atTicks <= now wins), else recipe.timeTicks.
            let timeTicks = recipe.timeTicks;
            if (recipe.ramp !== undefined) {
              for (const step of recipe.ramp) {
                if (step.atTicks <= ctx.tick) {
                  timeTicks = step.timeTicks;
                }
              }
            }
            const total = timeTicks * MILLI;
            const progress = prodR.progress[id] ?? 0;
            const stepWork = ctx.stat(ProductionSpeed, id as EntityId, MILLI);
            if (progress === 0) {
              const unitOutput = recipe.unitOutput;
              if (unitOutput !== undefined && unitOutput.length > 0) {
                const picked = pickUnlockedUnit(
                  db,
                  ctx,
                  toFactionId(fac.id[id] ?? 0),
                  unitOutput,
                  prodR.cycle[id] ?? 0,
                );
                if (picked === null) {
                  continue;
                }
                if (picked.offset > 0) {
                  prod.cycle[id] = picked.chosenIdx;
                }
              }
              const ready =
                recipe.inputs.every(
                  (input) => storeAmount(store, id, input.cargo) >= input.milli,
                ) &&
                recipe.outputs.every((output) =>
                  hasExportRoom(store, id, output.cargo, output.milli),
                );
              if (!ready || stepWork <= 0) {
                continue;
              }
              for (const input of recipe.inputs) {
                ctx.emit(ConsumeIntent, {
                  handle: Number(handle),
                  cargo: input.cargo,
                  amount: input.milli,
                });
              }
              prod.progress[id] = Math.min(total, stepWork);
            } else {
              if (stepWork <= 0) {
                continue;
              }
              const next = progress + stepWork;
              if (next >= total) {
                for (const output of recipe.outputs) {
                  ctx.emit(DepositIntent, {
                    handle: Number(handle),
                    cargo: output.cargo,
                    amount: output.milli,
                  });
                }
                // Unit recipes emit a spawn intent per cycle; the exit
                // point is the structure's bottom-edge centre and the
                // units module spirals out from there.
                const unitOutput = recipe.unitOutput;
                if (unitOutput !== undefined && unitOutput.length > 0) {
                  const currentIdx = (prodR.cycle[id] ?? 0) % unitOutput.length;
                  const nextIdx = (currentIdx + 1) % unitOutput.length;
                  ctx.emit(SpawnIntent, {
                    faction: fac.id[id] ?? 0,
                    kind: unitOutput[currentIdx] as string,
                    x: pos.x[id] ?? 0,
                    y: (pos.y[id] ?? 0) + kind.footprint.h / 2 + 0.5,
                    source: Number(handle),
                  });
                  prod.cycle[id] = nextIdx;
                }
                prod.progress[id] = 0;
              } else {
                prod.progress[id] = next;
              }
            }
          }
        },
      });

      // Inspector: producing / waiting for inputs (which) / output full.
      builder.inspector(PRODUCTION_INSPECTOR_ID, (ctx, id) => {
        if (!ctx.has(Producer, id)) {
          return null;
        }
        const prodR = ctx.read(Producer);
        const store = ctx.read(CargoStore);
        const fac = ctx.read(Faction);
        const kind = db.structures.byIndex(prodR.kind[id] ?? 0);
        const recipe = kind?.producer;
        if (recipe === undefined) {
          return null;
        }
        let timeTicks = recipe.timeTicks;
        if (recipe.ramp !== undefined) {
          for (const step of recipe.ramp) {
            if (step.atTicks <= ctx.tick) {
              timeTicks = step.timeTicks;
            }
          }
        }
        const progress = prodR.progress[id] ?? 0;
        const unitOutput = recipe.unitOutput;
        let nextUnit: string | undefined;
        if (unitOutput !== undefined && unitOutput.length > 0) {
          const baseIdx = (prodR.cycle[id] ?? 0) % unitOutput.length;
          if (progress === 0) {
            const faction = ctx.has(Faction, id) ? toFactionId(fac.id[id] ?? 0) : toFactionId(0);
            const picked = pickUnlockedUnit(db, ctx, faction, unitOutput, prodR.cycle[id] ?? 0);
            if (picked === null) {
              const baseNext = unitOutput[baseIdx];
              return {
                state: 'locked',
                progress: 0,
                total: timeTicks,
                missing: [],
                full: [],
                ...(baseNext !== undefined ? { nextUnit: baseNext } : {}),
              } satisfies ProductionInspection;
            }
            nextUnit = picked.unitId;
          } else {
            nextUnit = unitOutput[baseIdx];
          }
        }
        const missing = recipe.inputs
          .filter((input) => storeAmount(store, id, input.cargo) < input.milli)
          .map((input) => input.cargo);
        const full = recipe.outputs
          .filter((output) => !hasExportRoom(store, id, output.cargo, output.milli))
          .map((output) => output.cargo);
        const state: ProductionStateName =
          progress > 0
            ? 'producing'
            : missing.length > 0
              ? 'waiting_inputs'
              : full.length > 0
                ? 'output_full'
                : 'ready';
        const base = {
          state,
          progress: Math.min(timeTicks, floorDiv(progress, MILLI)),
          total: timeTicks,
          missing,
          full,
        };
        if (nextUnit !== undefined) {
          return { ...base, nextUnit } satisfies ProductionInspection;
        }
        return base satisfies ProductionInspection;
      });
    },
  };
}
