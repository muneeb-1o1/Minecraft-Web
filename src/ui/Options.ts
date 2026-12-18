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
import {
  DEFAULT_KEYBINDS,
  KEYBIND_ACTIONS,
  KEYBIND_LABELS,
  KeybindAction,
  KeybindMap,
  formatKeyCode,
  rebindAction,
  sanitizeKeybinds
} from '../player/Keybinds';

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
  reducedMotion?: boolean;
  highContrastHud?: boolean;
  guiScale?: number;
  keybinds?: Partial<KeybindMap>;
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
  private batterySaverBtn: HTMLButtonElement | null;
  private fpsPillEl: HTMLElement | null;
  private resetOptionsBtn: HTMLButtonElement | null;
  private reducedMotionBtn: HTMLButtonElement | null;
  private highContrastBtn: HTMLButtonElement | null;
  private guiScaleSlider: HTMLInputElement | null;
  private guiScaleVal: HTMLElement | null;
  private exportSettingsBtn: HTMLButtonElement | null;
  private importSettingsBtn: HTMLButtonElement | null;
  private importSettingsInput: HTMLInputElement | null;
  private settingsIoStatusEl: HTMLElement | null;
  private keybindsEditorEl: HTMLElement | null;
  private resetKeybindsBtn: HTMLButtonElement | null;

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

  // Accessibility & Keybinds State
  public reducedMotion: boolean = false;
  public highContrastHud: boolean = false;
  public guiScalePercent: number = 100;
  public keybinds: KeybindMap = { ...DEFAULT_KEYBINDS };
  private listeningAction: KeybindAction | null = null;
  private listeningKeyHandler: ((e: KeyboardEvent) => void) | null = null;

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
    this.batterySaverBtn = document.getElementById('battery-saver-btn') as HTMLButtonElement | null;
    this.fpsPillEl = document.getElementById('fps-pill');
    this.resetOptionsBtn = document.getElementById('reset-options-btn') as HTMLButtonElement | null;
    this.reducedMotionBtn = document.getElementById('reduced-motion-btn') as HTMLButtonElement | null;
    this.highContrastBtn = document.getElementById('high-contrast-btn') as HTMLButtonElement | null;
    this.guiScaleSlider = document.getElementById('gui-scale-slider') as HTMLInputElement | null;
    this.guiScaleVal = document.getElementById('gui-scale-val');
    this.exportSettingsBtn = document.getElementById('export-settings-btn') as HTMLButtonElement | null;
    this.importSettingsBtn = document.getElementById('import-settings-btn') as HTMLButtonElement | null;
    this.importSettingsInput = document.getElementById('import-settings-input') as HTMLInputElement | null;
    this.settingsIoStatusEl = document.getElementById('settings-io-status');
    this.keybindsEditorEl = document.getElementById('keybinds-editor');
    this.resetKeybindsBtn = document.getElementById('reset-keybinds-btn') as HTMLButtonElement | null;

    this.initEvents();
    this.applyAccessibilityVisuals();
    this.syncAllUI();
    this.gameCallbacks?.applyResolution(this.currentResolution, this.currentRenderScale);
  }

  private applyAccessibilityVisuals(): void {
    this.player.reducedMotion = this.reducedMotion;
    const controlsAny = this.player.controls as unknown as {
      setKeybinds?: (next: Partial<KeybindMap>) => void;
    };
    controlsAny.setKeybinds?.(this.keybinds);

    if (typeof document !== 'undefined') {
      document.body?.classList?.toggle('reduced-motion', this.reducedMotion);
      document.body?.classList?.toggle('high-contrast-hud', this.highContrastHud);
      document.documentElement?.style?.setProperty?.(
        '--gui-scale',
        (this.guiScalePercent / 100).toFixed(2)
      );
    }
  }

  private stopKeybindListening(): void {
    if (this.listeningKeyHandler && typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.listeningKeyHandler, { capture: true });
    }
    this.listeningKeyHandler = null;
    this.listeningAction = null;
  }

  private renderKeybindsEditor(): void {
    if (!this.keybindsEditorEl || typeof document === 'undefined') return;
    this.keybindsEditorEl.replaceChildren();

    for (const action of KEYBIND_ACTIONS) {
      const row = document.createElement('div');
      row.className = 'keybind-row';

      const label = document.createElement('span');
      label.className = 'keybind-label';
      label.textContent = KEYBIND_LABELS[action];

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mc-btn keybind-btn';
      btn.dataset.action = action;

      if (this.listeningAction === action) {
        btn.classList.add('listening');
        btn.textContent = 'Press any key...';
      } else {
        btn.textContent = formatKeyCode(this.keybinds[action]);
      }

      btn.addEventListener('click', () => {
        this.startKeybindListening(action);
      });

      row.appendChild(label);
      row.appendChild(btn);
      this.keybindsEditorEl.appendChild(row);
    }
  }

  private startKeybindListening(action: KeybindAction): void {
    this.stopKeybindListening();
    this.listeningAction = action;
    this.renderKeybindsEditor();

    if (typeof window === 'undefined') return;
    const onKey = (ev: KeyboardEvent) => {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (ev.code === 'Escape') {
        this.stopKeybindListening();
        this.renderKeybindsEditor();
        return;
      }
      this.keybinds = rebindAction(this.keybinds, action, ev.code);
      this.stopKeybindListening();
      this.applyAccessibilityVisuals();
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    };
    this.listeningKeyHandler = onKey;
    window.addEventListener('keydown', onKey, { capture: true });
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
    if (this.batterySaverBtn) {
      const batteryOn = this.currentTargetFps > 0 && this.currentTargetFps <= 30;
      this.batterySaverBtn.textContent = batteryOn
        ? 'Battery Saver (30 FPS): ON'
        : 'Battery Saver (30 FPS): OFF';
    }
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
    if (this.reducedMotionBtn) {
      this.reducedMotionBtn.textContent = `Reduced Motion: ${this.reducedMotion ? 'ON' : 'OFF'}`;
    }
    if (this.highContrastBtn) {
      this.highContrastBtn.textContent = `High Contrast HUD: ${this.highContrastHud ? 'ON' : 'OFF'}`;
    }
    if (this.guiScaleSlider) {
      this.guiScaleSlider.value = this.guiScalePercent.toString();
    }
    if (this.guiScaleVal) {
      this.guiScaleVal.textContent = `${this.guiScalePercent}%`;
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
    this.renderKeybindsEditor();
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
      touchHaptics: this.touchHaptics,
      reducedMotion: this.reducedMotion,
      highContrastHud: this.highContrastHud,
      guiScale: this.guiScalePercent,
      keybinds: { ...this.keybinds }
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

    if (state.targetFps !== undefined && Number.isFinite(state.targetFps)) {
      const clampedFps = Math.max(0, Math.min(240, Math.round(state.targetFps)));
      this.currentTargetFps = clampedFps;
      this.gameCallbacks?.setTargetFps(clampedFps);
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

    if (state.reducedMotion !== undefined) {
      this.reducedMotion = Boolean(state.reducedMotion);
    }
    if (state.highContrastHud !== undefined) {
      this.highContrastHud = Boolean(state.highContrastHud);
    }
    if (state.guiScale !== undefined && Number.isFinite(state.guiScale)) {
      this.guiScalePercent = Math.max(75, Math.min(150, Math.round(state.guiScale)));
    }
    if (state.keybinds !== undefined) {
      this.keybinds = sanitizeKeybinds(state.keybinds);
    }

    this.applyAccessibilityVisuals();
    this.syncAllUI();
  }

  public exportSettingsJson(): string {
    return JSON.stringify(
      {
        schemaVersion: 1,
        settings: this.getSettingsState()
      },
      null,
      2
    );
  }

  public importSettingsJson(raw: string): { ok: boolean; error?: string } {
    if (typeof raw !== 'string') {
      return { ok: false, error: 'Settings payload must be JSON text.' };
    }
    if (raw.length > 32 * 1024) {
      return { ok: false, error: 'Settings JSON exceeds 32 KB limit.' };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false, error: 'Invalid settings JSON format.' };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Settings JSON root must be an object.' };
    }

    const root = parsed as Record<string, unknown>;
    const candidateRaw =
      root.settings && typeof root.settings === 'object' && !Array.isArray(root.settings)
        ? (root.settings as Record<string, unknown>)
        : root;

    const sanitized: PersistedSettingsState = {};
    let recognizedCount = 0;

    const clampNum = (v: unknown, min: number, max: number, round = false): number | undefined => {
      if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
      const clamped = Math.max(min, Math.min(max, v));
      return round ? Math.round(clamped) : clamped;
    };

    const setBool = <K extends keyof PersistedSettingsState>(key: K) => {
      const val = candidateRaw[key];
      if (typeof val === 'boolean') {
        (sanitized as Record<string, unknown>)[key] = val;
        recognizedCount++;
      }
    };

    const setNum = <K extends keyof PersistedSettingsState>(
      key: K,
      min: number,
      max: number,
      round = true
    ) => {
      const clamped = clampNum(candidateRaw[key], min, max, round);
      if (clamped !== undefined) {
        (sanitized as Record<string, unknown>)[key] = clamped;
        recognizedCount++;
      }
    };

    if (
      typeof candidateRaw.resolution === 'string' &&
      /^[a-z0-9_-]{1,16}$/i.test(candidateRaw.resolution)
    ) {
      sanitized.resolution = candidateRaw.resolution;
      recognizedCount++;
    }
    if (
      typeof candidateRaw.graphicsPreset === 'string' &&
      /^[a-z0-9_-]{2,20}$/i.test(candidateRaw.graphicsPreset)
    ) {
      const lower = candidateRaw.graphicsPreset.toLowerCase();
      if (PRESET_ORDER.includes(lower as GraphicsPreset) || lower === 'balanced' || lower === 'fancy') {
        sanitized.graphicsPreset = normalizeGraphicsPreset(lower);
        recognizedCount++;
      }
    }
    if (
      typeof candidateRaw.graphicsVariant === 'string' &&
      GRAPHICS_VARIANT_ORDER.includes(candidateRaw.graphicsVariant as GraphicsVariant)
    ) {
      sanitized.graphicsVariant = candidateRaw.graphicsVariant as GraphicsVariant;
      recognizedCount++;
    }
    if (
      candidateRaw.toneMapping === 'aces' ||
      candidateRaw.toneMapping === 'reinhard' ||
      candidateRaw.toneMapping === 'off'
    ) {
      sanitized.toneMapping = candidateRaw.toneMapping;
      recognizedCount++;
    }
    if (
      candidateRaw.cloudQuality === 'off' ||
      candidateRaw.cloudQuality === 'fast' ||
      candidateRaw.cloudQuality === 'fancy'
    ) {
      sanitized.cloudQuality = candidateRaw.cloudQuality;
      recognizedCount++;
    }
    if (
      candidateRaw.touchMode === 'auto' ||
      candidateRaw.touchMode === 'on' ||
      candidateRaw.touchMode === 'off'
    ) {
      sanitized.touchMode = candidateRaw.touchMode;
      recognizedCount++;
    }
    if (candidateRaw.touchTapMode === 'place' || candidateRaw.touchTapMode === 'mine') {
      sanitized.touchTapMode = candidateRaw.touchTapMode;
      recognizedCount++;
    }

    setNum('renderScale', 0.25, 2.0, false);
    setNum('fov', 50, 120, true);
    setNum('renderDistance', 2, 20, true);
    setNum('targetFps', 0, 240, true);
    setNum('shadowRes', 256, 4096, true);
    setNum('exposurePercent', 50, 200, true);
    setNum('dayLengthMinutes', 1, 60, false);
    setNum('masterVolume', 0, 100, true);
    setNum('musicVolume', 0, 100, true);
    setNum('sfxVolume', 0, 100, true);
    setNum('weatherVolume', 0, 100, true);
    setNum('touchSensitivityPercent', 50, 200, true);
    setNum('guiScale', 75, 150, true);

    setBool('godRaysEnabled');
    setBool('bloomEnabled');
    setBool('smoothLighting');
    setBool('waterShimmer');
    setBool('fogEnabled');
    setBool('showFps');
    setBool('fastNights');
    setBool('autoStep');
    setBool('touchControlsEnabled');
    setBool('touchInvertPitch');
    setBool('touchPinchZoom');
    setBool('touchHaptics');
    setBool('reducedMotion');
    setBool('highContrastHud');

    if (
      candidateRaw.keybinds &&
      typeof candidateRaw.keybinds === 'object' &&
      !Array.isArray(candidateRaw.keybinds)
    ) {
      sanitized.keybinds = sanitizeKeybinds(candidateRaw.keybinds);
      recognizedCount++;
    }

    if (recognizedCount === 0) {
      return { ok: false, error: 'No recognized settings fields found in JSON.' };
    }

    this.applySettingsState(sanitized);
    this.notifyChanged();
    return { ok: true };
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

    this.batterySaverBtn?.addEventListener('click', () => {
      const nextFps = this.currentTargetFps > 0 && this.currentTargetFps <= 30 ? 0 : 30;
      this.currentTargetFps = nextFps;
      this.gameCallbacks?.setTargetFps(nextFps);
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    this.reducedMotionBtn?.addEventListener('click', () => {
      this.reducedMotion = !this.reducedMotion;
      this.applyAccessibilityVisuals();
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    this.highContrastBtn?.addEventListener('click', () => {
      this.highContrastHud = !this.highContrastHud;
      this.applyAccessibilityVisuals();
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    this.guiScaleSlider?.addEventListener('input', () => {
      if (!this.guiScaleSlider) return;
      const val = Math.max(75, Math.min(150, parseInt(this.guiScaleSlider.value, 10) || 100));
      this.guiScalePercent = val;
      if (this.guiScaleVal) this.guiScaleVal.textContent = `${val}%`;
      this.applyAccessibilityVisuals();
      this.notifyChanged();
    });

    this.resetKeybindsBtn?.addEventListener('click', () => {
      this.stopKeybindListening();
      this.keybinds = { ...DEFAULT_KEYBINDS };
      this.applyAccessibilityVisuals();
      this.syncAllUI();
      this.sounds.playClick();
      this.notifyChanged();
    });

    document.getElementById('controls-done-btn')?.addEventListener('click', () => {
      if (this.listeningAction) {
        this.stopKeybindListening();
        this.renderKeybindsEditor();
      }
    });

    this.exportSettingsBtn?.addEventListener('click', () => {
      const json = this.exportSettingsJson();
      this.sounds.playClick();
      try {
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'minecraft-web-settings.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        if (this.settingsIoStatusEl) {
          this.settingsIoStatusEl.textContent = 'Exported minecraft-web-settings.json';
        }
      } catch {
        if (this.settingsIoStatusEl) {
          this.settingsIoStatusEl.textContent = 'Settings JSON ready.';
        }
      }
    });

    this.importSettingsBtn?.addEventListener('click', () => {
      this.sounds.playClick();
      this.importSettingsInput?.click();
    });

    this.importSettingsInput?.addEventListener('change', async () => {
      const input = this.importSettingsInput;
      const file = input?.files?.[0];
      if (!file) return;
      try {
        if (file.size > 32 * 1024) {
          if (this.settingsIoStatusEl) {
            this.settingsIoStatusEl.textContent = 'Import failed: file exceeds 32 KB limit.';
          }
          return;
        }
        const text = await file.text();
        const res = this.importSettingsJson(text);
        if (this.settingsIoStatusEl) {
          this.settingsIoStatusEl.textContent = res.ok
            ? 'Imported settings JSON successfully.'
            : `Import failed: ${res.error ?? 'Invalid JSON'}`;
        }
      } finally {
        if (input) input.value = '';
      }
    });

    this.resetOptionsBtn?.addEventListener('click', () => {
      this.sounds.playClick();
      this.stopKeybindListening();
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
        touchHaptics: true,
        reducedMotion: false,
        highContrastHud: false,
        guiScale: 100,
        keybinds: { ...DEFAULT_KEYBINDS }
      });
      this.notifyChanged();
    });

    this.syncAllUI();
  }
}
