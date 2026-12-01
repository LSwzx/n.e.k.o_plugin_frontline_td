import { describe, expect, it } from 'vitest';
import {
  FactionModifiersChannel,
  FactionUnlocksChannel,
  MILLI,
  contentId,
  isContentUnlocked,
  readChannel,
  snapshotFactionStat,
  toFactionId,
} from '../core/index';
import type { EntityHandle } from '../core/index';
import { COMBAT_INSPECTOR_ID, FireRate, MaxHealth } from '../features/combat/protocol';
import type { CombatInspection } from '../features/combat/protocol';
import { DenseUnitsChannel } from '../features/units/protocol';
import { CONTROLLER_STREAM_ID } from '../kernel/index';
import type { MatchSetup } from '../protocol/index';
import { defaultSetup } from '../modes/assault/index';
import { resolveSetup } from './resolve-setup';
import { loadContent } from '../content/load';
import { createSimModules, RNG_STREAMS } from './sim-registry';

function devRunHash(): string {
  const setup = defaultSetup(99);
  const resolved = resolveSetup(setup);
  if ('error' in resolved) {
    throw new Error(resolved.error);
  }
  for (let k = 0; k < 200; k++) {
    resolved.sim.step();
  }
  return resolved.sim.hash();
}

describe('createSimModules', () => {
  it('wires terrain, pathing, movement, units in order', () => {
    const db = loadContent();
    const map = db.maps.byId('frontline_td:proto_01');
    expect(map).toBeDefined();
    if (map === undefined) {
      return;
    }
    const { modules } = createSimModules(db, map, []);
    expect(modules.map((m) => m.id)).toEqual([
      'frontline_td:terrain',
      'frontline_td:pathing',
      'frontline_td:movement',
      'frontline_td:logistics',
      // Construction installs before units so start structures block
      // their footprints before units spawn around them.
      'frontline_td:construction',
      'frontline_td:units',
      'frontline_td:production',
      // Combat installs last so movement's and construction's died
      // readers run before its despawn in the cleanup phase.
      'frontline_td:combat',
      // Squads read combat's public queries; installed after combat.
      'frontline_td:squads',
      // Capture tug-of-war runs in the capture_fog phase.
      'frontline_td:capture',
      // Vision recompute registers after capture inside capture_fog.
      'frontline_td:vision',
    ]);
    expect(RNG_STREAMS.map((s) => s.id)).toContain(CONTROLLER_STREAM_ID);
  });
});

