import { describe, expect, it } from 'vitest';
import { basePackManifest } from '../content/packs';
import { contentId, toFactionId } from '../core/index';
import type { MatchSetup } from './match-setup';
import { parseMatchSetup } from './match-setup';

function validSetup(): MatchSetup {
  return {
    formatVersion: 1,
    packs: [basePackManifest()],
    seed: 1234,
    factions: [
      { id: toFactionId(0), controller: 'none', carryIn: { unlocks: [] } },
      { id: toFactionId(1), controller: 'local', carryIn: { unlocks: [] } },
      { id: toFactionId(2), controller: 'none', carryIn: { unlocks: [] } },
    ],
    relations: [
      { a: toFactionId(0), b: toFactionId(1), relation: 'hostile' },
      { a: toFactionId(0), b: toFactionId(2), relation: 'allied' },
    ],
  };
}

function errors(value: unknown): string[] {
  const result = parseMatchSetup(value);
  expect(result.ok).toBe(false);
  return result.ok ? [] : result.errors;
}

describe('parseMatchSetup', () => {
  it('accepts the development setup', () => {
    const result = parseMatchSetup(validSetup());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.setup.factions).toHaveLength(3);
      expect(result.setup.relations).toHaveLength(2);
    }
  });

  it('rejects a duplicate faction id', () => {
    const setup = validSetup();
    setup.factions.push({ id: toFactionId(1), controller: 'none', carryIn: { unlocks: [] } });
    expect(errors(setup).join()).toContain('duplicate faction id');
  });

  it('rejects a relation with an unknown endpoint', () => {
    const setup = validSetup();
    setup.relations.push({ a: toFactionId(1), b: toFactionId(9), relation: 'hostile' });
    expect(errors(setup).join()).toContain('unknown faction id 9');
  });

  it('rejects a self-relation', () => {
    const setup = validSetup();
    setup.relations.push({ a: toFactionId(1), b: toFactionId(1), relation: 'allied' });
    expect(errors(setup).join()).toContain('cannot relate to itself');
  });

  it('rejects two local controllers', () => {
    const setup = validSetup();
    const second = setup.factions[2];
    if (second !== undefined) {
      second.controller = 'local';
    }
    expect(errors(setup).join()).toContain("at most one 'local' controller");
  });

  it('rejects an invalid pack id', () => {
    const setup = validSetup();
    const pack = setup.packs[0];
    if (pack !== undefined) {
      pack.id = 'Not A Pack Id';
    }
    expect(errors(setup).join()).toContain('invalid pack id');
  });

  it('rejects unknown keys', () => {
    const setup = { ...validSetup(), surprise: true };
    expect(errors(setup).join()).toContain('surprise');
  });

  it('rejects the wrong formatVersion', () => {
    const setup = { ...validSetup(), formatVersion: 2 };
    expect(parseMatchSetup(setup).ok).toBe(false);
  });

  it('rejects duplicate pack ids', () => {
    const setup = validSetup();
    const pack = setup.packs[0];
    if (pack !== undefined) {
      setup.packs.push({ ...pack });
    }
    expect(errors(setup).join()).toContain('duplicate pack id');
  });

  it('rejects a duplicate unordered relation pair', () => {
    const setup = validSetup();
    setup.relations.push({ a: toFactionId(1), b: toFactionId(0), relation: 'neutral' });
    expect(errors(setup).join()).toContain('duplicate relation');
  });

  it('accepts valid carryIn.modifiers', () => {
    const setup = validSetup();
    const faction = setup.factions[1];
    if (faction !== undefined) {
      faction.carryIn = {
        unlocks: [contentId('frontline_td:tech.turrets')],
        modifiers: [
          {
            stat: contentId('frontline_td:weapon_damage'),
            op: 'add',
            value: 500,
            source: contentId('frontline_td:relic.focus'),
          },
          {
            stat: contentId('frontline_td:move_speed'),
            op: 'rate_bp',
            value: -1500,
            source: contentId('frontline_td:curse.mud'),
            tags: [contentId('frontline_td:kind.unit')],
            visibility: 'faction',
          },
          {
            stat: contentId('frontline_td:max_health'),
            op: 'mult_bp',
            value: 12000,
            source: contentId('frontline_td:blessing.iron'),
            visibility: 'all',
          },
        ],
      };
    }
    const result = parseMatchSetup(setup);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.setup.factions[1]?.carryIn.modifiers).toHaveLength(3);
    }
  });

  it('rejects invalid carryIn.modifiers fields', () => {
    const baseModifier = {
      stat: contentId('frontline_td:weapon_damage'),
      op: 'add' as const,
      value: 100,
      source: contentId('frontline_td:relic.focus'),
    };

    const withModifier = (mod: Record<string, unknown>) => {
      const setup = validSetup() as unknown as {
        factions: Array<{ carryIn: Record<string, unknown> }>;
      };
      const faction = setup.factions[0];
      if (faction !== undefined) {
        faction.carryIn = { unlocks: [], modifiers: [mod] };
      }
      return setup;
    };

    expect(errors(withModifier({ ...baseModifier, op: 'mul_bp' })).join()).toContain(
      'must be one of',
    );
    expect(errors(withModifier({ ...baseModifier, value: 1.5 })).join()).toContain('safe integer');
    expect(errors(withModifier({ ...baseModifier, value: 1_000_000_001 })).join()).toContain(
      '<= 1000000000',
    );
    expect(errors(withModifier({ ...baseModifier, stat: 'bad-id' })).join()).toContain(
      'valid content id',
    );
    expect(errors(withModifier({ ...baseModifier, source: 'bad-id' })).join()).toContain(
      'valid content id',
    );
    expect(
      errors(
        withModifier({
          ...baseModifier,
          tags: Array.from({ length: 33 }, (_, i) => contentId(`frontline_td:tag_${i}`)),
        }),
      ).join(),
    ).toContain('length must be <= 32');
  });
});
