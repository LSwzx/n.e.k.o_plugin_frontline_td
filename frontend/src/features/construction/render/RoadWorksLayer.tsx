// Road works (M3 E3): planned-but-unbuilt project cells as dim dashed
// outlines (the paved prefix already shows via the road layer), and live
// segments as small markers whose height grows with progress. Segments
// are pickable via client/pick.ts and cancel through the shared
// selection.cancel → CancelCommand flow; damaged ones get HP bars via
// the shared HpBars collector mounted in GameCanvas.
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { SnapshotPair } from '../../../client/sim-client';
import type { HpBarSink } from '../../../render/hp-bars';
import { HpBars } from '../../../render/hp-bars';
import { InstanceWriter } from '../../../render/instance-writer';
import type { SceneLayerProps } from '../../../render/scene';
import { injectFog } from '../../../render/shaders';
import { useGpuResource } from '../../../render/use-gpu-resource';
import { terrainY } from '../../../client/world';
import { RoadWorksChannel, type RoadWorks } from '../protocol';
import { readChannel } from '../../../core/index';

const PLANNED_COLOR = '#b59a6a';
const PLANNED_OPACITY = 0.22;
const MARKER_COLOR = '#c9a35f';
const LIFT = 0.05;
const CAP = 2048;
const ATTACH_MATERIAL = 'material';

function updateRoadWorksMeshes(
  cells: THREE.InstancedMesh,
  segs: THREE.InstancedMesh,
  works: RoadWorks | undefined,
  width: number,
  height: number,
  heights: ArrayLike<number>,
  writer: InstanceWriter,
): void {
  if (works === undefined) {
    cells.count = 0;
    segs.count = 0;
    return;
  }
  const prevCells = cells.count;
  const prevSegs = segs.count;
  let n = 0;
  for (let p = 0; p < works.projects.offsets.length - 1 && n < CAP; p++) {
    const from = works.projects.offsets[p] ?? 0;
    const to = works.projects.offsets[p + 1] ?? from;
    const built = works.projects.built[p] ?? 0;
    for (let c = from + built; c < to && n < CAP; c++) {
      const cell = works.projects.cells[c] ?? 0;
      const x = (cell % width) + 0.5;
      const y = Math.floor(cell / width) + 0.5;
      writer.set(cells, n, x, terrainY(heights, width, height, x, y) + LIFT, y, 0.8, 1, 0.8);
      n += 1;
    }
  }
  cells.count = n;
  if (n > 0) {
    cells.instanceMatrix.clearUpdateRanges();
    cells.instanceMatrix.addUpdateRange(0, n * 16);
    cells.instanceMatrix.needsUpdate = true;
  } else if (prevCells > 0) {
    cells.instanceMatrix.needsUpdate = false;
  }
  let m = 0;
  for (let i = 0; i < works.segments.handles.length && m < CAP; i++) {
    const x = works.segments.x[i] ?? 0;
    const y = works.segments.y[i] ?? 0;
    const h = 0.15 + ((works.segments.progressBp[i] ?? 0) / 10000) * 0.5;
    writer.set(segs, m, x, terrainY(heights, width, height, x, y) + LIFT + h / 2, y, 0.6, h, 0.6);
    m += 1;
  }
  segs.count = m;
  if (m > 0) {
    segs.instanceMatrix.clearUpdateRanges();
    segs.instanceMatrix.addUpdateRange(0, m * 16);
    segs.instanceMatrix.needsUpdate = true;
  } else if (prevSegs > 0) {
    segs.instanceMatrix.needsUpdate = false;
  }
}

export function RoadWorksLayer({ ctx }: SceneLayerProps) {
  const { client, map, heights, fog } = ctx;
  const cellsRef = useRef<THREE.InstancedMesh>(null);
  const segsRef = useRef<THREE.InstancedMesh>(null);
  const writerRef = useRef(new InstanceWriter());
  const lastWorksRef = useRef<RoadWorks | undefined>(undefined);
  const lastHeightsRef = useRef<ArrayLike<number> | null>(null);
  const hasBuiltRef = useRef(false);
  const cellsMat = useMemo(() => {
    const mat = new THREE.MeshBasicMaterial({
      color: PLANNED_COLOR,
      transparent: true,
      opacity: PLANNED_OPACITY,
    });
    injectFog(mat, fog);
    return mat;
  }, [fog]);
  const segsMat = useMemo(() => {
    const mat = new THREE.MeshLambertMaterial({ color: MARKER_COLOR });
    injectFog(mat, fog);
    return mat;
  }, [fog]);
  useGpuResource(cellsMat);
  useGpuResource(segsMat);

  useFrame(() => {
    const cells = cellsRef.current;
    const segs = segsRef.current;
    if (cells === null || segs === null) {
      return;
    }
    const works = readChannel(client.snapshots().latest, RoadWorksChannel) ?? undefined;
    if (
      hasBuiltRef.current &&
      works === lastWorksRef.current &&
      heights === lastHeightsRef.current
    ) {
      return;
    }
    hasBuiltRef.current = true;
    lastWorksRef.current = works;
    lastHeightsRef.current = heights;
    const { width, height } = map.grid;
    updateRoadWorksMeshes(cells, segs, works, width, height, heights, writerRef.current);
  });

  return (
    <>
      <instancedMesh ref={cellsRef} args={[undefined, undefined, CAP]} frustumCulled={false}>
        <planeGeometry args={[1, 1]} rotateX={-Math.PI / 2} />
        <primitive object={cellsMat} attach={ATTACH_MATERIAL} />
      </instancedMesh>
      <instancedMesh ref={segsRef} args={[undefined, undefined, CAP]} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
        <primitive object={segsMat} attach={ATTACH_MATERIAL} />
      </instancedMesh>
    </>
  );
}

// HP-bar collector for road segments (only damaged ones render).
function roadWorksHpItems(pair: SnapshotPair, _alpha: number, sink: HpBarSink): void {
  const works = readChannel(pair.latest, RoadWorksChannel) ?? undefined;
  if (works === undefined) {
    return;
  }
  for (let i = 0; i < works.segments.handles.length; i++) {
    const bp = works.segments.hpBp[i] ?? 10000;
    if (bp >= 10000) {
      continue;
    }
    sink.push(works.segments.x[i] ?? 0, works.segments.y[i] ?? 0, 0.8, 0.7, bp);
  }
}

// Damaged-road-segment bars: feature-owned wrapper over the shared
// HpBars sink (moved out of GameCanvas in ADR 0062 step 1).
export function RoadWorksHpBars({ ctx }: SceneLayerProps) {
  return (
    <HpBars
      client={ctx.client}
      heights={ctx.heights}
      mapWidth={ctx.map.grid.width}
      mapHeight={ctx.map.grid.height}
      collect={roadWorksHpItems}
    />
  );
}
