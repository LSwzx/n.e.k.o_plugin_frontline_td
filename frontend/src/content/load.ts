// Content pipeline (ADR 0022): validates every base-pack registry against
// its feature schema, checks ids, assigns numeric indices by sorting full
// ids, runs conversions (ADR 0020) and checks cross-registry references.
// Every problem is collected and reported in ONE error; the db is returned
// to the caller — module-level caching is not allowed.
import type { ContentId } from '../core/index';
import { MILLI, TICKS_PER_SECOND, contentId, floorDiv, parseContentId } from '../core/index';
import { s } from '../core/index';
import type { AnySchema, Infer } from '../core/index';
import { cargoSchema, logisticsConfigSchema } from '../features/logistics/content';
import { decodeMap } from '../features/terrain/content';
import type { MapContent, SurfaceVisual, TerrainGrid } from '../features/terrain/content';
import { mapSchema, movementClassSchema, surfaceSchema } from '../features/terrain/content';
import { traitSchema } from '../features/traits/content';
import { unitSchema } from '../features/units/content';
import { DEFAULT_UNIT_VISION_CELLS } from '../features/vision/content';
import { BASE_PACK_CONTENT } from './packs';
import {
  canonicalTags,
  createStoreResolver,
  resolveStructures,
  resolveWeapon,
  structureSchema,
} from './resolve-structures';
export type { ResolvedStoreProfile, ResolvedStructure, ResolvedWeapon } from './resolve-structures';
import type { ResolvedStoreProfile, ResolvedStructure, ResolvedWeapon } from './resolve-structures';

interface Registry<T> {
  byId(id: string): T | undefined;
  byIndex(index: number): T | undefined;
  readonly list: readonly T[];
}

interface ResolvedMovementClass {
  id: ContentId;
  index: number;
}

export interface ResolvedSurface {
  id: ContentId;
  index: number;
  // Per movement-class index step cost; -1 = impassable.
  costs: readonly number[];
  speedBp: number;
  color: string;
  // Render-only hint; optional in type so unit test surface fixtures stay minimal.
  visual?: SurfaceVisual;
  // Deposit cargo index on harvestable ground.
  deposit?: number;
}

export interface ResolvedUnit {
  id: ContentId;
  index: number;
  // cells/tick (speed / TICKS_PER_SECOND)
  cellsPerTick: number;
  radius: number;
  movementClass: number;
  hp: number;
  stores?: readonly ResolvedStoreProfile[];
  weapon?: ResolvedWeapon;
  // Logistics interception strength in basis points.
  interceptor?: { strengthBp: number };
  // Render-only shape hint; always resolved (default cylinder ×1).
  visual: { shape: 'cylinder' | 'cone' | 'box' | 'sphere'; scale: number };
  // Sight radius in cells (M5 fog; default 6).
  vision: number;
  readonly tags: readonly ContentId[];
  readonly requiresUnlock?: ContentId;
}

interface ResolvedCargo {
  id: ContentId;
  index: number;
}

// One road level; level >= 1 carries the build profile used by road
// segments (per-cell cost in milli, build ticks per cell, flat hp).
interface ResolvedRoadLevel {
  multiplierBp: number;
  cost?: readonly { cargo: number; milli: number }[];
  ticksPerCell?: number;
  segmentHp?: number;
}

interface ResolvedLogisticsConfig {
  cycleTicks: number;
  // Milli a vehicle carries per trip.
  vehicleLoadMilli: number;
  // Cost units a single vehicle travels per cycle.
  vehicleTravelPerCycle: number;
  lowThresholdBp: number;
  lowSpeedBp: number;
  emptySpeedBp: number;
  hpBandsBp: readonly { aboveBp: number; factorBp: number }[];
  roadLevels: readonly ResolvedRoadLevel[];
  // Cells per road project segment.
  segmentCells: number;
  // Interception corridor half-width in cells.
  corridorWidth: number;
}

export interface ResolvedMap {
  id: ContentId;
  index: number;
  width: number;
  height: number;
  points: MapContent['points'];
  grid: TerrainGrid;
}

