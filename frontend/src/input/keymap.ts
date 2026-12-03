// Mode-layered key bindings, keyed by KeyboardEvent.code (layout-independent)
// plus declarative help metadata for the `?` / `K` overlay and settings UI (ADR 0048/0070).
//
// KEY_ACTIONS below is the single source of truth: the runtime intent dispatcher,
// held camera pan/rotate tracker, help guide rail, HUD keycap badges, and
// system settings controls tab all derive from it.
import type { Intent, PrimaryMode } from './intents';

export type KeyLayer = 'global' | PrimaryMode;
export type KeyInputKind = 'intent' | 'held';
type HeldCameraAction =
  'pan_up' | 'pan_down' | 'pan_left' | 'pan_right' | 'rotate_ccw' | 'rotate_cw';

// Physical key + normalized modifiers. Meta is folded into `ctrl` so Cmd works
// identically to Ctrl on macOS.
export interface KeyChord {
  readonly code: string;
  readonly ctrl?: boolean;
  readonly alt?: boolean;
  readonly shift?: boolean;
}

export interface KeybindingAction {
  readonly id: string;
  readonly layer: KeyLayer;
  readonly category: 'global' | 'camera' | PrimaryMode;
  readonly inputKind: KeyInputKind;
  readonly descKey: string;
  readonly chords: readonly KeyChord[];
  readonly intent?: Intent;
  readonly heldAction?: HeldCameraAction;
  readonly bindable?: boolean;
  readonly hiddenInSettings?: boolean;
}

export const MAX_CHORDS_PER_ACTION = 3;

const DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

function chord(code: string, mods: Omit<KeyChord, 'code'> = {}): KeyChord {
  return { code, ...mods };
}

const GLOBAL_ACTIONS: readonly KeybindingAction[] = [
  {
    id: 'global.pause',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'help.key.pause',
    chords: [chord('Space')],
    intent: { kind: 'runtime.toggle_pause' },
  },
  {
    id: 'global.pause_undo',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'help.key.pause_undo',
    chords: [chord('KeyZ', { ctrl: true })],
    intent: { kind: 'pause.undo' },
  },
  {
    id: 'global.speed_down',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'keybindings.action.speed_down',
    chords: [chord('Minus')],
    intent: { kind: 'runtime.speed_step', delta: -1 },
  },
  {
    id: 'global.speed_up',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'keybindings.action.speed_up',
    chords: [chord('Equal')],
    intent: { kind: 'runtime.speed_step', delta: 1 },
  },
  {
    id: 'global.camera_toggle',
    layer: 'global',
    category: 'camera',
    inputKind: 'intent',
    descKey: 'help.key.camera',
    chords: [chord('Tab')],
    intent: { kind: 'camera.toggle_mode' },
  },
  {
    id: 'global.reset_north',
    layer: 'global',
    category: 'camera',
    inputKind: 'intent',
    descKey: 'help.key.reset_north',
    chords: [chord('KeyN'), chord('Home')],
    intent: { kind: 'camera.reset_orientation' },
  },
  {
    id: 'global.mode_command',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'keybindings.action.mode_command',
    chords: [chord('F1')],
    intent: { kind: 'mode.select', mode: 'command' },
  },
  {
    id: 'global.mode_build',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'keybindings.action.mode_build',
    chords: [chord('F2')],
    intent: { kind: 'mode.select', mode: 'build' },
  },
  {
    id: 'global.mode_logistics',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'keybindings.action.mode_logistics',
    chords: [chord('F3')],
    intent: { kind: 'mode.select', mode: 'logistics' },
  },
  {
    id: 'global.logistics_overlay',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'help.key.logistics_overlay',
    chords: [chord('KeyL')],
    intent: { kind: 'overlay.toggle_logistics' },
  },
  {
    id: 'global.debug_panel',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'help.key.debug',
    chords: [chord('Backquote')],
    intent: { kind: 'dev.toggle_panel' },
  },
  {
    id: 'global.escape',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'help.key.escape',
    chords: [chord('Escape')],
    intent: { kind: 'escape' },
    bindable: false,
  },
  {
    id: 'global.keymap_help',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'help.key.help',
    chords: [chord('KeyK')],
    intent: { kind: 'ui.toggle_keymap_help' },
  },
];

