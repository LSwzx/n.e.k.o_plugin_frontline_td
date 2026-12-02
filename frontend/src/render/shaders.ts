// Shared GLSL snippets injected into ShaderMaterial sources and
// onBeforeCompile patches. Functions use the `ftd` prefix so they cannot
// collide with three's own shader chunk symbols.
import * as THREE from 'three';

/** Deterministic 2D hash → [0,1) plus bilinear value noise built on it. */
export const GLSL_NOISE = /* glsl */ `
float ftdHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float ftdValueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(ftdHash(i), ftdHash(i + vec2(1.0, 0.0)), f.x),
    mix(ftdHash(i + vec2(0.0, 1.0)), ftdHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}
`;

/** Formats a TS tuning constant as a GLSL float literal (`35` → `35.0`). */
function glslFloat(n: number): string {
  return Number.isInteger(n) ? `${n}.0` : String(n);
}

/**
 * Anti-aliased cell-boundary line factor for world-space XZ coordinates:
 * ~1 on cell borders, 0 inside cells. `p` is in cells (scale before
 * calling for coarser grids).
 */
export const GLSL_GRID_LINE = /* glsl */ `
float ftdGridLine(vec2 p) {
  vec2 c = abs(fract(p - 0.5) - 0.5) / max(fwidth(p), vec2(1e-4));
  return 1.0 - min(min(c.x, c.y), 1.0);
}
`;

// ── Fog of war ─────────────────────────────────────────────────────
// Per-observer vision lives in the DataTexture green channel (0 unexplored
// 0.85, 1 explored 0.45, 2 visible 0), blurred 5-tap with mode-adaptive
// radius (0.80 texel in 3D spectate, tight 0.42 texel in 2D tactical to
// honor single-cell ADR 0069 placement). Explored gray fog and unexplored
// fog use decoupled targets: explored cells dim cleanly without near-field
// horizon haze washout, while unexplored cells blend from original color
// toward horizon-hazed fog in spectate and deep slate (#141918) in tactical.
const FOG_BLUR_SPECTATE = 0.8;
const FOG_BLUR_TACTICAL = 0.42;
const FOG_BLUR_CENTER = 0.44;
const FOG_BLUR_TAP = 0.14;
const FOG_OOB_FADE = 2.5;
const FOG_OOB_ALPHA = 0.85;
const FOG_SEEN_LO = 0.06;
const FOG_SEEN_HI = 0.42;
const FOG_UNEXP_LO = 0.55;
const FOG_UNEXP_HI = 0.82;
const FOG_SEEN_DIM_SPECTATE = 0.68;
const FOG_SEEN_DIM_TACTICAL = 0.48;
const FOG_SEEN_DESAT = 0.24;
const FOG_SEEN_FOG_MIX = 0.22;
const FOG_UNEXP_MIX_SPECTATE = 0.6;
const FOG_UNEXP_MIX_TACTICAL = 0.88;
const FOG_HAZE_START = 35;
const FOG_HAZE_END = 110;
const FOG_HAZE_MIX = 0.65;

/**
 * Shared mutable fog uniforms: one object is spread into every fogged
 * material's uniforms, so a single per-frame write (vision/render's
 * FogOfWar component) updates all consumers. Apply the mix AFTER
 * `#include <fog_fragment>`: under EffectComposer's offscreen
 * HalfFloatType target, `#include <colorspace_fragment>` compiles to a
 * linear pass-through, so both scene.fog and ftdFogApply run in Linear
 * working space and the trailing EffectPass encodes Linear → sRGB once.
 */
export interface FogUniforms {
  uFtdFogMap: { value: THREE.DataTexture | null };
  uFtdFogTexel: { value: THREE.Vector2 };
  uFtdFogMapSize: { value: THREE.Vector2 };
  uFtdFogColor: { value: THREE.Color };
  uFtdFogHaze: { value: THREE.Color };
  uFtdFogHazeAmt: { value: number };
  uFtdFogExtraDist: { value: number };
}

export function createFogUniforms(): FogUniforms {
  return {
    uFtdFogMap: { value: null },
    uFtdFogTexel: { value: new THREE.Vector2(1, 1) },
    uFtdFogMapSize: { value: new THREE.Vector2(1, 1) },
    uFtdFogColor: { value: new THREE.Color('#3d453a') },
    uFtdFogHaze: { value: new THREE.Color('#3d453a') },
    uFtdFogHazeAmt: { value: 1 },
    uFtdFogExtraDist: { value: 0 },
  };
}

/**
 * Fog sample + blend for ground/world materials. Requires a `vec3`
 * world position (consumers pass `vTerWorld` or `vFtdFogWorld`).
 */
