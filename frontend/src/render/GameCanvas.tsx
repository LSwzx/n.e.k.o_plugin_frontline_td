// Game canvas (M2 C2 + M3 D): an R3F <Canvas> filling the viewport
// behind the HUD, plus the input bridge that registers the
// canvas-dependent half of the app intent router (render/input-dispatch.ts).
// Feature scene layers come in via the `layers` prop (ADR 0062) — the
// shell owns only lighting, background, camera, selection, input and post.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { useBoxStore } from '../client/box-store';
import { isCaptureMode, renderNowMs } from '../client/capture-mode';
import type { CanvasIntentHandlerDef } from '../client/canvas-input';
import { useInteractionStore } from '../client/interaction-store';
import { useIntentRouter, type IntentRouter } from '../client/intent';
import { useOverlayStore } from '../client/overlay-store';
import { useRuntimeStore } from '../client/runtime-store';
import type { SimClient } from '../client/sim-client';
import { useSelectionStore } from '../client/selection-store';
import { useUiStore } from '../client/ui-store';
import { terrainY } from '../client/world';
import type { ContentDb, ResolvedMap } from '../content/index';
import type { Snapshot } from '../core/index';
import type { Intent } from '../input/intents';
import type { PanTracker } from '../input/pan';
import { installPointer } from '../input/pointer';
import styles from './GameCanvas.module.css';
import { CameraRig } from './camera/CameraRig';
import { activeSceneCameraRef, effectComposerRef } from './composer-ref';
import { installGpuInstrumentation, type GpuInstrumentation } from './gpu-instrument';
import { createCoverUniforms } from './cover-uniforms';
import type { SceneContext, SceneLayerDef } from './scene';
import { createFogUniforms } from './shaders';
import { makeDispatch } from './input-dispatch';
import {
  isSoftwareRenderer,
  PostEffects,
  SceneLighting,
  ThemeBackground,
  VISUAL,
} from './theme/index';

const BACKGROUND = '#0c0f11';
const MARKER_COLOR = VISUAL.markers.move;

export interface GameCanvasProps {
  client: SimClient;
  db: ContentDb;
  map: ResolvedMap;
  layers: readonly SceneLayerDef[];
  canvasIntents: ReadonlyMap<Intent['kind'], CanvasIntentHandlerDef>;
  // Terrain height layer reader — supplied by features/terrain (ADR 0062).
  readHeights: (snapshot: Snapshot | null) => ArrayLike<number> | null;
  panTracker: PanTracker;
  // Hostility from the match relations (observer, faction) → bool.
  isHostile: (observer: number, faction: number) => boolean;
  // External input blocker (overlays, match end, WebGL context loss).
  isInputBlocked?: (() => boolean) | undefined;
  // Registers the active canvas pointer cancel hook so app-level blockers
  // can immediately release pointer capture and abort in-flight drags.
  onPointerCancelReady?: ((cancel: (() => void) | null) => void) | undefined;
  // App-level WebGL context loss/restore lifecycle callbacks.
  onContextLost?: (() => void) | undefined;
  onContextRestored?: (() => void) | undefined;
}

// Capture mode (?capture=): counts rendered frames so tooling/shots.ts
// waits on a fixed frame count — SwiftShader renders only a few fps, so
// a wall-clock wait catches partially-settled GPU state instead of the
// converged scene.
function CaptureProbe() {
  const frames = useRef(0);
  useFrame(() => {
    frames.current += 1;
    (globalThis as { __ftdFrames?: number }).__ftdFrames = frames.current;
  });
  return null;
}

// Render-cost readout for the dev DebugPanel: rolling frame time plus
// the previous rendered frame's gl.info counters, published to the UI
// store ~2x a second. While mounted it also installs the GPU pass
// instrumentation (render/gpu-instrument.ts): info.autoReset is off, so
// the counters below cover exactly one rendered frame.
const PERF_WINDOW_MS = 500;

