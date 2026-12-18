import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { Block } from '../src/world/BlockTypes.ts';
import { CHUNK_DEPTH, CHUNK_VOLUME, CHUNK_WIDTH } from '../src/world/WorldConstants.ts';
import {
  computeChunkLighting,
  computeLocalRelight,
  getBlockLightChannelAbsorption,
  getBlockLightRGB,
  getTranslucentLightTint,
} from '../src/world/VoxelLighting.ts';
import {
  applyTerrainMaterialShader,
  type TerrainUniforms,
} from '../src/world/shaders/TerrainShader.ts';
import {
  applyWaterMaterialShader,
  type WaterTileUniforms,
  type WaterUniforms,
} from '../src/world/shaders/WaterShader.ts';

function idx(x: number, y: number, z: number): number {
  return (y * CHUNK_DEPTH + z) * CHUNK_WIDTH + x;
}

function unpackRgb(word: number): [number, number, number] {
  return [(word >> 8) & 0xf, (word >> 4) & 0xf, word & 0xf];
}

function assertBalancedShaderCode(label: string, src: string): void {
  let braces = 0;
  let parens = 0;
  for (const ch of src) {
    if (ch === '{') braces++;
    else if (ch === '}') braces--;
    else if (ch === '(') parens++;
    else if (ch === ')') parens--;
    assert.ok(braces >= 0 && parens >= 0, `${label} shader has negative brace/paren balance`);
  }
  assert.equal(braces, 0, `${label} shader braces must balance`);
  assert.equal(parens, 0, `${label} shader parens must balance`);
}

function createMockShader() {
  return {
    uniforms: {} as Record<string, any>,
    vertexShader: `
      void main() {
        #include <uv_vertex>
        #include <begin_vertex>
        #include <project_vertex>
      }
    `,
    fragmentShader: `
      void main() {
        #include <map_fragment>
        #include <roughnessmap_fragment>
        #include <metalnessmap_fragment>
        #include <normal_fragment_maps>
        #include <emissivemap_fragment>
        #include <lights_fragment_begin>
        #include <lights_fragment_end>
        #include <opaque_fragment>
        #include <fog_fragment>
      }
    `,
  };
}

