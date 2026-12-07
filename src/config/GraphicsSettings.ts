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
    shadowFrustum: 56,
    cloudQuality: 'fancy',
    bloomEnabled: true,
    bloomStrength: 0.14,
    bloomRadius: 0.36,
    bloomThreshold: 0.98,
    godRaysEnabled: true,
    renderDistance: 6,
    lodRadiusChunks: 20,
    waterShimmer: true,
    smoothLighting: true,
    pipelineEnabled: true,
    dynamicLightCount: 4,
    maxDpr: 1.25,
    exposure: 1.04,
    contrast: 1.01,
    saturation: 1.02,
    vignetteStrength: 0.014,
    ssaoStrength: 0.65,
    parallaxStrength: 0.55,
    sharpenStrength: 0.28,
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
    shadowFrustum: 64,
    cloudQuality: 'fancy',
    bloomEnabled: true,
    bloomStrength: 0.18,
    bloomRadius: 0.42,
    bloomThreshold: 0.96,
    godRaysEnabled: true,
    renderDistance: 7,
    lodRadiusChunks: 24,
    waterShimmer: true,
    smoothLighting: true,
    pipelineEnabled: true,
    dynamicLightCount: 4,
    maxDpr: 1.5,
    exposure: 1.05,
    contrast: 1.02,
    saturation: 1.03,
    vignetteStrength: 0.018,
    ssaoStrength: 0.80,
    parallaxStrength: 0.90,
    sharpenStrength: 0.36,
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
    shadowFrustum: 72,
    cloudQuality: 'fancy',
    bloomEnabled: true,
    bloomStrength: 0.21,
    bloomRadius: 0.46,
    bloomThreshold: 0.94,
    godRaysEnabled: true,
    renderDistance: 8,
    lodRadiusChunks: 26,
    waterShimmer: true,
    smoothLighting: true,
    pipelineEnabled: true,
    dynamicLightCount: 4,
    maxDpr: 2.0,
    exposure: 1.06,
    contrast: 1.03,
    saturation: 1.04,
    vignetteStrength: 0.022,
    ssaoStrength: 0.90,
    parallaxStrength: 1.15,
    sharpenStrength: 0.42,
    skyIblStrength: 1.15,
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

export class AdaptiveFpsGuardian {
  public static readonly MIN_SCALE = 0.65;
  public static readonly HIGH_TIER_MIN_SCALE = 0.75;
  public static readonly LOW_FPS_THRESHOLD = 45;
  public static readonly RECOVERY_FPS_THRESHOLD = 57;

  private active: boolean = true;
  private manualOverride: boolean = false;
  private minScale: number = AdaptiveFpsGuardian.MIN_SCALE;
  private baseScale: number = 1.0;
  private currentScale: number = 1.0;
  private smoothedFps: number = 60;
  private warmupRemainingSec: number = 2.5;
  private lowFpsDurationSec: number = 0;
  private highFpsDurationSec: number = 0;
  private cooldownRemainingSec: number = 0;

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
    this.smoothedFps = 60;
    this.warmupRemainingSec = 2.5;
    this.lowFpsDurationSec = 0;
    this.highFpsDurationSec = 0;
    this.cooldownRemainingSec = 0;
  }

  public notifySpawnOrTransition(warmupSec: number = 2.5) {
    this.warmupRemainingSec = Math.max(this.warmupRemainingSec, warmupSec);
    this.lowFpsDurationSec = 0;
    this.highFpsDurationSec = 0;
  }

  public setManualOverride(locked: boolean, scale?: number) {
    this.manualOverride = locked;
    if (scale !== undefined) {
      this.baseScale = Math.max(this.minScale, normalizeRenderScale(scale));
      this.currentScale = this.baseScale;
    }
    this.lowFpsDurationSec = 0;
    this.highFpsDurationSec = 0;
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

  /**
   * Feeds a frame delta (in seconds) and returns a new target render scale if adjustment is warranted.
   */
  public recordFrame(dtSeconds: number): number | null {
    if (!this.active || this.manualOverride) return null;
    if (!Number.isFinite(dtSeconds) || dtSeconds <= 0 || dtSeconds > 0.5) return null;

    if (this.warmupRemainingSec > 0) {
      this.warmupRemainingSec = Math.max(0, this.warmupRemainingSec - dtSeconds);
      return null;
    }

    if (this.cooldownRemainingSec > 0) {
      this.cooldownRemainingSec = Math.max(0, this.cooldownRemainingSec - dtSeconds);
    }

    const instFps = Math.min(240, 1 / dtSeconds);
    this.smoothedFps = this.smoothedFps * 0.9 + instFps * 0.1;

    if (this.smoothedFps < AdaptiveFpsGuardian.LOW_FPS_THRESHOLD) {
      this.lowFpsDurationSec += dtSeconds;
      this.highFpsDurationSec = 0;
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
        return this.currentScale;
      }
    } else if (
      this.smoothedFps >= AdaptiveFpsGuardian.RECOVERY_FPS_THRESHOLD &&
      this.currentScale < this.baseScale - 0.01
    ) {
      this.highFpsDurationSec += dtSeconds;
      this.lowFpsDurationSec = 0;
      if (this.highFpsDurationSec >= 8.0 && this.cooldownRemainingSec <= 0) {
        this.currentScale = Math.min(
          this.baseScale,
          Math.round((this.currentScale + 0.1) * 100) / 100
        );
        this.highFpsDurationSec = 0;
        this.cooldownRemainingSec = 4.0;
        return this.currentScale;
      }
    } else {
      this.lowFpsDurationSec = Math.max(0, this.lowFpsDurationSec - dtSeconds * 0.5);
      this.highFpsDurationSec = Math.max(0, this.highFpsDurationSec - dtSeconds * 0.5);
    }

    return null;
  }
}


