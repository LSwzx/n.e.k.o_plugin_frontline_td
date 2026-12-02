// Combat protocol (ADR 0011): damage intents are emitted by the fire
// system and read back by combat's own resolve system; events feed the
// client (shot tracers) and the cleanup-phase death readers.
import { defineEvent, defineIntent, defineStat } from '../../core/index';

// Weapon fire rate in basis points (10000 = 1.0x; linear response, floor-quantized, min 0, max 1_000_000).
export const FireRate = defineStat('frontline_td:combat.fire_rate', {
  curve: { kind: 'linear' },
  min: 0,
  max: 1_000_000,
  quantize: 'floor',
  displayUnit: 'bp',
});

// Outgoing shot damage in milli hp (linear response, floor-quantized, min 0, max 2e9).
export const AttackDamage = defineStat('frontline_td:combat.attack_damage', {
  curve: { kind: 'linear' },
  min: 0,
  max: 2_000_000_000,
  quantize: 'floor',
  displayUnit: 'milli',
});

// Incoming damage multiplier in milli hp (hyperbolic diminishing returns, floor-quantized, min 0, max 2e9).
export const DamageTaken = defineStat('frontline_td:combat.damage_taken', {
  curve: { kind: 'hyperbolic', capBp: 20000, halfAtBp: 10000 },
  min: 0,
  max: 2_000_000_000,
  quantize: 'floor',
  lowerIsBetter: true,
  displayUnit: 'milli',
});

// Ammo/energy cost per shot in milli units (hyperbolic curve, floor-quantized, min 0, max 2e9).
export const WeaponShotCost = defineStat('frontline_td:combat.weapon_shot_cost', {
  curve: { kind: 'hyperbolic', capBp: 20000, halfAtBp: 10000 },
  min: 0,
  max: 2_000_000_000,
  quantize: 'floor',
  lowerIsBetter: true,
  displayUnit: 'milli',
});

// Effective weapon range in cells (logarithmic scaling, min 0.5, max 256).
export const WeaponRange = defineStat('frontline_td:combat.weapon_range', {
  curve: { kind: 'log', scaleBp: 5000, pivotBp: 10000 },
  min: 0.5,
  max: 256,
  displayUnit: 'raw',
});

// Entity maximum health in milli hp (linear response, floor-quantized, min 1, max 2e9).
export const MaxHealth = defineStat('frontline_td:combat.max_health', {
  curve: { kind: 'linear' },
  min: 1,
  max: 2_000_000_000,
  quantize: 'floor',
  displayUnit: 'milli',
});

// target = entity handle, amount = milli damage.
export type DamagePayload = { target: number; amount: number };
// Damage intent emitted by fire systems and resolved in combat.resolve.
export const DamageIntent = defineIntent<DamagePayload>('frontline_td:combat.damage');

// Fraction of max HP a construction site starts with before build progress heals the rest.
export const SITE_START_HP_BP = 1000;

// Heal/progress-hp gain intent emitted by construction and resolved in combat.heal.
export type HealPayload = { target: number; fromBp: number; toBp: number };
// Bounded proportional HP gain over [fromBp, toBp] (preserves prior combat damage).
export const HealIntent = defineIntent<HealPayload>('frontline_td:combat.heal');

// Instant shot tracer endpoints and entity handles.
export type ShotPayload = {
  from: number;
  to: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
};
// Event emitted when a weapon fires (visible to all observers).
export const CombatShot = defineEvent<ShotPayload>('frontline_td:combat.shot', 'all');

// Emitted once per entity when its hp drops to 0; cleanup-phase readers
// (movement, construction) release per-entity resources before combat's
// own despawn runs.
export type DiedPayload = { handle: number; faction: number };
// Event emitted once when an entity's hp reaches <= 0 (visible to all observers).
export const CombatDied = defineEvent<DiedPayload>('frontline_td:combat.died', 'all');

// Inspector section id for combat entities.
export const COMBAT_INSPECTOR_ID = 'frontline_td:combat';

// Inspector section payload emitted by frontline_td:combat.
export type CombatInspection = {
  hp: number;
  max: number;
  readyIn?: number;
  target?: number;
  costCargo?: number;
  costStock?: number;
};
