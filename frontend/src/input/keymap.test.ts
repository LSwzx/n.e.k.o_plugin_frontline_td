// Keymap resolution, 3-slot overrides, held camera key rebinding, cross-layer
// conflict & atomic swap, conflict-safe reset, and fixpoint sanitization (ADR 0048/0070).
import { describe, expect, it } from 'vitest';
import { intentForKey } from './keyboard';
import {
  chordForEvent,
  chordKey,
  DEFAULT_OVERRIDES,
  formatActionGroupKeys,
  formatActionKeys,
  formatChord,
  formatChords,
  isBindableCode,
  isReservedChord,
  KEYBINDING_GROUPS,
  KEY_ACTIONS,
  keybindingGroups,
  resolveKeybindings,
} from './keymap';
import {
  clearActionSlot,
  evaluateResetAction,
  evaluateSlotBind,
  findBindingConflict,
  sanitizeOverrides,
} from './keymap-conflicts';
import { createPanTracker } from './pan';

function keyEvent(code: string, modifiers: Record<string, boolean> = {}) {
  return { code, repeat: false, target: null, ...modifiers };
}

describe('resolveKeybindings', () => {
  it('keeps the default table layered by primary mode', () => {
    const resolved = resolveKeybindings();
    expect(resolved.modes.command.get(chordKey({ code: 'Digit1' }))).toEqual({
      kind: 'squad.digit',
      digit: 1,
      ctrl: false,
    });
    expect(resolved.modes.build.get(chordKey({ code: 'Digit1' }))).toEqual({
      kind: 'build.category_digit',
      slot: 1,
    });
    expect(resolved.modes.command.get(chordKey({ code: 'KeyG' }))).toBeUndefined();
    expect(resolved.modes.logistics.get(chordKey({ code: 'Digit1' }))).toBeUndefined();
    expect(resolved.global.get(chordKey({ code: 'Space' }))).toEqual({
      kind: 'runtime.toggle_pause',
    });
  });

  it('supports up to 3 bindings (1 primary + 2 secondary) per action', () => {
    let overrides = DEFAULT_OVERRIDES;
    const r1 = evaluateSlotBind('global.pause', 1, { code: 'KeyP' }, overrides);
    expect(r1.status).toBe('ok');
    if (r1.status === 'ok') overrides = r1.nextOverrides;

    const r2 = evaluateSlotBind('global.pause', 2, { code: 'Pause' }, overrides);
    expect(r2.status).toBe('ok');
    if (r2.status === 'ok') overrides = r2.nextOverrides;

    // 4th slot is rejected (MAX_CHORDS_PER_ACTION = 3).
    const r3 = evaluateSlotBind('global.pause', 3, { code: 'KeyU' }, overrides);
    expect(r3.status).toBe('rejected');

    const resolved = resolveKeybindings(overrides);
    expect(resolved.byAction.get('global.pause')).toEqual([
      { code: 'Space' },
      { code: 'KeyP' },
      { code: 'Pause' },
    ]);
    expect(intentForKey(keyEvent('Space'), 'command', resolved)).toEqual({
      kind: 'runtime.toggle_pause',
    });
    expect(intentForKey(keyEvent('KeyP'), 'build', resolved)).toEqual({
      kind: 'runtime.toggle_pause',
    });
    expect(intentForKey(keyEvent('Pause'), 'logistics', resolved)).toEqual({
      kind: 'runtime.toggle_pause',
    });

    const cleared = clearActionSlot('global.pause', 1, overrides);
    expect(cleared).not.toBeNull();
    if (cleared !== null) {
      expect(resolveKeybindings(cleared).byAction.get('global.pause')).toEqual([
        { code: 'Space' },
        { code: 'Pause' },
      ]);
    }
  });

  it('rebinds held WASD / Q / E camera keys and drives panTracker dynamically', () => {
    let overrides = DEFAULT_OVERRIDES;
    const r = evaluateSlotBind('camera.pan_up', 0, { code: 'KeyI' }, overrides);
    expect(r.status).toBe('ok');
    if (r.status === 'ok') overrides = r.nextOverrides;

    const resolved = resolveKeybindings(overrides);
    const tracker = createPanTracker(() => resolved.pan);
    tracker.handleKeyDown('KeyW');
    expect(tracker.panVector()).toEqual({ x: 0, y: 0 });
    tracker.handleKeyDown('KeyI');
    expect(tracker.panVector()).toEqual({ x: 0, y: -1 });
    tracker.handleKeyUp('KeyI');
    tracker.handleKeyDown('ArrowUp');
    expect(tracker.panVector()).toEqual({ x: 0, y: -1 });
  });
});

