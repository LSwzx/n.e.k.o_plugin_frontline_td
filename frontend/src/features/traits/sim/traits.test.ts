// Traits module contract (ADR 0071): an opposing faction opens the offer, the
// choosing faction answers, and the answer turns into a grant plus difficulty
// knobs. Validation runs before any state change (ADR 0027).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadContent } from '../../../content/index';
import { readChannel, toFactionId } from '../../../core/index';
import type { FactionId, Snapshot, Tick } from '../../../core/index';
import { createSimulation, restoreSimulation } from '../../../kernel/index';
import type { SimConfig, Simulation } from '../../../kernel/index';
import type { LogisticsModule } from '../../logistics/sim/index';
import {
  ChooseTraitsCommand,
  OfferTraitsCommand,
  TraitsChannel,
  TraitsDifficultyChannel,
} from '../protocol';
import { createTraitsModule, TRAITS_RNG_ID } from './index';

const db = loadContent();
const player = toFactionId(1);
const enemy = toFactionId(2);
const rewardCargo = db.cargos.byId('frontline_td:material')?.index ?? 0;

function build() {
  const logistics = { grantStock: vi.fn() } as unknown as LogisticsModule;
  const module = createTraitsModule({ db, logistics, rewardCargo });
  const config: SimConfig = {
    seed: 7,
    factions: [{ id: player }, { id: enemy }],
    relations: [{ a: player, b: enemy, relation: 'hostile' }],
    grid: { width: 8, height: 8 },
    rngStreams: [{ id: TRAITS_RNG_ID, purpose: 'test' }],
    controllers: [],
  };
  const modules = [module];
  const sim = createSimulation(config, modules);
  return { sim, logistics, config, modules };
}

// Commands are due on a future tick, and a step runs the commands already due
// before it advances the clock — so land one with two steps.
function send(sim: Simulation, issuer: FactionId, type: string, payload: unknown): void {
  const due = (Number(sim.tick) + 1) as Tick;
  sim.submit({ tick: due, issuer, type, payload });
  sim.step();
  sim.step();
}

function offer(sim: Simulation): void {
  send(sim, enemy, OfferTraitsCommand.type, { faction: player });
}

function traitsOf(snapshot: Snapshot) {
  return readChannel(snapshot, TraitsChannel);
}

