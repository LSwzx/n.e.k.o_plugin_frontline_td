// Assault mode protocol: victory events and the per-observer match
// state channel. The ended record lets the runtime stop stepping the
// sim once the match is decided (Batch C renders the end screen).
import { defineEvent, defineSnapshotChannel, defineStat } from '../../core/index';

// Maximum monster count per assault wave squad (linear response, floor-quantized, min 1, max 64).
export const DirectorWaveCap = defineStat('frontline_td:assault.director_wave_cap', {
  curve: { kind: 'linear' },
  min: 1,
  max: 64,
  quantize: 'floor',
  displayUnit: 'raw',
});

// Breather delay in ticks between assault waves (hyperbolic diminishing returns, floor-quantized, min 20, max 72_000).
export const DirectorBreather = defineStat('frontline_td:assault.director_breather', {
  curve: { kind: 'hyperbolic', capBp: 20000, halfAtBp: 10000 },
  min: 20,
  max: 72_000,
  quantize: 'floor',
  lowerIsBetter: true,
  displayUnit: 'ticks',
});

// Event emitted when a participant faction loses its last operational core.
export const AssaultEliminated = defineEvent<{ faction: number }>(
  'frontline_td:assault.eliminated',
  'all',
);

// Event emitted once when the assault match ends; winner is the surviving faction id, -1 for a draw.
export const AssaultEnded = defineEvent<{ winner: number; tick: number }>(
  'frontline_td:assault.ended',
  'all',
);

// Per-observer assault match state payload.
export interface AssaultState {
  ended: number;
  winner: number;
  tick: number;
  eliminated: number[];
}

// Snapshot channel carrying the assault match outcome and eliminated factions.
export const AssaultChannel = defineSnapshotChannel<AssaultState>('frontline_td:assault.state');
