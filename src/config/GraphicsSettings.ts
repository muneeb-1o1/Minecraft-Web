export const RESOLUTION_PRESETS = {
  '1080p': { width: 1920, height: 1080 },
  '900p': { width: 1600, height: 900 },
  '720p': { width: 1280, height: 720 },
  '540p': { width: 960, height: 540 },
  '480p': { width: 854, height: 480 },
  '360p': { width: 640, height: 360 }
} as const;

export type ResolutionPreset = keyof typeof RESOLUTION_PRESETS | 'native';

export const MIN_RENDER_SCALE = 0.5;
export const MAX_RENDER_SCALE = 2;
export const MAX_RENDER_WIDTH = 1920;
export const MAX_RENDER_HEIGHT = 1080;

const MIN_RENDER_WIDTH = 320;
const MIN_RENDER_HEIGHT = 240;

export function normalizeRenderScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(MAX_RENDER_SCALE, Math.max(MIN_RENDER_SCALE, scale));
}

/**
 * Calculates the internal render buffer size without relying on browser APIs.
 * The output is always bounded to 1080p so display resolution and render-scale
 * choices cannot accidentally allocate a 4K (or larger) WebGL buffer.
 */
export function calculateRenderDimensions(
  preset: string,
  requestedScale: number,
  viewportWidth: number,
  viewportHeight: number,
  devicePixelRatio: number = 1,
  maxDpr: number = 1.5
): { width: number; height: number; scale: number; preset: ResolutionPreset } {
  const safeViewportWidth = Math.max(1, Math.round(viewportWidth));
  const safeViewportHeight = Math.max(1, Math.round(viewportHeight));
  const safeMaxDpr = Number.isFinite(maxDpr) ? Math.max(1, maxDpr) : 1.5;
  const safeDpr = Number.isFinite(devicePixelRatio)
    ? Math.min(safeMaxDpr, Math.max(1, devicePixelRatio))
    : 1;
  const scale = normalizeRenderScale(requestedScale);
  const normalizedPreset: ResolutionPreset = preset in RESOLUTION_PRESETS
    ? preset as keyof typeof RESOLUTION_PRESETS
    : 'native';

  const base = normalizedPreset === 'native'
    ? { width: safeViewportWidth * safeDpr, height: safeViewportHeight * safeDpr }
    : RESOLUTION_PRESETS[normalizedPreset];

  let width = Math.max(MIN_RENDER_WIDTH, Math.round(base.width * scale));
  let height = Math.max(MIN_RENDER_HEIGHT, Math.round(base.height * scale));
  const capScale = Math.min(1, MAX_RENDER_WIDTH / width, MAX_RENDER_HEIGHT / height);

  width = Math.round(width * capScale);
  height = Math.round(height * capScale);

  return { width, height, scale, preset: normalizedPreset };
}

export type GraphicsPreset = 'potato' | 'low' | 'medium' | 'high' | 'ultra' | 'cinematic';
export type LegacyGraphicsPreset = 'fast' | 'rtx-ultra' | 'rtx' | 'fancy' | 'retro';
export type AnyGraphicsPreset = GraphicsPreset | LegacyGraphicsPreset;

export type GraphicsVariant = 'photoreal' | 'vibrant' | 'vanilla-plus' | 'filmic';

export interface GraphicsVariantConfig {
  id: GraphicsVariant;
  label: string;
  description: string;
  saturation: number;
  contrast: number;
  warmth: number;
  shadowCoolness: number;
  exposureMult: number;
  bloomMult: number;
  godRaysMult: number;
  vignetteMult: number;
  ssaoMult: number;
  parallaxMult: number;
  sharpenMult: number;
  realisticClouds: boolean;
  preferVoxelClouds: boolean;
  mistMult: number;
  sssMult: number;
  auroraMult: number;
  waterClarity: number;
  waterShallowHex: number;
  waterDeepHex: number;
}

export const GRAPHICS_VARIANT_ORDER: readonly GraphicsVariant[] = [
  'photoreal',
  'vibrant',
  'vanilla-plus',
  'filmic'
];