// A trait deal (ADR 0066): what the faction gets now and how much harder the
// next waves become. Effects are mode knobs resolved here so the sim module
// never re-reads content units.
export interface ResolvedTrait {
  id: ContentId;
  index: number;
  difficulty: number;
  grantMilli: number;
  waveCapDelta: number;
  breatherBp: number;
}

export interface ContentDb {
  surfaces: Registry<ResolvedSurface>;
  movementClasses: Registry<ResolvedMovementClass>;
  units: Registry<ResolvedUnit>;
  maps: Registry<ResolvedMap>;
  cargos: Registry<ResolvedCargo>;
  structures: Registry<ResolvedStructure>;
  logistics: ResolvedLogisticsConfig;
  traits: Registry<ResolvedTrait>;
}

const BASE_PACK_PREFIX = 'frontline_td:';
const TAG_KIND_UNIT = contentId('frontline_td:kind.unit');
const TAG_ROLE_COMBAT = contentId('frontline_td:role.combat');
const TAG_ROLE_INTERCEPTOR = contentId('frontline_td:role.interceptor');

// Local name of a content id ('pack:name' → 'name'); ids without a
// namespace pass through unchanged. UI display only — never match
// behaviour by local name.
export function localName(id: string): string {
  return id.split(':')[1] ?? id;
}

function makeRegistry<T extends { index: number; id: string }>(entries: readonly T[]): Registry<T> {
  const byId = new Map<string, T>();
  for (const entry of entries) {
    byId.set(entry.id, entry);
  }
  return {
    byId: (id) => byId.get(id),
    byIndex: (index) => entries[index],
    list: entries,
  };
}

// Validate + index one registry. Returns parsed entries sorted by full id
// with `index` assigned, or appends to `errors`.
function indexRegistry<S extends AnySchema>(
  registry: string,
  schema: S,
  raw: readonly unknown[],
  errors: string[],
): Infer<S>[] {
  const parsed: Infer<S>[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const result = s.validate(schema, entry);
    if (!result.ok) {
      errors.push(`${registry}${result.path.slice(1)}: ${result.message}`);
      continue;
    }
    const value = result.value as Infer<S> & { id?: string };
    const id = typeof value.id === 'string' ? value.id : '';
    if (!id.startsWith(BASE_PACK_PREFIX)) {
      errors.push(`${registry}: id '${id}' is not in the base pack`);
    }
    if (seen.has(id)) {
      errors.push(`${registry}: duplicate id '${id}'`);
    }
    seen.add(id);
    parsed.push(result.value);
  }
  parsed.sort((a, b) => {
    const ai = (a as { id?: string }).id ?? '';
    const bi = (b as { id?: string }).id ?? '';
    return ai < bi ? -1 : ai > bi ? 1 : 0;
  });
  return parsed;
}

export interface ContentSource {
  surfaces: readonly unknown[];
  movementClasses: readonly unknown[];
  units: readonly unknown[];
  maps: readonly unknown[];
  cargos: readonly unknown[];
  structures: readonly unknown[];
  logistics: unknown;
  // Optional so fixtures that predate the trait registry stay valid.
  traits?: readonly unknown[];
}

