// Traits module (ADR 0066): the mode's controller schedules an offer when a
// new layer starts, the choosing faction answers by command, and the taken
// traits turn into a material grant plus difficulty knobs the mode director
// reads through TraitsDifficultyChannel. All mutable state lives in save()/
// load() so a mid-match restore keeps the same offers and the same difficulty.
import type { ContentDb } from '../../../content/index';
import { rngNextIntBelow } from '../../../core/index';
import type { FactionId } from '../../../core/index';
import type { SimModule } from '../../../kernel/index';
import type { LogisticsModule } from '../../logistics/sim/index';
import {
  ChooseTraitsCommand,
  OfferTraitsCommand,
  TraitsChannel,
  TraitsChosen,
  TraitsDifficultyChannel,
  TraitsOffered,
} from '../protocol';
import { netDifficultyBp, traitRewardMilli } from '../rules/index';

// Registered in app/sim-registry.ts RNG_STREAMS (ADR 0023).
export const TRAITS_RNG_ID = 'frontline_td:traits.offers';
// One offer per layer the director opens; the cap only guards degenerate
// modes that never advance a layer.
const MAX_TRAIT_OFFERS = 12;
// Offer size: 3..6 distinct traits.
const OFFER_MIN = 3;
const OFFER_SPAN = 4;
// Ceiling on the accumulated wave-cap delta so early picks cannot make later
// waves unbounded.
const MAX_CAP_DELTA = 12;

interface FactionTraits {
  pending: number[] | null;
  chosen: number[];
  netBp: number;
  grantedMilli: number;
  offersUsed: number;
  waveCapDelta: number;
  breatherBp: number;
}

function freshTraits(): FactionTraits {
  return {
    pending: null,
    chosen: [],
    netBp: 0,
    grantedMilli: 0,
    offersUsed: 0,
    waveCapDelta: 0,
    breatherBp: 10_000,
  };
}

interface TraitsOptions {
  db: ContentDb;
  logistics: LogisticsModule;
  // Cargo registry index paid out for grants and difficulty rewards.
  rewardCargo: number;
}

