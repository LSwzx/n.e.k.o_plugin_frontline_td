import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import { InstanceWriter } from '../../../render/instance-writer';
import { createFogUniforms } from '../../../render/shaders';
import {
  applyScatter,
  computeProps,
  createGrassMaterial,
  createScatterTransitionUniforms,
  propPalette,
  SCATTER_MESH_PREFIX,
  type PropKind,
} from './scatter-assets';
import { VISUAL } from '../../../render/theme/index';
import {
  createGrassGeometry,
  createOreClusterGeometry,
  createShrubGeometry,
} from './scatter-geometries';

const db = loadContent();

function surfIdx(id: string): number {
  const s = db.surfaces.byId(id);
  if (s === undefined) {
    throw new Error(`missing surface ${id}`);
  }
  return s.index;
}

describe('createScatterTransitionUniforms', () => {
  it('initializes scatter transition uniforms to visible 3D state', () => {
    const uniforms = createScatterTransitionUniforms();
    expect(uniforms.presence.value).toBe(1);
    expect(uniforms.info2d.value).toBe(0);
  });
});

describe('computeProps & applyScatter across surfaces', () => {
  it('places surface-matched props and suppresses grass/flowers on ore, water, and rock', () => {
    const grid = {
      width: 10,
      height: 1,
      surfaces: new Uint16Array([
        surfIdx('frontline_td:ground'),
        surfIdx('frontline_td:ore_field'),
        surfIdx('frontline_td:shallow_water'),
        surfIdx('frontline_td:deep_water'),
        surfIdx('frontline_td:rock'),
        surfIdx('frontline_td:forest'),
        surfIdx('frontline_td:forest'),
        surfIdx('frontline_td:forest'),
        surfIdx('frontline_td:forest'),
        surfIdx('frontline_td:forest'),
      ]),
    };
    const props = computeProps(1.0, grid, db);

    const oreCells = new Set(props.ore.map((p) => p.cell));
    expect(oreCells).toEqual(new Set([1]));

    const shrubCells = new Set(props.shrub.map((p) => p.cell));
    expect(shrubCells.size).toBeGreaterThan(0);
    for (const c of shrubCells) {
      expect(c).toBeGreaterThanOrEqual(5);
    }

    const grassCells = new Set(props.grass.map((p) => p.cell));
    expect(grassCells.has(1)).toBe(false);
    expect(grassCells.has(2)).toBe(false);
    expect(grassCells.has(3)).toBe(false);
    expect(grassCells.has(4)).toBe(false);

    const flowerCells = new Set(props.flower.map((p) => p.cell));
    for (let c = 1; c <= 9; c++) {
      expect(flowerCells.has(c)).toBe(false);
    }

    // Rock cell (4) always spawns boulders
    expect(props.stone.some((p) => p.cell === 4)).toBe(true);
    // Deep water cell (3) never spawns props
    for (const kind of Object.keys(props) as PropKind[]) {
      expect(props[kind].some((p) => p.cell === 3)).toBe(false);
    }
  });

  it('hides scatter props on occupied cells and in unexplored fog', () => {
    const grid = {
      width: 2,
      height: 1,
      surfaces: new Uint16Array([
        surfIdx('frontline_td:ore_field'),
        surfIdx('frontline_td:ore_field'),
      ]),
    };
    const props = computeProps(1.0, grid, db);
    expect(props.ore.length).toBeGreaterThanOrEqual(4);

    const group = new THREE.Group();
    const kinds: PropKind[] = ['grass', 'flower', 'stone', 'ore', 'shrub'];
    const geo = new THREE.BoxGeometry(0.1, 0.1, 0.1);
    const mat = new THREE.MeshBasicMaterial();
    for (const kind of kinds) {
      const m = new THREE.InstancedMesh(geo, mat, Math.max(1, props[kind].length));
      m.name = `${SCATTER_MESH_PREFIX}${kind}`;
      group.add(m);
    }

    const occupied = new Uint8Array([1, 0]);
    const vision = new Uint8Array([2, 2]);
    const heights = new Uint8Array([0, 0]);
    applyScatter(
      group,
      props,
      occupied,
      vision,
      heights,
      2,
      1,
      new InstanceWriter(),
      new THREE.Color(),
      1,
      null,
      0,
      0,
    );

    const oreMesh = group.getObjectByName(`${SCATTER_MESH_PREFIX}ore`) as THREE.InstancedMesh;
    const expectedCell1OreCount = props.ore.filter((p) => p.cell === 1).length;
    expect(oreMesh.count).toBe(expectedCell1OreCount);

    // Unexplored vision hides remaining cell
    vision[1] = 0;
    applyScatter(
      group,
      props,
      occupied,
      vision,
      heights,
      2,
      1,
      new InstanceWriter(),
      new THREE.Color(),
      1,
      null,
      0,
      0,
    );
    expect(oreMesh.count).toBe(0);

    // Explored gray-fog cells retain full CPU instance tint (fog dimming runs in GLSL)
    vision[1] = 2;
    applyScatter(
      group,
      props,
      occupied,
      vision,
      heights,
      2,
      1,
      new InstanceWriter(),
      new THREE.Color(),
      1,
      null,
      0,
      0,
    );
    const visColor = new THREE.Color();
    const seenColor = new THREE.Color();
    oreMesh.getColorAt(0, visColor);

    vision[1] = 1;
    applyScatter(
      group,
      props,
      occupied,
      vision,
      heights,
      2,
      1,
      new InstanceWriter(),
      new THREE.Color(),
      1,
      null,
      0,
      0,
    );
    expect(oreMesh.count).toBe(expectedCell1OreCount);
    oreMesh.getColorAt(0, seenColor);
    expect(seenColor.r).toBeCloseTo(visColor.r, 5);
    expect(seenColor.g).toBeCloseTo(visColor.g, 5);
    expect(seenColor.b).toBeCloseTo(visColor.b, 5);

    geo.dispose();
    mat.dispose();
  });

  it('builds grass clumps with unit normals and a dark-root to light-tip gradient', () => {
    const grassGeo = createGrassGeometry();
    const normAttr = grassGeo.getAttribute('normal');
    const colAttr = grassGeo.getAttribute('color');
    expect(normAttr.count).toBeGreaterThan(0);
    let minC = Infinity;
    let maxC = -Infinity;
    for (let i = 0; i < normAttr.count; i++) {
      const len = Math.hypot(normAttr.getX(i), normAttr.getY(i), normAttr.getZ(i));
      expect(len).toBeCloseTo(1, 5);
      minC = Math.min(minC, colAttr.getX(i));
      maxC = Math.max(maxC, colAttr.getX(i));
    }
    expect(minC).toBeCloseTo(0.4, 4);
    expect(maxC).toBeGreaterThan(1);
    grassGeo.dispose();
  });

  it('builds sculpted ore cluster and shrub geometries with crystal/rock vertex colors under robot height', () => {
    const oreGeo = createOreClusterGeometry();
    oreGeo.computeBoundingBox();
    const posAttr = oreGeo.getAttribute('position');
    const colAttr = oreGeo.getAttribute('color');
    expect(posAttr.count).toBeGreaterThan(0);
    expect(colAttr).toBeDefined();
    expect(colAttr.count).toBe(posAttr.count);
    expect(oreGeo.boundingBox?.max.y ?? Infinity).toBeLessThan(0.5);

    let hasDarkHostRock = false;
    let hasWarmCrystal = false;
    for (let i = 0; i < colAttr.count; i++) {
      const r = colAttr.getX(i);
      const b = colAttr.getZ(i);
      if (r <= b) {
        hasDarkHostRock = true;
      }
      if (r > b + 0.3) {
        hasWarmCrystal = true;
      }
    }
    expect(hasDarkHostRock).toBe(true);
    expect(hasWarmCrystal).toBe(true);
    oreGeo.dispose();

    const shrubGeo = createShrubGeometry();
    shrubGeo.computeBoundingBox();
    expect(shrubGeo.getAttribute('position').count).toBeGreaterThan(0);
    expect(shrubGeo.boundingBox?.max.y ?? Infinity).toBeLessThan(0.5);
    shrubGeo.dispose();
  });

  it('uses a neutral stone palette and scales interior ore outcrops larger than corner cells', () => {
    const stoneColor = new THREE.Color(propPalette(VISUAL).stone);
    const r = Math.round(stoneColor.r * 255);
    const g = Math.round(stoneColor.g * 255);
    const b = Math.round(stoneColor.b * 255);
    expect(Math.abs(r - g)).toBeLessThan(20);
    expect(Math.abs(g - b)).toBeLessThan(20);

    const oreId = surfIdx('frontline_td:ore_field');
    const grid = {
      width: 3,
      height: 3,
      surfaces: new Uint16Array(9).fill(oreId),
    };
    const props = computeProps(1.0, grid, db);
    const maxScaleForCell = (cellIndex: number) =>
      Math.max(...props.ore.filter((p) => p.cell === cellIndex).map((p) => p.scale));

    const centerMax = maxScaleForCell(4);
    const cornerMax = maxScaleForCell(0);
    expect(centerMax).toBeGreaterThan(cornerMax);

    // Irregular 5-cell L-shaped ore vein inside a 4x4 grid: inner elbow (1,2) > outer tip (3,2)
    const groundId = surfIdx('frontline_td:ground');
    const lGrid = {
      width: 4,
      height: 4,
      surfaces: new Uint16Array(16).fill(groundId),
    };
    for (const [lx, ly] of [
      [1, 0],
      [1, 1],
      [1, 2],
      [2, 2],
      [3, 2],
    ]) {
      lGrid.surfaces[(ly ?? 0) * 4 + (lx ?? 0)] = oreId;
    }
    const lProps = computeProps(1.0, lGrid, db);
    const lMaxScale = (cx: number, cy: number) =>
      Math.max(...lProps.ore.filter((p) => p.cell === cy * 4 + cx).map((p) => p.scale));
    expect(lMaxScale(1, 2)).toBeGreaterThan(lMaxScale(3, 2));
  });
});

describe('createGrassMaterial uniform binding', () => {
  it('binds shared uTime uniform directly inside onBeforeCompile without userData', () => {
    const transition = createScatterTransitionUniforms();
    const { material: mat, uTime } = createGrassMaterial(
      '#7da85c',
      createFogUniforms(),
      transition,
    );
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: '#include <common>\n#include <begin_vertex>',
      fragmentShader:
        '#include <common>\n#include <emissivemap_fragment>\n#include <opaque_fragment>\n#include <fog_fragment>',
    };
    mat.onBeforeCompile(
      shader as unknown as THREE.WebGLProgramParametersWithUniforms,
      {} as THREE.WebGLRenderer,
    );
    expect(shader.uniforms['uTime']).toBe(uTime);
    expect(mat.userData['uTime']).toBeUndefined();
    mat.dispose();
  });
});
