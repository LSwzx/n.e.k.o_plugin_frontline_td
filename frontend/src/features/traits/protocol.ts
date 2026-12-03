// Traits protocol (ADR 0071): the mode schedules an offer, the choosing
// faction answers with picks (empty = decline). `TraitsChannel` is the
// per-observer view the HUD chooser renders; `TraitsDifficultyChannel` is
// deliberately cross-faction — it is the only way the assault director can
// learn how much harder it has been asked to be, and difficulty is public
// information, not hidden state.
import { defineCommand, defineEvent, defineSnapshotChannel, s } from '../../core/index';

// Issued by an opposing faction's controller when a new layer starts, so the
// choice cannot be farmed by the choosing side on its own schedule.
export const OfferTraitsCommand = defineCommand(
  'frontline_td:traits.offer',
  s.object({ faction: s.factionId() }),
);

// picks are trait registry indices from the pending offer; an empty list
// declines the offer and pays nothing.
export const ChooseTraitsCommand = defineCommand(
  'frontline_td:traits.choose',
  s.object({ picks: s.array(s.int({ min: 0, max: 255 }), { maxLength: 6 }) }),
);

export const TraitsOffered = defineEvent<{ faction: number; offers: number[] }>(
  'frontline_td:traits.offered',
  'all',
);

export const TraitsChosen = defineEvent<{
  faction: number;
  picks: number[];
  difficulty: number;
  grantMilli: number;
}>('frontline_td:traits.chosen', 'all');

export interface TraitsStateView {
  // Offered trait indices; null when nothing is pending.
  pending: readonly number[] | null;
  // Trait indices taken so far this match, in pick order.
  chosen: readonly number[];
  // Accumulated net difficulty in bp (0 = the formula's no-cost branch).
  netBp: number;
  offersLeft: number;
  // Material granted by traits so far (milli).
  grantedMilli: number;
}

export const TraitsChannel = defineSnapshotChannel<TraitsStateView>('frontline_td:traits.state');

export interface TraitsDifficultyRow {
  faction: number;
  waveCapDelta: number;
  breatherBp: number;
}

export const TraitsDifficultyChannel = defineSnapshotChannel<{
  rows: readonly TraitsDifficultyRow[];
}>('frontline_td:traits.difficulty');
