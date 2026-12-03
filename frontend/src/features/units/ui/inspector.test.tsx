// Units inspector subject tests (ADR 0062 step 3): re-homed from
// client/inspect-subject.test.ts — multi-selection breakdown and
// own/hostile unit resolution with typed inspection sections.
import type { ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  FactionModifiersChannel,
  floorDiv,
  packHandle,
  toFactionId,
  toTick,
  type Inspection,
  type Snapshot,
} from '../../../core/index';
import { loadContent } from '../../../content/index';
import { COMBAT_INSPECTOR_ID, DamageTaken, FireRate, MaxHealth } from '../../combat/protocol';
import {
  STATE_BLUEPRINT,
  STATE_OPERATIONAL,
  STATE_WAITING,
  StructuresChannel,
  type ConstructionStructures,
} from '../../construction/protocol';
import { LOGISTICS_INSPECTOR_ID } from '../../logistics/protocol';
import { ModifiersSection } from '../../../ui/inspector/index';
import { DenseUnitsChannel, type DenseUnits } from '../protocol';
import type { HostileUnitView, MultiOwnView, OwnUnitView } from './inspector';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

const { unitsInspectorSubjects, resolveMultiOwnBlueprintActions } = await import('./inspector');

const db = loadContent();
const map = db.maps.list[0];
const ROBOT = db.units.byId('frontline_td:robot');
const RAIDER = db.units.byId('frontline_td:raider');
const DEPOT = db.structures.byId('frontline_td:supply_depot');
const TURRET = db.structures.byId('frontline_td:turret');
if (
  map === undefined ||
  ROBOT === undefined ||
  RAIDER === undefined ||
  DEPOT === undefined ||
  TURRET === undefined
) {
  throw new Error('required content missing');
}

const OBSERVER = 1;
const ENEMY = 2;
const isHostile = (observer: number, faction: number): boolean =>
  faction !== 0 && faction !== observer;

function makeSnapshot(
  channels: Snapshot['channels'] = {},
  layers: Snapshot['layers'] = {},
): Snapshot {
  return {
    tick: toTick(10),
    observer: toFactionId(OBSERVER),
    channels,
    events: [],
    layers,
    changedLayers: [],
  };
}

function def(kind: string) {
  const found = unitsInspectorSubjects.find((d) => d.kind === kind);
  if (found === undefined) throw new Error(`missing def ${kind}`);
  return found;
}