export function createTraitsModule(options: TraitsOptions): SimModule {
  const { db, logistics, rewardCargo } = options;
  const states = new Map<number, FactionTraits>();

  // Writable accessor for commands; never called from snapshot builders.
  function stateOf(faction: number): FactionTraits {
    let st = states.get(faction);
    if (st === undefined) {
      st = freshTraits();
      states.set(faction, st);
    }
    return st;
  }

  // Read-only view for snapshot builders: an unknown faction renders defaults
  // instead of mutating the map while a snapshot is being built.
  function viewOf(faction: number): FactionTraits {
    return states.get(faction) ?? freshTraits();
  }

  return {
    id: 'frontline_td:traits',
    install(builder) {
      builder.state('frontline_td:traits', {
        save: () =>
          [...states.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([faction, st]) => ({
              faction,
              pending: st.pending === null ? null : [...st.pending],
              chosen: [...st.chosen],
              netBp: st.netBp,
              grantedMilli: st.grantedMilli,
              offersUsed: st.offersUsed,
              waveCapDelta: st.waveCapDelta,
              breatherBp: st.breatherBp,
            })),
        load(data) {
          states.clear();
          for (const raw of data as readonly unknown[]) {
            const entry = raw as FactionTraits & { faction: number };
            states.set(entry.faction, {
              pending: entry.pending === null ? null : [...entry.pending],
              chosen: [...entry.chosen],
              netBp: entry.netBp,
              grantedMilli: entry.grantedMilli,
              offersUsed: entry.offersUsed,
              waveCapDelta: entry.waveCapDelta,
              breatherBp: entry.breatherBp,
            });
          }
        },
      });

      builder.command(
        OfferTraitsCommand,
        (ctx, payload, issuer) => {
          const target = Number(payload.faction);
          // Only the opposing side schedules the choice (the assault director
          // on entering a new layer). Without this a faction could open — and
          // farm — its own offers.
          if (!ctx.isHostile(issuer, payload.faction)) {
            ctx.reject('traits: offer must come from an opposing faction');
            return;
          }
          const st = stateOf(target);
          if (st.pending !== null) {
            ctx.reject('traits: an offer is already pending');
            return;
          }
          if (st.offersUsed >= MAX_TRAIT_OFFERS) {
            ctx.reject('traits: no offers left this match');
            return;
          }
          const pool = db.traits.list.map((t) => t.index);
          if (pool.length === 0) {
            ctx.reject('traits: the content pack defines no traits');
            return;
          }
          const rng = ctx.rng(TRAITS_RNG_ID);
          const count = Math.min(OFFER_MIN + rngNextIntBelow(rng, OFFER_SPAN), pool.length);
          const offers: number[] = [];
          for (let i = 0; i < count; i += 1) {
            const at = rngNextIntBelow(rng, pool.length);
            const picked = pool.splice(at, 1)[0];
            if (picked !== undefined) {
              offers.push(picked);
            }
          }
          st.pending = offers;
          st.offersUsed += 1;
          ctx.emit(TraitsOffered, { faction: target, offers: [...offers] });
        },
        { emits: [TraitsOffered] },
      );

      builder.command(
        ChooseTraitsCommand,
        (ctx, payload, issuer) => {
          const faction = Number(issuer);
          const st = stateOf(faction);
          const pending = st.pending;
          if (pending === null) {
            ctx.reject('traits: no offer to answer');
            return;
          }
          const picks = [...new Set(payload.picks)];
          // Validate every pick before touching state (ADR 0027).
          for (const pick of picks) {
            if (!pending.includes(pick)) {
              ctx.reject(`traits: ${pick} is not in the pending offer`);
              return;
            }
          }
          const resolved = picks.map((index) => db.traits.byIndex(index));
          if (resolved.some((t) => t === undefined)) {
            ctx.reject('traits: pick references an unknown trait');
            return;
          }
          let points = 0;
          let grantMilli = 0;
          let capDelta = 0;
          let breatherBp = 10_000;
          for (const trait of resolved) {
            if (trait === undefined) {
              continue;
            }
            points += trait.difficulty;
            grantMilli += trait.grantMilli;
            capDelta += trait.waveCapDelta;
            breatherBp = Math.min(breatherBp, trait.breatherBp);
          }
          const rewardMilli = traitRewardMilli(points);
          const totalMilli = grantMilli + rewardMilli;
          st.pending = null;
          if (picks.length > 0) {
            st.chosen.push(...picks);
            st.netBp += netDifficultyBp(points);
            st.waveCapDelta = Math.min(MAX_CAP_DELTA, st.waveCapDelta + capDelta);
            st.breatherBp = Math.min(st.breatherBp, breatherBp);
            st.grantedMilli += totalMilli;
            if (totalMilli > 0) {
              // logistics owns the warehouse; traits never writes it directly.
              logistics.grantStock(faction as FactionId, rewardCargo, totalMilli);
            }
          }
          ctx.emit(TraitsChosen, {
            faction,
            picks: [...picks],
            difficulty: picks.length > 0 ? points : 0,
            grantMilli: picks.length > 0 ? totalMilli : 0,
          });
        },
        { emits: [TraitsChosen] },
      );

      builder.snapshotChannel(TraitsChannel, (_ctx, observer) => {
        const st = viewOf(Number(observer));
        return {
          pending: st.pending === null ? null : [...st.pending],
          chosen: [...st.chosen],
          netBp: st.netBp,
          offersLeft: MAX_TRAIT_OFFERS - st.offersUsed,
          grantedMilli: st.grantedMilli,
        };
      });

      builder.snapshotChannel(TraitsDifficultyChannel, () => ({
        rows: [...states.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([faction, st]) => ({
            faction,
            waveCapDelta: st.waveCapDelta,
            breatherBp: st.breatherBp,
          })),
      }));
    },
  };
}
