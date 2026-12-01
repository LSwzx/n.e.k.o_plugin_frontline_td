// Editable client-side planning queue used while the sim is paused (ADR 0069).
// Holds paused placement drafts, cancels, activations, and deactivations until
// resume, supports removal/undo cleanly without mutating sim state, and flushes
// into the worker deterministically in Cancel -> Place -> Activate -> Deactivate
// order just before unpausing.
import { create } from 'zustand';
import { registerSessionReset } from '../../../client/session';
import type { SimClient } from '../../../client/sim-client';
import type { ContentDb } from '../../../content/index';
import { readChannel, type Snapshot } from '../../../core/index';
import {
  ActivateCommand,
  CancelCommand,
  DeactivateCommand,
  PlaceCommand,
  STATE_BLUEPRINT,
  STATE_SITE,
  STATE_WAITING,
  StructuresChannel,
} from '../protocol';

interface PausedPlacement {
  readonly id: number;
  readonly kindId: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly blueprint: boolean;
  readonly activate: boolean;
  readonly queuedAtTick: number;
  readonly flushedAtTick: number | null;
  readonly flushed: boolean;
}

type PauseActionEntry =
  | { readonly kind: 'add_placement'; readonly id: number }
  | {
      readonly kind: 'patch_handles';
      readonly prevCancels: readonly number[];
      readonly prevActivates: readonly number[];
      readonly prevDeactivates: readonly number[];
    };

export interface PausePlanStore {
  readonly nextId: number;
  readonly placements: readonly PausedPlacement[];
  readonly cancels: readonly number[];
  readonly activates: readonly number[];
  readonly deactivates: readonly number[];
  readonly history: readonly PauseActionEntry[];
  addPlacement(item: Omit<PausedPlacement, 'id' | 'flushed' | 'flushedAtTick'>): number | null;
  removePlacementAt(gx: number, gy: number): boolean;
  removePlacementById(id: number): boolean;
  toggleCancel(handle: number): 'added' | 'removed';
  toggleActivate(handle: number): 'added' | 'removed';
  toggleDeactivate(handle: number): 'added' | 'removed';
  queueCancels(handles: readonly number[]): number;
  queueActivates(handles: readonly number[]): number;
  queueDeactivates(handles: readonly number[]): number;
  undo(): boolean;
  hasUnflushed(): boolean;
  flush(client: SimClient): void;
  pruneExecuted(currentTick: number): void;
  reset(): void;
}

const MAX_HISTORY = 128;
const COMMAND_BATCH_LIMIT = 256;

function pushHistory(
  history: readonly PauseActionEntry[],
  entry: PauseActionEntry,
): readonly PauseActionEntry[] {
  const next = [...history, entry];
  return next.length > MAX_HISTORY ? next.slice(next.length - MAX_HISTORY) : next;
}