export const GRAPHICS_VARIANT_CONFIGS: Record<GraphicsVariant, GraphicsVariantConfig> = {
  photoreal: {
    id: 'photoreal',
    label: 'Horizon Photoreal (PBR)',
    description: 'Physical sky IBL reflections, crystal shallow water, parallax relief & volumetric clouds.',
    saturation: 1.04,
    contrast: 1.02,
    warmth: 0.04,
    shadowCoolness: 0.16,
    exposureMult: 1.02,
    bloomMult: 0.92,
    godRaysMult: 1.0,
    vignetteMult: 0.90,
    ssaoMult: 1.0,
    parallaxMult: 1.0,
    sharpenMult: 1.0,
    realisticClouds: true,
    preferVoxelClouds: false,
    mistMult: 1.0,
    sssMult: 1.0,
    auroraMult: 1.0,
    waterClarity: 1.0,
    waterShallowHex: 0x38e2eb,
    waterDeepHex: 0x0a3b7a
  },
  vibrant: {
    id: 'vibrant',
    label: 'Vibrant Fantasy (BSL Glow)',
    description: 'Lush emerald foliage, tropical turquoise reefs, luminous ores & golden sunbeams.',
    saturation: 1.18,
    contrast: 1.05,
    warmth: 0.12,
    shadowCoolness: 0.12,
    exposureMult: 1.04,
    bloomMult: 1.28,
    godRaysMult: 1.22,
    vignetteMult: 0.85,
    ssaoMult: 0.92,
    parallaxMult: 1.05,
    sharpenMult: 0.90,
    realisticClouds: true,
    preferVoxelClouds: false,
    mistMult: 1.12,
    sssMult: 1.32,
    auroraMult: 1.25,
    waterClarity: 1.15,
    waterShallowHex: 0x3ef5e8,
    waterDeepHex: 0x0b4b9c
  },
  'vanilla-plus': {
    id: 'vanilla-plus',
    label: 'Crisp Vanilla+ (Classic)',
    description: 'Clean authentic voxel colors, classic 3D clouds, soft shadows & crystal water shimmer.',
    saturation: 1.02,
    contrast: 1.00,
    warmth: 0.00,
    shadowCoolness: 0.06,
    exposureMult: 1.00,
    bloomMult: 0.52,
    godRaysMult: 0.65,
    vignetteMult: 0.45,
    ssaoMult: 0.55,
    parallaxMult: 0.0,
    sharpenMult: 0.70,
    realisticClouds: false,
    preferVoxelClouds: true,
    mistMult: 0.65,
    sssMult: 0.55,
    auroraMult: 0.85,
    waterClarity: 0.72,
    waterShallowHex: 0x3b8ef0,
    waterDeepHex: 0x164499
  },
  filmic: {
    id: 'filmic',
    label: 'Filmic Cinema (Atmospheric)',
    description: 'High-contrast cinema grading, cool deep shadows, dense valley mist & dramatic shafts.',
    saturation: 0.92,
    contrast: 1.09,
    warmth: 0.06,
    shadowCoolness: 0.24,
    exposureMult: 1.01,
    bloomMult: 1.05,
    godRaysMult: 1.35,
    vignetteMult: 1.35,
    ssaoMult: 1.20,
    parallaxMult: 1.15,
    sharpenMult: 1.15,
    realisticClouds: true,
    preferVoxelClouds: false,
    mistMult: 1.35,
    sssMult: 0.95,
    auroraMult: 1.05,
    waterClarity: 0.95,
    waterShallowHex: 0x26b7c9,
    waterDeepHex: 0x07264f
  }
};

export function normalizeGraphicsVariant(variant?: string | null): GraphicsVariant {
  switch ((variant ?? '').trim().toLowerCase()) {
    case 'photoreal':
    case 'realistic':
    case 'ultra-realistic':
    case 'pbr':
      return 'photoreal';
    case 'vibrant':
    case 'bsl':
    case 'fantasy':
    case 'complementary':
      return 'vibrant';
    case 'vanilla-plus':
    case 'vanilla':
    case 'classic':
      return 'vanilla-plus';
    case 'filmic':
    case 'cinema':
    case 'noir':
    case 'moody':
      return 'filmic';
    default:
      return 'photoreal';
  }
}

export type CloudQualitySetting = 'fancy' | 'fast' | 'off';

export interface GraphicsPresetConfig {
  id: GraphicsPreset;
  label: string;
  shadowResolution: number;
  cutoutShadows: boolean;
  shadowFrustum: number;
  cloudQuality: CloudQualitySetting;
  bloomEnabled: boolean;
  bloomStrength: number;
  bloomRadius: number;
  bloomThreshold: number;
  godRaysEnabled: boolean;
  renderDistance: number;
  lodRadiusChunks: number;
  waterShimmer: boolean;
  smoothLighting: boolean;
  pipelineEnabled: boolean;
  dynamicLightCount: number;
  maxDpr: number;
  exposure: number;
  contrast: number;
  saturation: number;
  vignetteStrength: number;
  ssaoStrength: number;
  parallaxStrength: number;
  sharpenStrength: number;
  skyIblStrength: number;
  anisotropy: number;
  cloudSteps: number;
  ssrEnabled: boolean;
  ssrSteps: number;
  csmEnabled: boolean;
}

