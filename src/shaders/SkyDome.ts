import * as THREE from 'three';

export type SkyDimension = 'overworld' | 'nether' | 'end';

export interface SkyDomeUniforms {
  [uniform: string]: THREE.IUniform;
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uZenithColor: { value: THREE.Color };
  uHorizonColor: { value: THREE.Color };
  uNightFactor: { value: number };
  uRainFactor: { value: number };
  uLightning: { value: number };
  uTime: { value: number };
  uDimension: { value: number };
  uAuroraStrength: { value: number };
  uRealisticClouds: { value: number };
  uCloudOffset: { value: THREE.Vector2 };
  uMoonPhase: { value: number };
  uCloudSteps: { value: number };
}

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDir;

  void main() {
    vWorldDir = position;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    vec4 pos = projectionMatrix * mvPosition;
    gl_Position = pos.xyww;
  }
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uZenithColor;
  uniform vec3 uHorizonColor;
  uniform float uNightFactor;
  uniform float uRainFactor;
  uniform float uLightning;
  uniform float uTime;
  uniform float uDimension;
  uniform float uAuroraStrength;
  uniform float uRealisticClouds;
  uniform vec2 uCloudOffset;
  uniform float uMoonPhase;
  uniform float uCloudSteps;

  varying vec3 vWorldDir;

  // Deterministic 3D hash for procedural starfield & nebula
  float hash31(vec3 p) {
    p = fract(p * vec3(443.8975, 397.2973, 491.1871));
    p += dot(p, p.yxz + 19.19);
    return fract((p.x + p.y) * p.z);
  }

  // Smooth 3D value noise for Milky Way dust & Nether haze
  float noise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);

    float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
    float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash31(i + vec3(1.0, 1.0, 1.0));

    float nx00 = mix(n000, n100, f.x);
    float nx10 = mix(n010, n110, f.x);
    float nx01 = mix(n001, n101, f.x);
    float nx11 = mix(n011, n111, f.x);

    float nxy0 = mix(nx00, nx10, f.y);
    float nxy1 = mix(nx01, nx11, f.y);

    return mix(nxy0, nxy1, f.z);
  }

  float fbm3(vec3 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise3(p);
      p = p * 2.04 + vec3(13.7, 29.3, 7.1);
      a *= 0.5;
    }
    return v;
  }

  // Henyey-Greenstein phase function for forward Mie atmospheric scattering
  float miePhase(float cosTheta, float g) {
    float g2 = g * g;
    float denom = max(0.001, 1.0 + g2 - 2.0 * g * cosTheta);
    return (1.0 - g2) / (4.0 * 3.14159265 * pow(denom, 1.5));
  }

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float cloudFbm(vec2 p) {
    float v = 0.0;
    float a = 0.52;
    mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      v += a * noise2(p);
      p = rot * p * 2.06 + vec2(17.1, 31.7);
      a *= 0.48;
    }
    return v;
  }

  // Analytical HDR Solar Disc rendered behind volumetric clouds
  vec3 computeSolarDisc(vec3 dir, vec3 sunDir, vec3 sunCol, float sunAbove, float weatherMask) {
    if (sunAbove <= 0.001 || weatherMask <= 0.001) return vec3(0.0);
    float cosSun = dot(dir, sunDir);
    if (cosSun < 0.994) return vec3(0.0);
    float angDist = acos(clamp(cosSun, -1.0, 1.0));
    float radius = 0.044;
    float discMask = 1.0 - smoothstep(radius * 0.84, radius * 1.06, angDist);
    float limb = clamp(1.0 - pow(angDist / radius, 2.0), 0.0, 1.0);
    vec3 coreCol = mix(sunCol * 1.65, vec3(2.8, 2.65, 2.35), limb);
    return coreCol * discMask * sunAbove * weatherMask;
  }

  // Cratered Lunar Disc with 8-phase illumination rendered behind volumetric clouds
  vec3 computeMoonDisc(vec3 dir, vec3 moonDir, float nightVis, float moonAbove, float weatherMask, float phaseIdx) {
    if (nightVis <= 0.005 || moonAbove <= 0.001 || weatherMask <= 0.001) return vec3(0.0);
    float cosM = dot(dir, moonDir);
    if (cosM < 0.995) return vec3(0.0);
    float radius = 0.038;
    float angDist = acos(clamp(cosM, -1.0, 1.0));
    float discMask = 1.0 - smoothstep(radius * 0.88, radius * 1.05, angDist);
    if (discMask <= 0.001) return vec3(0.0);

    vec3 upRef = abs(moonDir.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 rightAx = normalize(cross(upRef, moonDir));
    vec3 upAx = cross(moonDir, rightAx);
    vec2 mUv = vec2(dot(dir - moonDir, rightAx), dot(dir - moonDir, upAx)) / radius;
    float r2 = dot(mUv, mUv);
    if (r2 > 1.0) return vec3(0.0);

    float nz = sqrt(max(0.0, 1.0 - r2));
    vec3 sNorm = normalize(vec3(mUv.x, mUv.y, nz));
    float phaseAngle = (phaseIdx / 8.0) * 6.2831853;
    vec3 phaseLightDir = normalize(vec3(sin(phaseAngle), 0.14, cos(phaseAngle)));
    float phaseLit = smoothstep(-0.08, 0.22, dot(sNorm, phaseLightDir));

    float maria = noise2(mUv * 3.2 + vec2(4.2, -1.8));
    float craters = noise2(mUv * 11.5 - vec2(2.1, 6.7));
    float albedo = 0.72 + (maria - 0.5) * 0.28 + (craters - 0.5) * 0.16;
    vec3 litMoon = vec3(0.92, 0.96, 1.04) * albedo * (0.08 + 1.08 * phaseLit);
    return litMoon * discMask * moonAbove * weatherMask * nightVis;
  }

  // 3D Raymarched Volumetric Cumulus Slab (6-10 steps on High+) + 2D fast path on Medium + High Cirrus
  vec4 computeVolumetricSkyClouds(vec3 dir, vec3 sunDir, float cosSun, float nightVis, float rainFactor, float lightning) {
    if (dir.y <= 0.012 || uRealisticClouds <= 0.01 || uCloudSteps < 0.5) {
      return vec4(0.0);
    }

    float horizonFade = smoothstep(0.008, 0.11, dir.y);
    float domeProjDist = 1.0 / (dir.y + 0.09);
    vec2 uvBase = dir.xz * domeProjDist * 1.40 + uCloudOffset * 0.0085;

    // Active celestial light direction: sun by day, moon (-sunDir) by night
    vec3 lightDir = mix(sunDir, -sunDir, nightVis);
    float cosLight = mix(cosSun, dot(dir, -sunDir), nightVis);
    vec2 lightStep = lightDir.xz / max(abs(lightDir.y) + 0.35, 0.35);

    float goldenWindow = smoothstep(-0.18, 0.03, sunDir.y) * (1.0 - smoothstep(0.05, 0.36, sunDir.y));
    vec3 skyShadowCol = mix(vec3(0.46, 0.58, 0.78), vec3(0.24, 0.27, 0.44), goldenWindow);
    skyShadowCol = mix(skyShadowCol, vec3(0.025, 0.042, 0.092), nightVis);
    skyShadowCol = mix(skyShadowCol, vec3(0.20, 0.24, 0.30), rainFactor * 0.84);

    vec3 sunlitCol = mix(vec3(1.14, 1.12, 1.09), uSunColor * 1.24, goldenWindow * 0.85);
    sunlitCol = mix(sunlitCol, vec3(0.16, 0.25, 0.44), nightVis);
    sunlitCol = mix(sunlitCol, vec3(0.38, 0.44, 0.52), rainFactor * 0.84);

    // 1. High-altitude feathery Cirrus streaks
    vec2 cirrusUv = uvBase * vec2(0.65, 2.35) + vec2(uTime * 0.0035, 0.0);
    float cirrusField = cloudFbm(cirrusUv + vec2(cloudFbm(cirrusUv * 0.6), 0.0) * 0.9);
    float cirrusAlpha = smoothstep(0.50, 0.82, cirrusField) * 0.30 * (1.0 - rainFactor * 0.72) * smoothstep(0.03, 0.22, dir.y);
    vec3 cirrusCol = mix(vec3(1.02, 1.03, 1.06), uSunColor * 1.05, goldenWindow * 0.74);
    cirrusCol = mix(cirrusCol, vec3(0.09, 0.14, 0.26), nightVis);

    float daySilverLining = mix(miePhase(cosSun, 0.68), miePhase(cosSun, -0.18), 0.22) * smoothstep(-0.14, 0.25, sunDir.y);
    float moonSilverLining = miePhase(cosLight, 0.56) * smoothstep(-0.08, 0.28, -sunDir.y) * nightVis;
    float coverThreshold = mix(0.44, 0.25, rainFactor);

    // 2A. Fast 2D cumulus path for Medium preset (uCloudSteps <= 3)
    if (uCloudSteps < 3.5) {
      vec2 cumUv = uvBase + vec2(uTime * 0.006, uTime * 0.0022);
      float dBase = cloudFbm(cumUv);
      float cumDensity = smoothstep(coverThreshold, coverThreshold + 0.29, dBase);
      float dLit = cloudFbm(cumUv + lightStep * 0.18);
      float opticalShadow = clamp(1.0 - (dLit - dBase + 0.14) * 2.5, 0.18, 1.0);
      vec3 cumCol = mix(skyShadowCol, sunlitCol, opticalShadow);
      cumCol += uSunColor * daySilverLining * (1.0 - cumDensity * 0.55) * 0.42 * (1.0 - nightVis * 0.90) * (1.0 - rainFactor * 0.72);
      cumCol += vec3(0.55, 0.74, 1.0) * moonSilverLining * (1.0 - cumDensity * 0.45) * 0.24 * (1.0 - rainFactor * 0.80);
      if (lightning > 0.005) {
        cumCol += vec3(0.75, 0.86, 1.0) * lightning * (0.55 + 0.45 * dBase);
      }
      float cumAlpha = cumDensity * mix(0.88, 0.96, rainFactor);
      vec3 combinedCol = mix(cirrusCol, cumCol, clamp(cumAlpha * 1.28, 0.0, 1.0));
      float totalAlpha = clamp(cumAlpha + cirrusAlpha * (1.0 - cumAlpha), 0.0, 0.96) * horizonFade * uRealisticClouds;
      return vec4(combinedCol, totalAlpha);
    }

    // 2B. True 3D Raymarched Volumetric Cloud Slab (High=6, Ultra=8, Cinematic=10 steps)
    float steps = clamp(floor(uCloudSteps + 0.5), 4.0, 10.0);
    float invStep = 1.0 / steps;
    float dither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    vec2 motion = vec2(uTime * 0.006, uTime * 0.0022);

    vec3 accumCol = vec3(0.0);
    float transmittance = 1.0;

    for (int i = 0; i < 10; i++) {
      if (float(i) >= steps || transmittance < 0.025) break;
      float h = (float(i) + dither) * invStep; // 0 = flat base, 1 = billowing anvil top
      float slabScale = mix(0.88, 1.26, h);
      vec2 sampleUv = dir.xz * domeProjDist * 1.40 * slabScale + uCloudOffset * 0.0085 + motion;

      float baseShape = cloudFbm(sampleUv);
      float erode = noise2(sampleUv * 3.4 + vec2(h * 1.7, -h * 1.3));
      float heightProfile = smoothstep(0.0, 0.20, h) * (1.0 - smoothstep(0.44, 1.0, h));
      float field = baseShape * (0.76 + 0.34 * heightProfile) + (erode - 0.5) * 0.14;
      float dens = smoothstep(coverThreshold, coverThreshold + 0.26, field) * heightProfile;

      if (dens > 0.01) {
        float dLit = cloudFbm(sampleUv + lightStep * (0.14 + 0.09 * h));
        float lightTrans = clamp(1.0 - (dLit - baseShape + 0.10) * 2.55, 0.14, 1.0);
        // Beer-Powder scattering boosts bright fluffy cauliflower cloud rims
        float powder = 1.0 - exp(-dens * 2.6);
        float topBounce = mix(0.55, 1.05, h);
        float litFactor = clamp(lightTrans * mix(0.68, 1.08, powder) * topBounce, 0.12, 1.0);

        vec3 stepCol = mix(skyShadowCol, sunlitCol, litFactor);
        // Warm sunset belly underlighting along cloud base
        stepCol += uSunColor * goldenWindow * (1.0 - h) * lightTrans * 0.34 * (1.0 - rainFactor * 0.7);
        stepCol += uSunColor * daySilverLining * (1.0 - dens * 0.45) * 0.48 * (1.0 - nightVis * 0.90) * (1.0 - rainFactor * 0.72);
        stepCol += vec3(0.55, 0.74, 1.0) * moonSilverLining * (1.0 - dens * 0.42) * 0.26 * (1.0 - rainFactor * 0.80);
        if (lightning > 0.005) {
          stepCol += vec3(0.75, 0.88, 1.0) * lightning * (0.50 + 0.50 * baseShape);
        }

        float stepAlpha = clamp(dens * (3.1 * invStep) * mix(0.95, 1.32, rainFactor), 0.0, 0.90);
        accumCol += stepCol * stepAlpha * transmittance;
        transmittance *= (1.0 - stepAlpha);
      }
    }

    float cumAlpha = clamp(1.0 - transmittance, 0.0, 0.96);
    vec3 cumCol = cumAlpha > 0.001 ? accumCol / cumAlpha : skyShadowCol;
    vec3 combinedCol = mix(cirrusCol, cumCol, clamp(cumAlpha / max(cumAlpha + cirrusAlpha * (1.0 - cumAlpha), 0.001), 0.0, 1.0));
    float totalAlpha = clamp(cumAlpha + cirrusAlpha * (1.0 - cumAlpha), 0.0, 0.96) * horizonFade * uRealisticClouds;
    return vec4(combinedCol, totalAlpha);
  }

  // Twinkling procedural starfield in spherical cells
  vec3 computeStarfield(vec3 dir, float skyVis) {
    if (skyVis <= 0.005 || dir.y < -0.08) return vec3(0.0);

    vec3 grid = dir * 135.0;
    vec3 cell = floor(grid);
    vec3 local = fract(grid) - 0.5;

    float rnd = hash31(cell);
    vec3 stars = vec3(0.0);

    if (rnd > 0.968) {
      vec3 jitter = vec3(
        hash31(cell + vec3(1.3, 0.0, 0.0)),
        hash31(cell + vec3(0.0, 2.7, 0.0)),
        hash31(cell + vec3(0.0, 0.0, 4.1))
      ) - 0.5;
      float dist = length(local - jitter * 0.55);
      float size = mix(0.08, 0.22, fract(rnd * 97.3));
      float point = smoothstep(size, 0.0, dist);

      float twinklePhase = uTime * (1.8 + fract(rnd * 43.1) * 3.2) + rnd * 62.83;
      float twinkle = 0.62 + 0.38 * sin(twinklePhase);

      float temp = fract(rnd * 173.7);
      vec3 starTint = mix(
        vec3(0.75, 0.87, 1.0),
        mix(vec3(1.0, 0.98, 0.95), vec3(1.0, 0.86, 0.66), smoothstep(0.45, 1.0, temp)),
        smoothstep(0.0, 0.55, temp)
      );

      float brightness = mix(0.45, 1.65, pow(fract(rnd * 511.9), 2.0));
      stars += starTint * point * twinkle * brightness;
    }

    vec3 grid2 = dir * 240.0 + vec3(17.3);
    vec3 cell2 = floor(grid2);
    vec3 local2 = fract(grid2) - 0.5;
    float rnd2 = hash31(cell2);
    if (rnd2 > 0.978) {
      float dist2 = length(local2);
      float pt2 = smoothstep(0.16, 0.0, dist2);
      float tw2 = 0.70 + 0.30 * sin(uTime * 2.4 + rnd2 * 50.0);
      stars += vec3(0.82, 0.90, 1.0) * pt2 * tw2 * 0.55;
    }

    float horizonFade = smoothstep(-0.04, 0.24, dir.y);
    return stars * horizonFade * skyVis;
  }

  vec3 computeMilkyWay(vec3 dir, float nightVis) {
    if (nightVis <= 0.005 || dir.y < -0.1) return vec3(0.0);

    float tilt = 0.52;
    float c = cos(tilt);
    float s = sin(tilt);
    vec3 galDir = vec3(
      dir.x,
      dir.y * c - dir.z * s,
      dir.y * s + dir.z * c
    );

    float band = exp(-pow(abs(galDir.y) * 4.2, 2.0));
    float dust = fbm3(galDir * 3.6 + vec3(uTime * 0.004, 0.0, -uTime * 0.003));
    float rift = smoothstep(0.32, 0.74, dust);
    float core = exp(-length(galDir - normalize(vec3(0.45, 0.05, 0.88))) * 2.4);

    vec3 mwCool = vec3(0.09, 0.14, 0.28);
    vec3 mwCore = vec3(0.24, 0.20, 0.34);
    vec3 mw = mix(mwCool, mwCore, core * 0.65) * band * rift * (0.65 + core * 0.75);

    float horizonFade = smoothstep(-0.02, 0.22, dir.y);
    return mw * horizonFade * nightVis;
  }

  vec3 renderNetherSky(vec3 dir) {
    float ashNoise = fbm3(dir * 3.2 + vec3(uTime * 0.03, uTime * 0.015, -uTime * 0.02));
    float embers = pow(clamp(fbm3(dir * 7.5 + vec3(0.0, -uTime * 0.08, uTime * 0.02)), 0.0, 1.0), 3.0);

    vec3 deepCrimson = vec3(0.11, 0.015, 0.015);
    vec3 crimsonHaze = vec3(0.34, 0.055, 0.035);
    vec3 magmaGlow = vec3(0.58, 0.14, 0.04);

    float horizonBand = exp(-abs(dir.y) * 3.8);
    vec3 col = mix(crimsonHaze, deepCrimson, smoothstep(0.0, 0.75, abs(dir.y)));
    col = mix(col, magmaGlow, horizonBand * (0.45 + 0.55 * ashNoise));
    col += vec3(0.95, 0.32, 0.05) * embers * 0.18 * (1.0 - smoothstep(0.2, 0.85, abs(dir.y)));
    col *= 0.82 + 0.28 * ashNoise;
    return col;
  }

  vec3 renderEndSky(vec3 dir) {
    float n1 = fbm3(dir * 2.6 + vec3(uTime * 0.008, -uTime * 0.005, uTime * 0.006));
    float n2 = fbm3(dir * 5.2 - vec3(uTime * 0.01, 0.0, uTime * 0.008));

    vec3 voidBlack = vec3(0.015, 0.010, 0.028);
    vec3 nebulaPurple = vec3(0.14, 0.05, 0.24);
    vec3 nebulaTeal = vec3(0.05, 0.12, 0.20);

    float band = exp(-pow(abs(dir.y + (n1 - 0.5) * 0.35) * 2.8, 2.0));
    vec3 col = voidBlack;
    col += mix(nebulaPurple, nebulaTeal, n2) * band * smoothstep(0.30, 0.78, n1) * 0.95;

    vec3 grid = dir * 160.0;
    vec3 cell = floor(grid);
    float rnd = hash31(cell);
    if (rnd > 0.985) {
      float d = length(fract(grid) - 0.5);
      float twinkle = 0.7 + 0.3 * sin(uTime * 1.5 + rnd * 30.0);
      col += vec3(0.75, 0.55, 0.95) * smoothstep(0.16, 0.0, d) * twinkle * 0.65;
    }
    return col;
  }

  // Polar nocturnal Aurora Borealis curtains modulated by biome strength & clear skies
  vec3 computeAurora(vec3 dir, float nightVis, float strength) {
    if (nightVis <= 0.01 || strength <= 0.01 || dir.y <= 0.04) return vec3(0.0);
    vec2 aUv = dir.xz / (dir.y + 0.26);
    float flow = uTime * 0.085;
    float warp = cloudFbm(aUv * 0.85 + vec2(flow * 0.45, -flow * 0.30));
    float wave = sin(aUv.x * 2.2 + flow + warp * 3.4);
    float curtain = exp(-pow((aUv.y * 1.35 - 0.52 - wave * 0.34), 2.0) * 6.2);
    float rays = 0.58 + 0.42 * sin(aUv.x * 11.5 + flow * 2.6 + warp * 4.5);
    float shimmer = smoothstep(0.28, 0.86, cloudFbm(aUv * vec2(1.4, 2.9) + vec2(flow * 0.25, -flow * 0.18)));

    float elevFade = smoothstep(0.04, 0.24, dir.y) * (1.0 - smoothstep(0.58, 0.92, dir.y));
    float hBand = clamp((dir.y - 0.08) / 0.45, 0.0, 1.0);
    vec3 greenLower = vec3(0.10, 0.95, 0.48);
    vec3 cyanMid = vec3(0.08, 0.78, 0.90);
    vec3 violetUpper = vec3(0.58, 0.18, 0.92);
    vec3 aurCol = mix(mix(greenLower, cyanMid, smoothstep(0.0, 0.55, hBand)), violetUpper, smoothstep(0.45, 1.0, hBand));

    return aurCol * curtain * rays * shimmer * elevFade * nightVis * strength * 0.54;
  }

  vec3 computeMeteors(vec3 dir, float nightVis) {
    if (nightVis <= 0.15 || dir.y <= 0.12) return vec3(0.0);
    float cycle = floor(uTime / 11.0);
    float phase = fract(uTime / 11.0);
    if (phase > 0.14) return vec3(0.0);
    float rndA = hash21(vec2(cycle, 13.7));
    if (rndA < 0.35) return vec3(0.0);

    float rndB = hash21(vec2(cycle, 29.1));
    float rndC = hash21(vec2(cycle, 51.3));
    vec3 startDir = normalize(vec3((rndB - 0.5) * 1.6, 0.38 + rndC * 0.45, (rndA - 0.5) * 1.6));
    vec3 velDir = normalize(vec3(rndC - 0.45, -0.34, rndB - 0.55));
    float prog = phase / 0.14;
    vec3 head = normalize(startDir + velDir * prog * 0.42);
    vec3 tail = normalize(startDir + velDir * max(prog - 0.22, 0.0) * 0.42);

    vec3 seg = head - tail;
    float segLen2 = max(dot(seg, seg), 0.0001);
    float proj = clamp(dot(dir - tail, seg) / segLen2, 0.0, 1.0);
    vec3 closest = tail + seg * proj;
    float d = length(dir - closest);

    float streak = exp(-d * 420.0) * pow(proj, 1.6) * sin(prog * 3.14159265);
    return vec3(0.92, 0.96, 1.0) * streak * nightVis * 1.15;
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    vec3 outCol = vec3(0.0);

    if (uDimension > 0.5 && uDimension < 1.5) {
      outCol = renderNetherSky(dir);
    } else if (uDimension >= 1.5) {
      outCol = renderEndSky(dir);
    } else {
      vec3 sunDir = normalize(uSunDir);
      vec3 moonDir = -sunDir;
      float sunElev = sunDir.y;
      float viewElev = max(dir.y, 0.0);

      // Smooth Rayleigh optical airmass sky dome gradient from zenith to horizon
      float horizonFactor = pow(1.0 - clamp(viewElev, 0.0, 1.0), 2.5);
      vec3 baseSky = mix(uZenithColor, uHorizonColor, horizonFactor);

      // Below-horizon atmospheric ground bounce
      if (dir.y < 0.0) {
        vec3 nadirColor = mix(uHorizonColor * 0.48, vec3(0.005, 0.008, 0.018), uNightFactor);
        baseSky = mix(uHorizonColor, nadirColor, clamp(-dir.y * 2.2, 0.0, 1.0));
      }

      // Concentrated Rayleigh sunset horizon band preserving rich cobalt zenith overhead
      float cosSun = dot(dir, sunDir);
      float goldenWindow = smoothstep(-0.20, 0.02, sunElev) * (1.0 - smoothstep(0.05, 0.36, sunElev));
      float forwardScatter = pow(max(cosSun, 0.0), 3.4);
      float horizonBand = exp(-abs(dir.y) * 7.2);

      vec3 twilightHaloColor = mix(
        vec3(0.88, 0.26, 0.12),
        vec3(1.00, 0.62, 0.22),
        clamp((sunElev + 0.14) / 0.30, 0.0, 1.0)
      );
      baseSky += twilightHaloColor * goldenWindow * horizonBand * (0.16 + 0.68 * forwardScatter) * (1.0 - uRainFactor * 0.72);

      // High-dynamic-range analytical Solar Core + Mie Forward Corona + Solar Disc
      float sunAbove = smoothstep(-0.10, 0.06, sunElev);
      float sunDisc = pow(max(cosSun, 0.0), 420.0) * 1.45;
      float mieTight = miePhase(cosSun, 0.89) * 0.42;
      float mieWide = miePhase(cosSun, 0.62) * 0.20;
      float weatherMask = 1.0 - uRainFactor * 0.86;
      vec3 coronaColor = mix(vec3(1.0, 0.96, 0.88), uSunColor, 0.65);
      baseSky += coronaColor * (mieWide + mieTight + sunDisc) * sunAbove * weatherMask;
      baseSky += computeSolarDisc(dir, sunDir, coronaColor, sunAbove, weatherMask);

      // Subtle anti-solar Belt of Venus pastel glow
      float antiSun = pow(max(-cosSun, 0.0), 2.5);
      baseSky += vec3(0.12, 0.05, 0.18) * goldenWindow * horizonBand * antiSun * 0.24 * (1.0 - uRainFactor * 0.7);

      // Nocturnal vault, Milky Way, crisp starfield, shooting stars, aurora & cratered moon
      float nightSkyVis = clamp(uNightFactor * (1.0 - uRainFactor * 0.88), 0.0, 1.0);
      float moonVisWindow = clamp((1.0 - smoothstep(-0.08, 0.16, sunElev)) * (1.0 - uRainFactor * 0.88), 0.0, 1.0);
      float moonAbove = smoothstep(-0.08, 0.18, -sunElev);
      if (nightSkyVis > 0.001) {
        vec3 nightZenith = vec3(0.002, 0.004, 0.015);
        vec3 nightHorizon = vec3(0.009, 0.020, 0.048);
        vec3 nightVault = mix(nightZenith, nightHorizon, pow(1.0 - viewElev, 3.0));
        baseSky = mix(baseSky, nightVault, nightSkyVis * 0.78);

        // Soft atmospheric moonlight corona around moon direction (-sunDir)
        float cosMoon = max(dot(dir, moonDir), 0.0);
        float moonHalo = pow(cosMoon, 38.0) * 0.22 + pow(cosMoon, 6.0) * 0.055;
        baseSky += vec3(0.45, 0.66, 0.98) * moonHalo * moonAbove * nightSkyVis;

        baseSky += computeMilkyWay(dir, nightSkyVis) * 0.54;
        baseSky += computeStarfield(dir, nightSkyVis) * 0.78;
        baseSky += computeAurora(dir, nightSkyVis, uAuroraStrength);
        baseSky += computeMeteors(dir, nightSkyVis) * 0.88;
      }

      baseSky += computeMoonDisc(dir, moonDir, max(nightSkyVis, moonVisWindow * 0.65), moonAbove, weatherMask, uMoonPhase);

      // Overcast storm desaturation & darkening
      if (uRainFactor > 0.001) {
        float lum = dot(baseSky, vec3(0.2126, 0.7152, 0.0722));
        vec3 stormTone = mix(vec3(0.085, 0.115, 0.155), vec3(0.008, 0.012, 0.024), uNightFactor);
        vec3 overcast = mix(vec3(lum) * 0.65, stormTone, 0.66);
        baseSky = mix(baseSky, overcast, uRainFactor * 0.82);
      }

      // Multi-stroke thunderstorm lightning flash across cloud ceiling & sky
      if (uLightning > 0.001) {
        float cloudFlash = 0.72 + 0.28 * fbm3(dir * 4.0 + vec3(uTime * 0.2));
        vec3 lightningColor = vec3(0.75, 0.86, 1.00);
        baseSky = mix(baseSky, lightningColor * 1.35, clamp(uLightning * 0.78 * cloudFlash, 0.0, 0.95));
      }

      // Volumetric FBM Cumulus + Cirrus atmospheric cloud deck (drawn over sun/moon/aurora for true occlusion)
      vec4 volClouds = computeVolumetricSkyClouds(dir, sunDir, cosSun, nightSkyVis, uRainFactor, uLightning);
      baseSky = mix(baseSky, volClouds.rgb, volClouds.a);

      // Forward sun & moon transmission bleeding softly through thin cumulus edges
      float cloudBleed = (1.0 - volClouds.a * 0.82);
      baseSky += coronaColor * pow(max(cosSun, 0.0), 180.0) * 0.36 * sunAbove * weatherMask * cloudBleed;

      outCol = baseSky;
    }

    gl_FragColor = vec4(max(outCol, vec3(0.0)), 1.0);
    #include <colorspace_fragment>
  }
`;

export class SkyDome {
  public mesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  public geometry: THREE.SphereGeometry;
  public material: THREE.ShaderMaterial;
  public uniforms: SkyDomeUniforms;

  constructor(radius: number = 720) {
    this.uniforms = {
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunColor: { value: new THREE.Color(0xfffaea) },
      uZenithColor: { value: new THREE.Color(0x3b7be5) },
      uHorizonColor: { value: new THREE.Color(0x9bc8ff) },
      uNightFactor: { value: 0.0 },
      uRainFactor: { value: 0.0 },
      uLightning: { value: 0.0 },
      uTime: { value: 0.0 },
      uDimension: { value: 0.0 },
      uAuroraStrength: { value: 0.78 },
      uRealisticClouds: { value: 1.0 },
      uCloudOffset: { value: new THREE.Vector2(0, 0) },
      uMoonPhase: { value: 4.0 },
      uCloudSteps: { value: 6.0 }
    };

    this.geometry = new THREE.SphereGeometry(radius, 32, 20);
    this.material = new THREE.ShaderMaterial({
      name: 'AtmosphericSkyDomeShader',
      uniforms: this.uniforms,
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      transparent: false,
      depthWrite: false,
      depthTest: true,
      depthFunc: THREE.LessEqualDepth,
      fog: false,
      toneMapped: false
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'SkyDome';
    // Render after opaque terrain/cutout/LOD so hardware Early-Z skips occluded sky fragments
    this.mesh.renderOrder = 50;
    this.mesh.frustumCulled = false;
  }

  public update(params: {
    center: THREE.Vector3;
    sunDir: THREE.Vector3;
    sunColor: THREE.Color;
    zenithColor: THREE.Color;
    horizonColor: THREE.Color;
    nightFactor: number;
    rainFactor: number;
    lightning: number;
    timeSeconds: number;
    dimension: SkyDimension;
    auroraStrength?: number;
    realisticClouds?: number;
    cloudOffset?: THREE.Vector2;
    moonPhase?: number;
    cloudSteps?: number;
  }) {
    this.mesh.position.copy(params.center);
    this.uniforms.uSunDir.value.copy(params.sunDir).normalize();
    this.uniforms.uSunColor.value.copy(params.sunColor);
    this.uniforms.uZenithColor.value.copy(params.zenithColor);
    this.uniforms.uHorizonColor.value.copy(params.horizonColor);
    this.uniforms.uNightFactor.value = THREE.MathUtils.clamp(params.nightFactor, 0, 1);
    this.uniforms.uRainFactor.value = THREE.MathUtils.clamp(params.rainFactor, 0, 1);
    this.uniforms.uLightning.value = THREE.MathUtils.clamp(params.lightning, 0, 1);
    this.uniforms.uTime.value = params.timeSeconds;
    this.uniforms.uDimension.value =
      params.dimension === 'nether' ? 1.0 : params.dimension === 'end' ? 2.0 : 0.0;
    this.uniforms.uAuroraStrength.value = THREE.MathUtils.clamp(params.auroraStrength ?? 0.78, 0, 1);
    if (params.realisticClouds !== undefined) {
      this.uniforms.uRealisticClouds.value = THREE.MathUtils.clamp(params.realisticClouds, 0, 1);
    }
    if (params.cloudOffset) {
      this.uniforms.uCloudOffset.value.copy(params.cloudOffset);
    }
    if (params.moonPhase !== undefined) {
      this.uniforms.uMoonPhase.value = params.moonPhase;
    }
    if (params.cloudSteps !== undefined) {
      this.uniforms.uCloudSteps.value = params.cloudSteps;
    }
  }

  public dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}
