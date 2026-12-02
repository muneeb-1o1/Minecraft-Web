import { Player } from '../player/Player';
import { World } from '../world/World';
import { SoundManager } from '../audio/SoundManager';
import { DayNightCycle, CloudQuality } from '../gameplay/DayNightCycle';
import { DebugScreen } from './DebugScreen';
import { WeatherSystem } from '../gameplay/WeatherSystem';
import {
  AnyGraphicsPreset,
  GraphicsPreset,
  GraphicsVariant,
  GRAPHICS_PRESET_CONFIGS,
  GRAPHICS_VARIANT_CONFIGS,
  GRAPHICS_VARIANT_ORDER,
  normalizeGraphicsPreset,
  normalizeGraphicsVariant
} from '../config/GraphicsSettings';

export interface GameSettingsCallback {
  applyResolution: (preset: string, scale: number) => { width: number; height: number };
  onManualResolutionChange?: (scale: number) => void;
  setGraphicsPreset: (preset: AnyGraphicsPreset) => void;
  setGraphicsVariant?: (variant: GraphicsVariant) => void;
  setExposure: (val: number) => void;
  setToneMapping: (mode: 'aces' | 'reinhard' | 'off') => void;
  setTargetFps: (fps: number) => void;
  toggleFullscreen: () => void;
  toggleOrientation?: () => void;
  setTouchHaptics?: (enabled: boolean) => void;
  toggleGodRays: () => boolean;
  toggleBloom: () => boolean;
  setFogEnabled?: (enabled: boolean) => void;
  setAutoStep?: (enabled: boolean) => void;
}

export type TouchControlMode = 'auto' | 'on' | 'off';

export interface PersistedSettingsState {
  resolution?: string;
  renderScale?: number;
  fov?: number;
  renderDistance?: number;
  targetFps?: number;
  graphicsPreset?: AnyGraphicsPreset;
  graphicsVariant?: GraphicsVariant | string;
  shadowRes?: number;
  toneMapping?: 'aces' | 'reinhard' | 'off';
  exposurePercent?: number;
  godRaysEnabled?: boolean;
  bloomEnabled?: boolean;
  smoothLighting?: boolean;
  waterShimmer?: boolean;
  fogEnabled?: boolean;
  showFps?: boolean;
  cloudQuality?: CloudQuality;
  dayLengthMinutes?: number;
  fastNights?: boolean;
  masterVolume?: number;
  musicVolume?: number;
  sfxVolume?: number;
  weatherVolume?: number;
  autoStep?: boolean;
  touchMode?: TouchControlMode;
  touchControlsEnabled?: boolean;
  touchSensitivityPercent?: number;
  touchInvertPitch?: boolean;
  touchTapMode?: 'place' | 'mine';
  touchPinchZoom?: boolean;
  touchHaptics?: boolean;
}

const PRESET_ORDER: GraphicsPreset[] = ['potato', 'low', 'medium', 'high', 'ultra', 'cinematic'];
const PRESET_DISPLAY_NAMES: Record<GraphicsPreset, string> = {
  potato: 'Potato (Playability First)',
  low: 'Low (Entry Laptop / Mobile)',
  medium: 'Medium (Recommended)',
  high: 'High (HDR + God Rays)',
  ultra: 'Ultra (Dedicated GPU)',
  cinematic: 'Cinematic (26-Chunk Horizon)'
};

const PRESET_DESCRIPTIONS: Record<GraphicsPreset, string> = {
  potato: 'Ultra-light vanilla pass for integrated GPUs & older Chromebooks.',
  low: 'Lightweight shadows-free pass with 10-chunk distant terrain horizon.',
  medium: 'Crisp shadows, single-pass ACES, and 16-chunk Horizon LOD vistas (60 FPS target).',
  high: 'HDR bloom, volumetric clouds, god rays, and 20-chunk distant peaks.',
  ultra: 'Full PBR normal/roughness maps, leaf shadows, and 24-chunk horizon terrain.',
  cinematic: '4096px shadows, cinematic grading, and full 26-chunk continuous mountain horizons.'
};

export class OptionsManager {
  public player: Player;
  public world: World;
  public sounds: SoundManager;
  public dayNight: DayNightCycle;
  public debugScreen: DebugScreen;
  public gameCallbacks?: GameSettingsCallback;
  public weatherSystem?: WeatherSystem;
  public onSettingsChanged?: () => void;
  public onToggleOrientation?: () => void;
  public onToggleHaptics?: (enabled: boolean) => void;

  // DOM Elements
  private resolutionSelect: HTMLSelectElement | null;
  private activeResBadge: HTMLElement | null;
  private renderScaleSlider: HTMLInputElement | null;
  private renderScaleVal: HTMLElement | null;
  private fovSlider: HTMLInputElement | null;
  private fovVal: HTMLElement | null;
  private renderSlider: HTMLInputElement | null;
  private renderVal: HTMLElement | null;
  private fpsLimitSelect: HTMLSelectElement | null;
  private toggleFullscreenBtn: HTMLButtonElement | null;
  private toggleOrientationBtn: HTMLButtonElement | null;

  private graphicsPresetBtn: HTMLButtonElement | null;
  private graphicsPresetDesc: HTMLElement | null;
  private graphicsVariantBtn: HTMLButtonElement | null;
  private graphicsVariantDesc: HTMLElement | null;
  private shadowQualityBtn: HTMLButtonElement | null;
  private toggleGodRaysBtn: HTMLButtonElement | null;
  private toggleBloomBtn: HTMLButtonElement | null;
  private toneMappingBtn: HTMLButtonElement | null;
  private exposureSlider: HTMLInputElement | null;
  private exposureVal: HTMLElement | null;
  private toggleAoBtn: HTMLButtonElement | null;
  private toggleWaterReflBtn: HTMLButtonElement | null;
  private toggleFogBtn: HTMLButtonElement | null;

  private weatherSelectBtn: HTMLButtonElement | null;
  private cloudQualityBtn: HTMLButtonElement | null;
  private dayLengthBtn: HTMLButtonElement | null;
  private fastNightsBtn: HTMLButtonElement | null;
  private volumeSlider: HTMLInputElement | null;
  private volumeVal: HTMLElement | null;
  private musicVolumeSlider: HTMLInputElement | null;
  private musicVolumeVal: HTMLElement | null;
  private sfxVolumeSlider: HTMLInputElement | null;
  private sfxVolumeVal: HTMLElement | null;
  private weatherVolumeSlider: HTMLInputElement | null;
  private weatherVolumeVal: HTMLElement | null;
  private toggleFpsBtn: HTMLButtonElement | null;
  private fpsPillEl: HTMLElement | null;
  private resetOptionsBtn: HTMLButtonElement | null;
  private toggleAdvancedBtn: HTMLButtonElement | null;
  private advancedDrawerEl: HTMLElement | null;

