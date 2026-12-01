// Build ghost (ADR 0025, ADR 0050, M2B 1.5a/1.5c): pure renderer reading
// interactionStore.ghost (computed in ghost-sync.ts). Draws the chamfered
// silhouette box, per-cell red/green footprint grid, isolated
// connect/service/weapon rings, and dashed predicted node links.
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { cursorState } from '../../../client/cursor';
import { useInteractionStore } from '../../../client/interaction-store';
import type { SimClient } from '../../../client/sim-client';
import type { ContentDb, ResolvedMap, ResolvedStructure } from '../../../content/index';
import { createDashRingMaterial, type DashRingMaterial } from '../../../render/dash-ring';
import { createHoloMaterial, type HoloMaterial } from '../../../render/holo-material';
import { InstanceWriter } from '../../../render/instance-writer';
import {
  commitLineBuffer,
  commitLineDistances,
  createLineBuffer,
  type LineBuffer,
} from '../../../render/line-buffer';
import type { SceneLayerProps } from '../../../render/scene';
import { VISUAL } from '../../../render/theme/index';
import { bindGeometry, useGpuResource } from '../../../render/use-gpu-resource';
import { terrainY } from '../../../client/world';
import { WeaponRange } from '../../combat/protocol';
import { STATE_OPERATIONAL, StructuresChannel } from '../protocol';
import {
  checkRange,
  evaluateFootprintCells,
  makePlacementView,
  type PlacementRule,
} from '../rules/index';
import { createSilhouetteGeometries, type SilhouetteGeometries } from './structure-geometries';
import { commitMeshBuffers, structureKindHeight } from './structure-gpu';
import { renderNowMs } from '../../../client/capture-mode';
import {
  isContentUnlocked,
  readChannel,
  snapshotFactionStat,
  type Snapshot,
} from '../../../core/index';
import { freedHandlesForSnapshot, usePausePlanStore } from '../ui/pause-plan';

const ATTACH_MATERIAL = 'material';

const CIRCLE_SEGMENTS = 64;
const MAX_LINK_SEGS = 64;
const MAX_PENDING_GHOSTS = 64;
const MAX_PAUSE_MARKERS = 64;
const MAX_FOOTPRINT_CELLS = 25;

// Effective weapon range ring radius for a structure ghost, matching sim combat's WeaponRange scaling.
export function ghostWeaponRange(snapshot: Snapshot | null, kind: ResolvedStructure): number {
  if (kind.weapon === undefined || kind.weapon.range <= 0) {
    return 0;
  }
  return snapshotFactionStat(
    snapshot,
    snapshot?.observer ?? 0,
    WeaponRange,
    kind.weapon.range,
    kind.tags,
  );
}

interface GhostCellCache {
  snapshot: Snapshot | null;
  heights: ArrayLike<number> | null;
  kindId: string;
  x: number;
  y: number;
  code: string;
  shift: boolean;
  pending: readonly { x: number; y: number; w: number; h: number }[] | null;
  cancels: readonly number[] | null;
}

interface PauseMarkerCache {
  snapshot: Snapshot | null;
  heights: ArrayLike<number> | null;
  cancels: readonly number[] | null;
  activates: readonly number[] | null;
  deactivates: readonly number[] | null;
}

interface GhostFrameTargets {
  box: THREE.Mesh;
  cellMesh: THREE.InstancedMesh;
  connectRing: THREE.Mesh;
  serviceRing: THREE.Mesh;
  serviceDisc: THREE.Mesh;
  weaponRing: THREE.Mesh;
  links: THREE.LineSegments;
  holoMat: HoloMaterial;
  dashConnectMat: DashRingMaterial;
  dashServiceMat: DashRingMaterial;
  dashWeaponMat: DashRingMaterial;
  geos: SilhouetteGeometries;
  linkBuf: LineBuffer;
  writer: InstanceWriter;
  color: THREE.Color;
  cellScratch: Uint8Array;
  cellCache: GhostCellCache;
  client: SimClient;
  db: ContentDb;
  map: ResolvedMap;
  isHostile: (observer: number, faction: number) => boolean;
  heights: ArrayLike<number>;
  accentColor: string;
  connectColor: string;
  warnColor: string;
  invalidColor: string;
}