export function loadContent(source: ContentSource = BASE_PACK_CONTENT): ContentDb {
  const errors: string[] = [];

  const classEntries = indexRegistry<typeof movementClassSchema>(
    'movementClasses',
    movementClassSchema,
    source.movementClasses,
    errors,
  );
  const surfaceEntries = indexRegistry<typeof surfaceSchema>(
    'surfaces',
    surfaceSchema,
    source.surfaces,
    errors,
  );
  const unitEntries = indexRegistry<typeof unitSchema>('units', unitSchema, source.units, errors);
  const mapEntries = indexRegistry<typeof mapSchema>('maps', mapSchema, source.maps, errors);
  const cargoEntries = indexRegistry<typeof cargoSchema>(
    'cargos',
    cargoSchema,
    source.cargos,
    errors,
  );
  const structureEntries = indexRegistry<typeof structureSchema>(
    'structures',
    structureSchema,
    source.structures,
    errors,
  );
  const traitEntries = indexRegistry<typeof traitSchema>(
    'traits',
    traitSchema,
    source.traits ?? [],
    errors,
  );

  const resolvedClasses: ResolvedMovementClass[] = classEntries.map((entry, index) => ({
    id: entry.id,
    index,
  }));
  const classIndex = new Map<string, number>(resolvedClasses.map((c) => [c.id, c.index]));

  const resolvedCargos: ResolvedCargo[] = cargoEntries.map((entry, index) => ({
    id: entry.id,
    index,
  }));
  const cargoIndex = new Map<string, number>(resolvedCargos.map((c) => [c.id, c.index]));

  const resolvedSurfaces: ResolvedSurface[] = surfaceEntries.map((entry, index) => {
    const costs = new Array<number>(resolvedClasses.length).fill(-1);
    for (const [classId, cost] of Object.entries(entry.costs)) {
      const ci = classIndex.get(classId);
      if (ci === undefined) {
        errors.push(`surfaces: '${entry.id}' costs reference unknown movement class '${classId}'`);
        continue;
      }
      costs[ci] = cost;
    }
    let deposit: number | undefined;
    if (entry.deposit !== undefined) {
      const cargo = cargoIndex.get(entry.deposit);
      if (cargo === undefined) {
        errors.push(`surfaces: '${entry.id}' deposit references unknown cargo '${entry.deposit}'`);
      } else {
        deposit = cargo;
      }
    }
    return {
      id: entry.id,
      index,
      costs,
      speedBp: entry.speedBp,
      color: entry.color,
      visual: entry.visual ?? 'meadow',
      ...(deposit !== undefined ? { deposit } : {}),
    };
  });
  const surfaceIdToIndex = new Map<string, number>(resolvedSurfaces.map((s_) => [s_.id, s_.index]));

  // Pack logistics config: cycle length drives every per-cycle conversion.
  const configResult = s.validate(logisticsConfigSchema, source.logistics);
  if (!configResult.ok) {
    errors.push(`logistics${configResult.path.slice(1)}: ${configResult.message}`);
  }
  const config = configResult.ok
    ? configResult.value
    : {
        cycleSeconds: 1,
        vehicle: { load: 1, speed: 1 },
        lowThresholdBp: 0,
        lowSpeedBp: 0,
        emptySpeedBp: 0,
        hpBandsBp: [],
        roadLevels: [{ multiplierBp: 10000 }],
        segmentCells: 8,
        corridorWidth: 1.5,
      };
  const cycleTicks = Math.max(1, Math.round(config.cycleSeconds * TICKS_PER_SECOND));
  const roadLevels: ResolvedRoadLevel[] = config.roadLevels.map((l, i) => {
    if (i === 0) {
      return { multiplierBp: l.multiplierBp };
    }
    if (
      l.costPerCell === undefined ||
      l.secondsPerCell === undefined ||
      l.segmentHp === undefined
    ) {
      errors.push(
        `logistics.roadLevels[${i}]: buildable levels need costPerCell, secondsPerCell and segmentHp`,
      );
      return { multiplierBp: l.multiplierBp };
    }
    const cost: { cargo: number; milli: number }[] = [];
    for (const [cargoId, units] of Object.entries(l.costPerCell)) {
      const cargo = cargoIndex.get(cargoId);
      if (cargo === undefined) {
        errors.push(`logistics.roadLevels[${i}] costPerCell references unknown cargo '${cargoId}'`);
        continue;
      }
      cost.push({ cargo, milli: units * MILLI });
    }
    cost.sort((a, b) => a.cargo - b.cargo);
    return {
      multiplierBp: l.multiplierBp,
      cost,
      ticksPerCell: Math.max(1, Math.round(l.secondsPerCell * TICKS_PER_SECOND)),
      segmentHp: l.segmentHp,
    };
  });
  const logistics: ResolvedLogisticsConfig = {
    cycleTicks,
    vehicleLoadMilli: Math.round(config.vehicle.load * MILLI),
    // speed (cells/s) × cycleTicks × 10 cost units / TICKS_PER_SECOND.
    vehicleTravelPerCycle: floorDiv(
      Math.round(config.vehicle.speed * MILLI) * cycleTicks * 10,
      TICKS_PER_SECOND * MILLI,
    ),
    lowThresholdBp: config.lowThresholdBp,
    lowSpeedBp: config.lowSpeedBp,
    emptySpeedBp: config.emptySpeedBp,
    hpBandsBp: config.hpBandsBp,
    roadLevels,
    segmentCells: config.segmentCells,
    corridorWidth: config.corridorWidth,
  };

  const resolveStores = createStoreResolver(cargoIndex, cycleTicks, errors);

  const resolvedUnits: ResolvedUnit[] = unitEntries.map((entry, index) => {
    const movementClass = classIndex.get(entry.movementClass);
    if (movementClass === undefined) {
      errors.push(
        `units: '${entry.id}' references unknown movement class '${entry.movementClass}'`,
      );
    }
    const stores = resolveStores(`units: '${entry.id}'`, entry.stores);
    const weapon = resolveWeapon(`units: '${entry.id}'`, entry.weapon, cargoIndex, errors);
    const tags = canonicalTags([
      entry.id,
      TAG_KIND_UNIT,
      contentId(
        `frontline_td:move.${parseContentId(entry.movementClass)?.name ?? entry.movementClass}`,
      ),
      ...(weapon !== undefined ? [TAG_ROLE_COMBAT] : []),
      ...(entry.interceptor !== undefined ? [TAG_ROLE_INTERCEPTOR] : []),
      ...(entry.tags ?? []),
    ]);
    return {
      id: entry.id,
      index,
      cellsPerTick: entry.speed / TICKS_PER_SECOND,
      radius: entry.radius,
      movementClass: movementClass ?? -1,
      hp: entry.hp,
      tags,
      ...(entry.requiresUnlock !== undefined ? { requiresUnlock: entry.requiresUnlock } : {}),
      ...(stores !== undefined ? { stores } : {}),
      ...(weapon !== undefined ? { weapon } : {}),
      ...(entry.interceptor !== undefined
        ? { interceptor: { strengthBp: entry.interceptor.strength } }
        : {}),
      visual: (entry.visual ?? { shape: 'cylinder', scale: 1 }) as ResolvedUnit['visual'],
      vision: entry.vision ?? DEFAULT_UNIT_VISION_CELLS,
    };
  });

  const unitIndex = new Map<string, number>(resolvedUnits.map((u) => [u.id, u.index]));
  const resolvedStructures = resolveStructures(
    structureEntries,
    cargoIndex,
    unitIndex,
    resolveStores,
    errors,
  );

  const resolvedMaps: ResolvedMap[] = mapEntries.map((entry, index) => {
    const decoded = decodeMap(entry, (id) => surfaceIdToIndex.get(id));
    if ('errors' in decoded) {
      errors.push(...decoded.errors);
      return {
        id: entry.id,
        index,
        width: entry.width,
        height: entry.height,
        points: entry.points,
        grid: {
          width: entry.width,
          height: entry.height,
          heights: new Uint8Array(entry.width * entry.height),
          surfaces: new Uint16Array(entry.width * entry.height),
          ramps: new Uint8Array(entry.width * entry.height),
        },
      };
    }
    return {
      id: entry.id,
      index,
      width: entry.width,
      height: entry.height,
      points: entry.points,
      grid: decoded.grid,
    };
  });

  if (errors.length > 0) {
    throw new Error(`content load failed:\n${errors.map((e) => `  - ${e}`).join('\n')}`);
  }

  return {
    surfaces: makeRegistry(resolvedSurfaces),
    movementClasses: makeRegistry(resolvedClasses),
    units: makeRegistry(resolvedUnits),
    maps: makeRegistry(resolvedMaps),
    cargos: makeRegistry(resolvedCargos),
    structures: makeRegistry(resolvedStructures),
    logistics,
    traits: makeRegistry(
      traitEntries.map((entry, index) => ({
        id: entry.id,
        index,
        difficulty: entry.difficulty,
        grantMilli: Math.round(entry.grant * MILLI),
        waveCapDelta: entry.waveCapDelta ?? 0,
        breatherBp: entry.breatherBp ?? 10_000,
      })),
    ),
  };
}
