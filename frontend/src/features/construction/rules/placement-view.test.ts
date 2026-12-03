// Snapshot-backed placement adapter (M3 D): the preview reads terrain
// layers, the blocked overlay, own blueprints, the service layer and
// completed nodes from the latest snapshot.
import { describe, expect, it } from 'vitest';
import { toFactionId, toTick, type Snapshot } from '../../../core/index';
import { loadContent } from '../../../content/index';
import { proto01 } from '../../../content/frontline_td/maps/proto_01';
import {
  StructuresChannel,
  STATE_BLUEPRINT,
  STATE_DEMOLISHING,
  STATE_OPERATIONAL,
  STATE_RUIN,
  STATE_SITE,
  type ConstructionStructures,
} from '../protocol';
import { checkFootprint, checkRange } from './index';
import { SERVICE_LAYER_ID } from '../../logistics/protocol';
import {
  VISION_STATE_LAYER_ID,
  VisionMemoryChannel,
  type VisionMemory,
} from '../../vision/protocol';
import {
  TERRAIN_BLOCKED_LAYER_ID,
  TERRAIN_HEIGHT_LAYER_ID,
  TERRAIN_SURFACE_LAYER_ID,
} from '../../terrain/protocol';
import { DenseUnitsChannel, type DenseUnits } from '../../units/protocol';
import {
  evaluateFootprintCells,
  evaluatePlacement,
  hasUnitsInFootprint,
  makePlacementView,
} from './placement-view';

const db = loadContent();
const mapOrUndef = db.maps.byId(proto01.id);
if (mapOrUndef === undefined) {
  throw new Error('proto_01 missing');
}
const map = mapOrUndef;
const W = map.grid.width;
const H = map.grid.height;
const OBSERVER = 1;

function snapshotWith(overrides: {
  channels?: Snapshot['channels'];
  layers?: Snapshot['layers'];
}): Snapshot {
  return {
    tick: toTick(0),
    observer: toFactionId(OBSERVER),
    channels: overrides.channels ?? {},
    events: [],
    layers: {
      [TERRAIN_HEIGHT_LAYER_ID]: map.grid.heights,
      [TERRAIN_SURFACE_LAYER_ID]: map.grid.surfaces,
      ...overrides.layers,
    },
    changedLayers: [],
  };
}

function structures(rows: {
  kind: number[];
  x: number[];
  y: number[];
  faction: number[];
  state: number[];
}): ConstructionStructures {
  const n = rows.kind.length;
  return {
    handles: Float64Array.from({ length: n }, (_, i) => i + 1),
    kind: Uint16Array.from(rows.kind),
    x: Uint16Array.from(rows.x),
    y: Uint16Array.from(rows.y),
    faction: Uint16Array.from(rows.faction),
    state: Uint8Array.from(rows.state),
    progressBp: new Uint16Array(n),
    hpBp: new Uint16Array(n),
    paidCostBp: new Uint32Array(n).fill(10000),
  };
}

const DEPOT = db.structures.byId('frontline_td:supply_depot');
const BASE = db.structures.byId('frontline_td:main_base');
const MINER = db.structures.byId('frontline_td:miner');
if (DEPOT === undefined || BASE === undefined || MINER === undefined) {
  throw new Error('structures missing');
}
const depotRule = {
  w: DEPOT.footprint.w,
  h: DEPOT.footprint.h,
  node: false,
  connect: 0,
  requiresDeposit: DEPOT.requiresDeposit ?? -1,
};

