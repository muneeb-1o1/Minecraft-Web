import * as THREE from 'three';

export interface WaterUniforms {
  uTime: { value: number };
  uShallowColor: { value: THREE.Color };
  uDeepColor: { value: THREE.Color };
  uFresnelColor: { value: THREE.Color };
  uCausticsIntensity: { value: number };
  uSunDirection: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSkyColor: { value: THREE.Color };
  uZenithColor: { value: THREE.Color };
  uHorizonColor: { value: THREE.Color };
  uFogRange: { value: number };
  uMistStrength: { value: number };
  uRainIntensity: { value: number };
  uWetness: { value: number };
  uDetailLevel: { value: number };
  uSeaLevel: { value: number };
  uWaterShimmer: { value: number };
  uUnderwater: { value: number };
  uWaterClarity: { value: number };
  uRealisticClouds: { value: number };
  uCloudOffset: { value: THREE.Vector2 };
  uOpaqueColorMap: { value: THREE.Texture };
  uOpaqueDepthMap: { value: THREE.Texture };
  uHasOpaqueSnapshot: { value: number };
  uSsrEnabled: { value: number };
  uSsrSteps: { value: number };
  uResolution: { value: THREE.Vector2 };
  uCameraNear: { value: number };
  uCameraFar: { value: number };
  uProjMatrix: { value: THREE.Matrix4 };
  uInvProjMatrix: { value: THREE.Matrix4 };
}

export interface WaterTileUniforms {
  uWaterTileRect: { value: THREE.Vector4 };
  uPortalTileRect: { value: THREE.Vector4 };
}

