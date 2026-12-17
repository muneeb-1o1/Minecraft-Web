import * as THREE from 'three';

export interface EntityUniforms {
  uSunDirection: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSkyColor: { value: THREE.Color };
  uZenithColor: { value: THREE.Color };
  uHorizonColor: { value: THREE.Color };
  uSunIntensity: { value: number };
  uFogRange: { value: number };
  uMistStrength: { value: number };
  uRainIntensity: { value: number };
  uSeaLevel: { value: number };
  uUnderwater: { value: number };
  uDetailLevel: { value: number };
  uShadowCoolness: { value: number };
  uEntityLightGrid: { value: THREE.Texture | null };
  uEntityGridOrigin: { value: THREE.Vector3 };
}

export const SHARED_ENTITY_UNIFORMS: EntityUniforms = {
  uSunDirection: { value: new THREE.Vector3(0.4, 0.8, 0.4) },
  uSunColor: { value: new THREE.Color(0xffffff) },
  uSkyColor: { value: new THREE.Color(0x87ceeb) },
  uZenithColor: { value: new THREE.Color(0x4a90d9) },
  uHorizonColor: { value: new THREE.Color(0xc5e3f6) },
  uSunIntensity: { value: 1.0 },
  uFogRange: { value: 96.0 },
  uMistStrength: { value: 0.35 },
  uRainIntensity: { value: 0.0 },
  uSeaLevel: { value: 48.0 },
  uUnderwater: { value: 0.0 },
  uDetailLevel: { value: 1.0 },
  uShadowCoolness: { value: 0.4 },
  uEntityLightGrid: { value: null as THREE.Texture | null },
  uEntityGridOrigin: { value: new THREE.Vector3(0, 48, 0) }
};