export const GRAPHICS_PRESET_ORDER: readonly GraphicsPreset[] = [
  'potato',
  'low',
  'medium',
  'high',
  'ultra',
  'cinematic'
];

const POTATO_CFG: GraphicsPresetConfig = {
  id: 'potato',
  label: 'Potato (Playability First)',
  shadowResolution: 0,
  cutoutShadows: false,
  shadowFrustum: 28,
  cloudQuality: 'off',
  bloomEnabled: false,
  bloomStrength: 0.0,
  bloomRadius: 0.0,
  bloomThreshold: 1.0,
  godRaysEnabled: false,
  renderDistance: 4,
  lodRadiusChunks: 0,
  waterShimmer: false,
  smoothLighting: false,
  pipelineEnabled: false,
  dynamicLightCount: 0,
  maxDpr: 1.0,
  exposure: 1.0,
  contrast: 1.0,
  saturation: 1.0,
  vignetteStrength: 0.0,
  ssaoStrength: 0.0,
  parallaxStrength: 0.0,
  sharpenStrength: 0.0,
  skyIblStrength: 0.0,
  anisotropy: 1,
  cloudSteps: 0,
  ssrEnabled: false,
  ssrSteps: 0,
  csmEnabled: false
};

const LOW_CFG: GraphicsPresetConfig = {
  id: 'low',
  label: 'Low (Entry Laptop / Mobile)',
  shadowResolution: 0,
  cutoutShadows: false,
  shadowFrustum: 32,
  cloudQuality: 'fast',
  bloomEnabled: false,
  bloomStrength: 0.0,
  bloomRadius: 0.0,
  bloomThreshold: 1.0,
  godRaysEnabled: false,
  renderDistance: 4,
  lodRadiusChunks: 10,
  waterShimmer: false,
  smoothLighting: true,
  pipelineEnabled: false,
  dynamicLightCount: 0,
  maxDpr: 1.0,
  exposure: 1.0,
  contrast: 1.0,
  saturation: 1.01,
  vignetteStrength: 0.0,
  ssaoStrength: 0.0,
  parallaxStrength: 0.0,
  sharpenStrength: 0.0,
  skyIblStrength: 0.15,
  anisotropy: 2,
  cloudSteps: 0,
  ssrEnabled: false,
  ssrSteps: 0,
  csmEnabled: false
};