describe('chords & help groups', () => {
  it('normalizes Meta to ctrl and formats chords/digit families', () => {
    const chord = chordForEvent({ code: 'Digit1', metaKey: true });
    expect(chordKey(chord)).toBe('Ctrl+Digit1');
    expect(formatChord({ code: 'Space' })).toBe('Space');
    expect(formatChord({ code: 'KeyN', ctrl: true, shift: true })).toBe('Ctrl+Shift+N');
    expect(
      formatChords(
        [1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => ({ code: `Digit${digit}`, ctrl: true })),
      ),
    ).toBe('Ctrl+1-9');
  });

  it('renders default help groups unchanged and updates with overrides', () => {
    const defaults = keybindingGroups(resolveKeybindings());
    expect(defaults[0]?.entries.find((e) => e.descKey === 'help.key.pan')?.keys).toBe(
      'WASD / Arrows',
    );
    expect(defaults[0]?.entries.find((e) => e.descKey === 'help.key.help')?.keys).toBe('K');
    expect(KEYBINDING_GROUPS.length).toBe(4);

    const rebound = keybindingGroups(
      resolveKeybindings({
        'camera.pan_up': [{ code: 'KeyI' }, { code: 'ArrowUp' }],
        'build.demolish': [{ code: 'KeyX' }],
      }),
    );
    expect(rebound[0]?.entries.find((e) => e.descKey === 'help.key.pan')?.keys).toBe('I/A/S/D');
    expect(
      rebound
        .find((g) => g.mode === 'build')
        ?.entries.find((e) => e.descKey === 'help.key.demolish')?.keys,
    ).toBe('X');
  });
});