describe('traits module', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('offers exactly three distinct traits when an opposing faction asks', () => {
    const { sim } = build();
    offer(sim);
    const state = traitsOf(sim.snapshot(player));
    expect(state?.pending).not.toBeNull();
    const pending = state?.pending ?? [];
    expect(pending).toHaveLength(3);
    expect(new Set(pending).size).toBe(3);
    for (const index of pending) {
      expect(db.traits.byIndex(index)).toBeDefined();
    }
    expect(state?.offersLeft).toBe(11);
  });

  it('never repeats the previous offer', () => {
    const { sim } = build();
    offer(sim);
    const first = [...(traitsOf(sim.snapshot(player))?.pending ?? [])];
    send(sim, player, ChooseTraitsCommand.type, { picks: [] });
    offer(sim);
    const second = [...(traitsOf(sim.snapshot(player))?.pending ?? [])];
    expect(second).toHaveLength(3);
    const identical =
      first.length === second.length && first.every((value) => second.includes(value));
    expect(identical).toBe(false);
  });

  it('stacks difficulty and grants when traits are taken on later layers', () => {
    const { sim } = build();
    offer(sim);
    const pickA = (traitsOf(sim.snapshot(player))?.pending ?? [])[0];
    send(sim, player, ChooseTraitsCommand.type, { picks: [pickA] });
    const afterFirst = traitsOf(sim.snapshot(player));
    const firstTrait = db.traits.byIndex(pickA ?? -1);

    offer(sim);
    const pickB = (traitsOf(sim.snapshot(player))?.pending ?? [])[0];
    send(sim, player, ChooseTraitsCommand.type, { picks: [pickB] });
    const afterSecond = traitsOf(sim.snapshot(player));
    const secondTrait = db.traits.byIndex(pickB ?? -1);

    // Net difficulty is cumulative, not replaced.
    expect(afterSecond?.netBp).toBe(
      (afterFirst?.netBp ?? 0) + (secondTrait?.difficulty ?? 0) * 3000,
    );
    expect(afterSecond?.grantedMilli).toBeGreaterThan(afterFirst?.grantedMilli ?? 0);
    expect(afterSecond?.chosen).toHaveLength(2);
    expect((afterSecond?.chosen ?? []).slice(0, 1)).toEqual([pickA]);
    expect(firstTrait).toBeDefined();
  });

  it('rejects an offer from the faction that would answer it', () => {
    const { sim } = build();
    send(sim, player, OfferTraitsCommand.type, { faction: player });
    expect(traitsOf(sim.snapshot(player))?.pending).toBeNull();
  });

  it('rejects a second offer while one is pending', () => {
    const { sim } = build();
    offer(sim);
    const first = traitsOf(sim.snapshot(player))?.pending ?? [];
    offer(sim);
    expect(traitsOf(sim.snapshot(player))?.pending).toEqual(first);
  });

  it('pays a take into logistics and raises the difficulty knobs', () => {
    const { sim } = build();
    offer(sim);
    const pending = traitsOf(sim.snapshot(player))?.pending ?? [];
    const pick = pending[0];
    expect(pick).toBeDefined();
    const trait = db.traits.byIndex(pick ?? -1);
    expect(trait).toBeDefined();

    send(sim, player, ChooseTraitsCommand.type, { picks: [pick] });

    const state = traitsOf(sim.snapshot(player));
    expect(state?.pending).toBeNull();
    expect(state?.chosen).toEqual([pick]);
    expect(state?.netBp).toBe((trait?.difficulty ?? 0) * 3000);
    expect(state?.grantedMilli).toBeGreaterThanOrEqual(trait?.grantMilli ?? 0);

    const row = readChannel(sim.snapshot(enemy), TraitsDifficultyChannel)?.rows.find(
      (r) => r.faction === Number(player),
    );
    expect(row?.waveCapDelta).toBe(trait?.waveCapDelta ?? 0);
    expect(row?.breatherBp).toBe(trait?.breatherBp ?? 10_000);
  });

  it('declining closes the offer and pays nothing', () => {
    const { sim } = build();
    offer(sim);
    send(sim, player, ChooseTraitsCommand.type, { picks: [] });

    const state = traitsOf(sim.snapshot(player));
    expect(state?.pending).toBeNull();
    expect(state?.chosen).toEqual([]);
    expect(state?.netBp).toBe(0);
    expect(state?.grantedMilli).toBe(0);
  });

  it('rejects a pick outside the offer without consuming it', () => {
    const { sim } = build();
    offer(sim);
    const pending = traitsOf(sim.snapshot(player))?.pending ?? [];
    // A sentinel outside every offer, whether or not the roll covered the pool.
    const outside = 200;
    expect(pending.includes(outside)).toBe(false);

    send(sim, player, ChooseTraitsCommand.type, { picks: [outside] });

    const after = traitsOf(sim.snapshot(player));
    expect(after?.pending).toEqual(pending);
    expect(after?.grantedMilli).toBe(0);
  });

  it('keeps offers, picks and difficulty across a save/restore', () => {
    const { sim } = build();
    offer(sim);
    const pick = (traitsOf(sim.snapshot(player))?.pending ?? [])[0];
    send(sim, player, ChooseTraitsCommand.type, { picks: [pick] });
    const before = traitsOf(sim.snapshot(player));

    const fresh = build();
    const restored = restoreSimulation(fresh.config, fresh.modules, sim.serialize());
    expect(traitsOf(restored.snapshot(player))).toEqual(before);
  });
});
