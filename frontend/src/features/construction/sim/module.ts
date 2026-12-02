// Construction module (ADR 0012): blueprint reservation, site spawning,
// build/demolish progress, cancellation refunds and salvage. All commands
// validate fully before mutating. The module claims the kernel
// UnderConstruction writer — operational systems exclude those entities.
import type { ContentDb } from '../../../content/index';
import type { EntityHandle, EntityId, FactionId } from '../../../core/index';
import { MILLI } from '../../../core/index';
import type { SimModule, SystemContext, VisibilityQuery } from '../../../kernel/index';
import { Faction, UnderConstruction } from '../../../kernel/index';
import { CaptureCompleted } from '../../capture/protocol';
import { CombatDied } from '../../combat/protocol';
import { CARGO_SLOTS, CargoStore, sget } from '../../logistics/sim/index';
import type { TerrainApi } from '../../terrain/sim/index';
import type { FactionStart } from '../../units/sim/index';
import { HealIntent, SITE_START_HP_BP } from '../../combat/protocol';
import {
  BuildCost,
  BuildSpeed,
  ConstructionCompleted,
  SalvageRate,
  WAITING_LOCKED,
  waitingReasonCode,
} from '../protocol';
import {
  Blueprint,
  Construction,
  Core,
  MODE_BUILD,
  MODE_DEMOLISH,
  ORIGIN_REBUILD,
  RoadSegment,
  Ruin,
  Structure,
} from './components';
import { registerConstructionCommands } from './commands';
import type {
  ConstructionEnv,
  LogisticsQueries,
  RoadSegmentPartsFn,
  RuinPartsFn,
  StructurePartsFn,
} from './env';
import { footprintCells, loadReservations, saveReservations, setFootprintBlocked } from './env';
import { finishDemolition, startSite } from './lifecycle';
import { endProjectOfSegment, registerRoads } from './roads';
import { buildBlocker, deliveredAllowed, spawnBlueprint, spawnRuin, spawnStructure } from './spawn';
import { Salvage } from './components';
import { registerConstructionViews } from './views';

export interface ConstructionOptions {
  structureParts: readonly StructurePartsFn[];
  // Injected road-segment parts (logistics site slots + FixedAttach,
  // combat Health + Targetable); default none.
  segmentParts?: readonly RoadSegmentPartsFn[];
  // Injected health readout (combat wires it); default full.
  healthBp?: (ctx: SystemContext, id: number) => number;
  // Injected ruin parts (capture progress); default none.
  ruinParts?: readonly RuinPartsFn[];
  // Injected observer visibility filter for the structures channel
  // (vision wires it); default all-visible.
  visible?: VisibilityQuery;
  // Injected observer explored query (vision wires it); default all-explored.
  explored?: VisibilityQuery;
  // Injected observer remembered non-own occupancy (vision wires it).
  rememberedOccupied?: VisibilityQuery;
  starts?: readonly FactionStart[];
  // Initial neutral ruins (unowned capture structures present from match start).
  neutralRuins?: readonly { kind: number; x: number; y: number }[];
}