export const GLSL_FOG = /* glsl */ `
uniform sampler2D uFtdFogMap;
uniform vec2 uFtdFogTexel;
uniform vec2 uFtdFogMapSize;
uniform vec3 uFtdFogColor;
uniform vec3 uFtdFogHaze;
uniform float uFtdFogHazeAmt;
uniform float uFtdFogExtraDist;

float ftdFogSample(vec2 uv) {
  return texture2D(uFtdFogMap, uv).g;
}

vec3 ftdFogApply(vec3 color, vec2 worldXZ, float vDist) {
  vec2 uv = worldXZ / uFtdFogMapSize;
  float blurR = mix(${glslFloat(FOG_BLUR_TACTICAL)}, ${glslFloat(FOG_BLUR_SPECTATE)}, uFtdFogHazeAmt);
  vec2 o = uFtdFogTexel * blurR;
  float a = ftdFogSample(uv) * ${glslFloat(FOG_BLUR_CENTER)}
    + (ftdFogSample(uv + vec2(o.x, 0.0)) + ftdFogSample(uv - vec2(o.x, 0.0))
      + ftdFogSample(uv + vec2(0.0, o.y)) + ftdFogSample(uv - vec2(0.0, o.y)))
      * ${glslFloat(FOG_BLUR_TAP)};
  float outDist = length(max(vec2(0.0) - worldXZ, max(worldXZ - uFtdFogMapSize, vec2(0.0))));
  a = mix(a, ${glslFloat(FOG_OOB_ALPHA)}, smoothstep(0.0, ${glslFloat(FOG_OOB_FADE)}, outDist));
  float fogSeen = smoothstep(${glslFloat(FOG_SEEN_LO)}, ${glslFloat(FOG_SEEN_HI)}, a);
  float fogUnexp = smoothstep(${glslFloat(FOG_UNEXP_LO)}, ${glslFloat(FOG_UNEXP_HI)}, a);

  float effSeenDim = mix(${glslFloat(FOG_SEEN_DIM_TACTICAL)}, ${glslFloat(FOG_SEEN_DIM_SPECTATE)}, uFtdFogHazeAmt);
  float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
  vec3 seenBase = mix(color, vec3(luma), ${glslFloat(FOG_SEEN_DESAT)}) * effSeenDim;
  vec3 c1 = mix(color, mix(seenBase, uFtdFogColor, ${glslFloat(FOG_SEEN_FOG_MIX)}), fogSeen);

  float effDist = max(0.0, vDist - uFtdFogExtraDist);
  float hz = smoothstep(${glslFloat(FOG_HAZE_START)}, ${glslFloat(FOG_HAZE_END)}, effDist)
    * uFtdFogHazeAmt;
  vec3 unexpCol = mix(uFtdFogColor, uFtdFogHaze, hz * ${glslFloat(FOG_HAZE_MIX)});
  float unexpAlpha = mix(${glslFloat(FOG_UNEXP_MIX_TACTICAL)}, ${glslFloat(FOG_UNEXP_MIX_SPECTATE)}, uFtdFogHazeAmt);
  vec3 unexpTarget = mix(color, unexpCol, unexpAlpha);
  return mix(c1, unexpTarget, fogUnexp);
}
`;

/** `varying vec3 vFtdFogWorld` / `varying float vFtdFogDist` for consumers. */
const GLSL_FOG_WORLD_DECL = 'varying vec3 vFtdFogWorld;\nvarying float vFtdFogDist;';

/**
 * World-position assignment for three's `transformed` (instancing-aware).
 * The camera distance is computed per VERTEX and interpolated — the
 * removed film evaluated it the same way, so vertex-granularity
 * reproduces the haze falloff exactly.
 */
const GLSL_FOG_WORLD_VERT = /* glsl */ `
vec4 ftdFogWp = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  ftdFogWp = instanceMatrix * ftdFogWp;
#endif
vFtdFogWorld = (modelMatrix * ftdFogWp).xyz;
vFtdFogDist = distance(vFtdFogWorld, cameraPosition);`;

/**
 * Adds the fog-of-war blend to a built-in three material: shares the
 * FogUniforms objects, computes a world-position varying (instancing
 * aware), and mixes after `#include <fog_fragment>` in Linear working
 * space (EffectComposer's offscreen HalfFloatType target keeps
 * `#include <colorspace_fragment>` as a linear pass-through until the
 * final EffectPass encodes sRGB). Chains any existing onBeforeCompile.
 */
export function injectFog(material: THREE.Material, fog: FogUniforms): void {
  const prev = material.onBeforeCompile.bind(material);
  const prevCacheKey = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${prevCacheKey()}|ftdFog`;
  material.onBeforeCompile = (shader, renderer) => {
    prev(shader, renderer);
    Object.assign(shader.uniforms, fog);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${GLSL_FOG_WORLD_DECL}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${GLSL_FOG_WORLD_VERT}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${GLSL_FOG}\n${GLSL_FOG_WORLD_DECL}`)
      .replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>\n gl_FragColor.rgb = ftdFogApply(gl_FragColor.rgb, vFtdFogWorld.xz, vFtdFogDist);`,
      );
  };
}