describe('conflicts, held camera protection, atomic swap, and safe reset', () => {
  it('keeps default bindings conflict-free within layers and global vs mode', () => {
    const claims = new Map<string, string>();
    for (const action of KEY_ACTIONS) {
      for (const c of action.chords) {
        const key = `${action.layer}:${chordKey(c)}`;
        expect(claims.get(key), key).toBeUndefined();
        claims.set(key, action.id);
      }
    }
  });

  it('blocks binding held camera keys (WASD / Q / E) onto actions and rejects modified held keys', () => {
    const hit = evaluateSlotBind('global.pause', 0, { code: 'KeyW' }, DEFAULT_OVERRIDES);
    expect(hit.status).toBe('conflict');
    if (hit.status === 'conflict') {
      expect(hit.conflict.actionId).toBe('camera.pan_up');
      expect(hit.canSwap).toBe(true);
    }

    // Shift+W also conflicts with held KeyW because pan.ts stays active while Shift is held.
    const shiftHit = evaluateSlotBind(
      'global.pause',
      0,
      { code: 'KeyW', shift: true },
      DEFAULT_OVERRIDES,
    );
    expect(shiftHit.status).toBe('conflict');

    // Held camera keys reject Ctrl/Alt/Shift modifiers.
    const modHeld = evaluateSlotBind(
      'camera.pan_up',
      0,
      { code: 'KeyI', ctrl: true },
      DEFAULT_OVERRIDES,
    );
    expect(modHeld).toEqual({ status: 'rejected', reason: 'held_requires_bare' });
  });

  it('locks global.escape and rejects browser-reserved chords, modified Escape, and non-bindable codes', () => {
    expect(evaluateSlotBind('global.escape', 0, { code: 'KeyP' }, DEFAULT_OVERRIDES)).toEqual({
      status: 'rejected',
      reason: 'uneditable',
    });
    expect(isReservedChord({ code: 'F5' })).toBe(true);
    expect(isReservedChord({ code: 'KeyW', ctrl: true })).toBe(true);
    expect(isReservedChord({ code: 'Escape', shift: true })).toBe(true);
    expect(isReservedChord({ code: 'Escape', ctrl: true })).toBe(true);
    expect(isReservedChord({ code: 'Escape', alt: true })).toBe(true);
    expect(evaluateSlotBind('global.pause', 0, { code: 'F5' }, DEFAULT_OVERRIDES)).toEqual({
      status: 'rejected',
      reason: 'reserved',
    });
    expect(
      evaluateSlotBind('global.pause', 0, { code: 'Escape', shift: true }, DEFAULT_OVERRIDES),
    ).toEqual({
      status: 'rejected',
      reason: 'reserved',
    });
    for (const code of ['OSLeft', 'OSRight', 'NumLock', 'ScrollLock', 'ContextMenu']) {
      expect(isBindableCode(code), code).toBe(false);
      expect(evaluateSlotBind('global.pause', 0, { code }, DEFAULT_OVERRIDES), code).toEqual({
        status: 'rejected',
        reason: 'reserved',
      });
    }
    expect(
      sanitizeOverrides({
        'global.pause': [{ code: 'Escape', shift: true }, { code: 'OSLeft' }, { code: 'NumLock' }],
      }),
    ).toEqual({});
  });

  it('computes clean atomic swap when compatible and blocks swap when incompatible or multi-conflicting', () => {
    const res = evaluateSlotBind('global.pause', 0, { code: 'Tab' }, DEFAULT_OVERRIDES);
    expect(res.status).toBe('conflict');
    if (res.status === 'conflict') {
      expect(res.conflict.actionId).toBe('global.camera_toggle');
      expect(res.canSwap).toBe(true);
      expect(res.swapOverrides).toEqual({
        'global.pause': [{ code: 'Tab' }],
        'global.camera_toggle': [{ code: 'Space' }],
      });
      expect(sanitizeOverrides(res.swapOverrides)).toEqual(res.swapOverrides);
    }

    // Cannot swap Ctrl+Space-like modified chord into a held camera key.
    const badSwap = evaluateSlotBind('global.pause_undo', 0, { code: 'KeyQ' }, DEFAULT_OVERRIDES);
    expect(badSwap.status).toBe('conflict');
    if (badSwap.status === 'conflict') {
      expect(badSwap.conflict.actionId).toBe('camera.rotate_ccw');
      expect(badSwap.canSwap).toBe(false);
    }

    // Multi-conflict: binding global.pause -> KeyR hits BOTH build.activate (KeyR)
    // and logistics.road_toggle (KeyR), so single-slot Swap must be blocked.
    const dualModeOverrides = { 'build.activate': [{ code: 'KeyR' }] };
    const dualConflict = evaluateSlotBind('global.pause', 0, { code: 'KeyR' }, dualModeOverrides);
    expect(dualConflict.status).toBe('conflict');
    if (dualConflict.status === 'conflict') {
      expect(dualConflict.conflict.actionId).toBe('build.activate');
      expect(dualConflict.canSwap).toBe(false);
      expect(dualConflict.swapOverrides).toBeUndefined();
    }

    // Multi-conflict on held camera key vs [KeyP, Shift+KeyP] on one intent action.
    const shiftPairOverrides = {
      'global.pause': [{ code: 'KeyP' }, { code: 'KeyP', shift: true }],
    };
    const heldDualConflict = evaluateSlotBind(
      'camera.pan_up',
      0,
      { code: 'KeyP' },
      shiftPairOverrides,
    );
    expect(heldDualConflict.status).toBe('conflict');
    if (heldDualConflict.status === 'conflict') {
      expect(heldDualConflict.conflict.actionId).toBe('global.pause');
      expect(heldDualConflict.canSwap).toBe(false);
      expect(heldDualConflict.swapOverrides).toBeUndefined();
    }
  });

  it('excludes hidden no-op build.category.1..9 from conflict, swap, and runtime shadowing', () => {
    expect(evaluateSlotBind('build.category.1', 0, { code: 'KeyJ' }, DEFAULT_OVERRIDES)).toEqual({
      status: 'rejected',
      reason: 'uneditable',
    });

    // Binding build.activate to Digit1 succeeds cleanly without being hijacked by hidden build.category.1.
    const bindBuild = evaluateSlotBind('build.activate', 0, { code: 'Digit1' }, DEFAULT_OVERRIDES);
    expect(bindBuild.status).toBe('ok');
    if (bindBuild.status === 'ok') {
      expect(sanitizeOverrides(bindBuild.nextOverrides)).toEqual(bindBuild.nextOverrides);
      const resolved = resolveKeybindings(bindBuild.nextOverrides);
      expect(intentForKey(keyEvent('Digit1'), 'build', resolved)).toEqual({
        kind: 'selection.activate',
      });
    }

    // Binding global.pause to Digit1 conflicts only with command.squad_select.1 (not hidden build.category.1),
    // supports clean swap, and is not swallowed by hidden build.category.1 in build mode.
    const swapGlobal = evaluateSlotBind('global.pause', 0, { code: 'Digit1' }, DEFAULT_OVERRIDES);
    expect(swapGlobal.status).toBe('conflict');
    if (swapGlobal.status === 'conflict') {
      expect(swapGlobal.conflict.actionId).toBe('command.squad_select.1');
      expect(swapGlobal.canSwap).toBe(true);
      expect(swapGlobal.swapOverrides).toBeDefined();
      expect(sanitizeOverrides(swapGlobal.swapOverrides)).toEqual(swapGlobal.swapOverrides);
      const resolved = resolveKeybindings(swapGlobal.swapOverrides);
      expect(intentForKey(keyEvent('Digit1'), 'build', resolved)).toEqual({
        kind: 'runtime.toggle_pause',
      });
    }
  });

  it('formats live action and action-group keys for HUD tooltips and banners', () => {
    const resolved = resolveKeybindings({
      'global.reset_north': [{ code: 'KeyJ' }, { code: 'End' }],
      'build.demolish': [{ code: 'KeyX' }],
    });
    expect(formatActionKeys(resolved, 'global.reset_north')).toBe('J / End');
    expect(formatActionKeys(resolved, 'build.demolish')).toBe('X');
    expect(
      formatActionGroupKeys(
        resolved,
        [1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => `command.squad_create.${d}`),
      ),
    ).toBe('Ctrl+1-9');
  });

  it('detects conflict on single-action reset and offers clean forceOverrides', () => {
    const overrides = {
      'global.camera_toggle': [{ code: 'KeyP' }],
      'global.pause': [{ code: 'Tab' }],
    };
    const res = evaluateResetAction('global.camera_toggle', overrides);
    expect(res.status).toBe('conflict');
    if (res.status === 'conflict') {
      expect(res.conflict.actionId).toBe('global.pause');
      expect(res.forceOverrides).toEqual({});
    }
  });

  it('keeps mode-layer reuse and bidirectional global vs mode conflict', () => {
    expect(
      findBindingConflict('command.squad_select.1', [{ code: 'KeyR' }], DEFAULT_OVERRIDES),
    ).toBeNull();
    expect(
      findBindingConflict('global.mode_command', [{ code: 'KeyR' }], DEFAULT_OVERRIDES)?.actionId,
    ).toBe('logistics.road_toggle');
  });
});