function createTestUniforms() {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  const terrainUniforms: TerrainUniforms = {
    uTime: { value: 1.5 },
    uCausticsIntensity: { value: 1.0 },
    uSunDirection: { value: new THREE.Vector3(0.3, 0.9, 0.2).normalize() },
    uSunColor: { value: new THREE.Color(0xffffff) },
    uSkyColor: { value: new THREE.Color(0x87ceeb) },
    uZenithColor: { value: new THREE.Color(0x4a90d9) },
    uHorizonColor: { value: new THREE.Color(0xc5e3f6) },
    uSunIntensity: { value: 1.0 },
    uFogRange: { value: 96 },
    uMistStrength: { value: 0.35 },
    uRainIntensity: { value: 0 },
    uWetness: { value: 0 },
    uCloudOffset: { value: new THREE.Vector2() },
    uWindStrength: { value: 1.0 },
    uDetailLevel: { value: 2 },
    uSeaLevel: { value: 62 },
    uUnderwater: { value: 0 },
    uParallaxStrength: { value: 0.5 },
    uSkyIblStrength: { value: 0.6 },
    uSssStrength: { value: 0.5 },
    uShadowCoolness: { value: 0.4 },
    uWaterTileRect: { value: new THREE.Vector4(0, 0, 0.0625, 0.0625) },
    uLavaTileRect: { value: new THREE.Vector4(0.125, 0, 0.0625, 0.0625) },
    uPortalTileRect: { value: new THREE.Vector4(0.0625, 0, 0.0625, 0.0625) },
    uEndPortalTileRect: { value: new THREE.Vector4(0.1875, 0, 0.0625, 0.0625) },
    uPuddleSsrMap: { value: tex },
    uHasPuddleSsr: { value: 0 },
    uPrevViewProjMatrix: { value: new THREE.Matrix4() },
    uSsrEnabled: { value: 1 },
    uSsrSteps: { value: 8 },
    uFarShadowMap: { value: tex },
    uFarShadowMatrix: { value: new THREE.Matrix4() },
    uCsmEnabled: { value: 1 },
    uEntityLightGrid: { value: tex },
    uEntityGridOrigin: { value: new THREE.Vector3() },
  };
  const waterUniforms: WaterUniforms = {
    uTime: terrainUniforms.uTime,
    uShallowColor: { value: new THREE.Color(0x38e2eb) },
    uDeepColor: { value: new THREE.Color(0x0a3b7a) },
    uFresnelColor: { value: new THREE.Color(0x99ddff) },
    uCausticsIntensity: terrainUniforms.uCausticsIntensity,
    uSunDirection: terrainUniforms.uSunDirection,
    uSunColor: terrainUniforms.uSunColor,
    uSkyColor: terrainUniforms.uSkyColor,
    uZenithColor: terrainUniforms.uZenithColor,
    uHorizonColor: terrainUniforms.uHorizonColor,
    uFogRange: terrainUniforms.uFogRange,
    uMistStrength: terrainUniforms.uMistStrength,
    uRainIntensity: terrainUniforms.uRainIntensity,
    uWetness: terrainUniforms.uWetness,
    uDetailLevel: terrainUniforms.uDetailLevel,
    uSeaLevel: terrainUniforms.uSeaLevel,
    uWaterShimmer: { value: 1.0 },
    uUnderwater: terrainUniforms.uUnderwater,
    uWaterClarity: { value: 1.0 },
    uRealisticClouds: { value: 1.0 },
    uCloudOffset: terrainUniforms.uCloudOffset,
    uOpaqueColorMap: { value: tex },
    uOpaqueDepthMap: { value: tex },
    uHasOpaqueSnapshot: { value: 1 },
    uSsrEnabled: terrainUniforms.uSsrEnabled,
    uSsrSteps: terrainUniforms.uSsrSteps,
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uCameraNear: { value: 0.1 },
    uCameraFar: { value: 500 },
    uProjMatrix: { value: new THREE.Matrix4() },
    uInvProjMatrix: { value: new THREE.Matrix4() },
  };
  const tileUniforms: WaterTileUniforms = {
    uWaterTileRect: terrainUniforms.uWaterTileRect,
    uPortalTileRect: terrainUniforms.uPortalTileRect,
  };
  return { terrainUniforms, waterUniforms, tileUniforms, tex };
}

test('N9-1: getTranslucentLightTint and getBlockLightChannelAbsorption enforce physical per-channel RGB weights bounded in 1..15', () => {
  const expected: Array<[Block, readonly [number, number, number]]> = [
    [Block.AIR, [1, 1, 1]],
    [Block.GLASS, [1, 1, 1]],
    [Block.STONE, [15, 15, 15]],
    [Block.WATER, [4, 2, 1]],
    [Block.ICE, [3, 2, 1]],
    [Block.CHERRY_LEAVES, [2, 4, 2]],
    [Block.OAK_LEAVES, [3, 2, 3]],
    [Block.BIRCH_LEAVES, [3, 2, 3]],
    [Block.SPRUCE_LEAVES, [3, 2, 3]],
    [Block.PORTAL, [2, 4, 1]],
  ];

  for (const [blockId, rgb] of expected) {
    assert.deepEqual(getTranslucentLightTint(blockId), rgb);
    for (const ch of [0, 1, 2] as const) {
      const abs = getBlockLightChannelAbsorption(blockId, ch);
      assert.equal(abs, rgb[ch]);
      assert.ok(abs >= 1 && abs <= 15);
    }
  }
});

