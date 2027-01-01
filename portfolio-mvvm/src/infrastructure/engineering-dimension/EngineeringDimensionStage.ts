/**
 * Engineering Dimension — interactive architectural stage for the portfolio intro.
 *
 * Blood (WASM) generates the entire scene: geometry, materials, lights and the
 * cinematic camera path. This module only:
 *   - instantiates the embedded Blood module,
 *   - draws it with raw WebGL2 (PBR + PCSS soft shadows + AO + MSAA + DOF + bloom),
 *   - maps scroll progress to camera traversal, then fades to black.
 *
 * The actual scene source lives in ./blood/main.blood (compiled to ./blood/scene.wasm
 * and embedded into ./scene.ts by scripts/embed-scene.mjs).
 */
import { SCENE_WASM_BASE64 } from './scene';

export type StageQuality = 'high' | 'medium' | 'low';

/** Scroll choreography for the pinned intro (fractions of the pinned timeline). */
export const STAGE_CHOREOGRAPHY = {
  /** Full camera traversal is complete at this progress. */
  sceneEnd: 0.8,
  /** Scene has completely faded to black. */
  blackFull: 0.885,
  /** Hero reveal starts here (screen is fully black). */
  heroStart: 0.888,
  /** Intro complete: navigation becomes available. */
  complete: 0.975,
  /** ScrollTrigger pin distance. */
  pin: '+=330%',
} as const;

export interface EngineeringDimensionStageOptions {
  /** Element that receives the WebGL canvas (fills it via CSS). */
  container: HTMLElement;
  /** Black overlay above the canvas, below the hero. Opacity is driven here. */
  veil?: HTMLElement | null;
  /** Scene chrome (label, rail, index) that fades out with the scene. */
  chrome?: HTMLElement | null;
  /** Vertical progress fill inside the chrome rail. */
  railFill?: HTMLElement | null;
  /** Element used for pointer parallax (usually the pinned stage section). */
  pointerTarget?: HTMLElement | null;
  /** Quality tier; 'auto' picks a tier from device hints. */
  quality?: StageQuality | 'auto';
  /** Called every animation frame with the smoothed intro progress (0..1). */
  onFrame?: (progress: number) => void;
}

interface QualityTier {
  maxPixels: number;
  dprCap: number;
  shadowSize: number;
  dof: boolean;
  /** Resolution scale of the planar floor reflection pass (0 disables it). */
  planarScale: number;
  /** Strength of the ray-marched volumetric fog (0 disables it). */
  volumetric: number;
}

const QUALITY_TIERS: Record<StageQuality, QualityTier> = {
  high: { maxPixels: 2_800_000, dprCap: 1.75, shadowSize: 4096, dof: true, planarScale: 0.45, volumetric: 1.0 },
  medium: { maxPixels: 2_000_000, dprCap: 1.5, shadowSize: 2048, dof: true, planarScale: 0.35, volumetric: 0.85 },
  low: { maxPixels: 1_200_000, dprCap: 1.0, shadowSize: 1024, dof: false, planarScale: 0, volumetric: 0.55 },
};

function detectQuality(): StageQuality {
  const cores = navigator.hardwareConcurrency || 4;
  const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  if (mobile && cores <= 6) return 'low';
  if (mobile || cores <= 4) return 'medium';
  return 'high';
}

/* -------------------------------------------------------------------------- */
/* Shaders (shared with the standalone Engineering Dimension prototype)       */
/* -------------------------------------------------------------------------- */

const MAIN_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 aColor;
layout(location=3) in vec3 aParams;
layout(location=4) in float aFlow;
uniform mat4 uViewProj;
out vec3 vWorld;
out vec3 vNormal;
out vec3 vColor;
out vec3 vParams;
out float vFlow;
void main() {
vWorld = aPos;
vNormal = aNormal;
vColor = aColor;
vParams = aParams;
vFlow = aFlow;
gl_Position = uViewProj * vec4(aPos, 1.0);
}`;

const MAIN_FS = `#version 300 es
precision highp float;
precision highp sampler3D;

in vec3 vWorld;
in vec3 vNormal;
in vec3 vColor;
in vec3 vParams;
in float vFlow;

uniform vec3 uCamPos;
uniform vec3 uKeyDir;
uniform vec3 uKeyColor;
uniform vec3 uPointPos[6];
uniform vec3 uPointColor[6];
uniform mat4 uLightVP;
uniform sampler2D uShadowMap;
uniform sampler2D uAO;
uniform vec2 uResolution;
uniform vec2 uShadowWorld;
uniform vec2 uLightRange;
uniform float uLightSize;
uniform float uAoEnabled;
uniform float uTime;
uniform sampler2D uPlanar;
uniform mat4 uReflectVP;
uniform float uPlanarOn;
uniform float uClipY;
uniform sampler3D uNoise;
uniform float uShadowsOn;

out vec4 oColor;

const float PI = 3.14159265359;
const float GOLDEN_ANGLE = 2.39996323;

// Value noise is baked into a tileable 64^3 3D texture (8 lattice cells per
// axis). One trilinear fetch replaces the old 8-hash procedural version:
// the texture spans 8 noise cells, so the domain scale is 8 / 64 = 0.125.
float vnoise(vec3 p) {
return texture(uNoise, p * 0.125).r;
}

float distributionGGX(vec3 N, vec3 H, float rough) {
float a = rough * rough;
float a2 = a * a;
float NdotH = max(dot(N, H), 0.0);
float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
return a2 / max(PI * denom * denom, 0.000001);
}

float geometrySchlickGGX(float NdotV, float rough) {
float r = rough + 1.0;
float k = (r * r) / 8.0;
return NdotV / max(NdotV * (1.0 - k) + k, 0.000001);
}

float geometrySmith(vec3 N, vec3 V, vec3 L, float rough) {
float NdotV = max(dot(N, V), 0.0);
float NdotL = max(dot(N, L), 0.0);
return geometrySchlickGGX(NdotV, rough) * geometrySchlickGGX(NdotL, rough);
}

