import * as THREE from 'three';

export interface TerrainUniforms {
  uTime: { value: number };
  uCausticsIntensity: { value: number };
  uSunDirection: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSkyColor: { value: THREE.Color };
  uZenithColor: { value: THREE.Color };
  uHorizonColor: { value: THREE.Color };
  uSunIntensity: { value: number };
  uFogRange: { value: number };
  uMistStrength: { value: number };
  uRainIntensity: { value: number };
  uWetness: { value: number };
  uCloudOffset: { value: THREE.Vector2 };
  uWindStrength: { value: number };
  uDetailLevel: { value: number };
  uSeaLevel: { value: number };
  uUnderwater: { value: number };
  uParallaxStrength: { value: number };
  uSkyIblStrength: { value: number };
  uSssStrength: { value: number };
  uShadowCoolness: { value: number };
  uWaterTileRect: { value: THREE.Vector4 };
  uLavaTileRect: { value: THREE.Vector4 };
  uPortalTileRect: { value: THREE.Vector4 };
  uEndPortalTileRect: { value: THREE.Vector4 };
  uPuddleSsrMap: { value: THREE.Texture };
  uHasPuddleSsr: { value: number };
  uPrevViewProjMatrix: { value: THREE.Matrix4 };
  uSsrEnabled: { value: number };
  uSsrSteps: { value: number };
  uFarShadowMap: { value: THREE.Texture };
  uFarShadowMatrix: { value: THREE.Matrix4 };
  uCsmEnabled: { value: number };
  uEntityLightGrid: { value: THREE.Texture };
  uEntityGridOrigin: { value: THREE.Vector3 };
}

export function applyCutoutDepthShader(
  mat: THREE.MeshDepthMaterial,
  terrainUniforms: Pick<TerrainUniforms, 'uTime' | 'uWindStrength'>
): void {
  mat.customProgramCacheKey = () => 'voxel_cutout_depth_v1';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = terrainUniforms.uTime;
    shader.uniforms.uWindStrength = terrainUniforms.uWindStrength;

    shader.vertexShader = `
      attribute float aFoliage;
      uniform float uTime;
      uniform float uWindStrength;
      ${shader.vertexShader}
    `.replace(
      '#include <begin_vertex>',
      `
      #include <begin_vertex>
      if (aFoliage > 0.5) {
        float heightFactor = clamp(fract(position.y), 0.15, 1.0);
        float windPhase = uTime * (2.0 + uWindStrength * 0.45) + position.x * 0.65 + position.z * 0.55;
        float gustWave = 0.72 + 0.28 * sin(uTime * 1.4 + position.x * 0.09 + position.z * 0.07);
        float sway = (sin(windPhase) * 0.038 + sin(windPhase * 2.3) * 0.011) * heightFactor * uWindStrength * gustWave;
        transformed.x += sway;
        transformed.z += sway * 0.68;
      }
      `
    );
  };
  mat.needsUpdate = true;
}