const CAMERA_HELD_ACTIONS: readonly KeybindingAction[] = [
  {
    id: 'camera.pan_up',
    layer: 'global',
    category: 'camera',
    inputKind: 'held',
    descKey: 'keybindings.action.pan_up',
    chords: [chord('KeyW'), chord('ArrowUp')],
    heldAction: 'pan_up',
  },
  {
    id: 'camera.pan_down',
    layer: 'global',
    category: 'camera',
    inputKind: 'held',
    descKey: 'keybindings.action.pan_down',
    chords: [chord('KeyS'), chord('ArrowDown')],
    heldAction: 'pan_down',
  },
  {
    id: 'camera.pan_left',
    layer: 'global',
    category: 'camera',
    inputKind: 'held',
    descKey: 'keybindings.action.pan_left',
    chords: [chord('KeyA'), chord('ArrowLeft')],
    heldAction: 'pan_left',
  },
  {
    id: 'camera.pan_right',
    layer: 'global',
    category: 'camera',
    inputKind: 'held',
    descKey: 'keybindings.action.pan_right',
    chords: [chord('KeyD'), chord('ArrowRight')],
    heldAction: 'pan_right',
  },
  {
    id: 'camera.rotate_ccw',
    layer: 'global',
    category: 'camera',
    inputKind: 'held',
    descKey: 'keybindings.action.rotate_ccw',
    chords: [chord('KeyQ')],
    heldAction: 'rotate_ccw',
  },
  {
    id: 'camera.rotate_cw',
    layer: 'global',
    category: 'camera',
    inputKind: 'held',
    descKey: 'keybindings.action.rotate_cw',
    chords: [chord('KeyE')],
    heldAction: 'rotate_cw',
  },
];

const COMMAND_ACTIONS: readonly KeybindingAction[] = DIGITS.flatMap((digit) => [
  {
    id: `command.squad_select.${digit}`,
    layer: 'command' as const,
    category: 'command' as const,
    inputKind: 'intent' as const,
    descKey: 'help.key.squad_select',
    chords: [chord(`Digit${digit}`)],
    intent: { kind: 'squad.digit', digit, ctrl: false },
  },
  {
    id: `command.squad_create.${digit}`,
    layer: 'command' as const,
    category: 'command' as const,
    inputKind: 'intent' as const,
    descKey: 'help.key.squad_create',
    chords: [chord(`Digit${digit}`, { ctrl: true })],
    intent: { kind: 'squad.digit', digit, ctrl: true },
  },
]);

const BUILD_ACTIONS: readonly KeybindingAction[] = [
  ...DIGITS.map((slot): KeybindingAction => ({
    id: `build.category.${slot}`,
    layer: 'build',
    category: 'build',
    inputKind: 'intent',
    descKey: 'help.key.build_category',
    chords: [chord(`Digit${slot}`)],
    intent: { kind: 'build.category_digit', slot },
    bindable: false,
    hiddenInSettings: true,
  })),
  {
    id: 'build.activate',
    layer: 'build',
    category: 'build',
    inputKind: 'intent',
    descKey: 'help.key.activate',
    chords: [chord('KeyG')],
    intent: { kind: 'selection.activate' },
  },
  {
    id: 'build.demolish',
    layer: 'build',
    category: 'build',
    inputKind: 'intent',
    descKey: 'help.key.demolish',
    chords: [chord('KeyC'), chord('Delete')],
    intent: { kind: 'demolish.press' },
  },
];

const LOGISTICS_ACTIONS: readonly KeybindingAction[] = [
  {
    id: 'logistics.road_toggle',
    layer: 'logistics',
    category: 'logistics',
    inputKind: 'intent',
    descKey: 'help.key.road_tool',
    chords: [chord('KeyR')],
    intent: { kind: 'road.toggle' },
  },
  {
    id: 'logistics.road_confirm',
    layer: 'logistics',
    category: 'logistics',
    inputKind: 'intent',
    descKey: 'help.key.road_confirm',
    chords: [chord('Enter')],
    intent: { kind: 'road.confirm' },
  },
];

