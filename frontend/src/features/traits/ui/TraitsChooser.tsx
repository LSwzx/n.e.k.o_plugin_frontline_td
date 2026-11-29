// Trait chooser (ADR 0066, bottomCenter): renders the pending offer the
// director opened at the start of a layer. Reads TraitsChannel through
// useSnapshotValue; answers with ChooseTraitsCommand (empty picks = decline).
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { SnapshotPair } from '../../../client/sim-client';
import { useRuntimeStore } from '../../../client/runtime-store';
import { useSnapshotValue } from '../../../client/use-snapshot';
import { localName, type ContentDb, type ResolvedTrait } from '../../../content/index';
import { readChannel } from '../../../core/index';
import type { HudPanelProps } from '../../../ui/hud-panels';
import { ActionButton, TacticalPanel } from '../../../ui/kit/index';
import { ChooseTraitsCommand, TraitsChannel } from '../protocol';
import styles from './TraitsChooser.module.css';

interface TraitOfferView {
  offers: readonly number[];
  netBp: number;
  offersLeft: number;
}

function selectTraitOffer(pair: SnapshotPair): TraitOfferView | null {
  const latest = pair.latest;
  if (latest === null) {
    return null;
  }
  const state = readChannel(latest, TraitsChannel);
  if (state === null || state.pending === null || state.pending.length === 0) {
    return null;
  }
  return { offers: state.pending, netBp: state.netBp, offersLeft: state.offersLeft };
}

function sameTraitOffer(a: TraitOfferView | null, b: TraitOfferView | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  if (a.netBp !== b.netBp || a.offersLeft !== b.offersLeft) {
    return false;
  }
  return a.offers.length === b.offers.length && a.offers.every((v, i) => v === b.offers[i]);
}

// i18n key stem for a content id: 'frontline_td:trait.salvage' -> 'trait_salvage'.
function keyStem(id: string): string {
  return localName(id).replaceAll('.', '_');
}

function traitFor(db: ContentDb, index: number): ResolvedTrait | undefined {
  return db.traits.byIndex(index);
}

export function TraitsChooser({ ctx }: HudPanelProps) {
  const { t } = useTranslation();
  const offer = useSnapshotValue(ctx.client, selectTraitOffer, sameTraitOffer, 100);
  const hasOffer = offer !== null;
  const paused = useRuntimeStore((s) => s.stats?.paused);
  // Choosing must not cost game time: a pending offer freezes the clock and
  // the answer restarts it. The command is submitted while paused and lands on
  // the first tick after the resume, so the answer itself has to do the resume
  // — waiting for `pending` to clear would deadlock (nothing ticks while
  // paused). Pausing is client-side only, so it never touches sim determinism.
  const pauseHandled = useRef(false);
  const pausedByOffer = useRef(false);
  const sawPaused = useRef(false);
  useEffect(() => {
    if (!hasOffer) {
      pauseHandled.current = false;
      pausedByOffer.current = false;
      sawPaused.current = false;
      return;
    }
    if (pauseHandled.current) {
      return;
    }
    // Once per offer, and only if the clock is running. `stats` lags the
    // worker, so this decides the first pause; the resume below never reads it.
    pauseHandled.current = true;
    if (paused === false) {
      ctx.client.togglePause();
      pausedByOffer.current = true;
    }
  }, [hasOffer, paused, ctx.client]);
  useEffect(() => {
    // Someone resumed the match themselves (Space) while the offer is up:
    // drop ownership so answering does not pause it again.
    if (!hasOffer) {
      return;
    }
    if (paused === true) {
      sawPaused.current = true;
    } else if (paused === false && sawPaused.current) {
      sawPaused.current = false;
      pausedByOffer.current = false;
    }
  }, [paused, hasOffer]);
  if (offer === null) {
    return null;
  }
  const answer = (picks: readonly number[]): void => {
    ctx.client.submit({ type: ChooseTraitsCommand.type, payload: { picks: [...picks] } });
    if (pausedByOffer.current) {
      pausedByOffer.current = false;
      ctx.client.togglePause();
    }
  };
  const netPercent = Math.floor(offer.netBp / 100);
  return (
    // Positioned wrapper, not a styled panel: `TacticalPanel compact` is a
    // 999px capsule, so a tall card has to escape the slot instead of
    // borrowing that shape.
    <div className={styles['overlay']}>
      <TacticalPanel tone="warn">
        <div className={styles['root']} data-testid="traits-offer">
          <div className={styles['title']}>{t('traits.title')}</div>
          <div className={styles['hint']}>
            {t('traits.hint', { net: netPercent, left: offer.offersLeft })}
          </div>
          <div className={styles['paused']}>{t('traits.paused')}</div>
          <ul className={styles['list']}>
            {offer.offers.map((index) => {
              const trait = traitFor(ctx.db, index);
              if (trait === undefined) {
                return null;
              }
              const stem = keyStem(trait.id);
              return (
                <li key={index} className={styles['item']}>
                  <div className={styles['name']}>
                    {t(`traits.def.${stem}`, { defaultValue: stem })}
                  </div>
                  <div className={styles['desc']}>
                    {t('traits.effect', {
                      grant: Math.floor(trait.grantMilli / 1000),
                      cap: trait.waveCapDelta,
                      breather: Math.floor(trait.breatherBp / 100),
                      points: trait.difficulty,
                    })}
                  </div>
                  <ActionButton
                    size="sm"
                    variant="primary"
                    onClick={() => {
                      answer([index]);
                    }}
                  >
                    {t('traits.take')}
                  </ActionButton>
                </li>
              );
            })}
          </ul>
          <ActionButton
            size="sm"
            variant="ghost"
            onClick={() => {
              answer([]);
            }}
          >
            {t('traits.skip')}
          </ActionButton>
        </div>
      </TacticalPanel>
    </div>
  );
}
