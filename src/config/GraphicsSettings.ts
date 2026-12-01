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
    bloomStrength: 0.18,
    bloomRadius: 0.38,
    bloomThreshold: 0.91,
    godRaysEnabled: true,
    renderDistance: 8,
    waterShimmer: true,
    smoothLighting: true,
    pipelineEnabled: true,
    maxDpr: 1.5,
    exposure: 1.05,
    contrast: 1.02,
    saturation: 1.05,
    vignetteStrength: 0.020
  },
  high: {
    id: 'high',
    label: 'Cinematic (HDR)',
    shadowResolution: 2048,
    cutoutShadows: false,
    shadowFrustum: 56,
    cloudQuality: 'fancy',
    bloomEnabled: true,
    bloomStrength: 0.14,
    bloomRadius: 0.32,
    bloomThreshold: 0.92,
    godRaysEnabled: true,
    renderDistance: 6,
    waterShimmer: true,
    smoothLighting: true,
    pipelineEnabled: true,
    maxDpr: 1.25,
    exposure: 1.02,
    contrast: 1.00,
    saturation: 1.03,
    vignetteStrength: 0.015
  },
  medium: {
    id: 'medium',
    label: 'Balanced (Recommended)',
    shadowResolution: 1024,
    cutoutShadows: false,
    shadowFrustum: 38,
    cloudQuality: 'fancy',
    bloomEnabled: false,
    bloomStrength: 0.10,
    bloomRadius: 0.28,
    bloomThreshold: 0.94,
    godRaysEnabled: false,
    renderDistance: 5,
    waterShimmer: true,
    smoothLighting: true,
    pipelineEnabled: false,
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