describe('makePlacementView', () => {
  it('passes a flat uncovered footprint: footprint ok, range not_covered', () => {
    const view = makePlacementView(db, map, snapshotWith({}), OBSERVER);
    expect(checkFootprint(depotRule, 20, 40, view)).toBe('ok');
    expect(checkRange(depotRule, 20, 40, view)).toBe('not_covered');
  });

  it('blocked overlay cells report occupied', () => {
    const blocked = new Uint8Array(W * H);
    blocked[40 * W + 20] = 1;
    const view = makePlacementView(
      db,
      map,
      snapshotWith({ layers: { [TERRAIN_BLOCKED_LAYER_ID]: blocked } }),
      OBSERVER,
    );
    expect(checkFootprint({ ...depotRule, w: 1, h: 1 }, 20, 40, view)).toBe('occupied');
  });

  it('own blueprints reserve their footprint', () => {
    const channel = structures({
      kind: [DEPOT.index],
      x: [20],
      y: [40],
      faction: [OBSERVER],
      state: [STATE_BLUEPRINT],
    });
    const view = makePlacementView(
      db,
      map,
      snapshotWith({ channels: { [StructuresChannel.id]: channel } }),
      OBSERVER,
    );
    expect(view.reservedByOwn(21, 41)).toBe(true);
    expect(view.reservedByOwn(19, 40)).toBe(false);
    // An enemy blueprint reserves nothing for us.
    const enemy = makePlacementView(db, map, snapshotWith({}), OBSERVER);
    expect(enemy.reservedByOwn(21, 41)).toBe(false);
  });

  it('service layer cells report covered', () => {
    const service = new Uint8Array(W * H);
    service[40 * W + 20] = 1;
    const view = makePlacementView(
      db,
      map,
      snapshotWith({ layers: { [`${SERVICE_LAYER_ID}#${OBSERVER}`]: service } }),
      OBSERVER,
    );
    expect(view.covered(20, 40)).toBe(true);
    expect(view.covered(21, 40)).toBe(false);
    expect(checkRange({ ...depotRule, w: 1, h: 1 }, 20, 40, view)).toBe('ok');
  });

  it('ore-field cells carry the ore deposit', () => {
    const view = makePlacementView(db, map, snapshotWith({}), OBSERVER);
    const ore = db.cargos.byId('frontline_td:ore')?.index ?? -1;
    // proto_01 plateau ore field sits at x 6..8, y 46..48.
    expect(view.depositAt(7, 47)).toBe(ore);
    expect(view.depositAt(0, 0)).toBe(-1);
  });

  it('connects when a completed own node is inside the link bound', () => {
    const channel = structures({
      kind: [BASE.index],
      x: [10],
      y: [52],
      faction: [OBSERVER],
      state: [STATE_OPERATIONAL],
    });
    const view = makePlacementView(
      db,
      map,
      snapshotWith({ channels: { [StructuresChannel.id]: channel } }),
      OBSERVER,
    );
    const station = db.structures.byId('frontline_td:station');
    if (station?.node === undefined) {
      throw new Error('station has no node');
    }
    const rule = {
      w: station.footprint.w,
      h: station.footprint.h,
      node: true,
      connect: station.node.connect,
      requiresDeposit: -1,
    };
    // Right next to the base connects; far away does not.
    expect(view.connects(rule, 15, 52)).toBe(true);
    expect(view.connects(rule, 80, 10)).toBe(false);
  });
});

describe('hostile exclusion zones (M5)', () => {
  const OUTPOST = db.structures.byId('frontline_td:outpost');
  if (OUTPOST === undefined) {
    throw new Error('outpost missing');
  }
  // Hostile operational outpost at (20,40): centre (21.5,41.5), r 12.
  const channel = structures({
    kind: [OUTPOST.index],
    x: [20],
    y: [40],
    faction: [2],
    state: [STATE_OPERATIONAL],
  });
  const snap = snapshotWith({ channels: { [StructuresChannel.id]: channel } });

  it('denies range checks inside the radius, before coverage', () => {
    const view = makePlacementView(db, map, snap, OBSERVER);
    // Depot 2x2 at (19,38): centre cell (20,39) is ~2.9 from (21.5,41.5).
    expect(view.excluded(20, 39)).toBe(true);
    expect(checkRange(depotRule, 19, 38, view)).toBe('hostile_zone');
  });

  it('does not exclude outside the radius', () => {
    const view = makePlacementView(db, map, snap, OBSERVER);
    expect(view.excluded(41, 41)).toBe(false);
    expect(checkRange(depotRule, 40, 40, view)).toBe('not_covered');
  });

  it('own outposts and ruins never exclude', () => {
    const own = structures({
      kind: [OUTPOST.index, OUTPOST.index],
      x: [20, 30],
      y: [40, 40],
      faction: [OBSERVER, 2],
      state: [STATE_OPERATIONAL, STATE_RUIN],
    });
    const view = makePlacementView(
      db,
      map,
      snapshotWith({ channels: { [StructuresChannel.id]: own } }),
      OBSERVER,
    );
    expect(view.excluded(21, 41)).toBe(false);
    expect(view.excluded(31, 41)).toBe(false);
  });

  it('remembered hostile outposts in fog still exclude', () => {
    const memory: VisionMemory = {
      handles: Float64Array.from([7]),
      kind: Uint16Array.from([OUTPOST.index]),
      x: Uint16Array.from([20]),
      y: Uint16Array.from([40]),
      faction: Uint16Array.from([2]),
      state: Uint8Array.from([STATE_OPERATIONAL]),
    };
    const view = makePlacementView(
      db,
      map,
      snapshotWith({ channels: { [VisionMemoryChannel.id]: memory } }),
      OBSERVER,
    );
    expect(view.excluded(21, 41)).toBe(true);
    // A remembered ruin or own structure does not exclude.
    const dead: VisionMemory = {
      ...memory,
      faction: Uint16Array.from([2]),
      state: Uint8Array.from([STATE_RUIN]),
    };
    const clear = makePlacementView(
      db,
      map,
      snapshotWith({ channels: { [VisionMemoryChannel.id]: dead } }),
      OBSERVER,
    );
    expect(clear.excluded(21, 41)).toBe(false);
  });
});