export const KEY_ACTIONS: readonly KeybindingAction[] = [
  ...GLOBAL_ACTIONS,
  ...CAMERA_HELD_ACTIONS,
  ...COMMAND_ACTIONS,
  ...BUILD_ACTIONS,
  ...LOGISTICS_ACTIONS,
];

const ACTIONS_BY_ID = new Map(KEY_ACTIONS.map((action) => [action.id, action]));

export function actionById(id: string): KeybindingAction | undefined {
  return ACTIONS_BY_ID.get(id);
}

export type KeybindingOverrides = Readonly<Record<string, readonly KeyChord[]>>;

export const DEFAULT_OVERRIDES: KeybindingOverrides = {};

export function chordsFor(
  action: KeybindingAction,
  overrides: KeybindingOverrides,
): readonly KeyChord[] {
  return overrides[action.id] ?? action.chords;
}

function normalizeChord(chordValue: KeyChord): Required<KeyChord> {
  return {
    code: chordValue.code,
    ctrl: chordValue.ctrl === true,
    alt: chordValue.alt === true,
    shift: chordValue.shift === true,
  };
}

export function isBareChord(chordValue: KeyChord): boolean {
  return chordValue.ctrl !== true && chordValue.alt !== true && chordValue.shift !== true;
}

export function chordKey(chordValue: KeyChord): string {
  const n = normalizeChord(chordValue);
  return `${n.ctrl ? 'Ctrl+' : ''}${n.alt ? 'Alt+' : ''}${n.shift ? 'Shift+' : ''}${n.code}`;
}

export function chordEquals(a: KeyChord, b: KeyChord): boolean {
  return chordKey(a) === chordKey(b);
}

export interface KeyEventModifiers {
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
}

export function chordForEvent(event: { code: string } & KeyEventModifiers): KeyChord {
  const ctrl = event.ctrlKey === true || event.metaKey === true;
  return {
    code: event.code,
    ...(ctrl ? { ctrl: true } : {}),
    ...(event.altKey === true ? { alt: true } : {}),
    ...(event.shiftKey === true ? { shift: true } : {}),
  };
}

const MODIFIER_ONLY_CODES = new Set([
  'ControlLeft',
  'ControlRight',
  'ShiftLeft',
  'ShiftRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'ContextMenu',
]);

export function isBindableCode(code: string): boolean {
  return code.length > 0 && code !== 'Unidentified' && !MODIFIER_ONLY_CODES.has(code);
}

const RESERVED_CHORDS: ReadonlySet<string> = new Set([
  'Escape',
  'F5',
  'F11',
  'F12',
  'Ctrl+KeyW',
  'Ctrl+KeyR',
  'Ctrl+Shift+KeyR',
  'Ctrl+KeyT',
  'Ctrl+KeyN',
  'Ctrl+Shift+KeyW',
  'Ctrl+Shift+KeyT',
  'Ctrl+Shift+KeyN',
  'Ctrl+KeyP',
]);

export function isReservedChord(chordValue: KeyChord): boolean {
  return chordValue.code === 'Escape' || RESERVED_CHORDS.has(chordKey(chordValue));
}

export interface PanBindings {
  readonly pan: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
  readonly rotate: Readonly<Record<string, number>>;
}

export interface ResolvedKeybindings {
  readonly global: ReadonlyMap<string, Intent>;
  readonly modes: Readonly<Record<PrimaryMode, ReadonlyMap<string, Intent>>>;
  readonly byAction: ReadonlyMap<string, readonly KeyChord[]>;
  readonly pan: PanBindings;
}

const HELD_PAN_VECTORS: Readonly<
  Partial<Record<HeldCameraAction, { readonly x: number; readonly y: number }>>
> = {
  pan_up: { x: 0, y: -1 },
  pan_down: { x: 0, y: 1 },
  pan_left: { x: -1, y: 0 },
  pan_right: { x: 1, y: 0 },
};

