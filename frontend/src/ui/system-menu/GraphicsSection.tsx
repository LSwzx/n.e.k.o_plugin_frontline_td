// Graphics & Performance settings section (ADR 0070): Apple HIG frosted light grouped
// pure-white cards with tickless slider and zero filler subtitles.
import { useTranslation } from 'react-i18next';
import {
  applyGraphicsPreset,
  DEFAULT_GRAPHICS,
  detectGraphicsPreset,
  patchGraphicsPreference,
  resetGraphicsPreferences,
  type GraphicsPresetId,
} from '../../client/preferences';
import { useUiStore, type RenderCostToggles } from '../../client/ui-store';
import {
  FieldSegmented,
  FieldSlider,
  FieldSwitch,
  SettingsHeader,
  type SegmentedOption,
} from './MenuControls';
import styles from './SystemMenu.module.css';

const DPR_SCALE_LABELS = {
  half: '1.5×',
  one: '1.0×',
} as const;

type EffectKey = Exclude<keyof RenderCostToggles, 'dprCap'>;

interface EffectSpec {
  readonly key: EffectKey;
  readonly labelKey: string;
}

const LIGHTING_TOGGLES: readonly EffectSpec[] = [
  { key: 'n8ao', labelKey: 'settings.graphics.n8ao_label' },
  { key: 'bloom', labelKey: 'settings.graphics.bloom_label' },
  { key: 'smaa', labelKey: 'settings.graphics.smaa_label' },
  { key: 'shadows', labelKey: 'settings.graphics.shadows_label' },
];

const SCATTER_TOGGLE: EffectSpec = {
  key: 'scatter',
  labelKey: 'dev.fx_scatter',
};

export function GraphicsSection() {
  const { t } = useTranslation();
  const renderCost = useUiStore((s) => s.renderCost);
  const grassDensity = useUiStore((s) => s.grassDensity);
  const info2d = useUiStore((s) => s.info2d);

  const preset = detectGraphicsPreset({ renderCost, grassDensity, info2d });
  const dprValue = String(renderCost.dprCap) as '0' | '1.5' | '1';
  const presetItems: SegmentedOption<GraphicsPresetId>[] = [
    { value: 'low', label: t('settings.graphics.preset_low') },
    { value: 'medium', label: t('settings.graphics.preset_medium') },
    { value: 'high', label: t('settings.graphics.preset_high') },
  ];
  if (preset === 'custom') {
    presetItems.push({ value: 'custom', label: t('settings.graphics.preset_custom') });
  }

  const dprItems: readonly SegmentedOption<'0' | '1.5' | '1'>[] = [
    { value: '0', label: t('dev.dpr_native') },
    { value: '1.5', label: DPR_SCALE_LABELS.half },
    { value: '1', label: DPR_SCALE_LABELS.one },
  ];

  const renderToggleRow = ({ key, labelKey }: EffectSpec) => {
    const dirty = renderCost[key] !== DEFAULT_GRAPHICS.renderCost[key];
    const label = t(labelKey, { defaultValue: labelKey });
    return (
      <div key={key} className={styles['settingRow']}>
        <div className={styles['settingInfo']}>
          <span className={styles['settingLabelWrap']}>
            {dirty && <span className={styles['dirtyDot']} aria-hidden="true" />}
            <span className={styles['settingLabel']}>{label}</span>
          </span>
        </div>
        <div className={styles['settingControl']}>
          <FieldSwitch
            checked={renderCost[key]}
            ariaLabel={label}
            onChange={(next) => {
              patchGraphicsPreference({ renderCost: { [key]: next } });
            }}
          />
        </div>
      </div>
    );
  };

  return (
    <div className={styles['sectionList']}>
      <SettingsHeader
        title={t('settings.graphics.title')}
        actions={
          <button
            type="button"
            className={styles['resetTextBtn']}
            onClick={() => {
              resetGraphicsPreferences();
            }}
          >
            {t('settings.reset_section')}
          </button>
        }
      />

      <div className={styles['groupCard']}>
        <div className={styles['settingRow']}>
          <div className={styles['settingInfo']}>
            <span className={styles['settingLabel']}>{t('settings.graphics.preset')}</span>
          </div>
          <div className={styles['settingControl']}>
            <FieldSegmented<GraphicsPresetId>
              ariaLabel={t('settings.graphics.preset')}
              value={preset}
              items={presetItems}
              onChange={(next) => {
                if (next !== 'custom') {
                  applyGraphicsPreset(next);
                }
              }}
            />
          </div>
        </div>
      </div>

      <div className={styles['groupLabel']}>{t('settings.graphics.group_lighting')}</div>
      <div className={styles['groupCard']}>{LIGHTING_TOGGLES.map(renderToggleRow)}</div>

      <div className={styles['groupLabel']}>{t('settings.graphics.group_terrain')}</div>
      <div className={styles['groupCard']}>
        {renderToggleRow(SCATTER_TOGGLE)}

        <div className={styles['settingRow']}>
          <div className={styles['settingInfo']}>
            <span className={styles['settingLabelWrap']}>
              {Math.abs(grassDensity - DEFAULT_GRAPHICS.grassDensity) >= 0.01 && (
                <span className={styles['dirtyDot']} aria-hidden="true" />
              )}
              <span className={styles['settingLabel']}>{t('dev.grass_density')}</span>
            </span>
          </div>
          <div className={styles['settingControl']}>
            <FieldSlider
              min={0}
              max={1}
              step={0.05}
              value={grassDensity}
              displayValue={`${Math.round(grassDensity * 100)}%`}
              ariaLabel={t('dev.grass_density')}
              onChange={(next) => {
                patchGraphicsPreference({ grassDensity: next });
              }}
            />
          </div>
        </div>

        <div className={styles['settingRow']}>
          <div className={styles['settingInfo']}>
            <span className={styles['settingLabelWrap']}>
              {renderCost.dprCap !== DEFAULT_GRAPHICS.renderCost.dprCap && (
                <span className={styles['dirtyDot']} aria-hidden="true" />
              )}
              <span className={styles['settingLabel']}>{t('settings.graphics.dpr_label')}</span>
            </span>
          </div>
          <div className={styles['settingControl']}>
            <FieldSegmented<'0' | '1.5' | '1'>
              ariaLabel={t('settings.graphics.dpr_label')}
              value={dprValue}
              items={dprItems}
              onChange={(next) => {
                patchGraphicsPreference({ renderCost: { dprCap: Number(next) } });
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