function publishPerfStats(
  gl: THREE.WebGLRenderer,
  instr: GpuInstrumentation | null,
  frames: number,
  ms: number,
): void {
  const info = gl.info;
  const frameMs = ms / frames;
  const fps = ms > 0 ? Math.round((frames * 1000) / ms) : 0;
  useUiStore.getState().setRenderStats({
    fps,
    frameMs,
    drawCalls: info.render.calls,
    triangles: info.render.triangles,
    lines: info.render.lines,
    points: info.render.points,
    programs: info.programs?.length ?? 0,
    geometries: info.memory.geometries,
    textures: info.memory.textures,
  });
  if (instr !== null) {
    const ctx = gl.getContext();
    const dbg = ctx.getExtension('WEBGL_debug_renderer_info');
    const rendererName = String(ctx.getParameter(dbg?.UNMASKED_RENDERER_WEBGL ?? ctx.RENDERER));
    const buffer = gl.getDrawingBufferSize(new THREE.Vector2());
    const snap = instr.profiler.snapshot();
    useUiStore.getState().setGpuStats({
      available: snap.available,
      renderer: rendererName,
      bufferWidth: buffer.x,
      bufferHeight: buffer.y,
      dpr: gl.getPixelRatio(),
      totalMs: snap.totalMs,
      labels: snap.labels.map((l) => ({ label: l.label, ms: l.ms, calls: l.calls })),
    });
  }
}

function PerfProbe() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const gpuPerObject = useUiStore((s) => s.gpuPerObject);
  const acc = useRef({ initialized: false, frames: 0, ms: 0 });
  const instr = useRef<GpuInstrumentation | null>(null);
  useEffect(() => {
    const installed = installGpuInstrumentation(gl, () => effectComposerRef.current, scene, {
      perObject: useUiStore.getState().gpuPerObject,
    });
    instr.current = installed;
    return () => {
      installed.uninstall();
      instr.current = null;
      useUiStore.getState().setRenderStats(null);
      useUiStore.getState().setGpuStats(null);
    };
  }, [gl, scene]);
  useEffect(() => {
    instr.current?.setPerObject(gpuPerObject);
  }, [gpuPerObject]);
  // Frame begin runs before every other subscriber; frame end runs after
  // EffectComposer's render (priority 1) so gl.info covers the whole frame.
  // Because any positive-priority subscriber disables R3F's built-in render,
  // explicitly render when EffectComposer is absent (software WebGL fallback).
  useFrame(() => {
    instr.current?.beginFrame();
  }, -1000);
  useFrame((state, delta) => {
    if (effectComposerRef.current === null) {
      state.gl.render(state.scene, activeSceneCameraRef.current ?? state.camera);
    }
    instr.current?.endFrame();
    const a = acc.current;
    a.frames += 1;
    a.ms += delta * 1000;
    if (!a.initialized || a.ms >= PERF_WINDOW_MS) {
      publishPerfStats(state.gl, instr.current, a.frames, a.ms);
      a.initialized = true;
      a.frames = 0;
      a.ms = 0;
    }
  }, 1000);
  return null;
}

// Inside <Canvas>: pointer events feed the app-level router; the router
// forwards canvas-dependent intents back into the handler registered
// here (ray casts need the live camera). Register/unregister on mount.
function InputBridge({
  ctx,
  router,
  canvasIntents,
  isBlocked,
  onPointerCancelReady,
}: {
  ctx: SceneContext;
  // Prop-drilled: React context does not cross the <Canvas> boundary.
  router: IntentRouter;
  canvasIntents: ReadonlyMap<Intent['kind'], CanvasIntentHandlerDef>;
  isBlocked: () => boolean;
  onPointerCancelReady: (cancel: (() => void) | null) => void;
}) {
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera);
  const cameraRef = useRef(camera);
  useEffect(() => {
    cameraRef.current = camera;
  }, [camera]);
  const isBlockedRef = useRef(isBlocked);
  useEffect(() => {
    isBlockedRef.current = isBlocked;
  }, [isBlocked]);
  const onPointerCancelReadyRef = useRef(onPointerCancelReady);
  useEffect(() => {
    onPointerCancelReadyRef.current = onPointerCancelReady;
  }, [onPointerCancelReady]);
  const size = useThree((s) => s.size);
  const { client, db, heights } = ctx;
  useEffect(() => {
    const el = gl.domElement;
    const dispatch = makeDispatch(
      {
        client,
        db,
        map: ctx.map,
        heights,
        isHostile: ctx.isHostile,
        camera: () => cameraRef.current,
        size,
        rect: () => el.getBoundingClientRect(),
      },
      canvasIntents,
    );
    router.setCanvasHandler(dispatch);
    const pointer = installPointer(
      el,
      router.dispatch,
      (box) => {
        useBoxStore.getState().setBox(box);
      },
      (event) => ({ x: event.clientX, y: event.clientY }),
      {
        getContext: () => {
          const s = useInteractionStore.getState();
          return { mode: s.mode, tool: s.tool.kind };
        },
        isBlocked: () => isBlockedRef.current(),
      },
    );
    onPointerCancelReadyRef.current(pointer.cancel);
    return () => {
      onPointerCancelReadyRef.current(null);
      pointer.detach();
      router.setCanvasHandler(null);
    };
  }, [gl, size, client, db, heights, ctx.map, ctx.isHostile, canvasIntents, router]);

  return null;
}

