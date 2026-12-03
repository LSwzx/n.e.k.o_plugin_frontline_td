import { createRoot } from 'react-dom/client';
import '../i18n';
import '../ui/styles/tokens.css';
import '../ui/styles/base.css';
import { useCameraStore } from '../client/camera-store';
import { cursorState } from '../client/cursor';
import { getCapture } from '../client/capture-mode';
import { makeIsHostile } from '../client/hostility';
import { IntentContext } from '../client/intent';
import { useInteractionStore } from '../client/interaction-store';
import { useKeybindingStore } from '../client/keybinding-store';
import { clearTransientInput, installOverlayPauseBridge } from '../client/overlay-pause';
import { useOverlayStore } from '../client/overlay-store';
import { hydratePreferences } from '../client/preferences';
import { useRuntimeStore } from '../client/runtime-store';
import { resetClientState } from '../client/session';
import { createSimClient } from '../client/sim-client';
import { loadContent, type ResolvedMap } from '../content/index';
import { createLocalPreferencesStorage } from '../host/storage';
import { installVisibilityPause } from '../host/visibility';
import { installKeyboard } from '../input/keyboard';
import { createPanTracker, installPanTracking } from '../input/pan';
import { assaultEnded, defaultSetup } from '../modes/assault/index';
import type { MatchSetup } from '../protocol/index';
import { App } from './App';
import { createIntentRouter } from './dispatch';

function renderBootFailure(err: unknown): void {
  const target: HTMLElement = document.getElementById('root') ?? document.body;
  const box = document.createElement('div');
  box.setAttribute('role', 'alert');
  box.style.cssText =
    'margin:32px auto;max-width:560px;padding:16px 20px;background:#161b20;color:#e6edf3;border:1px solid #d94a4a;border-radius:8px;font:14px/1.5 system-ui,sans-serif;';
  const title = document.createElement('strong');
  title.textContent = 'Frontline TD failed to initialize';
  const detail = document.createElement('p');
  detail.style.cssText = 'margin:8px 0 0;color:#a8b3bd;word-break:break-word;';
  detail.textContent = err instanceof Error ? err.message : String(err);
  box.append(title, detail);
  target.replaceChildren(box);
}

function boot(): void {
  const capture = getCapture();
  hydratePreferences(createLocalPreferencesStorage(), (overrides) => {
    useKeybindingStore.getState().hydrate(overrides);
  });

  const client = createSimClient(
    () => new Worker(new URL('./sim-worker.ts', import.meta.url), { type: 'module' }),
  );
  const setup = defaultSetup(capture?.seed ?? Date.now() >>> 0);
  client.start(setup);
  const isHostile = makeIsHostile(setup.relations);

  const db = loadContent();
  const map: ResolvedMap = (() => {
    const mapId = setup.mapId ?? '';
    const found = db.maps.byId(mapId);
    if (found === undefined) {
      throw new Error(`map '${mapId}' is missing from the content db`);
    }
    return found;
  })();

  function centerOnStart(next: MatchSetup): void {
    const start = next.factions[0]?.start?.units[0];
    useCameraStore
      .getState()
      .setCenter(
        start !== undefined ? { x: start.x, y: start.y } : { x: map.width / 2, y: map.height / 2 },
      );
  }
  centerOnStart(setup);

  if (capture !== null) {
    const cam = useCameraStore.getState();
    if (capture.cameraMode === 'tactical') {
      cam.setMode('tactical', false);
    }
    if (capture.center === 'map') {
      cam.setCenter({ x: map.width / 2, y: map.height / 2 });
    }
    if (capture.zoom !== null) {
      cam.setZoom(capture.zoom);
    }
    if (capture.interactionMode !== 'command') {
      useInteractionStore.getState().setMode(capture.interactionMode);
    }
  }

  const panTracker = createPanTracker(() => useKeybindingStore.getState().resolved.pan);
  let webglContextLost = false;
  let unsubWebglEsc: (() => void) | null = null;
  let cancelCanvasPointer: (() => void) | null = null;

  const registerPointerCancel = (cancel: (() => void) | null): void => {
    cancelCanvasPointer = cancel;
  };
  const cancelActivePointer = (): void => {
    cancelCanvasPointer?.();
  };

  const isMatchEnded = (): boolean => {
    const latest = client.snapshots().latest;
    return latest !== null && assaultEnded(latest);
  };
  const isGameInputBlocked = (): boolean =>
    useOverlayStore.getState().hasInputBlocker() || isMatchEnded() || webglContextLost;

  const pauseBridge = installOverlayPauseBridge({
    client,
    panTracker,
    onInputBlocked: cancelActivePointer,
  });

  const handleContextLost = (): void => {
    webglContextLost = true;
    pauseBridge.cancelAutoResume();
    clearTransientInput(panTracker);
    cancelActivePointer();
    useOverlayStore.getState().closeAll(true);
    if (unsubWebglEsc === null) {
      unsubWebglEsc = useOverlayStore.getState().registerEscapeInterceptor(() => true);
    }
  };
  const handleContextRestored = (): void => {
    webglContextLost = false;
    unsubWebglEsc?.();
    unsubWebglEsc = null;
  };

  let wasEnded = false;
  client.subscribe(() => {
    const ended = isMatchEnded();
    if (ended && !wasEnded) {
      pauseBridge.cancelAutoResume();
      clearTransientInput(panTracker);
      cancelActivePointer();
      useOverlayStore.getState().closeAll(true);
    }
    wasEnded = ended;
  });

  const router = createIntentRouter({
    client,
    db,
    isMatchEnded,
    onRestart: () => {
      restart();
    },
  });

  installKeyboard(
    window,
    () => useInteractionStore.getState().mode,
    router.dispatch,
    (held) => {
      cursorState.setShift(held);
    },
    () => useKeybindingStore.getState().resolved,
    isGameInputBlocked,
  );
  installPanTracking(window, panTracker, isGameInputBlocked);
  // Auto-pause when the tab hides; never auto-resumes (M3 E5 / ADR 0032).
  installVisibilityPause(document, () => {
    pauseBridge.onVisibilityHidden();
    clearTransientInput(panTracker);
    cancelActivePointer();
    if (useRuntimeStore.getState().stats?.paused === false) {
      client.setSpeedIndex(0);
    }
  });

  const container = document.getElementById('root');
  if (container === null) {
    throw new Error('missing #root element');
  }
  const root = createRoot(container);

  let matchKey = 0;
  const restart = (): void => {
    const next = defaultSetup(Date.now() >>> 0);
    wasEnded = false;
    webglContextLost = false;
    unsubWebglEsc?.();
    unsubWebglEsc = null;
    pauseBridge.onRestart();
    resetClientState();
    clearTransientInput(panTracker);
    cancelActivePointer();
    router.resetLastDigit();
    client.restart(next);
    centerOnStart(next);
    matchKey += 1;
    render();
  };
  function render(): void {
    // Why Not <StrictMode>: React 19 dev double-mount re-runs useEffect cleanups
    // without re-running useMemo, disposing live Three.js GPU objects (see render/use-gpu-resource.ts).
    root.render(
      <IntentContext.Provider value={router}>
        <App
          key={matchKey}
          client={client}
          db={db}
          map={map}
          panTracker={panTracker}
          onRestart={restart}
          isHostile={isHostile}
          isInputBlocked={isGameInputBlocked}
          onPointerCancelReady={registerPointerCancel}
          onContextLost={handleContextLost}
          onContextRestored={handleContextRestored}
        />
      </IntentContext.Provider>,
    );
  }
  render();
}

try {
  boot();
} catch (err) {
  renderBootFailure(err);
}
