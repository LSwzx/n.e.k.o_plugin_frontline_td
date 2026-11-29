// Construction inspector subject tests (ADR 0062 step 3): re-homed
// from client/inspect-subject.test.ts — own/hostile structure typed
// sections, salvage and road segment resolution.
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  FactionModifiersChannel,
  MILLI,
  floorDiv,
  packHandle,
  toFactionId,
  toTick,
  type Inspection,
  type Snapshot,
} from '../../../core/index';
import { loadContent } from '../../../content/index';
import { MaxHealth } from '../../combat/protocol';
import { PRODUCTION_INSPECTOR_ID } from '../../production/protocol';
import {
  CONSTRUCTION_INSPECTOR_ID,
  ROAD_SEGMENT_TAGS,
  RoadWorksChannel,
  SalvageChannel,
  STATE_OPERATIONAL,
  STATE_SITE,
  STATE_WAITING,
  StructuresChannel,
  type ConstructionSalvage,
  type ConstructionStructures,
  type RoadWorks,
} from '../protocol';
import {
  constructionInspectorSubjects,
  type HostileStructureView,
  type OwnStructureView,
  type RoadSegmentView,
  type SalvageView,
} from './inspector';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

const db = loadContent();
const map = db.maps.list[0];
const DEPOT = db.structures.byId('frontline_td:supply_depot');
const TURRET = db.structures.byId('frontline_td:turret');
if (map === undefined || DEPOT === undefined || TURRET === undefined) {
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
  const found = constructionInspectorSubjects.find((d) => d.kind === kind);
  if (found === undefined) throw new Error(`missing def ${kind}`);
  return found;
}

