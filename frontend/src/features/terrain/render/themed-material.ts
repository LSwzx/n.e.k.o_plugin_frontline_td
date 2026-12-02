// Themed terrain material (visual-slice item 4): MeshStandardMaterial so
// the ground still receives light and shadow, with onBeforeCompile
// injections for the theme height ramp, macro noise, grid lines,
// cliff-face recolor by slope, slope darkening, map-edge occlusion,
// service-coverage tint, and blue cell-grid overlay. One material per
// theme; callers dispose on change.
// Optional haze-fade tint blends the out-of-bounds skirt into the
// horizon; uInfo2D dims the ground for the tactical info view.
import * as THREE from 'three';
import { GLSL_COVER, type CoverUniforms } from '../../../render/cover-uniforms';
import { GLSL_FOG, GLSL_GRID_LINE, GLSL_NOISE, type FogUniforms } from '../../../render/shaders';
import type { RenderVisual } from '../../../render/theme/index';

export const HEIGHT_RAMP_LEVELS = 3;

export interface ThemedTerrainParams {
  heightMin: number;
  heightMax: number;
  mapWidth: number;
  mapHeight: number;
  // Skirt mode: fade the surface toward the horizon haze color outside
  // the map rect (distance in cells past the border).
  hazeFade?: { color: string; start: number; end: number } | undefined;
  // Fog-of-war uniforms (shared object; mixed after scene fog in
  // Linear working space under EffectComposer's HalfFloatType target).
  fog: FogUniforms;
  // Shared logistics service-coverage uniforms.
  cover: CoverUniforms;
  // Static RGBA surface classification texture (R=ore, G=water, B=rock, A=forest).
  surfaceMap?: THREE.DataTexture | undefined;
  // Dynamic RedFormat deposit mask uploaded when placing requiresDeposit structures.
  depositMap?: THREE.DataTexture | undefined;
}

// Shared mutable uniforms (module-scope, mutated per frame by callers):
// uInfo2D is the tactical-info dim factor; gridOverlayOpacity drives the
// blue 1x1 + 8x8 cell grid blended after scene fog; depositHighlight drives
// the active deposit rim/fill pulse during requiresDeposit placement.
export interface ThemedTerrainUniforms {
  info2d: { value: number };
  gridOverlayOpacity: { value: number };
  depositHighlight: { value: number };
}

