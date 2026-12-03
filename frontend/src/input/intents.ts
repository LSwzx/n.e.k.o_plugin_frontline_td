// Runtime intents produced by input handling and routed by app/dispatch
// (ADR 0048: input -> intent -> command).
export type PrimaryMode = 'command' | 'build' | 'logistics';

export type SettingsTabId = 'general' | 'graphics' | 'controls';

export type Intent =
  | { kind: 'runtime.toggle_pause' }
  | { kind: 'runtime.restart' }
  // Steps the speed index by delta over SPEED_STEPS (M4: -/= keys).
  | { kind: 'runtime.speed_step'; delta: number }
  | { kind: 'runtime.set_speed'; index: number }
  | { kind: 'pause.undo' }
  | { kind: 'dev.toggle_panel' }
  | { kind: 'camera.toggle_mode' }
  | { kind: 'camera.toggle_lock' }
  | { kind: 'camera.orbit_px'; dx: number; dy: number }
  | { kind: 'camera.pan_start'; x: number; y: number }
  | { kind: 'camera.pan_px'; prevX: number; prevY: number; x: number; y: number }
  | { kind: 'camera.reset_orientation' }
  | { kind: 'camera.zoom'; delta: number; x: number; y: number }
  | { kind: 'mode.select'; mode: PrimaryMode }
  | { kind: 'tool.exit' }
  | { kind: 'escape' }
  | { kind: 'ui.toggle_keymap_help' }
  | { kind: 'ui.open_pause_menu' }
  | { kind: 'ui.open_settings'; tab?: SettingsTabId }
  | { kind: 'ui.close_system_menu' }
  | { kind: 'overlay.toggle_logistics' }
  | { kind: 'inspector.unpin' }
  // Digit hotkeys in command mode: Ctrl+digit creates a squad from the
  // selection, bare digit selects the bound squad (double-press centres).
  | { kind: 'squad.digit'; digit: number; ctrl: boolean }
  // Digit hotkeys in build mode: selects the structure category slot (1..9).
  | { kind: 'build.category_digit'; slot: number }
  | { kind: 'build.select'; kindId: string }
  // Screen-pixel place request; the canvas dispatch converts to cells.
  | { kind: 'build.place'; x: number; y: number; blueprint: boolean }
  | { kind: 'demolish.press' }
  | { kind: 'demolish.confirm' }
  | { kind: 'demolish.click'; x: number; y: number }
  | { kind: 'selection.activate' }
  | { kind: 'selection.deactivate' }
  | { kind: 'build.rebuild_all' }
  // Road tool: R toggles the mode, Enter confirms the selection,
  // road.click comes from the pointer while road tool is active.
  | { kind: 'road.toggle' }
  | { kind: 'road.confirm' }
  | { kind: 'road.click'; x: number; y: number; additive: boolean }
  // Cursor rest position in screen pixels (hover inspection & build ghost).
  | { kind: 'cursor.move'; x: number; y: number }
  | { kind: 'cursor.leave' }
  | { kind: 'select.click'; x: number; y: number; additive: boolean }
  | { kind: 'select.box'; x0: number; y0: number; x1: number; y1: number; additive: boolean }
  | { kind: 'command.move_to'; x: number; y: number; guard: boolean };
