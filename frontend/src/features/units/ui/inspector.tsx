// Units inspector subjects (ADR 0062 step 3): own_unit, hostile_unit
// and the multi-selection breakdown. Resolver cases and views moved
// verbatim from client/inspect-subject.ts and the shell inspector.
import { useTranslation } from 'react-i18next';
import { localName, type ResolvedUnit } from '../../../content/index';
import {
  MILLI,
  floorDiv,
  readChannel,
  snapshotFactionStat,
  type Inspection,
} from '../../../core/index';
import { useKeybindingStore } from '../../../client/keybinding-store';
import { useRuntimeStore } from '../../../client/runtime-store';
import { formatActionKeys } from '../../../input/keymap';
import type { CombatInspection } from '../../combat/protocol';
import { COMBAT_INSPECTOR_ID, MaxHealth } from '../../combat/protocol';
import { CombatSection } from '../../combat/ui/index';
import { STATE_BLUEPRINT, STATE_WAITING, StructuresChannel } from '../../construction/protocol';
import { usePausePlanStore } from '../../construction/ui/index';
import type { LogisticsInspection } from '../../logistics/protocol';
import { LOGISTICS_INSPECTOR_ID } from '../../logistics/protocol';
import { LogisticsSection } from '../../logistics/ui/index';
import { cx, MeterBar } from '../../../ui/kit/index';
import {
  defineInspectorSubject,
  hpValueText,
  indexOfHandle,
  InspectorActions,
  inspectorStyles,
  type InspectorSubjectDef,
  ModifiersSection,
} from '../../../ui/inspector/index';
import { DenseUnitsChannel } from '../protocol';

const styles = inspectorStyles;

interface MultiOwnBreakdownItem {
  category: 'unit' | 'structure';
  contentId: string;
  count: number;
}

interface MultiOwnBlueprintItem {
  handle: number;
  state: number;
}

export interface MultiOwnView {
  kind: 'multi_own';
  count: number;
  hasDormantBlueprint: boolean;
  hasWaitingBlueprint: boolean;
  blueprints: MultiOwnBlueprintItem[];
  breakdown: MultiOwnBreakdownItem[];
}

export function resolveMultiOwnBlueprintActions(
  view: Pick<MultiOwnView, 'hasDormantBlueprint' | 'hasWaitingBlueprint' | 'blueprints'>,
  pauseState: {
    paused: boolean;
    cancels: readonly number[];
    activates: readonly number[];
    deactivates: readonly number[];
  },
): { showActivate: boolean; showDeactivate: boolean } {
  if (!pauseState.paused || view.blueprints.length === 0) {
    return {
      showActivate: view.hasDormantBlueprint,
      showDeactivate: view.hasWaitingBlueprint,
    };
  }
  const cancelSet = new Set(pauseState.cancels);
  const activateSet = new Set(pauseState.activates);
  const deactivateSet = new Set(pauseState.deactivates);
  let showActivate = false;
  let showDeactivate = false;
  for (const bp of view.blueprints) {
    if (cancelSet.has(bp.handle)) {
      continue;
    }
    if (activateSet.has(bp.handle)) {
      showDeactivate = true;
    } else if (deactivateSet.has(bp.handle)) {
      showActivate = true;
    } else if (bp.state === STATE_BLUEPRINT) {
      showActivate = true;
    } else if (bp.state === STATE_WAITING) {
      showDeactivate = true;
    }
  }
  return { showActivate, showDeactivate };
}

export interface OwnUnitView {
  kind: 'own_unit';
  handle: number;
  contentId: string;
  faction: number;
  moving: boolean;
  hpBp: number;
  maxHp: number;
  energyBp: number | null;
  unit: ResolvedUnit | null;
  combat: CombatInspection | null;
  logistics: LogisticsInspection | null;
  modifiers: Inspection['modifiers'];
  hasInspection: boolean;
}

export interface HostileUnitView {
  kind: 'hostile_unit';
  handle: number;
  contentId: string;
  faction: number;
  moving: boolean;
  hpBp: number;
  maxHp: number;
  energyBp: number | null;
  unit: ResolvedUnit | null;
}