export function applyWaterMaterialShader(
  material: THREE.MeshStandardMaterial,
  waterUniforms: WaterUniforms,
  tileUniforms: WaterTileUniforms
): void {
  material.customProgramCacheKey = () => 'voxel_water_v9';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = waterUniforms.uTime;
    shader.uniforms.uShallowColor = waterUniforms.uShallowColor;
    shader.uniforms.uDeepColor = waterUniforms.uDeepColor;
    shader.uniforms.uFresnelColor = waterUniforms.uFresnelColor;
    shader.uniforms.uCausticsIntensity = waterUniforms.uCausticsIntensity;
    shader.uniforms.uSunDirection = waterUniforms.uSunDirection;
    shader.uniforms.uSunColor = waterUniforms.uSunColor;
    shader.uniforms.uSkyColor = waterUniforms.uSkyColor;
    shader.uniforms.uZenithColor = waterUniforms.uZenithColor;
    shader.uniforms.uHorizonColor = waterUniforms.uHorizonColor;
    shader.uniforms.uFogRange = waterUniforms.uFogRange;
    shader.uniforms.uMistStrength = waterUniforms.uMistStrength;
    shader.uniforms.uRainIntensity = waterUniforms.uRainIntensity;
    shader.uniforms.uWetness = waterUniforms.uWetness;
    shader.uniforms.uDetailLevel = waterUniforms.uDetailLevel;
    shader.uniforms.uSeaLevel = waterUniforms.uSeaLevel;
    shader.uniforms.uWaterShimmer = waterUniforms.uWaterShimmer;
    shader.uniforms.uUnderwater = waterUniforms.uUnderwater;
    shader.uniforms.uWaterClarity = waterUniforms.uWaterClarity;
    shader.uniforms.uRealisticClouds = waterUniforms.uRealisticClouds;
    shader.uniforms.uCloudOffset = waterUniforms.uCloudOffset;
    shader.uniforms.uWaterTileRect = tileUniforms.uWaterTileRect;
    shader.uniforms.uPortalTileRect = tileUniforms.uPortalTileRect;
    shader.uniforms.uOpaqueColorMap = waterUniforms.uOpaqueColorMap;
    shader.uniforms.uOpaqueDepthMap = waterUniforms.uOpaqueDepthMap;
    shader.uniforms.uHasOpaqueSnapshot = waterUniforms.uHasOpaqueSnapshot;
    shader.uniforms.uSsrEnabled = waterUniforms.uSsrEnabled;
    shader.uniforms.uSsrSteps = waterUniforms.uSsrSteps;
    shader.uniforms.uResolution = waterUniforms.uResolution;
    shader.uniforms.uCameraNear = waterUniforms.uCameraNear;
    shader.uniforms.uCameraFar = waterUniforms.uCameraFar;
    shader.uniforms.uProjMatrix = waterUniforms.uProjMatrix;
    shader.uniforms.uInvProjMatrix = waterUniforms.uInvProjMatrix;

    shader.vertexShader = `
      attribute vec2 aLight;
      attribute vec3 aBlockColor;
      attribute float aWaterDepth;
      uniform float uTime;
      uniform float uSeaLevel;
      varying vec3 vCustomWorldPosition;
      varying vec3 vCustomWorldNormal;
      varying vec3 vCustomViewPos;
      varying vec2 vVoxelLight;
      varying vec3 vBlockColor;
      varying float vWaterDepth;
      ${shader.vertexShader}
    `
      .replace(
        '#include <begin_vertex>',
        `
        #include <begin_vertex>
        vVoxelLight = aLight;
        vBlockColor = aBlockColor;
        vWaterDepth = aWaterDepth;
        // Analytic 3-harmonic surface wave displacement on horizontal water tops (tapered near shorelines)
        if (normal.y > 0.5 && aWaterDepth > 0.001) {
          float depthTaper = smoothstep(0.06, 0.28, aWaterDepth);
          float wave1 = sin(position.x * 1.35 + uTime * 2.1) * cos(position.z * 1.25 + uTime * 1.7);
          float wave2 = sin((position.x * 0.85 - position.z * 1.15) * 2.1 - uTime * 2.7);
          float wave3 = sin((position.x * 0.6 + position.z * 0.8) * 3.4 + uTime * 3.3);
          transformed.y += (wave1 * 0.016 + wave2 * 0.008 + wave3 * 0.004) * depthTaper;
        }
        `
      )
      .replace(
        '#include <project_vertex>',
        `
        #include <project_vertex>
        vCustomViewPos = mvPosition.xyz;
        vCustomWorldPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vCustomWorldNormal = normalize(mat3(modelMatrix) * normal);
        `
      );

    shader.fragmentShader = `
      uniform float uTime;
      uniform vec3 uShallowColor;
      uniform vec3 uDeepColor;
      uniform vec3 uFresnelColor;
      uniform float uCausticsIntensity;
      uniform vec3 uSunDirection;
      uniform vec3 uSunColor;
      uniform vec3 uSkyColor;
      uniform vec3 uZenithColor;
      uniform vec3 uHorizonColor;
      uniform float uFogRange;
      uniform float uMistStrength;
      uniform float uRainIntensity;
      uniform float uWetness;
      uniform float uDetailLevel;
      uniform float uSeaLevel;
      uniform float uWaterShimmer;
      uniform float uUnderwater;
      uniform float uWaterClarity;
      uniform float uRealisticClouds;
      uniform vec2 uCloudOffset;
      uniform vec4 uWaterTileRect;
      uniform vec4 uPortalTileRect;
      uniform sampler2D uOpaqueColorMap;
      uniform sampler2D uOpaqueDepthMap;
      uniform float uHasOpaqueSnapshot;
      uniform float uSsrEnabled;
      uniform float uSsrSteps;
      uniform vec2 uResolution;
      uniform float uCameraNear;
      uniform float uCameraFar;
      uniform mat4 uProjMatrix;
      uniform mat4 uInvProjMatrix;
      varying vec3 vCustomWorldPosition;
      varying vec3 vCustomWorldNormal;
      varying vec3 vCustomViewPos;
      varying vec2 vVoxelLight;
      varying vec3 vBlockColor;
      varying float vWaterDepth;

      vec2 waterHash22(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.xx + p3.yz) * p3.zy);
      }

      float waterNoise2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = waterHash22(i).x;
        float b = waterHash22(i + vec2(1.0, 0.0)).x;
        float c = waterHash22(i + vec2(0.0, 1.0)).x;
        float d = waterHash22(i + vec2(1.0, 1.0)).x;
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float waterVoronoi(vec2 x, float t) {
        x += vec2(sin(x.y * 1.9 + t * 0.85), cos(x.x * 1.7 - t * 0.75)) * 0.28;
        vec2 n = floor(x);
        vec2 f = fract(x);
        float md1 = 8.0;
        float md2 = 8.0;
        for (int j = -1; j <= 1; j++) {
          for (int i = -1; i <= 1; i++) {
            vec2 g = vec2(float(i), float(j));
            vec2 o = waterHash22(n + g);
            o = 0.5 + 0.42 * sin(t + 6.2831 * o);
            vec2 r = g + o - f;
            float d = dot(r, r);
            if (d < md1) {
              md2 = md1;
              md1 = d;
            } else if (d < md2) {
              md2 = d;
            }
          }
        }
        float edge = sqrt(md2) - sqrt(md1);
        return pow(clamp(1.0 - edge / 0.28, 0.0, 1.0), 2.8) * 0.85;
      }

      float waterRainRipples(vec2 wp, float t, float rainAmt) {
        if (rainAmt < 0.03) return 0.0;
        vec2 p = wp * 1.45;
        vec2 cell = floor(p);
        vec2 f = fract(p);
        float rnd = waterHash22(cell).x;
        float cycle = fract(t * (1.25 + rnd * 0.45) + rnd * 6.28);
        vec2 center = 0.25 + 0.5 * waterHash22(cell + vec2(3.1, 7.7));
        float dist = length(f - center);
        float radius = cycle * 0.50;
        float ring = exp(-pow((dist - radius) * 26.0, 2.0)) * (1.0 - cycle);
        return ring * sin((dist - radius) * 52.0) * rainAmt;
      }

      float linearizeDepthW(float d) {
        float z = d * 2.0 - 1.0;
        return (2.0 * uCameraNear * uCameraFar) / max(0.0001, (uCameraFar + uCameraNear - z * (uCameraFar - uCameraNear)));
      }

      float waterIgn(vec2 p) {
        return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
      }

      vec4 sampleSsr(vec3 viewPos, vec3 viewReflDir, int maxSteps) {
        if (uHasOpaqueSnapshot < 0.5 || uSsrEnabled < 0.5 || maxSteps <= 0) return vec4(0.0);
        float facingFade = clamp(1.0 - smoothstep(0.15, 0.72, viewReflDir.z), 0.0, 1.0);
        if (facingFade <= 0.01) return vec4(0.0);

        float invSteps = 1.0 / float(maxSteps);
        float dither = waterIgn(gl_FragCoord.xy);
        vec3 rayDir = normalize(viewReflDir);
        vec3 prevP = viewPos;
        float viewZ0 = max(0.05, -viewPos.z);

        for (int i = 0; i < 16; i++) {
          if (i >= maxSteps) break;
          float t = clamp((float(i) + 0.40 + dither * 0.18) * invSteps, 0.02, 1.0);
          float rayDist = t * t * 15.0;
          vec3 currP = viewPos + rayDir * rayDist;

          vec4 clip = uProjMatrix * vec4(currP, 1.0);
          if (clip.w <= 0.05) break;
          vec2 uv = (clip.xy / clip.w) * 0.5 + 0.5;
          if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) break;

          float rawDepth = texture2D(uOpaqueDepthMap, uv).r;
          if (rawDepth < 0.9995) {
            float sceneLinearZ = linearizeDepthW(rawDepth);
            float rayLinearZ = -currP.z;
            float stepThickness = clamp(0.24 + rayLinearZ * 0.035, 0.24, 1.35);
            float diff = rayLinearZ - sceneLinearZ;
            if (sceneLinearZ > viewZ0 + 0.05 && diff > 0.02 && diff < stepThickness) {
              vec3 lo = prevP;
              vec3 hi = currP;
              vec2 hitUv = uv;
              for (int b = 0; b < 3; b++) {
                vec3 mid = 0.5 * (lo + hi);
                vec4 mClip = uProjMatrix * vec4(mid, 1.0);
                vec2 mUv = (mClip.xy / max(mClip.w, 0.001)) * 0.5 + 0.5;
                float mSceneZ = linearizeDepthW(texture2D(uOpaqueDepthMap, clamp(mUv, vec2(0.0), vec2(1.0))).r);
                if (-mid.z > mSceneZ) {
                  hi = mid;
                  hitUv = mUv;
                } else {
                  lo = mid;
                }
              }
              if (hitUv.x < 0.0 || hitUv.x > 1.0 || hitUv.y < 0.0 || hitUv.y > 1.0) break;
              vec2 edge = min(hitUv, 1.0 - hitUv);
              float edgeFade = smoothstep(0.0, 0.10, min(edge.x, edge.y));
              float distFade = 1.0 - smoothstep(0.60, 1.0, t);
              vec3 hitCol = texture2D(uOpaqueColorMap, hitUv).rgb;
              return vec4(hitCol, edgeFade * distFade * facingFade);
            }
          }
          prevP = currP;
        }
        return vec4(0.0);
      }
      ${shader.fragmentShader}
    `
      .replace(
        '#include <map_fragment>',
        `
        bool isPortalSurfaceFrag = false;
        #ifdef USE_MAP
          vec2 sampleUv = vMapUv;
          // Animate Water tile UVs smoothly on GPU without CPU uploads
          bool isWaterTile =
            sampleUv.x >= uWaterTileRect.x - 0.0005 && sampleUv.x <= uWaterTileRect.x + uWaterTileRect.z + 0.0005 &&
            sampleUv.y >= uWaterTileRect.y - 0.0005 && sampleUv.y <= uWaterTileRect.y + uWaterTileRect.w + 0.0005;
          if (isWaterTile && uWaterTileRect.z > 0.001) {
            vec2 local = (sampleUv - uWaterTileRect.xy) / uWaterTileRect.zw;
            local = fract(local + vec2(uTime * 0.14, uTime * 0.09 + sin(local.x * 6.2831 + uTime * 1.6) * 0.05));
            sampleUv = uWaterTileRect.xy + clamp(local, vec2(0.002), vec2(0.998)) * uWaterTileRect.zw;
          } else {
            bool isPortalTile =
              sampleUv.x >= uPortalTileRect.x - 0.0005 && sampleUv.x <= uPortalTileRect.x + uPortalTileRect.z + 0.0005 &&
              sampleUv.y >= uPortalTileRect.y - 0.0005 && sampleUv.y <= uPortalTileRect.y + uPortalTileRect.w + 0.0005;
            if (isPortalTile && uPortalTileRect.z > 0.001) {
              isPortalSurfaceFrag = true;
              vec2 local = (sampleUv - uPortalTileRect.xy) / uPortalTileRect.zw - 0.5;
              float ang = uTime * 0.8 + length(local) * 4.0;
              float c = cos(ang), s = sin(ang);
              vec2 rot = vec2(c * local.x - s * local.y, s * local.x + c * local.y) + 0.5;
              sampleUv = uPortalTileRect.xy + clamp(fract(rot), vec2(0.002), vec2(0.998)) * uPortalTileRect.zw;
            }
          }
          vec4 sampledDiffuseColor = texture2D( map, sampleUv );
          diffuseColor *= sampledDiffuseColor;
        #endif
        `
      )
      .replace(
        '#include <opaque_fragment>',
        `
        #include <opaque_fragment>
        if (vWaterDepth > 0.001) {
          vec3 V = normalize(cameraPosition - vCustomWorldPosition);
          float viewDist = length(cameraPosition - vCustomWorldPosition);
          vec3 N = normalize(vCustomWorldNormal);
          vec3 sunD = normalize(uSunDirection);
          vec3 moonD = normalize(-uSunDirection);
          bool isWaterfallFace = abs(N.y) < 0.5;

          // True per-pixel optical water column depth when opaque depth snapshot is available
          vec2 wScreenUv = clamp(gl_FragCoord.xy / max(uResolution, vec2(1.0)), vec2(0.001), vec2(0.999));
          float waterLinearZ = max(0.05, -vCustomViewPos.z);
          float sceneRawD = uHasOpaqueSnapshot > 0.5 ? texture2D(uOpaqueDepthMap, wScreenUv).r : 1.0;
          bool hasTerrainBehind = (uHasOpaqueSnapshot > 0.5) && (sceneRawD < 0.9995);
          float sceneLinearZ = hasTerrainBehind ? linearizeDepthW(sceneRawD) : (waterLinearZ + 32.0);
          float colDepth = max(0.0, sceneLinearZ - waterLinearZ);

          // Stratified shallow -> mid-turquoise -> deep Beer-Lambert water absorption in linear HDR space
          float fallbackDepthMeter = vWaterDepth * 2.2 + max(0.0, uSeaLevel - vCustomWorldPosition.y) * 0.85;
          float depthMeter = (hasTerrainBehind && uUnderwater < 0.5) ? colDepth : fallbackDepthMeter;
          float clarity = clamp(uWaterClarity - 0.35, 0.0, 1.0);
          float absorbK = mix(1.48, 0.70, clarity);
          float depthFactor = clamp(1.0 - exp(-depthMeter * absorbK), 0.0, 1.0);
          float midBand = clamp(1.0 - exp(-depthMeter * absorbK * 1.48), 0.0, 1.0);
          float deepBand = clamp(1.0 - exp(-max(0.0, depthMeter - 0.85) * absorbK * 0.62), 0.0, 1.0);
          vec3 midWaterCol = mix(uShallowColor * vec3(0.68, 0.94, 1.0), mix(uShallowColor, uDeepColor, 0.36) + vec3(0.0, 0.04, 0.06), 0.48);
          vec3 depthWaterCol = mix(mix(uShallowColor, midWaterCol, midBand), uDeepColor, deepBand);
          float cavFade = mix(0.24, 1.0, vVoxelLight.x);
          float dayWaterVis = mix(0.11, 1.0, smoothstep(-0.20, 0.24, normalize(uSunDirection).y));
          float skyFade = cavFade * dayWaterVis;

          if (uWaterShimmer < 0.05 && uUnderwater < 0.5) {
            vec2 fwp = vCustomWorldPosition.xz;
            float fWave = sin(fwp.x * 1.5 + uTime * 1.8) * cos(fwp.y * 1.4 - uTime * 1.5);
            vec3 fNorm = normalize(N + vec3(fWave * 0.035, 0.0, -fWave * 0.035));
            float cosTheta = clamp(dot(V, fNorm), 0.0, 1.0);
            float fresnel = 0.02 + 0.98 * pow(1.0 - cosTheta, 4.4);
            vec3 tintWater = mix(gl_FragColor.rgb * uShallowColor * 1.45, depthWaterCol, 0.62) * skyFade;
            vec3 skyRefl = mix(uHorizonColor, uZenithColor, 0.42);
            vec3 litWater = mix(tintWater, skyRefl, fresnel * 0.56 * cavFade + 0.02);
            vec3 fH = normalize(sunD + V);
            float fGlint = pow(max(dot(fNorm, fH), 0.0), 110.0) * smoothstep(0.02, 0.25, sunD.y) * (1.0 - uRainIntensity * 0.78);
            litWater += uSunColor * fGlint * 0.65;
            float fShore = smoothstep(0.09, 0.02, vWaterDepth);
            litWater = mix(litWater, vec3(0.92, 0.97, 1.0), fShore * 0.28 * skyFade);
            vec3 wBlkColFast = dot(vBlockColor, vec3(1.0)) > 0.01 ? vBlockColor : vec3(1.0, 0.48, 0.16);
            litWater += wBlkColFast * (vVoxelLight.y * 0.40);

            gl_FragColor.rgb = litWater;
            float shoreFadeFast = smoothstep(0.0, 0.18, depthMeter);
            gl_FragColor.a = clamp(shoreFadeFast * (0.26 + depthFactor * 0.54 + fresnel * 0.34), 0.14, 0.90);
          } else {
            // Golden-angle multi-directional capillary waves with distant micro-shimmer rolloff
            vec2 wp = vCustomWorldPosition.xz;
            float shimmer = clamp(uWaterShimmer, 0.0, 1.0);
            float distAtten = clamp(1.0 - smoothstep(26.0, 88.0, viewDist), 0.14, 1.0);
            float microAtten = clamp(1.0 - smoothstep(8.0, 32.0, viewDist), 0.0, 1.0) * shimmer;

            vec2 d1 = vec2(0.89, 0.45), d2 = vec2(-0.62, 0.78), d3 = vec2(0.35, -0.94);
            vec2 d4 = vec2(-0.96, -0.27), d5 = vec2(0.74, -0.67), d6 = vec2(-0.39, 0.92);
            float p1 = dot(wp, d1) * 1.45 + uTime * 2.0;
            float p2 = dot(wp, d2) * 2.35 - uTime * 2.5;
            float p3 = dot(wp, d3) * 3.85 + uTime * 3.1;
            float p4 = dot(wp, d4) * 6.40 - uTime * 3.8;
            float p5 = dot(wp, d5) * 10.2 + uTime * 4.5;
            float p6 = dot(wp, d6) * 15.6 - uTime * 5.2;

            float waveAmpSum = sin(p1) * 0.036 + sin(p2) * 0.028 + sin(p3) * 0.020
                             + (sin(p4) * 0.013 + sin(p5) * 0.008) * (0.45 + 0.55 * microAtten);
            vec2 macroGrad = d1 * (cos(p1) * 0.034) + d2 * (cos(p2) * 0.028) + d3 * (cos(p3) * 0.021);
            vec2 capGrad = d4 * (cos(p4) * 0.019) + d5 * (cos(p5) * 0.014) + (uDetailLevel > 0.5 ? d6 * (cos(p6) * 0.011) : vec2(0.0));
            vec2 totalGrad = macroGrad * distAtten + capGrad * microAtten;
            float gradX = totalGrad.x;
            float gradZ = totalGrad.y;

            float rainRip = (!isWaterfallFace && uDetailLevel > 0.5)
              ? waterRainRipples(wp, uTime, uRainIntensity)
              : 0.0;
            vec3 wavePerturb = isWaterfallFace
              ? vec3(0.0, gradZ * 0.68, gradX * 0.68)
              : vec3(gradX * 1.42 + rainRip * 0.16 * distAtten, 0.0, gradZ * 1.42 - rainRip * 0.16 * distAtten);
            vec3 waveNormal = normalize(N + wavePerturb);

            // Physical Schlick Fresnel (F0 = 0.022): see-through downward, crisp mirror at grazing angles
            float cosTheta = clamp(dot(V, waveNormal), 0.0, 1.0);
            float fresnel = 0.022 + 0.978 * pow(1.0 - cosTheta, 4.6);
            vec3 reflDir = reflect(-V, waveNormal);
            float reflElev = clamp(reflDir.y, 0.0, 1.0);
            vec3 gradSky = mix(uHorizonColor, uZenithColor, pow(reflElev, 0.64));

            // Mirror sky cloud deck across ripples (day sunlight & silver moonlight)
            float nightVis = smoothstep(-0.02, -0.24, sunD.y);
            if (uRealisticClouds > 0.1 && reflDir.y > 0.02 && uDetailLevel > 0.5) {
              vec2 rCloudUv = (reflDir.xz / (reflDir.y + 0.10)) * 1.40 + uCloudOffset * 0.0085 + vec2(uTime * 0.006, 0.0);
              float c0 = waterNoise2(rCloudUv) * 0.65 + waterNoise2(rCloudUv * 2.1) * 0.35;
              float cMask = smoothstep(0.45, 0.74, c0) * smoothstep(0.02, 0.16, reflDir.y) * uRealisticClouds;
              vec3 dayCloudRefl = mix(vec3(0.92, 0.96, 1.0), uSunColor * 1.15, 0.38 * smoothstep(-0.1, 0.3, sunD.y));
              vec3 nightCloudRefl = vec3(0.14, 0.22, 0.38);
              vec3 cCol = mix(dayCloudRefl, nightCloudRefl, nightVis);
              gradSky = mix(gradSky, cCol, cMask * 0.32 * (1.0 - uRainIntensity * 0.55));
            }

            // Sun & Moon water glitter paths + Screen-Space Reflection (High/Ultra/Cinematic)
            float sunAzimuthGlow = pow(max(dot(reflDir, sunD), 0.0), 14.0) * smoothstep(-0.16, 0.35, sunD.y);
            vec3 skyRefl = mix(gradSky, uSunColor, clamp(sunAzimuthGlow * 0.80 * (1.0 - uRainIntensity * 0.68), 0.0, 0.90));
            if (uSsrEnabled > 0.5 && uHasOpaqueSnapshot > 0.5 && !isWaterfallFace) {
              vec3 viewReflDir = normalize((viewMatrix * vec4(reflDir, 0.0)).xyz);
              vec4 ssr = sampleSsr(vCustomViewPos, viewReflDir, int(uSsrSteps + 0.5));
              skyRefl = mix(skyRefl, ssr.rgb, clamp(ssr.a * 0.78, 0.0, 0.78));
            }

            vec3 H = normalize(sunD + V);
            float sunSpec = min(pow(max(dot(waveNormal, H), 0.0), 140.0), 0.95) * smoothstep(-0.08, 0.25, sunD.y) * uWaterShimmer * (1.0 - uRainIntensity * 0.78);

            vec3 Hmoon = normalize(moonD + V);
            float moonVis = smoothstep(-0.04, -0.22, sunD.y) * (1.0 - uRainIntensity * 0.80);
            float moonSpec = min(pow(max(dot(waveNormal, Hmoon), 0.0), 95.0), 0.85) * smoothstep(0.02, 0.35, moonD.y) * moonVis * uWaterShimmer;

            // Subsurface turquoise wave-crest scattering toward the sun
            float waveCrest = clamp(waveAmpSum * 11.0, 0.0, 1.0);
            float sssBack = pow(max(dot(-V, sunD), 0.0), 3.0) * waveCrest * smoothstep(0.0, 0.45, sunD.y);
            vec3 sssCol = mix(uShallowColor, vec3(0.24, 0.98, 0.90), 0.55) * sssBack * 0.54 * uWaterClarity;

            // Crisp Solar Refracted Caustics visible through shallow crystal water (sunlit only)
            float caustics = 0.0;
            float sunCausticGate = smoothstep(0.02, 0.22, sunD.y) * (1.0 - uRainIntensity * 0.75);
            float cStr = max(uCausticsIntensity, uUnderwater * 0.85) * sunCausticGate;
            if (cStr > 0.02) {
              vec2 cProj = wp + vCustomWorldPosition.y * (sunD.xz / max(abs(sunD.y), 0.35)) * 0.45;
              float vc1 = waterVoronoi(cProj * 0.72 + vec2(uTime * 0.12, uTime * 0.08), uTime * 1.35);
              float cMix = (uDetailLevel > 0.5)
                ? (vc1 * 0.56 + waterVoronoi(cProj * 1.24 - vec2(uTime * 0.16, -uTime * 0.11), uTime * 1.05) * 0.44)
                : vc1;
              caustics = pow(clamp(cMix * 1.18, 0.0, 1.0), 1.45) * cStr;
            }

            // Animated organic shoreline intersection foam meniscus + waterfall foam continuity
            float foamNoise = waterNoise2(wp * 4.2 + vec2(uTime * 0.44, -uTime * 0.34)) * 0.60 +
                              waterNoise2(wp * 9.4 - vec2(uTime * 0.58, uTime * 0.46)) * 0.40;
            float shoreDepthMask = (hasTerrainBehind && uUnderwater < 0.5)
              ? max(smoothstep(0.36, 0.03, depthMeter), smoothstep(0.105, 0.035, vWaterDepth))
              : smoothstep(0.105, 0.035, vWaterDepth);
            float meniscusEdge = (hasTerrainBehind && uUnderwater < 0.5)
              ? max(smoothstep(0.12, 0.015, depthMeter), smoothstep(0.065, 0.02, vWaterDepth))
              : smoothstep(0.065, 0.02, vWaterDepth);
            float foamField = foamNoise + waveCrest * 0.22 + meniscusEdge * 0.20;
            float foamSparkle = smoothstep(0.70, 0.92, foamField) * shoreDepthMask * (0.40 + 0.60 * sunCausticGate) * clamp(1.0 - smoothstep(14.0, 46.0, viewDist), 0.0, 1.0);
            float shoreFoam = !isWaterfallFace
              ? (shoreDepthMask * (smoothstep(0.42, 0.78, foamField) * 0.52 + meniscusEdge * 0.24) + foamSparkle * 0.16)
              : 0.0;
            float wfFlow = pow(clamp(0.5 + 0.5 * sin(vCustomWorldPosition.y * 5.0 + uTime * 9.6 + (wp.x + wp.y) * 3.2), 0.0, 1.0), 1.6);
            float waterfallFoam = isWaterfallFace
              ? ((0.14 + 0.26 * wfFlow) * (0.72 + 0.46 * foamNoise) + meniscusEdge * 0.24)
              : 0.0;
            float totalFoam = clamp(shoreFoam + waterfallFoam, 0.0, 0.76);

            // Background wave-perturbed refraction with Beer-Lambert benthic murk & sunlit transmittance
            float tileMix = clamp(mix(0.76, 0.96, clamp(uWaterClarity - 0.5, 0.0, 1.0)), 0.72, 0.97);
            bool useRefraction = hasTerrainBehind && uUnderwater < 0.5;
            vec3 litWater;
            if (useRefraction) {
              float refractAmp = clamp(colDepth * 0.45, 0.0, 1.0) * 0.0055 * clamp(1.0 / max(waterLinearZ * 0.16, 0.45), 0.18, 1.0);
              vec2 refrOffset = clamp(vec2(gradX, gradZ) * refractAmp * 8.0, vec2(-0.006), vec2(0.006));
              vec2 refrUv = clamp(wScreenUv + refrOffset, vec2(0.002), vec2(0.998));
              float refrRawD = texture2D(uOpaqueDepthMap, refrUv).r;
              if (refrRawD >= 0.9995 || linearizeDepthW(refrRawD) <= waterLinearZ + 0.05) {
                refrUv = wScreenUv;
              }
              vec3 sceneBg = min(texture2D(uOpaqueColorMap, refrUv).rgb, vec3(1.15));
              vec3 beerTrans = exp(-vec3(0.46, 0.15, 0.068) * depthMeter * absorbK);
              float sunlitBed = mix(0.82, 1.0, smoothstep(0.04, 0.45, sunD.y) * cavFade) * exp(-depthMeter * 0.12);
              float benthicMurk = clamp((1.0 - exp(-max(0.0, depthMeter - 1.1) * absorbK * 0.55)) + 0.18 * (1.0 - clamp(uWaterClarity - 0.5, 0.0, 1.0)), 0.04, 0.88);
              vec3 refractedBody = sceneBg * beerTrans * sunlitBed + depthWaterCol * (1.0 - beerTrans) * skyFade;
              litWater = mix(refractedBody, depthWaterCol * skyFade, benthicMurk);
            } else {
              litWater = mix(gl_FragColor.rgb, depthWaterCol * skyFade, tileMix);
            }

            // Apply underwater shallow caustics & SSS before Fresnel sky reflection so bright skies stay unclipped
            float shallowCausticVis = exp(-depthMeter * 0.36) * (1.0 - depthFactor * 0.35);
            vec3 causticTint = mix(vec3(0.36, 0.92, 1.0), uSunColor * vec3(0.78, 0.98, 1.0), 0.32);
            litWater += causticTint * caustics * (useRefraction ? 0.24 : 0.18) * skyFade * shallowCausticVis;
            litWater += sssCol * skyFade;
            litWater = mix(litWater, skyRefl, clamp(fresnel * (0.68 + 0.22 * shimmer) * cavFade + 0.02, 0.0, 0.92));
            litWater += uSunColor * sunSpec * 1.35 + vec3(0.76, 0.88, 1.0) * moonSpec * 0.68;
            litWater += vec3(0.86, 0.94, 1.0) * max(rainRip, 0.0) * 0.34 * skyFade;
            litWater = mix(litWater, mix(vec3(0.91, 0.97, 1.0), vec3(1.0), foamSparkle * 0.65), totalFoam * skyFade);
            vec3 wBlkCol = dot(vBlockColor, vec3(1.0)) > 0.01 ? vBlockColor : vec3(1.0, 0.48, 0.16);
            litWater += wBlkCol * (vVoxelLight.y * 0.42);

            if (uUnderwater > 0.5) {
              float absorb = 1.0 - exp(-viewDist * 0.055);
              litWater = mix(litWater * vec3(0.75, 0.95, 1.05), vec3(0.06, 0.34, 0.50) * skyFade, absorb * 0.72);
              litWater += causticTint * caustics * 0.22 * skyFade * (1.0 - fresnel * 0.55);
              vec2 beamProj = wp - sunD.xz * ((uSeaLevel - vCustomWorldPosition.y) / max(abs(sunD.y), 0.35));
              float shaft = pow(clamp(0.5 + 0.28 * sin(beamProj.x * 0.58 + uTime * 0.42) + 0.22 * cos(beamProj.y * 0.64 - uTime * 0.36), 0.0, 1.0), 2.6);
              float beamAtten = exp(-viewDist * 0.025) * clamp(sunD.y + 0.2, 0.0, 1.0);
              litWater += vec3(0.28, 0.72, 0.90) * shaft * beamAtten * 0.26 * skyFade;
            }

            gl_FragColor.rgb = litWater;
            if (useRefraction) {
              // Smooth anti-aliased edge right where water intersects terrain without double-vision over refracted stones
              float shoreEdgeAlpha = isWaterfallFace ? max(smoothstep(0.0, 0.06, depthMeter), 0.78) : smoothstep(0.0, 0.18, depthMeter);
              gl_FragColor.a = clamp(max(shoreEdgeAlpha, totalFoam + fresnel * 0.25), 0.0, 1.0);
            } else {
              float baseShallowAlpha = mix(0.38, 0.16, clamp(uWaterClarity - 0.5, 0.0, 1.0));
              float computedAlpha = baseShallowAlpha + depthFactor * 0.52 + fresnel * 0.68 + totalFoam * 0.42;
              gl_FragColor.a = clamp(computedAlpha, 0.16, 0.95);
            }
          }

          // Directional aerial perspective + valley mist on above-water water surfaces (linear space)
          #ifdef USE_FOG
            if (uUnderwater < 0.5) {
              vec3 fVec = vCustomWorldPosition - cameraPosition;
              float fDist = length(fVec);
              vec3 fDir = fVec / max(fDist, 0.0001);
              float fSkyEl = pow(1.0 - clamp(max(fDir.y, 0.0), 0.0, 1.0), 2.5);
              vec3 fCol = mix(uZenithColor, uHorizonColor, fSkyEl);
              float fScat = pow(max(dot(fDir, sunD), 0.0), 5.0) * smoothstep(-0.18, 0.36, sunD.y);
              fCol = mix(fCol, uSunColor, clamp(fScat * 0.45 * (1.0 - uRainIntensity * 0.7), 0.0, 0.55));
              float dFog = smoothstep(uFogRange * 0.40, uFogRange * 0.98, fDist);
              float vBand = exp(-max(0.0, vCustomWorldPosition.y - (uSeaLevel + 2.0)) * 0.14);
              float vMist = (1.0 - exp(-fDist * 0.015)) * vBand * uMistStrength;
              float fMix = clamp(max(dFog, vMist * 0.62), 0.0, 1.0);
              gl_FragColor.rgb = mix(gl_FragColor.rgb, fCol, fMix);
            }
          #endif
        } else {
          // Ice & Glass physical Fresnel sky sheen + optional SSR & subtle refraction (Portals keep pure emissive look)
          if (!isPortalSurfaceFrag && uDetailLevel > 0.5 && uUnderwater < 0.5) {
            vec3 gV = normalize(cameraPosition - vCustomWorldPosition);
            vec3 gRawN = normalize(vCustomWorldNormal);
            vec3 gN = dot(gV, gRawN) < 0.0 ? -gRawN : gRawN;
            float gCos = clamp(dot(gV, gN), 0.0, 1.0);
            float gFresnel = 0.04 + 0.96 * pow(1.0 - gCos, 4.2);
            vec3 gReflDir = reflect(-gV, gN);
            vec3 gSkyRefl = mix(uHorizonColor, uZenithColor, pow(clamp(gReflDir.y, 0.0, 1.0), 0.65));

            if (uSsrEnabled > 0.5 && uHasOpaqueSnapshot > 0.5) {
              vec3 gViewRefl = normalize((viewMatrix * vec4(gReflDir, 0.0)).xyz);
              vec4 gSsr = sampleSsr(vCustomViewPos, gViewRefl, min(int(uSsrSteps + 0.5), 8));
              gSkyRefl = mix(gSkyRefl, gSsr.rgb, clamp(gSsr.a * 0.82, 0.0, 0.88));

              vec2 gScreenUv = clamp(gl_FragCoord.xy / max(uResolution, vec2(1.0)), vec2(0.002), vec2(0.998));
              float gJit = waterNoise2(vCustomWorldPosition.xz * 3.5 + vCustomWorldPosition.y * 2.1) - 0.5;
              vec2 gRefrUv = clamp(gScreenUv + vec2(gJit, -gJit) * 0.006, vec2(0.002), vec2(0.998));
              float gRefrD = texture2D(uOpaqueDepthMap, gRefrUv).r;
              if (gRefrD < 0.9995 && linearizeDepthW(gRefrD) > max(0.05, -vCustomViewPos.z) + 0.02) {
                vec3 gBg = texture2D(uOpaqueColorMap, gRefrUv).rgb;
                gl_FragColor.rgb = mix(gl_FragColor.rgb, gBg * gl_FragColor.rgb * 1.18 + gl_FragColor.rgb * 0.35, clamp(1.0 - gl_FragColor.a, 0.15, 0.72));
              }
            }

            vec3 gSunD = normalize(uSunDirection);
            vec3 gH = normalize(gSunD + gV);
            float gSpec = pow(max(dot(gN, gH), 0.0), 96.0) * smoothstep(-0.08, 0.25, gSunD.y) * (1.0 - uRainIntensity * 0.72);
            gl_FragColor.rgb = mix(gl_FragColor.rgb, gSkyRefl, gFresnel * 0.65) + uSunColor * gSpec * 0.80;
            gl_FragColor.a = clamp(gl_FragColor.a + gFresnel * 0.26, 0.14, 0.95);
          }

          #ifdef USE_FOG
            if (uUnderwater < 0.5) {
              vec3 wViewVec = vCustomWorldPosition - cameraPosition;
              float wCamDist = length(wViewVec);
              vec3 wViewDir = wViewVec / max(wCamDist, 0.0001);
              float wSkyElev = pow(1.0 - clamp(max(wViewDir.y, 0.0), 0.0, 1.0), 2.5);
              vec3 wDirFog = mix(uZenithColor, uHorizonColor, wSkyElev);
              vec3 wSunD = normalize(uSunDirection);
              float wScatter = pow(max(dot(wViewDir, wSunD), 0.0), 5.0) * smoothstep(-0.18, 0.36, wSunD.y);
              wDirFog = mix(wDirFog, uSunColor, clamp(wScatter * 0.45 * (1.0 - uRainIntensity * 0.7), 0.0, 0.55));
              float wDistFog = smoothstep(uFogRange * 0.40, uFogRange * 0.98, wCamDist);
              float wValley = exp(-max(0.0, vCustomWorldPosition.y - (uSeaLevel + 2.0)) * 0.14);
              float wMist = (1.0 - exp(-wCamDist * 0.015)) * wValley * uMistStrength;
              float wTotalFog = clamp(max(wDistFog, wMist * 0.62), 0.0, 1.0);
              gl_FragColor.rgb = mix(gl_FragColor.rgb, wDirFog, wTotalFog);
            } else {
              #ifdef FOG_EXP2
                float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
              #else
                float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
              #endif
              gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
            }
          #endif
        }
        `
      )
      .replace('#include <fog_fragment>', '');
  };
  material.needsUpdate = true;
}