  // Movement & Touch Screen Elements
  private autoStepBtn: HTMLButtonElement | null;
  private touchControlsBtn: HTMLButtonElement | null;
  private touchSensitivitySlider: HTMLInputElement | null;
  private touchSensitivityVal: HTMLElement | null;
  private touchInvertPitchBtn: HTMLButtonElement | null;
  private touchTapModeBtn: HTMLButtonElement | null;
  private touchPinchZoomBtn: HTMLButtonElement | null;
  private toggleHapticsBtn: HTMLButtonElement | null;

  // State
  public currentResolution: string = 'native';
  public currentRenderScale: number = 1.0;
  public currentFov: number = 75;
  public currentRenderDistance: number = 5;
  public currentTargetFps: number = 0;
  public currentGraphicsPreset: GraphicsPreset = 'medium';
  public currentGraphicsVariant: GraphicsVariant = 'photoreal';
  public currentShadowRes: number = 1024;
  public currentToneMapping: 'aces' | 'reinhard' | 'off' = 'aces';
  public exposurePercent: number = 100;
  public godRaysEnabled: boolean = false;
  public bloomEnabled: boolean = false;
  public smoothLighting: boolean = true;
  public waterShimmer: boolean = true;
  public fogEnabled: boolean = true;
  public showFps: boolean = true;
  public dayLengthMinutes: number = 20;
  public masterVolumePercent: number = 80;
  public musicVolumePercent: number = 40;
  public sfxVolumePercent: number = 100;
  public weatherVolumePercent: number = 80;
  public autoStepEnabled: boolean = true;
  public orientationLocked: boolean = false;

  // Touch State
  public touchMode: TouchControlMode = 'auto';
  public touchControlsEnabled: boolean = true;
  public touchSensitivityPercent: number = 100;
  public touchInvertPitch: boolean = false;
  public touchTapMode: 'place' | 'mine' = 'place';
  public touchPinchZoom: boolean = true;
  public touchHaptics: boolean = true;

  constructor(
    player: Player,
    world: World,
    sounds: SoundManager,
    dayNight: DayNightCycle,
    debugScreen: DebugScreen,
    callbacks?: GameSettingsCallback,
    weatherSystem?: WeatherSystem
  ) {
    this.player = player;
    this.world = world;
    this.sounds = sounds;
    this.dayNight = dayNight;
    this.debugScreen = debugScreen;
    this.gameCallbacks = callbacks;
    this.weatherSystem = weatherSystem;

    // Display
    this.resolutionSelect = document.getElementById('resolution-select') as HTMLSelectElement | null;
    this.activeResBadge = document.getElementById('active-res-badge');
    this.renderScaleSlider = document.getElementById('render-scale-slider') as HTMLInputElement | null;
    this.renderScaleVal = document.getElementById('render-scale-val');
    this.fovSlider = document.getElementById('fov-slider') as HTMLInputElement | null;
    this.fovVal = document.getElementById('fov-val');
    this.renderSlider = document.getElementById('render-dist-slider') as HTMLInputElement | null;
    this.renderVal = document.getElementById('render-dist-val');
    this.fpsLimitSelect = document.getElementById('fps-limit-select') as HTMLSelectElement | null;
    this.toggleFullscreenBtn = document.getElementById('toggle-fullscreen-btn') as HTMLButtonElement | null;
    this.toggleOrientationBtn = document.getElementById('toggle-orientation-btn') as HTMLButtonElement | null;

    // Graphics & Visuals
    this.graphicsPresetBtn = document.getElementById('graphics-preset-btn') as HTMLButtonElement | null;
    this.graphicsPresetDesc = document.getElementById('graphics-preset-desc');
    this.graphicsVariantBtn = document.getElementById('graphics-variant-btn') as HTMLButtonElement | null;
    this.graphicsVariantDesc = document.getElementById('graphics-variant-desc');
    this.shadowQualityBtn = document.getElementById('shadow-quality-btn') as HTMLButtonElement | null;
    this.toggleGodRaysBtn = document.getElementById('toggle-godrays-btn') as HTMLButtonElement | null;
    this.toggleBloomBtn = document.getElementById('toggle-bloom-btn') as HTMLButtonElement | null;
    this.toneMappingBtn = document.getElementById('tone-mapping-btn') as HTMLButtonElement | null;
    this.exposureSlider = document.getElementById('exposure-slider') as HTMLInputElement | null;
    this.exposureVal = document.getElementById('exposure-val');
    this.toggleAoBtn = document.getElementById('toggle-ao-btn') as HTMLButtonElement | null;
    this.toggleWaterReflBtn = document.getElementById('toggle-water-refl-btn') as HTMLButtonElement | null;
    this.toggleFogBtn = document.getElementById('toggle-fog-btn') as HTMLButtonElement | null;

    // Atmosphere & Audio
    this.weatherSelectBtn = document.getElementById('weather-select-btn') as HTMLButtonElement | null;
    this.cloudQualityBtn = document.getElementById('cloud-quality-btn') as HTMLButtonElement | null;
    this.dayLengthBtn = document.getElementById('day-length-btn') as HTMLButtonElement | null;
    this.fastNightsBtn = document.getElementById('fast-nights-btn') as HTMLButtonElement | null;
    this.volumeSlider = document.getElementById('volume-slider') as HTMLInputElement | null;
    this.volumeVal = document.getElementById('volume-val');
    this.musicVolumeSlider = document.getElementById('music-volume-slider') as HTMLInputElement | null;
    this.musicVolumeVal = document.getElementById('music-volume-val');
    this.sfxVolumeSlider = document.getElementById('sfx-volume-slider') as HTMLInputElement | null;
    this.sfxVolumeVal = document.getElementById('sfx-volume-val');
    this.weatherVolumeSlider = document.getElementById('weather-volume-slider') as HTMLInputElement | null;
    this.weatherVolumeVal = document.getElementById('weather-volume-val');
    this.toggleFpsBtn = document.getElementById('toggle-fps-btn') as HTMLButtonElement | null;
    this.fpsPillEl = document.getElementById('fps-pill');
    this.resetOptionsBtn = document.getElementById('reset-options-btn') as HTMLButtonElement | null;
    this.toggleAdvancedBtn = document.getElementById('toggle-advanced-options-btn') as HTMLButtonElement | null;
    this.advancedDrawerEl = document.getElementById('advanced-options-drawer');

    // Movement & Touch Screen Elements
    this.autoStepBtn = document.getElementById('auto-step-btn') as HTMLButtonElement | null;
    this.touchControlsBtn = document.getElementById('touch-controls-btn') as HTMLButtonElement | null;
    this.touchSensitivitySlider = document.getElementById('touch-sensitivity-slider') as HTMLInputElement | null;
    this.touchSensitivityVal = document.getElementById('touch-sensitivity-val');
    this.touchInvertPitchBtn = document.getElementById('touch-invert-pitch-btn') as HTMLButtonElement | null;
    this.touchTapModeBtn = document.getElementById('touch-tap-mode-btn') as HTMLButtonElement | null;
    this.touchPinchZoomBtn = document.getElementById('touch-pinch-zoom-btn') as HTMLButtonElement | null;
    this.toggleHapticsBtn = document.getElementById('toggle-haptics-btn') as HTMLButtonElement | null;

    this.initEvents();
    this.syncAllUI();

    const initDims = this.gameCallbacks?.applyResolution(this.currentResolution, this.currentRenderScale);
    if (initDims && this.activeResBadge) {
      this.activeResBadge.textContent = `${initDims.width}x${initDims.height} (${this.currentResolution.toUpperCase()})`;
    }
  }

