// HUD contribution (ADR 0062): the chooser only renders while an offer is
// pending, so it never occupies space during normal play.
import type { HudPanelDef } from '../../../ui/hud-panels';
import { TraitsChooser } from './TraitsChooser';

export const traitsHudPanels: HudPanelDef[] = [
  { id: 'traits.chooser', slot: 'bottomCenter', order: 5, Component: TraitsChooser },
];
