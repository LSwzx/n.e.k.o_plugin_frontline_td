// Pure-Node SystemMenu markup tests (ADR 0065 / 0070): verifies Pause Hub,
// unified left-anchored Settings drawer across all 3 tabs, custom FieldSwitch,
// and Controls default collapsed squad 1-9 group via renderToStaticMarkup.
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla');
  type Creator<T> = import('zustand/vanilla').StateCreator<T>;
  const createImpl = <T,>(createState: Creator<T>) => {
    const api = createStore<T>()(createState);
    const useBound = (selector?: (s: T) => unknown): unknown =>
      selector !== undefined ? selector(api.getState()) : api.getState();
    return Object.assign(useBound, api);
  };
  return {
    create: (<T,>(createState?: Creator<T>) =>
      createState !== undefined
        ? createImpl(createState)
        : (fn: Creator<T>) => createImpl(fn)) as unknown,
  };
});

await import('../../i18n');
const { useKeybindingStore } = await import('../../client/keybinding-store');
const { useOverlayStore } = await import('../../client/overlay-store');
const { resetClientState } = await import('../../client/session');
const { useUiStore } = await import('../../client/ui-store');
const { HudShell } = await import('../HudShell');
const { SystemMenu } = await import('./SystemMenu');

describe('SystemMenu markup', () => {
  beforeEach(() => {
    resetClientState();
    useKeybindingStore.getState().resetAll();
    useUiStore.setState({ info2d: true });
  });

  it('marks HudShell inert and aria-hidden only while receded behind an overlay', () => {
    const activeHtml = renderToStaticMarkup(<HudShell primaryMode="command" receded={false} />);
    expect(activeHtml).not.toContain('inert');
    expect(activeHtml).not.toContain('aria-hidden');

    const recededHtml = renderToStaticMarkup(<HudShell primaryMode="command" receded />);
    expect(recededHtml).toContain('inert=""');
    expect(recededHtml).toContain('aria-hidden="true"');
  });

  it('renders nothing when no system overlay is open', () => {
    const html = renderToStaticMarkup(<SystemMenu onRestart={vi.fn()} mapName="proto_01" />);
    expect(html).toBe('');
  });

  it('renders Pause Hub with resume vs tactical-pause CTA and draft pill', () => {
    useOverlayStore.getState().openPause();
    useOverlayStore.getState().setWillResumeOnClose(true);
    const runningHtml = renderToStaticMarkup(
      <SystemMenu onRestart={vi.fn()} mapName="proto_01" pauseDraftCount={3} />,
    );
    expect(runningHtml).toContain('PROTO_01');
    expect(runningHtml).toContain('data-system-overlay="pause"');
    expect(runningHtml).toContain('3');

    useOverlayStore.getState().setWillResumeOnClose(false);
    const pausedHtml = renderToStaticMarkup(
      <SystemMenu onRestart={vi.fn()} mapName="proto_01" pauseDraftCount={0} />,
    );
    expect(pausedHtml).not.toBe(runningHtml);
  });

  it('renders unified left-anchored Settings drawer with accessible ARIA across all 3 tabs', () => {
    useOverlayStore.getState().openSettings('general');
    const generalHtml = renderToStaticMarkup(<SystemMenu onRestart={vi.fn()} mapName="proto_01" />);
    expect(generalHtml).toContain('data-system-overlay="settings"');
    expect(generalHtml).toContain('data-settings-nav="true"');
    expect(generalHtml).toContain('role="tablist"');
    expect(generalHtml).toContain('aria-orientation="vertical"');
    expect(generalHtml).toContain('aria-controls="settings-tabpanel"');
    expect(generalHtml).toContain('role="radiogroup"');
    expect(generalHtml).toContain('role="radio"');
    expect(generalHtml).toContain('role="switch"');
    // General reset button starts disabled while info2d matches default.
    expect(generalHtml).toMatch(/resetTextBtn[^"]*" disabled=""/);

    useUiStore.setState({ info2d: false });
    const dirtyGeneralHtml = renderToStaticMarkup(
      <SystemMenu onRestart={vi.fn()} mapName="proto_01" />,
    );
    expect(dirtyGeneralHtml).not.toMatch(/resetTextBtn[^"]*" disabled=""/);

    useOverlayStore.getState().openSettings('graphics');
    const graphicsHtml = renderToStaticMarkup(
      <SystemMenu onRestart={vi.fn()} mapName="proto_01" />,
    );
    expect(graphicsHtml).toContain('data-system-overlay="settings"');
    expect(graphicsHtml).toContain('data-settings-nav="true"');
    expect(graphicsHtml).toContain('role="switch"');
    expect(graphicsHtml).toContain('type="range"');
    expect(graphicsHtml).toContain('aria-valuetext="');

    useOverlayStore.getState().openSettings('controls');
    const controlsHtml = renderToStaticMarkup(
      <SystemMenu onRestart={vi.fn()} mapName="proto_01" />,
    );
    expect(controlsHtml).toContain('data-system-overlay="settings"');
    expect(controlsHtml).toContain('data-settings-nav="true"');
    expect(controlsHtml).toContain('aria-live="polite"');
    expect(controlsHtml).toContain('data-keybinding-action="global.pause"');
    expect(controlsHtml).toContain('data-keybinding-action="camera.pan_up"');
    expect(controlsHtml).toContain('data-keybinding-action="global.escape"');
    expect(controlsHtml).toContain('data-capture-slot="global.pause:0"');
    expect(controlsHtml).toContain('(1: Space)');
    expect(controlsHtml).toContain('aria-expanded="false"');
    expect(controlsHtml).not.toContain('data-keybinding-action="command.squad_select.1"');
    expect(controlsHtml).not.toContain('data-keybinding-action="build.category.1"');
  });
});