const HELD_ROTATE_DELTAS: Readonly<Partial<Record<HeldCameraAction, number>>> = {
  rotate_ccw: -1,
  rotate_cw: 1,
};

export function resolveKeybindings(
  overrides: KeybindingOverrides = DEFAULT_OVERRIDES,
): ResolvedKeybindings {
  const global = new Map<string, Intent>();
  const modes: Record<PrimaryMode, Map<string, Intent>> = {
    command: new Map(),
    build: new Map(),
    logistics: new Map(),
  };
  const byAction = new Map<string, readonly KeyChord[]>();
  const pan: Record<string, { readonly x: number; readonly y: number }> = {};
  const rotate: Record<string, number> = {};

  // Pass 1: active (non-hidden) actions take precedence.
  for (const action of KEY_ACTIONS) {
    const chords = chordsFor(action, overrides);
    byAction.set(action.id, chords);
    if (action.hiddenInSettings === true) {
      continue;
    }
    if (action.inputKind === 'held' && action.heldAction !== undefined) {
      const vec = HELD_PAN_VECTORS[action.heldAction];
      const rot = HELD_ROTATE_DELTAS[action.heldAction];
      for (const entry of chords) {
        if (!isBareChord(entry)) {
          continue;
        }
        if (vec !== undefined && !Object.hasOwn(pan, entry.code)) {
          pan[entry.code] = vec;
        }
        if (rot !== undefined && !Object.hasOwn(rotate, entry.code)) {
          rotate[entry.code] = rot;
        }
      }
      continue;
    }
    if (action.intent === undefined) {
      continue;
    }
    const target = action.layer === 'global' ? global : modes[action.layer];
    for (const entry of chords) {
      const key = chordKey(entry);
      if (!target.has(key)) {
        target.set(key, action.intent);
      }
    }
  }

  // Pass 2: hidden placeholder actions only populate unclaimed slots so they
  // can never shadow a user-bound global, mode, or held camera key.
  for (const action of KEY_ACTIONS) {
    if (action.hiddenInSettings !== true || action.intent === undefined) {
      continue;
    }
    const chords = byAction.get(action.id) ?? action.chords;
    const target = action.layer === 'global' ? global : modes[action.layer];
    for (const entry of chords) {
      const key = chordKey(entry);
      if (
        !target.has(key) &&
        !global.has(key) &&
        !Object.hasOwn(pan, entry.code) &&
        !Object.hasOwn(rotate, entry.code)
      ) {
        target.set(key, action.intent);
      }
    }
  }
  return { global, modes, byAction, pan: { pan, rotate } };
}

const CODE_LABELS: Readonly<Record<string, string>> = {
  Space: 'Space',
  Tab: 'Tab',
  Enter: 'Enter',
  Escape: 'Esc',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  Delete: 'Del',
  Home: 'Home',
  Slash: '/',
};

const ARROW_LABELS: Readonly<Record<string, string>> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
};

function codeLabel(code: string): string {
  const known = CODE_LABELS[code];
  if (known !== undefined) {
    return known;
  }
  const arrow = ARROW_LABELS[code];
  if (arrow !== undefined) {
    return arrow;
  }
  if (code.startsWith('Key') && code.length === 4) {
    return code.slice(3);
  }
  if (code.startsWith('Digit') && code.length === 6) {
    return code.slice(5);
  }
  return code;
}

function modifierPrefix(chordValue: KeyChord): string {
  const n = normalizeChord(chordValue);
  return `${n.ctrl ? 'Ctrl+' : ''}${n.alt ? 'Alt+' : ''}${n.shift ? 'Shift+' : ''}`;
}

export function formatChord(chordValue: KeyChord): string {
  return `${modifierPrefix(chordValue)}${codeLabel(chordValue.code)}`;
}