export function createConstructionModule(
  db: ContentDb,
  terrain: TerrainApi,
  logistics: LogisticsQueries,
  options: ConstructionOptions,
): SimModule {
  let env: ConstructionEnv;

  return {
    id: 'frontline_td:construction',
    install(builder) {
      env = {
        db,
        terrain,
        logistics,
        parts: options.structureParts,
        groundCls: db.movementClasses.byId('frontline_td:ground')?.index ?? 0,
        structureW: builder.claimWriter(Structure),
        constructionW: builder.claimWriter(Construction),
        blueprintW: builder.claimWriter(Blueprint),
        ucW: builder.claimWriter(UnderConstruction),
        coreW: builder.claimWriter(Core),
        reservations: new Map(),
        pendingDemolish: new Set(),
        pendingDespawn: new Set(),
        projects: new Map(),
        nextProjectId: 1,
        segmentParts: options.segmentParts ?? [],
        ruinParts: options.ruinParts ?? [],
        ...(options.visible !== undefined ? { visible: options.visible } : {}),
        ...(options.explored !== undefined ? { explored: options.explored } : {}),
        ...(options.rememberedOccupied !== undefined
          ? { rememberedOccupied: options.rememberedOccupied }
          : {}),
      };
      env.reservations.clear();
      env.projects.clear();
      env.nextProjectId = 1;
      env.pendingDemolish.clear();
      env.pendingDespawn.clear();

      // Tag/spawn-only components this module owns but never writes
      // fields of (ADR 0047).
      builder.ownComponent(Salvage);
      builder.ownComponent(Ruin);
      builder.ownComponent(RoadSegment);
      builder.bindStat(BuildSpeed, (ctx, id) => ctx.has(Construction, id));
      builder.bindStat(BuildCost, (ctx, id) => ctx.has(Blueprint, id));
      builder.bindStat(
        SalvageRate,
        (ctx, id) => ctx.has(Structure, id) && !ctx.has(UnderConstruction, id),
      );

      // Per-tick bookkeeping: cleared in capture_fog (after cleanup) so
      // same-tick Cancel -> Place and Cancel + combat death read pendingDemolish.
      builder.system({
        id: 'frontline_td:construction.tick_state',
        phase: 'capture_fog',
        run() {
          env.pendingDemolish.clear();
          env.pendingDespawn.clear();
        },
      });

      builder.state('frontline_td:construction.reservations', {
        save: () => saveReservations(env),
        load: (data) => {
          loadReservations(env, data);
        },
      });

      // Start structures spawn complete before units' onStart (the app
      // installs construction first); they block their footprints so the
      // unit spiral skips those cells. Initial neutral ruins block too.
      builder.onStart((ctx) => {
        for (const start of options.starts ?? []) {
          for (const s of start.structures ?? []) {
            const kind = db.structures.byIndex(s.kind);
            if (kind !== undefined) {
              spawnStructure(env, ctx, start.faction, kind, s.x, s.y, 'complete');
            }
          }
        }
        for (const ruin of options.neutralRuins ?? []) {
          const kind = db.structures.byIndex(ruin.kind);
          if (kind !== undefined && kind.capture !== undefined) {
            spawnRuin(env, ctx, kind, ruin.x, ruin.y);
          }
        }
      });

      // Every tick: build progress capped by delivered materials;
      // demolition and build work rate scale via BuildSpeed (1000/tick baseline).
      builder.system({
        id: 'frontline_td:construction.progress',
        phase: 'construction',
        emits: [ConstructionCompleted, HealIntent],
        run(ctx) {
          const cons = ctx.write(env.constructionW);
          const consR = ctx.read(Construction);
          for (const id of ctx.query([Construction, Structure])) {
            const total = consR.total[id] ?? MILLI;
            const handle = ctx.handleOf(id as EntityId);
            if (handle === null) {
              continue;
            }
            const stepWork = ctx.stat(BuildSpeed, id as EntityId, MILLI);
            if ((consR.mode[id] ?? 0) === MODE_BUILD) {
              const prev = consR.progress[id] ?? 0;
              const allowed = deliveredAllowed(ctx, id, total);
              const next = Math.min(prev + stepWork, allowed);
              cons.progress[id] = next;
              const startHpBp = consR.startHpBp[id] ?? SITE_START_HP_BP;
              const remainBp = 10000 - startHpBp;
              if (next > prev && total > 0 && remainBp > 0) {
                const totalBig = BigInt(total);
                const remainBig = BigInt(remainBp);
                const fromBp = startHpBp + Number((remainBig * BigInt(prev)) / totalBig);
                const toBp =
                  next >= total ? 10000 : startHpBp + Number((remainBig * BigInt(next)) / totalBig);
                if (toBp > fromBp) {
                  ctx.emit(HealIntent, { target: Number(handle), fromBp, toBp });
                }
              }
              if (next >= total) {
                ctx.removeComponent(env.ucW, handle);
                ctx.removeComponent(env.constructionW, handle);
                const st = ctx.read(Structure);
                // Core flags arrive with operational status.
                const coreKind = db.structures.byIndex(st.kind[id] ?? 0);
                if (coreKind?.core === true) {
                  ctx.addComponent(env.coreW, handle);
                }
                ctx.emit(ConstructionCompleted, {
                  handle: Number(handle),
                  kind: st.kind[id] ?? 0,
                  issuer: ctx.read(Faction).id[id] ?? 0,
                });
              }
            } else {
              const next = (consR.progress[id] ?? 0) + stepWork;
              cons.progress[id] = next;
              if (next >= total) {
                finishDemolition(env, db, ctx, id, handle);
              }
            }
          }
        },
      });

      // Every logistics cycle (this phase runs after logistics): try to
      // start activated blueprints in (orderTick, entity id) order.
      builder.system({
        id: 'frontline_td:construction.activate',
        phase: 'construction',
        everyTicks: db.logistics.cycleTicks,
        offset: 0,
        run(ctx) {
          const bp = ctx.read(Blueprint);
          const waiting = ctx.query([Blueprint]).filter((id) => (bp.activated[id] ?? 0) === 1);
          waiting.sort((a, b) => (bp.orderTick[a] ?? 0) - (bp.orderTick[b] ?? 0) || a - b);
          const bpW = waiting.length > 0 ? ctx.write(env.blueprintW) : null;
          for (const id of waiting) {
            const kind = db.structures.byIndex(bp.kind[id] ?? 0);
            const handle = ctx.handleOf(id as EntityId);
            if (kind === undefined || handle === null) {
              continue;
            }
            const fac = ctx.read(Faction);
            const faction = (fac.id[id] ?? 0) as FactionId;
            if (!ctx.isUnlocked(faction, kind.requiresUnlock)) {
              if (bpW !== null) {
                bpW.waitingReason[id] = WAITING_LOCKED;
              }
              continue;
            }
            const blocker = buildBlocker(env, ctx, faction, kind, bp.x[id] ?? 0, bp.y[id] ?? 0, id);
            if (blocker === null) {
              startSite(env, db, ctx, id, handle);
            } else if (bpW !== null) {
              bpW.waitingReason[id] = waitingReasonCode(blocker);
            }
          }
        },
      });

      // Every cycle: empty salvage piles despawn (shipped home or never
      // covered by the network).
      builder.system({
        id: 'frontline_td:construction.salvage_gc',
        phase: 'construction',
        everyTicks: db.logistics.cycleTicks,
        offset: 0,
        run(ctx) {
          const store = ctx.read(CargoStore);
          for (const id of ctx.query([Salvage, CargoStore])) {
            let empty = true;
            for (let i = 0; i < CARGO_SLOTS; i++) {
              if (sget(store, 'amt', i, id) > 0) {
                empty = false;
              }
            }
            const handle = ctx.handleOf(id as EntityId);
            if (empty && handle !== null) {
              ctx.despawn(handle);
            }
          }
        },
      });

      // Dead structures free their footprint in the same cleanup phase,
      // before combat's despawn runs — module order fixes the structural
      // queue (despawn order is observable through entity-id reuse).
      // Capture structures collapse into blocking ruins; buildable non-core
      // structures destroyed while active/under-build leave a dormant rebuild
      // blueprint (never when demolishing).
      builder.system({
        id: 'frontline_td:construction.free_dead',
        phase: 'cleanup',
        reads: [CombatDied],
        run(ctx) {
          const st = ctx.read(Structure);
          const fac = ctx.read(Faction);
          const cons = ctx.read(Construction);
          for (const p of ctx.read(CombatDied)) {
            const id = ctx.resolve(p.handle as EntityHandle);
            if (id === null) {
              continue;
            }
            // Destroyed road segment: its materials are lost and the
            // project ends; paved cells stay paved.
            if (ctx.has(RoadSegment, id)) {
              endProjectOfSegment(env, ctx, id);
            }
            if (!ctx.has(Structure, id)) {
              continue;
            }
            const kind = db.structures.byIndex(st.kind[id] ?? 0);
            if (kind === undefined) {
              continue;
            }
            const x = st.x[id] ?? 0;
            const y = st.y[id] ?? 0;
            // Capture structures (outposts) collapse into ruins: the
            // footprint stays blocked and ownership resets to nobody.
            if (kind.capture !== undefined) {
              spawnRuin(env, ctx, kind, x, y);
              continue;
            }
            setFootprintBlocked(env, kind, x, y, false);
            const isDemolishing =
              (ctx.has(Construction, id) && (cons.mode[id] ?? 0) === MODE_DEMOLISH) ||
              env.pendingDemolish.has(id);
            if (
              !isDemolishing &&
              kind.build !== undefined &&
              kind.core !== true &&
              ctx.has(Faction, id)
            ) {
              const owner = (fac.id[id] ?? 0) as FactionId;
              const reserved = env.reservations.get(owner);
              let reservedHits = 0;
              if (reserved !== undefined) {
                footprintCells(
                  kind,
                  x,
                  y,
                  (cell) => {
                    if ((reserved.get(cell) ?? 0) !== 0) {
                      reservedHits += 1;
                    }
                  },
                  env.terrain.width,
                );
              }
              if (reservedHits === 0) {
                spawnBlueprint(env, ctx, owner, kind, x, y, {
                  activated: 0,
                  orderTick: 0,
                  origin: ORIGIN_REBUILD,
                });
              }
            }
          }
        },
      });

      // A completed capture despawns the ruin and replaces it with a
      // fresh site for the captor (capture never rewrites Faction).
      builder.system({
        id: 'frontline_td:construction.capture_rebuild',
        phase: 'construction',
        reads: [CaptureCompleted],
        run(ctx) {
          const st = ctx.read(Structure);
          for (const p of ctx.read(CaptureCompleted)) {
            const id = ctx.resolve(p.ruin as EntityHandle);
            if (id === null || !ctx.has(Ruin, id)) {
              continue;
            }
            const kind = db.structures.byIndex(p.kind);
            if (kind === undefined || kind.capture === undefined) {
              continue;
            }
            ctx.despawn(ctx.handleOf(id) as EntityHandle);
            const costBp = kind.capture.rebuildCostBp;
            spawnStructure(
              env,
              ctx,
              p.faction as FactionId,
              kind,
              st.x[id] ?? 0,
              st.y[id] ?? 0,
              'site',
              {
                totalTicks: kind.capture.rebuildTicks,
                freeSite: costBp === 0,
                ...(costBp > 0 ? { costScaleBp: costBp } : {}),
                startHpBp: kind.capture.rebuildStartHpBp,
              },
            );
          }
        },
      });

      registerConstructionCommands(builder, env, db);
      registerRoads(builder, env, db, options.healthBp);
      registerConstructionViews(builder, env, db, options.healthBp, options.visible);
    },
  };
}
