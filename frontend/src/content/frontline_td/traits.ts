// Base-pack traits (ADR 0071). Every entry pairs a material grant with a
// difficulty cost: a difficulty-0 entry would be a strictly dominant pick and
// break the risk/reward trade the system exists for.
export const traits = [
  { id: 'frontline_td:trait.salvage', grant: 12, difficulty: 1, waveCapDelta: 1 },
  { id: 'frontline_td:trait.overtime', grant: 20, difficulty: 2, breatherBp: 8500 },
  { id: 'frontline_td:trait.haste', grant: 18, difficulty: 2, waveCapDelta: 2 },
  { id: 'frontline_td:trait.swarm', grant: 30, difficulty: 3, waveCapDelta: 3 },
  { id: 'frontline_td:trait.hunger', grant: 26, difficulty: 3, breatherBp: 8000 },
  {
    id: 'frontline_td:trait.hoard',
    grant: 40,
    difficulty: 6,
    waveCapDelta: 5,
    breatherBp: 7500,
  },
];