describe('hasUnitsInFootprint & evaluateFootprintCells', () => {
  it('detects units inside a footprint rect cleanly', () => {
    const units: DenseUnits = {
      handles: Float64Array.from([1]),
      x: Float32Array.from([21.2]),
      y: Float32Array.from([41.8]),
      kind: Uint16Array.from([0]),
      faction: Uint16Array.from([OBSERVER]),
      moving: Uint8Array.from([0]),
      hpBp: Uint16Array.from([10000]),
      energyBp: Uint16Array.from([10000]),
    };
    const snap = snapshotWith({ channels: { [DenseUnitsChannel.id]: units } });
    expect(hasUnitsInFootprint(snap, 20, 40, 2, 2)).toBe(true);
    expect(hasUnitsInFootprint(snap, 20, 40, 1, 1)).toBe(false);
    expect(hasUnitsInFootprint(null, 20, 40, 2, 2)).toBe(false);
  });

  it('marks only blocked or unit-occupied cells invalid while preserving valid sibling cells', () => {
    const blocked = new Uint8Array(W * H);
    blocked[40 * W + 21] = 1; // cell (1, 0) in 2x2 at (20, 40)
    const units: DenseUnits = {
      handles: Float64Array.from([1]),
      x: Float32Array.from([20.5]),
      y: Float32Array.from([41.5]), // cell (0, 1)
      kind: Uint16Array.from([0]),
      faction: Uint16Array.from([OBSERVER]),
      moving: Uint8Array.from([0]),
      hpBp: Uint16Array.from([10000]),
      energyBp: Uint16Array.from([10000]),
    };
    const snap = snapshotWith({
      layers: { [TERRAIN_BLOCKED_LAYER_ID]: blocked },
      channels: { [DenseUnitsChannel.id]: units },
    });
    const view = makePlacementView(db, map, snap, OBSERVER);
    const out = new Uint8Array(4);

    // Direct mode: cell (1,0) blocked (0) and cell (0,1) unit-occupied (2) -> [1, 0, 2, 1].
    const n1 = evaluateFootprintCells(
      depotRule,
      20,
      40,
      view,
      snap,
      { blueprint: false, unlocked: true, rangeOk: true },
      out,
    );
    expect(n1).toBe(4);
    expect([...out]).toEqual([1, 0, 2, 1]);

    // Blueprint mode ignores units_in_way -> [1, 0, 1, 1].
    evaluateFootprintCells(
      depotRule,
      20,
      40,
      view,
      snap,
      { blueprint: true, unlocked: true, rangeOk: false },
      out,
    );
    expect([...out]).toEqual([1, 0, 1, 1]);

    // Range failure or lock condemns all cells.
    evaluateFootprintCells(
      depotRule,
      20,
      40,
      view,
      snap,
      { blueprint: false, unlocked: true, rangeOk: false },
      out,
    );
    expect([...out]).toEqual([0, 0, 0, 0]);
  });

  it('prevents fog-of-war probing via TERRAIN_BLOCKED_LAYER_ID and rejects unexplored before deposit', () => {
    const blocked = new Uint8Array(W * H);
    blocked[40 * W + 20] = 1; // Unseen enemy structure on raw blocked overlay
    const vision = new Uint8Array(W * H);
    // Mark (20,40) explored fog (=1), leave (7,47) ore deposit unexplored (=0).
    vision[40 * W + 20] = 1;
    vision[40 * W + 21] = 1;
    vision[41 * W + 20] = 1;
    vision[41 * W + 21] = 1;

    const fogView = makePlacementView(
      db,
      map,
      snapshotWith({
        layers: {
          [TERRAIN_BLOCKED_LAYER_ID]: blocked,
          [`${VISION_STATE_LAYER_ID}#${OBSERVER}`]: vision,
        },
      }),
      OBSERVER,
    );

    // Black fog on ore deposit returns 'unexplored' without leaking deposit existence.
    const minerRule = {
      w: MINER.footprint.w,
      h: MINER.footprint.h,
      node: false,
      connect: 0,
      requiresDeposit: MINER.requiresDeposit ?? -1,
    };
    expect(checkFootprint(minerRule, 6, 46, fogView)).toBe('unexplored');

    // Explored fog ignores raw unfiltered blocked layer unless known in VisionMemoryChannel.
    expect(checkFootprint(depotRule, 20, 40, fogView)).toBe('ok');
    // Direct build in explored fog requires active vision.
    expect(checkRange(depotRule, 20, 40, fogView)).toBe('no_vision');
  });

  it('allows blueprint placement over own STATE_DEMOLISHING structures', () => {
    const demolishing = structures({
      kind: [DEPOT.index],
      x: [20],
      y: [40],
      faction: [OBSERVER],
      state: [STATE_DEMOLISHING],
    });
    const vision = new Uint8Array(W * H).fill(2);
    const snap = snapshotWith({
      channels: { [StructuresChannel.id]: demolishing },
      layers: { [`${VISION_STATE_LAYER_ID}#${OBSERVER}`]: vision },
    });
    const bpView = makePlacementView(db, map, snap, OBSERVER, undefined, undefined, {
      blueprint: true,
    });
    const directView = makePlacementView(db, map, snap, OBSERVER, undefined, undefined, {
      blueprint: false,
    });
    expect(checkFootprint(depotRule, 20, 40, bpView)).toBe('ok');
    expect(checkFootprint(depotRule, 20, 40, directView)).toBe('occupied');
  });

  it('exempts freed pre-completion handles both with and without vision layer and hides unexplored anchor elevation', () => {
    const siteChannel = structures({
      kind: [DEPOT.index],
      x: [20],
      y: [40],
      faction: [OBSERVER],
      state: [STATE_SITE],
    });
    const handle = siteChannel.handles[0] ?? 0;
    const blocked = new Uint8Array(W * H);
    for (let dy = 0; dy < DEPOT.footprint.h; dy++) {
      for (let dx = 0; dx < DEPOT.footprint.w; dx++) {
        blocked[(40 + dy) * W + (20 + dx)] = 1;
      }
    }
    const noVisionView = makePlacementView(
      db,
      map,
      snapshotWith({
        channels: { [StructuresChannel.id]: siteChannel },
        layers: { [TERRAIN_BLOCKED_LAYER_ID]: blocked },
      }),
      OBSERVER,
      undefined,
      undefined,
      { freedHandles: new Set([handle]) },
    );
    expect(checkFootprint(depotRule, 20, 40, noVisionView)).toBe('ok');

    // Black-fog elevation leak guard: when cell (0,0) of a 2x2 is unexplored (vision=0)
    // and (1,1) is explored (vision=1) at a DIFFERENT height, evaluateFootprintCells does
    // not use the unexplored cell's height as anchorH.
    const heights = new Uint8Array(W * H);
    heights[41 * W + 21] = 2; // explored (21,41) has height 2 vs (20,40) height 0
    const vision = new Uint8Array(W * H);
    vision[41 * W + 21] = 1; // only (21,41) explored
    const fogBorderView = makePlacementView(
      db,
      map,
      snapshotWith({
        layers: {
          [TERRAIN_HEIGHT_LAYER_ID]: heights,
          [`${VISION_STATE_LAYER_ID}#${OBSERVER}`]: vision,
        },
      }),
      OBSERVER,
    );
    const out = new Uint8Array(4);
    evaluateFootprintCells(
      depotRule,
      20,
      40,
      fogBorderView,
      null,
      { blueprint: true, unlocked: true, rangeOk: true },
      out,
    );
    expect([...out]).toEqual([0, 0, 0, 1]);
  });

  it('treats freedHandles operational buildings as demolishingOwn when allowOwnDemolishing is true', () => {
    const opChannel = structures({
      kind: [DEPOT.index],
      x: [20],
      y: [40],
      faction: [OBSERVER],
      state: [STATE_OPERATIONAL],
    });
    const handle = opChannel.handles[0] ?? 0;
    const vision = new Uint8Array(W * H).fill(2);
    const blocked = new Uint8Array(W * H);
    for (let dy = 0; dy < DEPOT.footprint.h; dy++) {
      for (let dx = 0; dx < DEPOT.footprint.w; dx++) {
        blocked[(40 + dy) * W + (20 + dx)] = 1;
      }
    }
    const snap = snapshotWith({
      channels: { [StructuresChannel.id]: opChannel },
      layers: {
        [TERRAIN_BLOCKED_LAYER_ID]: blocked,
        [`${VISION_STATE_LAYER_ID}#${OBSERVER}`]: vision,
      },
    });
    const bpView = makePlacementView(db, map, snap, OBSERVER, undefined, undefined, {
      blueprint: true,
      freedHandles: new Set([handle]),
    });
    const directView = makePlacementView(db, map, snap, OBSERVER, undefined, undefined, {
      blueprint: false,
      freedHandles: new Set([handle]),
    });
    expect(checkFootprint(depotRule, 20, 40, bpView)).toBe('ok');
    expect(checkFootprint(depotRule, 20, 40, directView)).toBe('occupied');
  });
});