  private updateResolutionBadge(w: number, h: number) {
    if (this.activeResBadge) {
      this.activeResBadge.textContent = `${w}x${h} (${this.currentResolution.toUpperCase()})`;
    }
  }

  private applyTouchMode(mode: TouchControlMode) {
    this.touchMode = mode;
    this.touchControlsEnabled = mode !== 'off';
    const controlsAny = this.player.controls as unknown as {
      setTouchMode?: (mode: TouchControlMode) => void;
      setTouchEnabled?: (enabled: boolean) => void;
    };

    if (typeof controlsAny.setTouchMode === 'function') {
      controlsAny.setTouchMode(mode);
      this.touchControlsEnabled = this.player.controls.touchEnabled;
    } else {
      controlsAny.setTouchEnabled?.(this.touchControlsEnabled);
      if (mode === 'on') {
        document.body.classList.add('has-touch');
      } else if (mode === 'off') {
        document.body.classList.remove('has-touch');
      } else {
        const hasNativeTouch =
          'ontouchstart' in window || (navigator.maxTouchPoints && navigator.maxTouchPoints > 0);
        document.body.classList.toggle('has-touch', Boolean(hasNativeTouch));
      }
    }
  }

  public syncRenderScaleUI(scale: number) {
    this.currentRenderScale = scale;
    const pct = Math.round(scale * 100);
    if (this.renderScaleSlider) this.renderScaleSlider.value = pct.toString();
    if (this.renderScaleVal) this.renderScaleVal.textContent = `${pct}%`;
    const dims = this.gameCallbacks?.applyResolution(this.currentResolution, scale);
    if (dims) this.updateResolutionBadge(dims.width, dims.height);
  }