test('N9-1: chromatic filtering of TORCH, GLOWSTONE, SEA_LANTERN, and AMETHYST_CLUSTER through WATER, ICE, CHERRY_LEAVES, OAK_LEAVES, and PORTAL', () => {
  const runConduitFilter = (emitter: Block, filter: Block) => {
    const data = new Uint8Array(CHUNK_VOLUME);
    // Stone barrier wall at x=5 with a single 1x1 translucent filter aperture at (5, 60, 8)
    for (let y = 57; y <= 63; y++) {
      for (let z = 5; z <= 11; z++) {
        data[idx(5, y, z)] = Block.STONE;
      }
    }
    // Enclose tunnel at x=6 around y=60,z=8 so light at (6,60,8) arrives strictly through (5,60,8)
    for (let dy = -1; dy <= 1; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (dy !== 0 || dz !== 0) {
          data[idx(6, 60 + dy, 8 + dz)] = Block.STONE;
        }
      }
    }
    data[idx(4, 60, 8)] = emitter;
    data[idx(5, 60, 8)] = filter;

    const rgb = new Uint16Array(CHUNK_VOLUME);
    const light = computeChunkLighting(data, undefined, undefined, false, rgb);
    const filterIdx = idx(5, 60, 8);
    const exitIdx = idx(6, 60, 8);
    const filterRgb = unpackRgb(rgb[filterIdx]);
    const exitRgb = unpackRgb(rgb[exitIdx]);

    assert.equal(light[filterIdx] & 0xf, Math.max(...filterRgb));
    assert.equal(light[exitIdx] & 0xf, Math.max(...exitRgb));
    return { filterRgb, exitRgb };
  };

  // TORCH [14,9,4] -> WATER [4,2,1] => [10,7,3] -> [9,6,2]
  const torchWater = runConduitFilter(Block.TORCH, Block.WATER);
  assert.deepEqual(torchWater.filterRgb, [10, 7, 3]);
  assert.deepEqual(torchWater.exitRgb, [9, 6, 2]);

  // GLOWSTONE [15,13,6] -> ICE [3,2,1] => [12,11,5]
  const glowIce = runConduitFilter(Block.GLOWSTONE, Block.ICE);
  assert.deepEqual(glowIce.filterRgb, [12, 11, 5]);
  assert.deepEqual(glowIce.exitRgb, [11, 10, 4]);

  // GLOWSTONE [15,13,6] -> CHERRY_LEAVES [2,4,2] => [13,9,4] (green attenuated strongly, pink glow)
  const glowCherry = runConduitFilter(Block.GLOWSTONE, Block.CHERRY_LEAVES);
  assert.deepEqual(glowCherry.filterRgb, [13, 9, 4]);
  assert.deepEqual(glowCherry.exitRgb, [12, 8, 3]);

  // GLOWSTONE [15,13,6] -> OAK_LEAVES [3,2,3] => [12,11,3] (green channel preserved best)
  const glowOak = runConduitFilter(Block.GLOWSTONE, Block.OAK_LEAVES);
  assert.deepEqual(glowOak.filterRgb, [12, 11, 3]);
  assert.deepEqual(glowOak.exitRgb, [11, 10, 2]);

  // SEA_LANTERN [5,14,15] -> PORTAL [2,4,1] (PORTAL self-emits [10,4,11], filters green to 10 while blue stays 14)
  const lanternPortal = runConduitFilter(Block.SEA_LANTERN, Block.PORTAL);
  assert.deepEqual(lanternPortal.filterRgb, [10, 10, 14]);
  assert.deepEqual(lanternPortal.exitRgb, [9, 9, 13]);

  // AMETHYST_CLUSTER [9,5,10] -> WATER [4,2,1] => [5,3,9], -> CHERRY_LEAVES [2,4,2] => [7,1,8]
  const amethystWater = runConduitFilter(Block.AMETHYST_CLUSTER, Block.WATER);
  assert.deepEqual(amethystWater.filterRgb, [5, 3, 9]);
  const amethystCherry = runConduitFilter(Block.AMETHYST_CLUSTER, Block.CHERRY_LEAVES);
  assert.deepEqual(amethystCherry.filterRgb, [7, 1, 8]);
  assert.deepEqual(getBlockLightRGB(Block.AMETHYST_CLUSTER), [9, 5, 10]);
});

