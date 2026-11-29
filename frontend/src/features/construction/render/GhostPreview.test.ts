// GhostPreview weapon-range parity tests: ensures the ghost ring matches
// sim combat's logarithmic WeaponRange scaling from FactionModifiersChannel.
import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import {
  FactionModifiersChannel,
  evaluateStat,
  toFactionId,
  toTick,
  type FactionModifiersSnapshot,
  type Snapshot,
} from '../../../core/index';
import { WeaponRange } from '../../combat/protocol';
import { ghostWeaponRange } from './GhostPreview';

const DB = loadContent();
const TURRET = DB.structures.byId('frontline_td:turret');
const DEPOT = DB.structures.byId('frontline_td:supply_depot');
if (TURRET === undefined || DEPOT === undefined) {
  throw new Error('required structures missing');
}

function makeSnapshot(modifiers: FactionModifiersSnapshot['byFaction'][number]): Snapshot {
  return {
    tick: toTick(1),
    observer: toFactionId(1),
    channels: {
      [FactionModifiersChannel.id]: {
        epoch: 1,
        byFaction: { 1: modifiers },
      },
    },
    events: [],
    layers: {},
    changedLayers: [],
  };
}

describe('ghostWeaponRange', () => {
  it('returns 0 for structures without a weapon and baseline range when snapshot is null', () => {
    expect(ghostWeaponRange(null, DEPOT)).toBe(0);
    expect(ghostWeaponRange(null, TURRET)).toBe(TURRET.weapon?.range);
  });

  it('scales weapon range identically to WeaponRange for matching structure tags', () => {
    const base = TURRET.weapon?.range ?? 0;
    const snap = makeSnapshot([
      {
        domain: 'test',
        stat: WeaponRange.id,
        op: 'rate_bp',
        value: 10000,
        source: 'test.optics',
        tags: ['frontline_td:role.turret'],
        visibility: 'faction',
      },
      {
        domain: 'test',
        stat: WeaponRange.id,
        op: 'rate_bp',
        value: 50000,
        source: 'test.unit_only',
        tags: ['frontline_td:kind.unit'],
        visibility: 'faction',
      },
    ]);

    const expected = evaluateStat(WeaponRange, base, 0, 10000, []);
    expect(ghostWeaponRange(snap, TURRET)).toBe(expected);
    expect(ghostWeaponRange(snap, TURRET)).toBeGreaterThan(base);
  });
});