function updateGhostFrame(t: GhostFrameTargets): void {
  const timeSec = renderNowMs() / 1000;
  t.holoMat.uniforms.uTime.value = timeSec;
  t.dashConnectMat.uniforms.uTime.value = timeSec;
  t.dashServiceMat.uniforms.uTime.value = timeSec;
  t.dashWeaponMat.uniforms.uTime.value = timeSec;

  const interaction = useInteractionStore.getState();
  const kindId = interaction.tool.kind === 'place' ? interaction.tool.structureKindId : null;
  const kind = kindId === null ? undefined : t.db.structures.byId(kindId);
  const snapshot = t.client.snapshots().latest;
  const ghost = interaction.ghost;
  if (kind === undefined || snapshot === null || ghost === null) {
    t.box.visible = false;
    t.cellMesh.visible = false;
    t.cellCache.snapshot = null;
    t.connectRing.visible = false;
    t.serviceRing.visible = false;
    t.serviceDisc.visible = false;
    t.weaponRing.visible = false;
    t.links.visible = false;
    return;
  }

  t.box.visible = true;
  const w = kind.footprint.w;
  const h = kind.footprint.h;
  const tx = ghost.x;
  const ty = ghost.y;
  const canClick = ghost.code === 'ok' || ghost.code === 'units_in_way';
  const shift = cursorState.shift();
  const plan = usePausePlanStore.getState();
  const pending = plan.placements;
  const mapWidth = t.map.grid.width;
  const mapHeight = t.map.grid.height;

  const cache = t.cellCache;
  if (
    cache.snapshot !== snapshot ||
    cache.heights !== t.heights ||
    cache.kindId !== kind.id ||
    cache.x !== tx ||
    cache.y !== ty ||
    cache.code !== ghost.code ||
    cache.shift !== shift ||
    cache.pending !== pending ||
    cache.cancels !== plan.cancels
  ) {
    const freedHandles = freedHandlesForSnapshot(snapshot, snapshot.observer, plan.cancels);
    const view = makePlacementView(
      t.db,
      t.map,
      snapshot,
      snapshot.observer,
      (f) => t.isHostile(snapshot.observer, f),
      pending,
      { blueprint: shift, freedHandles },
    );
    const rule: PlacementRule = {
      w,
      h,
      node: kind.node !== undefined,
      connect: kind.node?.connect ?? 0,
      requiresDeposit: kind.requiresDeposit ?? -1,
    };
    const unlocked = isContentUnlocked(snapshot, kind.requiresUnlock);
    const rangeOk = shift || checkRange(rule, tx, ty, view) === 'ok';
    const count = evaluateFootprintCells(
      rule,
      tx,
      ty,
      view,
      snapshot,
      { blueprint: shift, unlocked, rangeOk },
      t.cellScratch,
    );
    let idx = 0;
    for (let dy = 0; dy < h && idx < count; dy++) {
      for (let dx = 0; dx < w && idx < count; dx++) {
        const cxCell = tx + dx + 0.5;
        const cyCell = ty + dy + 0.5;
        const cellY = terrainY(t.heights, mapWidth, mapHeight, cxCell, cyCell) + 0.095;
        t.writer.setFlat(t.cellMesh, idx, cxCell, cellY, cyCell, 1, 1);
        const cellVal = t.cellScratch[idx];
        t.color.set(cellVal === 1 ? t.connectColor : cellVal === 2 ? t.warnColor : t.invalidColor);
        t.cellMesh.setColorAt(idx, t.color);
        idx += 1;
      }
    }
    commitMeshBuffers(t.cellMesh, idx);
    cache.snapshot = snapshot;
    cache.heights = t.heights;
    cache.kindId = kind.id;
    cache.x = tx;
    cache.y = ty;
    cache.code = ghost.code;
    cache.shift = shift;
    cache.pending = pending;
    cache.cancels = plan.cancels;
  } else {
    t.cellMesh.visible = t.cellMesh.count > 0;
  }

  const cx = tx + w / 2;
  const cy = ty + h / 2;
  const groundY = terrainY(t.heights, mapWidth, mapHeight, cx, cy);
  const height = structureKindHeight(t.db, kind.index);
  bindGeometry(t.box, t.geos[kind.visual.silhouette]);
  t.box.position.set(cx, groundY, cy);
  t.box.scale.set(w * 0.92, height, h * 0.92);
  t.holoMat.uniforms.uBad.value = canClick ? 0 : 1;

  const hasNode = kind.node !== undefined;
  t.connectRing.visible = hasNode;
  if (kind.node !== undefined) {
    // Connect radius is stored in cost units (cells × 10).
    const radius = kind.node.connect / 10;
    t.connectRing.position.set(cx, groundY + 0.06, cy);
    t.connectRing.scale.set(radius, radius, 1);

    // Dashed predicted links to own completed nodes inside the radius.
    const positions = t.linkBuf.positions;
    const channel = readChannel(snapshot, StructuresChannel) ?? undefined;
    let segs = 0;
    if (channel !== undefined) {
      for (let i = 0; i < channel.handles.length && segs < MAX_LINK_SEGS; i++) {
        if (
          (channel.faction[i] ?? 0) !== snapshot.observer ||
          (channel.state[i] ?? 0) !== STATE_OPERATIONAL
        ) {
          continue;
        }
        const other = t.db.structures.byIndex(channel.kind[i] ?? 0);
        if (other?.node === undefined) {
          continue;
        }
        const ox = (channel.x[i] ?? 0) + other.footprint.w / 2;
        const oy = (channel.y[i] ?? 0) + other.footprint.h / 2;
        const d = Math.hypot(ox - cx, oy - cy);
        if (d * 10 > Math.min(kind.node.connect, other.node.connect)) {
          continue;
        }
        const base = segs * 6;
        positions[base] = cx;
        positions[base + 1] = groundY + 0.062;
        positions[base + 2] = cy;
        positions[base + 3] = ox;
        positions[base + 4] = terrainY(t.heights, mapWidth, mapHeight, ox, oy) + 0.062;
        positions[base + 5] = oy;
        segs += 1;
      }
    }
    const vertCount = segs * 2;
    commitLineBuffer(t.linkBuf, vertCount);
    if (vertCount > 0) {
      commitLineDistances(t.linkBuf, vertCount);
    }
    t.links.visible = segs > 0;
  } else {
    t.links.visible = false;
  }

  const hasService = kind.node !== undefined && kind.node.service > 0;
  t.serviceRing.visible = hasService;
  t.serviceDisc.visible = hasService;
  if (kind.node !== undefined && kind.node.service > 0) {
    const sr = kind.node.service;
    t.serviceRing.position.set(cx, groundY + 0.059, cy);
    t.serviceRing.scale.set(sr, sr, 1);
    t.serviceDisc.position.set(cx, groundY + 0.058, cy);
    t.serviceDisc.scale.set(sr, sr, 1);
  }

  const wr = ghostWeaponRange(snapshot, kind);
  const hasWeapon = wr > 0;
  t.weaponRing.visible = hasWeapon;
  if (hasWeapon) {
    t.weaponRing.position.set(cx, groundY + 0.061, cy);
    t.weaponRing.scale.set(wr, wr, 1);
    t.dashWeaponMat.uniforms.uColor.value.set(
      canClick ? (ghost.code === 'units_in_way' ? t.warnColor : t.accentColor) : t.invalidColor,
    );
  }
}