  public syncAllUI() {
    if (this.resolutionSelect) this.resolutionSelect.value = this.currentResolution;
    if (this.renderScaleSlider) this.renderScaleSlider.value = Math.round(this.currentRenderScale * 100).toString();
    if (this.renderScaleVal) this.renderScaleVal.textContent = `${Math.round(this.currentRenderScale * 100)}%`;

    if (this.fovSlider) this.fovSlider.value = this.currentFov.toString();
    if (this.fovVal) {
      let label = this.currentFov.toString();
      if (this.currentFov === 75) label += ' (Normal)';
      else if (this.currentFov === 105) label += ' (Wide)';
      this.fovVal.textContent = label;
    }

    if (this.renderSlider) this.renderSlider.value = this.currentRenderDistance.toString();
    if (this.renderVal) this.renderVal.textContent = this.currentRenderDistance.toString();

    if (this.fpsLimitSelect) this.fpsLimitSelect.value = this.currentTargetFps.toString();
    if (this.toggleFpsBtn) this.toggleFpsBtn.textContent = `Show FPS: ${this.showFps ? 'ON' : 'OFF'}`;
    if (!this.fpsPillEl) this.fpsPillEl = document.getElementById('fps-pill');
    this.fpsPillEl?.classList.toggle('hidden', !this.showFps);
    this.debugScreen.setFpsPillVisible?.(this.showFps);

    const isShaderPreset = this.currentGraphicsPreset !== 'potato' && this.currentGraphicsPreset !== 'low';
    if (this.graphicsPresetBtn) {
      this.graphicsPresetBtn.textContent = `Graphics Quality: ${PRESET_DISPLAY_NAMES[this.currentGraphicsPreset]}`;
    }
    if (this.graphicsPresetDesc) {
      this.graphicsPresetDesc.textContent = PRESET_DESCRIPTIONS[this.currentGraphicsPreset];
    }

    const variantCfg = GRAPHICS_VARIANT_CONFIGS[this.currentGraphicsVariant];
    if (this.graphicsVariantBtn) {
      this.graphicsVariantBtn.textContent = `Visual Style: ${variantCfg.label}`;
    }
    if (this.graphicsVariantDesc) {
      this.graphicsVariantDesc.textContent = variantCfg.description;
    }

    if (this.shadowQualityBtn) {
      if (isShaderPreset) {
        const shadowName = this.currentShadowRes === 4096 ? 'Ultra PCF (4096)' :
          this.currentShadowRes === 1024 ? 'Fast (1024)' :
          this.currentShadowRes === 0 ? 'OFF' : 'PCF Soft (2048)';
        this.shadowQualityBtn.textContent = `RTX Shadows: ${shadowName}`;
        this.shadowQualityBtn.style.opacity = '1';
      } else {
        this.shadowQualityBtn.textContent = 'Shadows: OFF (Vanilla)';
        this.shadowQualityBtn.style.opacity = '0.6';
      }
    }

    if (this.toggleBloomBtn) {
      this.toggleBloomBtn.textContent = isShaderPreset
        ? `RTX Bloom: ${this.bloomEnabled ? 'ON' : 'OFF'}`
        : 'Bloom: OFF (Vanilla)';
      this.toggleBloomBtn.style.opacity = isShaderPreset ? '1' : '0.6';
    }

    if (this.toggleGodRaysBtn) {
      this.toggleGodRaysBtn.textContent = isShaderPreset
        ? `RTX God Rays: ${this.godRaysEnabled ? 'ON' : 'OFF'}`
        : 'God Rays: OFF (Vanilla)';
      this.toggleGodRaysBtn.style.opacity = isShaderPreset ? '1' : '0.6';
    }

    if (this.toggleWaterReflBtn) {
      this.toggleWaterReflBtn.textContent = `Water Shimmer: ${this.waterShimmer ? 'ON' : 'OFF'}`;
    }

    if (this.toggleAoBtn) {
      this.toggleAoBtn.textContent = `Smooth Lighting: ${this.smoothLighting ? 'ON' : 'OFF'}`;
    }

    if (this.toggleFogBtn) {
      this.toggleFogBtn.textContent = `Fog: ${this.fogEnabled ? 'Fancy (ON)' : 'OFF'}`;
    }

    if (this.exposureSlider) this.exposureSlider.value = this.exposurePercent.toString();
    if (this.exposureVal) this.exposureVal.textContent = `${this.exposurePercent}%`;

    if (this.toneMappingBtn) {
      this.toneMappingBtn.textContent =
        this.currentToneMapping === 'aces' ? 'Tone Mapping: ACES Filmic' :
        this.currentToneMapping === 'reinhard' ? 'Tone Mapping: Reinhard' : 'Tone Mapping: OFF (Linear)';
    }

    if (this.cloudQualityBtn) {
      const q = this.dayNight.cloudQuality;
      this.cloudQualityBtn.textContent = `Clouds: ${
        q === 'fancy' ? 'Fancy 3D Volumetric' : q === 'fast' ? 'Fast 2D' : 'OFF'
      }`;
    }

    if (this.dayLengthBtn) {
      this.dayLengthBtn.textContent = `Day Length: ${this.dayLengthMinutes} min${
        this.dayLengthMinutes >= 20 ? ' (Extended)' : ''
      }`;
    }

    if (this.fastNightsBtn) {
      this.fastNightsBtn.textContent = `Fast Nights: ${
        this.dayNight.fastNights ? 'ON (4x Speed)' : 'OFF (1:1 Realistic)'
      }`;
    }

    if (this.volumeSlider) this.volumeSlider.value = this.masterVolumePercent.toString();
    if (this.volumeVal) this.volumeVal.textContent = `${this.masterVolumePercent}%`;
    if (this.musicVolumeSlider) this.musicVolumeSlider.value = this.musicVolumePercent.toString();
    if (this.musicVolumeVal) this.musicVolumeVal.textContent = `${this.musicVolumePercent}%`;
    if (this.sfxVolumeSlider) this.sfxVolumeSlider.value = this.sfxVolumePercent.toString();
    if (this.sfxVolumeVal) this.sfxVolumeVal.textContent = `${this.sfxVolumePercent}%`;
    if (this.weatherVolumeSlider) this.weatherVolumeSlider.value = this.weatherVolumePercent.toString();
    if (this.weatherVolumeVal) this.weatherVolumeVal.textContent = `${this.weatherVolumePercent}%`;

    if (this.autoStepBtn) {
      this.autoStepBtn.textContent = `Auto-Step: ${this.autoStepEnabled ? 'ON' : 'OFF'}`;
    }
    if (this.touchControlsBtn) {
      const label =
        this.touchMode === 'auto'
          ? 'Auto (Mobile)'
          : this.touchMode === 'on'
            ? 'Always ON'
            : 'OFF';
      this.touchControlsBtn.textContent = `Touch Controls: ${label}`;
    }
    if (this.touchSensitivitySlider) {
      this.touchSensitivitySlider.value = this.touchSensitivityPercent.toString();
    }
    if (this.touchSensitivityVal) {
      this.touchSensitivityVal.textContent = `${this.touchSensitivityPercent}%`;
    }
    if (this.touchInvertPitchBtn) {
      this.touchInvertPitchBtn.textContent = `Invert Touch Pitch (Y): ${this.touchInvertPitch ? 'ON' : 'OFF'}`;
    }
    if (this.touchTapModeBtn) {
      this.touchTapModeBtn.textContent = `Touch Action: ${
        this.touchTapMode === 'place' ? 'Tap Place / Hold Mine' : 'Tap Mine / Hold Place'
      }`;
    }
    if (this.touchPinchZoomBtn) {
      this.touchPinchZoomBtn.textContent = `Pinch to Zoom: ${this.touchPinchZoom ? 'ON' : 'OFF'}`;
    }
    if (this.toggleHapticsBtn) {
      this.toggleHapticsBtn.textContent = `Touch Vibration: ${this.touchHaptics ? 'ON' : 'OFF'}`;
    }
    if (typeof document !== 'undefined') {
      this.syncFullscreenState(!!document.fullscreenElement);
    }
    this.syncOrientationState(this.orientationLocked);
  }

  public syncFullscreenState(active: boolean) {
    if (!this.toggleFullscreenBtn) {
      this.toggleFullscreenBtn = document.getElementById('toggle-fullscreen-btn') as HTMLButtonElement | null;
    }
    if (!this.toggleFullscreenBtn) return;
    this.toggleFullscreenBtn.classList.toggle('active', active);
    this.toggleFullscreenBtn.textContent = `Fullscreen: ${active ? 'ON' : 'OFF'}`;
  }

  public syncOrientationState(locked: boolean) {
    this.orientationLocked = locked;
    if (!this.toggleOrientationBtn) {
      this.toggleOrientationBtn = document.getElementById('toggle-orientation-btn') as HTMLButtonElement | null;
    }
    if (!this.toggleOrientationBtn) return;
    this.toggleOrientationBtn.classList.toggle('active', locked);
    this.toggleOrientationBtn.textContent = `Orientation Lock: ${locked ? 'Landscape' : 'Auto'}`;
  }

