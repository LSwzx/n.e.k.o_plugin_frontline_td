import { describe, expect, it } from 'vitest';
import { loadContent } from './load';
import { BASE_PACK_CONTENT } from './packs';
import type { ContentSource } from './load';
import { proto01 } from './frontline_td/maps/proto_01';
import { contentId } from '../core/index';
import type { MapContent } from '../features/terrain/content';

function sourceWith(overrides: Partial<ContentSource>): ContentSource {
  return { ...BASE_PACK_CONTENT, ...overrides };
}

describe('loadContent', () => {
  it('loads the base pack and exposes registries', () => {
    const db = loadContent();
    expect(db.surfaces.list.length).toBe(6);
    expect(db.movementClasses.list).toHaveLength(1);
    expect(db.movementClasses.byId('frontline_td:ground')?.index).toBe(0);
    expect(db.units.byId('frontline_td:robot')?.cellsPerTick).toBeCloseTo(0.125);
    const map = db.maps.byId('frontline_td:proto_01');
    expect(map?.grid.width).toBe(96);
    expect(map?.grid.heights).toHaveLength(96 * 64);
  });

  it('assigns numeric indices by sorting full ids', () => {
    const db = loadContent();
    const ids = db.surfaces.list.map((s) => s.id);
    expect([...ids].sort()).toEqual(ids);
  });

  it('resolves surface costs into per-class arrays', () => {
    const db = loadContent();
    const ground = db.surfaces.byId('frontline_td:ground');
    const rock = db.surfaces.byId('frontline_td:rock');
    expect(ground?.costs[0]).toBe(10);
    expect(rock?.costs[0]).toBe(-1);
  });

  it('reports a bad legend surface', () => {
    const map: MapContent = {
      ...proto01,
      legend: { '.': { surface: contentId('frontline_td:nope'), height: 0 } },
      rows: ['.'.repeat(96), ...proto01.rows.slice(1)],
    };
    expect(() => loadContent(sourceWith({ maps: [map] }))).toThrow(/unknown surface/);
  });

  it('reports a bad unit movement class', () => {
    const units = [
      {
        id: contentId('frontline_td:bad'),
        speed: 1,
        radius: 0.5,
        movementClass: contentId('frontline_td:flying'),
        hp: 100,
      },
    ];
    expect(() => loadContent(sourceWith({ units }))).toThrow(/unknown movement class/);
  });

  it('reports a bad surface cost class', () => {
    const surfaces = [
      {
        id: contentId('frontline_td:x'),
        costs: { 'frontline_td:flying': 5 },
        speedBp: 10000,
        color: '#000000',
      },
    ];
    expect(() => loadContent(sourceWith({ surfaces }))).toThrow(/unknown movement class/);
  });

  it('reports map row/width mismatches', () => {
    const map: MapContent = { ...proto01, rows: ['short', ...proto01.rows.slice(1)] };
    expect(() => loadContent(sourceWith({ maps: [map] }))).toThrow(/length/);
    const map2: MapContent = { ...proto01, rows: proto01.rows.slice(0, 63) };
    expect(() => loadContent(sourceWith({ maps: [map2] }))).toThrow(/expected 64 rows/);
  });

  it('collects all problems into one error', () => {
    const map: MapContent = { ...proto01, rows: proto01.rows.slice(0, 10) };
    const units = [
      {
        id: contentId('frontline_td:bad'),
        speed: 1,
        radius: 0.5,
        movementClass: contentId('frontline_td:flying'),
        hp: 100,
      },
    ];
    let message = '';
    try {
      loadContent(sourceWith({ maps: [map], units }));
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('expected 64 rows');
    expect(message).toContain('unknown movement class');
  });

  it('resolves expected build categories and rejects invalid categories', () => {
    const db = loadContent();
    expect(db.structures.byId('frontline_td:station')?.build?.category).toBe('logistics');
    expect(db.structures.byId('frontline_td:supply_depot')?.build?.category).toBe('logistics');
    expect(db.structures.byId('frontline_td:miner')?.build?.category).toBe('production');
    expect(db.structures.byId('frontline_td:power_plant')?.build?.category).toBe('production');
    expect(db.structures.byId('frontline_td:ammo_factory')?.build?.category).toBe('production');
    expect(db.structures.byId('frontline_td:turret')?.build?.category).toBe('military');
    expect(db.structures.byId('frontline_td:robot_factory')?.build?.category).toBe('military');

    const badStructures = [
      {
        id: contentId('frontline_td:bad_cat'),
        footprint: { w: 1, h: 1 },
        visual: { height: 1 },
        build: {
          cost: { 'frontline_td:material': 10 },
          time: 1,
          demolishTime: 1,
          salvageBp: 5000,
          category: 'invalid_category',
        },
      },
    ];
    expect(() => loadContent(sourceWith({ structures: badStructures }))).toThrow(
      /must be one of logistics, production, military/,
    );

    const defaultStructures = [
      {
        id: contentId('frontline_td:default_cat'),
        footprint: { w: 1, h: 1 },
        visual: { height: 1 },
        build: {
          cost: { 'frontline_td:material': 10 },
          time: 1,
          demolishTime: 1,
          salvageBp: 5000,
        },
      },
    ];
    const defaultDb = loadContent(sourceWith({ structures: defaultStructures }));
    expect(defaultDb.structures.byId('frontline_td:default_cat')?.build?.category).toBe(
      'production',
    );
  });

  it('derives sorted deduplicated capability tags and preserves requiresUnlock', () => {
    const baseDb = loadContent();
    expect(baseDb.units.byId('frontline_td:robot')?.tags).toEqual([
      'frontline_td:kind.unit',
      'frontline_td:move.ground',
      'frontline_td:robot',
      'frontline_td:role.combat',
    ]);
    expect(baseDb.units.byId('frontline_td:raider')?.tags).toEqual([
      'frontline_td:kind.unit',
      'frontline_td:move.ground',
      'frontline_td:raider',
      'frontline_td:role.combat',
      'frontline_td:role.interceptor',
    ]);
    expect(baseDb.structures.byId('frontline_td:main_base')?.tags).toEqual([
      'frontline_td:kind.structure',
      'frontline_td:main_base',
      'frontline_td:role.core',
      'frontline_td:role.logistics',
      'frontline_td:role.producer',
    ]);
    expect(baseDb.structures.byId('frontline_td:turret')?.tags).toEqual([
      'frontline_td:cat.military',
      'frontline_td:kind.structure',
      'frontline_td:role.combat',
      'frontline_td:role.turret',
      'frontline_td:turret',
    ]);
    expect(baseDb.units.byId('frontline_td:robot')?.requiresUnlock).toBeUndefined();
    expect(baseDb.structures.byId('frontline_td:turret')?.requiresUnlock).toBeUndefined();

    const customUnits = [
      {
        id: contentId('frontline_td:custom_scout'),
        speed: 2,
        radius: 0.4,
        movementClass: contentId('frontline_td:ground'),
        hp: 30,
        tags: [
          contentId('frontline_td:zz_custom'),
          contentId('frontline_td:kind.unit'),
          contentId('frontline_td:aa_custom'),
          contentId('frontline_td:aa_custom'),
        ],
        requiresUnlock: contentId('frontline_td:unlock.scout'),
      },
    ];
    const customStructures = [
      {
        id: contentId('frontline_td:custom_node'),
        footprint: { w: 2, h: 2 },
        visual: { height: 1 },
        node: { connect: 10, service: 4, vehicles: 2 },
        build: {
          cost: { 'frontline_td:material': 10 },
          time: 1,
          demolishTime: 1,
          salvageBp: 5000,
          category: 'logistics',
        },
        tags: [
          contentId('frontline_td:zz_tag'),
          contentId('frontline_td:role.logistics'),
          contentId('frontline_td:aa_tag'),
        ],
        requiresUnlock: contentId('frontline_td:unlock.node'),
      },
      {
        id: contentId('frontline_td:wall'),
        footprint: { w: 1, h: 1 },
        visual: { height: 1 },
        hp: 500,
        build: {
          cost: { 'frontline_td:material': 5 },
          time: 1,
          demolishTime: 1,
          salvageBp: 5000,
          category: 'military',
        },
        tags: [contentId('frontline_td:role.wall')],
      },
      {
        id: contentId('frontline_td:untagged_military'),
        footprint: { w: 1, h: 1 },
        visual: { height: 1 },
        hp: 300,
        build: {
          cost: { 'frontline_td:material': 5 },
          time: 1,
          demolishTime: 1,
          salvageBp: 5000,
          category: 'military',
        },
      },
    ];
    const customDb = loadContent(sourceWith({ units: customUnits, structures: customStructures }));
    const scout = customDb.units.byId('frontline_td:custom_scout');
    expect(scout?.tags).toEqual([
      'frontline_td:aa_custom',
      'frontline_td:custom_scout',
      'frontline_td:kind.unit',
      'frontline_td:move.ground',
      'frontline_td:zz_custom',
    ]);
    expect(scout?.requiresUnlock).toBe('frontline_td:unlock.scout');

    const node = customDb.structures.byId('frontline_td:custom_node');
    expect(node?.tags).toEqual([
      'frontline_td:aa_tag',
      'frontline_td:cat.logistics',
      'frontline_td:custom_node',
      'frontline_td:kind.structure',
      'frontline_td:role.logistics',
      'frontline_td:zz_tag',
    ]);
    expect(node?.requiresUnlock).toBe('frontline_td:unlock.node');

    expect(customDb.structures.byId('frontline_td:wall')?.tags).toContain('frontline_td:role.wall');
    expect(customDb.structures.byId('frontline_td:untagged_military')?.tags).not.toContain(
      'frontline_td:role.wall',
    );
    expect(baseDb.structures.byId('frontline_td:robot_factory')?.tags).not.toContain(
      'frontline_td:role.wall',
    );
    expect(baseDb.structures.byId('frontline_td:turret')?.tags).not.toContain(
      'frontline_td:role.wall',
    );
    expect(baseDb.structures.byId('frontline_td:station')?.tags).not.toContain(
      'frontline_td:role.wall',
    );
    expect(baseDb.structures.byId('frontline_td:supply_depot')?.tags).not.toContain(
      'frontline_td:role.wall',
    );
    expect(baseDb.structures.byId('frontline_td:main_base')?.tags).not.toContain(
      'frontline_td:role.wall',
    );
  });
});

describe('proto_01 outpost points (M5 batch A)', () => {
  const db = loadContent();
  const map = db.maps.byId('frontline_td:proto_01');
  const outpost = db.structures.byId('frontline_td:outpost');
  const hive = db.structures.byId('frontline_td:hive');
  const groundCls = db.movementClasses.byId('frontline_td:ground')?.index ?? -1;
  if (map === undefined || outpost === undefined || hive === undefined) {
    throw new Error('base pack map/outpost/hive missing');
  }
  const hivePoint = map.points['enemy_north'];
  const hiveCentre = {
    x: (hivePoint?.x ?? 0) + hive.footprint.w / 2,
    y: (hivePoint?.y ?? 0) + hive.footprint.h / 2,
  };

  it('exposes the three outpost points with valid 3x3 footprints', () => {
    for (const name of ['outpost_south', 'outpost_west', 'outpost_east'] as const) {
      const p = map.points[name];
      expect(p, `${name} point`).toBeDefined();
      const point = p ?? { x: 0, y: 0 };
      const cx = point.x + 1.5;
      const cy = point.y + 1.5;
      // Outside the hive exclusion radius (16 cells); squared distance,
      // purity-zone-safe (no Math.hypot).
      const dhx = cx - hiveCentre.x;
      const dhy = cy - hiveCentre.y;
      const r = hive.exclusion ?? 0;
      expect(dhx * dhx + dhy * dhy, `${name} outside hive exclusion`).toBeGreaterThan(r * r);
      let h0 = -1;
      for (let dy = 0; dy < 3; dy++) {
        for (let dx = 0; dx < 3; dx++) {
          const x = point.x + dx;
          const y = point.y + dy;
          const idx = y * map.grid.width + x;
          const surface = db.surfaces.byIndex(map.grid.surfaces[idx] ?? 0);
          // Flat, ground-passable, no ramp, not on a deposit field.
          expect(
            surface && (surface.costs[groundCls] ?? -1) >= 0,
            `${name} cell ${x},${y} passable`,
          ).toBe(true);
          expect(map.grid.ramps[idx], `${name} cell ${x},${y} off ramps`).toBe(0);
          expect(surface?.deposit, `${name} cell ${x},${y} not ore`).toBeUndefined();
          const h = map.grid.heights[idx] ?? -1;
          if (h0 < 0) {
            h0 = h;
          }
          expect(h, `${name} cell ${x},${y} flat`).toBe(h0);
        }
      }
    }
  });

  it('outpost content carries capture and exclusion profiles', () => {
    expect(outpost.footprint).toEqual({ w: 3, h: 3 });
    expect(outpost.build).toBeUndefined();
    expect(outpost.exclusion).toBe(12);
    expect(outpost.capture).toEqual({
      radius: 4,
      radiusSq: 16,
      ticks: 600,
      rebuildTicks: 400,
      rebuildStartHpBp: 5000,
      rebuildCostBp: 0,
    });
    expect(hive.exclusion).toBe(16);
  });

  it('rejects capture.rebuildCostBp > 0 when build profile is absent', () => {
    const badStructures = BASE_PACK_CONTENT.structures.map((s) =>
      s.id === contentId('frontline_td:outpost') && 'capture' in s
        ? { ...s, capture: { ...s.capture, rebuildCostBp: 5000 } }
        : s,
    );
    expect(() => loadContent(sourceWith({ structures: badStructures }))).toThrow(
      /rebuildCostBp > 0 without a build profile/,
    );
  });
});
