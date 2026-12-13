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

  // Core Single-Screen DOM Elements
  private graphicsPresetBtn: HTMLButtonElement | null;
  private graphicsPresetDesc: HTMLElement | null;
  private graphicsVariantBtn: HTMLButtonElement | null;
  private graphicsVariantDesc: HTMLElement | null;
  private renderSlider: HTMLInputElement | null;
  private renderVal: HTMLElement | null;
  private fovSlider: HTMLInputElement | null;
  private fovVal: HTMLElement | null;
  private exposureSlider: HTMLInputElement | null;
  private exposureVal: HTMLElement | null;
  private volumeSlider: HTMLInputElement | null;
  private volumeVal: HTMLElement | null;
  private musicVolumeSlider: HTMLInputElement | null;
  private musicVolumeVal: HTMLElement | null;
  private touchSensitivitySlider: HTMLInputElement | null;
  private touchSensitivityVal: HTMLElement | null;
  private touchControlsBtn: HTMLButtonElement | null;
  private autoStepBtn: HTMLButtonElement | null;
  private toggleFpsBtn: HTMLButtonElement | null;
  private fpsPillEl: HTMLElement | null;
  private resetOptionsBtn: HTMLButtonElement | null;

  // State (including preset-managed engine defaults kept cleanly serialized)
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

    this.graphicsPresetBtn = document.getElementById('graphics-preset-btn') as HTMLButtonElement | null;
    this.graphicsPresetDesc = document.getElementById('graphics-preset-desc');
    this.graphicsVariantBtn = document.getElementById('graphics-variant-btn') as HTMLButtonElement | null;
    this.graphicsVariantDesc = document.getElementById('graphics-variant-desc');
    this.renderSlider = document.getElementById('render-dist-slider') as HTMLInputElement | null;
    this.renderVal = document.getElementById('render-dist-val');
    this.fovSlider = document.getElementById('fov-slider') as HTMLInputElement | null;
    this.fovVal = document.getElementById('fov-val');
    this.exposureSlider = document.getElementById('exposure-slider') as HTMLInputElement | null;
    this.exposureVal = document.getElementById('exposure-val');
    this.volumeSlider = document.getElementById('volume-slider') as HTMLInputElement | null;
    this.volumeVal = document.getElementById('volume-val');
    this.musicVolumeSlider = document.getElementById('music-volume-slider') as HTMLInputElement | null;
    this.musicVolumeVal = document.getElementById('music-volume-val');
    this.touchSensitivitySlider = document.getElementById('touch-sensitivity-slider') as HTMLInputElement | null;
    this.touchSensitivityVal = document.getElementById('touch-sensitivity-val');
    this.touchControlsBtn = document.getElementById('touch-controls-btn') as HTMLButtonElement | null;
    this.autoStepBtn = document.getElementById('auto-step-btn') as HTMLButtonElement | null;
    this.toggleFpsBtn = document.getElementById('toggle-fps-btn') as HTMLButtonElement | null;
    this.fpsPillEl = document.getElementById('fps-pill');
    this.resetOptionsBtn = document.getElementById('reset-options-btn') as HTMLButtonElement | null;

    this.initEvents();
    this.syncAllUI();
    this.gameCallbacks?.applyResolution(this.currentResolution, this.currentRenderScale);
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
    this.gameCallbacks?.applyResolution(this.currentResolution, scale);
  }

  public syncFullscreenState(_active: boolean) {
    // Fullscreen toggles live directly in Title Bar, Pause Menu, and HUD corner pills
  }

  public syncOrientationState(locked: boolean) {
    this.orientationLocked = locked;
  }

  public syncAllUI() {
    if (this.fovSlider) this.fovSlider.value = this.currentFov.toString();
    if (this.fovVal) {
      let label = this.currentFov.toString();
      if (this.currentFov === 75) label += ' (Normal)';
      else if (this.currentFov === 105) label += ' (Wide)';
      this.fovVal.textContent = label;
    }

    if (this.renderSlider) this.renderSlider.value = this.currentRenderDistance.toString();
    if (this.renderVal) this.renderVal.textContent = this.currentRenderDistance.toString();

    if (this.toggleFpsBtn) this.toggleFpsBtn.textContent = `Show FPS: ${this.showFps ? 'ON' : 'OFF'}`;
    if (!this.fpsPillEl) this.fpsPillEl = document.getElementById('fps-pill');
    this.fpsPillEl?.classList.toggle('hidden', !this.showFps);
    this.debugScreen.setFpsPillVisible?.(this.showFps);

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

    if (this.exposureSlider) this.exposureSlider.value = this.exposurePercent.toString();
    if (this.exposureVal) this.exposureVal.textContent = `${this.exposurePercent}%`;

    if (this.volumeSlider) this.volumeSlider.value = this.masterVolumePercent.toString();
    if (this.volumeVal) this.volumeVal.textContent = `${this.masterVolumePercent}%`;
    if (this.musicVolumeSlider) this.musicVolumeSlider.value = this.musicVolumePercent.toString();
    if (this.musicVolumeVal) this.musicVolumeVal.textContent = `${this.musicVolumePercent}%`;

    if (this.autoStepBtn) {
      this.autoStepBtn.textContent = `Auto-Step: ${this.autoStepEnabled ? 'ON' : 'OFF'}`;
    }
    if (this.touchControlsBtn) {
      const label =
        this.touchMode === 'auto' ? 'Auto' : this.touchMode === 'on' ? 'ON' : 'OFF';
      this.touchControlsBtn.textContent = `Touch: ${label}`;
    }
    if (this.touchSensitivitySlider) {
      this.touchSensitivitySlider.value = this.touchSensitivityPercent.toString();
    }
    if (this.touchSensitivityVal) {
      this.touchSensitivityVal.textContent = `${this.touchSensitivityPercent}%`;
    }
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

    this.world.setSmoothLighting?.(cfg.smoothLighting);
    if (this.gameCallbacks?.setGraphicsPreset) {
      this.gameCallbacks.setGraphicsPreset(normalized);
    } else {
      this.dayNight.setCloudQuality(cfg.cloudQuality);
      this.dayNight.setRealisticClouds?.(vCfg.realisticClouds && normalized !== 'potato' && normalized !== 'low');
      this.dayNight.setShadowResolution(cfg.shadowResolution);
      this.world.setWaterShimmer?.(cfg.waterShimmer);
    }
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
    this.gameCallbacks?.applyResolution(this.currentResolution, this.currentRenderScale);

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
      this.gameCallbacks?.setExposure(state.exposurePercent / 100);
    }

    if (state.godRaysEnabled !== undefined && state.godRaysEnabled !== this.godRaysEnabled) {
      this.godRaysEnabled = this.gameCallbacks ? this.gameCallbacks.toggleGodRays() : state.godRaysEnabled;
    }

    if (state.bloomEnabled !== undefined && state.bloomEnabled !== this.bloomEnabled) {
      this.bloomEnabled = this.gameCallbacks ? this.gameCallbacks.toggleBloom() : state.bloomEnabled;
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
    this.graphicsPresetBtn?.addEventListener('click', () => {
      const currentIdx = PRESET_ORDER.indexOf(this.currentGraphicsPreset);
      const nextPreset = PRESET_ORDER[(currentIdx + 1) % PRESET_ORDER.length];
      this.applyPreset(nextPreset);
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    this.graphicsVariantBtn?.addEventListener('click', () => {
      const currentIdx = GRAPHICS_VARIANT_ORDER.indexOf(this.currentGraphicsVariant);
      const nextVariant = GRAPHICS_VARIANT_ORDER[(currentIdx + 1) % GRAPHICS_VARIANT_ORDER.length];
      this.applyVariant(nextVariant);
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    this.renderSlider?.addEventListener('input', () => {
      if (!this.renderSlider) return;
      const dist = parseInt(this.renderSlider.value, 10);
      this.currentRenderDistance = dist;
      if (this.renderVal) this.renderVal.textContent = dist.toString();
      this.world.renderDistance = dist;
      this.world.pruneChunksOutsideRenderDistance?.();
      this.notifyChanged();
    });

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

    this.exposureSlider?.addEventListener('input', () => {
      if (!this.exposureSlider) return;
      const expPercent = parseInt(this.exposureSlider.value, 10);
      this.exposurePercent = expPercent;
      if (this.exposureVal) this.exposureVal.textContent = `${expPercent}%`;
      this.gameCallbacks?.setExposure(expPercent / 100);
      this.notifyChanged();
    });

    this.volumeSlider?.addEventListener('input', () => {
      if (!this.volumeSlider) return;
      const vol = parseInt(this.volumeSlider.value, 10);
      this.masterVolumePercent = vol;
      if (this.volumeVal) this.volumeVal.textContent = `${vol}%`;
      this.sounds.setVolume(vol / 100);
      this.notifyChanged();
    });

    this.musicVolumeSlider?.addEventListener('input', () => {
      if (!this.musicVolumeSlider) return;
      const vol = parseInt(this.musicVolumeSlider.value, 10);
      this.musicVolumePercent = vol;
      if (this.musicVolumeVal) this.musicVolumeVal.textContent = `${vol}%`;
      this.sounds.setMusicVolume(vol / 100);
      this.notifyChanged();
    });

    this.touchSensitivitySlider?.addEventListener('input', () => {
      if (!this.touchSensitivitySlider) return;
      const val = parseInt(this.touchSensitivitySlider.value, 10);
      if (this.touchSensitivityVal) this.touchSensitivityVal.textContent = `${val}%`;
      this.touchSensitivityPercent = val;
      this.player.controls.setTouchSensitivity(val / 100);
      this.notifyChanged();
    });

    this.touchControlsBtn?.addEventListener('click', () => {
      const nextMode: TouchControlMode =
        this.touchMode === 'auto' ? 'on' : this.touchMode === 'on' ? 'off' : 'auto';
      this.applyTouchMode(nextMode);
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    this.autoStepBtn?.addEventListener('click', () => {
      this.autoStepEnabled = !this.autoStepEnabled;
      this.player.autoStep = this.autoStepEnabled;
      this.gameCallbacks?.setAutoStep?.(this.autoStepEnabled);
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    this.toggleFpsBtn?.addEventListener('click', () => {
      this.showFps = !this.showFps;
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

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
        bloomEnabled: false,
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

    this.syncAllUI();
  }
}