test('N9-1: computeLocalRelight matches computeChunkLighting byte-for-byte when placing, swapping, and removing translucent filter blocks', () => {
  const buildBaseChunk = (): Uint8Array => {
    const data = new Uint8Array(CHUNK_VOLUME);
    for (let x = 2; x <= 13; x++) {
      for (let z = 2; z <= 13; z++) {
        data[idx(x, 56, z)] = Block.STONE;
        data[idx(x, 65, z)] = Block.STONE;
      }
    }
    data[idx(6, 60, 8)] = Block.GLOWSTONE;
    data[idx(10, 60, 8)] = Block.SEA_LANTERN;
    data[idx(8, 59, 6)] = Block.AMETHYST_CLUSTER;
    data[idx(8, 61, 10)] = Block.TORCH;
    return data;
  };

  const verifyStep = (
    data: Uint8Array,
    light: Uint8Array,
    rgb: Uint16Array,
    x: number,
    y: number,
    z: number,
    newBlock: Block,
    hasSkyLight: boolean,
    label: string
  ) => {
    const prevBlock = data[idx(x, y, z)];
    data[idx(x, y, z)] = newBlock;
    const local = computeLocalRelight(data, light, rgb, {
      x,
      y,
      z,
      prevBlock,
      newBlock,
      hasSkyLight,
    });
    const fullRgb = new Uint16Array(CHUNK_VOLUME);
    const fullLight = computeChunkLighting(data, undefined, undefined, hasSkyLight, fullRgb);

    assert.equal(local.usedFullFallback, false, `${label}: expected fast local relight`);
    assert.ok(local.changedSectionsMask !== 0, `${label}: expected changedSectionsMask != 0`);
    assert.deepEqual(local.light, fullLight, `${label}: light parity mismatch`);
    assert.deepEqual(local.rgbLight, fullRgb, `${label}: rgbLight parity mismatch`);
    return { light: local.light, rgb: local.rgbLight! };
  };

  for (const hasSkyLight of [true, false]) {
    const data = buildBaseChunk();
    let rgb = new Uint16Array(CHUNK_VOLUME);
    let light = computeChunkLighting(data, undefined, undefined, hasSkyLight, rgb);

    const sequence: Block[] = [
      Block.WATER,
      Block.ICE,
      Block.CHERRY_LEAVES,
      Block.OAK_LEAVES,
      Block.PORTAL,
      Block.AIR,
    ];

    for (const nextBlock of sequence) {
      const res = verifyStep(
        data,
        light,
        rgb,
        8,
        60,
        8,
        nextBlock,
        hasSkyLight,
        `sky=${hasSkyLight} -> block=${nextBlock}`
      );
      light = res.light;
      rgb = res.rgb;
    }
  }
});

