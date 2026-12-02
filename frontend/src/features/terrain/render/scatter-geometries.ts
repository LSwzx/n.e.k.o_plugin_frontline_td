// Low-poly scatter prop geometries: grass clumps, irregular rocks,
// faceted mineral crystal clusters, and compact forest shrubs.
import * as THREE from 'three';

export const U32 = 1 / 4294967296;

export function cellHash(x: number, y: number, salt: number): number {
  let h = (x * 73856093) ^ (y * 19349663) ^ (salt * 83492791);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return (h ^ (h >>> 15)) >>> 0;
}

// Irregular low-poly rock: icosahedron with deterministic per-vertex jitter
// and a flattened base so props read as stone, not dice.
export function createRockGeometry(radius: number, seed: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(radius, 0);
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const h = cellHash(i + seed, i * 7 + seed, 11) * U32;
    const h2 = cellHash(i * 3 + seed, i + seed, 13) * U32;
    const f = 0.78 + h * 0.4;
    pos.setXYZ(i, pos.getX(i) * f, pos.getY(i) * (0.62 + h2 * 0.28), pos.getZ(i) * f);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

// Grass clump: six thin tapered blades fanned around the origin,
// ~0.2–0.34 cells tall (far below a robot). Vertex colors carry a
// dark-root → light-tip gradient; wind sway displaces tips in the
// material shader by instance world position.
const GRASS_ROOT_SHADE = 0.4;
const GRASS_TIP_SHADE = 1.15;

export function createGrassGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const BLADES = 6;
  for (let i = 0; i < BLADES; i++) {
    const a = (i / BLADES) * Math.PI * 2 + i * 0.73;
    const lean = 0.16 + (i % 3) * 0.12;
    const h = 0.2 + (i % 4) * 0.045;
    const w = 0.022;
    const dx = Math.cos(a) * 0.05;
    const dz = Math.sin(a) * 0.05;
    const px = -Math.sin(a) * w;
    const pz = Math.cos(a) * w;
    const lx = Math.cos(a) * lean;
    const lz = Math.sin(a) * lean;
    const base = pos.length / 3;
    pos.push(
      dx - px,
      0,
      dz - pz,
      dx + px,
      0,
      dz + pz,
      dx + lx - px * 0.3,
      h,
      dz + lz - pz * 0.3,
      dx + lx + px * 0.3,
      h,
      dz + lz + pz * 0.3,
    );
    col.push(
      GRASS_ROOT_SHADE,
      GRASS_ROOT_SHADE,
      GRASS_ROOT_SHADE,
      GRASS_ROOT_SHADE,
      GRASS_ROOT_SHADE,
      GRASS_ROOT_SHADE,
      GRASS_TIP_SHADE,
      GRASS_TIP_SHADE,
      GRASS_TIP_SHADE,
      GRASS_TIP_SHADE,
      GRASS_TIP_SHADE,
      GRASS_TIP_SHADE,
    );
    idx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

type Vec3 = readonly [number, number, number];

function pushColoredTri(
  pos: number[],
  col: number[],
  a: Vec3,
  b: Vec3,
  c: Vec3,
  ca: Vec3,
  cb: Vec3,
  cc: Vec3,
): void {
  pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  col.push(ca[0], ca[1], ca[2], cb[0], cb[1], cb[2], cc[0], cc[1], cc[2]);
}

function appendBasaltPlinth(
  pos: number[],
  col: number[],
  spec: {
    ox: number;
    oz: number;
    rx: number;
    rz: number;
    rTopScale: number;
    h: number;
    tiltX: number;
    tiltZ: number;
    seed: number;
  },
): void {
  const SIDES = 6;
  const bot: Vec3[] = [];
  const top: Vec3[] = [];
  let topCenterX = 0;
  let topCenterY = 0;
  let topCenterZ = 0;
  for (let i = 0; i < SIDES; i++) {
    const a = (i / SIDES) * Math.PI * 2 + spec.seed * 0.17;
    const rJit = 0.78 + cellHash(i, spec.seed, 31) * U32 * 0.44;
    const tJit = 0.82 + cellHash(i, spec.seed, 43) * U32 * 0.32;
    const bx = spec.ox + Math.cos(a) * spec.rx * rJit;
    const bz = spec.oz + Math.sin(a) * spec.rz * rJit;
    const tx = spec.ox + spec.tiltX * spec.h + Math.cos(a) * spec.rx * spec.rTopScale * rJit;
    const ty = spec.h * tJit;
    const tz = spec.oz + spec.tiltZ * spec.h + Math.sin(a) * spec.rz * spec.rTopScale * rJit;
    bot.push([bx, 0, bz]);
    top.push([tx, ty, tz]);
    topCenterX += tx;
    topCenterY += ty;
    topCenterZ += tz;
  }
  const topCenter: Vec3 = [topCenterX / SIDES, (topCenterY / SIDES) * 1.04, topCenterZ / SIDES];
  // Cool matte dark slate root stones (r < b keeps ftdCrystal = 0).
  const rootC: Vec3 = [0.17, 0.18, 0.2];
  const topC: Vec3 = [0.23, 0.24, 0.27];
  for (let i = 0; i < SIDES; i++) {
    const next = (i + 1) % SIDES;
    const b0 = bot[i];
    const b1 = bot[next];
    const t0 = top[i];
    const t1 = top[next];
    if (b0 === undefined || b1 === undefined || t0 === undefined || t1 === undefined) {
      continue;
    }
    pushColoredTri(pos, col, b0, t1, b1, rootC, topC, rootC);
    pushColoredTri(pos, col, b0, t0, t1, rootC, topC, topC);
    pushColoredTri(pos, col, t0, topCenter, t1, topC, topC, topC);
  }
}

interface PointedQuartzSpec {
  ox: number;
  oz: number;
  y0: number;
  rBase: number;
  rTop: number;
  h: number;
  capH: number;
  tiltX: number;
  tiltZ: number;
  rot: number;
  cRoot: Vec3;
  cMid: Vec3;
  cTip: Vec3;
}

function pushPointedQuartz(pos: number[], col: number[], sp: PointedQuartzSpec): void {
  const SIDES = 6;
  const tcX = sp.ox + sp.tiltX * sp.h;
  const tcY = sp.y0 + sp.h;
  const tcZ = sp.oz + sp.tiltZ * sp.h;
  const tip: Vec3 = [tcX + sp.tiltX * sp.capH * 1.1, tcY + sp.capH, tcZ + sp.tiltZ * sp.capH * 1.1];
  for (let i = 0; i < SIDES; i++) {
    const a0 = sp.rot + (i / SIDES) * Math.PI * 2;
    const a1 = sp.rot + ((i + 1) / SIDES) * Math.PI * 2;
    const b0: Vec3 = [sp.ox + Math.cos(a0) * sp.rBase, sp.y0, sp.oz + Math.sin(a0) * sp.rBase];
    const b1: Vec3 = [sp.ox + Math.cos(a1) * sp.rBase, sp.y0, sp.oz + Math.sin(a1) * sp.rBase];
    const ty0 = tcY + Math.cos(a0 * 2 - sp.rot) * sp.rTop * 0.18;
    const ty1 = tcY + Math.cos(a1 * 2 - sp.rot) * sp.rTop * 0.18;
    const t0: Vec3 = [tcX + Math.cos(a0) * sp.rTop, ty0, tcZ + Math.sin(a0) * sp.rTop];
    const t1: Vec3 = [tcX + Math.cos(a1) * sp.rTop, ty1, tcZ + Math.sin(a1) * sp.rTop];
    pushColoredTri(pos, col, b0, t1, b1, sp.cRoot, sp.cMid, sp.cRoot);
    pushColoredTri(pos, col, b0, t0, t1, sp.cRoot, sp.cMid, sp.cMid);
    pushColoredTri(pos, col, t0, tip, t1, sp.cMid, sp.cTip, sp.cMid);
  }
}

// Slender pointed champagne-amber quartz cluster rooted in 2 small irregular
// fractured dark-slate stones (height <= 0.44 cells, safely below robot height).
export function createOreClusterGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];

  appendBasaltPlinth(pos, col, {
    ox: 0.01,
    oz: 0.0,
    rx: 0.145,
    rz: 0.12,
    rTopScale: 0.72,
    h: 0.042,
    tiltX: -0.05,
    tiltZ: 0.04,
    seed: 7,
  });
  appendBasaltPlinth(pos, col, {
    ox: -0.055,
    oz: 0.038,
    rx: 0.105,
    rz: 0.09,
    rTopScale: 0.7,
    h: 0.035,
    tiltX: 0.08,
    tiltZ: -0.06,
    seed: 19,
  });

  const cRoot: Vec3 = [0.42, 0.23, 0.09];
  const cMid: Vec3 = [0.88, 0.65, 0.26];
  const cTip: Vec3 = [1.02, 0.95, 0.72];
  const spires = [
    {
      ox: 0.01,
      oz: 0.0,
      y0: 0.01,
      rBase: 0.072,
      rTop: 0.052,
      h: 0.28,
      capH: 0.13,
      tiltX: 0.08,
      tiltZ: -0.05,
      rot: 0.2,
    },
    {
      ox: 0.085,
      oz: 0.04,
      y0: 0.008,
      rBase: 0.056,
      rTop: 0.04,
      h: 0.21,
      capH: 0.1,
      tiltX: 0.34,
      tiltZ: 0.2,
      rot: 1.1,
    },
    {
      ox: -0.075,
      oz: 0.05,
      y0: 0.008,
      rBase: 0.054,
      rTop: 0.038,
      h: 0.19,
      capH: 0.09,
      tiltX: -0.32,
      tiltZ: 0.24,
      rot: 2.0,
    },
    {
      ox: -0.01,
      oz: -0.085,
      y0: 0.006,
      rBase: 0.048,
      rTop: 0.034,
      h: 0.15,
      capH: 0.075,
      tiltX: -0.1,
      tiltZ: -0.38,
      rot: 2.9,
    },
    {
      ox: 0.065,
      oz: -0.06,
      y0: 0.005,
      rBase: 0.042,
      rTop: 0.03,
      h: 0.12,
      capH: 0.06,
      tiltX: 0.4,
      tiltZ: -0.3,
      rot: 3.7,
    },
  ] as const;
  for (const sp of spires) {
    pushPointedQuartz(pos, col, { ...sp, cRoot, cMid, cTip });
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

// Compact forest shrub: 3 clustered low-poly foliage lobes merged into a
// single non-indexed BufferGeometry (height ~0.28..0.38 cells — never obscures units).
export function createShrubGeometry(): THREE.BufferGeometry {
  const lobes = [
    { x: 0, y: 0.14, z: 0, r: 0.18, sy: 0.92, seed: 31 },
    { x: 0.11, y: 0.1, z: 0.06, r: 0.13, sy: 0.85, seed: 47 },
    { x: -0.1, y: 0.11, z: -0.05, r: 0.14, sy: 0.88, seed: 61 },
  ] as const;
  const positions: number[] = [];
  for (const lobe of lobes) {
    const src = new THREE.IcosahedronGeometry(lobe.r, 0);
    const nonIdx = src.index !== null ? src.toNonIndexed() : src;
    const attr = nonIdx.getAttribute('position');
    for (let i = 0; i < attr.count; i++) {
      const vx = attr.getX(i);
      const vy = attr.getY(i);
      const vz = attr.getZ(i);
      const j = 0.85 + cellHash(i + lobe.seed, lobe.seed, 19) * U32 * 0.3;
      const wy = Math.max(0, lobe.y + vy * lobe.sy * j);
      positions.push(lobe.x + vx * j, wy, lobe.z + vz * j);
    }
    if (nonIdx !== src) {
      nonIdx.dispose();
    }
    src.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}