describe('evaluatePlacement', () => {
  it('enforces footprint precedence over range and switches units_in_way by blueprint mode', () => {
    const baseChannel = structures({
      kind: [BASE.index],
      x: [10],
      y: [52],
      faction: [OBSERVER],
      state: [STATE_OPERATIONAL],
    });
    const service = new Uint8Array(W * H);
    service[52 * W + 18] = 1;
    service[52 * W + 19] = 1;
    service[53 * W + 18] = 1;
    service[53 * W + 19] = 1;
    const units: DenseUnits = {
      handles: Float64Array.from([99]),
      x: Float32Array.from([18.5]),
      y: Float32Array.from([52.5]),
      kind: Uint16Array.from([0]),
      faction: Uint16Array.from([OBSERVER]),
      moving: Uint8Array.from([0]),
      hpBp: Uint16Array.from([10000]),
      energyBp: Uint16Array.from([10000]),
    };
    const snap = snapshotWith({
      channels: {
        [StructuresChannel.id]: baseChannel,
        [DenseUnitsChannel.id]: units,
      },
      layers: { [`${SERVICE_LAYER_ID}#${OBSERVER}`]: service },
    });
    const directRes = evaluatePlacement({
      db,
      map,
      snapshot: snap,
      observer: OBSERVER,
      kind: DEPOT,
      x: 18,
      y: 52,
      blueprint: false,
    });
    expect(directRes.unitsBlocking).toBe(true);
    expect(directRes.code).toBe('units_in_way');

    // Out-of-connection far node fails range when direct, passes when blueprint.
    const farDirect = evaluatePlacement({
      db,
      map,
      snapshot: snap,
      observer: OBSERVER,
      kind: DEPOT,
      x: 20,
      y: 40,
      blueprint: false,
    });
    expect(farDirect.code).toBe('not_connected');
    const farBp = evaluatePlacement({
      db,
      map,
      snapshot: snap,
      observer: OBSERVER,
      kind: DEPOT,
      x: 20,
      y: 40,
      blueprint: true,
    });
    expect(farBp.code).toBe('ok');
  });
});