// Short-lived ring at the last move-command target.
function MoveMarker({ ctx }: { ctx: SceneContext }) {
  const { heights } = ctx;
  const { width: mapWidth, height: mapHeight } = ctx.map.grid;
  const marker = useSelectionStore((s) => s.moveMarker);
  const ref = useRef<THREE.Mesh>(null);
  const material = useRef<THREE.MeshBasicMaterial>(null);

  useFrame(() => {
    if (ref.current === null || material.current === null || marker === null) {
      return;
    }
    const age = renderNowMs() - marker.at;
    const life = 900;
    material.current.opacity = Math.max(0, 1 - age / life);
    ref.current.visible = age >= 0 && age < life;
  });

  if (marker === null) {
    return null;
  }
  const y = terrainY(heights, mapWidth, mapHeight, marker.x, marker.y);
  return (
    <mesh
      ref={ref}
      position={[marker.x, y + 0.065, marker.y]}
      rotation={[-Math.PI / 2, 0, 0]}
      frustumCulled={false}
    >
      <ringGeometry args={[0.4, 0.55, 24]} />
      <meshBasicMaterial
        ref={material}
        color={MARKER_COLOR}
        transparent
        depthWrite={false}
        side={THREE.DoubleSide}
      />
    </mesh>
  );
}

// Handles WebGL context loss/restoration on the active R3F canvas:
// prevents default browser abandonment, pauses a running match on loss,
// and triggers a clean Canvas remount once the context is restored.
function ContextLossBridge({
  client,
  onLost,
  onRestored,
}: {
  client: SimClient;
  onLost: () => void;
  onRestored: () => void;
}) {
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    const el = gl.domElement;
    const handleLost = (event: Event): void => {
      event.preventDefault();
      if (useRuntimeStore.getState().stats?.paused === false) {
        client.setSpeedIndex(0);
      }
      onLost();
    };
    const handleRestored = (): void => {
      onRestored();
    };
    el.addEventListener('webglcontextlost', handleLost);
    el.addEventListener('webglcontextrestored', handleRestored);
    return () => {
      el.removeEventListener('webglcontextlost', handleLost);
      el.removeEventListener('webglcontextrestored', handleRestored);
    };
  }, [gl, client, onLost, onRestored]);
  return null;
}