const multiOwn = defineInspectorSubject({
  kind: 'multi_own',
  inspects: false,
  hostile: false,
  resolve({ db, snapshot, subject, selected }): MultiOwnView | null {
    const units = readChannel(snapshot, DenseUnitsChannel) ?? undefined;
    const structures = readChannel(snapshot, StructuresChannel) ?? undefined;
    const unitCounts = new Map<string, number>();
    const structureCounts = new Map<string, number>();
    if (units !== undefined) {
      for (let i = 0; i < units.handles.length; i++) {
        if (selected.has(units.handles[i] ?? 0)) {
          const contentId = db.units.byIndex(units.kind[i] ?? 0)?.id ?? 'unknown';
          unitCounts.set(contentId, (unitCounts.get(contentId) ?? 0) + 1);
        }
      }
    }
    let hasDormantBlueprint = false;
    let hasWaitingBlueprint = false;
    const blueprints: MultiOwnBlueprintItem[] = [];
    if (structures !== undefined) {
      for (let i = 0; i < structures.handles.length; i++) {
        const handle = structures.handles[i] ?? 0;
        if (selected.has(handle)) {
          const contentId = db.structures.byIndex(structures.kind[i] ?? 0)?.id ?? 'unknown';
          structureCounts.set(contentId, (structureCounts.get(contentId) ?? 0) + 1);
          const st = structures.state[i] ?? 0;
          if (st === STATE_BLUEPRINT) {
            hasDormantBlueprint = true;
            blueprints.push({ handle, state: st });
          } else if (st === STATE_WAITING) {
            hasWaitingBlueprint = true;
            blueprints.push({ handle, state: st });
          }
        }
      }
    }
    const breakdown: MultiOwnBreakdownItem[] = [];
    for (const [contentId, count] of unitCounts) {
      breakdown.push({ category: 'unit', contentId, count });
    }
    for (const [contentId, count] of structureCounts) {
      breakdown.push({ category: 'structure', contentId, count });
    }
    breakdown.sort(
      (a, b) =>
        b.count - a.count ||
        a.category.localeCompare(b.category) ||
        a.contentId.localeCompare(b.contentId),
    );
    return {
      kind: 'multi_own',
      count: selected.size > 0 ? selected.size : subject.count,
      hasDormantBlueprint,
      hasWaitingBlueprint,
      blueprints,
      breakdown,
    };
  },
  title(view, t) {
    return t('panel.selected', { count: view.count });
  },
  matchesDemolishConfirm(_view, targets, selected) {
    return targets.length > 0 && targets.every((h) => selected.has(h));
  },
  View({ view, ctx }) {
    const { t } = useTranslation();
    const actions = ctx.actions;
    const paused = useRuntimeStore((s) => s.stats?.paused === true);
    const resolvedBindings = useKeybindingStore((s) => s.resolved);
    const activateKeys = formatActionKeys(resolvedBindings, 'build.activate');
    const demolishKeys = formatActionKeys(resolvedBindings, 'build.demolish');
    const multiHint = t('panel.multi_hint').replace(/\bG\b|C\/Del/g, (token) =>
      token === 'G' ? activateKeys : demolishKeys,
    );
    const cancels = usePausePlanStore((s) => s.cancels);
    const activates = usePausePlanStore((s) => s.activates);
    const deactivates = usePausePlanStore((s) => s.deactivates);
    const { showActivate, showDeactivate } = resolveMultiOwnBlueprintActions(view, {
      paused,
      cancels,
      activates,
      deactivates,
    });
    return (
      <>
        {view.breakdown.map((item) => {
          const name = localName(item.contentId);
          return (
            <div key={`${item.category}:${item.contentId}`} className={styles['kvRow']}>
              <span className={styles['kvLabel']}>
                {t(`${item.category}.${name}`, { defaultValue: name })}
              </span>
              <span className={styles['kvValue']}>{`×${item.count}`}</span>
            </div>
          );
        })}
        <InspectorActions
          actions={actions}
          showActivate={actions.canActivate && showActivate}
          showDeactivate={actions.canActivate && showDeactivate}
          showDemolish={actions.canDemolish}
        />
        <div className={styles['mutedText']}>{multiHint}</div>
      </>
    );
  },
});