function rectsOverlap(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): boolean {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

function toggleInList(
  list: readonly number[],
  value: number,
): {
  next: readonly number[];
  op: 'added' | 'removed';
} {
  if (list.includes(value)) {
    return { next: list.filter((h) => h !== value), op: 'removed' };
  }
  return { next: [...list, value], op: 'added' };
}

function mergeUnique(
  base: readonly number[],
  added: readonly number[],
): {
  next: readonly number[];
  count: number;
} {
  const seen = new Set(base);
  const out = [...base];
  let count = 0;
  for (const h of added) {
    if (!seen.has(h)) {
      seen.add(h);
      out.push(h);
      count += 1;
    }
  }
  return { next: out, count };
}

// Compute handle set that is immediately freed when paused cancels execute at
// tick + 1 (blueprints and unfinished sites free cells right away; operational
// buildings require demolishTicks and stay blocked until demolition finishes).
export function freedHandlesForSnapshot(
  snapshot: Snapshot | null,
  observer: number,
  cancels: readonly number[],
): ReadonlySet<number> {
  if (snapshot === null || cancels.length === 0) {
    return new Set();
  }
  const structures = readChannel(snapshot, StructuresChannel);
  if (structures === null) {
    return new Set();
  }
  const cancelSet = new Set(cancels);
  const freed = new Set<number>();
  for (let i = 0; i < structures.handles.length; i++) {
    const h = structures.handles[i] ?? 0;
    if (!cancelSet.has(h) || (structures.faction[i] ?? 0) !== observer) {
      continue;
    }
    const state = structures.state[i] ?? 0;
    if (state === STATE_BLUEPRINT || state === STATE_WAITING || state === STATE_SITE) {
      freed.add(h);
    }
  }
  return freed;
}

// Returns the first unflushed draft id overlapping `handle`'s footprint in `snapshot`.
export function findOverlappingDraftIdForHandle(
  snapshot: Snapshot | null,
  db: ContentDb,
  placements: readonly PausedPlacement[],
  handle: number,
): number | null {
  if (snapshot === null || placements.length === 0) {
    return null;
  }
  const structures = readChannel(snapshot, StructuresChannel);
  if (structures === null) {
    return null;
  }
  for (let i = 0; i < structures.handles.length; i++) {
    if ((structures.handles[i] ?? 0) !== handle) {
      continue;
    }
    const kind = db.structures.byIndex(structures.kind[i] ?? 0);
    if (kind === undefined) {
      return null;
    }
    const sx = structures.x[i] ?? 0;
    const sy = structures.y[i] ?? 0;
    const match = placements.find(
      (p) =>
        !p.flushed && rectsOverlap(p.x, p.y, p.w, p.h, sx, sy, kind.footprint.w, kind.footprint.h),
    );
    return match?.id ?? null;
  }
  return null;
}

export const usePausePlanStore = create<PausePlanStore>((set, get) => ({
  nextId: 1,
  placements: [],
  cancels: [],
  activates: [],
  deactivates: [],
  history: [],

  addPlacement(item) {
    let createdId: number | null = null;
    set((s) => {
      if (
        s.placements.some((p) => rectsOverlap(p.x, p.y, p.w, p.h, item.x, item.y, item.w, item.h))
      ) {
        return s;
      }
      const id = s.nextId;
      createdId = id;
      return {
        nextId: id + 1,
        placements: [...s.placements, { ...item, id, flushedAtTick: null, flushed: false }],
        history: pushHistory(s.history, { kind: 'add_placement', id }),
      };
    });
    return createdId;
  },

  removePlacementAt(gx, gy) {
    const target = get().placements.find(
      (p) => !p.flushed && gx >= p.x && gx < p.x + p.w && gy >= p.y && gy < p.y + p.h,
    );
    if (target === undefined) {
      return false;
    }
    return get().removePlacementById(target.id);
  },

  removePlacementById(id) {
    let removed = false;
    set((s) => {
      const nextPlacements = s.placements.filter((p) => {
        if (p.id === id && !p.flushed) {
          removed = true;
          return false;
        }
        return true;
      });
      if (!removed) {
        return s;
      }
      return {
        placements: nextPlacements,
        history: s.history.filter((e) => !(e.kind === 'add_placement' && e.id === id)),
      };
    });
    return removed;
  },

  toggleCancel(handle) {
    let op: 'added' | 'removed' = 'added';
    set((s) => {
      const toggled = toggleInList(s.cancels, handle);
      op = toggled.op;
      return {
        cancels: toggled.next,
        activates: op === 'added' ? s.activates.filter((h) => h !== handle) : s.activates,
        deactivates: op === 'added' ? s.deactivates.filter((h) => h !== handle) : s.deactivates,
        history: pushHistory(s.history, {
          kind: 'patch_handles',
          prevCancels: s.cancels,
          prevActivates: s.activates,
          prevDeactivates: s.deactivates,
        }),
      };
    });
    return op;
  },

  toggleActivate(handle) {
    let op: 'added' | 'removed' = 'added';
    set((s) => {
      const toggled = toggleInList(s.activates, handle);
      op = toggled.op;
      return {
        activates: toggled.next,
        cancels: op === 'added' ? s.cancels.filter((h) => h !== handle) : s.cancels,
        deactivates: op === 'added' ? s.deactivates.filter((h) => h !== handle) : s.deactivates,
        history: pushHistory(s.history, {
          kind: 'patch_handles',
          prevCancels: s.cancels,
          prevActivates: s.activates,
          prevDeactivates: s.deactivates,
        }),
      };
    });
    return op;
  },

  toggleDeactivate(handle) {
    let op: 'added' | 'removed' = 'added';
    set((s) => {
      const toggled = toggleInList(s.deactivates, handle);
      op = toggled.op;
      return {
        deactivates: toggled.next,
        cancels: op === 'added' ? s.cancels.filter((h) => h !== handle) : s.cancels,
        activates: op === 'added' ? s.activates.filter((h) => h !== handle) : s.activates,
        history: pushHistory(s.history, {
          kind: 'patch_handles',
          prevCancels: s.cancels,
          prevActivates: s.activates,
          prevDeactivates: s.deactivates,
        }),
      };
    });
    return op;
  },

  queueCancels(handles) {
    let addedCount = 0;
    set((s) => {
      const merged = mergeUnique(s.cancels, handles);
      if (merged.count === 0) {
        return s;
      }
      addedCount = merged.count;
      const setH = new Set(merged.next);
      return {
        cancels: merged.next,
        activates: s.activates.filter((h) => !setH.has(h)),
        deactivates: s.deactivates.filter((h) => !setH.has(h)),
        history: pushHistory(s.history, {
          kind: 'patch_handles',
          prevCancels: s.cancels,
          prevActivates: s.activates,
          prevDeactivates: s.deactivates,
        }),
      };
    });
    return addedCount;
  },

  queueActivates(handles) {
    let addedCount = 0;
    set((s) => {
      const merged = mergeUnique(s.activates, handles);
      if (merged.count === 0) {
        return s;
      }
      addedCount = merged.count;
      const setH = new Set(merged.next);
      return {
        activates: merged.next,
        deactivates: s.deactivates.filter((h) => !setH.has(h)),
        cancels: s.cancels.filter((h) => !setH.has(h)),
        history: pushHistory(s.history, {
          kind: 'patch_handles',
          prevCancels: s.cancels,
          prevActivates: s.activates,
          prevDeactivates: s.deactivates,
        }),
      };
    });
    return addedCount;
  },

  queueDeactivates(handles) {
    let addedCount = 0;
    set((s) => {
      const merged = mergeUnique(s.deactivates, handles);
      if (merged.count === 0) {
        return s;
      }
      addedCount = merged.count;
      const setH = new Set(merged.next);
      return {
        deactivates: merged.next,
        activates: s.activates.filter((h) => !setH.has(h)),
        cancels: s.cancels.filter((h) => !setH.has(h)),
        history: pushHistory(s.history, {
          kind: 'patch_handles',
          prevCancels: s.cancels,
          prevActivates: s.activates,
          prevDeactivates: s.deactivates,
        }),
      };
    });
    return addedCount;
  },

  undo() {
    const s = get();
    const last = s.history[s.history.length - 1];
    if (last === undefined) {
      return false;
    }
    const nextHistory = s.history.slice(0, -1);
    switch (last.kind) {
      case 'add_placement':
        set({
          placements: s.placements.filter((p) => p.id !== last.id),
          history: nextHistory,
        });
        return true;
      case 'patch_handles':
        set({
          cancels: last.prevCancels,
          activates: last.prevActivates,
          deactivates: last.prevDeactivates,
          history: nextHistory,
        });
        return true;
    }
  },

  hasUnflushed() {
    const s = get();
    return (
      s.placements.some((p) => !p.flushed) ||
      s.cancels.length > 0 ||
      s.activates.length > 0 ||
      s.deactivates.length > 0
    );
  },

  flush(client) {
    const s = get();
    const placements = s.placements.filter((p) => !p.flushed);
    if (
      s.cancels.length === 0 &&
      placements.length === 0 &&
      s.activates.length === 0 &&
      s.deactivates.length === 0
    ) {
      return;
    }
    for (let i = 0; i < s.cancels.length; i += COMMAND_BATCH_LIMIT) {
      client.submit({
        type: CancelCommand.type,
        payload: { targets: s.cancels.slice(i, i + COMMAND_BATCH_LIMIT) },
      });
    }
    for (const p of placements) {
      client.submit({
        type: PlaceCommand.type,
        payload: {
          kind: p.kindId,
          x: p.x,
          y: p.y,
          blueprint: p.blueprint,
          ...(p.blueprint && p.activate ? { activate: true } : {}),
        },
      });
    }
    for (let i = 0; i < s.activates.length; i += COMMAND_BATCH_LIMIT) {
      client.submit({
        type: ActivateCommand.type,
        payload: { blueprints: s.activates.slice(i, i + COMMAND_BATCH_LIMIT) },
      });
    }
    for (let i = 0; i < s.deactivates.length; i += COMMAND_BATCH_LIMIT) {
      client.submit({
        type: DeactivateCommand.type,
        payload: { blueprints: s.deactivates.slice(i, i + COMMAND_BATCH_LIMIT) },
      });
    }
    const flushTick = Number(client.snapshots().latest?.tick ?? 0);
    set({
      placements: s.placements.map((p) =>
        p.flushed
          ? p
          : {
              ...p,
              flushed: true,
              flushedAtTick: Math.max(p.queuedAtTick, flushTick),
            },
      ),
      cancels: [],
      activates: [],
      deactivates: [],
      history: [],
    });
  },

  pruneExecuted(currentTick) {
    // QueuedController pops commands on tick K + 1 and schedules them for
    // tick K + 2, so wait until K + 2 before pruning flushed drafts.
    const shouldKeep = (p: PausedPlacement): boolean =>
      !p.flushed || currentTick < (p.flushedAtTick ?? p.queuedAtTick) + 2;
    set((s) => {
      if (s.placements.length === 0 || s.placements.every(shouldKeep)) {
        return s;
      }
      return {
        placements: s.placements.filter(shouldKeep),
      };
    });
  },

  reset() {
    set({
      nextId: 1,
      placements: [],
      cancels: [],
      activates: [],
      deactivates: [],
      history: [],
    });
  },
}));

registerSessionReset(() => {
  usePausePlanStore.getState().reset();
});