export function applyTerrainMaterialShader(
  mat: THREE.MeshStandardMaterial,
  variant: 'terrain' | 'cutout',
  terrainUniforms: TerrainUniforms
): void {
  mat.customProgramCacheKey = () => `voxel_pbr_${variant}_v8`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = terrainUniforms.uTime;
    shader.uniforms.uCausticsIntensity = terrainUniforms.uCausticsIntensity;
    shader.uniforms.uSunDirection = terrainUniforms.uSunDirection;
    shader.uniforms.uSunColor = terrainUniforms.uSunColor;
    shader.uniforms.uSkyColor = terrainUniforms.uSkyColor;
    shader.uniforms.uZenithColor = terrainUniforms.uZenithColor;
    shader.uniforms.uHorizonColor = terrainUniforms.uHorizonColor;
    shader.uniforms.uSunIntensity = terrainUniforms.uSunIntensity;
    shader.uniforms.uFogRange = terrainUniforms.uFogRange;
    shader.uniforms.uMistStrength = terrainUniforms.uMistStrength;
    shader.uniforms.uRainIntensity = terrainUniforms.uRainIntensity;
    shader.uniforms.uWetness = terrainUniforms.uWetness;
    shader.uniforms.uCloudOffset = terrainUniforms.uCloudOffset;
    shader.uniforms.uWindStrength = terrainUniforms.uWindStrength;
    shader.uniforms.uDetailLevel = terrainUniforms.uDetailLevel;
    shader.uniforms.uSeaLevel = terrainUniforms.uSeaLevel;
    shader.uniforms.uUnderwater = terrainUniforms.uUnderwater;
    shader.uniforms.uParallaxStrength = terrainUniforms.uParallaxStrength;
    shader.uniforms.uSkyIblStrength = terrainUniforms.uSkyIblStrength;
    shader.uniforms.uSssStrength = terrainUniforms.uSssStrength;
    shader.uniforms.uShadowCoolness = terrainUniforms.uShadowCoolness;
    shader.uniforms.uLavaTileRect = terrainUniforms.uLavaTileRect;
    shader.uniforms.uPuddleSsrMap = terrainUniforms.uPuddleSsrMap;
    shader.uniforms.uHasPuddleSsr = terrainUniforms.uHasPuddleSsr;
    shader.uniforms.uPrevViewProjMatrix = terrainUniforms.uPrevViewProjMatrix;
    shader.uniforms.uSsrEnabled = terrainUniforms.uSsrEnabled;
    shader.uniforms.uSsrSteps = terrainUniforms.uSsrSteps;
    shader.uniforms.uFarShadowMap = terrainUniforms.uFarShadowMap;
    shader.uniforms.uFarShadowMatrix = terrainUniforms.uFarShadowMatrix;
    shader.uniforms.uCsmEnabled = terrainUniforms.uCsmEnabled;

    shader.vertexShader = `
      attribute float aFoliage;
      attribute vec2 aLight;
      attribute vec3 aBlockColor;
      attribute vec4 aTileRect;
      uniform float uTime;
      uniform float uWindStrength;
      varying vec2 vVoxelLight;
      varying vec3 vBlockColor;
      varying vec4 vTileRect;
      varying vec2 vTiledUv;
      varying vec3 vTerrainWorldPos;
      varying vec3 vTerrainWorldNormal;
      varying float vFoliage;
      ${shader.vertexShader}
    `
      .replace(
        '#include <uv_vertex>',
        `
        #include <uv_vertex>
        vVoxelLight = aLight;
        vBlockColor = aBlockColor;
        vTileRect = aTileRect;
        vTiledUv = uv;
        vFoliage = aFoliage;
        if (aTileRect.z > 0.001) {
          vec2 contAtlasUv = uv * aTileRect.zw;
          #ifdef USE_MAP
            vMapUv = contAtlasUv;
          #endif
          #ifdef USE_NORMALMAP
            vNormalMapUv = contAtlasUv;
          #endif
          #ifdef USE_ROUGHNESSMAP
            vRoughnessMapUv = contAtlasUv;
          #endif
          #ifdef USE_METALNESSMAP
            vMetalnessMapUv = contAtlasUv;
          #endif
          #ifdef USE_EMISSIVEMAP
            vEmissiveMapUv = contAtlasUv;
          #endif
        }
        `
      )
      .replace(
        '#include <begin_vertex>',
        `
        #include <begin_vertex>
        // Dynamic storm wind gusts whipping leaves, flowers, tall grass & crops
        if (aFoliage > 0.5) {
          float heightFactor = clamp(fract(position.y), 0.15, 1.0);
          float windPhase = uTime * (2.0 + uWindStrength * 0.45) + position.x * 0.65 + position.z * 0.55;
          float gustWave = 0.72 + 0.28 * sin(uTime * 1.4 + position.x * 0.09 + position.z * 0.07);
          float sway = (sin(windPhase) * 0.038 + sin(windPhase * 2.3) * 0.011) * heightFactor * uWindStrength * gustWave;
          transformed.x += sway;
          transformed.z += sway * 0.68;
        }
        `
      )
      .replace(
        '#include <project_vertex>',
        `
        #include <project_vertex>
        vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTerrainWorldNormal = normalize(mat3(modelMatrix) * normal);
        `
      );

    const patchedLightsBegin = THREE.ShaderChunk.lights_fragment_begin
      .replace(
        'getDirectionalLightInfo( directionalLight, directLight );',
        'getDirectionalLightInfo( directionalLight, directLight ); directLight.color *= skyAtten * cloudShadow;'
      )
      .replace(
        'directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;',
        `float nearSh = ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;
        if (uCsmEnabled > 0.5 && directLight.visible && receiveShadow) {
          float csmBlend = smoothstep(14.5, 20.5, tCamDist);
          if (csmBlend > 0.01) {
            vec4 farCoord = uFarShadowMatrix * vec4(vTerrainWorldPos + normalize(vTerrainWorldNormal) * 0.08, 1.0);
            vec3 farProj = farCoord.xyz / max(farCoord.w, 0.0001) * 0.5 + 0.5;
            float farSh = 1.0;
            if (farProj.x >= 0.01 && farProj.x <= 0.99 && farProj.y >= 0.01 && farProj.y <= 0.99 && farProj.z <= 1.0) {
              float texStep = 1.0 / 1024.0;
              float bZ = farProj.z - 0.0022;
              float s0 = step(bZ, texture2D(uFarShadowMap, farProj.xy + vec2(-texStep, -texStep)).r);
              float s1 = step(bZ, texture2D(uFarShadowMap, farProj.xy + vec2( texStep, -texStep)).r);
              float s2 = step(bZ, texture2D(uFarShadowMap, farProj.xy + vec2(-texStep,  texStep)).r);
              float s3 = step(bZ, texture2D(uFarShadowMap, farProj.xy + vec2( texStep,  texStep)).r);
              farSh = 0.25 * (s0 + s1 + s2 + s3);
            }
            nearSh = mix(nearSh, farSh, csmBlend);
          }
        }
        directLight.color *= nearSh;`
      );

    shader.fragmentShader = `
      uniform float uTime;
      uniform float uCausticsIntensity;
      uniform vec3 uSunDirection;
      uniform vec3 uSunColor;
      uniform vec3 uSkyColor;
      uniform vec3 uZenithColor;
      uniform vec3 uHorizonColor;
      uniform float uSunIntensity;
      uniform float uFogRange;
      uniform float uMistStrength;
      uniform float uRainIntensity;
      uniform float uWetness;
      uniform vec2 uCloudOffset;
      uniform float uDetailLevel;
      uniform float uSeaLevel;
      uniform float uUnderwater;
      uniform float uParallaxStrength;
      uniform float uSkyIblStrength;
      uniform float uSssStrength;
      uniform float uShadowCoolness;
      uniform vec4 uLavaTileRect;
      uniform sampler2D uPuddleSsrMap;
      uniform float uHasPuddleSsr;
      uniform mat4 uPrevViewProjMatrix;
      uniform float uSsrEnabled;
      uniform sampler2D uFarShadowMap;
      uniform mat4 uFarShadowMatrix;
      uniform float uCsmEnabled;
      varying vec2 vVoxelLight;
      varying vec3 vBlockColor;
      varying vec4 vTileRect;
      varying vec2 vTiledUv;
      varying vec3 vTerrainWorldPos;
      varying vec3 vTerrainWorldNormal;
      varying float vFoliage;

      vec2 terrainHash22(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.xx + p3.yz) * p3.zy);
      }

      float terrainNoise2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = terrainHash22(i).x;
        float b = terrainHash22(i + vec2(1.0, 0.0)).x;
        float c = terrainHash22(i + vec2(0.0, 1.0)).x;
        float d = terrainHash22(i + vec2(1.0, 1.0)).x;
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float terrainFbm2(vec2 p) {
        float v = 0.0;
        v += 0.62 * terrainNoise2(p);
        v += 0.38 * terrainNoise2(p * 2.13 + vec2(7.3, -4.1));
        return v;
      }

      float terrainVoronoi(vec2 x, float t) {
        x += vec2(sin(x.y * 1.9 + t * 0.85), cos(x.x * 1.7 - t * 0.75)) * 0.28;
        vec2 n = floor(x);
        vec2 f = fract(x);
        float md1 = 8.0;
        float md2 = 8.0;
        for (int j = -1; j <= 1; j++) {
          for (int i = -1; i <= 1; i++) {
            vec2 g = vec2(float(i), float(j));
            vec2 o = terrainHash22(n + g);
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

      vec2 terrainPuddleRippleGrad(vec2 wp, float t, float rainAmt) {
        if (rainAmt < 0.04) return vec2(0.0);
        vec2 p = wp * 1.65;
        vec2 cell = floor(p);
        vec2 f = fract(p);
        float rnd = terrainHash22(cell).x;
        float cycle = fract(t * (1.35 + rnd * 0.45) + rnd * 6.28);
        vec2 center = 0.25 + 0.5 * terrainHash22(cell + vec2(5.7, 2.3));
        vec2 diff = f - center;
        float dist = length(diff);
        float radius = cycle * 0.48;
        float ring = exp(-pow((dist - radius) * 28.0, 2.0)) * (1.0 - cycle);
        float wave = cos((dist - radius) * 58.0) * ring * rainAmt * 0.24;
        return (diff / max(dist, 0.001)) * wave;
      }

      vec2 clampTileGrad(vec2 g, vec4 rect) {
        vec2 maxG = max(rect.zw * 0.32, vec2(0.0005));
        return clamp(g, -maxG, maxG);
      }

      vec2 resolveAtlasUv(vec2 baseUv) {
        if (vTileRect.z > 0.001) {
          vec2 local = clamp(fract(vTiledUv), vec2(0.002), vec2(0.998));
          return vTileRect.xy + local * vTileRect.zw;
        }
        // Animate Lava tile UVs smoothly on GPU
        if (uLavaTileRect.z > 0.001 &&
            baseUv.x >= uLavaTileRect.x - 0.0005 && baseUv.x <= uLavaTileRect.x + uLavaTileRect.z + 0.0005 &&
            baseUv.y >= uLavaTileRect.y - 0.0005 && baseUv.y <= uLavaTileRect.y + uLavaTileRect.w + 0.0005) {
          vec2 localL = (baseUv - uLavaTileRect.xy) / uLavaTileRect.zw;
          localL = fract(localL + vec2(sin(localL.y * 6.2831 + uTime * 1.1) * 0.08 + uTime * 0.06, uTime * 0.04));
          return uLavaTileRect.xy + clamp(localL, vec2(0.002), vec2(0.998)) * uLavaTileRect.zw;
        }
        return baseUv;
      }
      ${shader.fragmentShader}
    `
      .replace(
        '#include <map_fragment>',
        `
        vec2 pbrParallaxUv = vec2(0.0);
        bool useParallaxUv = false;
        float terrainSurfaceHeight = 0.5;
        float pomSelfShadow = 1.0;
        vec4 activeGradRect = vec4(0.0, 0.0, 1.0 / 16.0, 1.0 / 16.0);
        #ifdef USE_MAP
          vec2 baseResolvedUv = resolveAtlasUv(vMapUv);
          pbrParallaxUv = baseResolvedUv;
          activeGradRect = vTileRect.z > 0.001
            ? vTileRect
            : vec4(floor(vMapUv * 16.0) / 16.0, vec2(1.0 / 16.0));
          vec2 clampedMapDx = clampTileGrad(dFdx(vMapUv), activeGradRect);
          vec2 clampedMapDy = clampTileGrad(dFdy(vMapUv), activeGradRect);

          #ifdef USE_NORMALMAP
            // 4-step grazing-attenuated Parallax Relief Offset + 1-tap height self-shadowing within 0..13m
            if (uParallaxStrength > 0.01 && uDetailLevel > 1.5 && vFoliage < 0.5) {
              float pCamDist = distance(cameraPosition, vTerrainWorldPos);
              float pWeight = (1.0 - smoothstep(5.0, 13.0, pCamDist)) * uParallaxStrength;
              vec3 pNorm = normalize(vTerrainWorldNormal);
              float isAxisCube = max(abs(pNorm.x), max(abs(pNorm.y), abs(pNorm.z)));
              bool isLavaBase =
                uLavaTileRect.z > 0.001 &&
                vMapUv.x >= uLavaTileRect.x - 0.0005 && vMapUv.x <= uLavaTileRect.x + uLavaTileRect.z + 0.0005 &&
                vMapUv.y >= uLavaTileRect.y - 0.0005 && vMapUv.y <= uLavaTileRect.y + uLavaTileRect.w + 0.0005;

              if (pWeight > 0.01 && isAxisCube > 0.96 && !isLavaBase) {
                vec4 activeRect = activeGradRect;
                vec2 tileLocal = vTileRect.z > 0.001 ? fract(vTiledUv) : fract(vMapUv * 16.0);

                vec3 pTan = normalize(vec3(pNorm.z + abs(pNorm.y), 0.0, -pNorm.x));
                vec3 pBit = normalize(vec3(0.0, abs(pNorm.x) + abs(pNorm.z), -pNorm.y));
                vec3 pEye = (vTerrainWorldPos - cameraPosition) / max(pCamDist, 0.001);
                float rawNDotE = abs(dot(pEye, pNorm));
                float angleFade = smoothstep(0.32, 0.72, rawNDotE);
                float effWeight = pWeight * angleFade;
                if (effWeight > 0.01) {
                  float nDotE = max(rawNDotE, 0.45);
                  vec2 maxStep = vec2(dot(pEye, pTan), dot(pEye, pBit)) / nDotE * (0.024 * effWeight);

                  vec2 curLoc = tileLocal;
                  float sampledH = 0.5;
                  int pomSteps = uParallaxStrength > 0.70 ? 5 : 4;
                  for (int pi = 0; pi < 6; pi++) {
                    if (pi >= pomSteps) break;
                    vec2 probeUv = activeRect.xy + clamp(curLoc, vec2(0.002), vec2(0.998)) * activeRect.zw;
                    #if __VERSION__ >= 300
                      sampledH = textureGrad(normalMap, probeUv, clampedMapDx, clampedMapDy).a;
                    #else
                      sampledH = texture2D(normalMap, probeUv).a;
                    #endif
                    curLoc = mix(curLoc, tileLocal + maxStep * (0.58 - sampledH), 0.50);
                  }
                  terrainSurfaceHeight = sampledH;
                  pbrParallaxUv = activeRect.xy + clamp(curLoc, vec2(0.002), vec2(0.998)) * activeRect.zw;
                  useParallaxUv = true;

                  vec3 pSunD = normalize(uSunDirection);
                  if (pSunD.y > 0.08) {
                    vec2 sunTan = vec2(dot(pSunD, pTan), dot(pSunD, pBit));
                    vec2 shLoc = curLoc + sunTan * 0.048;
                    vec2 shUv = activeRect.xy + clamp(shLoc, vec2(0.002), vec2(0.998)) * activeRect.zw;
                    #if __VERSION__ >= 300
                      float nh = textureGrad(normalMap, shUv, clampedMapDx, clampedMapDy).a;
                    #else
                      float nh = texture2D(normalMap, shUv).a;
                    #endif
                    pomSelfShadow = 1.0 - clamp((nh - sampledH) * 1.6, 0.0, 0.16) * effWeight * smoothstep(0.08, 0.30, pSunD.y);
                  }
                }
              }
            }
          #endif

          vec2 resolvedMapUv = pbrParallaxUv;
          #if __VERSION__ >= 300
            vec4 sampledDiffuseColor = (vTileRect.z > 0.001 || useParallaxUv)
              ? textureGrad( map, resolvedMapUv, clampedMapDx, clampedMapDy )
              : texture2D( map, resolvedMapUv );
          #elif defined(texture2DGradEXT)
            vec4 sampledDiffuseColor = (vTileRect.z > 0.001 || useParallaxUv)
              ? texture2DGradEXT( map, resolvedMapUv, clampedMapDx, clampedMapDy )
              : texture2D( map, resolvedMapUv );
          #else
            vec4 sampledDiffuseColor = texture2D( map, resolvedMapUv );
          #endif
          diffuseColor *= sampledDiffuseColor;
        #endif

        // Micro-relief crevice AO & block edge bevel + physically darkened crevice-hugging rain wetness & puddles
        float terrainPuddle = 0.0;
        bool terrainUpward = vTerrainWorldNormal.y > 0.65;
        float terrainSkyExposure = clamp(vVoxelLight.x, 0.0, 1.0);
        if (uDetailLevel > 0.5 && vFoliage < 0.5) {
          vec3 bFract = fract(vTerrainWorldPos + 0.0005);
          vec3 tanDist = min(bFract, 1.0 - bFract) + abs(vTerrainWorldNormal);
          float edgeDist = min(tanDist.x, min(tanDist.y, tanDist.z));
          diffuseColor.rgb *= mix(0.91, 1.0, smoothstep(0.0, 0.052, edgeDist));

          if (useParallaxUv) {
            diffuseColor.rgb *= mix(0.86, 1.03, smoothstep(0.18, 0.78, terrainSurfaceHeight)) * pomSelfShadow;
          }
        }
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `
        float roughnessFactor = roughness;
        #ifdef USE_ROUGHNESSMAP
          vec2 resolvedRoughUv = useParallaxUv ? pbrParallaxUv : resolveAtlasUv(vRoughnessMapUv);
          vec2 clampedRoughDx = clampTileGrad(dFdx(vRoughnessMapUv), activeGradRect);
          vec2 clampedRoughDy = clampTileGrad(dFdy(vRoughnessMapUv), activeGradRect);
          #if __VERSION__ >= 300
            vec4 texelRoughness = (vTileRect.z > 0.001 || useParallaxUv)
              ? textureGrad( roughnessMap, resolvedRoughUv, clampedRoughDx, clampedRoughDy )
              : texture2D( roughnessMap, resolvedRoughUv );
          #elif defined(texture2DGradEXT)
            vec4 texelRoughness = (vTileRect.z > 0.001 || useParallaxUv)
              ? texture2DGradEXT( roughnessMap, resolvedRoughUv, clampedRoughDx, clampedRoughDy )
              : texture2D( roughnessMap, resolvedRoughUv );
          #else
            vec4 texelRoughness = texture2D( roughnessMap, resolvedRoughUv );
          #endif
          roughnessFactor *= texelRoughness.g;
        #endif
        `
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `
        float metalnessFactor = metalness;
        #ifdef USE_METALNESSMAP
          vec2 resolvedMetalUv = useParallaxUv ? pbrParallaxUv : resolveAtlasUv(vMetalnessMapUv);
          vec2 clampedMetalDx = clampTileGrad(dFdx(vMetalnessMapUv), activeGradRect);
          vec2 clampedMetalDy = clampTileGrad(dFdy(vMetalnessMapUv), activeGradRect);
          #if __VERSION__ >= 300
            vec4 texelMetalness = (vTileRect.z > 0.001 || useParallaxUv)
              ? textureGrad( metalnessMap, resolvedMetalUv, clampedMetalDx, clampedMetalDy )
              : texture2D( metalnessMap, resolvedMetalUv );
          #elif defined(texture2DGradEXT)
            vec4 texelMetalness = (vTileRect.z > 0.001 || useParallaxUv)
              ? texture2DGradEXT( metalnessMap, resolvedMetalUv, clampedMetalDx, clampedMetalDy )
              : texture2D( metalnessMap, resolvedMetalUv );
          #else
            vec4 texelMetalness = texture2D( metalnessMap, resolvedMetalUv );
          #endif
          metalnessFactor *= texelMetalness.b;
        #endif
        `
      )
      .replace(
        '#include <normal_fragment_maps>',
        `
        #ifdef USE_NORMALMAP_OBJECTSPACE
          normal = texture2D( normalMap, useParallaxUv ? pbrParallaxUv : resolveAtlasUv(vNormalMapUv) ).xyz * 2.0 - 1.0;
          #ifdef FLIP_SIDED
            normal = - normal;
          #endif
          #ifdef DOUBLE_SIDED
            normal = normal * faceDirection;
          #endif
          normal = normalize( normalMatrix * normal );
        #elif defined( USE_NORMALMAP_TANGENTSPACE )
          vec2 resolvedNormUv = useParallaxUv ? pbrParallaxUv : resolveAtlasUv(vNormalMapUv);
          vec2 clampedNormDx = clampTileGrad(dFdx(vNormalMapUv), activeGradRect);
          vec2 clampedNormDy = clampTileGrad(dFdy(vNormalMapUv), activeGradRect);
          #if __VERSION__ >= 300
            vec4 mapNSample = (vTileRect.z > 0.001 || useParallaxUv)
              ? textureGrad( normalMap, resolvedNormUv, clampedNormDx, clampedNormDy )
              : texture2D( normalMap, resolvedNormUv );
          #elif defined(texture2DGradEXT)
            vec4 mapNSample = (vTileRect.z > 0.001 || useParallaxUv)
              ? texture2DGradEXT( normalMap, resolvedNormUv, clampedNormDx, clampedNormDy )
              : texture2D( normalMap, resolvedNormUv );
          #else
            vec4 mapNSample = texture2D( normalMap, resolvedNormUv );
          #endif
          terrainSurfaceHeight = mapNSample.a;
          vec3 mapN = mapNSample.xyz * 2.0 - 1.0;
          mapN.xy *= normalScale;
          normal = normalize( tbn * mapN );
        #elif defined( USE_BUMPMAP )
          normal = perturbNormalArb( - vViewPosition, normal, dHdxy_fwd(), faceDirection );
        #endif

        // Crevice-pooling rainwater puddles + wet albedo absorption + mirror ripple normals
        if (uWetness > 0.01 && uDetailLevel > 0.5 && terrainUpward && terrainSkyExposure > 0.65 && vFoliage < 0.5 && vTerrainWorldPos.y >= uSeaLevel - 0.1) {
          float pNoise = terrainFbm2(vTerrainWorldPos.xz * 0.24);
          float creviceMask = clamp((0.66 - terrainSurfaceHeight) * 2.0, 0.0, 1.0);
          terrainPuddle = smoothstep(0.47, 0.74, pNoise + creviceMask * 0.22) * uWetness * smoothstep(0.65, 0.88, terrainSkyExposure);
          float dampDarken = mix(1.0, 0.70, clamp(uWetness * 0.85, 0.0, 1.0));
          diffuseColor.rgb *= mix(dampDarken, dampDarken * 0.80, terrainPuddle);
          if (terrainPuddle > 0.01) {
            roughnessFactor = mix(roughnessFactor, 0.045, terrainPuddle);
            vec3 flatUpView = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
            normal = normalize(mix(normal, flatUpView, terrainPuddle * 0.88));
            if (uRainIntensity > 0.04) {
              vec2 rGrad = terrainPuddleRippleGrad(vTerrainWorldPos.xz, uTime, uRainIntensity) * terrainPuddle;
              vec3 ripView = (viewMatrix * vec4(rGrad.x, 0.0, rGrad.y, 0.0)).xyz;
              normal = normalize(normal + ripView);
            }
          } else {
            roughnessFactor = mix(roughnessFactor, min(roughnessFactor, 0.38), uWetness * 0.58);
          }
        }
        `
      )
      .replace(
        '#include <emissivemap_fragment>',
        `
        #ifdef USE_EMISSIVEMAP
          vec2 resolvedEmissUv = useParallaxUv ? pbrParallaxUv : resolveAtlasUv(vEmissiveMapUv);
          vec2 clampedEmissDx = clampTileGrad(dFdx(vEmissiveMapUv), activeGradRect);
          vec2 clampedEmissDy = clampTileGrad(dFdy(vEmissiveMapUv), activeGradRect);
          #if __VERSION__ >= 300
            vec4 emissiveColor = (vTileRect.z > 0.001 || useParallaxUv)
              ? textureGrad( emissiveMap, resolvedEmissUv, clampedEmissDx, clampedEmissDy )
              : texture2D( emissiveMap, resolvedEmissUv );
          #elif defined(texture2DGradEXT)
            vec4 emissiveColor = (vTileRect.z > 0.001 || useParallaxUv)
              ? texture2DGradEXT( emissiveMap, resolvedEmissUv, clampedEmissDx, clampedEmissDy )
              : texture2D( emissiveMap, resolvedEmissUv );
          #else
            vec4 emissiveColor = texture2D( emissiveMap, resolvedEmissUv );
          #endif
          totalEmissiveRadiance *= emissiveColor.rgb;
          if (uDetailLevel > 0.5) {
            float emissLum = dot(emissiveColor.rgb, vec3(0.299, 0.587, 0.114));
            totalEmissiveRadiance *= mix(1.0, 1.32, smoothstep(0.10, 0.55, emissLum));
          }
        #endif
        `
      )
      .replace(
        '#include <lights_fragment_begin>',
        `
        bool hasVoxelLight = (vVoxelLight.x + vVoxelLight.y) > 0.001;
        float skyAtten = hasVoxelLight ? clamp(vVoxelLight.x, 0.04, 1.0) : 1.0;
        vec3 litSunD = normalize(uSunDirection);
        vec3 tViewVec = vTerrainWorldPos - cameraPosition;
        float tCamDist = length(tViewVec);
        vec3 tViewDir = tViewVec / max(tCamDist, 0.0001);

        // Drifting overhead cloud shadows synchronized with SkyDome / DayNightCycle clouds
        float cloudShadow = 1.0;
        if (skyAtten > 0.42 && uDetailLevel > 0.5 && uUnderwater < 0.5 && litSunD.y > 0.14) {
          vec2 cloudProj = (vTerrainWorldPos.xz - litSunD.xz * ((104.0 - vTerrainWorldPos.y) / max(litSunD.y, 0.25)) + uCloudOffset) * 0.018;
          float cloudRaw = uDetailLevel > 1.5 ? terrainFbm2(cloudProj) : terrainNoise2(cloudProj);
          float cloudCov = smoothstep(0.48, 0.78, cloudRaw);
          cloudShadow = 1.0 - cloudCov * 0.30 * smoothstep(0.14, 0.38, litSunD.y) * (1.0 - uRainIntensity * 0.7);
        }
        ${patchedLightsBegin}
        `
      )
      .replace(
        '#include <lights_fragment_end>',
        `
        #include <lights_fragment_end>
        // PointLight torches/held light stay unattenuated by cave skyAtten; cave entrance sky-bleed blends cool cavern ambient depth
        float skyBleed = smoothstep(0.06, 0.72, skyAtten);
        reflectedLight.indirectDiffuse *= mix(0.15, 1.0, skyAtten) * mix(vec3(0.56, 0.68, 0.90), vec3(1.0), skyBleed);

        // Cool Rayleigh sky bounce fill on outdoor shaded faces (prevents flat/maroon shadow crush)
        if (skyAtten > 0.14 && uDetailLevel > 0.5) {
          vec3 shadowBounceCol = mix(uSkyColor, uHorizonColor, 0.38);
          reflectedLight.indirectDiffuse += diffuseColor.rgb * shadowBounceCol * uShadowCoolness * skyAtten;
        }

        // Analytical Sky-Dome IBL Environment Reflection (metals, ores, obsidian, ice, glass, & wet puddles)
        if (uDetailLevel > 0.5 && uSkyIblStrength > 0.01) {
          vec3 worldBumpN = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
          vec3 worldR = reflect(tViewDir, worldBumpN);
          float rElev = clamp(worldR.y, 0.0, 1.0);
          vec3 envSky = mix(uHorizonColor, uZenithColor, pow(rElev, 0.58));
          float envSpecPow = mix(10.0, 96.0, 1.0 - clamp(roughnessFactor, 0.0, 1.0));
          float envSun = pow(max(dot(worldR, litSunD), 0.0), envSpecPow) * smoothstep(-0.10, 0.35, litSunD.y) * (1.0 - uRainIntensity * 0.72);
          envSky += uSunColor * envSun * mix(0.32, 1.45, 1.0 - roughnessFactor);

          float fresnelEnv = pow(1.0 - max(dot(-tViewDir, worldBumpN), 0.0), 4.0);
          vec3 envF0 = mix(vec3(0.04), diffuseColor.rgb, clamp(metalnessFactor, 0.0, 1.0));
          vec3 specWeight = mix(envF0, vec3(1.0), fresnelEnv) * (1.0 - roughnessFactor * 0.86);
          reflectedLight.indirectSpecular += envSky * specWeight * skyAtten * uSkyIblStrength * mix(0.35, 1.0, max(metalnessFactor, terrainPuddle));
        }

        // Backlit foliage subsurface scattering (leaves, grass blades, cherry blossoms glow warmly against sun)
        if (vFoliage > 0.5 && uDetailLevel > 0.5 && uSssStrength > 0.01) {
          float backLight = pow(max(dot(tViewDir, litSunD), 0.0), 3.0);
          float wrapSun = clamp(dot(normalize(vTerrainWorldNormal), litSunD) * 0.5 + 0.5, 0.0, 1.0);
          vec3 sssTint = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.16, 1.22, 0.74), 0.52);
          reflectedLight.indirectDiffuse += sssTint * uSunColor * (backLight * 0.52 + wrapSun * 0.13) * uSssStrength * skyAtten * cloudShadow * clamp(uSunIntensity, 0.0, 1.2) * (1.0 - uRainIntensity * 0.65);
        }

        // Crisp mirror sky & reprojected scene reflection inside wet rain puddles
        if (terrainPuddle > 0.02) {
          float pFresnel = pow(1.0 - max(-tViewDir.y, 0.0), 3.2);
          vec3 pSkyRefl = mix(uHorizonColor, uZenithColor, 0.45);
          if (uHasPuddleSsr > 0.5 && uSsrEnabled > 0.5 && tCamDist < 52.0 && uUnderwater < 0.5) {
            vec3 puddleWorldN = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
            vec3 pReflDir = normalize(reflect(tViewDir, puddleWorldN));
            if (pReflDir.y > -0.15) {
              float pJit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
              vec3 pAcc = vec3(0.0);
              float pW = 0.0;
              for (int k = 0; k < 4; k++) {
                float rayDist = (float(k) + 0.35 + pJit * 0.6) * 2.2;
                vec3 sampleWorld = vTerrainWorldPos + pReflDir * rayDist;
                vec4 prevClip = uPrevViewProjMatrix * vec4(sampleWorld, 1.0);
                if (prevClip.w > 0.05) {
                  vec2 prevUv = (prevClip.xy / prevClip.w) * 0.5 + 0.5;
                  if (prevUv.x >= 0.01 && prevUv.x <= 0.99 && prevUv.y >= 0.01 && prevUv.y <= 0.99) {
                    vec2 pEdge = min(prevUv, 1.0 - prevUv);
                    float w = smoothstep(0.0, 0.08, min(pEdge.x, pEdge.y)) * (1.0 - float(k) * 0.18);
                    pAcc += texture2D(uPuddleSsrMap, prevUv).rgb * w;
                    pW += w;
                  }
                }
              }
              if (pW > 0.01) {
                pSkyRefl = mix(pSkyRefl, pAcc / pW, clamp(pW * 0.78, 0.0, 0.85));
              }
            }
          }
          reflectedLight.indirectSpecular += pSkyRefl * pFresnel * terrainPuddle * 0.88 * skyAtten;
        }

        // Add flickering chromatic RGB voxel blocklight (Sea Lantern cyan, Redstone crimson, Amethyst/Portal violet, Torch amber)
        float flicker = 0.95 + 0.05 * sin(uTime * 11.0 + vTerrainWorldPos.x * 2.3 + vTerrainWorldPos.z * 3.1);
        float blkPower = pow(clamp(vVoxelLight.y, 0.0, 1.0), 1.38) * flicker;
        vec3 blkTint = dot(vBlockColor, vec3(1.0)) > 0.01 ? vBlockColor : vec3(1.0, 0.58, 0.24);
        float blkLum = dot(blkTint, vec3(0.299, 0.587, 0.114));
        blkTint = max(mix(vec3(blkLum), blkTint, mix(1.0, 1.18, 1.0 - skyBleed)), vec3(0.0));
        reflectedLight.indirectDiffuse += diffuseColor.rgb * blkTint * (blkPower * 1.32);

        // 1-Bounce indirect Sun/Sky ground bounce GI on shadowed walls and undersides
        if (skyAtten > 0.12 && uDetailLevel > 0.5 && uUnderwater < 0.5) {
          vec3 giN = normalize(vTerrainWorldNormal);
          float sunUp = clamp(litSunD.y * 1.4, 0.0, 1.0);
          float bounceDir = clamp(1.0 - max(dot(giN, litSunD), 0.0), 0.0, 1.0) * mix(0.65, 1.0, clamp(0.55 - giN.y * 0.45, 0.0, 1.0));
          vec3 groundBounceCol = mix(vec3(0.42, 0.48, 0.34), uSunColor * vec3(0.92, 0.86, 0.72), sunUp);
          reflectedLight.indirectDiffuse += diffuseColor.rgb * groundBounceCol * bounceDir * skyAtten * cloudShadow * 0.22 * clamp(uSunIntensity, 0.15, 1.25);
        }

        // Dual-octave Voronoi cellular underwater caustics below SEA_LEVEL or when camera is submerged (sunlit only)
        float terrainSunGate = smoothstep(0.02, 0.22, litSunD.y) * (1.0 - uRainIntensity * 0.75);
        float causticStr = max(uCausticsIntensity, uUnderwater * 0.75) * terrainSunGate;
        if ((uUnderwater > 0.5 || vTerrainWorldPos.y < uSeaLevel - 0.15) && skyAtten > 0.16 && causticStr > 0.02) {
          float subDepth = max(0.0, uSeaLevel - vTerrainWorldPos.y);
          float wDepth = uUnderwater > 0.5
            ? clamp(1.0 - subDepth / 22.0, 0.22, 1.0)
            : clamp(1.0 - subDepth / 18.0, 0.08, 1.0);
          vec2 tcProj = vTerrainWorldPos.xz + vTerrainWorldPos.y * (litSunD.xz / max(abs(litSunD.y), 0.35)) * 0.45;
          float caust;
          if (uDetailLevel > 0.5) {
            float tv1 = terrainVoronoi(tcProj * 0.58 + vec2(uTime * 0.11, uTime * 0.07), uTime * 1.25);
            float tv2 = terrainVoronoi(tcProj * 1.05 - vec2(uTime * 0.14, -uTime * 0.09), uTime * 0.95);
            caust = clamp(tv1 * 0.55 + tv2 * 0.45, 0.0, 1.0);
          } else {
            float c1 = sin(tcProj.x * 1.35 + uTime * 1.35) * cos(tcProj.y * 1.35 + uTime * 1.05);
            float c2 = cos(tcProj.x * 2.15 - tcProj.y * 1.95 - uTime * 1.55);
            caust = pow(clamp((c1 + c2) * 0.5 + 0.5, 0.0, 1.0), 2.8);
          }
          float sunBoost = mix(0.28, 1.0, clamp(uSunIntensity, 0.0, 1.0));
          reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(0.32, 0.84, 1.0) * caust * wDepth * skyAtten * sunBoost * causticStr * (uUnderwater > 0.5 ? 0.48 : 0.30);
        }
        `
      )
      .replace(
        '#include <opaque_fragment>',
        `
        #include <opaque_fragment>
        #ifdef USE_FOG
          if (uUnderwater < 0.5) {
            float skyElev = pow(1.0 - clamp(max(tViewDir.y, 0.0), 0.0, 1.0), 2.5);
            vec3 dirFogCol = mix(uZenithColor, uHorizonColor, skyElev);
            float sunScatter = pow(max(dot(tViewDir, litSunD), 0.0), 5.0) * smoothstep(-0.18, 0.36, litSunD.y);
            dirFogCol = mix(dirFogCol, uSunColor, clamp(sunScatter * 0.48 * (1.0 - uRainIntensity * 0.72), 0.0, 0.58));

            float distFog = smoothstep(uFogRange * 0.40, uFogRange * 0.98, tCamDist);
            float valleyBand = exp(-max(0.0, vTerrainWorldPos.y - (uSeaLevel + 2.0)) * 0.14);
            float valleyMist = (1.0 - exp(-tCamDist * 0.015)) * valleyBand * uMistStrength;
            float totalFog = clamp(max(distFog, valleyMist * 0.62), 0.0, 1.0);
            gl_FragColor.rgb = mix(gl_FragColor.rgb, dirFogCol, totalFog);
          }
        #endif
        if (uUnderwater > 0.5) {
          float camDist = distance(cameraPosition, vTerrainWorldPos);
          // Beer-Lambert wavelength-selective turquoise depth absorption on all graphics presets (linear HDR)
          vec3 transmittance = exp(-vec3(0.072, 0.024, 0.016) * camDist);
          vec3 waterScatter = vec3(0.05, 0.34, 0.48) * mix(0.25, 1.0, clamp(uSunIntensity, 0.0, 1.0));
          float scatterMix = 1.0 - exp(-camDist * 0.038);
          gl_FragColor.rgb = mix(gl_FragColor.rgb * transmittance, waterScatter, scatterMix * 0.68);
          // Single-pass volumetric underwater sunbeams along uSunDirection
          if (vTerrainWorldPos.y < uSeaLevel + 1.0 && uDetailLevel > 0.5) {
            vec3 uSunD = normalize(uSunDirection);
            vec2 beamProj = vTerrainWorldPos.xz - uSunD.xz * ((uSeaLevel - vTerrainWorldPos.y) / max(abs(uSunD.y), 0.35));
            float shaft = pow(clamp(0.5 + 0.28 * sin(beamProj.x * 0.58 + uTime * 0.42) + 0.22 * cos(beamProj.y * 0.64 - uTime * 0.36), 0.0, 1.0), 2.6);
            float beamAtten = exp(-camDist * 0.026) * clamp(uSunD.y + 0.25, 0.0, 1.0) * clamp(vVoxelLight.x, 0.1, 1.0);
            gl_FragColor.rgb += vec3(0.24, 0.68, 0.88) * shaft * beamAtten * 0.20;
          }
        }
        `
      )
      .replace('#include <fog_fragment>', '');
  };
  mat.needsUpdate = true;
}
