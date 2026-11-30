// Combat components: Health (milli hp, current max, immutable baseMax),
// Targetable (hit radius for range checks) and Weapon (an instant-delivery
// emitter; target stores the last acquired target handle, 0 = none,
// costCargo 0xFFFF = free), plus re-exported FireRate stat (ADR 0067).
import { defineComponent } from '../../../kernel/index';

// Re-export FireRate from combat/protocol for back-compat.
export { FireRate } from '../protocol';

// Entity health component storing current hp, effective max, base max in milli hp,
// and the last synced modifierEpoch + 1 (0 = force resync).
export const Health = defineComponent('frontline_td:combat.health', {
  hp: 'i32',
  max: 'i32',
  baseMax: 'i32',
  syncedEpoch: 'u32',
});

// Spawn-only hit radius used for range checks.
export const Targetable = defineComponent('frontline_td:combat.targetable', {
  radius: 'f64',
});

// Sentinel costCargo value denoting a zero-cost weapon.
export const FREE_COST_CARGO = 0xffff;

// Instant-delivery weapon component for units and defensive structures.
export const Weapon = defineComponent('frontline_td:combat.weapon', {
  range: 'f64',
  damage: 'i32',
  cooldown: 'u32',
  readyAt: 'u32',
  costCargo: 'u16',
  costAmount: 'i32',
  // Acquired target entity handle; 0 = none.
  target: 'f64',
});