function updatePendingGhosts(
  meshes: readonly (THREE.Mesh | null)[],
  siteHoloMat: HoloMaterial,
  blueprintHoloMat: HoloMaterial,
  markerMesh: THREE.InstancedMesh,
  markerCache: PauseMarkerCache,
  writer: InstanceWriter,
  color: THREE.Color,
  invalidColor: string,
  accentColor: string,
  warnColor: string,
  snapshot: Snapshot | null,
  db: ContentDb,
  geos: SilhouetteGeometries,
  heights: ArrayLike<number>,
  mapWidth: number,
  mapHeight: number,
  timeSec: number,
): void {
  siteHoloMat.uniforms.uTime.value = timeSec;
  siteHoloMat.uniforms.uBad.value = 0;
  blueprintHoloMat.uniforms.uTime.value = timeSec;
  blueprintHoloMat.uniforms.uBad.value = 0;
  if (snapshot === null) {
    for (const m of meshes) {
      if (m !== null) {
        m.visible = false;
      }
    }
    markerMesh.visible = false;
    markerMesh.count = 0;
    markerCache.snapshot = null;
    return;
  }
  const plan = usePausePlanStore.getState();
  const items = plan.placements;
  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    if (mesh === null || mesh === undefined) {
      continue;
    }
    const item = items[i];
    if (item === undefined) {
      mesh.visible = false;
      continue;
    }
    const kind = db.structures.byId(item.kindId);
    if (kind === undefined) {
      mesh.visible = false;
      continue;
    }
    const cx = item.x + item.w / 2;
    const cy = item.y + item.h / 2;
    const groundY = terrainY(heights, mapWidth, mapHeight, cx, cy);
    const height = structureKindHeight(db, kind.index);
    bindGeometry(mesh, geos[kind.visual.silhouette]);
    mesh.material = item.blueprint ? blueprintHoloMat : siteHoloMat;
    mesh.position.set(cx, groundY, cy);
    mesh.scale.set(item.w * 0.92, height, item.h * 0.92);
    mesh.visible = true;
  }

  if (
    markerCache.snapshot !== snapshot ||
    markerCache.heights !== heights ||
    markerCache.cancels !== plan.cancels ||
    markerCache.activates !== plan.activates ||
    markerCache.deactivates !== plan.deactivates
  ) {
    let markerIdx = 0;
    const structures = readChannel(snapshot, StructuresChannel) ?? undefined;
    if (
      structures !== undefined &&
      (plan.cancels.length > 0 || plan.activates.length > 0 || plan.deactivates.length > 0)
    ) {
      const cancelSet = new Set(plan.cancels);
      const activateSet = new Set(plan.activates);
      const deactivateSet = new Set(plan.deactivates);
      for (let i = 0; i < structures.handles.length && markerIdx < MAX_PAUSE_MARKERS; i++) {
        const h = structures.handles[i] ?? 0;
        let hex: string | null = null;
        if (cancelSet.has(h)) {
          hex = invalidColor;
        } else if (activateSet.has(h)) {
          hex = accentColor;
        } else if (deactivateSet.has(h)) {
          hex = warnColor;
        }
        if (hex === null) {
          continue;
        }
        const kind = db.structures.byIndex(structures.kind[i] ?? 0);
        if (kind === undefined) {
          continue;
        }
        const cx = (structures.x[i] ?? 0) + kind.footprint.w / 2;
        const cy = (structures.y[i] ?? 0) + kind.footprint.h / 2;
        // Sit above foundation pads (top at groundY + 0.08) so markers stay clearly visible.
        const my = terrainY(heights, mapWidth, mapHeight, cx, cy) + 0.095;
        writer.setFlat(markerMesh, markerIdx, cx, my, cy, kind.footprint.w, kind.footprint.h);
        color.set(hex);
        markerMesh.setColorAt(markerIdx, color);
        markerIdx += 1;
      }
    }
    commitMeshBuffers(markerMesh, markerIdx);
    markerCache.snapshot = snapshot;
    markerCache.heights = heights;
    markerCache.cancels = plan.cancels;
    markerCache.activates = plan.activates;
    markerCache.deactivates = plan.deactivates;
  } else {
    markerMesh.visible = markerMesh.count > 0;
  }
}