describe('construction inspector subjects', () => {
  it('resolves own_structure with typed sections and hostile_structure without inspection', () => {
    const structures: ConstructionStructures = {
      handles: Float64Array.from([100, 101]),
      kind: Uint16Array.from([DEPOT.index, TURRET.index]),
      x: Uint16Array.from([10, 20]),
      y: Uint16Array.from([10, 20]),
      faction: Uint16Array.from([OBSERVER, ENEMY]),
      state: Uint8Array.from([STATE_SITE, STATE_OPERATIONAL]),
      progressBp: Uint16Array.from([4000, 10000]),
      hpBp: Uint16Array.from([10000, 8000]),
      paidCostBp: Uint32Array.from([10000, 10000]),
    };
    const snap = makeSnapshot({ [StructuresChannel.id]: structures });
    const insp: Inspection = {
      handle: packHandle(100, 0),
      modifiers: [],
      sections: {
        [CONSTRUCTION_INSPECTOR_ID]: {
          state: 'site',
          kind: DEPOT.id,
          x: 10,
          y: 10,
          progress: 40,
          total: 100,
          progressBp: 4000,
        },
        [PRODUCTION_INSPECTOR_ID]: {
          state: 'ready',
          progress: 0,
          total: 20,
          missing: [],
          full: [],
        },
      },
    };
    const ownStruct = def('own_structure').resolve({
      db,
      map,
      snapshot: snap,
      isHostile,
      subject: { kind: 'own_structure', handle: 100 },
      selected: new Set([100]),
      inspection: insp,
    }) as OwnStructureView;
    expect(ownStruct).toMatchObject({
      kind: 'own_structure',
      handle: 100,
      contentId: DEPOT.id,
      stateName: 'site',
      progressBp: 4000,
      hasInspection: true,
      construction: { state: 'site', progressBp: 4000 },
      production: { state: 'ready', total: 20 },
    });

    const hostileStruct = def('hostile_structure').resolve({
      db,
      map,
      snapshot: snap,
      isHostile,
      subject: { kind: 'hostile_structure', handle: 101 },
      selected: new Set(),
      inspection: { handle: packHandle(101, 0), modifiers: [], sections: {} },
    }) as HostileStructureView;
    expect(hostileStruct).toEqual({
      kind: 'hostile_structure',
      handle: 101,
      contentId: TURRET.id,
      faction: ENEMY,
      x: 20,
      y: 20,
      stateName: 'operational',
      progressBp: 10000,
      hpBp: 8000,
      maxHp: TURRET.hp ?? 0,
      structure: TURRET,
    });
  });

  it('resolves salvage and road segments', () => {
    const salvage: ConstructionSalvage = {
      handles: Float64Array.from([400]),
      x: Float32Array.from([12.5]),
      y: Float32Array.from([14.5]),
    };
    const roadWorks: RoadWorks = {
      segments: {
        handles: Float64Array.from([500]),
        x: Float32Array.from([22.5]),
        y: Float32Array.from([24.5]),
        progressBp: Uint16Array.from([7500]),
        hpBp: Uint16Array.from([9000]),
      },
      projects: {
        offsets: Uint32Array.from([0]),
        cells: Uint32Array.from([]),
        built: Uint16Array.from([]),
        level: Uint8Array.from([]),
      },
    };
    const snap = makeSnapshot({
      [SalvageChannel.id]: salvage,
      [RoadWorksChannel.id]: roadWorks,
    });

    expect(
      def('salvage').resolve({
        db,
        map,
        snapshot: snap,
        isHostile,
        subject: { kind: 'salvage', handle: 400 },
        selected: new Set(),
        inspection: null,
      }) as SalvageView,
    ).toEqual({
      kind: 'salvage',
      handle: 400,
      x: 12.5,
      y: 14.5,
      construction: null,
      logistics: null,
      hasInspection: false,
    });

    const baseSegmentHp =
      db.logistics.roadLevels.find((l) => l.segmentHp !== undefined)?.segmentHp ?? 0;
    expect(
      def('road_segment').resolve({
        db,
        map,
        snapshot: snap,
        isHostile,
        subject: { kind: 'road_segment', handle: 500 },
        selected: new Set(),
        inspection: null,
      }) as RoadSegmentView,
    ).toEqual({
      kind: 'road_segment',
      handle: 500,
      x: 22.5,
      y: 24.5,
      progressBp: 7500,
      hpBp: 9000,
      maxHp: baseSegmentHp,
      construction: null,
      logistics: null,
      combat: null,
      modifiers: [],
      hasInspection: false,
    });
  });

  it('scales fallback/hostile maxHp via MaxHealth, renders road modifiers, and formats waiting === locked', () => {
    const structures: ConstructionStructures = {
      handles: Float64Array.from([100, 101]),
      kind: Uint16Array.from([DEPOT.index, TURRET.index]),
      x: Uint16Array.from([10, 20]),
      y: Uint16Array.from([10, 20]),
      faction: Uint16Array.from([OBSERVER, ENEMY]),
      state: Uint8Array.from([STATE_WAITING, STATE_OPERATIONAL]),
      progressBp: Uint16Array.from([0, 10000]),
      hpBp: Uint16Array.from([10000, 5000]),
      paidCostBp: Uint32Array.from([10000, 10000]),
    };
    const roadWorks: RoadWorks = {
      segments: {
        handles: Float64Array.from([500]),
        x: Float32Array.from([22.5]),
        y: Float32Array.from([24.5]),
        progressBp: Uint16Array.from([5000]),
        hpBp: Uint16Array.from([5000]),
      },
      projects: {
        offsets: Uint32Array.from([0]),
        cells: Uint32Array.from([]),
        built: Uint16Array.from([]),
        level: Uint8Array.from([]),
      },
    };
    const snap = makeSnapshot({
      [StructuresChannel.id]: structures,
      [RoadWorksChannel.id]: roadWorks,
      [FactionModifiersChannel.id]: {
        epoch: 1,
        byFaction: {
          [OBSERVER]: [
            {
              domain: 'test',
              stat: MaxHealth.id,
              op: 'rate_bp',
              value: 5000,
              source: 'test.hp_boost',
              tags: [ROAD_SEGMENT_TAGS[0]],
              visibility: 'faction',
            },
            {
              domain: 'test',
              stat: MaxHealth.id,
              op: 'rate_bp',
              value: 10000,
              source: 'test.depot_hp',
              tags: [DEPOT.id],
              visibility: 'faction',
            },
          ],
          [ENEMY]: [
            {
              domain: 'test',
              stat: MaxHealth.id,
              op: 'rate_bp',
              value: 10000,
              source: 'test.enemy_hp',
              tags: [TURRET.id],
              visibility: 'all',
            },
          ],
        },
      },
    });

    const lockedBpView = def('own_structure').resolve({
      db,
      map,
      snapshot: snap,
      isHostile,
      subject: { kind: 'own_structure', handle: 100 },
      selected: new Set([100]),
      inspection: {
        handle: packHandle(100, 0),
        modifiers: [],
        sections: {
          [CONSTRUCTION_INSPECTOR_ID]: {
            state: 'waiting',
            kind: DEPOT.id,
            x: 10,
            y: 10,
            progress: 0,
            total: 0,
            progressBp: 0,
            waiting: 'locked',
          },
        },
      },
    }) as OwnStructureView;
    expect(lockedBpView.maxHp).toBe(Math.max(1, floorDiv((DEPOT.hp ?? 0) * 20000, 10000)));

    const dummyCtx = {
      db,
      actions: {
        isPinned: false,
        canActivate: false,
        canDemolish: false,
        hasConfirm: false,
        onActivate: () => undefined,
        onDemolish: () => undefined,
        onConfirmDemolish: () => undefined,
      },
    };
    const OwnStructViewComp = def('own_structure').View as ComponentType<{
      readonly view: OwnStructureView;
      readonly ctx: typeof dummyCtx;
    }>;
    const ownHtml = renderToStaticMarkup(
      createElement(OwnStructViewComp, { view: lockedBpView, ctx: dummyCtx }),
    );
    expect(ownHtml).toContain('inspector.waiting_locked');
    expect(ownHtml).not.toContain('reason.locked');
    expect(ownHtml).toContain(`${lockedBpView.maxHp}/${lockedBpView.maxHp}`);

    const hostileView = def('hostile_structure').resolve({
      db,
      map,
      snapshot: snap,
      isHostile,
      subject: { kind: 'hostile_structure', handle: 101 },
      selected: new Set(),
      inspection: null,
    }) as HostileStructureView;
    expect(hostileView.maxHp).toBe((TURRET.hp ?? 0) * 2);

    const baseSegmentHp =
      db.logistics.roadLevels.find((l) => l.segmentHp !== undefined)?.segmentHp ?? 0;
    const roadView = def('road_segment').resolve({
      db,
      map,
      snapshot: snap,
      isHostile,
      subject: { kind: 'road_segment', handle: 500 },
      selected: new Set(),
      inspection: {
        handle: packHandle(500, 0),
        modifiers: [
          {
            stat: MaxHealth.id,
            source: 'frontline_td:tech.reinforced_roads',
            op: 'rate_bp',
            value: 5000,
            scope: 'faction',
          },
        ],
        sections: {},
      },
    }) as RoadSegmentView;
    expect(roadView.maxHp).toBe(
      Math.max(1, floorDiv(baseSegmentHp * 15000 * MILLI, 10000 * MILLI)),
    );

    const RoadViewComp = def('road_segment').View as ComponentType<{
      readonly view: RoadSegmentView;
      readonly ctx: typeof dummyCtx;
    }>;
    const roadHtml = renderToStaticMarkup(
      createElement(RoadViewComp, { view: roadView, ctx: dummyCtx }),
    );
    expect(roadHtml).toContain('mod.reinforced_roads');
    expect(roadHtml).toContain('+50%');
    expect(roadHtml).toContain(`${Math.ceil(roadView.maxHp / 2)}/${roadView.maxHp}`);
  });
});
