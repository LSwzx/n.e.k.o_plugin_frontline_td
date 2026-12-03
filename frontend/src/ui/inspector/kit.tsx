// Shared inspector kit (ADR 0062 step 3): the action row, the modifiers
// tag section and small helpers every subject view reuses, plus the
// panel's CSS module so moved views keep identical class names.
import { useTranslation } from 'react-i18next';
import { useActionPrimaryKey } from '../../client/keybinding-store';
import {
  formatModifierValue,
  getStatDef,
  summarizeStatModifiers,
  type Inspection,
  type InspectionModifierEntry,
} from '../../core/index';
import { ActionButton, cx } from '../kit/index';
import styles from './InspectorPanel.module.css';

export const inspectorStyles = styles;

export interface InspectorActionContext {
  isPinned: boolean;
  canActivate: boolean;
  canDemolish: boolean;
  hasConfirm: boolean;
  onActivate: () => void;
  onDeactivate?: () => void;
  onDemolish: () => void;
  onConfirmDemolish: () => void;
}

export function hpValueText(hpBp: number, maxHp: number): string {
  return maxHp > 0 ? `${Math.ceil((hpBp * maxHp) / 10000)}/${maxHp}` : `${Math.round(hpBp / 100)}%`;
}

export function InspectorActions({
  actions,
  showActivate,
  showDeactivate = false,
  showDemolish,
}: {
  actions: InspectorActionContext;
  showActivate: boolean;
  showDeactivate?: boolean;
  showDemolish: boolean;
}) {
  const { t } = useTranslation();
  const activateKey = useActionPrimaryKey('build.activate');
  const demolishKey = useActionPrimaryKey('build.demolish');
  const canDeactivateBtn = showDeactivate && actions.onDeactivate !== undefined;
  if (
    !actions.isPinned ||
    (!showActivate && !canDeactivateBtn && !showDemolish && !actions.hasConfirm)
  ) {
    return null;
  }
  return (
    <div className={styles['actionsRow']}>
      {showActivate && (
        <ActionButton size="sm" variant="primary" kbd={activateKey} onClick={actions.onActivate}>
          {t('inspector.activate_action')}
        </ActionButton>
      )}
      {canDeactivateBtn && (
        <ActionButton size="sm" variant="default" onClick={actions.onDeactivate}>
          {t('inspector.deactivate_action')}
        </ActionButton>
      )}
      {actions.hasConfirm ? (
        <ActionButton
          size="sm"
          variant="danger"
          kbd={demolishKey}
          onClick={actions.onConfirmDemolish}
        >
          {t('inspector.confirm_demolish_btn')}
        </ActionButton>
      ) : (
        showDemolish && (
          <ActionButton size="sm" variant="default" kbd={demolishKey} onClick={actions.onDemolish}>
            {t('inspector.demolish_action')}
          </ActionButton>
        )
      )}
    </div>
  );
}

type BadgeTone = 'ok' | 'warn' | 'neutral';

function localStatKey(stat: string): string {
  const sep = stat.indexOf(':');
  return sep >= 0 ? stat.slice(sep + 1) : stat;
}

function modifierTone(value: number, lowerIsBetter: boolean): BadgeTone {
  if (value === 0) return 'neutral';
  const beneficial = lowerIsBetter ? value < 0 : value > 0;
  return beneficial ? 'ok' : 'warn';
}

function summaryTone(beneficial: -1 | 0 | 1): BadgeTone {
  if (beneficial > 0) return 'ok';
  if (beneficial < 0) return 'warn';
  return 'neutral';
}

function toneClass(tone: BadgeTone): string | undefined {
  if (tone === 'ok') return styles['tagOk'];
  if (tone === 'warn') return styles['tagWarn'];
  return undefined;
}

export function ModifiersSection({ modifiers }: { modifiers: Inspection['modifiers'] }) {
  const { t } = useTranslation();
  if (modifiers.length === 0) return null;

  const groups: { stat: string; entries: InspectionModifierEntry[] }[] = [];
  const byStat = new Map<string, InspectionModifierEntry[]>();
  for (const m of modifiers) {
    let list = byStat.get(m.stat);
    if (list === undefined) {
      list = [];
      byStat.set(m.stat, list);
      groups.push({ stat: m.stat, entries: list });
    }
    list.push(m);
  }

  return (
    <div className={styles['section']}>
      {groups.map((group) => {
        const statDef = getStatDef(group.stat);
        const statKey = localStatKey(group.stat);
        const lowerIsBetter = statDef?.lowerIsBetter ?? false;
        const isNonlinear = statDef !== undefined && statDef.curve.kind !== 'linear';
        const showSummary = group.entries.length > 1 || isNonlinear;
        const summary = showSummary ? summarizeStatModifiers(statDef, group.entries) : null;

        return (
          <div key={group.stat} className={styles['modGroup']}>
            <div className={styles['modHeader']}>
              <span className={styles['modStatLabel']}>
                {t(`stat.${statKey}`, { defaultValue: statKey })}
              </span>
              {summary !== null && (
                <span className={styles['modSummary']}>
                  {isNonlinear && (
                    <span className={styles['tag']}>
                      {t(`mod_curve.${statDef.curve.kind}`, { defaultValue: statDef.curve.kind })}
                    </span>
                  )}
                  <span className={cx(styles['tag'], toneClass(summaryTone(summary.beneficial)))}>
                    {summary.text}
                  </span>
                </span>
              )}
            </div>
            <div className={styles['tagRow']}>
              {group.entries.map((m, i) => {
                const localSource = localStatKey(m.source);
                const source = localSource.split('.').pop() ?? localSource;
                const sourceLabel = t(`mod.${source}`, { defaultValue: source });
                const val = formatModifierValue(statDef, m.op, m.value);
                const tone = toneClass(modifierTone(m.value, lowerIsBetter));
                const scopePrefix = m.scope === 'faction' ? `${t('mod_scope.faction')} · ` : '';
                return (
                  <span key={i} className={cx(styles['tag'], tone)}>
                    {`${scopePrefix}${sourceLabel} ${val}`}
                  </span>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
