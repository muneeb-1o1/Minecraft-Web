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

export type GraphicsPreset = 'ultra' | 'high' | 'medium' | 'fast';
export type LegacyGraphicsPreset = 'rtx-ultra' | 'rtx' | 'fancy' | 'retro';
export type AnyGraphicsPreset = GraphicsPreset | LegacyGraphicsPreset;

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
  waterShimmer: boolean;
  smoothLighting: boolean;
  pipelineEnabled: boolean;
  dynamicLightCount: number;
  maxDpr: number;
  exposure: number;
  contrast: number;
  saturation: number;
  vignetteStrength: number;
}

export const GRAPHICS_PRESET_CONFIGS: Record<GraphicsPreset, GraphicsPresetConfig> = {
  ultra: {
    id: 'ultra',
    label: 'Cinematic Ultra',
    shadowResolution: 2048,
    cutoutShadows: true,
    shadowFrustum: 64,
    cloudQuality: 'fancy',
    bloomEnabled: true,
    bloomStrength: 0.20,
    bloomRadius: 0.40,
    bloomThreshold: 0.90,
    godRaysEnabled: true,
    renderDistance: 8,
    waterShimmer: true,
    smoothLighting: true,
    pipelineEnabled: true,
    dynamicLightCount: 4,
    maxDpr: 1.5,
    exposure: 1.06,
    contrast: 1.03,
    saturation: 1.06,
    vignetteStrength: 0.022
  },
  high: {
    id: 'high',
    label: 'Cinematic (HDR)',
    shadowResolution: 2048,
    cutoutShadows: false,
    shadowFrustum: 56,
    cloudQuality: 'fancy',
    bloomEnabled: true,
    bloomStrength: 0.15,
    bloomRadius: 0.34,
    bloomThreshold: 0.91,
    godRaysEnabled: true,
    renderDistance: 6,
    waterShimmer: true,
    smoothLighting: true,
    pipelineEnabled: true,
    dynamicLightCount: 4,
    maxDpr: 1.25,
    exposure: 1.03,
    contrast: 1.01,
    saturation: 1.04,
    vignetteStrength: 0.016
  },
  medium: {
    id: 'medium',
    label: 'Balanced (Recommended)',
    shadowResolution: 1024,
    cutoutShadows: false,
    shadowFrustum: 38,
    cloudQuality: 'fast',
    bloomEnabled: false,
    bloomStrength: 0.10,
    bloomRadius: 0.28,
    bloomThreshold: 0.94,
    godRaysEnabled: false,
    renderDistance: 5,
    waterShimmer: true,
    smoothLighting: true,
    pipelineEnabled: false,
    dynamicLightCount: 2,
    maxDpr: 1.0,
    exposure: 1.00,
    contrast: 1.00,
    saturation: 1.02,
    vignetteStrength: 0.010
  },
  fast: {
    id: 'fast',
    label: 'Performance (60+ FPS)',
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
    waterShimmer: false,
    smoothLighting: true,
    pipelineEnabled: false,
    dynamicLightCount: 0,
    maxDpr: 1.0,
    exposure: 1.00,
    contrast: 1.00,
    saturation: 1.00,
    vignetteStrength: 0.0
  }
};

export function normalizeGraphicsPreset(preset: string): GraphicsPreset {
  switch (preset) {
    case 'ultra':
    case 'rtx-ultra':
      return 'ultra';
    case 'high':
    case 'rtx':
      return 'high';
    case 'medium':
    case 'fancy':
      return 'medium';
    case 'fast':
    case 'retro':
      return 'fast';
    default:
      return 'medium';
  }
}

export class AdaptiveFpsGuardian {
  public static readonly MIN_SCALE = 0.65;
  public static readonly LOW_FPS_THRESHOLD = 45;
  public static readonly RECOVERY_FPS_THRESHOLD = 57;

  private active: boolean = true;
  private manualOverride: boolean = false;
  private baseScale: number = 1.0;
  private currentScale: number = 1.0;
  private smoothedFps: number = 60;
  private warmupRemainingSec: number = 2.5;
  private lowFpsDurationSec: number = 0;
  private highFpsDurationSec: number = 0;
  private cooldownRemainingSec: number = 0;

  public configure(preset: GraphicsPreset, baseScale: number, preserveManualOverride: boolean = false) {
    this.active = preset === 'medium' || preset === 'fast';
    this.baseScale = Math.max(AdaptiveFpsGuardian.MIN_SCALE, normalizeRenderScale(baseScale));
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
      this.baseScale = Math.max(AdaptiveFpsGuardian.MIN_SCALE, normalizeRenderScale(scale));
      this.currentScale = this.baseScale;
    }
    this.lowFpsDurationSec = 0;
    this.highFpsDurationSec = 0;
  }

  public getCurrentScale(): number {
    return this.currentScale;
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
        this.currentScale > AdaptiveFpsGuardian.MIN_SCALE + 0.01
      ) {
        this.currentScale = Math.max(
          AdaptiveFpsGuardian.MIN_SCALE,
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