function isDigitFamily(chords: readonly KeyChord[]): boolean {
  if (chords.length !== DIGITS.length) {
    return false;
  }
  const first = normalizeChord(chords[0] as KeyChord);
  return chords.every((entry, index) => {
    const n = normalizeChord(entry);
    return (
      n.code === `Digit${DIGITS[index]}` &&
      n.ctrl === first.ctrl &&
      n.alt === first.alt &&
      n.shift === first.shift
    );
  });
}

export function formatChords(chords: readonly KeyChord[]): string {
  if (chords.length === 0) {
    return '';
  }
  if (isDigitFamily(chords)) {
    return `${modifierPrefix(chords[0] as KeyChord)}1-9`;
  }
  return chords.map(formatChord).join(' / ');
}

export function formatPrimaryChord(chords: readonly KeyChord[]): string {
  const first = chords[0];
  return first === undefined ? '' : formatChord(first);
}

export function formatActionKeys(resolved: ResolvedKeybindings, actionId: string): string {
  return formatChords(resolved.byAction.get(actionId) ?? []);
}

export function formatActionGroupKeys(
  resolved: ResolvedKeybindings,
  actionIds: readonly string[],
): string {
  const firstPerAction = actionIds.flatMap((id) => {
    const list = resolved.byAction.get(id) ?? [];
    return list[0] !== undefined ? [list[0]] : [];
  });
  if (isDigitFamily(firstPerAction)) {
    return formatChords(firstPerAction);
  }
  return firstPerAction.map(formatChord).join(' / ');
}

interface KeybindingEntryBase {
  readonly descKey: string;
  readonly actions?: readonly string[];
  readonly keys: string;
}

export interface KeybindingGroup {
  readonly titleKey: string;
  readonly mode?: PrimaryMode;
  readonly entries: readonly KeybindingEntryBase[];
}

function bindingEntry(descKey: string, actions: readonly string[]): KeybindingEntryBase {
  const chords = actions.flatMap((id) => ACTIONS_BY_ID.get(id)?.chords ?? []);
  return { descKey, actions, keys: formatChords(chords) };
}

function staticEntry(descKey: string, keys: string): KeybindingEntryBase {
  return { descKey, keys };
}

export const KEYBINDING_GROUPS: readonly KeybindingGroup[] = [
  {
    titleKey: 'help.group.global',
    entries: [
      bindingEntry('help.key.pause', ['global.pause']),
      bindingEntry('help.key.pause_undo', ['global.pause_undo']),
      bindingEntry('help.key.speed', ['global.speed_down', 'global.speed_up']),
      bindingEntry('help.key.camera', ['global.camera_toggle']),
      {
        descKey: 'help.key.pan',
        actions: ['camera.pan_up', 'camera.pan_left', 'camera.pan_down', 'camera.pan_right'],
        keys: 'WASD / Arrows',
      },
      {
        descKey: 'help.key.rotate_camera',
        actions: ['camera.rotate_ccw', 'camera.rotate_cw'],
        keys: 'Q / E',
      },
      staticEntry('help.key.orbit_camera', 'MMB / Alt+Drag'),
      staticEntry('help.key.grab_pan', 'Shift+MMB'),
      bindingEntry('help.key.reset_north', ['global.reset_north']),
      bindingEntry('help.key.modes', [
        'global.mode_command',
        'global.mode_build',
        'global.mode_logistics',
      ]),
      bindingEntry('help.key.logistics_overlay', ['global.logistics_overlay']),
      bindingEntry('help.key.debug', ['global.debug_panel']),
      bindingEntry('help.key.escape', ['global.escape']),
      bindingEntry('help.key.help', ['global.keymap_help']),
    ],
  },
  {
    titleKey: 'help.group.command',
    mode: 'command',
    entries: [
      bindingEntry(
        'help.key.squad_select',
        COMMAND_ACTIONS.filter((a) => a.id.startsWith('command.squad_select.')).map((a) => a.id),
      ),
      bindingEntry(
        'help.key.squad_create',
        COMMAND_ACTIONS.filter((a) => a.id.startsWith('command.squad_create.')).map((a) => a.id),
      ),
      staticEntry('help.key.move', 'Right-click'),
      staticEntry('help.key.guard', 'Ctrl+Right-click'),
    ],
  },
  {
    titleKey: 'help.group.build',
    mode: 'build',
    entries: [
      bindingEntry(
        'help.key.build_category',
        BUILD_ACTIONS.filter((a) => a.id.startsWith('build.category.')).map((a) => a.id),
      ),
      staticEntry('help.key.place_blueprint', 'Shift+Click'),
      bindingEntry('help.key.activate', ['build.activate']),
      bindingEntry('help.key.demolish', ['build.demolish']),
      staticEntry('help.key.exit_tool', 'Right-click'),
    ],
  },
  {
    titleKey: 'help.group.logistics',
    mode: 'logistics',
    entries: [
      bindingEntry('help.key.road_tool', ['logistics.road_toggle']),
      staticEntry('help.key.road_toggle_link', 'Shift+Click'),
      bindingEntry('help.key.road_confirm', ['logistics.road_confirm']),
      staticEntry('help.key.exit_tool', 'Right-click'),
    ],
  },
];