  private applyPreset(preset: AnyGraphicsPreset) {
    const normalized = normalizeGraphicsPreset(preset);
    const cfg = GRAPHICS_PRESET_CONFIGS[normalized];
    const vCfg = GRAPHICS_VARIANT_CONFIGS[this.currentGraphicsVariant];

    this.currentGraphicsPreset = normalized;
    this.currentShadowRes = cfg.shadowResolution;
    this.bloomEnabled = cfg.bloomEnabled;
    this.godRaysEnabled = cfg.godRaysEnabled;
    this.waterShimmer = cfg.waterShimmer;
    this.smoothLighting = cfg.smoothLighting;
    this.currentRenderDistance = cfg.renderDistance;
    this.world.renderDistance = cfg.renderDistance;
    this.exposurePercent = Math.round(cfg.exposure * 100);

    this.dayNight.setCloudQuality(cfg.cloudQuality);
    this.dayNight.setRealisticClouds?.(vCfg.realisticClouds && normalized !== 'potato' && normalized !== 'low');
    this.dayNight.setShadowResolution(cfg.shadowResolution);
    this.world.setSmoothLighting?.(cfg.smoothLighting);
    this.world.setWaterShimmer?.(cfg.waterShimmer);
    this.gameCallbacks?.setGraphicsPreset(normalized);
  }

  private applyVariant(variant: GraphicsVariant | string) {
    const normalized = normalizeGraphicsVariant(variant);
    const vCfg = GRAPHICS_VARIANT_CONFIGS[normalized];
    this.currentGraphicsVariant = normalized;
    const isShaderTier = this.currentGraphicsPreset !== 'potato' && this.currentGraphicsPreset !== 'low';
    this.dayNight.setRealisticClouds?.(vCfg.realisticClouds && isShaderTier);
    this.gameCallbacks?.setGraphicsVariant?.(normalized);
  }

  private notifyChanged() {
    this.onSettingsChanged?.();
  }

  public getSettingsState(): PersistedSettingsState {
    return {
      resolution: this.currentResolution,
      renderScale: this.currentRenderScale,
      fov: this.currentFov,
      renderDistance: this.currentRenderDistance,
      targetFps: this.currentTargetFps,
      graphicsPreset: this.currentGraphicsPreset,
      graphicsVariant: this.currentGraphicsVariant,
      shadowRes: this.currentShadowRes,
      toneMapping: this.currentToneMapping,
      exposurePercent: this.exposurePercent,
      godRaysEnabled: this.godRaysEnabled,
      bloomEnabled: this.bloomEnabled,
      smoothLighting: this.smoothLighting,
      waterShimmer: this.waterShimmer,
      fogEnabled: this.fogEnabled,
      showFps: this.showFps,
      cloudQuality: this.dayNight.cloudQuality,
      dayLengthMinutes: this.dayLengthMinutes,
      fastNights: this.dayNight.fastNights,
      masterVolume: this.masterVolumePercent,
      musicVolume: this.musicVolumePercent,
      sfxVolume: this.sfxVolumePercent,
      weatherVolume: this.weatherVolumePercent,
      autoStep: this.autoStepEnabled,
      touchMode: this.touchMode,
      touchControlsEnabled: this.touchControlsEnabled,
      touchSensitivityPercent: this.touchSensitivityPercent,
      touchInvertPitch: this.touchInvertPitch,
      touchTapMode: this.touchTapMode,
      touchPinchZoom: this.touchPinchZoom,
      touchHaptics: this.touchHaptics
    };
  }

  public applySettingsState(state: PersistedSettingsState) {
    if (!state || typeof state !== 'object') return;

    if (state.graphicsPreset) {
      this.applyPreset(state.graphicsPreset);
    }
    if (state.graphicsVariant) {
      this.applyVariant(state.graphicsVariant);
    }

    if (state.resolution !== undefined) this.currentResolution = state.resolution;
    if (state.renderScale !== undefined) this.currentRenderScale = state.renderScale;
    const dims = this.gameCallbacks?.applyResolution(this.currentResolution, this.currentRenderScale);
    if (dims) this.updateResolutionBadge(dims.width, dims.height);

    if (state.fov !== undefined) {
      this.currentFov = state.fov;
      this.player.baseFov = state.fov;
      this.player.targetFov = state.fov;
      this.player.camera.fov = state.fov;
      this.player.camera.updateProjectionMatrix();
    }

    if (state.renderDistance !== undefined) {
      this.currentRenderDistance = state.renderDistance;
      this.world.renderDistance = state.renderDistance;
    }

    if (state.targetFps !== undefined) {
      this.currentTargetFps = state.targetFps;
      this.gameCallbacks?.setTargetFps(state.targetFps);
    }

    if (state.shadowRes !== undefined) {
      this.currentShadowRes = state.shadowRes;
      this.dayNight.setShadowResolution(state.shadowRes);
    }

    if (state.toneMapping !== undefined) {
      this.currentToneMapping = state.toneMapping;
      this.gameCallbacks?.setToneMapping(state.toneMapping);
    }

    if (state.exposurePercent !== undefined) {
      this.exposurePercent = state.exposurePercent;
      this.gameCallbacks?.setExposure((state.exposurePercent / 100) * 1.15);
    }

    if (state.godRaysEnabled !== undefined && state.godRaysEnabled !== this.godRaysEnabled) {
      if (this.gameCallbacks) {
        this.godRaysEnabled = this.gameCallbacks.toggleGodRays();
      } else {
        this.godRaysEnabled = state.godRaysEnabled;
      }
    }

    if (state.bloomEnabled !== undefined && state.bloomEnabled !== this.bloomEnabled) {
      if (this.gameCallbacks) {
        this.bloomEnabled = this.gameCallbacks.toggleBloom();
      } else {
        this.bloomEnabled = state.bloomEnabled;
      }
    }

    if (state.smoothLighting !== undefined) {
      this.smoothLighting = state.smoothLighting;
      this.world.setSmoothLighting?.(state.smoothLighting);
    }

    if (state.waterShimmer !== undefined) {
      this.waterShimmer = state.waterShimmer;
      this.world.setWaterShimmer?.(state.waterShimmer);
    }

    if (state.fogEnabled !== undefined) {
      this.fogEnabled = state.fogEnabled;
      this.gameCallbacks?.setFogEnabled?.(state.fogEnabled);
    }

    if (state.cloudQuality !== undefined) {
      this.dayNight.setCloudQuality(state.cloudQuality);
    }

    if (state.dayLengthMinutes !== undefined) {
      this.dayLengthMinutes = state.dayLengthMinutes;
      this.dayNight.setDayDuration(state.dayLengthMinutes);
    }

    if (state.fastNights !== undefined) {
      this.dayNight.fastNights = state.fastNights;
    }

    if (state.masterVolume !== undefined) {
      this.masterVolumePercent = state.masterVolume;
      this.sounds.setVolume(state.masterVolume / 100);
    }
    if (state.musicVolume !== undefined) {
      this.musicVolumePercent = state.musicVolume;
      this.sounds.setMusicVolume(state.musicVolume / 100);
    }
    if (state.sfxVolume !== undefined) {
      this.sfxVolumePercent = state.sfxVolume;
      this.sounds.setSfxVolume(state.sfxVolume / 100);
    }
    if (state.weatherVolume !== undefined) {
      this.weatherVolumePercent = state.weatherVolume;
      this.sounds.setAmbienceVolume(state.weatherVolume / 100);
    }

    if (state.showFps !== undefined) {
      this.showFps = state.showFps;
    }

    if (state.autoStep !== undefined) {
      this.autoStepEnabled = state.autoStep;
      this.player.autoStep = state.autoStep;
      this.gameCallbacks?.setAutoStep?.(state.autoStep);
    }

    if (state.touchMode !== undefined) {
      this.applyTouchMode(state.touchMode);
    } else if (state.touchControlsEnabled !== undefined) {
      this.applyTouchMode(state.touchControlsEnabled ? 'auto' : 'off');
    }

    if (state.touchSensitivityPercent !== undefined) {
      this.touchSensitivityPercent = state.touchSensitivityPercent;
      this.player.controls.setTouchSensitivity(state.touchSensitivityPercent / 100);
    }
    if (state.touchInvertPitch !== undefined) {
      this.touchInvertPitch = state.touchInvertPitch;
      this.player.controls.setTouchInvertPitch(state.touchInvertPitch);
    }
    if (state.touchTapMode !== undefined) {
      this.touchTapMode = state.touchTapMode;
      this.player.controls.setTouchTapMode(state.touchTapMode);
    }
    if (state.touchPinchZoom !== undefined) {
      this.touchPinchZoom = state.touchPinchZoom;
      this.player.controls.setTouchPinchZoom(state.touchPinchZoom);
    }
    if (state.touchHaptics !== undefined) {
      this.touchHaptics = state.touchHaptics;
      (this.player.controls as unknown as { setTouchHaptics?: (enabled: boolean) => void }).setTouchHaptics?.(
        state.touchHaptics
      );
      this.gameCallbacks?.setTouchHaptics?.(state.touchHaptics);
    }

    this.syncAllUI();
  }