describe('resolveSetup', () => {
  it('resolves the assault setup: sim, local queue, observer', () => {
    const resolved = resolveSetup(defaultSetup(7));
    expect('error' in resolved).toBe(false);
    if ('error' in resolved) {
      return;
    }
    expect(resolved.localQueue).not.toBeNull();
    expect(resolved.observer).toBe(resolved.localQueue?.faction);
    expect(resolved.sim.tick).toBe(0);
  });

  it('rejects an unknown map', () => {
    const setup: MatchSetup = {
      ...defaultSetup(1),
      mapId: contentId('frontline_td:no.such.map'),
    };
    const resolved = resolveSetup(setup);
    expect('error' in resolved && resolved.error).toContain('unknown map');
  });

  it('rejects an unknown mode', () => {
    const setup: MatchSetup = {
      ...defaultSetup(1),
      mode: contentId('frontline_td:no.such.mode'),
    };
    const resolved = resolveSetup(setup);
    expect('error' in resolved && resolved.error).toContain('unknown mode');
  });

  it('rejects an unknown pack', () => {
    const setup = defaultSetup(1);
    setup.packs.push({
      id: 'other_pack',
      version: '1.0.0',
      contentHash: '0123456789abcdef',
    });
    const resolved = resolveSetup(setup);
    expect('error' in resolved && resolved.error).toContain("unknown pack 'other_pack'");
  });

  it('rejects a base-pack content hash mismatch', () => {
    const setup = defaultSetup(1);
    const pack = setup.packs[0];
    if (pack !== undefined) {
      pack.contentHash = 'ffffffffffffffff';
    }
    const resolved = resolveSetup(setup);
    expect('error' in resolved && resolved.error).toContain('content hash mismatch');
  });

  it('uses the first faction as observer when nothing is local', () => {
    const setup = defaultSetup(1);
    for (const faction of setup.factions) {
      faction.controller = 'none';
    }
    const resolved = resolveSetup(setup);
    expect('error' in resolved).toBe(false);
    if ('error' in resolved) {
      return;
    }
    expect(resolved.localQueue).toBeNull();
    expect(resolved.observer).toBe(toFactionId(1));
  });

  it('rejects an unknown stat in carryIn.modifiers', () => {
    const setup = defaultSetup(1);
    const f1 = setup.factions[0];
    const f2 = setup.factions[1];
    if (f1 === undefined || f2 === undefined) {
      throw new Error('missing factions');
    }
    f2.vision = 'fog';
    f1.carryIn.modifiers = [
      {
        stat: contentId('frontline_td:no.such.stat'),
        op: 'rate_bp',
        value: 1000,
        source: contentId('frontline_td:tech.test'),
      },
    ];
    const resolved = resolveSetup(setup);
    expect('error' in resolved && resolved.error).toContain(
      "unknown stat 'frontline_td:no.such.stat'",
    );
  });

  it('wires carryIn.modifiers and carryIn.unlocks end-to-end into channels and sim stats', () => {
    const setup = defaultSetup(1);
    const f1 = setup.factions[0];
    const f2 = setup.factions[1];
    if (f1 === undefined || f2 === undefined) {
      throw new Error('missing factions');
    }
    f2.vision = 'fog';
    const unlockId = contentId('frontline_td:tech.laser');
    f1.carryIn.unlocks = [unlockId];
    f1.carryIn.modifiers = [
      {
        stat: contentId(MaxHealth.id),
        op: 'rate_bp',
        value: 5000,
        source: contentId('frontline_td:tech.armor'),
        tags: [contentId('frontline_td:kind.unit')],
        visibility: 'faction',
      },
      {
        stat: contentId(FireRate.id),
        op: 'mult_bp',
        value: 2500,
        source: contentId('frontline_td:doctrine.blitz'),
        visibility: 'all',
      },
    ];

    const resolved = resolveSetup(setup);
    expect('error' in resolved).toBe(false);
    if ('error' in resolved) {
      return;
    }

    resolved.sim.step();

    const snap1 = resolved.sim.snapshot(toFactionId(1));
    expect(isContentUnlocked(snap1, unlockId)).toBe(true);
    expect(isContentUnlocked(snap1, 'frontline_td:tech.missing')).toBe(false);
    expect(readChannel(snap1, FactionUnlocksChannel)?.unlocks).toEqual([unlockId]);
    expect(readChannel(snap1, FactionModifiersChannel)?.byFaction[1]).toHaveLength(2);
    expect(
      snapshotFactionStat(snap1, toFactionId(1), MaxHealth, 1000, ['frontline_td:kind.unit']),
    ).toBe(1500);
    expect(snapshotFactionStat(snap1, toFactionId(1), FireRate, 10000)).toBe(12500);

    // Observer-scoped visibility: faction 2 sees only faction 2's unlocks and 'all' modifiers.
    const snap2 = resolved.sim.snapshot(toFactionId(2));
    expect(isContentUnlocked(snap2, unlockId)).toBe(false);
    expect(readChannel(snap2, FactionModifiersChannel)?.byFaction[1]?.map((m) => m.source)).toEqual(
      ['frontline_td:doctrine.blitz'],
    );

    // Sim-side effect: faction 1 robot receives +50% MaxHealth and displays faction modifier attribution.
    const db = loadContent();
    const robot = db.units.byId('frontline_td:robot');
    expect(robot).toBeDefined();
    if (robot === undefined) {
      return;
    }
    const dense = readChannel(snap1, DenseUnitsChannel);
    expect(dense).not.toBeNull();
    const idx = dense?.faction.findIndex((f) => f === 1) ?? -1;
    expect(idx).toBeGreaterThanOrEqual(0);
    const handle = (dense?.handles[idx] ?? 0) as EntityHandle;
    const inspection = resolved.sim.inspect(toFactionId(1), handle);
    expect(inspection).not.toBeNull();
    expect(inspection?.modifiers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          stat: MaxHealth.id,
          op: 'rate_bp',
          value: 5000,
          scope: 'faction',
        }),
        expect.objectContaining({
          stat: FireRate.id,
          op: 'mult_bp',
          value: 2500,
          scope: 'faction',
        }),
      ]),
    );
    const combatSection = inspection?.sections[COMBAT_INSPECTOR_ID] as CombatInspection | undefined;
    expect(combatSection?.max).toBe(Math.floor(robot.hp * MILLI * 1.5));
  });

  it('rejects duplicate/overlapping neutralRuins and ruins overlapping start structures', () => {
    const dupSetup: MatchSetup = {
      ...defaultSetup(1),
      neutralRuins: [
        { structure: contentId('frontline_td:outpost'), x: 20, y: 20 },
        { structure: contentId('frontline_td:outpost'), x: 21, y: 21 },
      ],
    };
    const dupRes = resolveSetup(dupSetup);
    expect('error' in dupRes && dupRes.error).toContain('overlaps');

    const baseRuin = defaultSetup(1);
    const f1Start = baseRuin.factions[0]?.start?.structures?.[0];
    if (f1Start === undefined) {
      throw new Error('missing start structure');
    }
    const overlapStartRes = resolveSetup({
      ...baseRuin,
      neutralRuins: [{ structure: contentId('frontline_td:outpost'), x: f1Start.x, y: f1Start.y }],
    });
    expect('error' in overlapStartRes && overlapStartRes.error).toContain('overlaps');
  });
});

describe('registry determinism', () => {
  it('runs the assault setup 200 ticks twice with identical hashes', () => {
    expect(devRunHash()).toBe(devRunHash());
  });
});