test('N9-1: TerrainShader patches cave skyBleed ambient attenuation and underground blkTint saturation boost cleanly', () => {
  const { terrainUniforms, tex } = createTestUniforms();

  for (const variant of ['terrain', 'cutout'] as const) {
    const mat = new THREE.MeshStandardMaterial();
    applyTerrainMaterialShader(mat, variant, terrainUniforms);
    assert.equal(mat.customProgramCacheKey(), `voxel_pbr_${variant}_v8`);

    const shader = createMockShader();
    mat.onBeforeCompile(shader as any, {} as any);
    assert.strictEqual(shader.uniforms.uSunDirection, terrainUniforms.uSunDirection);
    assert.equal(shader.fragmentShader.includes('#include <fog_fragment>'), false);

    const frag = shader.fragmentShader;
    assert.ok(frag.includes('float skyBleed = smoothstep(0.06, 0.72, skyAtten);'));
    assert.ok(frag.includes('vec3(0.56, 0.68, 0.90)'));
    assert.ok(frag.includes('float blkLum = dot(blkTint, vec3(0.299, 0.587, 0.114));'));
    assert.ok(frag.includes('mix(1.0, 1.18, 1.0 - skyBleed)'));

    const skyBleedDeclIdx = frag.indexOf('float skyBleed =');
    const blkTintBoostIdx = frag.indexOf('mix(1.0, 1.18, 1.0 - skyBleed)');
    assert.ok(skyBleedDeclIdx > 0 && blkTintBoostIdx > skyBleedDeclIdx, 'skyBleed must be declared before blkTint boost');

    assertBalancedShaderCode(`terrain-${variant}-vertex`, shader.vertexShader);
    assertBalancedShaderCode(`terrain-${variant}-fragment`, frag);
    mat.dispose();
  }

  tex.dispose();
});

test('N9-2: WaterShader preserves cache key & uniforms while injecting stratified absorption, capillary rolloff, shoreline meniscus foam, and pre-Fresnel caustics', () => {
  const { waterUniforms, tileUniforms, tex } = createTestUniforms();
  const mat = new THREE.MeshStandardMaterial();
  applyWaterMaterialShader(mat, waterUniforms, tileUniforms);

  assert.equal(mat.customProgramCacheKey(), 'voxel_water_v9');

  const shader = createMockShader();
  mat.onBeforeCompile(shader as any, {} as any);

  for (const [k, v] of Object.entries(waterUniforms)) {
    assert.strictEqual(shader.uniforms[k], v, `Water uniform ${k} must bind by reference`);
  }
  for (const [k, v] of Object.entries(tileUniforms)) {
    assert.strictEqual(shader.uniforms[k], v, `Water tile uniform ${k} must bind by reference`);
  }
  assert.equal(
    Object.keys(shader.uniforms).length,
    Object.keys(waterUniforms).length + Object.keys(tileUniforms).length,
    'WaterShader must not add unexpected extra uniforms'
  );

  assert.ok(shader.vertexShader.includes('vWaterDepth'));
  assert.ok(shader.vertexShader.includes('vCustomWorldPosition'));
  assert.equal(shader.fragmentShader.includes('#include <fog_fragment>'), false);

  const frag = shader.fragmentShader;
  for (const sym of ['midBand', 'deepBand', 'midWaterCol', 'depthWaterCol', 'beerTrans', 'sunlitBed', 'benthicMurk']) {
    assert.ok(frag.includes(sym), `Fragment shader missing Beer-Lambert symbol ${sym}`);
  }
  for (const sym of ['microAtten', 'distAtten', 'macroGrad', 'capGrad', 'waveNormal', 'uWaterShimmer']) {
    assert.ok(frag.includes(sym), `Fragment shader missing wave normal symbol ${sym}`);
  }
  for (const sym of ['shoreDepthMask', 'meniscusEdge', 'foamField', 'foamSparkle', 'shoreFoam', 'waterfallFoam', 'totalFoam']) {
    assert.ok(frag.includes(sym), `Fragment shader missing foam meniscus symbol ${sym}`);
  }
  assert.equal(frag.match(/float\s+waveCrest\b/g)?.length, 1, 'waveCrest must be declared exactly once');

  const causticApplyIdx = frag.indexOf('litWater += causticTint * caustics');
  const skyReflMixIdx = frag.indexOf('litWater = mix(litWater, skyRefl');
  assert.ok(causticApplyIdx > 0 && skyReflMixIdx > causticApplyIdx, 'Surface caustics must blend before Fresnel sky reflection');
  assert.ok(frag.includes('shallowCausticVis'));

  assertBalancedShaderCode('water-vertex', shader.vertexShader);
  assertBalancedShaderCode('water-fragment', frag);

  mat.dispose();
  tex.dispose();
});
