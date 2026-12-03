// Apple HIG Frosted Light form primitives & unified header for System Settings (ADR 0070).
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useOverlayStore } from '../../client/overlay-store';
import { IconClose } from '../icons';
import { cx } from '../kit/index';
import styles from './SystemMenu.module.css';

export function SettingsHeader({
  title,
  actions,
}: {
  readonly title: string;
  readonly actions?: ReactNode | undefined;
}) {
  const { t } = useTranslation();
  return (
    <div className={styles['sectionHeader']}>
      <h2 className={styles['sectionTitle']}>{title}</h2>
      <div className={styles['sectionHeaderActions']}>
        {actions}
        <button
          type="button"
          className={styles['closeCircleBtn']}
          aria-label={t('settings.close')}
          title={t('settings.close')}
          onClick={() => {
            useOverlayStore.getState().closeAll();
          }}
        >
          <IconClose size={11} />
        </button>
      </div>
    </div>
  );
}

export function FieldSwitch({
  checked,
  ariaLabel,
  onChange,
}: {
  readonly checked: boolean;
  readonly ariaLabel: string;
  readonly onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      className={cx(styles['switchTrack'], checked && styles['switchTrackOn'])}
      onClick={() => {
        onChange(!checked);
      }}
    >
      <span className={cx(styles['switchKnob'], checked && styles['switchKnobOn'])} />
    </button>
  );
}

export function FieldSlider({
  min,
  max,
  step,
  value,
  displayValue,
  ariaLabel,
  onChange,
}: {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly value: number;
  readonly displayValue: string;
  readonly ariaLabel: string;
  readonly onChange: (next: number) => void;
}) {
  const span = Math.max(1e-6, max - min);
  const pct = Math.max(0, Math.min(100, ((value - min) / span) * 100));
  return (
    <div className={styles['sliderRow']}>
      <div className={styles['sliderControl']}>
        <div className={styles['sliderTrack']}>
          <div className={styles['sliderFill']} style={{ width: `${pct}%` }} />
          <span className={styles['sliderKnob']} style={{ left: `${pct}%` }} />
        </div>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          aria-label={ariaLabel}
          aria-valuetext={displayValue}
          className={styles['sliderInput']}
          onChange={(e) => {
            onChange(Number(e.target.value));
          }}
        />
      </div>
      <span className={styles['sliderValue']}>{displayValue}</span>
    </div>
  );
}

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly disabled?: boolean | undefined;
}

export function FieldSegmented<T extends string>({
  value,
  items,
  ariaLabel,
  onChange,
}: {
  readonly value: T;
  readonly items: readonly SegmentedOption<T>[];
  readonly ariaLabel: string;
  readonly onChange: (next: T) => void;
}) {
  return (
    <div className={styles['segTrack']} role="radiogroup" aria-label={ariaLabel}>
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={item.disabled}
            className={cx(styles['segBtn'], active && styles['segBtnActive'])}
            onClick={() => {
              onChange(item.value);
            }}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
