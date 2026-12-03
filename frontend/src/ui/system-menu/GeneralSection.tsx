// General & Display settings section (ADR 0070): Apple HIG frosted light grouped card
// with clean self-explanatory labels and zero redundant subtitles.
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DEFAULT_GRAPHICS,
  patchGraphicsPreference,
  setLanguagePreference,
  type SupportedLanguage,
} from '../../client/preferences';
import { useUiStore } from '../../client/ui-store';
import {
  displayState,
  exitDisplayMode,
  onDisplayStateChange,
  requestDisplayMode,
  type DisplayState,
} from '../../host/display';
import { useToastStore } from '../toast-store';
import { FieldSegmented, FieldSwitch, SettingsHeader, type SegmentedOption } from './MenuControls';
import styles from './SystemMenu.module.css';

export function GeneralSection() {
  const { t, i18n } = useTranslation();
  const info2d = useUiStore((s) => s.info2d);
  const [display, setDisplay] = useState<DisplayState>(() => displayState());

  useEffect(() => {
    return onDisplayStateChange(setDisplay);
  }, []);

  const currentLang: SupportedLanguage = i18n.language.startsWith('en') ? 'en' : 'zh-CN';
  const isGeneralDirty = info2d !== DEFAULT_GRAPHICS.info2d;
  const focusSupported = display.supportedModes.includes('focus');
  const fullscreenSupported = display.supportedModes.includes('fullscreen');
  const anyDisplaySupported = focusSupported || fullscreenSupported;

  const langItems: readonly SegmentedOption<SupportedLanguage>[] = [
    { value: 'zh-CN', label: t('settings.general.lang_zh') },
    { value: 'en', label: t('settings.general.lang_en') },
  ];

  const displayItems: readonly SegmentedOption<'normal' | 'focus' | 'fullscreen'>[] = [
    {
      value: 'normal',
      label: t('settings.general.display_normal'),
      disabled: !anyDisplaySupported,
    },
    {
      value: 'focus',
      label: t('settings.general.display_focus'),
      disabled: !focusSupported,
    },
    {
      value: 'fullscreen',
      label: t('hud.fullscreen'),
      disabled: !fullscreenSupported,
    },
  ];

  const switchDisplay = (mode: 'normal' | 'focus' | 'fullscreen'): void => {
    const op = mode === 'normal' ? exitDisplayMode() : requestDisplayMode(mode);
    void op.then((result) => {
      if (result.status !== 'applied' && result.status !== 'cancelled') {
        useToastStore
          .getState()
          .push('warn', t(`hud.display.${result.status}`, { defaultValue: result.status }));
      }
    });
  };

  return (
    <div className={styles['sectionList']}>
      <SettingsHeader
        title={t('settings.general.title')}
        actions={
          <button
            type="button"
            className={styles['resetTextBtn']}
            disabled={!isGeneralDirty}
            onClick={() => {
              patchGraphicsPreference({ info2d: DEFAULT_GRAPHICS.info2d });
            }}
          >
            {t('settings.reset_section')}
          </button>
        }
      />

      <div className={styles['groupCard']}>
        <div className={styles['settingRow']}>
          <div className={styles['settingInfo']}>
            <span className={styles['settingLabel']}>{t('settings.general.language')}</span>
          </div>
          <div className={styles['settingControl']}>
            <FieldSegmented<SupportedLanguage>
              ariaLabel={t('settings.general.language')}
              value={currentLang}
              items={langItems}
              onChange={(lang) => {
                setLanguagePreference(lang);
              }}
            />
          </div>
        </div>

        <div className={styles['settingRow']}>
          <div className={styles['settingInfo']}>
            <span className={styles['settingLabel']}>{t('settings.general.display_mode')}</span>
            {!anyDisplaySupported && (
              <span className={styles['settingHint']}>{t('hud.fullscreen_unsupported')}</span>
            )}
          </div>
          <div className={styles['settingControl']}>
            <FieldSegmented<'normal' | 'focus' | 'fullscreen'>
              ariaLabel={t('settings.general.display_mode')}
              value={display.mode}
              items={displayItems}
              onChange={switchDisplay}
            />
          </div>
        </div>

        <div className={styles['settingRow']}>
          <div className={styles['settingInfo']}>
            <span className={styles['settingLabelWrap']}>
              {info2d !== DEFAULT_GRAPHICS.info2d && (
                <span className={styles['dirtyDot']} aria-hidden="true" />
              )}
              <span className={styles['settingLabel']}>{t('dev.info2d')}</span>
            </span>
          </div>
          <div className={styles['settingControl']}>
            <FieldSwitch
              checked={info2d}
              ariaLabel={t('dev.info2d')}
              onChange={(next) => {
                patchGraphicsPreference({ info2d: next });
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