export const GRAPHICS_PRESET_CONFIGS: Record<GraphicsPreset, GraphicsPresetConfig> & {
  fast: GraphicsPresetConfig;
} = {
  potato: POTATO_CFG,
  low: LOW_CFG,
  fast: LOW_CFG,
  medium: {
    id: 'medium',
    label: 'Medium (Recommended • 60 FPS)',
    shadowResolution: 1024,
    cutoutShadows: false,
    shadowFrustum: 38,
    cloudQuality: 'fast',
    bloomEnabled: false,
    bloomStrength: 0.10,
    bloomRadius: 0.28,
    bloomThreshold: 0.98,
    godRaysEnabled: false,
    renderDistance: 5,
    lodRadiusChunks: 16,
    waterShimmer: true,
    smoothLighting: true,
    pipelineEnabled: false,
    dynamicLightCount: 2,
    maxDpr: 1.0,
    exposure: 1.02,
    contrast: 1.00,
    saturation: 1.02,
    vignetteStrength: 0.008,
    ssaoStrength: 0.0,
    parallaxStrength: 0.0,
    sharpenStrength: 0.0,
    skyIblStrength: 0.55,
    anisotropy: 4,
    cloudSteps: 2,
    ssrEnabled: false,
    ssrSteps: 0,
    csmEnabled: false
  },
  high: {
    id: 'high',
    label: 'High (HDR + SSAO + God Rays)',
    shadowResolution: 2048,
    cutoutShadows: true,
    shadowFrustum: 44,
    cloudQuality: 'fancy',
    bloomEnabled: true,
    bloomStrength: 0.11,
    bloomRadius: 0.34,
    bloomThreshold: 0.98,
    godRaysEnabled: true,
    renderDistance: 6,
    lodRadiusChunks: 20,
    waterShimmer: true,
    smoothLighting: true,
    pipelineEnabled: true,
    dynamicLightCount: 4,
    maxDpr: 1.0,
    exposure: 1.03,
    contrast: 1.01,
    saturation: 1.02,
    vignetteStrength: 0.012,
    ssaoStrength: 0.58,
    parallaxStrength: 0.42,
    sharpenStrength: 0.22,
    skyIblStrength: 0.82,
    anisotropy: 4,
    cloudSteps: 6,
    ssrEnabled: true,
    ssrSteps: 6,
    csmEnabled: false
  },
  ultra: {
    id: 'ultra',
    label: 'Ultra (PBR Relief + Contact AO)',
    shadowResolution: 2048,
    cutoutShadows: true,
    shadowFrustum: 52,
    cloudQuality: 'fancy',
    bloomEnabled: true,
    bloomStrength: 0.14,
    bloomRadius: 0.38,
    bloomThreshold: 0.96,
    godRaysEnabled: true,
    renderDistance: 7,
    lodRadiusChunks: 24,
    waterShimmer: true,
    smoothLighting: true,
    pipelineEnabled: true,
    dynamicLightCount: 4,
    maxDpr: 1.25,
    exposure: 1.04,
    contrast: 1.02,
    saturation: 1.03,
    vignetteStrength: 0.016,
    ssaoStrength: 0.72,
    parallaxStrength: 0.68,
    sharpenStrength: 0.28,
    skyIblStrength: 1.0,
    anisotropy: 8,
    cloudSteps: 8,
    ssrEnabled: true,
    ssrSteps: 12,
    csmEnabled: true
  },
  cinematic: {
    id: 'cinematic',
    label: 'Cinematic (4K Shadows + 26-Chunk)',
    shadowResolution: 4096,
    cutoutShadows: true,
    shadowFrustum: 60,
    cloudQuality: 'fancy',
    bloomEnabled: true,
    bloomStrength: 0.16,
    bloomRadius: 0.42,
    bloomThreshold: 0.94,
    godRaysEnabled: true,
    renderDistance: 8,
    lodRadiusChunks: 26,
    waterShimmer: true,
    smoothLighting: true,
    pipelineEnabled: true,
    dynamicLightCount: 4,
    maxDpr: 1.5,
    exposure: 1.05,
    contrast: 1.03,
    saturation: 1.04,
    vignetteStrength: 0.020,
    ssaoStrength: 0.82,
    parallaxStrength: 0.85,
    sharpenStrength: 0.34,
    skyIblStrength: 1.12,
    anisotropy: 8,
    cloudSteps: 10,
    ssrEnabled: true,
    ssrSteps: 16,
    csmEnabled: true
  }
};

export function normalizeGraphicsPreset(preset: string): GraphicsPreset {
  switch (preset) {
    case 'potato':
    case 'retro':
      return 'potato';
    case 'low':
    case 'fast':
      return 'low';
    case 'medium':
    case 'fancy':
      return 'medium';
    case 'high':
    case 'rtx':
      return 'high';
    case 'ultra':
    case 'rtx-ultra':
      return 'ultra';
    case 'cinematic':
      return 'cinematic';
    default:
      return 'medium';
  }
}

export interface HardwareDetectionHints {
  rendererStr?: string;
  maxTextureSize?: number;
  hardwareConcurrency?: number;
  deviceMemory?: number;
  isMobile?: boolean;
}

export function detectRecommendedPreset(hints?: HardwareDetectionHints): GraphicsPreset {
  const nav = typeof navigator !== 'undefined' ? (navigator as any) : undefined;
  const renderer = (hints?.rendererStr ?? '').toLowerCase();
  const maxTex = hints?.maxTextureSize ?? 8192;
  const cores =
    hints?.hardwareConcurrency ?? (typeof nav?.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : 4);
  const mem = hints?.deviceMemory ?? (typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : 8);
  const isMobile = hints?.isMobile ?? false;

  if (
    renderer.includes('swiftshader') ||
    renderer.includes('llvmpipe') ||
    renderer.includes('software') ||
    renderer.includes('microsoft basic') ||
    maxTex < 4096 ||
    cores <= 2
  ) {
    return 'potato';
  }

  if (isMobile || mem <= 4 || cores <= 4) {
    return 'low';
  }

  const hasDiscreteGpu =
    renderer.includes('rtx') ||
    renderer.includes('geforce') ||
    renderer.includes('radeon') ||
    renderer.includes('rx ') ||
    renderer.includes('apple m');

  if (hasDiscreteGpu && cores >= 8 && maxTex >= 8192) {
    return 'high';
  }

  return 'medium';
}

export interface AdaptiveQualityState {
  tier: 0 | 1 | 2;
  ssrStepsScale: number;
  cloudStepsScale: number;
  shadowResScale: number;
  cutoutShadowsAllowed: boolean;
  halfResAtmosphere: boolean;
  renderScale: number;
}

export interface AdaptiveFrameTimeStats {
  sampleCount: number;
  avgFrameMs: number;
  p95FrameMs: number;
  maxFrameMs: number;
}

