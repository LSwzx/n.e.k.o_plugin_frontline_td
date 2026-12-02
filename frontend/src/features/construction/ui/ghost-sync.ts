// Build-ghost placement evaluation (ADR 0025, ADR 0048): computes the
// centered footprint cell and placement validity outside useFrame,
// syncing interactionStore.ghost on snapshot, cursor, pending, and tool changes.
import { cursorState, type GroundCursor } from '../../../client/cursor';
import {
  useInteractionStore,
  type GhostState,
  type SecondaryTool,
} from '../../../client/interaction-store';
import type { SimClient } from '../../../client/sim-client';
import type { ContentDb, ResolvedMap } from '../../../content/index';
import type { Snapshot } from '../../../core/index';
import { centeredFootprint, evaluatePlacement } from '../rules/index';
import { freedHandlesForSnapshot, usePausePlanStore } from './pause-plan';

function sameGhost(a: GhostState | null, b: GhostState | null): boolean {
  if (a === b) {
    return true;
  }
  if (a === null || b === null) {
    return false;
  }
  return a.x === b.x && a.y === b.y && a.code === b.code;
}

export function computeGhostState(
  db: ContentDb,
  map: ResolvedMap,
  isHostile: (observer: number, faction: number) => boolean,
  tool: SecondaryTool,
  snapshot: Snapshot | null,
  ground: Readonly<GroundCursor>,
  pending: readonly { x: number; y: number; w: number; h: number }[] = [],
  blueprint = false,
  freedHandles?: ReadonlySet<number>,
): GhostState | null {
  if (tool.kind !== 'place' || snapshot === null || !ground.valid) {
    return null;
  }
  const kind = db.structures.byId(tool.structureKindId);
  if (kind === undefined) {
    return null;
  }
  const { x: tx, y: ty } = centeredFootprint(ground.x, ground.y, kind.footprint);
  const result = evaluatePlacement({
    db,
    map,
    snapshot,
    observer: snapshot.observer,
    kind,
    x: tx,
    y: ty,
    blueprint,
    isHostile: (f) => isHostile(snapshot.observer, f),
    extraReservations: pending,
    ...(freedHandles !== undefined ? { freedHandles } : {}),
  });
  return { x: tx, y: ty, code: result.code };
}

export function subscribeGhostSync({
  client,
  db,
  map,
  isHostile,
}: {
  client: SimClient;
  db: ContentDb;
  map: ResolvedMap;
  isHostile: (observer: number, faction: number) => boolean;
}): () => void {
  const sync = (): void => {
    const latest = client.snapshots().latest;
    const plan = usePausePlanStore.getState();
    if (latest !== null) {
      plan.pruneExecuted(Number(latest.tick));
    }
    const currentPlan = usePausePlanStore.getState();
    const interaction = useInteractionStore.getState();
    const freedHandles =
      latest !== null
        ? freedHandlesForSnapshot(latest, latest.observer, currentPlan.cancels)
        : undefined;
    const next = computeGhostState(
      db,
      map,
      isHostile,
      interaction.tool,
      latest,
      cursorState.ground(),
      currentPlan.placements,
      cursorState.shift(),
      freedHandles,
    );
    if (!sameGhost(interaction.ghost, next)) {
      interaction.setGhost(next);
    }
  };

  sync();
  const unsubClient = client.subscribe(sync);
  const unsubGround = cursorState.subscribeGround(sync);
  const unsubPending = usePausePlanStore.subscribe(sync);
  const unsubStore = useInteractionStore.subscribe((s, prev) => {
    if (s.tool !== prev.tool) {
      sync();
    }
  });

  let active = true;
  return () => {
    if (!active) {
      return;
    }
    active = false;
    unsubClient();
    unsubGround();
    unsubPending();
    unsubStore();
  };
}
