// Create the combat simulation module (fire, resolve, despawn, inspector).
export { createCombatModule, healthFraction } from './module';
// Public query surface exposed by the combat simulation module.
export type { CombatModule } from './module';
// Spawn-part factories for road segments, structures, and units.
export { roadSegmentParts, structureParts, unitParts } from './parts';
// Combat components and FireRate stat re-exported for back-compat.
export { FireRate, Health, Weapon } from './components';