describe('units inspector subjects', () => {
  it('computes sorted per-kind breakdown for multi_own', () => {
    const units: DenseUnits = {
      handles: Float64Array.from([1, 2, 3]),
      x: Float32Array.from([5, 6, 7]),
      y: Float32Array.from([5, 6, 7]),
      kind: Uint16Array.from([ROBOT.index, ROBOT.index, RAIDER.index]),
      faction: Uint16Array.from([OBSERVER, OBSERVER, OBSERVER]),
      moving: Uint8Array.from([0, 1, 0]),
      hpBp: Uint16Array.from([10000, 10000, 10000]),
      energyBp: Uint16Array.from([10000, 8000, 0xffff]),
    };
    const structures: ConstructionStructures = {
      handles: Float64Array.from([10, 11, 12]),
      kind: Uint16Array.from([DEPOT.index, DEPOT.index, TURRET.index]),
      x: Uint16Array.from([1, 4, 8]),
      y: Uint16Array.from([1, 4, 8]),
      faction: Uint16Array.from([OBSERVER, OBSERVER, OBSERVER]),
      state: Uint8Array.from([STATE_OPERATIONAL, STATE_OPERATIONAL, STATE_OPERATIONAL]),
      progressBp: Uint16Array.from([10000, 10000, 10000]),
      hpBp: Uint16Array.from([10000, 10000, 10000]),
      paidCostBp: Uint32Array.from([10000, 10000, 10000]),
    };
    const view = def('multi_own').resolve({
      db,
      map,
      snapshot: makeSnapshot({
        [DenseUnitsChannel.id]: units,
        [StructuresChannel.id]: structures,
      }),
      isHostile,
      subject: { kind: 'multi_own', count: 5 },
      selected: new Set([1, 2, 3, 10, 11]),
      inspection: null,
    }) as MultiOwnView;
    expect(view).toEqual({
      kind: 'multi_own',
      count: 5,
      hasDormantBlueprint: false,
      hasWaitingBlueprint: false,
      blueprints: [],
      breakdown: [
        { category: 'structure', contentId: DEPOT.id, count: 2 },
        { category: 'unit', contentId: ROBOT.id, count: 2 },
        { category: 'unit', contentId: RAIDER.id, count: 1 },
      ],
    });
  });

  it('attaches inspection sections only for matching own_unit and never for hostile_unit', () => {
    const units: DenseUnits = {
      handles: Float64Array.from([1, 2]),
      x: Float32Array.from([5, 6]),
      y: Float32Array.from([5, 6]),
      kind: Uint16Array.from([ROBOT.index, RAIDER.index]),
      faction: Uint16Array.from([OBSERVER, ENEMY]),
      moving: Uint8Array.from([1, 0]),
      hpBp: Uint16Array.from([7500, 9000]),
      energyBp: Uint16Array.from([5000, 0xffff]),
    };
    const snap = makeSnapshot({ [DenseUnitsChannel.id]: units });
    const ownInspection: Inspection = {
      handle: packHandle(1, 0),
      modifiers: [{ stat: 'speed', source: 'energy_low', op: 'mult_bp', value: -7500 }],
      sections: {
        [COMBAT_INSPECTOR_ID]: { hp: 75000, max: 100000, readyIn: 0 },
        [LOGISTICS_INSPECTOR_ID]: {
          slots: [],
          bottleneck: 0,
          attachedNode: null,
          node: null,
        },
      },
    };
    // The shell hands resolvers the inspection already matched to the
    // subject handle; matchInspection() covers the stale-handle case.
    const ownView = def('own_unit').resolve({
      db,
      map,
      snapshot: snap,
      isHostile,
      subject: { kind: 'own_unit', handle: 1 },
      selected: new Set([1]),
      inspection: ownInspection,
    }) as OwnUnitView;
    expect(ownView).toMatchObject({
      kind: 'own_unit',
      handle: 1,
      contentId: ROBOT.id,
      moving: true,
      hpBp: 7500,
      energyBp: 5000,
      hasInspection: true,
      combat: { hp: 75000, max: 100000, readyIn: 0 },
      modifiers: [{ stat: 'speed', source: 'energy_low', op: 'mult_bp', value: -7500 }],
    });

    const noInspectionView = def('own_unit').resolve({
      db,
      map,
      snapshot: snap,
      isHostile,
      subject: { kind: 'own_unit', handle: 1 },
      selected: new Set([1]),
      inspection: null,
    }) as OwnUnitView;
    expect(noInspectionView).toMatchObject({
      kind: 'own_unit',
      handle: 1,
      hasInspection: false,
      combat: null,
      logistics: null,
      modifiers: [],
    });

    // Even with a matched inspection object handed in, hostile_unit
    // never exposes it.
    const hostileInspection: Inspection = {
      handle: packHandle(2, 0),
      modifiers: [{ stat: 'speed', source: 'secret', op: 'mult_bp', value: 1 }],
      sections: { [COMBAT_INSPECTOR_ID]: { hp: 90, max: 100 } },
    };
    const hostileView = def('hostile_unit').resolve({
      db,
      map,
      snapshot: snap,
      isHostile,
      subject: { kind: 'hostile_unit', handle: 2 },
      selected: new Set(),
      inspection: hostileInspection,
    }) as HostileUnitView;
    expect(hostileView).toEqual({
      kind: 'hostile_unit',
      handle: 2,
      contentId: RAIDER.id,
      faction: ENEMY,
      moving: false,
      hpBp: 9000,
      maxHp: RAIDER.hp,
      energyBp: null,
      unit: RAIDER,
    });
    expect('combat' in hostileView).toBe(false);
    expect('modifiers' in hostileView).toBe(false);
  });

  it('scales fallback and hostile unit maxHp via MaxHealth when combat inspection is absent', () => {
    const units: DenseUnits = {
      handles: Float64Array.from([1, 2]),
      x: Float32Array.from([5, 6]),
      y: Float32Array.from([5, 6]),
      kind: Uint16Array.from([ROBOT.index, RAIDER.index]),
      faction: Uint16Array.from([OBSERVER, ENEMY]),
      moving: Uint8Array.from([0, 0]),
      hpBp: Uint16Array.from([5000, 5000]),
      energyBp: Uint16Array.from([0xffff, 0xffff]),
    };
    const snap = makeSnapshot({
      [DenseUnitsChannel.id]: units,
      [FactionModifiersChannel.id]: {
        epoch: 1,
        byFaction: {
          [OBSERVER]: [
            {
              domain: 'test',
              stat: MaxHealth.id,
              op: 'rate_bp',
              value: 5000,
              source: 'test.robot_hp',
              tags: [ROBOT.id],
              visibility: 'faction',
            },
          ],
          [ENEMY]: [
            {
              domain: 'test',
              stat: MaxHealth.id,
              op: 'rate_bp',
              value: 10000,
              source: 'test.raider_hp',
              tags: [RAIDER.id],
              visibility: 'all',
            },
          ],
        },
      },
    });
    const ownView = def('own_unit').resolve({
      db,
      map,
      snapshot: snap,
      isHostile,
      subject: { kind: 'own_unit', handle: 1 },
      selected: new Set([1]),
      inspection: null,
    }) as OwnUnitView;
    const expectedOwnMax = Math.max(1, floorDiv(ROBOT.hp * 15000, 10000));
    expect(ownView.maxHp).toBe(expectedOwnMax);

    const OwnUnitViewComponent = def('own_unit').View as ComponentType<{
      readonly view: OwnUnitView;
      readonly ctx: unknown;
    }>;
    const dummyCtx = {
      db,
      actions: {
        canActivate: false,
        canDemolish: false,
        activate: () => undefined,
        demolish: () => undefined,
      },
    };
    const ownHtml = renderToStaticMarkup(<OwnUnitViewComponent view={ownView} ctx={dummyCtx} />);
    expect(ownHtml).toContain(`${Math.ceil(expectedOwnMax / 2)}/${expectedOwnMax}`);

    const hostileView = def('hostile_unit').resolve({
      db,
      map,
      snapshot: snap,
      isHostile,
      subject: { kind: 'hostile_unit', handle: 2 },
      selected: new Set(),
      inspection: null,
    }) as HostileUnitView;
    expect(hostileView.maxHp).toBe(RAIDER.hp * 2);
  });

  it('suppresses the dense energy fallback bar once logistics exposes the energy cargo slot', () => {
    const OwnUnitViewComponent = def('own_unit').View as ComponentType<{
      readonly view: OwnUnitView;
      readonly ctx: unknown;
    }>;
    const baseView: OwnUnitView = {
      kind: 'own_unit',
      handle: 1,
      contentId: ROBOT.id,
      faction: OBSERVER,
      moving: false,
      hpBp: 10000,
      maxHp: ROBOT.hp,
      energyBp: 9900,
      unit: ROBOT,
      combat: { hp: 50_000, max: 50_000, readyIn: 0 },
      logistics: null,
      modifiers: [],
      hasInspection: false,
    };
    const dummyCtx = {
      db,
      actions: {
        canActivate: false,
        canDemolish: false,
        activate: () => undefined,
        demolish: () => undefined,
      },
    };

    const fallbackHtml = renderToStaticMarkup(
      <OwnUnitViewComponent view={baseView} ctx={dummyCtx} />,
    );
    expect(fallbackHtml).toContain('inspector.energy_label');
    expect(fallbackHtml).toContain('99%');

    const withLogisticsView: OwnUnitView = {
      ...baseView,
      hasInspection: true,
      logistics: {
        slots: [
          {
            cargo: 'frontline_td:energy',
            capacity: 60_000,
            amount: 59_000,
            class: 'lifeline',
            export: false,
            site: false,
            fromReserve: false,
            unmet: 'not_covered',
          },
        ],
        bottleneck: 0,
        bottleneckAt: null,
        attachedNode: null,
        node: null,
      },
    };
    const logisticsHtml = renderToStaticMarkup(
      <OwnUnitViewComponent view={withLogisticsView} ctx={dummyCtx} />,
    );
    expect(logisticsHtml).toContain('cargo.energy');
    expect(logisticsHtml).toContain('59/60');
    expect(logisticsHtml).not.toContain('inspector.energy_label');
    expect(logisticsHtml).not.toContain('99%');
  });

  it('formats add, rate_bp, and mult_bp modifiers with beneficial vs detrimental tones, faction scope, and nonlinear curve summary', () => {
    const OwnUnitViewComponent = def('own_unit').View as ComponentType<{
      readonly view: OwnUnitView;
      readonly ctx: unknown;
    }>;
    const dummyCtx = {
      db,
      actions: {
        canActivate: false,
        canDemolish: false,
        activate: () => undefined,
        demolish: () => undefined,
      },
    };
    const unitView: OwnUnitView = {
      kind: 'own_unit',
      handle: 1,
      contentId: ROBOT.id,
      faction: OBSERVER,
      moving: false,
      hpBp: 10000,
      maxHp: ROBOT.hp,
      energyBp: null,
      unit: ROBOT,
      combat: { hp: 50_000, max: 50_000, readyIn: 0 },
      logistics: null,
      modifiers: [
        {
          stat: FireRate.id,
          source: 'frontline_td:tech.rapid_fire',
          op: 'rate_bp',
          value: 5000,
          scope: 'faction',
        },
        {
          stat: FireRate.id,
          source: 'frontline_td:logistics.power_out',
          op: 'mult_bp',
          value: -10000,
          scope: 'entity',
        },
        {
          stat: DamageTaken.id,
          source: 'frontline_td:tech.reactive_armor',
          op: 'rate_bp',
          value: -10000,
          scope: 'faction',
        },
        {
          stat: 'frontline_td:combat.attack_damage',
          source: 'frontline_td:tech.heavy_shells',
          op: 'add',
          value: 1500,
          scope: 'faction',
        },
      ],
      hasInspection: true,
    };

    const html = renderToStaticMarkup(<OwnUnitViewComponent view={unitView} ctx={dummyCtx} />);

    // Stat group labels & faction scope indicator
    expect(html).toContain('stat.combat.fire_rate');
    expect(html).toContain('stat.combat.damage_taken');
    expect(html).toContain('stat.combat.attack_damage');
    expect(html).toContain('mod_scope.faction');

    // Op formatting: rate_bp (+50%, -100%), mult_bp (×0%), add on milli stat (+1500 -> +1.5)
    expect(html).toContain('+50%');
    expect(html).toContain('×0%');
    expect(html).toContain('-100%');
    expect(html).toContain('+1.5');

    // Nonlinear hyperbolic curve badge & effective multiplier on DamageTaken (-10000 bp -> ×50%)
    expect(html).toContain('mod_curve.hyperbolic');
    expect(html).toContain('×50%');

    // Tone classes: tagOk for beneficial (+50% fire_rate, -100% damage_taken, +1.5 attack_damage),
    // tagWarn for detrimental (×0% power_out)
    expect(html).toMatch(/class="[^"]*tagOk[^"]*"[^>]*>[^<]*\+50%/);
    expect(html).toMatch(/class="[^"]*tagWarn[^"]*"[^>]*>[^<]*×0%/);
    expect(html).toMatch(/class="[^"]*tagOk[^"]*"[^>]*>[^<]*-100%/);
    expect(html).toMatch(/class="[^"]*tagOk[^"]*"[^>]*>[^<]*×50%/);
    expect(html).toMatch(/class="[^"]*tagOk[^"]*"[^>]*>[^<]*\+1\.5/);

    // Positive damage_taken (lowerIsBetter=true) must be classified detrimental (tagWarn),
    // dotless source ids strip pack prefix for mod.* i18n keys, and fractional rate_bp formats with 1 decimal.
    const inverseBadHtml = renderToStaticMarkup(
      <ModifiersSection
        modifiers={[
          {
            stat: DamageTaken.id,
            source: 'frontline_td:tech.fragile',
            op: 'rate_bp',
            value: 10000,
            scope: 'faction',
          },
          {
            stat: FireRate.id,
            source: 'frontline_td:overclock',
            op: 'rate_bp',
            value: 1250,
          },
        ]}
      />,
    );
    expect(inverseBadHtml).toContain('×200%');
    expect(inverseBadHtml).toContain('mod.overclock +12.5%');
    expect(inverseBadHtml).not.toContain('frontline_td:overclock');
    expect(inverseBadHtml).toMatch(/class="[^"]*tagWarn[^"]*"[^>]*>[^<]*×200%/);
    expect(inverseBadHtml).toMatch(/class="[^"]*tagOk[^"]*"[^>]*>[^<]*\+12\.5%/);
  });

  it('multi_own reflects queued pause-plan activates, deactivates, and cancels while paused', () => {
    const multiDef = def('multi_own');
    const MultiOwnViewComp = multiDef.View as ComponentType<{
      readonly view: MultiOwnView;
      readonly ctx: unknown;
    }>;
    const structures: ConstructionStructures = {
      handles: Float64Array.from([10, 11]),
      kind: Uint16Array.from([TURRET.index, DEPOT.index]),
      x: Uint16Array.from([2, 6]),
      y: Uint16Array.from([2, 6]),
      faction: Uint16Array.from([OBSERVER, OBSERVER]),
      state: Uint8Array.from([STATE_BLUEPRINT, STATE_WAITING]),
      progressBp: Uint16Array.from([0, 0]),
      hpBp: Uint16Array.from([10000, 10000]),
      paidCostBp: Uint32Array.from([10000, 10000]),
    };
    const snap = makeSnapshot({ [StructuresChannel.id]: structures });
    const view = multiDef.resolve({
      db,
      map,
      snapshot: snap,
      subject: { kind: 'multi_own', count: 2 },
      selected: new Set([10, 11]),
      inspection: null,
      isHostile,
    }) as MultiOwnView | null;
    expect(view).not.toBeNull();
    if (view === null) {
      return;
    }

    const dummyCtx = {
      db,
      actions: {
        isPinned: true,
        canActivate: true,
        canDemolish: true,
        hasConfirm: false,
        onActivate: () => undefined,
        onDeactivate: () => undefined,
        onDemolish: () => undefined,
        onConfirmDemolish: () => undefined,
      },
    };

    // Unpaused uses raw snapshot flags and renders both activate and deactivate buttons.
    expect(
      resolveMultiOwnBlueprintActions(view, {
        paused: false,
        cancels: [11],
        activates: [10],
        deactivates: [],
      }),
    ).toEqual({ showActivate: true, showDeactivate: true });
    const rawHtml = renderToStaticMarkup(<MultiOwnViewComp view={view} ctx={dummyCtx} />);
    expect(rawHtml).toContain('inspector.activate_action');
    expect(rawHtml).toContain('inspector.deactivate_action');

    // Paused with activate queued on dormant 10 and cancel queued on waiting 11: only deactivate applies.
    expect(
      resolveMultiOwnBlueprintActions(view, {
        paused: true,
        cancels: [11],
        activates: [10],
        deactivates: [],
      }),
    ).toEqual({ showActivate: false, showDeactivate: true });

    // Paused with deactivate queued on waiting 11 and cancel queued on dormant 10: only activate applies.
    expect(
      resolveMultiOwnBlueprintActions(view, {
        paused: true,
        cancels: [10],
        activates: [],
        deactivates: [11],
      }),
    ).toEqual({ showActivate: true, showDeactivate: false });
  });
});