const ownUnit = defineInspectorSubject({
  kind: 'own_unit',
  inspects: true,
  hostile: false,
  resolve({ db, snapshot, subject, inspection }): OwnUnitView | null {
    const units = readChannel(snapshot, DenseUnitsChannel) ?? undefined;
    if (units === undefined) {
      return null;
    }
    const i = indexOfHandle(units.handles, subject.handle);
    if (i === -1) {
      return null;
    }
    const unit = db.units.byIndex(units.kind[i] ?? 0) ?? null;
    const contentId = unit?.id ?? 'unknown';
    const faction = units.faction[i] ?? 0;
    const moving = (units.moving[i] ?? 0) !== 0;
    const hpBp = units.hpBp[i] ?? 0;
    const rawEnergy = units.energyBp[i] ?? 0xffff;
    const energyBp = rawEnergy === 0xffff ? null : rawEnergy;
    const maxHp =
      unit !== null
        ? Math.max(
            1,
            floorDiv(
              snapshotFactionStat(snapshot, faction, MaxHealth, unit.hp * MILLI, unit.tags),
              MILLI,
            ),
          )
        : 0;

    const matched = inspection;
    return {
      kind: 'own_unit',
      handle: subject.handle,
      contentId,
      faction,
      moving,
      hpBp,
      maxHp,
      energyBp,
      unit,
      combat: (matched?.sections[COMBAT_INSPECTOR_ID] as CombatInspection | undefined) ?? null,
      logistics:
        (matched?.sections[LOGISTICS_INSPECTOR_ID] as LogisticsInspection | undefined) ?? null,
      modifiers: matched?.modifiers ?? [],
      hasInspection: matched !== null,
    };
  },
  title(view, t) {
    const name = localName(view.contentId);
    return t(`unit.${name}`, { defaultValue: name });
  },
  View({ view }) {
    const { t } = useTranslation();
    const hasLogisticsEnergy =
      view.logistics?.slots.some((slot) => localName(String(slot.cargo)) === 'energy') ?? false;
    return (
      <>
        <div className={styles['tagRow']}>
          <span className={cx(styles['tag'], styles['tagAccent'])}>
            {t(view.moving ? 'inspector.unit_moving' : 'inspector.unit_idle')}
          </span>
        </div>
        {view.combat !== null ? (
          <CombatSection combat={view.combat} />
        ) : (
          <MeterBar
            bp={view.hpBp}
            label={t('inspector.hp_label')}
            valueText={hpValueText(view.hpBp, view.maxHp)}
          />
        )}
        {!hasLogisticsEnergy && view.energyBp !== null && (
          <MeterBar
            bp={view.energyBp}
            tone="mode"
            label={t('inspector.energy_label')}
            valueText={`${Math.round(view.energyBp / 100)}%`}
          />
        )}
        <LogisticsSection logistics={view.logistics} />
        <ModifiersSection modifiers={view.modifiers} />
      </>
    );
  },
});

const hostileUnit = defineInspectorSubject({
  kind: 'hostile_unit',
  inspects: false,
  hostile: true,
  resolve({ db, snapshot, subject }): HostileUnitView | null {
    const units = readChannel(snapshot, DenseUnitsChannel) ?? undefined;
    if (units === undefined) {
      return null;
    }
    const i = indexOfHandle(units.handles, subject.handle);
    if (i === -1) {
      return null;
    }
    const unit = db.units.byIndex(units.kind[i] ?? 0) ?? null;
    const contentId = unit?.id ?? 'unknown';
    const faction = units.faction[i] ?? 0;
    const moving = (units.moving[i] ?? 0) !== 0;
    const hpBp = units.hpBp[i] ?? 0;
    const rawEnergy = units.energyBp[i] ?? 0xffff;
    const energyBp = rawEnergy === 0xffff ? null : rawEnergy;
    const maxHp =
      unit !== null
        ? Math.max(
            1,
            floorDiv(
              snapshotFactionStat(snapshot, faction, MaxHealth, unit.hp * MILLI, unit.tags),
              MILLI,
            ),
          )
        : 0;

    return {
      kind: 'hostile_unit',
      handle: subject.handle,
      contentId,
      faction,
      moving,
      hpBp,
      maxHp,
      energyBp,
      unit,
    };
  },
  title(view, t) {
    const name = localName(view.contentId);
    return t(`unit.${name}`, { defaultValue: name });
  },
  View({ view }) {
    const { t } = useTranslation();
    return (
      <>
        <div className={styles['tagRow']}>
          <span className={cx(styles['tag'], styles['tagDanger'])}>
            {t(view.moving ? 'inspector.unit_moving' : 'inspector.unit_idle')}
          </span>
        </div>
        <MeterBar
          bp={view.hpBp}
          tone="danger"
          label={t('inspector.hp_label')}
          valueText={hpValueText(view.hpBp, view.maxHp)}
        />
        {view.energyBp !== null && (
          <MeterBar
            bp={view.energyBp}
            tone="warn"
            label={t('inspector.energy_label')}
            valueText={`${Math.round(view.energyBp / 100)}%`}
          />
        )}
      </>
    );
  },
});

export const unitsInspectorSubjects: readonly InspectorSubjectDef[] = [
  multiOwn,
  ownUnit,
  hostileUnit,
];
