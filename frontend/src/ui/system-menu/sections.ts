// Declarative settings section registry (ADR 0070): stays strictly inside ui/
// so new setting pages (e.g. Audio) plug in via one array entry.
import type { ComponentType } from 'react';
import type { SettingsTabId } from '../../input/intents';
import { ControlsSection } from './ControlsSection';
import { GeneralSection } from './GeneralSection';
import { GraphicsSection } from './GraphicsSection';

export interface SettingsSectionDef {
  readonly id: SettingsTabId;
  readonly labelKey: string;
  readonly Component: ComponentType;
}

export const SETTINGS_SECTIONS: readonly SettingsSectionDef[] = [
  {
    id: 'general',
    labelKey: 'settings.tab.general',
    Component: GeneralSection,
  },
  {
    id: 'graphics',
    labelKey: 'settings.tab.graphics',
    Component: GraphicsSection,
  },
  {
    id: 'controls',
    labelKey: 'settings.tab.controls',
    Component: ControlsSection,
  },
];