export function applyEntityMaterialShader<T extends THREE.Material>(
  mat: T,
  uniforms: EntityUniforms = SHARED_ENTITY_UNIFORMS
): T {
  if (!mat || mat.userData.__entityCohesionPatched) return mat;
  mat.userData.__entityCohesionPatched = true;
  const baseCacheKey =
    Object.prototype.hasOwnProperty.call(mat, 'customProgramCacheKey') &&
    mat.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey
      ? mat.customProgramCacheKey.bind(mat)
      : undefined;
  const baseOnBefore =
    Object.prototype.hasOwnProperty.call(mat, 'onBeforeCompile') &&
    mat.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile
      ? mat.onBeforeCompile.bind(mat)
      : undefined;
  mat.customProgramCacheKey = () =>
    `voxel_entity_v1_${baseCacheKey ? baseCacheKey() : mat.type}`;
  mat.onBeforeCompile = (shader, renderer) => {
    baseOnBefore?.(shader, renderer);
    shader.uniforms.uSunDirection = uniforms.uSunDirection;
    shader.uniforms.uSunColor = uniforms.uSunColor;
    shader.uniforms.uSkyColor = uniforms.uSkyColor;
    shader.uniforms.uZenithColor = uniforms.uZenithColor;
    shader.uniforms.uHorizonColor = uniforms.uHorizonColor;
    shader.uniforms.uSunIntensity = uniforms.uSunIntensity;
    shader.uniforms.uFogRange = uniforms.uFogRange;
    shader.uniforms.uMistStrength = uniforms.uMistStrength;
    shader.uniforms.uRainIntensity = uniforms.uRainIntensity;
    shader.uniforms.uSeaLevel = uniforms.uSeaLevel;
    shader.uniforms.uUnderwater = uniforms.uUnderwater;
    shader.uniforms.uDetailLevel = uniforms.uDetailLevel;
    shader.uniforms.uShadowCoolness = uniforms.uShadowCoolness;
    shader.uniforms.uEntityLightGrid = uniforms.uEntityLightGrid;
    shader.uniforms.uEntityGridOrigin = uniforms.uEntityGridOrigin;

    shader.vertexShader = `
      varying vec3 vEntWorldPos;
      ${shader.vertexShader}
    `.replace(
      '#include <project_vertex>',
      `
      #include <project_vertex>
      vEntWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
      `
    );

    shader.fragmentShader = `
      uniform vec3 uSunDirection;
      uniform vec3 uSunColor;
      uniform vec3 uSkyColor;
      uniform vec3 uZenithColor;
      uniform vec3 uHorizonColor;
      uniform float uSunIntensity;
      uniform float uFogRange;
      uniform float uMistStrength;
      uniform float uRainIntensity;
      uniform float uSeaLevel;
      uniform float uUnderwater;
      uniform float uDetailLevel;
      uniform float uShadowCoolness;
      uniform sampler2D uEntityLightGrid;
      uniform vec3 uEntityGridOrigin;
      varying vec3 vEntWorldPos;
      ${shader.fragmentShader}
    `
      .replace(
        '#include <lights_fragment_end>',
        `
        #include <lights_fragment_end>
        vec3 entGp = floor(vEntWorldPos + vec3(0.0, 0.25, 0.0) - uEntityGridOrigin);
        float entSky = 1.0;
        vec3 entBlk = vec3(0.0);
        if (entGp.x >= 0.0 && entGp.x < 32.0 && entGp.y >= 0.0 && entGp.y < 16.0 && entGp.z >= 0.0 && entGp.z < 32.0) {
          float dy = floor(entGp.y + 0.5);
          float tileX = mod(dy, 4.0);
          float tileY = floor(dy * 0.25);
          vec2 gUv = (vec2(tileX * 32.0 + entGp.x + 0.5, tileY * 32.0 + entGp.z + 0.5)) / 128.0;
          vec4 gSample = texture2D(uEntityLightGrid, gUv);
          entSky = mix(0.06, 1.0, gSample.a);
          entBlk = gSample.rgb;
        }
        reflectedLight.directDiffuse *= mix(0.20, 1.0, smoothstep(0.08, 0.45, entSky));
        reflectedLight.directSpecular *= mix(0.20, 1.0, smoothstep(0.08, 0.45, entSky));
        reflectedLight.indirectDiffuse *= mix(0.18, 1.0, entSky);
        if (entSky > 0.14 && uDetailLevel > 0.5) {
          vec3 entBounce = mix(uSkyColor, uHorizonColor, 0.38);
          reflectedLight.indirectDiffuse += diffuseColor.rgb * entBounce * uShadowCoolness * entSky;
        }
        reflectedLight.indirectDiffuse += diffuseColor.rgb * entBlk * 1.25;
        `
      )
      .replace(
        '#include <opaque_fragment>',
        `
        #include <opaque_fragment>
        #ifdef USE_FOG
          vec3 eViewVec = vEntWorldPos - cameraPosition;
          float eDist = length(eViewVec);
          vec3 eViewDir = eViewVec / max(eDist, 0.0001);
          vec3 eSunD = normalize(uSunDirection);
          if (uUnderwater < 0.5) {
            float eSkyEl = pow(1.0 - clamp(max(eViewDir.y, 0.0), 0.0, 1.0), 2.5);
            vec3 eFogCol = mix(uZenithColor, uHorizonColor, eSkyEl);
            float eScat = pow(max(dot(eViewDir, eSunD), 0.0), 5.0) * smoothstep(-0.18, 0.36, eSunD.y);
            eFogCol = mix(eFogCol, uSunColor, clamp(eScat * 0.48 * (1.0 - uRainIntensity * 0.72), 0.0, 0.58));
            float eDistFog = smoothstep(uFogRange * 0.40, uFogRange * 0.98, eDist);
            float eValley = exp(-max(0.0, vEntWorldPos.y - (uSeaLevel + 2.0)) * 0.14);
            float eMist = (1.0 - exp(-eDist * 0.015)) * eValley * uMistStrength;
            float eTotalFog = clamp(max(eDistFog, eMist * 0.62), 0.0, 1.0);
            gl_FragColor.rgb = mix(gl_FragColor.rgb, eFogCol, eTotalFog);
          } else {
            vec3 eTrans = exp(-vec3(0.072, 0.024, 0.016) * eDist);
            vec3 eWatScat = vec3(0.05, 0.34, 0.48) * mix(0.25, 1.0, clamp(uSunIntensity, 0.0, 1.0));
            float eScatMix = 1.0 - exp(-eDist * 0.038);
            gl_FragColor.rgb = mix(gl_FragColor.rgb * eTrans, eWatScat, eScatMix * 0.68);
          }
        #endif
        `
      )
      .replace('#include <fog_fragment>', '');
  };
  mat.needsUpdate = true;
  return mat;
}