export interface AdaptiveFrameResult {
  renderScale: number | null;
  qualityChanged: boolean;
  state: AdaptiveQualityState;
}

function sortFloat32Prefix(arr: Float32Array, length: number): void {
  for (let i = 1; i < length; i++) {
    const key = arr[i];
    let j = i - 1;
    while (j >= 0 && arr[j] > key) {
      arr[j + 1] = arr[j];
      j--;
    }
    arr[j + 1] = key;
  }
}

export class AdaptiveFpsGuardian {
  public static readonly MIN_SCALE = 0.65;
  public static readonly HIGH_TIER_MIN_SCALE = 0.75;
  public static readonly LOW_FPS_THRESHOLD = 45;
  public static readonly RECOVERY_FPS_THRESHOLD = 57;
  public static readonly P95_SPIKE_THRESHOLD_MS = 26;
  private static readonly FRAME_HISTORY_CAPACITY = 120;
  private static readonly EARLY_OBSERVATION_SEC = 2.0;

  private active: boolean = true;
  private manualOverride: boolean = false;
  private minScale: number = AdaptiveFpsGuardian.MIN_SCALE;
  private baseScale: number = 1.0;
  private currentScale: number = 1.0;
  private targetFps: number = 0;
  private smoothedFps: number = 60;
  private warmupRemainingSec: number = 2.5;
  private observationElapsedSec: number = 0;
  private lowFpsDurationSec: number = 0;
  private highFpsDurationSec: number = 0;
  private cooldownRemainingSec: number = 0;

  private qualityTier: 0 | 1 | 2 = 0;
  private tierLowFpsDurationSec: number = 0;
  private tierHighFpsDurationSec: number = 0;
  private tierSpikeDurationSec: number = 0;
  private tierCooldownRemainingSec: number = 0;
  private p95EvalCooldownSec: number = 0;

  private readonly frameMsRing: Float32Array = new Float32Array(
    AdaptiveFpsGuardian.FRAME_HISTORY_CAPACITY
  );
  private readonly sortedScratch: Float32Array = new Float32Array(
    AdaptiveFpsGuardian.FRAME_HISTORY_CAPACITY
  );
  private frameRingCursor: number = 0;
  private frameSampleCount: number = 0;
  private statsDirty: boolean = false;
  private cachedAvgFrameMs: number = 0;
  private cachedP95FrameMs: number = 0;
  private cachedMaxFrameMs: number = 0;

  private currentStateSnapshot: AdaptiveQualityState = this.buildQualityState(0, 1.0);
  private noChangeResult: AdaptiveFrameResult = {
    renderScale: null,
    qualityChanged: false,
    state: this.currentStateSnapshot
  };

  private buildQualityState(tier: 0 | 1 | 2, renderScale: number): AdaptiveQualityState {
    if (tier === 0) {
      return {
        tier: 0,
        ssrStepsScale: 1.0,
        cloudStepsScale: 1.0,
        shadowResScale: 1.0,
        cutoutShadowsAllowed: true,
        halfResAtmosphere: false,
        renderScale
      };
    }
    if (tier === 1) {
      return {
        tier: 1,
        ssrStepsScale: 0.5,
        cloudStepsScale: 0.5,
        shadowResScale: 1.0,
        cutoutShadowsAllowed: true,
        halfResAtmosphere: true,
        renderScale
      };
    }
    return {
      tier: 2,
      ssrStepsScale: 0,
      cloudStepsScale: 0.5,
      shadowResScale: 0.5,
      cutoutShadowsAllowed: false,
      halfResAtmosphere: true,
      renderScale
    };
  }

  private refreshStateSnapshot(): void {
    this.currentStateSnapshot = this.buildQualityState(this.qualityTier, this.currentScale);
    this.noChangeResult = {
      renderScale: null,
      qualityChanged: false,
      state: this.currentStateSnapshot
    };
  }

  private getEffectiveLowFpsThreshold(): number {
    if (this.targetFps > 0 && this.targetFps < 60) {
      return this.targetFps * 0.75;
    }
    return AdaptiveFpsGuardian.LOW_FPS_THRESHOLD;
  }

  private getEffectiveRecoveryFpsThreshold(): number {
    if (this.targetFps > 0 && this.targetFps < 60) {
      return this.targetFps * 0.95;
    }
    return AdaptiveFpsGuardian.RECOVERY_FPS_THRESHOLD;
  }

  private getEffectiveP95SpikeThresholdMs(): number {
    if (this.targetFps > 0 && this.targetFps < 60) {
      return Math.round((1000 / this.targetFps) * 1.56);
    }
    return AdaptiveFpsGuardian.P95_SPIKE_THRESHOLD_MS;
  }

