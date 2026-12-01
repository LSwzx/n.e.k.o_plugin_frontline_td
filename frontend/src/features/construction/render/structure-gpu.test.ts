import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadContent } from '../../../content/index';
import { toFactionId } from '../../../core/index';
import { InstanceWriter } from '../../../render/instance-writer';
import { VISUAL } from '../../../render/theme/index';
import {
  STATE_BLUEPRINT,
  STATE_OPERATIONAL,
  STATE_WAITING,
  type ConstructionStructures,
} from '../protocol';
import { ACTIVE_STRUCTURE_GLYPHS } from './structure-glyphs';
import {
  commitDimAttr,
  commitMeshBuffers,
  makeGlyphCounts,
  makeSilhouetteCounts,
  makeStructCache,
  rebuildStructuresFull,
  resolveGlyphOpacity,
} from './structure-gpu';
import { STRUCTURE_SILHOUETTES, type StructureSilhouette } from '../content';

describe('structure-gpu buffer commits', () => {
  it('hides mesh and skips upload ranges when count is 0', () => {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshBasicMaterial();
    const mesh = new THREE.InstancedMesh(geo, mat, 8);
    mesh.setColorAt(0, new THREE.Color('#ffffff'));
    mesh.visible = true;
    const matVer = mesh.instanceMatrix.version;
    const colVer = mesh.instanceColor?.version ?? 0;

    commitMeshBuffers(mesh, 0);

    expect(mesh.count).toBe(0);
    expect(mesh.visible).toBe(false);
    expect(mesh.instanceMatrix.version).toBe(matVer);
    expect(mesh.instanceColor?.version).toBe(colVer);
  });

  it('shows mesh and sets bounded updateRanges when count > 0', () => {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshBasicMaterial();
    const mesh = new THREE.InstancedMesh(geo, mat, 8);
    mesh.setColorAt(0, new THREE.Color('#ffffff'));
    mesh.visible = false;

    commitMeshBuffers(mesh, 3);

    expect(mesh.count).toBe(3);
    expect(mesh.visible).toBe(true);
    expect(mesh.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 48 }]);
    expect(mesh.instanceColor?.updateRanges).toEqual([{ start: 0, count: 9 }]);
  });

  it('commits aDim updateRange only when count > 0', () => {
    const attr = new THREE.InstancedBufferAttribute(new Float32Array(8), 1);
    const ver0 = attr.version;
    commitDimAttr(attr, 0);
    expect(attr.version).toBe(ver0);

    commitDimAttr(attr, 5);
    expect(attr.updateRanges).toEqual([{ start: 0, count: 5 }]);
    expect(attr.version).toBe(ver0 + 1);
  });

  it('resolves glyph opacity across tactical and spectate pitch angles', () => {
    expect(resolveGlyphOpacity('tactical', 30)).toBeCloseTo(0.94, 4);
    expect(resolveGlyphOpacity('spectate', 20)).toBeCloseTo(0.45, 4);
    expect(resolveGlyphOpacity('spectate', 70)).toBeCloseTo(0.72, 4);
  });

  it('fits foundation pads inside logical footprints and aligns blueprint/waiting X/Z scale', () => {
    expect(VISUAL.pad.margin).toBeLessThanOrEqual(0);
    const db = loadContent();
    const turret = db.structures.byId('frontline_td:turret');
    if (turret === undefined) {
      throw new Error('turret missing');
    }
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshBasicMaterial();
    const silRefs = {} as Record<StructureSilhouette, THREE.InstancedMesh>;
    for (const s of STRUCTURE_SILHOUETTES) {
      silRefs[s] = new THREE.InstancedMesh(geo, mat, 8);
    }
    const glyphRefs = {} as Record<(typeof ACTIVE_STRUCTURE_GLYPHS)[number], THREE.InstancedMesh>;
    for (const g of ACTIVE_STRUCTURE_GLYPHS) {
      glyphRefs[g] = new THREE.InstancedMesh(geo, mat, 8);
    }
    const bpMesh = new THREE.InstancedMesh(geo, mat, 8);
    const waitMesh = new THREE.InstancedMesh(geo, mat, 8);
    const padMesh = new THREE.InstancedMesh(geo, mat, 8);

    const channel: ConstructionStructures = {
      handles: Float64Array.from([1, 2, 3]),
      kind: Uint16Array.from([turret.index, turret.index, turret.index]),
      x: Uint16Array.from([4, 5, 6]),
      y: Uint16Array.from([4, 4, 4]),
      faction: Uint16Array.from([1, 1, 1]),
      state: Uint8Array.from([STATE_BLUEPRINT, STATE_WAITING, STATE_OPERATIONAL]),
      progressBp: Uint16Array.from([0, 0, 10000]),
      hpBp: Uint16Array.from([10000, 10000, 10000]),
      paidCostBp: Uint32Array.from([10000, 10000, 10000]),
    };

    rebuildStructuresFull(
      channel,
      toFactionId(1),
      new Float32Array(64 * 64),
      64,
      64,
      db,
      undefined,
      8,
      0.04,
      VISUAL.pad.margin,
      VISUAL.pad.height,
      1.2,
      0,
      silRefs,
      glyphRefs,
      {},
      bpMesh,
      waitMesh,
      null,
      padMesh,
      makeSilhouetteCounts(),
      makeGlyphCounts(),
      new InstanceWriter(),
      new THREE.Color(),
      makeStructCache(),
    );

    const extractXZ = (mesh: THREE.InstancedMesh) => {
      const m = new THREE.Matrix4();
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      mesh.getMatrixAt(0, m);
      m.decompose(pos, quat, scale);
      return { sx: scale.x, sz: scale.z };
    };
    const bpScale = extractXZ(bpMesh);
    const waitScale = extractXZ(waitMesh);
    const padScale = extractXZ(padMesh);
    expect(padScale.sx).toBeLessThanOrEqual(turret.footprint.w);
    expect(padScale.sz).toBeLessThanOrEqual(turret.footprint.h);
    expect(bpScale.sx).toBeCloseTo(padScale.sx, 5);
    expect(waitScale.sx).toBeCloseTo(padScale.sx, 5);
  });
});