  private initEvents() {
    // 0. Advanced Settings drawer toggle
    this.toggleAdvancedBtn?.addEventListener('click', () => {
      if (!this.advancedDrawerEl || !this.toggleAdvancedBtn) return;
      const willOpen = this.advancedDrawerEl.classList.contains('hidden');
      this.advancedDrawerEl.classList.toggle('hidden', !willOpen);
      this.toggleAdvancedBtn.textContent = willOpen ? 'Advanced Settings... ▲' : 'Advanced Settings... ▼';
      this.sounds.playClick();
    });

    // 1. Resolution selection
    this.resolutionSelect?.addEventListener('change', () => {
      if (!this.resolutionSelect) return;
      this.currentResolution = this.resolutionSelect.value;
      const dims = this.gameCallbacks?.applyResolution(this.currentResolution, this.currentRenderScale);
      if (dims) this.updateResolutionBadge(dims.width, dims.height);
      this.gameCallbacks?.onManualResolutionChange?.(this.currentRenderScale);
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 2. Render Scale slider
    this.renderScaleSlider?.addEventListener('input', () => {
      if (!this.renderScaleSlider) return;
      const scalePercent = parseInt(this.renderScaleSlider.value, 10);
      if (this.renderScaleVal) this.renderScaleVal.textContent = `${scalePercent}%`;
      this.currentRenderScale = scalePercent / 100;
      const dims = this.gameCallbacks?.applyResolution(this.currentResolution, this.currentRenderScale);
      if (dims) this.updateResolutionBadge(dims.width, dims.height);
      this.gameCallbacks?.onManualResolutionChange?.(this.currentRenderScale);
      this.notifyChanged();
    });

    // 3. FOV
    this.fovSlider?.addEventListener('input', () => {
      if (!this.fovSlider) return;
      const fov = parseInt(this.fovSlider.value, 10);
      this.currentFov = fov;
      let label = fov.toString();
      if (fov === 75) label += ' (Normal)';
      else if (fov === 105) label += ' (Wide)';
      if (this.fovVal) this.fovVal.textContent = label;
      this.player.baseFov = fov;
      this.player.targetFov = fov;
      this.player.camera.fov = fov;
      this.player.camera.updateProjectionMatrix();
      this.notifyChanged();
    });

    // 4. Render distance
    this.renderSlider?.addEventListener('input', () => {
      if (!this.renderSlider) return;
      const dist = parseInt(this.renderSlider.value, 10);
      this.currentRenderDistance = dist;
      if (this.renderVal) this.renderVal.textContent = dist.toString();
      this.world.renderDistance = dist;
      this.notifyChanged();
    });

    // 5. Max Framerate
    this.fpsLimitSelect?.addEventListener('change', () => {
      if (!this.fpsLimitSelect) return;
      const fps = parseInt(this.fpsLimitSelect.value, 10);
      this.currentTargetFps = fps;
      this.gameCallbacks?.setTargetFps(fps);
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 6. Fullscreen
    this.toggleFullscreenBtn?.addEventListener('click', () => {
      this.gameCallbacks?.toggleFullscreen();
      if (typeof document !== 'undefined') {
        this.syncFullscreenState(!!document.fullscreenElement);
      }
      this.sounds.playClick();
    });

    if (typeof document !== 'undefined') {
      document.addEventListener('fullscreenchange', () => {
        this.syncFullscreenState(!!document.fullscreenElement);
      });
    }

    // 6b. Orientation Lock
    this.toggleOrientationBtn?.addEventListener('click', () => {
      if (this.onToggleOrientation) {
        this.onToggleOrientation();
      } else {
        this.gameCallbacks?.toggleOrientation?.();
      }
      this.sounds.playClick();
    });

    // 7. Graphics Preset Cycle
    this.graphicsPresetBtn?.addEventListener('click', () => {
      const currentIdx = PRESET_ORDER.indexOf(this.currentGraphicsPreset);
      const nextPreset = PRESET_ORDER[(currentIdx + 1) % PRESET_ORDER.length];
      this.applyPreset(nextPreset);
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 7b. Visual Style / Graphics Variant Cycle
    this.graphicsVariantBtn?.addEventListener('click', () => {
      const currentIdx = GRAPHICS_VARIANT_ORDER.indexOf(this.currentGraphicsVariant);
      const nextVariant = GRAPHICS_VARIANT_ORDER[(currentIdx + 1) % GRAPHICS_VARIANT_ORDER.length];
      this.applyVariant(nextVariant);
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 8. RTX Shadow Quality
    this.shadowQualityBtn?.addEventListener('click', () => {
      if (this.currentGraphicsPreset === 'potato' || this.currentGraphicsPreset === 'low') {
        this.applyPreset('high');
      }

      if (this.currentShadowRes === 2048) {
        this.currentShadowRes = 4096;
      } else if (this.currentShadowRes === 4096) {
        this.currentShadowRes = 0;
      } else if (this.currentShadowRes === 0) {
        this.currentShadowRes = 1024;
      } else {
        this.currentShadowRes = 2048;
      }
      this.dayNight.setShadowResolution(this.currentShadowRes);
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 8b. RTX Volumetric God Rays
    this.toggleGodRaysBtn?.addEventListener('click', () => {
      if (this.currentGraphicsPreset === 'potato' || this.currentGraphicsPreset === 'low') {
        this.applyPreset('high');
      }
      if (this.gameCallbacks) {
        this.godRaysEnabled = this.gameCallbacks.toggleGodRays();
      } else {
        this.godRaysEnabled = !this.godRaysEnabled;
      }
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 8c. RTX Bloom Radiant Glow
    this.toggleBloomBtn?.addEventListener('click', () => {
      if (this.currentGraphicsPreset === 'potato' || this.currentGraphicsPreset === 'low') {
        this.applyPreset('high');
      }
      if (this.gameCallbacks) {
        this.bloomEnabled = this.gameCallbacks.toggleBloom();
      } else {
        this.bloomEnabled = !this.bloomEnabled;
      }
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 9. Tone Mapping
    this.toneMappingBtn?.addEventListener('click', () => {
      if (this.currentToneMapping === 'aces') {
        this.currentToneMapping = 'reinhard';
      } else if (this.currentToneMapping === 'reinhard') {
        this.currentToneMapping = 'off';
      } else {
        this.currentToneMapping = 'aces';
      }
      this.gameCallbacks?.setToneMapping(this.currentToneMapping);
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 10. Brightness / Exposure Slider
    this.exposureSlider?.addEventListener('input', () => {
      if (!this.exposureSlider) return;
      const expPercent = parseInt(this.exposureSlider.value, 10);
      this.exposurePercent = expPercent;
      if (this.exposureVal) this.exposureVal.textContent = `${expPercent}%`;
      const actualExp = (expPercent / 100) * 1.15;
      this.gameCallbacks?.setExposure(actualExp);
      this.notifyChanged();
    });

    // 11. Smooth Lighting (AO)
    this.toggleAoBtn?.addEventListener('click', () => {
      this.smoothLighting = !this.smoothLighting;
      if (this.toggleAoBtn) {
        this.toggleAoBtn.textContent = `Smooth Lighting: ${this.smoothLighting ? 'ON' : 'OFF'}`;
      }
      this.world.setSmoothLighting?.(this.smoothLighting);
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 12. Water Shimmer & Glint
    this.toggleWaterReflBtn?.addEventListener('click', () => {
      this.waterShimmer = !this.waterShimmer;
      if (this.toggleWaterReflBtn) {
        this.toggleWaterReflBtn.textContent = `Water Shimmer: ${this.waterShimmer ? 'ON' : 'OFF'}`;
      }
      this.world.setWaterShimmer?.(this.waterShimmer);
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 12b. Fog Toggle
    this.toggleFogBtn?.addEventListener('click', () => {
      this.fogEnabled = !this.fogEnabled;
      if (this.toggleFogBtn) {
        this.toggleFogBtn.textContent = `Fog: ${this.fogEnabled ? 'Fancy (ON)' : 'OFF'}`;
      }
      this.gameCallbacks?.setFogEnabled?.(this.fogEnabled);
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 13. Cloud Quality (Fancy 3D Volumetric -> Fast 2D -> OFF)
    this.cloudQualityBtn?.addEventListener('click', () => {
      const current = this.dayNight.cloudQuality;
      let next: CloudQuality = 'fancy';
      if (current === 'fancy') next = 'fast';
      else if (current === 'fast') next = 'off';
      else next = 'fancy';

      this.dayNight.setCloudQuality(next);
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 14. Day Length (20m -> 30m -> 45m -> 10m)
    this.dayLengthBtn?.addEventListener('click', () => {
      if (this.dayLengthMinutes === 20) this.dayLengthMinutes = 30;
      else if (this.dayLengthMinutes === 30) this.dayLengthMinutes = 45;
      else if (this.dayLengthMinutes === 45) this.dayLengthMinutes = 10;
      else this.dayLengthMinutes = 20;

      this.dayNight.setDayDuration(this.dayLengthMinutes);
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 15. Fast Nights Toggle (ON 4x speed / OFF 1:1)
    this.fastNightsBtn?.addEventListener('click', () => {
      this.dayNight.fastNights = !this.dayNight.fastNights;
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 16. Weather Cycle Selector
    this.weatherSelectBtn?.addEventListener('click', () => {
      if (!this.weatherSystem) return;
      const current = this.weatherSystem.currentWeather;
      let next: 'clear' | 'rain' | 'thunder' = 'clear';
      if (current === 'clear') next = 'rain';
      else if (current === 'rain') next = 'thunder';
      else next = 'clear';

      this.weatherSystem.setWeather(next);
      if (this.weatherSelectBtn) {
        this.weatherSelectBtn.textContent = `Weather: ${next.charAt(0).toUpperCase() + next.slice(1)}`;
      }
      this.sounds.playClick();
    });

    // 17. Master Volume
    this.volumeSlider?.addEventListener('input', () => {
      if (!this.volumeSlider) return;
      const vol = parseInt(this.volumeSlider.value, 10);
      this.masterVolumePercent = vol;
      if (this.volumeVal) this.volumeVal.textContent = `${vol}%`;
      this.sounds.setVolume(vol / 100);
      this.notifyChanged();
    });

    // 18. Music Volume
    this.musicVolumeSlider?.addEventListener('input', () => {
      if (!this.musicVolumeSlider) return;
      const vol = parseInt(this.musicVolumeSlider.value, 10);
      this.musicVolumePercent = vol;
      if (this.musicVolumeVal) this.musicVolumeVal.textContent = `${vol}%`;
      this.sounds.setMusicVolume(vol / 100);
      this.notifyChanged();
    });

    // 19. SFX Volume
    this.sfxVolumeSlider?.addEventListener('input', () => {
      if (!this.sfxVolumeSlider) return;
      const vol = parseInt(this.sfxVolumeSlider.value, 10);
      this.sfxVolumePercent = vol;
      if (this.sfxVolumeVal) this.sfxVolumeVal.textContent = `${vol}%`;
      this.sounds.setSfxVolume(vol / 100);
      this.notifyChanged();
    });

    // 20. Weather / Ambience Volume
    this.weatherVolumeSlider?.addEventListener('input', () => {
      if (!this.weatherVolumeSlider) return;
      const vol = parseInt(this.weatherVolumeSlider.value, 10);
      this.weatherVolumePercent = vol;
      if (this.weatherVolumeVal) this.weatherVolumeVal.textContent = `${vol}%`;
      this.sounds.setAmbienceVolume(vol / 100);
      this.notifyChanged();
    });

    // 17b. Toggle FPS Pill
    this.toggleFpsBtn?.addEventListener('click', () => {
      this.showFps = !this.showFps;
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 20b. Auto-Step Toggle
    this.autoStepBtn?.addEventListener('click', () => {
      this.autoStepEnabled = !this.autoStepEnabled;
      this.player.autoStep = this.autoStepEnabled;
      this.gameCallbacks?.setAutoStep?.(this.autoStepEnabled);
      if (this.autoStepBtn) {
        this.autoStepBtn.textContent = `Auto-Step: ${this.autoStepEnabled ? 'ON' : 'OFF'}`;
      }
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 21. Touch Controls Cycle ('auto' -> 'on' -> 'off')
    this.touchControlsBtn?.addEventListener('click', () => {
      const nextMode: TouchControlMode =
        this.touchMode === 'auto' ? 'on' : this.touchMode === 'on' ? 'off' : 'auto';
      this.applyTouchMode(nextMode);
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 22. Touch Sensitivity Slider
    this.touchSensitivitySlider?.addEventListener('input', () => {
      if (!this.touchSensitivitySlider) return;
      const val = parseInt(this.touchSensitivitySlider.value, 10);
      if (this.touchSensitivityVal) {
        this.touchSensitivityVal.textContent = `${val}%`;
      }
      this.touchSensitivityPercent = val;
      this.player.controls.setTouchSensitivity(val / 100);
      this.notifyChanged();
    });

    // 23. Invert Touch Pitch
    this.touchInvertPitchBtn?.addEventListener('click', () => {
      this.touchInvertPitch = !this.touchInvertPitch;
      this.player.controls.setTouchInvertPitch(this.touchInvertPitch);
      if (this.touchInvertPitchBtn) {
        this.touchInvertPitchBtn.textContent = `Invert Touch Pitch (Y): ${this.touchInvertPitch ? 'ON' : 'OFF'}`;
      }
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 24. Touch Tap Mode
    this.touchTapModeBtn?.addEventListener('click', () => {
      this.touchTapMode = this.touchTapMode === 'place' ? 'mine' : 'place';
      this.player.controls.setTouchTapMode(this.touchTapMode);
      if (this.touchTapModeBtn) {
        this.touchTapModeBtn.textContent = `Touch Action: ${
          this.touchTapMode === 'place' ? 'Tap Place / Hold Mine' : 'Tap Mine / Hold Place'
        }`;
      }
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 25. Pinch to Zoom
    this.touchPinchZoomBtn?.addEventListener('click', () => {
      this.touchPinchZoom = !this.touchPinchZoom;
      this.player.controls.setTouchPinchZoom(this.touchPinchZoom);
      if (this.touchPinchZoomBtn) {
        this.touchPinchZoomBtn.textContent = `Pinch to Zoom: ${this.touchPinchZoom ? 'ON' : 'OFF'}`;
      }
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 26. Touch Haptics / Vibration Toggle
    this.toggleHapticsBtn?.addEventListener('click', () => {
      this.touchHaptics = !this.touchHaptics;
      (this.player.controls as unknown as { setTouchHaptics?: (enabled: boolean) => void }).setTouchHaptics?.(
        this.touchHaptics
      );
      this.gameCallbacks?.setTouchHaptics?.(this.touchHaptics);
      this.onToggleHaptics?.(this.touchHaptics);
      if (this.toggleHapticsBtn) {
        this.toggleHapticsBtn.textContent = `Touch Vibration: ${this.touchHaptics ? 'ON' : 'OFF'}`;
      }
      this.sounds.playClick();
      this.notifyChanged();
    });

    // 27. Reset Options to Defaults
    this.resetOptionsBtn?.addEventListener('click', () => {
      this.sounds.playClick();
      this.applySettingsState({
        resolution: 'native',
        renderScale: 1.0,
        fov: 75,
        renderDistance: 5,
        targetFps: 0,
        graphicsPreset: 'medium',
        graphicsVariant: 'photoreal',
        shadowRes: 1024,
        toneMapping: 'aces',
        exposurePercent: 100,
        godRaysEnabled: false,
        bloomEnabled: true,
        smoothLighting: true,
        waterShimmer: true,
        fogEnabled: true,
        showFps: true,
        cloudQuality: 'fast',
        dayLengthMinutes: 20,
        fastNights: true,
        masterVolume: 80,
        musicVolume: 40,
        sfxVolume: 100,
        weatherVolume: 80,
        autoStep: true,
        touchMode: 'auto',
        touchControlsEnabled: true,
        touchSensitivityPercent: 100,
        touchInvertPitch: false,
        touchTapMode: 'place',
        touchPinchZoom: true,
        touchHaptics: true
      });
      this.notifyChanged();
    });

    // Initial UI synchronization
    this.syncAllUI();
  }
}
