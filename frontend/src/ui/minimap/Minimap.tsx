import { useEffect, useRef, type MouseEvent, type PointerEvent, type WheelEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { clampCenter } from '../../client/camera-math';
import { useCameraStore } from '../../client/camera-store';
import { useInteractionStore } from '../../client/interaction-store';
import { useIntentRouter } from '../../client/intent';
import { canvasToMap } from '../../client/minimap-model';
import { useOverlayStore } from '../../client/overlay-store';
import { useSelectionStore } from '../../client/selection-store';
import { useRuntimeStore } from '../../client/runtime-store';
import type { SimClient } from '../../client/sim-client';
import { useUiStore } from '../../client/ui-store';
import type { ContentDb, ResolvedMap } from '../../content/index';
import { TacticalPanel } from '../kit/index';
import styles from './Minimap.module.css';
import { isCaptureMode, renderNowMs } from '../../client/capture-mode';
import type { MinimapMarkDef, MinimapRasterDef } from './contributions';
import {
  createMinimapRenderCache,
  isMinimapAnimating,
  paintMinimapCanvas,
  type MinimapRenderCache,
} from './paint-minimap';

const DEFAULT_CSS_WIDTH = 196;
const WHEEL_ZOOM_STEP = 0.12;

function computeBackingSize(mapW: number, mapH: number): { width: number; height: number } {
  if (mapW <= 0 || mapH <= 0) {
    return { width: DEFAULT_CSS_WIDTH, height: DEFAULT_CSS_WIDTH };
  }
  return {
    width: DEFAULT_CSS_WIDTH,
    height: Math.max(1, Math.round((DEFAULT_CSS_WIDTH * mapH) / mapW)),
  };
}

function canvasPointFromEvent(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
  mapW: number,
  mapH: number,
): { x: number; y: number } | null {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  return canvasToMap(clientX - rect.left, clientY - rect.top, rect.width, rect.height, mapW, mapH);
}

export function Minimap({
  client,
  db,
  map,
  isHostile,
  rasters,
  marks,
  onMoveOrder,
}: {
  client: SimClient;
  db: ContentDb;
  map: ResolvedMap;
  isHostile: (observer: number, faction: number) => boolean;
  rasters: readonly MinimapRasterDef[];
  marks: readonly MinimapMarkDef[];
  // Move-order submission lives in features/squads; the shell supplies
  // it (ADR 0062). Guard = Ctrl/Meta held during the right-click.
  onMoveOrder?: ((x: number, y: number, guard: boolean) => void) | undefined;
}) {
  const { t } = useTranslation();
  const open = useUiStore((s) => s.minimapOpen);
  const router = useIntentRouter();
  const sectorX = useCameraStore((s) => Math.floor(s.center.x));
  const sectorY = useCameraStore((s) => Math.floor(s.center.y));

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cacheRef = useRef<MinimapRenderCache | null>(null);
  const draggingRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);

  const abortDrag = (canvas: HTMLCanvasElement | null = canvasRef.current): void => {
    draggingRef.current = false;
    const pointerId = activePointerIdRef.current;
    activePointerIdRef.current = null;
    if (canvas !== null && pointerId !== null) {
      try {
        if (canvas.hasPointerCapture(pointerId)) {
          canvas.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore synthetic events without an active pointer.
      }
    }
  };

  const backing = computeBackingSize(map.width, map.height);

  useEffect(() => {
    if (!open) {
      abortDrag();
      return;
    }

    if (cacheRef.current === null || cacheRef.current.db !== db || cacheRef.current.map !== map) {
      cacheRef.current = createMinimapRenderCache(db, map);
    }

    let rafId = 0;
    let disposed = false;

    const draw = (): void => {
      rafId = 0;
      if (disposed) {
        return;
      }
      const canvas = canvasRef.current;
      const cache = cacheRef.current;
      if (canvas === null || cache === null) {
        return;
      }
      const dpr = Math.min(4, Math.max(1, window.devicePixelRatio || 1));
      const rect = canvas.getBoundingClientRect();
      let pixelRatio = 1;
      if (rect.width > 0 && rect.height > 0) {
        const targetW = Math.max(1, Math.round(rect.width * dpr));
        const targetH = Math.max(1, Math.round(rect.height * dpr));
        if (canvas.width !== targetW) {
          canvas.width = targetW;
        }
        if (canvas.height !== targetH) {
          canvas.height = targetH;
        }
        pixelRatio = dpr;
      }
      const cam = useCameraStore.getState();
      const sel = useSelectionStore.getState();
      const snapshot = client.snapshots().latest;
      const nowMs = renderNowMs();
      const viewportAspect =
        window.innerHeight > 0 ? window.innerWidth / window.innerHeight : 16 / 9;
      paintMinimapCanvas(canvas, cache, {
        snapshot,
        db,
        isHostile,
        selected: sel.selected,
        cameraMode: cam.mode,
        cameraCenter: cam.center,
        cameraZoom: cam.zoom,
        cameraYaw: cam.yaw,
        cameraPitchOffsetDeg: cam.pitchOffsetDeg,
        viewportAspect,
        pixelRatio,
        moveMarker: sel.moveMarker,
        nowMs,
        rasters,
        marks,
      });
      if (
        isMinimapAnimating({
          moveMarker: sel.moveMarker,
          nowMs,
          snapshot,
          isHostile,
          marks,
          paused: useRuntimeStore.getState().stats?.paused === true,
          captureMode: isCaptureMode(),
        })
      ) {
        scheduleDraw();
      }
    };

    const scheduleDraw = (): void => {
      if (disposed || rafId !== 0) {
        return;
      }
      rafId = requestAnimationFrame(draw);
    };

    let prevPaused = useRuntimeStore.getState().stats?.paused === true;
    const unsubRuntime = useRuntimeStore.subscribe((state) => {
      const nextPaused = state.stats?.paused === true;
      if (nextPaused !== prevPaused) {
        prevPaused = nextPaused;
        if (!nextPaused) {
          scheduleDraw();
        }
      }
    });

    scheduleDraw();
    const unsubClient = client.subscribe(scheduleDraw);
    const unsubCamera = useCameraStore.subscribe(scheduleDraw);
    const unsubSelection = useSelectionStore.subscribe(scheduleDraw);
    const unsubOverlay = useOverlayStore.subscribe(() => {
      if (useOverlayStore.getState().hasInputBlocker()) {
        abortDrag();
      }
    });
    const onWindowBlur = (): void => {
      abortDrag();
    };
    window.addEventListener('resize', scheduleDraw);
    window.addEventListener('blur', onWindowBlur);
    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleDraw) : null;
    if (resizeObserver !== null && canvasRef.current !== null) {
      resizeObserver.observe(canvasRef.current);
    }

    return () => {
      disposed = true;
      abortDrag();
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
      }
      unsubRuntime();
      unsubClient();
      unsubCamera();
      unsubSelection();
      unsubOverlay();
      window.removeEventListener('resize', scheduleDraw);
      window.removeEventListener('blur', onWindowBlur);
      resizeObserver?.disconnect();
    };
  }, [open, client, db, map, isHostile, rasters, marks, backing.width, backing.height]);

  if (!open) {
    // Collapse/expand lives on the right rail — nothing renders here.
    return <div className={styles['collapsed']} data-testid="minimap-panel" />;
  }

  const handlePointerDown = (e: PointerEvent<HTMLCanvasElement>): void => {
    e.stopPropagation();
    if (useOverlayStore.getState().hasInputBlocker()) {
      abortDrag(e.currentTarget);
      return;
    }
    if (e.button !== 0) {
      return;
    }
    draggingRef.current = true;
    activePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without an active pointer.
    }
    const pt = canvasPointFromEvent(e.currentTarget, e.clientX, e.clientY, map.width, map.height);
    if (pt !== null) {
      useCameraStore.getState().setCenter(clampCenter(pt, map.width, map.height));
    }
  };

  const handlePointerMove = (e: PointerEvent<HTMLCanvasElement>): void => {
    e.stopPropagation();
    if (useOverlayStore.getState().hasInputBlocker()) {
      abortDrag(e.currentTarget);
      return;
    }
    if (!draggingRef.current) {
      return;
    }
    const pt = canvasPointFromEvent(e.currentTarget, e.clientX, e.clientY, map.width, map.height);
    if (pt !== null) {
      useCameraStore.getState().setCenter(clampCenter(pt, map.width, map.height));
    }
  };

  const handlePointerUp = (e: PointerEvent<HTMLCanvasElement>): void => {
    e.stopPropagation();
    if (useOverlayStore.getState().hasInputBlocker()) {
      abortDrag(e.currentTarget);
      return;
    }
    if (e.button === 0) {
      abortDrag(e.currentTarget);
      return;
    }
    if (e.button === 2) {
      if (useInteractionStore.getState().tool.kind !== 'none') {
        router.dispatch({ kind: 'tool.exit' });
        return;
      }
      if (useInteractionStore.getState().mode === 'command') {
        const pt = canvasPointFromEvent(
          e.currentTarget,
          e.clientX,
          e.clientY,
          map.width,
          map.height,
        );
        const selected = useSelectionStore.getState().selected;
        if (pt !== null && selected.size > 0) {
          onMoveOrder?.(Math.floor(pt.x), Math.floor(pt.y), e.ctrlKey || e.metaKey);
          useSelectionStore.getState().markMoveTarget(pt.x, pt.y, renderNowMs());
        }
      }
    }
  };

  const handlePointerCancel = (e: PointerEvent<HTMLCanvasElement>): void => {
    e.stopPropagation();
    abortDrag(e.currentTarget);
  };

  const handleWheel = (e: WheelEvent<HTMLCanvasElement>): void => {
    e.stopPropagation();
    if (useOverlayStore.getState().hasInputBlocker() || e.deltaY === 0) {
      return;
    }
    const pt = canvasPointFromEvent(e.currentTarget, e.clientX, e.clientY, map.width, map.height);
    const delta = Math.sign(e.deltaY) * WHEEL_ZOOM_STEP;
    const cam = useCameraStore.getState();
    cam.zoomToward(delta, pt);
    cam.setCenter(clampCenter(useCameraStore.getState().center, map.width, map.height));
  };

  const handleContextMenu = (e: MouseEvent<HTMLCanvasElement>): void => {
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className={styles['wrapper']} data-testid="minimap-panel">
      <TacticalPanel
        tone="mode"
        variant="frameless"
        className={styles['panel']}
        bodyClassName={styles['body']}
      >
        <div
          className={styles['frame']}
          data-testid="minimap-frame"
          data-sector={`${sectorX},${sectorY}`}
          style={{ aspectRatio: `${map.width} / ${map.height}` }}
        >
          <canvas
            ref={canvasRef}
            width={backing.width}
            height={backing.height}
            className={styles['canvas']}
            aria-label={t('minimap.aria_label')}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onLostPointerCapture={handlePointerCancel}
            onWheel={handleWheel}
            onContextMenu={handleContextMenu}
          />
        </div>
      </TacticalPanel>
    </div>
  );
}