export function createThemedTerrainMaterial(
  theme: RenderVisual,
  params: ThemedTerrainParams,
): { material: THREE.MeshStandardMaterial; uniforms: ThemedTerrainUniforms } {
  const t = theme.terrain;
  const uniforms: ThemedTerrainUniforms = {
    info2d: { value: 0 },
    gridOverlayOpacity: { value: 0 },
    depositHighlight: { value: 0 },
  };
  const haze = params.hazeFade;
  const mat = new THREE.MeshStandardMaterial({
    roughness: 0.95,
    metalness: 0,
  });
  mat.onBeforeCompile = (shader) => {
    (mat as unknown as { _dbg?: unknown })._dbg = shader;
    shader.uniforms['uRampLow'] = { value: new THREE.Color(t.rampLow) };
    shader.uniforms['uRampHigh'] = { value: new THREE.Color(t.rampHigh) };
    shader.uniforms['uCliffColor'] = { value: new THREE.Color(t.cliffColor) };
    shader.uniforms['uCliffStart'] = { value: t.cliffStart };
    shader.uniforms['uCliffEnd'] = { value: t.cliffEnd };
    shader.uniforms['uGridStrength'] = { value: t.gridStrength };
    shader.uniforms['uDirtColor'] = { value: new THREE.Color(t.dirt ?? '#000000') };
    shader.uniforms['uDirtOn'] = { value: t.dirt === undefined ? 0 : 1 };
    shader.uniforms['uSlopeDarken'] = { value: t.slopeDarken };
    shader.uniforms['uEdgeOcc'] = { value: t.edgeOcc };
    shader.uniforms['uEdgeFade'] = { value: t.edgeFadeDist };
    shader.uniforms['uInfo2D'] = uniforms.info2d;
    shader.uniforms['uGridOverlayOpacity'] = uniforms.gridOverlayOpacity;
    shader.uniforms['uInfo2DTint'] = {
      value: new THREE.Vector3(0.2, 0.26, 0.22),
    };
    shader.uniforms['uHazeOn'] = { value: haze === undefined ? 0 : 1 };
    shader.uniforms['uHazeColor'] = { value: new THREE.Color(haze?.color ?? '#000000') };
    shader.uniforms['uHazeRange'] = {
      value: new THREE.Vector2(haze?.start ?? 0, Math.max(haze?.end ?? 1, 0.001)),
    };
    shader.uniforms['uHRange'] = {
      value: new THREE.Vector2(
        params.heightMin,
        Math.max(params.heightMax, params.heightMin + 1e-3),
      ),
    };
    shader.uniforms['uMapSize'] = {
      value: new THREE.Vector2(params.mapWidth, params.mapHeight),
    };
    shader.uniforms['uSurfaceMap'] = { value: params.surfaceMap ?? null };
    shader.uniforms['uSurfaceOn'] = { value: params.surfaceMap === undefined ? 0 : 1 };
    shader.uniforms['uDepositMap'] = { value: params.depositMap ?? null };
    shader.uniforms['uDepositOn'] = { value: params.depositMap === undefined ? 0 : 1 };
    shader.uniforms['uDepositHighlight'] = uniforms.depositHighlight;
    shader.uniforms['uOreApronColor'] = { value: new THREE.Color('#7b7966') };
    shader.uniforms['uOreBedColor'] = { value: new THREE.Color('#585548') };
    shader.uniforms['uOreVeinColor'] = { value: new THREE.Color('#b87828') };
    shader.uniforms['uForestColor'] = { value: new THREE.Color('#2c5628') };
    shader.uniforms['uWaterBankColor'] = { value: new THREE.Color('#6d6850') };
    shader.uniforms['uShallowWaterColor'] = { value: new THREE.Color('#38839c') };
    shader.uniforms['uDeepWaterColor'] = { value: new THREE.Color('#194669') };
    shader.uniforms['uRockColor'] = { value: new THREE.Color('#6c7278') };
    shader.uniforms['uDepositHighlightColor'] = { value: new THREE.Color(theme.markers.accent) };
    Object.assign(shader.uniforms, params.fog, params.cover);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vTerWorld;
        varying vec3 vTerNormal;
        varying float vFtdFogDist;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vTerWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vFtdFogDist = distance(vTerWorld, cameraPosition);
        vTerNormal = normalize(mat3(modelMatrix) * objectNormal);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uRampLow;
        uniform vec3 uRampHigh;
        uniform vec3 uCliffColor;
        uniform float uCliffStart;
        uniform float uCliffEnd;
        uniform float uGridStrength;
        uniform vec3 uDirtColor;
        uniform float uDirtOn;
        uniform float uSlopeDarken;
        uniform float uEdgeOcc;
        uniform float uEdgeFade;
        uniform float uInfo2D;
        uniform float uGridOverlayOpacity;
        uniform vec3 uInfo2DTint;
        uniform float uHazeOn;
        uniform vec3 uHazeColor;
        uniform vec2 uHazeRange;
        uniform vec2 uHRange;
        uniform vec2 uMapSize;
        uniform sampler2D uSurfaceMap;
        uniform float uSurfaceOn;
        uniform sampler2D uDepositMap;
        uniform float uDepositOn;
        uniform float uDepositHighlight;
        uniform vec3 uOreApronColor;
        uniform vec3 uOreBedColor;
        uniform vec3 uOreVeinColor;
        uniform vec3 uForestColor;
        uniform vec3 uWaterBankColor;
        uniform vec3 uShallowWaterColor;
        uniform vec3 uDeepWaterColor;
        uniform vec3 uRockColor;
        uniform vec3 uDepositHighlightColor;
        varying vec3 vTerWorld;
        varying vec3 vTerNormal;
        varying float vFtdFogDist;
        ${GLSL_COVER}
        ${GLSL_FOG}
        ${GLSL_NOISE}
        ${GLSL_GRID_LINE}
        float terEdgeDist(vec2 p, vec2 size) {
          vec2 a = min(p, vec2(0.0));
          vec2 b = max(p - size, vec2(0.0));
          vec2 outV = a + b;
          return length(outV);
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float ftdWaterW = 0.0;
        float ftdDeepT = 0.0;
        float ftdForestW = 0.0;
        float ftdRockW = 0.0;
        float ftdOreW = 0.0;
        float ftdOreApron = 0.0;
        float ftdOreVein = 0.0;
        float ftdOreRaw = 0.0;
        float ftdInBoundsSoft = 0.0;
        {
          vec2 terP = vTerWorld.xz;
          float hNorm = clamp((vTerWorld.y - uHRange.x) / (uHRange.y - uHRange.x), 0.0, 1.0);
          diffuseColor.rgb = mix(uRampLow, uRampHigh, hNorm);
          // Macro variation: continuous multi-octave value noise at
          // ~4-35 cell scales — large meadow patches with a slight hue
          // drift between the ramp ends, no per-cell tiling.
          float macro = ftdValueNoise(terP / 34.0) * 0.4
            + ftdValueNoise(terP / 17.0 + 13.7) * 0.3
            + ftdValueNoise(terP / 8.5 + 41.3) * 0.2
            + ftdValueNoise(terP / 4.2 + 71.9) * 0.1;
          diffuseColor.rgb *= 1.0 + (macro - 0.5) * 0.16;
          diffuseColor.rgb = mix(diffuseColor.rgb, mix(uRampLow, uRampHigh, macro), 0.16);
          float ftdAnySurface = 0.0;
          if (uSurfaceOn > 0.5) {
            vec4 surf = texture2D(uSurfaceMap, terP / uMapSize);
            float dOutSurf = terEdgeDist(terP, uMapSize);
            ftdInBoundsSoft = 1.0 - smoothstep(0.0, 0.55, dOutSurf);
            float waterBounds = 1.0 - smoothstep(0.0, 2.2, dOutSurf);
            float surfJitter = (ftdValueNoise(terP * 1.35 + 23.1) - 0.5) * 0.22;
            ftdForestW = smoothstep(0.18, 0.72, surf.a + surfJitter) * ftdInBoundsSoft;
            float waterRaw = surf.g * waterBounds;
            float bankWet = smoothstep(0.08, 0.30, waterRaw + surfJitter * 0.5);
            ftdWaterW = smoothstep(0.24, 0.46, waterRaw + surfJitter * 0.45);
            ftdDeepT = smoothstep(0.58, 0.86, waterRaw);
            ftdRockW = smoothstep(0.20, 0.66, surf.b + surfJitter) * ftdInBoundsSoft;
            float oreGrit = (ftdValueNoise(terP * 3.1 + 17.9) - 0.5) * 0.20
              + (ftdValueNoise(terP * 7.4 + 63.4) - 0.5) * 0.12;
            ftdOreRaw = surf.r * ftdInBoundsSoft;
            ftdOreApron = smoothstep(0.30, 0.72, ftdOreRaw + oreGrit) * ftdInBoundsSoft;
            ftdOreW = smoothstep(0.62, 0.94, ftdOreRaw + oreGrit * 0.6) * ftdInBoundsSoft;
            ftdAnySurface = max(max(ftdWaterW, ftdOreApron), max(ftdForestW, ftdRockW));
            if (uDirtOn > 0.5) {
              float dirtM = smoothstep(0.56, 0.72, ftdValueNoise(terP / 11.0 + 91.3))
                * (0.75 + ftdValueNoise(terP / 3.0 + 17.7) * 0.5)
                * (1.0 - ftdAnySurface);
              diffuseColor.rgb = mix(diffuseColor.rgb, uDirtColor, dirtM * 0.65);
            }
            vec3 forestCol = uForestColor * (0.86 + 0.24 * ftdValueNoise(terP * 0.85 + 5.7));
            diffuseColor.rgb = mix(diffuseColor.rgb, forestCol, ftdForestW);
            diffuseColor.rgb = mix(diffuseColor.rgb, uWaterBankColor, bankWet * (1.0 - ftdWaterW) * 0.55);
            vec3 shallowCol = uShallowWaterColor * (0.88 + 0.24 * ftdValueNoise(terP * 3.6 + 7.1));
            vec3 deepCol = uDeepWaterColor * (0.92 + 0.16 * ftdValueNoise(terP * 1.4 + 31.4));
            diffuseColor.rgb = mix(diffuseColor.rgb, mix(shallowCol, deepCol, ftdDeepT), ftdWaterW);
            vec3 rockCol = uRockColor * (0.80 + 0.36 * ftdValueNoise(terP * 2.8 + 41.0));
            diffuseColor.rgb = mix(diffuseColor.rgb, rockCol, ftdRockW);
            float fineGrit = 0.90 + 0.20 * ftdValueNoise(terP * 9.5 + 19.3);
            vec3 screeOuter = uOreApronColor * fineGrit;
            diffuseColor.rgb = mix(diffuseColor.rgb, screeOuter, ftdOreApron * 0.40);
            vec3 screeCore = uOreBedColor * (0.88 + 0.22 * ftdValueNoise(terP * 11.0 + 37.2));
            ftdOreVein = smoothstep(0.78, 0.98, ftdOreRaw);
            screeCore += uOreVeinColor * (ftdOreVein * 0.05);
            diffuseColor.rgb = mix(diffuseColor.rgb, screeCore, ftdOreW * 0.46);
          } else if (uDirtOn > 0.5) {
            // Dirt/gravel patches: a second low-frequency field picks out
            // worn ground around ~10-cell blobs.
            float dirtM = smoothstep(0.56, 0.72, ftdValueNoise(terP / 11.0 + 91.3))
              * (0.75 + ftdValueNoise(terP / 3.0 + 17.7) * 0.5);
            diffuseColor.rgb = mix(diffuseColor.rgb, uDirtColor, dirtM * 0.65);
          }
          if (uInfo2D > 0.001) {
            float gline = ftdGridLine(terP);
            diffuseColor.rgb *= 1.0 - uGridStrength * uInfo2D * gline;
          }
          float ny = clamp(vTerNormal.y, 0.0, 1.0);
          diffuseColor.rgb = mix(uCliffColor, diffuseColor.rgb, smoothstep(uCliffStart, uCliffEnd, ny));
          diffuseColor.rgb *= 1.0 - uSlopeDarken * (1.0 - ny);
          float dEdge = min(min(terP.x, terP.y), min(uMapSize.x - terP.x, uMapSize.y - terP.y));
          diffuseColor.rgb *= mix(1.0 - uEdgeOcc, 1.0, smoothstep(0.0, uEdgeFade, dEdge));
          // Out-of-bounds skirt: blend into the horizon haze by distance
          // outside the map rect, darkening toward tactical slate during transitions.
          if (uHazeOn > 0.5) {
            float dOut = terEdgeDist(terP, uMapSize);
            vec3 skirtHaze = mix(uHazeColor, vec3(0.06, 0.08, 0.075), min(1.0, uInfo2D * 1.35));
            diffuseColor.rgb = mix(diffuseColor.rgb, skirtHaze, smoothstep(uHazeRange.x, uHazeRange.y, dOut));
          }
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, mix(0.26, 0.14, ftdDeepT), ftdWaterW * (1.0 - uInfo2D));
        roughnessFactor = mix(roughnessFactor, 0.92, ftdOreApron * (1.0 - uInfo2D));
        roughnessFactor = mix(roughnessFactor, 0.88, ftdOreW * (1.0 - uInfo2D));`,
      )
      .replace(
        '#include <opaque_fragment>',
        `#include <opaque_fragment>
        {
          // Tactical info view (弱化显示): sink the ground into a dark
          // slate grey-green while preserving water/ore/rock/forest chart semantics.
          float grey = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 tacCol = vec3(grey) * uInfo2DTint;
          tacCol = mix(tacCol, tacCol * vec3(0.76, 0.92, 0.78), ftdForestW);
          tacCol = mix(tacCol, mix(vec3(0.08, 0.19, 0.26), vec3(0.04, 0.10, 0.17), ftdDeepT), ftdWaterW);
          tacCol = mix(tacCol, vec3(grey * 0.30 + 0.035), ftdRockW);
          vec2 tacCell = floor(vTerWorld.xz);
          float tacIn = step(0.0, vTerWorld.x) * step(vTerWorld.x, uMapSize.x)
            * step(0.0, vTerWorld.z) * step(vTerWorld.z, uMapSize.y);
          float oreCell = step(0.5, texture2D(uSurfaceMap, (tacCell + 0.5) / uMapSize).r) * tacIn;
          if (oreCell > 0.5) {
            vec2 cf = fract(vTerWorld.xz);
            vec2 fw = max(fwidth(vTerWorld.xz) * 1.6, vec2(0.03));
            float nW = step(1.0, tacCell.x)
              * step(0.5, texture2D(uSurfaceMap, (tacCell + vec2(-0.5, 0.5)) / uMapSize).r);
            float nE = step(tacCell.x + 1.5, uMapSize.x)
              * step(0.5, texture2D(uSurfaceMap, (tacCell + vec2(1.5, 0.5)) / uMapSize).r);
            float nN = step(1.0, tacCell.y)
              * step(0.5, texture2D(uSurfaceMap, (tacCell + vec2(0.5, -0.5)) / uMapSize).r);
            float nS = step(tacCell.y + 1.5, uMapSize.y)
              * step(0.5, texture2D(uSurfaceMap, (tacCell + vec2(0.5, 1.5)) / uMapSize).r);
            float tacRim = max(
              max((1.0 - nW) * (1.0 - smoothstep(0.0, fw.x * 1.4, cf.x)),
                  (1.0 - nE) * (1.0 - smoothstep(0.0, fw.x * 1.4, 1.0 - cf.x))),
              max((1.0 - nN) * (1.0 - smoothstep(0.0, fw.y * 1.4, cf.y)),
                  (1.0 - nS) * (1.0 - smoothstep(0.0, fw.y * 1.4, 1.0 - cf.y)))
            );
            float hatch = smoothstep(0.38, 0.5, abs(fract((vTerWorld.x + vTerWorld.z) * 1.5) - 0.5));
            vec3 tacOreFill = mix(vec3(0.145, 0.12, 0.072), vec3(0.195, 0.158, 0.085), hatch);
            tacCol = mix(tacOreFill, vec3(0.68, 0.48, 0.13), tacRim * 0.88);
          }
          gl_FragColor.rgb = mix(gl_FragColor.rgb, tacCol, uInfo2D);
          gl_FragColor.rgb = ftdCoverApply(gl_FragColor.rgb, vTerWorld.xz);
          if (uDepositOn > 0.5 && uDepositHighlight > 0.001) {
            vec2 depCellCoord = floor(vTerWorld.xz);
            float depIn = step(0.0, vTerWorld.x) * step(vTerWorld.x, uMapSize.x)
              * step(0.0, vTerWorld.z) * step(vTerWorld.z, uMapSize.y);
            float depCell = step(0.5, texture2D(uDepositMap, (depCellCoord + 0.5) / uMapSize).r) * depIn;
            if (depCell > 0.5) {
              vec2 dcf = fract(vTerWorld.xz);
              vec2 dfw = max(fwidth(vTerWorld.xz) * 1.6, vec2(0.03));
              float dnW = step(1.0, depCellCoord.x)
                * step(0.5, texture2D(uDepositMap, (depCellCoord + vec2(-0.5, 0.5)) / uMapSize).r);
              float dnE = step(depCellCoord.x + 1.5, uMapSize.x)
                * step(0.5, texture2D(uDepositMap, (depCellCoord + vec2(1.5, 0.5)) / uMapSize).r);
              float dnN = step(1.0, depCellCoord.y)
                * step(0.5, texture2D(uDepositMap, (depCellCoord + vec2(0.5, -0.5)) / uMapSize).r);
              float dnS = step(depCellCoord.y + 1.5, uMapSize.y)
                * step(0.5, texture2D(uDepositMap, (depCellCoord + vec2(0.5, 1.5)) / uMapSize).r);
              float depRim = max(
                max((1.0 - dnW) * (1.0 - smoothstep(0.0, dfw.x * 1.4, dcf.x)),
                    (1.0 - dnE) * (1.0 - smoothstep(0.0, dfw.x * 1.4, 1.0 - dcf.x))),
                max((1.0 - dnN) * (1.0 - smoothstep(0.0, dfw.y * 1.4, dcf.y)),
                    (1.0 - dnS) * (1.0 - smoothstep(0.0, dfw.y * 1.4, 1.0 - dcf.y)))
              );
              float fogG = texture2D(uFtdFogMap, vTerWorld.xz / uFtdFogMapSize).g;
              float exploredMask = 1.0 - smoothstep(0.60, 0.78, fogG);
              float depAlpha = max(0.16, depRim * 0.90) * exploredMask * uDepositHighlight;
              gl_FragColor.rgb = mix(gl_FragColor.rgb, uDepositHighlightColor, depAlpha);
            }
          }
        }`,
      )
      .replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>
        if (uGridOverlayOpacity > 0.0) {
          float cellLine = ftdGridLine(vTerWorld.xz);
          float secLine = ftdGridLine(vTerWorld.xz / 8.0);
          float inBounds = step(0.0, vTerWorld.x) * step(vTerWorld.x, uMapSize.x)
            * step(0.0, vTerWorld.z) * step(vTerWorld.z, uMapSize.y);
          float flatMask = smoothstep(0.35, 0.75, vTerNormal.y);
          // Hide grid lines inside unexplored fog while keeping visible & explored cells readable.
          float gridFogG = texture2D(uFtdFogMap, vTerWorld.xz / uFtdFogMapSize).g;
          float gridFogVis = 1.0 - smoothstep(0.55, 0.80, gridFogG);
          float gridAlpha = clamp(
            max(cellLine * 0.65, secLine * 1.15) * flatMask * uGridOverlayOpacity,
            0.0,
            1.0
          ) * inBounds * gridFogVis;
          gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.55, 0.78, 0.96), gridAlpha);
        }
        // Both scene.fog and ftdFogApply run in Linear working space
        // (EffectComposer's offscreen HalfFloatType target makes
        // colorspace_fragment a pass-through before EffectPass encodes sRGB).
        gl_FragColor.rgb = ftdFogApply(gl_FragColor.rgb, vTerWorld.xz, vFtdFogDist);`,
      );
  };
  mat.customProgramCacheKey = () => 'themed-terrain-fog-cover-surface-v8';
  return { material: mat, uniforms };
}