function isDefaultPanFamily(resolved: ResolvedKeybindings): boolean {
  const defaults: readonly [string, string, string][] = [
    ['camera.pan_up', 'KeyW', 'ArrowUp'],
    ['camera.pan_left', 'KeyA', 'ArrowLeft'],
    ['camera.pan_down', 'KeyS', 'ArrowDown'],
    ['camera.pan_right', 'KeyD', 'ArrowRight'],
  ];
  return defaults.every(([id, c0, c1]) => {
    const list = resolved.byAction.get(id) ?? [];
    return list.length === 2 && list[0]?.code === c0 && list[1]?.code === c1;
  });
}

export function keybindingGroups(resolved: ResolvedKeybindings): readonly KeybindingGroup[] {
  return KEYBINDING_GROUPS.map((group) => ({
    ...group,
    entries: group.entries.map((entry) => {
      if (entry.actions === undefined) {
        return entry;
      }
      if (entry.descKey === 'help.key.pan') {
        if (isDefaultPanFamily(resolved)) {
          return { ...entry, keys: 'WASD / Arrows' };
        }
        const primary = entry.actions
          .map((id) => formatPrimaryChord(resolved.byAction.get(id) ?? []))
          .filter((s) => s.length > 0);
        return { ...entry, keys: primary.join('/') };
      }
      if (entry.descKey === 'help.key.rotate_camera') {
        const primary = entry.actions
          .map((id) => formatPrimaryChord(resolved.byAction.get(id) ?? []))
          .filter((s) => s.length > 0);
        return { ...entry, keys: primary.join(' / ') };
      }
      if (
        entry.descKey === 'help.key.squad_select' ||
        entry.descKey === 'help.key.squad_create' ||
        entry.descKey === 'help.key.build_category'
      ) {
        return { ...entry, keys: formatActionGroupKeys(resolved, entry.actions) };
      }
      const chords = entry.actions.flatMap((id) => {
        const list = resolved.byAction.get(id) ?? [];
        return entry.actions !== undefined && entry.actions.length > 1
          ? list[0] !== undefined
            ? [list[0]]
            : []
          : list;
      });
      return { ...entry, keys: formatChords(chords) };
    }),
  }));
}

export const MOUSE_GESTURE_ENTRIES: readonly {
  readonly groupKey: string;
  readonly keys: string;
  readonly descKey: string;
}[] = [
  { groupKey: 'help.group.global', keys: 'MMB / Alt+Drag', descKey: 'help.key.orbit_camera' },
  { groupKey: 'help.group.global', keys: 'Shift+MMB', descKey: 'help.key.grab_pan' },
  { groupKey: 'help.group.command', keys: 'Right-click', descKey: 'help.key.move' },
  { groupKey: 'help.group.command', keys: 'Ctrl+Right-click', descKey: 'help.key.guard' },
  { groupKey: 'help.group.build', keys: 'Shift+Click', descKey: 'help.key.place_blueprint' },
  { groupKey: 'help.group.logistics', keys: 'Shift+Click', descKey: 'help.key.road_toggle_link' },
];