export function GhostPreview({ ctx }: SceneLayerProps) {
  const { client, db, map, heights, isHostile } = ctx;
  const theme = VISUAL;
  const boxRef = useRef<THREE.Mesh>(null);
  const cellRef = useRef<THREE.InstancedMesh>(null);
  const markerRef = useRef<THREE.InstancedMesh>(null);
  const pendingRefs = useRef<(THREE.Mesh | null)[]>([]);
  const connectRingRef = useRef<THREE.Mesh>(null);
  const serviceRingRef = useRef<THREE.Mesh>(null);
  const serviceDiscRef = useRef<THREE.Mesh>(null);
  const weaponRingRef = useRef<THREE.Mesh>(null);
  const linksRef = useRef<THREE.LineSegments>(null);
  const writerRef = useRef<InstanceWriter | null>(null);
  const colorRef = useRef<THREE.Color | null>(null);
  const cellScratchRef = useRef<Uint8Array | null>(null);
  const cellCacheRef = useRef<GhostCellCache | null>(null);
  const markerCacheRef = useRef<PauseMarkerCache | null>(null);

  const cellGeo = useMemo(() => new THREE.PlaneGeometry(0.94, 0.94), []);
  useGpuResource(cellGeo);

  const cellMat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
        toneMapped: false,
        side: THREE.DoubleSide,
      }),
    [],
  );
  useGpuResource(cellMat);

  const holoMat = useMemo(
    () => createHoloMaterial(theme.markers.accent, theme.markers.invalid),
    [theme],
  );
  useGpuResource(holoMat);

  const pendingHoloMat = useMemo(
    () => createHoloMaterial(theme.markers.service, theme.markers.invalid),
    [theme],
  );
  useGpuResource(pendingHoloMat);

  const pendingBlueprintHoloMat = useMemo(
    () => createHoloMaterial(theme.markers.accent, theme.markers.invalid),
    [theme],
  );
  useGpuResource(pendingBlueprintHoloMat);

  const markerGeo = useMemo(() => new THREE.PlaneGeometry(1.02, 1.02), []);
  useGpuResource(markerGeo);

  const markerMat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0.45,
        depthWrite: false,
        toneMapped: false,
        side: THREE.DoubleSide,
      }),
    [],
  );
  useGpuResource(markerMat);

  const dashConnectMat = useMemo(() => createDashRingMaterial(theme.markers.accent), [theme]);
  useGpuResource(dashConnectMat);

  const dashServiceMat = useMemo(() => createDashRingMaterial(theme.markers.secondary), [theme]);
  useGpuResource(dashServiceMat);

  const dashWeaponMat = useMemo(() => createDashRingMaterial(theme.markers.accent), [theme]);
  useGpuResource(dashWeaponMat);

  const geos = useMemo(
    () => createSilhouetteGeometries(theme.geometry.bevel),
    [theme.geometry.bevel],
  );
  useGpuResource(geos);

  const linkBuf = useMemo(() => createLineBuffer(MAX_LINK_SEGS * 2, false, true), []);
  useGpuResource(linkBuf.geometry);

  useFrame(() => {
    const box = boxRef.current;
    const cellMesh = cellRef.current;
    const markerMesh = markerRef.current;
    const connectRing = connectRingRef.current;
    const serviceRing = serviceRingRef.current;
    const serviceDisc = serviceDiscRef.current;
    const weaponRing = weaponRingRef.current;
    const links = linksRef.current;
    if (
      box === null ||
      cellMesh === null ||
      markerMesh === null ||
      connectRing === null ||
      serviceRing === null ||
      serviceDisc === null ||
      weaponRing === null ||
      links === null
    ) {
      return;
    }
    writerRef.current ??= new InstanceWriter();
    colorRef.current ??= new THREE.Color();
    cellScratchRef.current ??= new Uint8Array(MAX_FOOTPRINT_CELLS);
    cellCacheRef.current ??= {
      snapshot: null,
      heights: null,
      kindId: '',
      x: 0,
      y: 0,
      code: '',
      shift: false,
      pending: null,
      cancels: null,
    };
    markerCacheRef.current ??= {
      snapshot: null,
      heights: null,
      cancels: null,
      activates: null,
      deactivates: null,
    };
    updateGhostFrame({
      box,
      cellMesh,
      connectRing,
      serviceRing,
      serviceDisc,
      weaponRing,
      links,
      holoMat,
      dashConnectMat,
      dashServiceMat,
      dashWeaponMat,
      geos,
      linkBuf,
      writer: writerRef.current,
      color: colorRef.current,
      cellScratch: cellScratchRef.current,
      cellCache: cellCacheRef.current,
      client,
      db,
      map,
      isHostile,
      heights,
      accentColor: theme.markers.accent,
      connectColor: theme.markers.connect,
      warnColor: theme.markers.warn,
      invalidColor: theme.markers.invalid,
    });
    updatePendingGhosts(
      pendingRefs.current,
      pendingHoloMat,
      pendingBlueprintHoloMat,
      markerMesh,
      markerCacheRef.current,
      writerRef.current,
      colorRef.current,
      theme.markers.invalid,
      theme.markers.accent,
      theme.markers.warn,
      client.snapshots().latest,
      db,
      geos,
      heights,
      map.grid.width,
      map.grid.height,
      renderNowMs() / 1000,
    );
  });

  return (
    <group>
      <mesh ref={boxRef} geometry={geos.block} visible={false} frustumCulled={false}>
        <primitive object={holoMat} attach={ATTACH_MATERIAL} />
      </mesh>
      <instancedMesh
        ref={cellRef}
        args={[cellGeo, cellMat, MAX_FOOTPRINT_CELLS]}
        visible={false}
        frustumCulled={false}
        renderOrder={2}
      />
      <instancedMesh
        ref={markerRef}
        args={[markerGeo, markerMat, MAX_PAUSE_MARKERS]}
        visible={false}
        frustumCulled={false}
        renderOrder={3}
      />
      {Array.from({ length: MAX_PENDING_GHOSTS }, (_, i) => (
        <mesh
          key={`pending-${i}`}
          ref={(el) => {
            pendingRefs.current[i] = el;
          }}
          geometry={geos.block}
          visible={false}
          frustumCulled={false}
        >
          <primitive object={pendingHoloMat} attach={ATTACH_MATERIAL} />
        </mesh>
      ))}
      <mesh
        ref={connectRingRef}
        visible={false}
        rotation={[-Math.PI / 2, 0, 0]}
        frustumCulled={false}
      >
        <ringGeometry args={[0.8, 1, CIRCLE_SEGMENTS]} />
        <primitive object={dashConnectMat} attach={ATTACH_MATERIAL} />
      </mesh>
      <mesh
        ref={serviceRingRef}
        visible={false}
        rotation={[-Math.PI / 2, 0, 0]}
        frustumCulled={false}
      >
        <ringGeometry args={[0.8, 1, CIRCLE_SEGMENTS]} />
        <primitive object={dashServiceMat} attach={ATTACH_MATERIAL} />
      </mesh>
      <mesh
        ref={serviceDiscRef}
        visible={false}
        rotation={[-Math.PI / 2, 0, 0]}
        frustumCulled={false}
      >
        <circleGeometry args={[1, CIRCLE_SEGMENTS]} />
        <meshBasicMaterial
          color={theme.markers.accent}
          transparent
          opacity={0.05}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
      <mesh
        ref={weaponRingRef}
        visible={false}
        rotation={[-Math.PI / 2, 0, 0]}
        frustumCulled={false}
      >
        <ringGeometry args={[0.8, 1, CIRCLE_SEGMENTS]} />
        <primitive object={dashWeaponMat} attach={ATTACH_MATERIAL} />
      </mesh>
      <lineSegments
        ref={linksRef}
        geometry={linkBuf.geometry}
        visible={false}
        frustumCulled={false}
      >
        <lineDashedMaterial color={theme.markers.link} dashSize={0.5} gapSize={0.35} />
      </lineSegments>
    </group>
  );
}
