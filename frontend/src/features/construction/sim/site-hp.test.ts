// Construction site HP scaling (anti-meatshield fix): sites spawn at
// SITE_START_HP_BP (10%) max HP, heal linearly only as build progress advances
// via combat's single-writer HealIntent, preserve combat damage deltas, never
// revive dead sites, and stay consistent under dynamic MaxHealth modifiers.
import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import type { EntityHandle } from '../../../core/index';
import { toFactionId } from '../../../core/index';
import type { ModifierDomainWriter, SimModule } from '../../../kernel/index';
import { must } from '../../../testing/index';
import {
  COMBAT_INSPECTOR_ID,
  DamageIntent,
  HealIntent,
  MaxHealth,
  SITE_START_HP_BP,
  type CombatInspection,
} from '../../combat/protocol';
import { createCombatModule, structureParts as combatStructureParts } from '../../combat/sim/index';
import { PlaceCommand, STATE_OPERATIONAL, STATE_SITE } from '../protocol';
import { BASE, CYCLE, F1, MATERIAL, buildWorld, run } from './test-world';

const DB = loadContent();
const TURRET = must(DB.structures.byId('frontline_td:turret'), 'turret');
const TURRET_BASE_HP = must(TURRET.hp, 'turret hp');
const ROWS = Array.from({ length: 16 }, () => '.'.repeat(24));

function inspectCombat(
  w: ReturnType<typeof buildWorld>,
  handle: EntityHandle,
): CombatInspection | null {
  const sec = w.sim.inspect(F1, handle)?.sections[COMBAT_INSPECTOR_ID];
  return (sec as CombatInspection | undefined) ?? null;
}

function turretRow(w: ReturnType<typeof buildWorld>): { handle: EntityHandle; state: number } {
  const rows = w.structures(F1);
  for (let i = 0; i < rows.handles.length; i++) {
    if (rows.kind[i] === TURRET.index) {
      return {
        handle: rows.handles[i] as EntityHandle,
        state: rows.state[i] ?? -1,
      };
    }
  }
  throw new Error('turret row not found');
}