vec3 fresnelSchlick(float cosTheta, vec3 F0) {
return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

// Procedural environment: a dark studio dome, warm/cool softboxes, a faint
// horizon band, and an analytic reflection of the dimensional ring plane.
vec3 environment(vec3 O, vec3 R, float rough) {
float r2 = rough * rough;
vec3 col = mix(vec3(0.034, 0.038, 0.050), vec3(0.080, 0.070, 0.058), smoothstep(-0.6, 0.85, R.y));
col += vec3(0.036, 0.026, 0.017) * smoothstep(0.1, -0.9, R.y);

// Broad warm fill reflecting the luminous hall on the camera side. This is
// what lets the gold band and dark glass read as rich material from the front.
float front = pow(clamp(dot(R, normalize(vec3(0.02, 0.16, 1.0))), 0.0, 1.0), 2.6);
col += vec3(0.95, 0.76, 0.52) * front * mix(0.34, 0.20, rough);

// Warm horizon band.
float hz = exp(-abs(R.y - 0.03) * mix(11.0, 3.0, rough));
col += vec3(0.55, 0.42, 0.26) * hz * 0.22 * (1.0 - r2 * 0.6);

// Key softbox, upper-left-front.
vec3 KD = normalize(vec3(-0.46, 0.72, 0.44));
float kd = max(dot(R, KD), 0.0);
col += vec3(1.0, 0.86, 0.66) * pow(kd, mix(72.0, 5.0, rough)) * mix(1.55, 0.40, rough);

// Cool rim softbox, right-back, for subtle tonal separation.
vec3 RD = normalize(vec3(0.66, 0.28, -0.60));
float rd = max(dot(R, RD), 0.0);
col += vec3(0.46, 0.54, 0.68) * pow(rd, mix(36.0, 3.0, rough)) * mix(0.60, 0.16, rough);

// Analytic reflection of the dimensional ring (plane z = -31).
if (O.z > -30.55 && R.z < -0.002) {
  float t = (-31.0 - O.z) / R.z;
  vec3 h = O + R * t;
  float rr = length(vec2(h.x, h.y - 11.0));
  float w = 0.16 + rough * 3.2;
  float band = smoothstep(11.12 - w, 11.12 + w, rr) * (1.0 - smoothstep(12.10 - w, 12.10 + w, rr));
  float line = exp(-pow((rr - 10.92) / (0.12 + rough * 1.4), 2.0));
  float fall = 1.0 / (1.0 + t * t * 0.00032);
  col += (vec3(0.95, 0.72, 0.40) * band * 1.10 + vec3(1.0, 0.84, 0.60) * line * 2.1) * fall;
}

// Soft luminous ceiling strips: long highlights on polished metals.
// Only satin/brushed surfaces pick up these long ceiling highlights; glass
// stays a clean dark mirror and very rough surfaces stay quiet.
float strips = smoothstep(0.86, 0.985, sin(R.y * 7.0 + R.x * 2.2) * 0.5 + 0.5);
col += vec3(1.0, 0.88, 0.68) * strips * 0.34 * smoothstep(0.10, 0.30, rough) * (1.0 - 0.55 * smoothstep(0.55, 0.95, rough));
return col;
}

// Small screen-space interleaved gradient noise, used to rotate sampling
// patterns so soft shadows and AO never show a regular tap pattern.
float ign(vec2 p) {
return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

// Percentage-closer soft shadows.
//  1. A wide blocker search estimates the average distance to occluders.
//  2. The penumbra width follows the light source size and the receiver-to-
//     blocker gap: tight contact shadows stay crisp, distant cast shadows
//     spread into a broad, diffused falloff.
//  3. A variable-radius disc filter gathers the final shadow term.
float shadowFactor(vec3 worldPos, vec3 N, vec3 L) {
if (uShadowsOn < 0.5) return 1.0;
vec4 sc = uLightVP * vec4(worldPos + N * 0.05, 1.0);
vec3 p = sc.xyz / sc.w;
p = p * 0.5 + 0.5;
if (p.x <= 0.003 || p.x >= 0.997 || p.y <= 0.003 || p.y >= 0.997 || p.z >= 0.9995 || p.z <= 0.0005) {
  return 1.0;
}

// Slope-scaled depth bias, kept small thanks to the normal-offset lookup.
float ndl = max(dot(N, L), 0.0);
float bias = 0.00016 + 0.00072 * (1.0 - ndl);
float zr = p.z - bias;
float rot = ign(gl_FragCoord.xy) * 6.2831853;

// 1. Blocker search over a 3.4-unit disc.
vec2 searchUV = vec2(3.4) / uShadowWorld;
float blockerCount = 0.0;
float blockerSum = 0.0;
for (int i = 0; i < 12; i++) {
  float fi = float(i) + 0.5;
  float a = rot + fi * GOLDEN_ANGLE;
  float rr = sqrt(fi / 12.0);
  vec2 uv = p.xy + vec2(cos(a), sin(a)) * rr * searchUV;
  float d = texture(uShadowMap, uv).r;
  if (d < zr) {
    blockerCount += 1.0;
    blockerSum += d;
  }
}
if (blockerCount < 0.5) {
  return 1.0;
}

float avgBlocker = blockerSum / blockerCount;
float depthSpan = max(uLightRange.y - uLightRange.x, 0.001);
float recvDist = uLightRange.x + p.z * depthSpan;
float blockDist = uLightRange.x + avgBlocker * depthSpan;
float gap = max(recvDist - blockDist, 0.0);
float penumbraWorld = uLightSize * gap / max(blockDist, 1.0);

// Minimum width keeps the closest contact shadows softly filtered; the upper
// bound keeps the PCF kernel dense enough to stay smooth.
vec2 radiusUV = vec2(clamp(penumbraWorld, 0.035, 0.85)) / uShadowWorld;

// 2. Variable-radius PCF.
float lit = 0.0;
for (int i = 0; i < 18; i++) {
  float fi = float(i) + 0.5;
  float a = rot + fi * GOLDEN_ANGLE + 0.9;
  float rr = sqrt(fi / 18.0);
  vec2 uv = p.xy + vec2(cos(a), sin(a)) * rr * radiusUV;
  float d = texture(uShadowMap, uv).r;
  lit += step(zr, d);
}
return lit / 18.0;
}

// Detail height field used for procedural normal mapping (no textures).
float detailHeight(vec3 p) {
return vnoise(p * 1.5) * 0.58 + vnoise(p * 3.4 + 3.1) * 0.42;
}

// Procedural normal map: finite-difference gradient of the detail height,
// projected onto the surface tangent plane so the geometric normal is never
// flipped and lighting stays stable under motion.
vec3 perturbNormal(vec3 p, vec3 n, float strength) {
float e = 0.11;
float c = detailHeight(p);
vec3 g = vec3(
  detailHeight(p + vec3(e, 0.0, 0.0)) - c,
  detailHeight(p + vec3(0.0, e, 0.0)) - c,
  detailHeight(p + vec3(0.0, 0.0, e)) - c
) / e;
g -= n * dot(g, n);
return normalize(n - g * strength);
}

void main() {
if (vWorld.y < uClipY) discard;
vec3 Ng = normalize(vNormal);
vec3 V = normalize(uCamPos - vWorld);
vec3 baseCol = max(vColor, vec3(0.0));
float metal = clamp(vParams.x, 0.0, 1.0);
float rough = clamp(vParams.y, 0.04, 1.0);
float emission = vParams.z;

// ---- Procedural map stack: albedo patina, roughness map, brush streaks ---
// Distance LOD: fine detail fades out with distance (invisible at range, and
// it keeps far pixels cheap and free of sub-pixel shimmer).
float camDist = length(uCamPos - vWorld);
float nearDetail = 1.0 - smoothstep(24.0, 44.0, camDist);
float nLarge = vnoise(vWorld * 0.42);
float nMid = vnoise(vWorld * 1.6 + 11.0);
float nFine = camDist < 30.0 ? vnoise(vWorld * 5.0 + 3.0) : 0.5;
float streak = (metal > 0.35 && camDist < 42.0) ? vnoise(vec3(vWorld.x * 0.5, vWorld.y * 5.0, vWorld.z * 0.5) + 5.0) : 0.5;
float brush = smoothstep(0.35, 0.9, metal);
float rVar = 0.45 + 0.55 * smoothstep(0.05, 0.22, rough);
float roughM = clamp(rough + ((nLarge - 0.5) * 0.20 + (nMid - 0.5) * 0.10 + (streak - 0.5) * 0.07 * brush) * rVar, 0.04, 1.0);
vec3 albedo = pow(baseCol, vec3(2.2)) * (0.92 + 0.16 * nMid) * (0.97 + 0.06 * nFine);
float metalM = clamp(metal + (nLarge - 0.5) * 0.05, 0.0, 1.0);
vec3 F0 = mix(vec3(0.04), albedo, metalM);

// ---- Procedural normal map (distance-LOD) -------------------------------
// Brushed metals get visible micro-grooves, polished glass a very faint
// waviness, rough stone stays calm. Skipped entirely past ~44 units where
// the micro detail is below a pixel.
vec3 N = Ng;
if (emission < 0.5 && nearDetail > 0.01) {
  float nStrength = (0.003 + rough * 0.013) * (0.45 + 0.55 * metal) * nearDetail;
  N = perturbNormal(vWorld, Ng, nStrength);
}

// ---- Ambient occlusion: broad cavity shading + fine contact shading ----
vec2 aoTex = vec2(1.0);
if (uAoEnabled > 0.5) {
  aoTex = texture(uAO, gl_FragCoord.xy / uResolution).rg;
}
float aoBroad = aoTex.x;
float aoContact = aoTex.y;
float aoDiff = mix(1.0, aoBroad * mix(1.0, aoContact, 0.65), 0.82);
float aoEnv = mix(1.0, aoBroad, 0.72) * mix(1.0, aoContact, 0.32);
float aoSpec = mix(1.0, aoContact, 0.22);

float NdotV = max(dot(N, V), 0.0001);
vec3 direct = vec3(0.0);

// ---- Key directional light with soft PCF shadows ------------------------
vec3 L = normalize(uKeyDir);
float NdotL = max(dot(N, L), 0.0);
if (NdotL > 0.0) {
  float sh = shadowFactor(vWorld, N, L);
  vec3 H = normalize(V + L);
  float D = distributionGGX(N, H, roughM);
  float G = geometrySmith(N, V, L, roughM);
  vec3 F = fresnelSchlick(max(dot(H, V), 0.0), F0);
  vec3 spec = min((D * G * F) / max(4.0 * NdotV * NdotL, 0.001), vec3(12.0));
  vec3 kd = (vec3(1.0) - F) * (1.0 - metalM);
  direct += (kd * albedo / PI * aoDiff + spec * aoSpec) * uKeyColor * NdotL * sh;
}

// ---- Local architectural lights ----------------------------------------
for (int i = 0; i < 6; i++) {
  vec3 lv = uPointPos[i] - vWorld;
  float d2 = dot(lv, lv);
  float dist = sqrt(d2);
  vec3 lp = lv / max(dist, 0.0001);
  float ndl = max(dot(N, lp), 0.0);
  if (ndl > 0.0 && d2 < 2600.0) {
    float atten = 1.0 / (1.0 + 0.06 * dist + 0.024 * d2);
    vec3 H = normalize(V + lp);
    float D = distributionGGX(N, H, roughM);
    float G = geometrySmith(N, V, lp, roughM);
    vec3 F = fresnelSchlick(max(dot(H, V), 0.0), F0);
    vec3 spec = min((D * G * F) / max(4.0 * NdotV * ndl, 0.001), vec3(12.0));
    vec3 kd = (vec3(1.0) - F) * (1.0 - metalM);
    direct += (kd * albedo / PI * aoDiff + spec * aoSpec) * uPointColor[i] * ndl * atten;
  }
}

// ---- Ambient + procedural reflections ----------------------------------
vec3 R = reflect(-V, N);
vec3 envSpec = environment(vWorld, R, roughM);

// ---- Planar reflection: projected mirror pass for the polished base -----
// The floor is the one large planar mirror in the scene; a dedicated mirror
// camera renders the architecture above it into a half-resolution HDR target
// which is projected here, softened and rippled by the procedural normal.
float floorMat = (1.0 - smoothstep(0.006, 0.02, abs(vParams.x - 0.42)))
               * (1.0 - smoothstep(0.006, 0.02, abs(vParams.y - 0.15)));
float floorMask = uPlanarOn * floorMat * smoothstep(0.55, 0.85, Ng.y);
if (floorMask > 0.001) {
  vec4 rc = uReflectVP * vec4(vWorld, 1.0);
  vec2 ruv = rc.xy / max(rc.w, 0.0001) * 0.5 + 0.5;
  ruv += N.xz * 0.010;
  float blur = 0.0012 + roughM * 0.010;
  vec3 planar = texture(uPlanar, ruv).rgb * 0.36;
  planar += texture(uPlanar, ruv + vec2(blur, blur * 0.4)).rgb * 0.16;
  planar += texture(uPlanar, ruv + vec2(-blur, blur * 0.6)).rgb * 0.16;
  planar += texture(uPlanar, ruv + vec2(blur * 0.5, -blur)).rgb * 0.16;
  planar += texture(uPlanar, ruv + vec2(-blur * 0.7, -blur * 0.5)).rgb * 0.16;
  vec2 edge = smoothstep(vec2(0.0), vec2(0.035), ruv) * (1.0 - smoothstep(vec2(0.965), vec2(1.0), ruv));
  envSpec = mix(envSpec, planar * 0.92 + envSpec * 0.10, floorMask * edge.x * edge.y);
}

vec3 Fenv = F0 + (max(vec3(1.0 - roughM), F0) - F0) * pow(1.0 - NdotV, 5.0);
vec3 skyAmb = vec3(0.050, 0.055, 0.070);
vec3 groundAmb = vec3(0.055, 0.042, 0.028);
vec3 ambient = albedo * (1.0 - metalM) * mix(groundAmb, skyAmb, 0.5 + 0.5 * N.y);
ambient *= mix(0.40, 1.0, aoBroad) * mix(0.55, 1.0, aoContact);
vec3 color = direct + ambient + envSpec * Fenv * aoEnv;

// ---- Fresnel rim light ---------------------------------------------------
// A soft view-dependent lift that separates silhouettes from the dark hall:
// warm champagne on metals, cool neutral on glass and graphite.
float rim = pow(clamp(1.0 - NdotV, 0.0, 1.0), 4.0);
vec3 rimTint = mix(vec3(0.40, 0.48, 0.62), vec3(1.0, 0.80, 0.52), metalM);
color += rimTint * rim * (0.10 + 0.26 * smoothstep(0.10, 0.50, roughM)) * aoEnv;

// ---- Luminous channels --------------------------------------------------
float pulse = 1.0;
if (vFlow > -500.0) {
  float wave = 0.5 + 0.5 * sin(vFlow * 0.36 - uTime * 1.05);
  pulse = 0.58 + 0.62 * pow(wave, 3.0);
}
color += pow(baseCol, vec3(2.2)) * emission * pulse * 1.15;

// ---- Atmospheric depth --------------------------------------------------
float dist = camDist;
float fogAmt = 1.0 - exp(-pow(max(dist - 8.0, 0.0) * 0.0125, 1.75));
float haze = exp(-length(vWorld - vec3(0.0, 11.0, -31.0)) * 0.05);
vec3 fogCol = vec3(0.006, 0.0065, 0.008) + vec3(0.060, 0.042, 0.024) * haze;
color = mix(color, fogCol, clamp(fogAmt, 0.0, 0.92));

oColor = vec4(max(color, vec3(0.0)), 1.0);
}`;

const DEPTH_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
uniform mat4 uViewProj;
void main() {
gl_Position = uViewProj * vec4(aPos, 1.0);
}`;

const DEPTH_FS = `#version 300 es
precision highp float;
void main() {}`;

const SHADOW_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
uniform mat4 uLightViewProj;
void main() {
gl_Position = uLightViewProj * vec4(aPos, 1.0);
}`;

const SHADOW_FS = `#version 300 es
precision highp float;
out vec4 oColor;
void main() {
// Float-colour shadow maps store the depth; depth-only mode discards this.
oColor = vec4(gl_FragCoord.z, 0.0, 0.0, 1.0);
}`;

const FS_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
out vec2 vUv;
void main() {
vUv = aPos * 0.5 + 0.5;
gl_Position = vec4(aPos, 1.0, 1.0);
}`;

const AO_FS = `#version 300 es
precision highp float;
uniform sampler2D uDepth;
uniform vec2 uFullTexel;
uniform float uNear;
uniform float uFar;
uniform float uRadius;
uniform float uRadius2;
uniform float uScale;
uniform float uStrength;
uniform float uStrength2;
in vec2 vUv;
out vec4 oColor;

float linDepth(float d) {
float z = d * 2.0 - 1.0;
return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
}

float ign(vec2 p) {
return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

const int AO_BROAD = 12;
const int AO_CONTACT = 8;
const float GOLDEN = 2.39996323;

void main() {
float d = texture(uDepth, vUv).r;
if (d >= 0.9999) {
  oColor = vec4(1.0, 1.0, 1.0, 1.0);
  return;
}
float zc = linDepth(d);
float rot = ign(gl_FragCoord.xy) * 6.2831853;

// Broad occlusion: crevices and overlapping architectural volumes.
float radPx = clamp(uRadius * uScale / zc, 2.0, 72.0);
vec2 radUV = vec2(radPx) * uFullTexel;
float occ = 0.0;
for (int i = 0; i < AO_BROAD; i++) {
  float t = (float(i) + 0.5) / float(AO_BROAD);
  float a = rot + float(i) * GOLDEN;
  vec2 off = vec2(cos(a), sin(a)) * sqrt(t) * radUV;
  float zs = linDepth(texture(uDepth, vUv + off).r);
  float diff = zc - zs;
  if (diff > 0.05) {
    float range = smoothstep(0.0, 1.0, (uRadius * 1.6) / max(diff, 0.001));
    occ += range * clamp(diff / uRadius, 0.0, 1.0);
  }
}
float aoBroad = 1.0 - clamp(occ / float(AO_BROAD) * uStrength, 0.0, 1.0);

// Contact occlusion: short radius, crisp grounding where surfaces meet.
float rad2Px = clamp(uRadius2 * uScale / zc, 1.5, 22.0);
vec2 rad2UV = vec2(rad2Px) * uFullTexel;
float occ2 = 0.0;
for (int i = 0; i < AO_CONTACT; i++) {
  float t = (float(i) + 0.5) / float(AO_CONTACT);
  float a = rot + 2.1 + float(i) * GOLDEN;
  vec2 off = vec2(cos(a), sin(a)) * sqrt(t) * rad2UV;
  float zs = linDepth(texture(uDepth, vUv + off).r);
  float diff = zc - zs;
  if (diff > 0.015) {
    float range = smoothstep(0.0, 1.0, (uRadius2 * 1.8) / max(diff, 0.001));
    occ2 += range * clamp(diff / uRadius2, 0.0, 1.0);
  }
}
float aoContact = 1.0 - clamp(occ2 / float(AO_CONTACT) * uStrength2, 0.0, 1.0);
oColor = vec4(aoBroad, aoContact, 1.0, 1.0);
}`;

const BRIGHT_FS = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform float uThreshold;
in vec2 vUv;
out vec4 oColor;
void main() {
vec3 c = texture(uTex, vUv).rgb;
float br = max(c.r, max(c.g, c.b));
float knee = 0.5;
float soft = clamp(br - uThreshold + knee, 0.0, 2.0 * knee);
soft = soft * soft / (4.0 * knee + 0.0001);
float contrib = max(soft, br - uThreshold) / max(br, 0.0001);
oColor = vec4(c * contrib, 1.0);
}`;

const BLUR_FS = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uDirection;
uniform vec2 uTexel;
in vec2 vUv;
out vec4 oColor;
void main() {
vec2 off = uDirection * uTexel;
vec3 c = texture(uTex, vUv).rgb * 0.2270270270;
c += texture(uTex, vUv + off * 1.3846153846).rgb * 0.3162162162;
c += texture(uTex, vUv - off * 1.3846153846).rgb * 0.3162162162;
c += texture(uTex, vUv + off * 3.2307692308).rgb * 0.0702702703;
c += texture(uTex, vUv - off * 3.2307692308).rgb * 0.0702702703;
oColor = vec4(c, 1.0);
}`;

const VOL_FS = `#version 300 es
precision highp float;
uniform sampler2D uDepth;
uniform mat4 uInvViewProj;
uniform vec3 uCamPos;
uniform float uTime;
uniform float uVolStrength;
in vec2 vUv;
out vec4 oColor;

vec3 worldFromDepth(vec2 uv, float depth) {
vec4 ndc = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
vec4 wp = uInvViewProj * ndc;
return wp.xyz / wp.w;
}

// Single-scattering ray march through a drifting haze field, evaluated at half
// resolution (soft by nature) so the full-resolution composite pays one fetch.
vec3 volumetricScatter(vec3 ro, vec3 rd, float maxDist, float jitter) {
const int STEPS = 10;
float dt = maxDist / float(STEPS);
float t = dt * jitter;
vec3 scatter = vec3(0.0);
float trans = 1.0;
vec3 lc = vec3(0.0, 11.0, -31.0);
for (int i = 0; i < STEPS; i++) {
  vec3 p = ro + rd * t;
  float d2 = dot(lc - p, lc - p);
  float wisp = 0.72 + 0.28 * sin(p.x * 0.21 + uTime * 0.06) * sin(p.y * 0.27 - uTime * 0.045) * sin(p.z * 0.18 + uTime * 0.05);
  float dens = 0.018 + 0.055 * exp(-d2 / 260.0) + 0.020 * exp(-max(p.y + 4.0, 0.0) * 0.22);
  dens *= wisp;
  float sigma = dens * 0.035;
  vec3 lum = vec3(1.0, 0.74, 0.46) * (1.9 / (1.0 + d2 * 0.02)) + vec3(0.34, 0.27, 0.20) * 0.18;
  scatter += trans * lum * sigma * dt;
  trans *= exp(-sigma * dt);
  t += dt;
}
return scatter;
}

void main() {
float d = texture(uDepth, vUv).r;
bool sky = d >= 0.9999;
vec3 wp = worldFromDepth(vUv, d);
vec3 rd = normalize(wp - uCamPos);
float sceneDist = sky ? 110.0 : min(length(wp - uCamPos), 110.0);
float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
oColor = vec4(volumetricScatter(uCamPos, rd, sceneDist, jitter) * uVolStrength, 1.0);
}`;

const TAA_FS = `#version 300 es
precision highp float;
uniform sampler2D uCurrent;
uniform sampler2D uHistory;
uniform sampler2D uDepth;
uniform mat4 uInvViewProj;
uniform mat4 uPrevViewProj;
uniform vec2 uResolution;
uniform float uBlend;
uniform float uValid;
in vec2 vUv;
out vec4 oColor;

void main() {
vec3 cur = texture(uCurrent, vUv).rgb;
if (uValid < 0.5) {
  oColor = vec4(cur, 1.0);
  return;
}

// Reproject this pixel into the previous frame through world space. The
// scene is static, so depth is enough: no per-object motion vectors needed.
float d = texture(uDepth, vUv).r;
vec4 ndc = vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
vec4 wp = uInvViewProj * ndc;
wp /= wp.w;
vec4 pc = uPrevViewProj * wp;
vec2 puv = pc.xy / pc.w * 0.5 + 0.5;

float inBounds = step(0.001, puv.x) * step(puv.x, 0.999) * step(0.001, puv.y) * step(puv.y, 0.999) * step(0.0001, pc.w);
vec3 hist = cur;
if (inBounds > 0.5) {
  hist = texture(uHistory, puv).rgb;
  // 3x3 neighbourhood clamp: rejects stale history at disocclusions and on
  // the travelling light pulses while keeping genuine detail.
  vec2 texel = 1.0 / uResolution;
  vec3 m1 = texture(uCurrent, vUv + texel * vec2(-1.0, -1.0)).rgb;
  vec3 m2 = texture(uCurrent, vUv + texel * vec2( 1.0, -1.0)).rgb;
  vec3 m3 = texture(uCurrent, vUv + texel * vec2(-1.0,  1.0)).rgb;
  vec3 m4 = texture(uCurrent, vUv + texel * vec2( 1.0,  1.0)).rgb;
  vec3 lo = min(cur, min(min(m1, m2), min(m3, m4)));
  vec3 hi = max(cur, max(max(m1, m2), max(m3, m4)));
  vec3 ext = (hi - lo) * 0.07 + 0.0015;
  hist = clamp(hist, lo - ext, hi + ext);
} else {
  inBounds = 0.0;
}

float blend = mix(1.0, uBlend, inBounds);
oColor = vec4(mix(hist, cur, blend), 1.0);
}`;

const COMPOSITE_FS = `#version 300 es
precision highp float;
uniform sampler2D uScene;
uniform sampler2D uDepth;
uniform sampler2D uBloom;
uniform vec2 uResolution;
uniform float uNear;
uniform float uFar;
uniform float uExposure;
uniform float uBloomStrength;
uniform float uTime;
uniform float uFocus;
uniform float uDofRadius;
uniform float uSharpen;
uniform vec2 uRingUv;
uniform sampler2D uVol;
uniform float uVolOn;
in vec2 vUv;
out vec4 oColor;

float linDepth(float d) {
float z = d * 2.0 - 1.0;
return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
}

vec3 aces(vec3 x) {
const float a = 2.51;
const float b = 0.03;
const float c = 2.43;
const float d = 0.59;
const float e = 0.14;
return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
float d = texture(uDepth, vUv).r;
float z = linDepth(d);
bool sky = d >= 0.9999;

// Subtle depth of field: the ring stays crisp, far structure melts into haze.
float coc = 0.0;
if (!sky) {
  float farCoc = smoothstep(uFocus * 1.12, uFocus * 2.10, z);
  float nearCoc = smoothstep(uFocus * 0.46, uFocus * 0.12, z) * 0.72;
  coc = clamp(max(farCoc, nearCoc), 0.0, 1.0);
}
vec3 scene = texture(uScene, vUv).rgb;

// Contrast-adaptive unsharp mask: restores edge crispness after TAA and at
// reduced internal resolution (kept modest so it never rings).
if (uSharpen > 0.001) {
  vec2 stex = 1.0 / uResolution;
  vec3 sb = 0.25 * (
    texture(uScene, vUv + vec2(stex.x, 0.0)).rgb +
    texture(uScene, vUv - vec2(stex.x, 0.0)).rgb +
    texture(uScene, vUv + vec2(0.0, stex.y)).rgb +
    texture(uScene, vUv - vec2(0.0, stex.y)).rgb
  );
  scene = max(scene + (scene - sb) * uSharpen, vec3(0.0));
}

if (coc > 0.004) {
  float rad = uDofRadius * coc;
  vec3 acc = scene;
  float wsum = 1.0;
  for (int i = 0; i < 8; i++) {
    float fi = float(i) + 0.5;
    float a = fi * 2.39996323;
    float rr = sqrt(fi / 8.0) * rad;
    vec2 off = vec2(cos(a), sin(a)) * rr / uResolution;
    acc += texture(uScene, vUv + off).rgb;
    wsum += 1.0;
  }
  scene = acc / wsum;
}

// Atmospheric backdrop: deep warm haze radiating from behind the ring.
if (sky) {
  vec2 d = (vUv - uRingUv) * vec2(uResolution.x / uResolution.y, 1.0);
  float r = length(d);
  vec3 bg = vec3(0.0042, 0.0047, 0.0065);
  bg += vec3(0.10, 0.066, 0.036) * exp(-r * 3.3) * 0.30;
  bg += vec3(0.055, 0.036, 0.020) * exp(-r * 1.25) * 0.17;
  scene = bg;
}

// Volumetric fog is ray-marched at half resolution in its own pass (soft by
// nature) so the full-resolution composite only pays one bilinear fetch.
if (uVolOn > 0.5) scene += texture(uVol, vUv).rgb;

vec3 bloom = texture(uBloom, vUv).rgb;
vec3 hdr = scene + bloom * uBloomStrength;
hdr *= uExposure;

vec3 col = aces(hdr);
col = pow(col, vec3(1.0 / 2.2));

// Warm grade and gentle contrast.
float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
col = mix(vec3(luma), col, 1.07);
col *= mix(vec3(0.975, 0.985, 1.02), vec3(1.02, 1.0, 0.97), smoothstep(0.02, 0.6, luma));
col = col * col * (3.0 - 2.0 * col) * 0.14 + col * 0.86;

// Vignette.
vec2 q = vUv * 2.0 - 1.0;
float vig = 1.0 - smoothstep(0.40, 1.62, dot(q, q));
col *= mix(0.66, 1.0, vig);

// Fine film grain.
float grain = fract(sin(dot(vUv * uResolution + uTime * 13.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
col += grain * 0.006;
oColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

/* -------------------------------------------------------------------------- */
/* Small helpers                                                               */
/* -------------------------------------------------------------------------- */

type Mat4 = Float32Array;

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));
const clamp01 = (value: number): number => clamp(value, 0, 1);

function smootherstep(t: number): number {
  const x = clamp01(t);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

interface SpringState {
  x: number;
  v: number;
}

/** Critically damped spring (SmoothDamp): continuous, overshoot-free motion. */
function smoothDamp(state: SpringState, target: number, smoothTime: number, dt: number): number {
  const omega = 2 / Math.max(0.0001, smoothTime);
  const x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = state.x - target;
  const temp = (state.v + omega * change) * dt;
  state.v = (state.v - omega * temp) * exp;
  state.x = target + (change + temp) * exp;
  return state.x;
}

function sub(a: number[], b: number[]): number[] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a: number[], b: number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: number[], b: number[]): number[] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function norm(v: number[]): number[] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function mat4Ortho(l: number, r: number, b: number, t: number, n: number, f: number): Mat4 {
  return new Float32Array([
    2 / (r - l), 0, 0, 0,
    0, 2 / (t - b), 0, 0,
    0, 0, -2 / (f - n), 0,
    -(r + l) / (r - l), -(t + b) / (t - b), -(f + n) / (f - n), 1,
  ]);
}

function mat4LookAt(eye: number[], target: number[], up: number[]): Mat4 {
  const f = norm(sub(target, eye));
  const s = norm(cross(f, up));
  const u = cross(s, f);
  return new Float32Array([
    s[0], u[0], -f[0], 0,
    s[1], u[1], -f[1], 0,
    s[2], u[2], -f[2], 0,
    -dot(s, eye), -dot(u, eye), dot(f, eye), 1,
  ]);
}

function mat4Mul(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) sum += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = sum;
    }
  }
  return out;
}

/** Project a world point through a column-major view-projection matrix to UV. */
function projectPoint(vp: Mat4, p: [number, number, number]): [number, number] {
  const x = vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12];
  const y = vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13];
  const w = vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15];
  if (Math.abs(w) < 1e-5) return [0.5, 0.58];
  return [(x / w) * 0.5 + 0.5, (y / w) * 0.5 + 0.5];
}

// Column-major 4x4 inverse (used to rebuild world positions from depth in the
// volumetric fog pass). Returns identity if the matrix is singular.
function mat4Invert(m: Mat4): Mat4 {
  const out = new Float32Array(16);
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];
  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  det = 1.0 / det;
  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}

// Mirror across the polished base floor (plane y = FLOOR_Y).
const FLOOR_Y = -8.3;
const MIRROR_FLOOR = new Float32Array([
  1, 0, 0, 0,
  0, -1, 0, 0,
  0, 0, 1, 0,
  0, 2 * FLOOR_Y, 0, 1,
]);

// Skip the mirror pass when the polished floor is outside the view (for
// example in the ring close-ups): project a coarse floor grid and test it.
const FLOOR_PROBES: ReadonlyArray<readonly [number, number]> = [
  [-34, -24], [0, -24], [34, -24],
  [-34, 0], [0, 0], [34, 0],
  [-34, 22], [0, 22], [34, 22],
  [0, -44], [-22, -44], [22, -44],
];

function floorVisible(vp: Mat4): boolean {
  for (let i = 0; i < FLOOR_PROBES.length; i += 1) {
    const x = FLOOR_PROBES[i][0];
    const z = FLOOR_PROBES[i][1];
    const cx = vp[0] * x + vp[4] * FLOOR_Y + vp[8] * z + vp[12];
    const cy = vp[1] * x + vp[5] * FLOOR_Y + vp[9] * z + vp[13];
    const cw = vp[3] * x + vp[7] * FLOOR_Y + vp[11] * z + vp[15];
    if (cw > 0.1) {
      const nx = cx / cw;
      const ny = cy / cw;
      if (nx > -1.15 && nx < 1.15 && ny > -1.15 && ny < 1.15) return true;
    }
  }
  return false;
}

// Tileable smooth value noise baked into a 64^3 R8 3D texture (8 lattice cells
// per axis, quintic interpolation in JS + trilinear in hardware). One texture
// fetch replaces the old 8-hash procedural vnoise in the main shader.
function createNoiseTexture3D(gl: WebGL2RenderingContext, size: number, lattice: number): WebGLTexture {
  const data = new Uint8Array(size * size * size);
  const rand = (x: number, y: number, z: number): number => {
    let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return ((h >>> 0) % 100000) / 100000;
  };
  const lat = (x: number, y: number, z: number): number =>
    rand(((x % lattice) + lattice) % lattice, ((y % lattice) + lattice) % lattice, ((z % lattice) + lattice) % lattice);
  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const fx = (x / size) * lattice;
        const fy = (y / size) * lattice;
        const fz = (z / size) * lattice;
        const x0 = Math.floor(fx) % lattice;
        const y0 = Math.floor(fy) % lattice;
        const z0 = Math.floor(fz) % lattice;
        const tx = fx - Math.floor(fx);
        const ty = fy - Math.floor(fy);
        const tz = fz - Math.floor(fz);
        const sx = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
        const sy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
        const sz = tz * tz * tz * (tz * (tz * 6 - 15) + 10);
        const x1 = (x0 + 1) % lattice;
        const y1 = (y0 + 1) % lattice;
        const z1 = (z0 + 1) % lattice;
        const c000 = lat(x0, y0, z0);
        const c100 = lat(x1, y0, z0);
        const c010 = lat(x0, y1, z0);
        const c110 = lat(x1, y1, z0);
        const c001 = lat(x0, y0, z1);
        const c101 = lat(x1, y0, z1);
        const c011 = lat(x0, y1, z1);
        const c111 = lat(x1, y1, z1);
        const c00 = c000 + (c100 - c000) * sx;
        const c10 = c010 + (c110 - c010) * sx;
        const c01 = c001 + (c101 - c001) * sx;
        const c11 = c011 + (c111 - c011) * sx;
        const c0 = c00 + (c10 - c00) * sy;
        const c1 = c01 + (c11 - c01) * sy;
        data[x + y * size + z * size * size] = Math.round((c0 + (c1 - c0) * sz) * 255);
      }
    }
  }
  const tex = gl.createTexture();
  if (!tex) throw new Error('Could not create noise texture.');
  gl.bindTexture(gl.TEXTURE_3D, tex);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.REPEAT);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, size, size, size, 0, gl.RED, gl.UNSIGNED_BYTE, data);
  return tex;
}

/* -------------------------------------------------------------------------- */
/* Blood WASM exports                                                          */
/* -------------------------------------------------------------------------- */

interface BloodExports {
  memory: WebAssembly.Memory;
  blood_alloc(bytes: number, align: number): number;
  blood_free(ptr: number, bytes: number): void;
  scene_vertex_count(): number;
  fill_scene(ptr: number, len: number): number;
  fill_lights(ptr: number, len: number): number;
  update_camera(time: number, scroll: number, mouseX: number, mouseY: number, aspect: number, outPtr: number, outLen: number): number;
  __wasm_call_ctors?: () => void;
}

/* -------------------------------------------------------------------------- */
/* Renderer core (WebGL2)                                                      */
/* -------------------------------------------------------------------------- */

interface StageCaps {
  msaa: number;
  taa: boolean;
  hdr: boolean;
  ao: boolean;
  dof: boolean;
  planar: boolean;
  volumetric: boolean;
  shadow: string;
}

interface StageRenderer {
  resize(cssWidth: number, cssHeight: number, devicePixelRatio: number, renderScale: number): void;
  render(sceneT: number, time: number, mouseX: number, mouseY: number): void;
  readonly caps: StageCaps;
  readonly software: boolean;
  dispose(): void;
}

interface ColorTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  depth: WebGLRenderbuffer | null;
  w: number;
  h: number;
  ok: boolean;
}

interface DepthTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  w: number;
  h: number;
  ok: boolean;
}

interface RenderTargets {
  w: number;
  h: number;
  depth: DepthTarget;
  ao: ColorTarget;
  single: ColorTarget;
  bloomA: ColorTarget;
  bloomB: ColorTarget;
  taaA: ColorTarget;
  taaB: ColorTarget;
  planar: ColorTarget | null;
  vol: ColorTarget;
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string, label: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Unable to create shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'unknown error';
    gl.deleteShader(shader);
    throw new Error(`Shader compile failed (${label}): ${log}`);
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext, vsSource: string, fsSource: string, label: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource, `${label} vs`);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource, `${label} fs`);
  const program = gl.createProgram();
  if (!program) throw new Error('Unable to create program');
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? 'unknown error';
    gl.deleteProgram(program);
    throw new Error(`Shader link failed (${label}): ${log}`);
  }
  return program;
}

function uniform(gl: WebGL2RenderingContext, program: WebGLProgram, name: string): WebGLUniformLocation | null {
  return gl.getUniformLocation(program, name) ?? gl.getUniformLocation(program, `${name}[0]`);
}

async function createStageRenderer(canvas: HTMLCanvasElement, tier: QualityTier): Promise<StageRenderer | null> {
  /* Blood module ------------------------------------------------------------ */
  const raw = atob(SCENE_WASM_BASE64);
  const wasmBytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) wasmBytes[i] = raw.charCodeAt(i);
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  const ex = instance.exports as unknown as BloodExports;
  if (typeof ex.__wasm_call_ctors === 'function') ex.__wasm_call_ctors();

  /* WebGL context ------------------------------------------------------------ */
  const glMaybe = canvas.getContext('webgl2', {
    antialias: false,
    alpha: false,
    depth: true,
    stencil: false,
    powerPreference: 'high-performance',
  });
  if (!glMaybe) return null;
  const gl: WebGL2RenderingContext = glMaybe;

  const extFloat = gl.getExtension('EXT_color_buffer_float');
  const extHalf = gl.getExtension('EXT_color_buffer_half_float');
  const floatLinear = !!gl.getExtension('OES_texture_float_linear');
  const canFloat = !!(extFloat || extHalf);
  const hdrInternal = canFloat ? gl.RGBA16F : gl.RGBA8;
  const hdrType = canFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
  const maxTextureSize = (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) || 2048;

  const caps: StageCaps = { msaa: 0, taa: false, hdr: canFloat, ao: false, dof: false, planar: false, volumetric: false, shadow: 'depth' };

  /* Programs ------------------------------------------------------------------ */
  const mainProgram = createProgram(gl, MAIN_VS, MAIN_FS, 'main');
  const depthProgram = createProgram(gl, DEPTH_VS, DEPTH_FS, 'depth');
  const shadowProgram = createProgram(gl, SHADOW_VS, SHADOW_FS, 'shadow');
  const aoProgram = createProgram(gl, FS_VS, AO_FS, 'ao');
  const brightProgram = createProgram(gl, FS_VS, BRIGHT_FS, 'bright');
  const blurProgram = createProgram(gl, FS_VS, BLUR_FS, 'blur');
  const compositeProgram = createProgram(gl, FS_VS, COMPOSITE_FS, 'composite');
  const volProgram = createProgram(gl, FS_VS, VOL_FS, 'vol');
  const taaProgram = createProgram(gl, FS_VS, TAA_FS, 'taa');

  /* Geometry from Blood -------------------------------------------------------- */
  const vertexCount = ex.scene_vertex_count() >>> 0;
  if (!vertexCount) throw new Error('Blood returned an empty scene.');
  const floatCount = vertexCount * 13;
  const scenePtr = ex.blood_alloc(floatCount * 4, 16) >>> 0;
  if (!scenePtr) throw new Error('Could not allocate scene geometry.');
  const written = ex.fill_scene(scenePtr, floatCount) >>> 0;
  if (written !== floatCount) throw new Error('Scene geometry was truncated.');
  // Own a copy: the WASM arena is reused by the light/camera queries below.
  const sceneData = new Float32Array(ex.memory.buffer, scenePtr, written).slice();
  ex.blood_free(scenePtr, floatCount * 4);

  const vao = gl.createVertexArray();
  const vbo = gl.createBuffer();
  if (!vao || !vbo) throw new Error('Could not create scene buffers.');
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, sceneData, gl.STATIC_DRAW);
  const stride = 13 * 4;
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 3, gl.FLOAT, false, stride, 24);
  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(3, 3, gl.FLOAT, false, stride, 36);
  gl.enableVertexAttribArray(4);
  gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, 48);
  gl.bindVertexArray(null);

  /* Lights from Blood --------------------------------------------------------- */
  const lightPtr = ex.blood_alloc(64 * 4, 16) >>> 0;
  const lightCount = ex.fill_lights(lightPtr, 64) >>> 0;
  const lightData = new Float32Array(ex.memory.buffer, lightPtr, lightCount).slice();
  ex.blood_free(lightPtr, 64 * 4);
  const keyDir = lightData.slice(0, 3);
  const keyColor = lightData.slice(3, 6);
  const pointPos: number[] = [];
  const pointColor: number[] = [];
  for (let i = 0; i < 6; i += 1) {
    const o = 6 + i * 6;
    pointPos.push(lightData[o], lightData[o + 1], lightData[o + 2]);
    pointColor.push(lightData[o + 3], lightData[o + 4], lightData[o + 5]);
  }
  const pointPosArray = new Float32Array(pointPos);
  const pointColorArray = new Float32Array(pointColor);

  const camPtr = ex.blood_alloc(20 * 4, 16) >>> 0;
  const camBuffer = () => new Float32Array(ex.memory.buffer, camPtr, 20);

  /* Fullscreen triangle ------------------------------------------------------- */
  const fsVao = gl.createVertexArray();
  const fsVbo = gl.createBuffer();
  if (!fsVao || !fsVbo) throw new Error('Could not create fullscreen geometry.');
  gl.bindVertexArray(fsVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, fsVbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  /* Texture / target helpers ---------------------------------------------------- */
  function createTexture(
    w: number,
    h: number,
    internalFormat: number,
    format: number,
    type: number,
    filter: number,
  ): WebGLTexture {
    const tex = gl!.createTexture();
    if (!tex) throw new Error('Could not create texture.');
    gl!.bindTexture(gl!.TEXTURE_2D, tex);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, filter);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, filter);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE);
    gl!.texImage2D(gl!.TEXTURE_2D, 0, internalFormat, w, h, 0, format, type, null);
    return tex;
  }

  function createColorTarget(w: number, h: number, options: { hdr?: boolean; depth?: boolean }): ColorTarget {
    const hdr = !!options.hdr;
    const tex = createTexture(w, h, hdr ? hdrInternal : gl!.RGBA8, gl!.RGBA, hdr ? hdrType : gl!.UNSIGNED_BYTE, gl!.LINEAR);
    const fbo = gl!.createFramebuffer();
    if (!fbo) throw new Error('Could not create framebuffer.');
    gl!.bindFramebuffer(gl!.FRAMEBUFFER, fbo);
    gl!.framebufferTexture2D(gl!.FRAMEBUFFER, gl!.COLOR_ATTACHMENT0, gl!.TEXTURE_2D, tex, 0);
    let depth: WebGLRenderbuffer | null = null;
    if (options.depth) {
      depth = gl!.createRenderbuffer();
      if (depth) {
        gl!.bindRenderbuffer(gl!.RENDERBUFFER, depth);
        gl!.renderbufferStorage(gl!.RENDERBUFFER, gl!.DEPTH_COMPONENT24, w, h);
        gl!.framebufferRenderbuffer(gl!.FRAMEBUFFER, gl!.DEPTH_ATTACHMENT, gl!.RENDERBUFFER, depth);
      }
    }
    gl!.drawBuffers([gl!.COLOR_ATTACHMENT0]);
    const ok = gl!.checkFramebufferStatus(gl!.FRAMEBUFFER) === gl!.FRAMEBUFFER_COMPLETE;
    gl!.bindFramebuffer(gl!.FRAMEBUFFER, null);
    return { fbo, tex, depth, w, h, ok };
  }

  function createDepthTarget(w: number, h: number): DepthTarget {
    const tex = createTexture(w, h, gl!.DEPTH_COMPONENT24, gl!.DEPTH_COMPONENT, gl!.UNSIGNED_INT, gl!.NEAREST);
    const fbo = gl!.createFramebuffer();
    if (!fbo) throw new Error('Could not create depth framebuffer.');
    gl!.bindFramebuffer(gl!.FRAMEBUFFER, fbo);
    gl!.framebufferTexture2D(gl!.FRAMEBUFFER, gl!.DEPTH_ATTACHMENT, gl!.TEXTURE_2D, tex, 0);
    gl!.drawBuffers([gl!.NONE]);
    gl!.readBuffer(gl!.NONE);
    const ok = gl!.checkFramebufferStatus(gl!.FRAMEBUFFER) === gl!.FRAMEBUFFER_COMPLETE;
    gl!.bindFramebuffer(gl!.FRAMEBUFFER, null);
    return { fbo, tex, w, h, ok };
  }

  function destroyColorTarget(target: ColorTarget | null): void {
    if (!target) return;
    gl!.deleteFramebuffer(target.fbo);
    gl!.deleteTexture(target.tex);
    if (target.depth) gl!.deleteRenderbuffer(target.depth);
  }

  function destroyDepthTarget(target: DepthTarget): void {
    gl!.deleteFramebuffer(target.fbo);
    gl!.deleteTexture(target.tex);
  }

  function destroyTargets(t: RenderTargets | null): void {
    if (!t) return;
    destroyDepthTarget(t.depth);
    destroyColorTarget(t.ao);
    destroyColorTarget(t.single);
    destroyColorTarget(t.bloomA);
    destroyColorTarget(t.bloomB);
    destroyColorTarget(t.taaA);
    destroyColorTarget(t.taaB);
    destroyColorTarget(t.planar);
    destroyColorTarget(t.vol);
  }

  /* 1x1 white fallback sampler -------------------------------------------------- */
  const whiteTex = createTexture(1, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST);
  gl.bindTexture(gl.TEXTURE_2D, whiteTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));

  // Baked procedural noise (replaces per-pixel hashing in the main shader).
  const noiseTex = createNoiseTexture3D(gl, 64, 8);

  // Software rasterisers (SwiftShader / llvmpipe) keep fixed resolution so
  // capture tooling and CPU fallbacks stay crisp; real GPUs adapt dynamically.
  const dbgInfo = gl.getExtension('WEBGL_debug_renderer_info');
  const rendererName = dbgInfo ? String(gl.getParameter(dbgInfo.UNMASKED_RENDERER_WEBGL) || '') : '';
  const software = /swiftshader|llvmpipe|software|basic render/i.test(rendererName);

  /* Shadow map (static scene + static key light) ------------------------------- */
  // R32F colour storage allows hardware-filtered depth reads (needed for the
  // wide, smooth PCSS kernel); a depth texture is the fallback.
  const SHADOW_SIZE = Math.min(tier.shadowSize, maxTextureSize);
  let shadowFloat = false;
  let shadowTex: WebGLTexture | null = null;
  let shadowFbo: WebGLFramebuffer | null = null;
  if (extFloat && floatLinear) {
    const tex = createTexture(SHADOW_SIZE, SHADOW_SIZE, gl.R32F, gl.RED, gl.FLOAT, gl.LINEAR);
    const fbo = gl.createFramebuffer();
    const rb = gl.createRenderbuffer();
    if (fbo && rb) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, SHADOW_SIZE, SHADOW_SIZE);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
        shadowTex = tex;
        shadowFbo = fbo;
        shadowFloat = true;
      } else {
        gl.deleteFramebuffer(fbo);
        gl.deleteRenderbuffer(rb);
        gl.deleteTexture(tex);
      }
    }
  }
  if (!shadowFloat) {
    shadowTex = createTexture(SHADOW_SIZE, SHADOW_SIZE, gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, gl.NEAREST);
    shadowFbo = gl.createFramebuffer();
    if (!shadowFbo) throw new Error('Could not create shadow framebuffer.');
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadowTex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('Shadow framebuffer is incomplete on this device.');
    }
  }
  caps.shadow = `${shadowFloat ? 'r32f' : 'depth'}@${SHADOW_SIZE}`;

  // Auto-fit the directional shadow frustum to the architectural bounds so every
  // texel of the shadow map is spent on real geometry.
  const shadowFit = (() => {
    const lightCenter = [0, 8, -24];
    const lightDist = 112;
    const lightEye = [
      lightCenter[0] + keyDir[0] * lightDist,
      lightCenter[1] + keyDir[1] * lightDist,
      lightCenter[2] + keyDir[2] * lightDist,
    ];
    const view = mat4LookAt(lightEye, lightCenter, [0, 1, 0]);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < vertexCount; i += 1) {
      const o = i * 13;
      const wx = sceneData[o];
      const wy = sceneData[o + 1];
      const wz = sceneData[o + 2];
      // The huge base plane does not need to drive the fit — the architectural
      // bounds below still cover the visible floor where cast shadows land.
      if (wy < -5.5) continue;
      const lx = view[0] * wx + view[4] * wy + view[8] * wz + view[12];
      const ly = view[1] * wx + view[5] * wy + view[9] * wz + view[13];
      const lz = view[2] * wx + view[6] * wy + view[10] * wz + view[14];
      if (lx < minX) minX = lx;
      if (lx > maxX) maxX = lx;
      if (ly < minY) minY = ly;
      if (ly > maxY) maxY = ly;
      if (lz < minZ) minZ = lz;
      if (lz > maxZ) maxZ = lz;
    }
    const pad = 2.0;
    const l = minX - pad;
    const r = maxX + pad;
    const b = minY - pad;
    const t = maxY + pad;
    const near = Math.max(1.0, -maxZ - 4.0);
    const far = -minZ + 4.0;
    const proj = mat4Ortho(l, r, b, t, near, far);
    return { vp: mat4Mul(proj, view), worldW: r - l, worldH: t - b, near, far };
  })();

  gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFbo);
  gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LESS);
  gl.depthMask(true);
  gl.disable(gl.BLEND);
  gl.disable(gl.CULL_FACE);
  gl.clearDepth(1);
  if (shadowFloat) {
    gl.clearColor(1, 1, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  } else {
    gl.colorMask(false, false, false, false);
    gl.clear(gl.DEPTH_BUFFER_BIT);
  }
  gl.useProgram(shadowProgram);
  gl.uniformMatrix4fv(uniform(gl, shadowProgram, 'uLightViewProj'), false, shadowFit.vp);
  gl.bindVertexArray(vao);
  gl.drawArrays(gl.TRIANGLES, 0, vertexCount);
  gl.bindVertexArray(null);
  gl.colorMask(true, true, true, true);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);

  /* Uniform locations ----------------------------------------------------------- */
  const mainU = {
    viewProj: uniform(gl, mainProgram, 'uViewProj'),
    camPos: uniform(gl, mainProgram, 'uCamPos'),
    keyDir: uniform(gl, mainProgram, 'uKeyDir'),
    keyColor: uniform(gl, mainProgram, 'uKeyColor'),
    pointPos: uniform(gl, mainProgram, 'uPointPos'),
    pointColor: uniform(gl, mainProgram, 'uPointColor'),
    lightVP: uniform(gl, mainProgram, 'uLightVP'),
    shadowMap: uniform(gl, mainProgram, 'uShadowMap'),
    shadowWorld: uniform(gl, mainProgram, 'uShadowWorld'),
    lightRange: uniform(gl, mainProgram, 'uLightRange'),
    lightSize: uniform(gl, mainProgram, 'uLightSize'),
    ao: uniform(gl, mainProgram, 'uAO'),
    resolution: uniform(gl, mainProgram, 'uResolution'),
    aoEnabled: uniform(gl, mainProgram, 'uAoEnabled'),
    time: uniform(gl, mainProgram, 'uTime'),
    planar: uniform(gl, mainProgram, 'uPlanar'),
    reflectVP: uniform(gl, mainProgram, 'uReflectVP'),
    planarOn: uniform(gl, mainProgram, 'uPlanarOn'),
    clipY: uniform(gl, mainProgram, 'uClipY'),
    noise: uniform(gl, mainProgram, 'uNoise'),
    shadowsOn: uniform(gl, mainProgram, 'uShadowsOn'),
  };
  const depthU = { viewProj: uniform(gl, depthProgram, 'uViewProj') };
  const aoU = {
    depth: uniform(gl, aoProgram, 'uDepth'),
    fullTexel: uniform(gl, aoProgram, 'uFullTexel'),
    near: uniform(gl, aoProgram, 'uNear'),
    far: uniform(gl, aoProgram, 'uFar'),
    radius: uniform(gl, aoProgram, 'uRadius'),
    radius2: uniform(gl, aoProgram, 'uRadius2'),
    scale: uniform(gl, aoProgram, 'uScale'),
    strength: uniform(gl, aoProgram, 'uStrength'),
    strength2: uniform(gl, aoProgram, 'uStrength2'),
  };
  const brightU = {
    tex: uniform(gl, brightProgram, 'uTex'),
    threshold: uniform(gl, brightProgram, 'uThreshold'),
  };
  const blurU = {
    tex: uniform(gl, blurProgram, 'uTex'),
    direction: uniform(gl, blurProgram, 'uDirection'),
    texel: uniform(gl, blurProgram, 'uTexel'),
  };
  const compositeU = {
    scene: uniform(gl, compositeProgram, 'uScene'),
    depth: uniform(gl, compositeProgram, 'uDepth'),
    bloom: uniform(gl, compositeProgram, 'uBloom'),
    resolution: uniform(gl, compositeProgram, 'uResolution'),
    near: uniform(gl, compositeProgram, 'uNear'),
    far: uniform(gl, compositeProgram, 'uFar'),
    exposure: uniform(gl, compositeProgram, 'uExposure'),
    bloomStrength: uniform(gl, compositeProgram, 'uBloomStrength'),
    time: uniform(gl, compositeProgram, 'uTime'),
    focus: uniform(gl, compositeProgram, 'uFocus'),
    dofRadius: uniform(gl, compositeProgram, 'uDofRadius'),
    sharpen: uniform(gl, compositeProgram, 'uSharpen'),
    ringUv: uniform(gl, compositeProgram, 'uRingUv'),
    vol: uniform(gl, compositeProgram, 'uVol'),
    volOn: uniform(gl, compositeProgram, 'uVolOn'),
  };
  const volU = {
    depth: uniform(gl, volProgram, 'uDepth'),
    invViewProj: uniform(gl, volProgram, 'uInvViewProj'),
    camPos: uniform(gl, volProgram, 'uCamPos'),
    time: uniform(gl, volProgram, 'uTime'),
    strength: uniform(gl, volProgram, 'uVolStrength'),
  };
  const taaU = {
    current: uniform(gl, taaProgram, 'uCurrent'),
    history: uniform(gl, taaProgram, 'uHistory'),
    depth: uniform(gl, taaProgram, 'uDepth'),
    invViewProj: uniform(gl, taaProgram, 'uInvViewProj'),
    prevViewProj: uniform(gl, taaProgram, 'uPrevViewProj'),
    resolution: uniform(gl, taaProgram, 'uResolution'),
    blend: uniform(gl, taaProgram, 'uBlend'),
    valid: uniform(gl, taaProgram, 'uValid'),
  };

  /* Targets ------------------------------------------------------------------------- */
  const NEAR = 0.12;
  const FAR = 260.0;
  let rt: RenderTargets | null = null;
  let renderW = 0;
  let renderH = 0;

  // Temporal state: TAA history ping-pong + mirror-frame reuse.
  let taaValid = false;
  let taaSample = 0;
  let taaIndex = 0;
  let planarValid = false;
  let planarFrame = 0;
  const planarVP = new Float32Array(16);
  const prevVP = new Float32Array(16);
  const vpJ = new Float32Array(16);

  // Halton sequence used for sub-pixel TAA jitter (bases 2 and 3).
  function halton(index: number, base: number): number {
    let f = 1;
    let r = 0;
    let i = index;
    while (i > 0) {
      f /= base;
      r += f * (i % base);
      i = Math.floor(i / base);
    }
    return r;
  }

  function buildTargets(w: number, h: number): RenderTargets {
    const depth = createDepthTarget(w, h);
    const aoW = Math.max(1, Math.floor(w / 2));
    const aoH = Math.max(1, Math.floor(h / 2));
    const ao = createColorTarget(aoW, aoH, {});
    // Single-sample HDR scene target; anti-aliasing is done by TAA below.
    const single = createColorTarget(w, h, { hdr: true, depth: true });
    // Temporal history (ping-pong) for TAA.
    const taaA = createColorTarget(w, h, { hdr: true });
    const taaB = createColorTarget(w, h, { hdr: true });

    const bw = Math.max(1, Math.floor(w / 2));
    const bh = Math.max(1, Math.floor(h / 2));
    const bloomA = createColorTarget(bw, bh, { hdr: true });
    const bloomB = createColorTarget(bw, bh, { hdr: true });

    // Planar reflection target for the polished base floor (scaled per tier).
    const planar = tier.planarScale > 0
      ? createColorTarget(
          Math.max(1, Math.floor(w * tier.planarScale)),
          Math.max(1, Math.floor(h * tier.planarScale)),
          { hdr: true, depth: true },
        )
      : null;

    // Half-resolution volumetric fog target (ray-marched scattering).
    const vol = createColorTarget(Math.max(1, Math.floor(w / 2)), Math.max(1, Math.floor(h / 2)), { hdr: true });

    const sceneReady = single.ok;
    caps.msaa = 0;
    caps.taa = sceneReady && taaA.ok && taaB.ok;
    caps.ao = sceneReady && depth.ok && ao.ok;
    caps.dof = sceneReady && depth.ok && tier.dof;
    caps.planar = sceneReady && !!planar && planar.ok;
    caps.volumetric = sceneReady && depth.ok && vol.ok;
    return { w, h, depth, ao, single, bloomA, bloomB, taaA, taaB, planar, vol };
  }

  function resize(cssWidth: number, cssHeight: number, devicePixelRatio: number, renderScale = 1): void {
    let dpr = Math.min(devicePixelRatio || 1, tier.dprCap);
    const pixelBudget = tier.maxPixels * renderScale * renderScale;
    if (cssWidth * cssHeight * dpr * dpr > pixelBudget) {
      dpr = Math.sqrt(pixelBudget / (cssWidth * cssHeight));
    }
    const w = Math.max(1, Math.round(cssWidth * dpr));
    const h = Math.max(1, Math.round(cssHeight * dpr));
    if (w === renderW && h === renderH && rt) return;
    renderW = w;
    renderH = h;
    canvas.width = w;
    canvas.height = h;
    destroyTargets(rt);
    rt = buildTargets(w, h);
    if (!rt.single.ok) {
      throw new Error('Render targets are incomplete on this device.');
    }
    // New targets start without history; the mirror is re-rendered first.
    taaValid = false;
    taaSample = 0;
    planarValid = false;
  }

  function drawFullscreen(program: WebGLProgram): void {
    gl!.useProgram(program);
    gl!.bindVertexArray(fsVao);
    gl!.drawArrays(gl!.TRIANGLES, 0, 3);
    gl!.bindVertexArray(null);
  }

  function setViewport(w: number, h: number): void {
    gl!.viewport(0, 0, w, h);
  }

  function render(sceneT: number, time: number, mouseX: number, mouseY: number): void {
    if (!rt) return;
    const w = renderW;
    const h = renderH;
    const aspect = w / Math.max(1, h);
    const fov = aspect < 0.95 ? 1.03 : 0.82;

    // Blood adds a slow time-based drift to its camera path; cancel it here so
    // scroll progress maps deterministically onto the full traversal while the
    // subtle parallax drift and light pulses keep moving.
    const scrollArg = sceneT - (time * 0.0011) / 0.875;
    ex.update_camera(time, scrollArg, mouseX, mouseY, aspect, camPtr, 20);
    const cam = camBuffer();
    const camPos = [cam[16], cam[17], cam[18]];
    const vp = cam.subarray(0, 16);

    // TAA: jitter the projection by a sub-pixel Halton offset (true NDC shift
    // of +jx / +jy pixels; see the row math below).
    vpJ.set(vp);
    if (caps.taa) {
      taaSample += 1;
      const ji = (taaSample % 16) + 1;
      const jx = ((halton(ji, 2) - 0.5) * 2.0) / w;
      const jy = ((halton(ji, 3) - 0.5) * 2.0) / h;
      // True NDC shift: clip.x += jx * clip.w (row 0 += jx * row 3) and
      // clip.y += jy * clip.w (row 1 += jy * row 3). This shifts every depth
      // by the same sub-pixel amount; modifying the z columns instead makes
      // the offset depth-dependent (foreground geometry wobbles).
      vpJ[0] += jx * vp[3];
      vpJ[4] += jx * vp[7];
      vpJ[8] += jx * vp[11];
      vpJ[12] += jx * vp[15];
      vpJ[1] += jy * vp[3];
      vpJ[5] += jy * vp[7];
      vpJ[9] += jy * vp[11];
      vpJ[13] += jy * vp[15];
    }

    // Temporal planar reflection: render the mirror every other frame and reuse
    // the last mirror image, sampled with the VP it was rendered with.
    const planarAvailable = caps.planar && !!rt.planar && floorVisible(vpJ);
    let renderPlanar = false;
    if (planarAvailable) {
      renderPlanar = !planarValid || (planarFrame % 2) === 0;
      planarFrame += 1;
    } else {
      planarValid = false;
    }
    const planarOn = planarAvailable && planarValid;
    const reflectVP = renderPlanar ? mat4Mul(vpJ, MIRROR_FLOOR) : null;
    const mirrorCam = [camPos[0], 2 * FLOOR_Y - camPos[1], camPos[2]];
    const volOn = caps.volumetric;

    const sceneFbo = rt.single.fbo;
    const sceneCurTex = rt.single.tex;
    const depthTex = rt.depth.tex;
    const aoTex = rt.ao.tex;

    /* 1 — Depth pre-pass (feeds AO and DOF) ------------------------------------ */
    if (rt.depth.ok) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, rt.depth.fbo);
      setViewport(w, h);
      gl.disable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);
      gl.disable(gl.CULL_FACE);
      gl.clearDepth(1);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(depthProgram);
      gl.uniformMatrix4fv(depthU.viewProj, false, vpJ);
      gl.bindVertexArray(vao);
      gl.drawArrays(gl.TRIANGLES, 0, vertexCount);
      gl.bindVertexArray(null);
    }

    /* 2 — Screen-space ambient occlusion (half resolution) ---------------------- */
    if (caps.ao) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, rt.ao.fbo);
      setViewport(rt.ao.w, rt.ao.h);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.useProgram(aoProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, depthTex);
      gl.uniform1i(aoU.depth, 0);
      gl.uniform2f(aoU.fullTexel, 1 / w, 1 / h);
      gl.uniform1f(aoU.near, NEAR);
      gl.uniform1f(aoU.far, FAR);
      gl.uniform1f(aoU.radius, 1.3);
      gl.uniform1f(aoU.radius2, 0.3);
      gl.uniform1f(aoU.scale, (0.5 * h) / Math.tan(fov * 0.5));
      gl.uniform1f(aoU.strength, 1.1);
      gl.uniform1f(aoU.strength2, 1.2);
      drawFullscreen(aoProgram);
    }

    /* 2a — Volumetric fog (half resolution, ray-marched scattering) ------------ */
    if (volOn) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, rt.vol.fbo);
      setViewport(rt.vol.w, rt.vol.h);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.useProgram(volProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, depthTex);
      gl.uniform1i(volU.depth, 0);
      gl.uniformMatrix4fv(volU.invViewProj, false, mat4Invert(vpJ));
      gl.uniform3fv(volU.camPos, camPos);
      gl.uniform1f(volU.time, time);
      gl.uniform1f(volU.strength, tier.volumetric);
      drawFullscreen(volProgram);
    }

    /* 2b — Planar reflection pass (mirror camera below the base floor) --------- */
    if (renderPlanar && reflectVP) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, rt.planar!.fbo);
      setViewport(rt.planar!.w, rt.planar!.h);
      gl.disable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.disable(gl.CULL_FACE);
      gl.clearColor(0.0035, 0.0038, 0.005, 1);
      gl.clearDepth(1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(mainProgram);
      gl.uniformMatrix4fv(mainU.viewProj, false, reflectVP);
      gl.uniform3fv(mainU.camPos, mirrorCam);
      gl.uniform3fv(mainU.keyDir, keyDir);
      gl.uniform3fv(mainU.keyColor, keyColor);
      gl.uniform3fv(mainU.pointPos, pointPosArray);
      gl.uniform3fv(mainU.pointColor, pointColorArray);
      gl.uniformMatrix4fv(mainU.lightVP, false, shadowFit.vp);
      gl.uniform2f(mainU.shadowWorld, shadowFit.worldW, shadowFit.worldH);
      gl.uniform2f(mainU.lightRange, shadowFit.near, shadowFit.far);
      gl.uniform1f(mainU.lightSize, 2.8);
      gl.uniform2f(mainU.resolution, rt.planar!.w, rt.planar!.h);
      gl.uniform1f(mainU.aoEnabled, 0);
      gl.uniform1f(mainU.time, time);
      gl.uniform1f(mainU.shadowsOn, 0.0);
      gl.uniform1f(mainU.planarOn, 0);
      gl.uniform1f(mainU.clipY, FLOOR_Y + 0.02);
      gl.uniformMatrix4fv(mainU.reflectVP, false, reflectVP);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_3D, noiseTex);
      gl.uniform1i(mainU.noise, 3);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, shadowTex);
      gl.uniform1i(mainU.shadowMap, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, whiteTex);
      gl.uniform1i(mainU.ao, 1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, whiteTex);
      gl.uniform1i(mainU.planar, 2);
      gl.bindVertexArray(vao);
      gl.drawArrays(gl.TRIANGLES, 0, vertexCount);
      gl.bindVertexArray(null);
      planarVP.set(reflectVP);
      planarValid = true;
    }

    /* 3 — Main scene pass (HDR, TAA-jittered) ------------------------------------ */
    gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo);
    setViewport(w, h);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.CULL_FACE);
    gl.clearColor(0.0035, 0.0038, 0.005, 1);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.useProgram(mainProgram);
    gl.uniformMatrix4fv(mainU.viewProj, false, vpJ);
    gl.uniform3fv(mainU.camPos, camPos);
    gl.uniform3fv(mainU.keyDir, keyDir);
    gl.uniform3fv(mainU.keyColor, keyColor);
    gl.uniform3fv(mainU.pointPos, pointPosArray);
    gl.uniform3fv(mainU.pointColor, pointColorArray);
    gl.uniformMatrix4fv(mainU.lightVP, false, shadowFit.vp);
    gl.uniform2f(mainU.shadowWorld, shadowFit.worldW, shadowFit.worldH);
    gl.uniform2f(mainU.lightRange, shadowFit.near, shadowFit.far);
    gl.uniform1f(mainU.lightSize, 2.8);
    gl.uniform2f(mainU.resolution, w, h);
    gl.uniform1f(mainU.aoEnabled, caps.ao ? 1 : 0);
    gl.uniform1f(mainU.time, time);
    gl.uniform1f(mainU.shadowsOn, 1.0);
    gl.uniform1f(mainU.planarOn, planarOn ? 1 : 0);
    gl.uniform1f(mainU.clipY, -1000.0);
    gl.uniformMatrix4fv(mainU.reflectVP, false, planarOn ? planarVP : vpJ);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_3D, noiseTex);
    gl.uniform1i(mainU.noise, 3);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, shadowTex);
    gl.uniform1i(mainU.shadowMap, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, caps.ao ? aoTex : whiteTex);
    gl.uniform1i(mainU.ao, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, planarOn && rt.planar ? rt.planar.tex : whiteTex);
    gl.uniform1i(mainU.planar, 2);
    gl.bindVertexArray(vao);
    gl.drawArrays(gl.TRIANGLES, 0, vertexCount);
    gl.bindVertexArray(null);

    /* 4 — TAA resolve: reproject history, clamp to the neighbourhood, blend ---- */
    const taaRead = taaIndex === 0 ? rt.taaA : rt.taaB;
    const taaWrite = taaIndex === 0 ? rt.taaB : rt.taaA;
    let resolvedTex = sceneCurTex;
    if (caps.taa) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, taaWrite.fbo);
      setViewport(w, h);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.BLEND);
      gl.useProgram(taaProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, sceneCurTex);
      gl.uniform1i(taaU.current, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, taaRead.tex);
      gl.uniform1i(taaU.history, 1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, depthTex);
      gl.uniform1i(taaU.depth, 2);
      gl.uniformMatrix4fv(taaU.invViewProj, false, mat4Invert(vpJ));
      gl.uniformMatrix4fv(taaU.prevViewProj, false, taaValid ? prevVP : vpJ);
      gl.uniform2f(taaU.resolution, w, h);
      gl.uniform1f(taaU.blend, 0.14);
      gl.uniform1f(taaU.valid, taaValid ? 1.0 : 0.0);
      drawFullscreen(taaProgram);
      taaIndex = 1 - taaIndex;
      resolvedTex = taaWrite.tex;
      prevVP.set(vpJ);
      taaValid = true;
    }

    /* 5 — Bloom: threshold, then two widening separable blurs ------------------- */
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);

    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.bloomA.fbo);
    setViewport(rt.bloomA.w, rt.bloomA.h);
    gl.useProgram(brightProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, resolvedTex);
    gl.uniform1i(brightU.tex, 0);
    gl.uniform1f(brightU.threshold, 0.95);
    drawFullscreen(brightProgram);

    const bw = rt.bloomA.w;
    const bh = rt.bloomA.h;
    gl.useProgram(blurProgram);
    const steps = [1.0, 2.2];
    for (let s = 0; s < steps.length; s += 1) {
      const step = steps[s];
      gl.bindFramebuffer(gl.FRAMEBUFFER, rt.bloomB.fbo);
      setViewport(bw, bh);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, rt.bloomA.tex);
      gl.uniform1i(blurU.tex, 0);
      gl.uniform2f(blurU.direction, step, 0);
      gl.uniform2f(blurU.texel, 1 / bw, 1 / bh);
      drawFullscreen(blurProgram);

      gl.bindFramebuffer(gl.FRAMEBUFFER, rt.bloomA.fbo);
      setViewport(bw, bh);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, rt.bloomB.tex);
      gl.uniform1i(blurU.tex, 0);
      gl.uniform2f(blurU.direction, 0, step);
      gl.uniform2f(blurU.texel, 1 / bw, 1 / bh);
      drawFullscreen(blurProgram);
    }

    /* 6 — Composite to the canvas ----------------------------------------------- */
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    setViewport(w, h);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(compositeProgram);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, resolvedTex);
    gl.uniform1i(compositeU.scene, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, rt.bloomA.tex);
    gl.uniform1i(compositeU.bloom, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, rt.depth.ok ? depthTex : whiteTex);
    gl.uniform1i(compositeU.depth, 2);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, volOn ? rt.vol.tex : whiteTex);
    gl.uniform1i(compositeU.vol, 3);
    gl.uniform1f(compositeU.volOn, volOn ? 1.0 : 0.0);

    const focus = Math.hypot(camPos[0], camPos[1] - 11.0, camPos[2] + 31.0);
    const ringUv = projectPoint(vp, [0.0, 11.0, -31.0]);
    gl.uniform2f(compositeU.resolution, w, h);
    gl.uniform1f(compositeU.near, NEAR);
    gl.uniform1f(compositeU.far, FAR);
    gl.uniform1f(compositeU.exposure, 1.1);
    gl.uniform1f(compositeU.bloomStrength, 0.38);
    gl.uniform1f(compositeU.time, time);
    gl.uniform1f(compositeU.focus, focus);
    gl.uniform1f(compositeU.dofRadius, caps.dof ? 3.4 * (h / 900) : 0.0);
    gl.uniform1f(compositeU.sharpen, 0.30);
    gl.uniform2f(compositeU.ringUv, ringUv[0], ringUv[1]);
    drawFullscreen(compositeProgram);
  }

  function dispose(): void {
    destroyTargets(rt);
    rt = null;
    gl.deleteTexture(whiteTex);
    gl.deleteTexture(noiseTex);
    gl.deleteTexture(shadowTex);
    gl.deleteFramebuffer(shadowFbo);
    gl.deleteVertexArray(vao);
    gl.deleteBuffer(vbo);
    gl.deleteVertexArray(fsVao);
    gl.deleteBuffer(fsVbo);
    gl.deleteProgram(mainProgram);
    gl.deleteProgram(depthProgram);
    gl.deleteProgram(shadowProgram);
    gl.deleteProgram(aoProgram);
    gl.deleteProgram(brightProgram);
    gl.deleteProgram(blurProgram);
    gl.deleteProgram(compositeProgram);
    gl.deleteProgram(volProgram);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  // Initial size so the first frame is valid even before the host measures.
  resize(Math.max(1, canvas.clientWidth || window.innerWidth), Math.max(1, canvas.clientHeight || window.innerHeight), window.devicePixelRatio || 1);

  return { resize, render, caps, software, dispose };
}

/* -------------------------------------------------------------------------- */
/* Stage controller                                                             */
/* -------------------------------------------------------------------------- */

export class EngineeringDimensionStage {
  readonly quality: StageQuality;

  private readonly container: HTMLElement;
  private readonly veil: HTMLElement | null;
  private readonly chrome: HTMLElement | null;
  private readonly railFill: HTMLElement | null;
  private readonly pointerTarget: HTMLElement | null;
  private readonly onFrame?: (progress: number) => void;
  private readonly tier: QualityTier;

  private renderer: StageRenderer | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private canvasHidden = false;

  private readonly progressState: SpringState = { x: 0, v: 0 };
  private targetProgress = 0;
  private progress = 0;

  private targetPointerX = 0;
  private targetPointerY = 0;
  private readonly pointerStateX: SpringState = { x: 0, v: 0 };
  private readonly pointerStateY: SpringState = { x: 0, v: 0 };

  private rafId: number | null = null;
  private lastTime = 0;
  private startTime = 0;
  private disposed = false;
  private visible = true;

  // Performance: adaptive resolution + ~60 fps frame cap.
  private resScale = 1.0;
  private adaptiveRes = true;
  private lastRenderTime = 0;
  private perfTime = 0;
  private perfFrames = 0;
  private resCooldown = 0;

  private observer: IntersectionObserver | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private resizeHandler: (() => void) | null = null;
  private pointerHandler: ((event: PointerEvent) => void) | null = null;

  constructor(options: EngineeringDimensionStageOptions) {
    this.container = options.container;
    this.veil = options.veil ?? null;
    this.chrome = options.chrome ?? null;
    this.railFill = options.railFill ?? null;
    this.pointerTarget = options.pointerTarget ?? null;
    this.onFrame = options.onFrame;
    this.quality = options.quality && options.quality !== 'auto' ? options.quality : detectQuality();
    this.tier = QUALITY_TIERS[this.quality];

    this.attachPointer();
    this.attachVisibility();
    this.attachResize();
    this.measureVisibility();
    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(this.tick);
  }

  /** True once the WebGL renderer is live. */
  get isWebGL(): boolean {
    return !!this.renderer;
  }

  /** Smoothed progress (0..1) of the pinned intro. */
  get currentProgress(): number {
    return this.progress;
  }

  /** Debug summary used by visual tests. */
  getInfo(): { quality: StageQuality; webgl: boolean; progress: number; width: number; height: number; renderScale: number; adaptive: boolean; caps: StageCaps | null } {
    return {
      quality: this.quality,
      webgl: !!this.renderer,
      progress: this.progress,
      width: this.canvas?.width ?? 0,
      height: this.canvas?.height ?? 0,
      renderScale: +this.resScale.toFixed(2),
      adaptive: this.adaptiveRes,
      caps: this.renderer ? { ...this.renderer.caps } : null,
    };
  }

  /** Start loading Blood + WebGL. Safe to call once after construction. */
  async init(): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.className = 'model-webgl';
    canvas.setAttribute('aria-hidden', 'true');
    this.canvas = canvas;
    this.container.appendChild(canvas);
    try {
      const renderer = await createStageRenderer(canvas, this.tier);
      if (this.disposed) {
        renderer?.dispose();
        return;
      }
      if (!renderer) {
        console.warn('[EngineeringDimension] WebGL2 is unavailable; using the static intro fallback.');
        canvas.remove();
        this.canvas = null;
        return;
      }
      this.renderer = renderer;
      this.adaptiveRes = !renderer.software;
      this.resizeRenderer();
    } catch (error) {
      console.warn('[EngineeringDimension] Scene renderer failed to initialise:', error);
      canvas.remove();
      this.canvas = null;
    }
  }

  /** Set the raw intro progress (0..1). `immediate` snaps the spring. */
  setProgress(progress: number, immediate = false): void {
    this.targetProgress = clamp01(progress);
    if (immediate) {
      this.progressState.x = this.targetProgress;
      this.progressState.v = 0;
      this.progress = this.targetProgress;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;

    this.observer?.disconnect();
    this.observer = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    if (this.resizeHandler) window.removeEventListener('resize', this.resizeHandler);
    this.resizeHandler = null;

    if (this.pointerHandler && this.pointerTarget) {
      this.pointerTarget.removeEventListener('pointermove', this.pointerHandler);
    }
    this.pointerHandler = null;

    this.renderer?.dispose();
    this.renderer = null;

    if (this.canvas) {
      this.canvas.remove();
      this.canvas = null;
    }
    if (this.veil) this.veil.style.opacity = '0';
    if (this.chrome) this.chrome.style.opacity = '';
  }

  private attachPointer(): void {
    const target = this.pointerTarget;
    if (!target) return;
    this.pointerHandler = (event: PointerEvent) => {
      const rect = target.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = ((event.clientY - rect.top) / rect.height) * 2 - 1;
      this.targetPointerX = clamp(nx, -1, 1);
      this.targetPointerY = clamp(ny, -1, 1);
    };
    target.addEventListener('pointermove', this.pointerHandler, { passive: true });
  }

  private attachVisibility(): void {
    if (typeof IntersectionObserver === 'undefined') return;
    this.observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) this.visible = entry.isIntersecting;
      },
      { rootMargin: '10% 0px' },
    );
    this.observer.observe(this.container);
  }

  private attachResize(): void {
    this.resizeHandler = () => this.resizeRenderer();
    window.addEventListener('resize', this.resizeHandler);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(this.resizeHandler);
      this.resizeObserver.observe(this.container);
    }
  }

  private measureVisibility(): void {
    const rect = this.container.getBoundingClientRect();
    this.visible = rect.top < window.innerHeight && rect.bottom > 0;
  }

  private resizeRenderer(): void {
    if (!this.renderer || !this.canvas) return;
    const rect = this.container.getBoundingClientRect();
    const cssW = Math.max(1, Math.round(rect.width || window.innerWidth));
    const cssH = Math.max(1, Math.round(rect.height || window.innerHeight));
    try {
      this.renderer.resize(cssW, cssH, window.devicePixelRatio || 1, this.resScale);
    } catch (error) {
      console.warn('[EngineeringDimension] Resize failed:', error);
    }
  }

  private applyResScale(next: number): void {
    const clamped = clamp(next, 0.72, 1.0);
    if (Math.abs(clamped - this.resScale) < 0.03) return;
    this.resScale = clamped;
    this.resizeRenderer();
  }

  private readonly tick = (now: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.tick);
    const dt = Math.min(0.1, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;
    if (this.startTime === 0) this.startTime = now;
    const time = (now - this.startTime) / 1000;

    const progress = smoothDamp(this.progressState, this.targetProgress, 0.42, dt);
    this.progress = progress;
    const { sceneEnd, blackFull } = STAGE_CHOREOGRAPHY;
    const sceneT = clamp01(progress / sceneEnd);
    const fadeT = clamp01((progress - sceneEnd) / (blackFull - sceneEnd));
    const veil = smootherstep(fadeT);
    const blackedOut = fadeT >= 0.9995;

    if (this.veil) this.veil.style.opacity = veil.toFixed(4);

    if (this.chrome) {
      // Scene chrome dissolves just before the blackout.
      const chromeT = clamp01((progress - (sceneEnd - 0.03)) / 0.08);
      this.chrome.style.opacity = (1 - smootherstep(chromeT)).toFixed(4);
    }
    if (this.railFill) {
      this.railFill.style.transform = `scaleY(${(0.06 + sceneT * 0.94).toFixed(4)})`;
    }

    if (this.canvas && blackedOut !== this.canvasHidden) {
      this.canvasHidden = blackedOut;
      this.canvas.style.visibility = blackedOut ? 'hidden' : 'visible';
    }

    if (this.renderer && this.visible && !blackedOut) {
      // Frame limiter: cap WebGL rendering at about 60 fps on high-refresh displays.
      const sinceRender = this.lastRenderTime === 0 ? 16.7 : now - this.lastRenderTime;
      if (sinceRender >= 14.5) {
        this.lastRenderTime = now;
        const mouseX = smoothDamp(this.pointerStateX, this.targetPointerX, 0.4, dt);
        const mouseY = smoothDamp(this.pointerStateY, this.targetPointerY, 0.4, dt);
        this.renderer.render(sceneT, time, mouseX, mouseY);

        // Adaptive resolution: sample real frame intervals once per second and
        // trade pixel density for frame rate (0.72x .. 1.0x of the tier budget).
        if (this.adaptiveRes) {
          this.perfTime += sinceRender;
          this.perfFrames += 1;
          if (this.perfTime >= 1000) {
            const avg = this.perfTime / this.perfFrames;
            this.perfTime = 0;
            this.perfFrames = 0;
            if (this.resCooldown > 0) {
              this.resCooldown -= 1;
            } else if (avg > 24.0 && this.resScale > 0.73) {
              this.applyResScale(this.resScale - 0.08);
              this.resCooldown = 1;
            } else if (avg < 19.0 && this.resScale < 0.995) {
              this.applyResScale(this.resScale + 0.05);
              this.resCooldown = 1;
            }
          }
        }
      }
    } else {
      this.lastRenderTime = 0;
    }

    this.onFrame?.(progress);
  };
}