export function GameCanvas({
  client,
  db,
  map,
  layers,
  canvasIntents,
  readHeights,
  panTracker,
  isHostile,
  isInputBlocked,
  onPointerCancelReady,
  onContextLost,
  onContextRestored,
}: GameCanvasProps) {
  const { t } = useTranslation();
  const router = useIntentRouter();
  const [docHidden, setDocHidden] = useState(() =>
    typeof document !== 'undefined' ? document.hidden : false,
  );
  const [contextLost, setContextLost] = useState(false);
  const contextLostRef = useRef(false);
  const pointerCancelRef = useRef<(() => void) | null>(null);
  const [canvasKey, setCanvasKey] = useState(0);
  const [softwareGl, setSoftwareGl] = useState(false);

  useEffect(() => {
    const onVisibilityChange = (): void => {
      setDocHidden(document.hidden);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  useEffect(() => {
    let prevBlocked = useOverlayStore.getState().hasInputBlocker();
    return useOverlayStore.subscribe(() => {
      const nextBlocked = useOverlayStore.getState().hasInputBlocker();
      if (!prevBlocked && nextBlocked) {
        pointerCancelRef.current?.();
      }
      prevBlocked = nextBlocked;
    });
  }, []);

  const handlePointerCancelReady = useCallback(
    (cancel: (() => void) | null): void => {
      pointerCancelRef.current = cancel;
      onPointerCancelReady?.(cancel);
    },
    [onPointerCancelReady],
  );

  const isPointerBlocked = useCallback((): boolean => {
    return (
      contextLostRef.current ||
      useOverlayStore.getState().hasInputBlocker() ||
      isInputBlocked?.() === true
    );
  }, [isInputBlocked]);

  const handleContextLost = useCallback((): void => {
    contextLostRef.current = true;
    pointerCancelRef.current?.();
    setContextLost(true);
    onContextLost?.();
  }, [onContextLost]);
  const handleContextRestored = useCallback((): void => {
    contextLostRef.current = false;
    setContextLost(false);
    setCanvasKey((k) => k + 1);
    onContextRestored?.();
  }, [onContextRestored]);

  // Wait for the first snapshot (terrain layers + observer) before
  // mounting the scene content.
  const [ready, setReady] = useState(() => {
    const latest = client.snapshots().latest;
    return latest !== null && readHeights(latest) !== null;
  });
  useEffect(() => {
    if (ready) {
      return;
    }
    let cancelled = false;
    let unsub: (() => void) | null = null;
    const check = (): void => {
      if (cancelled) {
        return;
      }
      const latest = client.snapshots().latest;
      if (latest !== null && readHeights(latest) !== null) {
        unsub?.();
        unsub = null;
        setReady(true);
      }
    };
    unsub = client.subscribe(check);
    queueMicrotask(check);
    return () => {
      cancelled = true;
      unsub?.();
      unsub = null;
    };
  }, [client, ready, readHeights]);

  const grid = map.grid;
  const snapshot = ready ? client.snapshots().latest : null;
  const heights = readHeights(snapshot) ?? grid.heights;
  const fogUniforms = useMemo(() => createFogUniforms(), []);
  const coverUniforms = useMemo(() => createCoverUniforms(), []);
  const dprCap = useUiStore((s) => s.renderCost.dprCap);
  const hiddenLayers = useUiStore((s) => s.hiddenSceneLayers);
  const panelOpen = useUiStore((s) => s.debugPanelOpen);
  const perfProbe = panelOpen;
  const ctx = useMemo<SceneContext>(
    () => ({ client, db, map, heights, isHostile, fog: fogUniforms, cover: coverUniforms }),
    [client, db, map, heights, isHostile, fogUniforms, coverUniforms],
  );
  const frameloop = (!isCaptureMode() && docHidden) || contextLost ? 'never' : 'always';
  const effectiveDpr =
    dprCap > 0 ? Math.min(window.devicePixelRatio, dprCap) : softwareGl ? 0.5 : undefined;

  return (
    <div className={styles['root']}>
      {/* Why Not `demand`: Active Pause requires per-frame CameraRig damping,
          Dolly-Zoom transitions, placement ghosts, and move-marker fade, so
          frameloop stays 'always' even when paused; it switches to 'never'
          only when (!isCaptureMode() && docHidden) || contextLost. */}
      <Canvas
        key={canvasKey}
        flat
        gl={{ antialias: false }}
        frameloop={frameloop}
        style={{ background: BACKGROUND }}
        onCreated={({ gl }) => {
          setSoftwareGl(!isCaptureMode() && isSoftwareRenderer(gl.getContext()));
        }}
        {...(effectiveDpr !== undefined ? { dpr: effectiveDpr } : {})}
      >
        <ContextLossBridge
          client={client}
          onLost={handleContextLost}
          onRestored={handleContextRestored}
        />
        <SceneLighting ctx={ctx} />
        {perfProbe && <PerfProbe />}
        {ready && <ThemeBackground ctx={ctx} />}
        {ready && (
          <>
            {layers.map((layer) => (
              <group
                key={layer.id}
                visible={!hiddenLayers.has(layer.id)}
                userData={{ sceneLayerId: layer.id }}
              >
                <layer.Component ctx={ctx} />
              </group>
            ))}
            <MoveMarker ctx={ctx} />
            <InputBridge
              ctx={ctx}
              router={router}
              canvasIntents={canvasIntents}
              isBlocked={isPointerBlocked}
              onPointerCancelReady={handlePointerCancelReady}
            />
          </>
        )}
        {(!isCaptureMode() || ready) && <CameraRig ctx={ctx} panTracker={panTracker} />}
        <PostEffects />
        {isCaptureMode() && <CaptureProbe />}
      </Canvas>
      {contextLost && (
        <div className={styles['contextOverlay']} role="alert">
          <div className={styles['contextCard']}>
            <p className={styles['contextMessage']}>{t('hud.webgl_lost')}</p>
            <button type="button" className={styles['rebuildBtn']} onClick={handleContextRestored}>
              {t('hud.webgl_rebuild')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