  private recomputeFrameStatsIfDirty(): void {
    if (!this.statsDirty) return;
    this.statsDirty = false;
    const count = this.frameSampleCount;
    if (count === 0) {
      this.cachedAvgFrameMs = 0;
      this.cachedP95FrameMs = 0;
      this.cachedMaxFrameMs = 0;
      return;
    }

    let sum = 0;
    let maxMs = 0;
    for (let i = 0; i < count; i++) {
      const ms = this.frameMsRing[i];
      this.sortedScratch[i] = ms;
      sum += ms;
      if (ms > maxMs) maxMs = ms;
    }
    sortFloat32Prefix(this.sortedScratch, count);
    const p95Idx = Math.max(0, Math.min(count - 1, Math.floor(count * 0.95)));
    this.cachedAvgFrameMs = Math.round((sum / count) * 100) / 100;
    this.cachedP95FrameMs = Math.round(this.sortedScratch[p95Idx] * 100) / 100;
    this.cachedMaxFrameMs = Math.round(maxMs * 100) / 100;
  }

  public configure(preset: GraphicsPreset, baseScale: number, preserveManualOverride: boolean = false) {
    this.active = preset !== 'cinematic';
    this.minScale =
      preset === 'high' || preset === 'ultra'
        ? AdaptiveFpsGuardian.HIGH_TIER_MIN_SCALE
        : AdaptiveFpsGuardian.MIN_SCALE;
    this.baseScale = Math.max(this.minScale, normalizeRenderScale(baseScale));
    if (!preserveManualOverride) {
      this.manualOverride = false;
    }
    this.currentScale = this.baseScale;
    this.smoothedFps = this.targetFps > 0 && this.targetFps < 60 ? this.targetFps : 60;
    this.warmupRemainingSec = 2.5;
    this.observationElapsedSec = 0;
    this.lowFpsDurationSec = 0;
    this.highFpsDurationSec = 0;
    this.cooldownRemainingSec = 0;
    this.qualityTier = 0;
    this.tierLowFpsDurationSec = 0;
    this.tierHighFpsDurationSec = 0;
    this.tierSpikeDurationSec = 0;
    this.tierCooldownRemainingSec = 0;
    this.p95EvalCooldownSec = 0;
    this.frameRingCursor = 0;
    this.frameSampleCount = 0;
    this.statsDirty = false;
    this.cachedAvgFrameMs = 0;
    this.cachedP95FrameMs = 0;
    this.cachedMaxFrameMs = 0;
    this.refreshStateSnapshot();
  }

  public setTargetFps(fps: number): void {
    const normalized = Number.isFinite(fps) && fps > 0 ? Math.round(fps) : 0;
    if (this.targetFps === normalized) return;
    this.targetFps = normalized;
    if (normalized > 0 && normalized < 60) {
      this.smoothedFps = Math.min(this.smoothedFps, normalized);
    }
    this.lowFpsDurationSec = 0;
    this.highFpsDurationSec = 0;
    this.tierLowFpsDurationSec = 0;
    this.tierHighFpsDurationSec = 0;
    this.tierSpikeDurationSec = 0;
  }

  public notifySpawnOrTransition(warmupSec: number = 2.5) {
    this.warmupRemainingSec = Math.max(this.warmupRemainingSec, warmupSec);
    this.observationElapsedSec = 0;
    this.lowFpsDurationSec = 0;
    this.highFpsDurationSec = 0;
    this.tierLowFpsDurationSec = 0;
    this.tierHighFpsDurationSec = 0;
    this.tierSpikeDurationSec = 0;
    this.frameRingCursor = 0;
    this.frameSampleCount = 0;
    this.statsDirty = false;
    this.cachedAvgFrameMs = 0;
    this.cachedP95FrameMs = 0;
    this.cachedMaxFrameMs = 0;
  }

  public setManualOverride(locked: boolean, scale?: number) {
    this.manualOverride = locked;
    if (scale !== undefined) {
      this.baseScale = Math.max(this.minScale, normalizeRenderScale(scale));
      this.currentScale = this.baseScale;
    }
    this.qualityTier = 0;
    this.lowFpsDurationSec = 0;
    this.highFpsDurationSec = 0;
    this.tierLowFpsDurationSec = 0;
    this.tierHighFpsDurationSec = 0;
    this.tierSpikeDurationSec = 0;
    this.refreshStateSnapshot();
  }

  public getCurrentScale(): number {
    return this.currentScale;
  }

  public getMinScale(): number {
    return this.minScale;
  }

  public getSmoothedFps(): number {
    return this.smoothedFps;
  }