describe('sanitizeOverrides & two-pass Shift fallback', () => {
  it('sanitizes malformed, uneditable, reserved, and held-conflicting overrides to a fixpoint', () => {
    expect(
      sanitizeOverrides({
        'global.pause': [{ code: 'KeyP' }, { code: 'F5' }],
        'global.escape': [{ code: 'KeyM' }],
        'camera.pan_up': [{ code: 'KeyI', ctrl: true }],
        'nope.action': [{ code: 'KeyU' }],
      }),
    ).toEqual({
      'global.pause': [{ code: 'KeyP' }],
    });

    // Sequential move G->J then pause->G survives reload.
    expect(
      sanitizeOverrides({
        'build.activate': [{ code: 'KeyJ' }],
        'global.pause': [{ code: 'KeyG' }],
      }),
    ).toEqual({
      'build.activate': [{ code: 'KeyJ' }],
      'global.pause': [{ code: 'KeyG' }],
    });
  });

  it('checks exact Shift+X across both layers before bare-key fallback', () => {
    // Mode has bare G (build.activate); global has Shift+G (global.reset_north).
    // Pressing Shift+G in build mode MUST hit global.reset_north instead of build.activate!
    const resolved = resolveKeybindings({
      'global.reset_north': [{ code: 'KeyG', shift: true }],
    });
    expect(intentForKey(keyEvent('KeyG', { shiftKey: true }), 'build', resolved)).toEqual({
      kind: 'camera.reset_orientation',
    });
    expect(intentForKey(keyEvent('KeyG'), 'build', resolved)).toEqual({
      kind: 'selection.activate',
    });
  });
});