describe('construction site HP scaling', () => {
  it('spawns a 0-material site at SITE_START_HP_BP (10%) instead of 100%', () => {
    const w = buildWorld({
      rows: ROWS,
      starts: [
        {
          faction: F1,
          units: [],
          stock: new Map(),
          structures: [{ kind: BASE.index, x: 2, y: 2 }],
        },
      ],
      structureParts: [combatStructureParts],
      extraModules: [createCombatModule()],
    });
    w.open();
    w.issue(PlaceCommand.type, { kind: TURRET.id, x: 8, y: 4, blueprint: false });
    run(w, 2);

    const row = turretRow(w);
    expect(row.state).toBe(STATE_SITE);
    const combat = inspectCombat(w, row.handle);
    expect(combat).not.toBeNull();
    const expectedMax = TURRET_BASE_HP * 1000;
    expect(combat?.max).toBe(expectedMax);
    expect(combat?.hp).toBe(Math.floor((expectedMax * SITE_START_HP_BP) / 10000));

    // Without delivered materials in the warehouse, HP stays at 10% across cycles.
    run(w, CYCLE * 3);
    expect(inspectCombat(w, row.handle)?.hp).toBe(
      Math.floor((expectedMax * SITE_START_HP_BP) / 10000),
    );
  });

  it('grows site HP linearly with build progress and reaches exact 100% on completion', () => {
    const w = buildWorld({
      rows: ROWS,
      starts: [
        {
          faction: F1,
          units: [],
          stock: new Map([[MATERIAL, 200_000]]),
          structures: [{ kind: BASE.index, x: 2, y: 2 }],
        },
      ],
      structureParts: [combatStructureParts],
      extraModules: [createCombatModule()],
    });
    w.open();
    w.issue(PlaceCommand.type, { kind: TURRET.id, x: 8, y: 4, blueprint: false });
    run(w, 2);

    const row = turretRow(w);
    const startHp = inspectCombat(w, row.handle)?.hp ?? 0;
    const maxHp = TURRET_BASE_HP * 1000;
    expect(startHp).toBe(Math.floor((maxHp * SITE_START_HP_BP) / 10000));

    // Advance into delivery + build: HP rises strictly between 10% and 100%.
    run(w, CYCLE + 40);
    const mid = inspectCombat(w, row.handle);
    expect(mid?.hp ?? 0).toBeGreaterThan(startHp);
    expect(mid?.hp ?? 0).toBeLessThan(maxHp);

    // Finish construction: completes to operational with exact full max HP.
    run(w, 120);
    const doneRow = turretRow(w);
    expect(doneRow.state).toBe(STATE_OPERATIONAL);
    const doneCombat = inspectCombat(w, doneRow.handle);
    expect(doneCombat?.hp).toBe(maxHp);
    expect(doneCombat?.max).toBe(maxHp);
  });

  it('preserves combat damage deltas taken mid-build and never revives destroyed sites', () => {
    let pendingDamage: { target: number; amount: number } | null = null;
    let pendingHeal: { target: number; fromBp: number; toBp: number } | null = null;
    const driver: SimModule = {
      id: 'frontline_td:test.site_damage_driver',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.site_damage.sys',
          phase: 'combat_intent',
          emits: [DamageIntent],
          run(ctx) {
            if (pendingDamage !== null) {
              ctx.emit(DamageIntent, pendingDamage);
              pendingDamage = null;
            }
          },
        });
        builder.system({
          id: 'frontline_td:test.site_heal.sys',
          phase: 'construction',
          emits: [HealIntent],
          run(ctx) {
            if (pendingHeal !== null) {
              ctx.emit(HealIntent, pendingHeal);
              pendingHeal = null;
            }
          },
        });
      },
    };
    const w = buildWorld({
      rows: ROWS,
      factions: [1, 2],
      starts: [
        {
          faction: F1,
          units: [],
          stock: new Map([[MATERIAL, 200_000]]),
          structures: [{ kind: BASE.index, x: 2, y: 2 }],
        },
      ],
      structureParts: [combatStructureParts],
      extraModules: [driver, createCombatModule()],
    });
    w.open();
    w.issue(PlaceCommand.type, { kind: TURRET.id, x: 8, y: 4, blueprint: false });
    w.issue(PlaceCommand.type, { kind: TURRET.id, x: 10, y: 4, blueprint: false });
    run(w, 2);

    const rows = w.structures(F1);
    const hA = rows.handles[rows.handles.length - 2] as EntityHandle;
    const hB = rows.handles[rows.handles.length - 1] as EntityHandle;
    const maxHp = TURRET_BASE_HP * 1000;

    // Wait for materials to start delivering, then deal 5_000 milli non-lethal damage to A.
    run(w, CYCLE + 5);
    const damageAmt = 5_000;
    pendingDamage = { target: Number(hA), amount: damageAmt };
    run(w, 1);

    // Finish build: A finishes at maxHp - damageAmt (combat damage preserved).
    run(w, 160);
    expect(inspectCombat(w, hA)?.hp).toBe(maxHp - damageAmt);

    // Deal lethal damage to B and inject a stale HealIntent on the same tick -> stays dead/despawned.
    pendingDamage = { target: Number(hB), amount: maxHp + 10_000 };
    pendingHeal = { target: Number(hB), fromBp: 0, toBp: 10000 };
    run(w, 2);
    expect(inspectCombat(w, hB)).toBeNull();
  });

  it('tracks scaled MaxHealth modifiers cleanly from site spawn to completion', () => {
    let modW!: ModifierDomainWriter;
    const buffMod: SimModule = {
      id: 'frontline_td:test.site_maxhp_buff',
      install(builder) {
        modW = builder.claimModifierDomain('frontline_td:test.site_maxhp_dom');
        builder.onStart((ctx) => {
          ctx.setModifierDomain(modW, F1, [
            {
              stat: MaxHealth.id,
              op: 'rate_bp',
              value: 5000,
              source: 'frontline_td:test.maxhp_plus50',
            },
          ]);
        });
      },
    };
    const w = buildWorld({
      rows: ROWS,
      starts: [
        {
          faction: toFactionId(1),
          units: [],
          stock: new Map([[MATERIAL, 200_000]]),
          structures: [{ kind: BASE.index, x: 2, y: 2 }],
        },
      ],
      structureParts: [combatStructureParts],
      extraModules: [buffMod, createCombatModule()],
    });
    w.open();
    w.issue(PlaceCommand.type, { kind: TURRET.id, x: 8, y: 4, blueprint: false });
    run(w, 2);

    const row = turretRow(w);
    const scaledMax = Math.floor(TURRET_BASE_HP * 1000 * 1.5);
    const startCombat = inspectCombat(w, row.handle);
    expect(startCombat?.max).toBe(scaledMax);
    expect(startCombat?.hp).toBe(Math.floor((scaledMax * SITE_START_HP_BP) / 10000));

    run(w, CYCLE + 160);
    const endCombat = inspectCombat(w, row.handle);
    expect(turretRow(w).state).toBe(STATE_OPERATIONAL);
    expect(endCombat?.max).toBe(scaledMax);
    expect(endCombat?.hp).toBe(scaledMax);
  });
});