  public isActive(): boolean {
    return this.active && !this.manualOverride;
  }

  public getFrameTimeStats(): AdaptiveFrameTimeStats {
    this.recomputeFrameStatsIfDirty();
    return {
      sampleCount: this.frameSampleCount,
      avgFrameMs: this.cachedAvgFrameMs,
      p95FrameMs: this.cachedP95FrameMs,
      maxFrameMs: this.cachedMaxFrameMs
    };
  }

  public getQualityState(): AdaptiveQualityState {
    return { ...this.currentStateSnapshot };
  }

  /**
   * Feeds a frame delta (in seconds), updates rolling frame-time percentiles, and returns
   * multi-axis shader/render-scale adjustments without per-frame heap allocations in steady state.
   */
  public recordAdaptiveFrame(dtSeconds: number): AdaptiveFrameResult {
    if (!Number.isFinite(dtSeconds) || dtSeconds <= 0 || dtSeconds > 0.5) {
      return this.noChangeResult;
    }

    // Always capture rolling frame-time samples (including during initial startup/vista window)
    this.frameMsRing[this.frameRingCursor] = dtSeconds * 1000;
    this.frameRingCursor = (this.frameRingCursor + 1) % AdaptiveFpsGuardian.FRAME_HISTORY_CAPACITY;
    if (this.frameSampleCount < AdaptiveFpsGuardian.FRAME_HISTORY_CAPACITY) {
      this.frameSampleCount++;
    }
    this.statsDirty = true;
    this.observationElapsedSec += dtSeconds;

    if (!this.active || this.manualOverride) {
      return this.noChangeResult;
    }

    if (this.tierCooldownRemainingSec > 0) {
      this.tierCooldownRemainingSec = Math.max(0, this.tierCooldownRemainingSec - dtSeconds);
    }
    if (this.p95EvalCooldownSec > 0) {
      this.p95EvalCooldownSec = Math.max(0, this.p95EvalCooldownSec - dtSeconds);
    }

    const p95ThresholdMs = this.getEffectiveP95SpikeThresholdMs();
    let tierChanged = false;
    let newRenderScale: number | null = null;

    if (this.warmupRemainingSec > 0) {
      this.warmupRemainingSec = Math.max(0, this.warmupRemainingSec - dtSeconds);
      if (
        this.qualityTier === 0 &&
        this.observationElapsedSec >= AdaptiveFpsGuardian.EARLY_OBSERVATION_SEC &&
        this.frameSampleCount >= 10 &&
        this.p95EvalCooldownSec <= 0
      ) {
        this.p95EvalCooldownSec = 0.2;
        this.recomputeFrameStatsIfDirty();
        if (this.cachedP95FrameMs > p95ThresholdMs) {
          this.qualityTier = 1;
          this.tierCooldownRemainingSec = 1.8;
          this.tierLowFpsDurationSec = 0;
          this.tierHighFpsDurationSec = 0;
          this.tierSpikeDurationSec = 0;
          tierChanged = true;
        }
      }
      if (tierChanged) {
        this.refreshStateSnapshot();
        return {
          renderScale: null,
          qualityChanged: true,
          state: this.currentStateSnapshot
        };
      }
      return this.noChangeResult;
    }

    if (this.cooldownRemainingSec > 0) {
      this.cooldownRemainingSec = Math.max(0, this.cooldownRemainingSec - dtSeconds);
    }

    const maxReasonableFps = this.targetFps > 0 && this.targetFps < 60 ? this.targetFps * 2 : 240;
    const instFps = Math.min(maxReasonableFps, 1 / dtSeconds);
    this.smoothedFps = this.smoothedFps * 0.9 + instFps * 0.1;

    const lowFpsThreshold = this.getEffectiveLowFpsThreshold();
    const recoveryFpsThreshold = this.getEffectiveRecoveryFpsThreshold();

    // Evaluate p95 periodically (every ~0.2s) to detect frame-time spikes with zero GC overhead
    if (this.p95EvalCooldownSec <= 0 && this.frameSampleCount >= 10) {
      this.p95EvalCooldownSec = 0.2;
      this.recomputeFrameStatsIfDirty();
    }
    const hasP95Spike =
      this.observationElapsedSec >= AdaptiveFpsGuardian.EARLY_OBSERVATION_SEC &&
      this.frameSampleCount >= 10 &&
      this.cachedP95FrameMs > p95ThresholdMs;

    if (hasP95Spike) {
      this.tierSpikeDurationSec += dtSeconds;
    } else {
      this.tierSpikeDurationSec = Math.max(0, this.tierSpikeDurationSec - dtSeconds * 0.5);
    }

    if (this.smoothedFps < lowFpsThreshold) {
      this.lowFpsDurationSec += dtSeconds;
      this.highFpsDurationSec = 0;
      this.tierLowFpsDurationSec += dtSeconds;
      this.tierHighFpsDurationSec = 0;

      if (this.qualityTier === 0 && this.tierCooldownRemainingSec <= 0) {
        if (hasP95Spike || this.tierLowFpsDurationSec >= 1.2) {
          this.qualityTier = 1;
          this.tierCooldownRemainingSec = 1.8;
          this.tierLowFpsDurationSec = 0;
          this.tierSpikeDurationSec = 0;
          tierChanged = true;
        }
      } else if (this.qualityTier === 1 && this.tierCooldownRemainingSec <= 0) {
        if (this.tierLowFpsDurationSec >= 1.5 || this.tierSpikeDurationSec >= 2.2) {
          this.qualityTier = 2;
          this.tierCooldownRemainingSec = 2.0;
          this.tierLowFpsDurationSec = 0;
          this.tierSpikeDurationSec = 0;
          tierChanged = true;
        }
      }

      if (
        this.lowFpsDurationSec >= 2.2 &&
        this.cooldownRemainingSec <= 0 &&
        this.currentScale > this.minScale + 0.01
      ) {
        this.currentScale = Math.max(
          this.minScale,
          Math.round((this.currentScale - 0.12) * 100) / 100
        );
        this.lowFpsDurationSec = 0;
        this.cooldownRemainingSec = 3.5;
        newRenderScale = this.currentScale;
      }
    } else if (this.smoothedFps >= recoveryFpsThreshold) {
      this.lowFpsDurationSec = 0;
      this.tierLowFpsDurationSec = 0;

      if (this.currentScale < this.baseScale - 0.01) {
        this.highFpsDurationSec += dtSeconds;
        if (this.highFpsDurationSec >= 8.0 && this.cooldownRemainingSec <= 0) {
          this.currentScale = Math.min(
            this.baseScale,
            Math.round((this.currentScale + 0.1) * 100) / 100
          );
          this.highFpsDurationSec = 0;
          this.cooldownRemainingSec = 4.0;
          newRenderScale = this.currentScale;
        }
      }

      if (this.qualityTier > 0) {
        if (this.cachedP95FrameMs <= p95ThresholdMs) {
          this.tierHighFpsDurationSec += dtSeconds;
          if (this.tierHighFpsDurationSec >= 2.5 && this.tierCooldownRemainingSec <= 0) {
            this.qualityTier = (this.qualityTier - 1) as 0 | 1;
            this.tierHighFpsDurationSec = 0;
            this.tierCooldownRemainingSec = 2.5;
            tierChanged = true;
          }
        } else {
          this.tierHighFpsDurationSec = Math.max(0, this.tierHighFpsDurationSec - dtSeconds * 0.5);
        }
      }
    } else {
      this.lowFpsDurationSec = Math.max(0, this.lowFpsDurationSec - dtSeconds * 0.5);
      this.highFpsDurationSec = Math.max(0, this.highFpsDurationSec - dtSeconds * 0.5);
      this.tierLowFpsDurationSec = Math.max(0, this.tierLowFpsDurationSec - dtSeconds * 0.5);
      this.tierHighFpsDurationSec = Math.max(0, this.tierHighFpsDurationSec - dtSeconds * 0.5);

      // Even if EMA FPS sits in [45, 57), sustained p95 frame-time spikes can step shader tiers down
      if (this.qualityTier === 0 && hasP95Spike && this.tierCooldownRemainingSec <= 0) {
        this.qualityTier = 1;
        this.tierCooldownRemainingSec = 1.8;
        this.tierSpikeDurationSec = 0;
        tierChanged = true;
      } else if (
        this.qualityTier === 1 &&
        this.tierSpikeDurationSec >= 2.5 &&
        this.tierCooldownRemainingSec <= 0
      ) {
        this.qualityTier = 2;
        this.tierCooldownRemainingSec = 2.0;
        this.tierSpikeDurationSec = 0;
        tierChanged = true;
      }
    }

    if (tierChanged || newRenderScale !== null) {
      this.refreshStateSnapshot();
      return {
        renderScale: newRenderScale,
        qualityChanged: tierChanged,
        state: this.currentStateSnapshot
      };
    }

    return this.noChangeResult;
  }

  /**
   * Feeds a frame delta (in seconds) and returns a new target render scale if adjustment is warranted.
   */
  public recordFrame(dtSeconds: number): number | null {
    return this.recordAdaptiveFrame(dtSeconds).renderScale;
  }
}


