import * as THREE from 'three';
import { TextureAtlas } from './textures/TextureAtlas';
import { SoundManager } from './audio/SoundManager';
import { World } from './world/World';
import { MenuWorldPreloader } from './world/MenuWorldPreloader';
import { TerrainGenerator, BiomeType } from './world/TerrainGenerator';
import { CHUNK_VOLUME } from './world/Chunk';
import { Player } from './player/Player';
import { Controls, isEligibleMobileDevice } from './player/Controls';
import { Inventory } from './gameplay/Inventory';
import { CraftingManager } from './gameplay/Crafting';
import { BlockInteraction } from './gameplay/BlockInteraction';
import { DayNightCycle } from './gameplay/DayNightCycle';
import { HUD } from './ui/HUD';
import { DragDropManager } from './ui/DragDropManager';
import { InventoryGUI } from './ui/InventoryGUI';
import { DebugScreen } from './ui/DebugScreen';
import { PauseMenu } from './ui/PauseMenu';
import { MainMenu, WorldSaveMetadata } from './ui/MainMenu';
import { Chat } from './gameplay/Chat';
import { OptionsManager } from './ui/Options';
import { MobResourceCache, MobType } from './entities/Mob';
import { getSharedContactShadowResources } from './entities/MobTextures';
import { MobManager } from './entities/MobManager';
import { FurnaceManager } from './gameplay/FurnaceManager';
import { BrewingManager } from './gameplay/BrewingManager';
import { ChestManager } from './gameplay/ChestManager';
import { BedManager } from './gameplay/BedManager';
import { WeatherSystem } from './gameplay/WeatherSystem';
import { PotionManager } from './gameplay/PotionManager';
import { AdvancementManager } from './gameplay/Advancements';
import { DeathScreen } from './ui/DeathScreen';
import { Block, ItemId } from './world/BlockTypes';
import { RedstoneManager } from './gameplay/RedstoneManager';
import { RenderBackend } from './render/RenderBackend';
import { isExternalRelayUrl, parseLaunchParams } from './config/ShareLink';
import { RTXPipeline } from './shaders/RTXPipeline';
import { TradingGUI } from './ui/TradingGUI';
import { FurnaceGUI } from './ui/FurnaceGUI';
import { ChestGUI } from './ui/ChestGUI';
import { EnchantingGUI } from './ui/EnchantingGUI';
import { BrewingGUI } from './ui/BrewingGUI';
import { recordDiagnosticEvent } from './ui/ErrorOverlay';
import { SimulationClock } from './core/SimulationClock';
import type { SessionManager } from './multiplayer/SessionManager';
import type { RemotePlayerManager } from './multiplayer/RemotePlayerManager';
import type { VoiceManager } from './multiplayer/VoiceManager';
import { CoopCoordinator } from './multiplayer/CoopCoordinator';
import { AtmosphereController } from './render/AtmosphereController';
import type { WorkerDimension } from './world/ChunkWorker';
import {
  AdaptiveFpsGuardian,
  AdaptiveFrameTimeStats,
  AdaptiveQualityState,
  AnyGraphicsPreset,
  calculateRenderDimensions,
  detectRecommendedPreset,
  GRAPHICS_PRESET_CONFIGS,
  GRAPHICS_VARIANT_CONFIGS,
  GraphicsPreset,
  GraphicsVariant,
  normalizeGraphicsPreset,
  normalizeGraphicsVariant
} from './config/GraphicsSettings';
import { SplashSystem } from './gameplay/SplashSystem';
import { ParticleEmitterSystem } from './gameplay/ParticleEmitter';
import {
  CURRENT_SAVE_VERSION,
  migrateWorldState,
  rleDecode,
  rleEncode,
  SerializedDroppedItem,
  SerializedMob,
  SerializedVehicle,
  SerializedWorldState,
  WorldStorage
} from './persistence/WorldStorage';

export class Game {
  public canvas: HTMLCanvasElement;
  public renderBackend: RenderBackend;
  public renderer: THREE.WebGLRenderer;
  public scene: THREE.Scene;
  public camera: THREE.PerspectiveCamera;
  public rtxPipeline: RTXPipeline | null = null;
  private activeGraphicsPreset: GraphicsPreset = 'medium';
  private activeGraphicsVariant: GraphicsVariant = 'photoreal';
  private launchPresetOverride: GraphicsPreset | null = null;
  private launchVariantOverride: GraphicsVariant | null = null;
  private desiredBloomOverride: boolean | null = null;
  private desiredGodRaysOverride: boolean | null = null;
  private desiredExposure: number | null = null;

  public weatherSystem!: WeatherSystem;
  public splashSystem!: SplashSystem;
  public particleEmitter!: ParticleEmitterSystem;

  // Systems
  public sounds: SoundManager;
  public atlas!: TextureAtlas;
  public controls!: Controls;
  public world!: World;
  public player!: Player;
  public inventory!: Inventory;
  public crafting!: CraftingManager;
  public interaction!: BlockInteraction;
  public dayNight!: DayNightCycle;
  public mobManager!: MobManager;
  public potionManager!: PotionManager;
  public furnaceManager!: FurnaceManager;
  public brewingManager!: BrewingManager;
  public chestManager!: ChestManager;
  public bedManager!: BedManager;
  public redstoneManager!: RedstoneManager;

  // UI
  public dragDrop!: DragDropManager;
  public hud!: HUD;
  public inventoryGui!: InventoryGUI;
  public tradingGui: TradingGUI | null = null;
  public furnaceGui: FurnaceGUI | null = null;
  public chestGui: ChestGUI | null = null;
  public enchantingGui: EnchantingGUI | null = null;
  public brewingGui: BrewingGUI | null = null;

  public debugScreen!: DebugScreen;
  public pauseMenu!: PauseMenu;
  public mainMenu: MainMenu;
  public chat!: Chat;
  public options!: OptionsManager;
  public advancements!: AdvancementManager;
  public deathScreen!: DeathScreen;
  private readonly coop: CoopCoordinator;
  public get multiplayer(): SessionManager | null {
    return this.coop.multiplayer;
  }
  public get remotePlayers(): RemotePlayerManager | null {
    return this.coop.remotePlayers;
  }
  public get voice(): VoiceManager | null {
    return this.coop.voice;
  }

  private caveAmbienceTimer: number = 30.0;
  private biomeAmbienceTimer: number = 8.0;
  private autoSaveTimer: number = 30.0;
  private bootPromise: Promise<void>;
  private pendingLaunchMeta: WorldSaveMetadata | null = null;
  private pendingJoinRoom: { room: string; relay?: string } | null = null;
  private isBootReady: boolean = false;
  public isVistaRevealed: boolean = false;
  private isSavingWorld: boolean = false;
  private saveQueue: Promise<void> = Promise.resolve();
  private lastSaveErrorToastMs: number = 0;
  private storageCheckedOnce: boolean = false;
  private readonly fpsGuardian: AdaptiveFpsGuardian = new AdaptiveFpsGuardian();
  private lastAppliedCloudSteps: number = -1;
  private lastAppliedShadowRes: number = -1;
  private lastAppliedCutoutShadows: boolean | null = null;
  private lastAppliedSsrSteps: number = -1;
  private readonly rtxAdaptiveOptsScratch = {
    ssrEnabled: true,
    ssaoScale: 1.0,
    bloomRate: 1.0,
    halfResScale: 1.0
  };
  private isBenchmarkMode: boolean = false;
  private benchPresetOverride: string | null = null;
  private benchWarmupSec: number = 0;
  private benchElapsedSec: number = 0;
  private benchFramesMs: number[] = [];

  public isInGame: boolean = false;
  public currentWorldMeta: WorldSaveMetadata | null = null;
  public currentResolutionPreset: string = 'native';
  public currentRenderScale: number = 1.0;
  public targetFps: number = 0;
  public fogEnabled: boolean = true;
  public hudVisible: boolean = true;

  private fpsInterval: number = 0;
  private lastRenderTime: number = 0;
  private lastTime: number = 0;
  private simClock: SimulationClock = new SimulationClock(0.05, 4, 0.1);
  private pausedRenderDirty: boolean = true;
  private lastPausedRenderMs: number = 0;
  private pbrWarmupPromise: Promise<boolean> | null = null;
  private titlePanoramaAngle: number = 0.45;
  private titleWarmupFrames: number = 0;
  private titleWarmupElapsedMs: number = 0;
  private isPureTitleWorld: boolean = true;
  private isTransitioningWorld: boolean = false;
  private idleShaderWarmupStep: number = 0;
  private idleShaderWarmupDone: boolean = false;
  private warmupProbeMaterials: Map<string, THREE.Material> = new Map();
  private menuPreloader: MenuWorldPreloader | null = null;
  private tempLookDir: THREE.Vector3 = new THREE.Vector3();
  private titleCenter: THREE.Vector3 = new THREE.Vector3(0, 62, 0);
  private shaderZenithScratch: THREE.Color = new THREE.Color(0x4688e8);
  private shaderHorizonScratch: THREE.Color = new THREE.Color(0xb6dcff);
  private caveDarkScratch: THREE.Color = new THREE.Color(0x090b10);
  private readonly atmosphere: AtmosphereController = new AtmosphereController();
  private get currentUndergroundFactor(): number {
    return this.atmosphere.currentUndergroundFactor;
  }
  private shaderExtraScratch = {
    zenithColor: this.shaderZenithScratch,
    fogRange: 88.0,
    mistStrength: 0.35,
    rainIntensity: 0.0,
    wetness: 0.0,
    cloudOffset: new THREE.Vector2(),
    windStrength: 1.0
  };
  private ripplePosScratch: THREE.Vector3 = new THREE.Vector3();
  private lastBiomeBlockX: number = Number.NaN;
  private lastBiomeBlockZ: number = Number.NaN;
  private cachedAtmosBiome: BiomeType = BiomeType.PLAINS;
  public isV1LegacyMode: boolean = false;

  public setLegacyEditionMode(enabled: boolean) {
    this.isV1LegacyMode = enabled;
    this.mainMenu.setEditionBadge(enabled ? 'HORIZON v1.0.0' : 'HORIZON EDITION');
    if (enabled && this.world) {
      this.world.setHeldLight(false);
    }
  }

  constructor(
    canvas?: HTMLCanvasElement,
    sounds?: SoundManager,
    mainMenu?: MainMenu,
    initialPendingLaunch?: WorldSaveMetadata | null
  ) {
    this.canvas = canvas || (document.getElementById('webgl-canvas') as HTMLCanvasElement);

    // WebGL2 Renderer via RenderBackend seam: balanced direct ACES or HDR RTXPipeline when enabled
    this.renderBackend = new RenderBackend(this.canvas, isEligibleMobileDevice());
    this.renderer = this.renderBackend.renderer;
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(1);
    this.renderer.toneMappingExposure = 1.05;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x78a7ff, 0.0065);

    this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 900);
    this.camera.layers.enable(1);
    this.scene.add(this.camera);

    (window as any).game = this;

    this.sounds = sounds || new SoundManager();
    this.mainMenu = mainMenu || new MainMenu(this.sounds);
    this.mainMenu.attachSoundManager(this.sounds);
    this.pendingLaunchMeta = initialPendingLaunch ?? this.mainMenu.pendingWorldLaunch ?? null;
    this.mainMenu.onStartWorld = (meta: WorldSaveMetadata) => {
      if (!this.isBootReady) {
        this.pendingLaunchMeta = meta;
        return;
      }
      return this.startWorld(meta);
    };
    this.mainMenu.onPlayV1Local = () => {
      const v1Meta: WorldSaveMetadata = {
        id: '__v1_milestone__',
        name: 'Horizon v1.0.0',
        seed: 2026,
        gameMode: 'survival',
        worldType: 'default',
        lastPlayed: Date.now()
      };
      this.setLegacyEditionMode(true);
      this.mainMenu.hideTitleScreen();
      if (!this.isBootReady) {
        this.pendingLaunchMeta = v1Meta;
        return;
      }
      void this.startWorld(v1Meta);
    };
    this.mainMenu.onDeleteWorld = (worldId: string) => {
      this.menuPreloader?.invalidate(worldId);
      void WorldStorage.deleteWorld(worldId);
    };
    this.mainMenu.onPreloadHint = (meta: WorldSaveMetadata) => {
      if (!this.isBootReady || this.isInGame || this.isBenchmarkMode) return;
      this.ensureMenuPreloader().scheduleCandidate(meta, 40);
    };
    this.mainMenu.onHostRoom = (opts) => this.coop.hostFromMenu(opts);
    this.mainMenu.onJoinRoom = (opts) => this.joinCoopRoom(opts);
    this.mainMenu.onToggleFullscreen = () => {
      void this.handleFullscreenToggle();
    };
    this.mainMenu.onToggleOrientation = () => {
      void this.handleOrientationToggle();
    };

    const gameRef = this;
    this.coop = new CoopCoordinator({
      get scene() { return gameRef.scene; },
      get camera() { return gameRef.camera; },
      get atlas() { return gameRef.atlas; },
      get world() { return gameRef.world; },
      get player() { return gameRef.player; },
      get inventory() { return gameRef.inventory; },
      get interaction() { return gameRef.interaction; },
      get mobManager() { return gameRef.mobManager; },
      get redstoneManager() { return gameRef.redstoneManager; },
      get chestManager() { return gameRef.chestManager; },
      get furnaceManager() { return gameRef.furnaceManager; },
      get brewingManager() { return gameRef.brewingManager; },
      get dayNight() { return gameRef.dayNight; },
      get weatherSystem() { return gameRef.weatherSystem; },
      get hud() { return gameRef.hud; },
      get pauseMenu() { return gameRef.pauseMenu; },
      get mainMenu() { return gameRef.mainMenu; },
      get chat() { return gameRef.chat; },
      get sounds() { return gameRef.sounds; },
      get chestGui() { return gameRef.chestGui; },
      get furnaceGui() { return gameRef.furnaceGui; },
      get brewingGui() { return gameRef.brewingGui; },
      get isInGame() { return gameRef.isInGame; },
      get isBootReady() { return gameRef.isBootReady; },
      get bootPromise() { return gameRef.bootPromise; },
      get currentWorldMeta() { return gameRef.currentWorldMeta; },
      get activeGraphicsPreset() { return gameRef.activeGraphicsPreset; },
      get activeGraphicsVariant() { return gameRef.activeGraphicsVariant; },
      get tempLookDir() { return gameRef.tempLookDir; },
      startWorld: (meta) => this.startWorld(meta),
      quitToTitle: () => this.quitToTitle(),
      syncManagersDimension: (dim) => this.syncManagersDimension(dim)
    });

    this.bootPromise = Promise.resolve().then(() => this.bootstrapAsync());
  }

  private async bootstrapAsync(): Promise<void> {
    if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
      const parsed = parseLaunchParams(window.location.search);
      if (parsed.edition === 'v1.0') {
        this.setLegacyEditionMode(true);
      }
      if (parsed.room) {
        this.pendingJoinRoom = { room: parsed.room, relay: parsed.relay };
      }
      if (parsed.bench) {
        this.isBenchmarkMode = true;
        this.benchPresetOverride = parsed.preset || null;
        this.pendingLaunchMeta = {
          id: '__bench__',
          name: 'Horizon Benchmark',
          seed: 2026,
          gameMode: 'creative',
          worldType: 'default',
          lastPlayed: Date.now()
        };
      } else {
        if (parsed.preset) {
          this.launchPresetOverride = parsed.preset;
        }
        if (parsed.variant) {
          this.launchVariantOverride = parsed.variant;
        }
        if (parsed.seed !== undefined && !this.pendingLaunchMeta && !this.pendingJoinRoom) {
          this.pendingLaunchMeta = this.mainMenu.ensureSharedWorldMeta({
            seed: parsed.seed,
            name: parsed.name,
            gameMode: parsed.gameMode,
            worldType: parsed.worldType
          });
        } else if (parsed.edition === 'v1.0' && !this.pendingLaunchMeta && !this.pendingJoinRoom) {
          this.pendingLaunchMeta = {
            id: '__v1_milestone__',
            name: 'Horizon v1.0.0',
            seed: 2026,
            gameMode: parsed.gameMode || 'survival',
            worldType: parsed.worldType || 'default',
            lastPlayed: Date.now()
          };
        }
      }
    }

    if (!this.pendingLaunchMeta && this.mainMenu.pendingWorldLaunch) {
      this.pendingLaunchMeta = this.mainMenu.pendingWorldLaunch;
    }

    this.mainMenu.setBootProgress(42, 'Synthesizing PBR Textures & Audio...');
    this.initSystems();
    this.initEvents();
    this.loadPersistedOptions();
    if (this.isBenchmarkMode && this.benchPresetOverride) {
      this.setGraphicsPreset(this.benchPresetOverride as AnyGraphicsPreset, false, true);
    } else if (this.launchPresetOverride) {
      this.setGraphicsPreset(this.launchPresetOverride, false, true);
    }
    if (this.launchVariantOverride) {
      this.setGraphicsVariant(this.launchVariantOverride);
    }
    this.applyResolution(this.currentResolutionPreset, this.currentRenderScale);
    if (
      !this.atlas.isPbrReady &&
      this.activeGraphicsPreset !== 'potato' &&
      this.activeGraphicsPreset !== 'low' &&
      this.world.hasActiveWorkers()
    ) {
      void this.warmupAtlasPbr();
      // Yield one macrotask so newly spawned ChunkWorkers start fetching modules before synchronous spawn/render work
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }

    const activeCfg = GRAPHICS_PRESET_CONFIGS[this.activeGraphicsPreset];
    if (activeCfg?.pipelineEnabled && !this.rtxPipeline) {
      this.ensureRtxPipeline();
    }

    const hasAutoLaunch = Boolean(this.pendingJoinRoom || this.pendingLaunchMeta);
    if (!hasAutoLaunch) {
      this.mainMenu.setBootProgress(78, 'Building 3D Title Vista...');
      this.setupTitleVista();
    } else {
      this.mainMenu.setBootProgress(88, this.pendingJoinRoom ? 'Connecting to Co-op Room...' : 'Launching World...');
    }
    this.isBootReady = true;

    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && typeof performance !== 'undefined') {
      const urls = Array.from(
        new Set(
          performance
            .getEntriesByType('resource')
            .map((e) => e.name)
            .filter((u) => u.includes('/assets/') || u.includes('/fonts/'))
        )
      );
      if (urls.length > 0) {
        void navigator.serviceWorker.ready
          .then((reg) => reg.active?.postMessage({ type: 'CACHE_URLS', urls }))
          .catch(() => {});
      }
    }

    if (this.pendingJoinRoom) {
      const { room, relay } = this.pendingJoinRoom;
      this.pendingJoinRoom = null;
      this.isVistaRevealed = true;
      const origin = typeof window !== 'undefined' ? window.location?.origin : undefined;
      if (relay && isExternalRelayUrl(relay, origin)) {
        this.setupTitleVista();
        this.revealCanvasVista();
        this.mainMenu.dismissBootSplash();
        this.mainMenu.showTitleScreen();
        this.mainMenu.openMultiplayerModal(
          room,
          relay,
          'Custom relay link — verify you trust this relay server before joining.'
        );
      } else {
        try {
          await this.joinCoopRoom({
            roomCode: room,
            playerName: this.mainMenu.getPreferredPlayerName(),
            relayUrl: relay
          });
          this.mainMenu.dismissBootSplash();
        } catch (err) {
          this.setupTitleVista();
          this.revealCanvasVista();
          this.mainMenu.dismissBootSplash();
          this.mainMenu.showTitleScreen();
          this.mainMenu.openMultiplayerModal(
            room,
            relay,
            err instanceof Error ? err.message : `Could not reach room ${room}`
          );
        }
      }
    } else if (this.pendingLaunchMeta) {
      const launch = this.pendingLaunchMeta;
      this.pendingLaunchMeta = null;
      this.isVistaRevealed = true;
      this.mainMenu.hideTitleScreen();
      await this.startWorld(launch);
      this.mainMenu.dismissBootSplash();
    }

    this.startLoop();
  }

  private ensureRtxPipeline(): RTXPipeline {
    if (this.rtxPipeline) return this.rtxPipeline;
    const pipe = new RTXPipeline(this.renderer, this.scene, this.camera);
    pipe.onOpaqueSnapshot = (snap) => {
      this.world?.updateOpaqueSnapshot?.(snap);
    };
    this.rtxPipeline = pipe;
    const preset = this.activeGraphicsPreset || this.options?.currentGraphicsPreset || 'medium';
    pipe.setGraphicsPreset(preset);
    pipe.setGraphicsVariant(this.activeGraphicsVariant);
    if (pipe.isEnabled) {
      this.renderer.toneMapping = THREE.NoToneMapping;
      this.renderer.toneMappingExposure = 1.0;
    }
    if (this.desiredBloomOverride !== null && pipe.bloomEnabled !== this.desiredBloomOverride) {
      pipe.toggleBloom();
    }
    if (this.desiredGodRaysOverride !== null && pipe.godRaysEnabled !== this.desiredGodRaysOverride) {
      pipe.toggleGodRays();
    }
    if (this.desiredExposure !== null && pipe.gradingPass?.uniforms?.exposure) {
      pipe.gradingPass.uniforms.exposure.value = this.desiredExposure;
    }
    const dims = calculateRenderDimensions(
      this.currentResolutionPreset,
      this.currentRenderScale,
      window.innerWidth,
      window.innerHeight,
      window.devicePixelRatio || 1,
      isEligibleMobileDevice() ? 1.0 : (GRAPHICS_PRESET_CONFIGS[preset]?.maxDpr ?? 1.25)
    );
    pipe.setSize(dims.width, dims.height);
    return pipe;
  }

  private ensureTradingGui(): TradingGUI {
    if (!this.tradingGui) {
      this.tradingGui = new TradingGUI(this.player, this.inventory, this.atlas, this.sounds, this.dragDrop);
      this.tradingGui.advancements = this.advancements;
    }
    return this.tradingGui;
  }

  private ensureFurnaceGui(): FurnaceGUI {
    if (!this.furnaceGui) {
      this.furnaceGui = new FurnaceGUI(
        this.player,
        this.inventory,
        this.furnaceManager,
        this.atlas,
        this.sounds,
        this.dragDrop
      );
      this.furnaceGui.advancements = this.advancements;
    }
    return this.furnaceGui;
  }

  private ensureChestGui(): ChestGUI {
    if (!this.chestGui) {
      this.chestGui = new ChestGUI(
        this.player,
        this.inventory,
        this.chestManager,
        this.atlas,
        this.sounds,
        this.dragDrop
      );
    }
    return this.chestGui;
  }

  private ensureEnchantingGui(): EnchantingGUI {
    if (!this.enchantingGui) {
      this.enchantingGui = new EnchantingGUI(
        this.player,
        this.inventory,
        this.atlas,
        this.interaction.enchantingManager,
        this.dragDrop
      );
    }
    return this.enchantingGui;
  }

  private ensureBrewingGui(): BrewingGUI {
    if (!this.brewingGui) {
      this.brewingGui = new BrewingGUI(
        this.player,
        this.inventory,
        this.brewingManager,
        this.atlas,
        this.sounds,
        this.dragDrop
      );
    }
    return this.brewingGui;
  }

  private disposeWarmupProbeMaterials(): void {
    for (const mat of this.warmupProbeMaterials.values()) {
      mat.dispose();
    }
    this.warmupProbeMaterials.clear();
  }

  private patchWarmupEntityMaterial<T extends THREE.Material>(mat: T): T {
    if (this.world?.patchEntityMaterial) {
      return this.world.patchEntityMaterial(mat);
    }
    return mat;
  }

  private createWarmupProbeGeometry(includeWaterAttr: boolean = false): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1], 3));
    if (includeWaterAttr) {
      geo.setAttribute('aIsWater', new THREE.Float32BufferAttribute([0, 0, 0], 1));
    }
    return geo;
  }

  private getIdleShaderProbeSpec(index: number): {
    key: string;
    build: () => THREE.Material | null;
    includeWaterAttr?: boolean;
    keepPersistent?: boolean;
  } | null {
    switch (index) {
      case 0:
        return {
          key: 'std-map',
          build: () =>
            this.patchWarmupEntityMaterial(
              new THREE.MeshStandardMaterial({
                map: this.atlas?.texture,
                roughness: 0.78,
                metalness: 0.02
              })
            )
        };
      case 1:
        return {
          key: 'std-map-emissive',
          build: () =>
            this.patchWarmupEntityMaterial(
              new THREE.MeshStandardMaterial({
                map: this.atlas?.texture,
                emissiveMap: this.atlas?.emissiveTexture,
                emissive: new THREE.Color(0xffaa33),
                emissiveIntensity: 1.5,
                roughness: 0.15
              })
            )
        };
      case 2:
        return {
          key: 'std-map-vcol',
          build: () =>
            this.patchWarmupEntityMaterial(
              new THREE.MeshStandardMaterial({
                map: this.atlas?.texture,
                vertexColors: true,
                roughness: 0.7,
                metalness: 0.2,
                emissive: new THREE.Color(0x9b4dff),
                emissiveIntensity: 0.35
              })
            )
        };
      case 3:
        return {
          key: 'std-vcol',
          build: () =>
            this.patchWarmupEntityMaterial(
              new THREE.MeshStandardMaterial({
                vertexColors: true,
                roughness: 0.4,
                metalness: 0.15
              })
            )
        };
      case 4:
        return {
          key: 'std-color',
          build: () =>
            this.patchWarmupEntityMaterial(
              new THREE.MeshStandardMaterial({
                color: 0xffffff,
                roughness: 0.8
              })
            )
        };
      case 5:
        return {
          key: 'mob-map',
          build: () =>
            this.patchWarmupEntityMaterial(
              new THREE.MeshLambertMaterial({
                map: this.atlas?.texture
              })
            )
        };
      case 6:
        return {
          key: 'mob-color',
          build: () =>
            this.patchWarmupEntityMaterial(
              new THREE.MeshLambertMaterial({
                color: 0xffffff
              })
            )
        };
      case 7:
        return {
          key: 'mob-color-vcol',
          build: () =>
            this.patchWarmupEntityMaterial(
              new THREE.MeshLambertMaterial({
                color: 0xffffff,
                vertexColors: true
              })
            )
        };
      case 8:
        return {
          key: 'mob-color-trans',
          build: () =>
            this.patchWarmupEntityMaterial(
              new THREE.MeshLambertMaterial({
                color: 0xffffff,
                transparent: true,
                opacity: 0.78
              })
            )
        };
      case 9:
        return {
          key: 'mob-map-trans-dbl',
          build: () =>
            this.patchWarmupEntityMaterial(
              new THREE.MeshLambertMaterial({
                map: this.atlas?.texture,
                transparent: true,
                side: THREE.DoubleSide,
                forceSinglePass: true
              })
            )
        };
      case 10:
        return {
          key: 'contact-shadow',
          build: () => getSharedContactShadowResources().mat,
          keepPersistent: true
        };
      case 11:
        return {
          key: 'distant-lod',
          build: () =>
            (this.world?.lodManager?.lodRadiusChunks ?? 0) > 0
              ? (this.world?.getLodMaterial?.() ?? null)
              : null,
          includeWaterAttr: true,
          keepPersistent: true
        };
      case 12:
        return {
          key: 'basic-opaque',
          build: () => new THREE.MeshBasicMaterial({ color: 0xffffff })
        };
      case 13:
        return {
          key: 'basic-trans',
          build: () =>
            new THREE.MeshBasicMaterial({
              color: 0xffffff,
              transparent: true,
              opacity: 0.9,
              depthWrite: false
            })
        };
      default:
        return null;
    }
  }

  public stepIdleShaderWarmup(): boolean {
    if (this.idleShaderWarmupDone) return true;
    if (
      this.isInGame ||
      !this.isVistaRevealed ||
      this.isTransitioningWorld ||
      this.mainMenu?.pendingWorldLaunch
    ) {
      return false;
    }

    const renderer = this.renderer as THREE.WebGLRenderer & {
      compile?: (scene: THREE.Object3D, camera: THREE.Camera, targetScene?: THREE.Scene | null) => unknown;
    };

    if (!renderer || !this.scene || !this.camera || typeof renderer.compile !== 'function') {
      this.idleShaderWarmupDone = true;
      return true;
    }

    if (this.idleShaderWarmupStep === 0) {
      this.idleShaderWarmupStep = 1;
      try {
        renderer.compile(this.scene, this.camera);
      } catch {
        // Ignore shader compile errors on headless/mock WebGL contexts
      }
      return false;
    }

    const spec = this.getIdleShaderProbeSpec(this.idleShaderWarmupStep - 1);
    this.idleShaderWarmupStep++;

    if (spec) {
      let mat = spec.keepPersistent ? spec.build() : (this.warmupProbeMaterials.get(spec.key) ?? null);
      if (!mat) {
        mat = spec.build();
        if (mat && !spec.keepPersistent) {
          this.warmupProbeMaterials.set(spec.key, mat);
        }
      }
      if (mat) {
        const geo = this.createWarmupProbeGeometry(Boolean(spec.includeWaterAttr));
        const probe = new THREE.Mesh(geo, mat);
        try {
          renderer.compile(probe, this.camera, this.scene);
        } catch {
          // Ignore shader compile errors on headless/mock WebGL contexts
        } finally {
          geo.dispose();
        }
      }
    }

    if (this.idleShaderWarmupStep > 14) {
      this.idleShaderWarmupDone = true;
      return true;
    }
    return false;
  }

  private ensureMenuPreloader(): MenuWorldPreloader {
    if (this.menuPreloader) return this.menuPreloader;
    this.menuPreloader = new MenuWorldPreloader({
      getActiveWorld: () => this.world,
      isInGame: () => this.isInGame,
      isTitleVistaRevealed: () => this.isVistaRevealed,
      isPureTitleWorld: () => this.isPureTitleWorld,
      getConfiguredRenderDistance: () => this.options?.currentRenderDistance || 5,
      getSmoothLighting: () => this.options?.smoothLighting ?? true,
      loadWorldState: (worldId: string) => WorldStorage.loadWorld(worldId),
      onStatusChange: (status) => {
        if (this.isInGame || !this.isVistaRevealed) return;
        if (status.state === 'preloading') {
          this.mainMenu.setVistaWarmupStatus(true, status.label || 'Preloading World...', { keepPillVisible: true });
        } else if (status.state === 'ready') {
          this.mainMenu.setVistaWarmupStatus(true, 'World Ready');
        }
      }
    });
    return this.menuPreloader;
  }

  private scheduleMenuWorldPreload(delayMs: number = 90) {
    if (this.isInGame || this.isBenchmarkMode) return;
    const candidate = this.mainMenu.getPrimaryLaunchCandidate();
    this.ensureMenuPreloader().scheduleCandidate(candidate, delayMs);
  }

  private lastAppliedRenderWidth: number = 0;
  private lastAppliedRenderHeight: number = 0;
  private lastAppliedAspect: number = 0;

  public applyResolution(preset: string, scale: number): { width: number; height: number } {
    const activePreset = this.options?.currentGraphicsPreset || 'medium';
    const maxDpr = isEligibleMobileDevice() ? 1.0 : (GRAPHICS_PRESET_CONFIGS[activePreset]?.maxDpr ?? 1.25);
    const dimensions = calculateRenderDimensions(
      preset,
      scale,
      window.innerWidth,
      window.innerHeight,
      window.devicePixelRatio || 1,
      maxDpr
    );
    this.currentResolutionPreset = dimensions.preset;
    this.currentRenderScale = dimensions.scale;

    const aspect = Math.max(0.1, window.innerWidth / Math.max(1, window.innerHeight));
    if (Math.abs(this.lastAppliedAspect - aspect) > 1e-4) {
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
      this.lastAppliedAspect = aspect;
    }

    if (
      this.lastAppliedRenderWidth !== dimensions.width ||
      this.lastAppliedRenderHeight !== dimensions.height
    ) {
      this.lastAppliedRenderWidth = dimensions.width;
      this.lastAppliedRenderHeight = dimensions.height;
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(dimensions.width, dimensions.height, false);
      if (this.rtxPipeline) {
        this.rtxPipeline.setSize(dimensions.width, dimensions.height);
      }
      if (this.debugScreen) {
        this.debugScreen.setResolutionInfo(dimensions.preset, dimensions.scale, dimensions.width, dimensions.height);
      }
    }

    this.pausedRenderDirty = true;
    return { width: dimensions.width, height: dimensions.height };
  }

  public warmupAtlasPbr(): Promise<boolean> {
    if (this.atlas.isPbrReady) return Promise.resolve(false);
    if (this.activeGraphicsPreset === 'potato' || this.activeGraphicsPreset === 'low') {
      return Promise.resolve(false);
    }
    if (this.pbrWarmupPromise) return this.pbrWarmupPromise;
    if (!this.world?.hasActiveWorkers()) {
      const applied = this.atlas.ensurePbrMaps();
      if (applied) {
        this.pausedRenderDirty = true;
      }
      return Promise.resolve(applied);
    }
    const targetWorld = this.world;
    const promise = this.atlas
      .ensurePbrMapsAsync(
        (input) =>
          new Promise<Awaited<ReturnType<typeof targetWorld.requestExternalAtlasPbr>>>((resolve) => {
            let settled = false;
            const timer = setTimeout(() => {
              if (!settled) {
                settled = true;
                resolve(null);
              }
            }, 2000);
            void targetWorld.requestExternalAtlasPbr(input).then(
              (res) => {
                if (!settled) {
                  settled = true;
                  clearTimeout(timer);
                  resolve(res);
                }
              },
              () => {
                if (!settled) {
                  settled = true;
                  clearTimeout(timer);
                  resolve(null);
                }
              }
            );
          })
      )
      .then((applied) => {
        if (applied) {
          this.pausedRenderDirty = true;
        }
        return applied;
      })
      .finally(() => {
        if (this.pbrWarmupPromise === promise) {
          this.pbrWarmupPromise = null;
        }
      });
    this.pbrWarmupPromise = promise;
    return promise;
  }

  public setGraphicsPreset(
    preset: AnyGraphicsPreset,
    preserveManualOverride: boolean = false,
    skipPbrEnsure: boolean = false
  ) {
    const normalized = normalizeGraphicsPreset(preset);
    this.activeGraphicsPreset = normalized;
    this.desiredExposure = null;
    this.idleShaderWarmupStep = 0;
    this.idleShaderWarmupDone = false;
    const cfg = GRAPHICS_PRESET_CONFIGS[normalized];
    const vCfg = GRAPHICS_VARIANT_CONFIGS[this.activeGraphicsVariant];

    this.renderer.shadowMap.enabled = cfg.shadowResolution > 0;
    this.renderer.shadowMap.type = (normalized === 'high' || normalized === 'ultra' || normalized === 'cinematic')
      ? THREE.PCFSoftShadowMap
      : THREE.PCFShadowMap;
    this.dayNight.setShadowResolution(cfg.shadowResolution);
    this.dayNight.setShadowFrustum(cfg.shadowFrustum);
    this.dayNight.setCsmEnabled(cfg.csmEnabled);
    this.dayNight.invalidateFarCascade?.();
    this.dayNight.setCloudQuality(cfg.cloudQuality);
    this.dayNight.setCloudSteps?.(cfg.cloudSteps);
    this.dayNight.setRealisticClouds(vCfg.realisticClouds && normalized !== 'potato' && normalized !== 'low');
    this.mobManager?.setMobCapForPreset(normalized);
    if (this.isInGame) {
      this.world.renderDistance = cfg.renderDistance;
      this.world.pruneChunksOutsideRenderDistance?.(this.player?.position.x, this.player?.position.z);
    }
    const shouldWarmupPbr = !skipPbrEnsure && normalized !== 'potato' && normalized !== 'low';
    this.world.setGraphicsPreset(normalized, {
      skipPbrEnsure: skipPbrEnsure || this.world.hasActiveWorkers()
    });
    if (shouldWarmupPbr && !this.atlas.isPbrReady) {
      void this.warmupAtlasPbr();
    }
    this.world.setGraphicsVariant(this.activeGraphicsVariant, normalized);
    this.world.setCutoutShadows(cfg.cutoutShadows);
    this.lastAppliedShadowRes = cfg.shadowResolution;
    this.lastAppliedCloudSteps = cfg.cloudSteps;
    this.lastAppliedCutoutShadows = cfg.cutoutShadows;
    this.lastAppliedSsrSteps = cfg.ssrSteps;
    this.rtxAdaptiveOptsScratch.ssrEnabled = true;
    this.rtxAdaptiveOptsScratch.ssaoScale = 1.0;
    this.rtxAdaptiveOptsScratch.bloomRate = 1.0;
    this.rtxAdaptiveOptsScratch.halfResScale = 1.0;
    this.player?.setDynamicTorchEnabled(cfg.dynamicLightCount > 0);
    this.fpsGuardian.configure(normalized, this.currentRenderScale, preserveManualOverride);
    if (this.isBenchmarkMode) {
      this.fpsGuardian.setManualOverride(true, 1.0);
    }

    if (cfg.pipelineEnabled) {
      this.desiredBloomOverride = null;
      this.desiredGodRaysOverride = null;
      const pipe = this.ensureRtxPipeline();
      pipe.setGraphicsPreset(normalized);
      pipe.setGraphicsVariant(this.activeGraphicsVariant);
      pipe.setAdaptiveQuality(this.rtxAdaptiveOptsScratch);
      this.renderer.toneMapping = THREE.NoToneMapping;
      this.renderer.toneMappingExposure = 1.0;
    } else {
      this.rtxPipeline?.setGraphicsPreset(normalized);
      this.rtxPipeline?.setGraphicsVariant(this.activeGraphicsVariant);
      this.rtxPipeline?.setAdaptiveQuality(this.rtxAdaptiveOptsScratch);
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = cfg.exposure * vCfg.exposureMult;
    }

    if (this.options) {
      if (this.options.currentGraphicsPreset !== normalized) {
        this.options.currentGraphicsPreset = normalized;
        this.options.syncAllUI();
      }
      this.applyResolution(this.currentResolutionPreset, this.currentRenderScale);
    }
    this.pausedRenderDirty = true;
  }

  public setGraphicsVariant(variant: GraphicsVariant | string) {
    const normalized = normalizeGraphicsVariant(variant);
    this.activeGraphicsVariant = normalized;
    const vCfg = GRAPHICS_VARIANT_CONFIGS[normalized];
    const pCfg = GRAPHICS_PRESET_CONFIGS[this.activeGraphicsPreset];

    const allowVolumetric = vCfg.realisticClouds && this.activeGraphicsPreset !== 'potato' && this.activeGraphicsPreset !== 'low';
    this.dayNight.setRealisticClouds(allowVolumetric);
    this.world.setGraphicsVariant(normalized, this.activeGraphicsPreset);
    this.rtxPipeline?.setGraphicsVariant(normalized);

    if (!pCfg.pipelineEnabled) {
      this.renderer.toneMappingExposure =
        this.desiredExposure !== null ? this.desiredExposure : pCfg.exposure * vCfg.exposureMult;
    }

    if (this.debugScreen) {
      this.debugScreen.variantLabel = normalized;
    }
    if (this.options && this.options.currentGraphicsVariant !== normalized) {
      this.options.currentGraphicsVariant = normalized;
      this.options.syncAllUI?.();
    }
    this.pausedRenderDirty = true;
  }

  public setExposure(val: number) {
    this.desiredExposure = val;
    if (this.rtxPipeline?.isEnabled) {
      this.renderer.toneMappingExposure = 1.0;
      if (this.rtxPipeline.gradingPass?.uniforms?.exposure) {
        this.rtxPipeline.gradingPass.uniforms.exposure.value = val;
      }
    } else {
      this.renderer.toneMappingExposure = val;
    }
    this.pausedRenderDirty = true;
  }

  public setToneMapping(mode: 'aces' | 'reinhard' | 'off') {
    if (this.rtxPipeline?.isEnabled) {
      this.renderer.toneMapping = THREE.NoToneMapping;
      this.pausedRenderDirty = true;
      return;
    }
    if (mode === 'aces') {
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    } else if (mode === 'reinhard') {
      this.renderer.toneMapping = THREE.ReinhardToneMapping;
    } else {
      this.renderer.toneMapping = THREE.NoToneMapping;
    }
    this.pausedRenderDirty = true;
  }

  public setTargetFps(fps: number) {
    this.targetFps = fps;
    this.fpsInterval = fps > 0 ? 1000 / fps : 0;
    this.fpsGuardian.setTargetFps(fps);
  }

  public getAdaptiveQualityState(): AdaptiveQualityState {
    return this.fpsGuardian.getQualityState();
  }

  public getAdaptiveFrameTimeStats(): AdaptiveFrameTimeStats {
    return this.fpsGuardian.getFrameTimeStats();
  }

  private applyAdaptiveQualityState(state: AdaptiveQualityState): void {
    const cfg = GRAPHICS_PRESET_CONFIGS[this.activeGraphicsPreset];

    const nextCloudSteps = Math.max(0, Math.round(cfg.cloudSteps * state.cloudStepsScale));
    if (nextCloudSteps !== this.lastAppliedCloudSteps) {
      this.lastAppliedCloudSteps = nextCloudSteps;
      this.dayNight.setCloudSteps?.(nextCloudSteps);
    }

    const nextShadowRes =
      cfg.shadowResolution > 0
        ? Math.max(256, Math.round(cfg.shadowResolution * state.shadowResScale))
        : 0;
    if (
      nextShadowRes !== this.lastAppliedShadowRes &&
      this.dayNight.shadowResolution !== nextShadowRes
    ) {
      this.lastAppliedShadowRes = nextShadowRes;
      this.dayNight.setShadowResolution(nextShadowRes);
    } else {
      this.lastAppliedShadowRes = nextShadowRes;
    }

    const nextCutoutShadows = cfg.cutoutShadows && state.cutoutShadowsAllowed;
    if (nextCutoutShadows !== this.lastAppliedCutoutShadows) {
      this.lastAppliedCutoutShadows = nextCutoutShadows;
      this.world.setCutoutShadows(nextCutoutShadows);
    }

    const nextSsrSteps = cfg.ssrEnabled
      ? Math.max(0, Math.round(cfg.ssrSteps * state.ssrStepsScale))
      : 0;
    if (nextSsrSteps !== this.lastAppliedSsrSteps) {
      this.lastAppliedSsrSteps = nextSsrSteps;
      (
        this.world as World & { setAdaptiveSsrSteps?: (steps: number) => void }
      ).setAdaptiveSsrSteps?.(nextSsrSteps);
    }

    if (this.rtxPipeline) {
      const opts = this.rtxAdaptiveOptsScratch;
      opts.ssrEnabled = state.ssrStepsScale > 0;
      opts.ssaoScale = state.tier === 0 ? 1.0 : state.tier === 1 ? 0.85 : 0.0;
      opts.bloomRate = state.tier === 0 ? 1.0 : state.tier === 1 ? 0.75 : 0.0;
      opts.halfResScale = state.tier === 0 ? 1.0 : state.tier === 1 ? 0.65 : 0.5;
      this.rtxPipeline.setAdaptiveQuality(opts);
    }
    this.pausedRenderDirty = true;
  }

  public setFogEnabled(enabled: boolean) {
    this.fogEnabled = enabled;
    if (!enabled) {
      this.scene.fog = null;
    } else if (!this.scene.fog) {
      this.scene.fog = new THREE.FogExp2(0x78a7ff, 0.0065);
    }
    this.pausedRenderDirty = true;
  }

  public setAutoStep(enabled: boolean) {
    if (this.player) {
      this.player.autoStep = enabled;
    }
  }

  public showSystemToast(message: string) {
    if (this.player) {
      this.player.showToast(message);
      return;
    }
    if (typeof document === 'undefined') return;
    let el = document.getElementById('camera-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'camera-toast';
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.classList.add('visible');
    window.setTimeout(() => {
      el?.classList.remove('visible');
    }, 2600);
  }

  private syncFullscreenUI(active: boolean) {
    this.mainMenu?.syncFullscreenState(active);
    this.pauseMenu?.syncFullscreenState(active);
    this.options?.syncFullscreenState(active);
    this.hud?.syncFullscreenState(active);
  }

  private syncOrientationUI(locked: boolean) {
    this.mainMenu?.syncOrientationState(locked);
    this.pauseMenu?.syncOrientationState(locked);
    this.options?.syncOrientationState(locked);
    this.hud?.syncOrientationState(locked);
  }

  public async handleFullscreenToggle() {
    if (!this.controls) return;
    await this.controls.toggleFullscreen();
  }

  public async handleOrientationToggle() {
    if (!this.controls) return;
    await this.controls.toggleOrientationLock();
  }

  public toggleFullscreen() {
    void this.handleFullscreenToggle();
  }

  public captureScreenshot() {
    if (this.rtxPipeline?.isEnabled) {
      this.rtxPipeline.render(0);
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    try {
      const dataUrl = this.canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `minecraft-horizon-${Date.now()}.png`;
      a.click();
      this.player?.showToast('Screenshot saved!');
    } catch {
      this.player?.showToast('Screenshot failed');
    }
  }

  private wireEntityMaterials() {
    const patchMat = (mat: THREE.Material) => this.world.patchEntityMaterial(mat);
    MobResourceCache.forEachMaterial(patchMat);
    MobResourceCache.onMaterialCreated = patchMat;
    this.player.playerModel.patchMaterials(patchMat);
    this.player.patchMaterials(patchMat);
    this.remotePlayers?.setMaterialPatcher(patchMat);
  }

  private initSystems() {
    this.initCoreSystems();
    this.initUiManagers();
    this.initContainerAndGameplayCallbacks();
    this.initControlAndMenuCallbacks();
  }

  private initCoreSystems() {
    this.atlas = new TextureAtlas({ deferPbr: true });
    this.controls = new Controls(this.canvas);
    this.crafting = new CraftingManager();
    this.inventory = new Inventory();

    // Seed 2026 (or already-queued launch target) creates terrain around spawn cleanly
    const initialSeed = this.pendingLaunchMeta?.seed ?? 2026;
    const initialWorldType = this.pendingLaunchMeta?.worldType ?? 'default';
    this.world = new World(this.scene, this.atlas, initialSeed, initialWorldType);
    this.world.setMaxAnisotropy?.(this.renderBackend.capabilities.maxAnisotropy);
    this.dayNight = new DayNightCycle(this.scene);

    // Player
    this.player = new Player(this.camera, this.controls, this.world, this.sounds, this.atlas);
    this.player.setWorldManagedHeldLight(true);
    this.player.inventory = this.inventory;
    this.player.handContainer.visible = false;
    this.player.playerModel.group.visible = false;

    // Block interaction
    this.interaction = new BlockInteraction(
      this.scene,
      this.world,
      this.player,
      this.controls,
      this.sounds,
      this.inventory,
      this.atlas
    );
    this.interaction.externalRedstoneTick = true;

    // Visual Effects: Pooled Splashes & GPU Instanced Particles
    this.splashSystem = new SplashSystem(this.scene, this.world);
    this.particleEmitter = new ParticleEmitterSystem(this.scene);
    this.interaction.splashSystem = this.splashSystem;
    this.interaction.particleEmitter = this.particleEmitter;

    this.player.onWaterSplash = (pos, count) => {
      this.splashSystem.spawnSplash(pos, count);
      this.interaction.spawnWaterSplashParticles(pos, count);
    };
    this.player.onUnderwaterBubble = (x, y, z) => {
      this.particleEmitter.spawnUnderwaterBubble(x, y, z);
    };
    this.player.onSpawnSprintParticle = (x, y, z, vx, vy, vz) => {
      this.particleEmitter.spawnSprintDust(x, y, z, vx, vy, vz);
    };

    // Mobs Manager
    this.mobManager = new MobManager(this.scene, this.world, this.sounds);
    this.mobManager.particleSystem = this.particleEmitter;
    this.mobManager.particleEmitter = (type, pos) => {
      if (type === 'explosion') {
        this.particleEmitter.spawnEmbers(pos, 18);
        this.particleEmitter.spawnDust(pos, 16, 0x555555);
      } else if (type === 'burn') {
        this.particleEmitter.spawnEmbers(pos, 5);
      } else if (type === 'heart') {
        this.particleEmitter.spawnCritStars(pos, 4);
      } else {
        this.particleEmitter.spawnDust(pos, 8, 0xe8eef5);
      }
    };
    this.interaction.mobManager = this.mobManager;
    this.wireEntityMaterials();

    // Potion Manager
    this.potionManager = new PotionManager(this.player, this.scene, this.sounds);
    this.potionManager.particleEmitter = this.particleEmitter;
    this.interaction.potionManager = this.potionManager;
  }

  private initUiManagers() {
    // Unified DragDrop & Core HUD / Inventory
    this.dragDrop = new DragDropManager(this.atlas, this.sounds);
    this.hud = new HUD(this.player, this.inventory, this.atlas);
    this.inventoryGui = new InventoryGUI(this.player, this.inventory, this.crafting, this.atlas, this.dragDrop);
    this.furnaceManager = new FurnaceManager();
    this.brewingManager = new BrewingManager();
    this.chestManager = new ChestManager();
    this.interaction.chestManager = this.chestManager;
    this.interaction.brewingManager = this.brewingManager;

    this.debugScreen = new DebugScreen(this.player, this.world);
    this.debugScreen.renderer = this.renderer;
    const backendCaps = this.renderBackend.capabilities;
    this.debugScreen.renderBackendLabel = `${backendCaps.backend.toUpperCase()} (WebGPU Ready: ${backendCaps.webgpuAvailable ? 'Yes' : 'No'})`;
    this.pauseMenu = new PauseMenu(this.player, this.sounds);
    this.chat = new Chat(this.player, this.inventory, this.dayNight);

    // Dynamic Weather System
    this.weatherSystem = new WeatherSystem(this.scene, this.sounds, this.world);
    this.weatherSystem.onRainSplash = (x, y, z, isWater) => {
      if (isWater) {
        this.ripplePosScratch.set(x, y, z);
        this.splashSystem.spawnRipple(this.ripplePosScratch, 0.35, 1);
      }
    };
    this.chat.weatherSystem = this.weatherSystem;

    // Redstone Circuit & Automation Engine
    this.redstoneManager = new RedstoneManager(this.world, this.sounds, this.scene);
    this.redstoneManager.particleEmitter = this.particleEmitter;
    this.redstoneManager.setEntities(this.player, this.mobManager);
    this.interaction.redstoneManager = this.redstoneManager;
    this.redstoneManager.onSpawnDropItem = (id, count, pos) => {
      this.interaction.spawnDroppedItem(id, count, pos);
    };

    // Advancements & Death Screen
    this.advancements = new AdvancementManager(this.sounds);
    this.deathScreen = new DeathScreen(this.sounds);

    this.interaction.advancements = this.advancements;
    this.inventoryGui.advancements = this.advancements;

    // Options Manager
    this.options = new OptionsManager(
      this.player,
      this.world,
      this.sounds,
      this.dayNight,
      this.debugScreen,
      {
        applyResolution: (preset, scale) => this.applyResolution(preset, scale),
        onManualResolutionChange: (scale) => this.fpsGuardian.setManualOverride(true, scale),
        setGraphicsPreset: (preset) => this.setGraphicsPreset(preset),
        setGraphicsVariant: (variant) => this.setGraphicsVariant(variant),
        setExposure: (val) => this.setExposure(val),
        setToneMapping: (mode) => this.setToneMapping(mode),
        setTargetFps: (fps) => this.setTargetFps(fps),
        toggleFullscreen: () => { void this.handleFullscreenToggle(); },
        toggleOrientation: () => { void this.handleOrientationToggle(); },
        setTouchHaptics: (enabled) => this.controls.setTouchHaptics(enabled),
        toggleGodRays: () => {
          const pipe = this.rtxPipeline ?? this.ensureRtxPipeline();
          return pipe.toggleGodRays();
        },
        toggleBloom: () => {
          const pipe = this.rtxPipeline ?? this.ensureRtxPipeline();
          return pipe.toggleBloom();
        },
        setFogEnabled: (enabled) => this.setFogEnabled(enabled),
        setAutoStep: (enabled) => this.setAutoStep(enabled)
      },
      this.weatherSystem
    );

    this.options.onToggleOrientation = () => {
      void this.handleOrientationToggle();
    };
    this.options.onToggleHaptics = (enabled) => {
      this.controls.setTouchHaptics(enabled);
    };
    this.options.onSettingsChanged = () => {
      WorldStorage.saveOptions(this.options.getSettingsState());
    };
  }

  private initContainerAndGameplayCallbacks() {
    // Container Interactions
    this.interaction.onOpenTrading = () => {
      this.mainMenu.pendingWorldLaunch = null;
      this.ensureTradingGui().open();
    };
    this.interaction.onOpenFurnace = (pos) => {
      this.mainMenu.pendingWorldLaunch = null;
      this.ensureFurnaceGui().open(pos);
    };
    this.interaction.onOpenChest = (pos) => {
      this.mainMenu.pendingWorldLaunch = null;
      this.ensureChestGui().open(pos);
    };
    this.interaction.onOpenEnchanting = (pos) => {
      this.mainMenu.pendingWorldLaunch = null;
      this.ensureEnchantingGui().open(pos);
    };
    this.interaction.onOpenBrewing = (pos) => {
      this.mainMenu.pendingWorldLaunch = null;
      this.ensureBrewingGui().open(pos);
    };

    // Bed & Sleep
    this.bedManager = new BedManager(this.player, this.dayNight, this.sounds, this.chat);
    this.bedManager.advancements = this.advancements;
    this.bedManager.onSleepComplete = () => {
      if (this.multiplayer?.isActive) {
        if (this.multiplayer.isHost) {
          this.multiplayer.broadcastTimeWeather(this.multiplayer.playerName);
        } else {
          this.multiplayer.sendChat(`${this.multiplayer.playerName} slept in a bed`, 'system');
        }
      }
    };
    this.interaction.onOpenBed = (pos) => this.bedManager.trySleep(pos);

    // Mobs
    this.mobManager.onVillagerInteract = () => {
      this.mainMenu.pendingWorldLaunch = null;
      this.ensureTradingGui().open();
    };
    this.mobManager.onPlayerDamage = (dmg) => this.player.takeDamage(dmg);
    this.mobManager.onSpawnDropItem = (id, count, pos) => {
      if (count <= 0) return;
      this.interaction.spawnDroppedItem(id, count, pos);
      this.interaction.spawnExperienceOrbs(pos, 2, 1);
    };
    this.mobManager.onDragonDefeated = () => {
      this.advancements.award('free_the_end');
      this.interaction.spawnExperienceOrbs(new THREE.Vector3(0, 58, 0), 120, 6);
    };

    // Player Death & Respawn
    this.player.onDeath = () => {
      this.controls.unlockPointer();
      if (this.multiplayer?.isActive) {
        this.multiplayer.sendChat(`${this.multiplayer.playerName} died`, 'death');
      }
      const score = Math.floor(
        this.player.level * 100 +
        this.player.xp * 7 +
        this.inventory.getItemCount(ItemId.DIAMOND) * 50
      );
      this.deathScreen.show(score);
    };

    this.debugScreen.networkTelemetryProvider = () => {
      return this.multiplayer?.isActive ? this.multiplayer.getNetStats() : null;
    };
    this.coop.wireGameplaySyncCallbacks();

    this.deathScreen.onRespawn = () => {
      this.player.respawn();
      this.controls.lockPointer();
    };

    this.deathScreen.onQuitToTitle = async () => {
      await this.saveCurrentWorld();
      this.quitToTitle();
    };
  }

  private initControlAndMenuCallbacks() {
    this.controls.onToggleInventory = () => {
      if (
        !this.isInGame ||
        this.pauseMenu.isPaused ||
        this.tradingGui?.isOpen ||
        this.furnaceGui?.isOpen ||
        this.chestGui?.isOpen ||
        this.enchantingGui?.isOpen ||
        this.brewingGui?.isOpen ||
        this.deathScreen.isOpen
      ) {
        return;
      }
      this.controls.resetTransientInputs();
      this.inventoryGui.toggle(false);
    };

    this.interaction.onOpenCraftingTable = () => {
      this.controls.resetTransientInputs();
      this.inventoryGui.open(true);
    };

    this.controls.onTogglePause = () => {
      if (!this.isInGame || this.deathScreen.isOpen) return;
      const optionsEl = document.getElementById('options-screen');
      const controlsEl = document.getElementById('controls-screen');

      if (this.brewingGui?.isOpen) {
        this.brewingGui.close();
      } else if (this.enchantingGui?.isOpen) {
        this.enchantingGui.close();
      } else if (this.furnaceGui?.isOpen) {
        this.furnaceGui.close();
      } else if (this.chestGui?.isOpen) {
        this.chestGui.close();
      } else if (this.tradingGui?.isOpen) {
        this.tradingGui.close();
      } else if (this.inventoryGui.isOpen) {
        this.inventoryGui.close();
      } else if (optionsEl && !optionsEl.classList.contains('hidden')) {
        optionsEl.classList.add('hidden');
      } else if (controlsEl && !controlsEl.classList.contains('hidden')) {
        controlsEl.classList.add('hidden');
      } else {
        if (!this.pauseMenu.isPaused) {
          this.controls.resetTransientInputs();
        }
        this.pauseMenu.toggle();
      }
    };

    this.controls.canLockPointer = () =>
      this.isInGame &&
      !this.pauseMenu.isPaused &&
      !this.inventoryGui.isOpen &&
      !this.tradingGui?.isOpen &&
      !this.furnaceGui?.isOpen &&
      !this.chestGui?.isOpen &&
      !this.enchantingGui?.isOpen &&
      !this.brewingGui?.isOpen &&
      !this.chat.isOpen &&
      !this.deathScreen.isOpen &&
      (document.getElementById('options-screen')?.classList.contains('hidden') ?? true) &&
      (document.getElementById('controls-screen')?.classList.contains('hidden') ?? true);

    this.controls.onPointerUnlock = () => {
      if (
        this.isInGame &&
        !this.inventoryGui.isOpen &&
        !this.tradingGui?.isOpen &&
        !this.furnaceGui?.isOpen &&
        !this.chestGui?.isOpen &&
        !this.enchantingGui?.isOpen &&
        !this.brewingGui?.isOpen &&
        !this.chat.isOpen &&
        !this.deathScreen.isOpen
      ) {
        this.controls.resetTransientInputs();
        this.pauseMenu.open();
      }
    };

    this.controls.onPointerLock = () => {
      if (!this.atlas.isPbrReady && this.activeGraphicsPreset !== 'potato' && this.activeGraphicsPreset !== 'low') {
        void this.warmupAtlasPbr();
      }

      if (this.isInGame) {
        this.pauseMenu.close();
        document.getElementById('options-screen')?.classList.add('hidden');
        document.getElementById('controls-screen')?.classList.add('hidden');
      }
    };

    this.controls.onToggleFly = (source?: 'key' | 'double_space') => {
      if (!this.isInGame || this.pauseMenu.isPaused) return;
      if (this.player.gameMode === 'creative') {
        this.player.isFlying = !this.player.isFlying;
        if (this.player.isFlying) {
          this.player.velocity.y = Math.max(this.player.velocity.y, 1.8);
          this.player.onGround = false;
          this.controls.setFlightUiState(true);
          this.player.showToast('Flight ON');
        } else {
          this.controls.setFlightUiState(false);
          this.player.showToast('Flight OFF');
        }
      } else if (source === 'key') {
        this.player.showToast('Flight is available in Creative Mode');
      }
    };

    this.controls.onToggleDebug = () => {
      if (!this.atlas.isPbrReady && this.activeGraphicsPreset !== 'potato' && this.activeGraphicsPreset !== 'low') {
        void this.warmupAtlasPbr();
      }

      if (this.isInGame) {
        this.debugScreen.toggle();
      }
    };

    this.controls.onToggleHud = () => {
      if (!this.isInGame) return;
      this.hudVisible = !this.hudVisible;
      this.hud.setHudVisible(this.hudVisible);
      this.player.handContainer.visible = this.hudVisible && this.player.perspective === 0;
    };

    this.controls.onTakeScreenshot = () => {
      this.captureScreenshot();
    };

    this.controls.onOpenChat = (withSlash?: boolean) => {
      if (
        this.isInGame &&
        !this.pauseMenu.isPaused &&
        !this.inventoryGui.isOpen &&
        !this.chestGui?.isOpen &&
        !this.furnaceGui?.isOpen &&
        !this.enchantingGui?.isOpen &&
        !this.brewingGui?.isOpen &&
        !this.tradingGui?.isOpen
      ) {
        this.hud.setTabListVisible(false);
        this.chat.open(Boolean(withSlash));
      }
    };

    let tabOverlayOpen = false;
    this.controls.onTabList = (visible: boolean) => {
      if (!this.isInGame) return;
      tabOverlayOpen = visible;
      this.coop.renderTabOverlay(visible);
    };
    this.hud.onToggleTabList = () => {
      if (!this.isInGame || !this.multiplayer?.isActive) return;
      tabOverlayOpen = !tabOverlayOpen;
      this.coop.renderTabOverlay(tabOverlayOpen);
    };

    const toggleMic = () => this.coop.toggleMic();
    const toggleSpeaker = () => this.coop.toggleSpeaker();
    const toggleVoiceMode = () => this.coop.toggleVoiceMode();

    this.controls.onToggleVoiceMic = toggleMic;
    this.controls.onToggleVoiceSpeaker = toggleSpeaker;
    this.controls.onToggleVoiceMode = toggleVoiceMode;
    this.controls.onEmote = (emote) => this.coop.triggerLocalEmote(emote);
    this.hud.onToggleVoiceMic = toggleMic;
    this.hud.onToggleVoiceSpeaker = toggleSpeaker;
    this.hud.onToggleVoiceMode = toggleVoiceMode;
    this.pauseMenu.onToggleVoiceMic = toggleMic;
    this.pauseMenu.onToggleVoiceSpeaker = toggleSpeaker;
    this.pauseMenu.onToggleVoiceMode = toggleVoiceMode;

    this.chat.onBroadcastChat = (text) => {
      this.multiplayer?.sendChat(text, 'chat');
    };
    this.chat.canExecuteWorldCommand = () => {
      return !this.multiplayer?.isActive || this.multiplayer.isHost;
    };
    this.chat.onTimeWeatherChanged = () => {
      if (this.multiplayer?.isActive && this.multiplayer.isHost) {
        this.multiplayer.broadcastTimeWeather();
      }
    };
    this.chat.onTeleportToPlayer = (targetName) => {
      if (!this.multiplayer?.isActive) return null;
      const needle = targetName.toLowerCase();
      for (const peer of this.multiplayer.peers.values()) {
        if (peer.name.toLowerCase() === needle) {
          const pose = this.multiplayer.remotePoses.get(peer.peerId);
          if (pose) {
            if (pose.dim !== this.world.currentDimension) {
              this.world.switchDimension(pose.dim);
            }
            return { x: pose.x, y: pose.y, z: pose.z };
          }
        }
      }
      return null;
    };
    this.chat.onKickPlayer = (targetName) => {
      if (!this.multiplayer?.isActive || !this.multiplayer.isHost) return false;
      const needle = targetName.toLowerCase();
      for (const peer of this.multiplayer.peers.values()) {
        if (peer.peerId !== this.multiplayer.peerId && peer.name.toLowerCase() === needle) {
          return this.multiplayer.kickPeer(peer.peerId, 'Kicked by host');
        }
      }
      return false;
    };
    this.chat.onTogglePvp = (enabled) => {
      if (!this.multiplayer?.isActive || !this.multiplayer.isHost) return false;
      this.multiplayer.setPvpEnabled(enabled);
      return true;
    };
    this.chat.onListPlayers = () => {
      if (!this.multiplayer?.isActive) {
        return `${this.mainMenu.getPreferredPlayerName()} (Solo)`;
      }
      return this.multiplayer
        .getSortedPeers()
        .map((p) => `${p.name}${p.isHost ? '[Host]' : ''}`)
        .join(', ');
    };

    this.controls.onDropItem = () => {
      if (!this.isInGame) return;
      if (
        this.pauseMenu.isPaused ||
        this.inventoryGui.isOpen ||
        this.chestGui?.isOpen ||
        this.furnaceGui?.isOpen ||
        this.enchantingGui?.isOpen ||
        this.brewingGui?.isOpen ||
        this.tradingGui?.isOpen ||
        this.chat.isOpen
      ) {
        return;
      }
      this.interaction.dropHeldItem();
    };

    this.controls.onSlotSelect = (slotDeltaOrIndex: number) => {
      if (slotDeltaOrIndex < 0 || slotDeltaOrIndex > 8) {
        const current = this.inventory.getSelectedSlot();
        this.inventory.setSelectedSlot(current + slotDeltaOrIndex);
      } else {
        this.inventory.setSelectedSlot(slotDeltaOrIndex);
      }
      this.sounds.playClick();
    };

    this.controls.onSlotCycle = (delta: number) => {
      const current = this.inventory.getSelectedSlot();
      const next = ((current + delta) % 9 + 9) % 9;
      this.inventory.setSelectedSlot(next);
      this.sounds.playClick();
    };

    // Pause menu Save, Share Link, Co-op Host & Quit callbacks
    this.pauseMenu.onSaveWorld = async () => {
      if (await this.saveCurrentWorld()) {
        this.player?.showToast('World saved!');
      }
    };
    this.pauseMenu.onBuildShareUrl = () => {
      return this.coop.buildInviteUrl(true);
    };
    this.pauseMenu.onHostCoopRoom = async () => {
      await this.coop.hostFromCurrentWorld();
    };
    this.pauseMenu.onCopyCoopInvite = () => {
      return this.coop.buildInviteUrl(false);
    };

    this.pauseMenu.onQuitToTitle = async () => {
      await this.saveCurrentWorld();
      this.quitToTitle();
    };

    this.pauseMenu.onToggleFullscreen = () => {
      void this.handleFullscreenToggle();
    };
    this.pauseMenu.onToggleOrientation = () => {
      void this.handleOrientationToggle();
    };

    // Unified fullscreen & orientation state sync across HUD, Menus, and Options
    this.controls.onFullscreenChange = (active) => {
      this.syncFullscreenUI(active);
    };
    this.controls.onFullscreenAttempt = (res) => {
      this.syncFullscreenUI(res.active);
      if (!res.supported) {
        this.showSystemToast('Fullscreen unavailable — Share > Add to Home Screen on iOS');
      }
    };
    this.controls.onOrientationChange = (locked) => {
      this.syncOrientationUI(locked);
    };
    this.controls.onOrientationAttempt = (res) => {
      this.syncOrientationUI(res.locked);
      if (!res.supported) {
        this.showSystemToast('Rotate your device between portrait and landscape');
      }
    };

    this.syncFullscreenUI(this.controls.isFullscreenActive());
    this.syncOrientationUI(this.controls.isLandscapeLocked);
  }

  private loadPersistedOptions() {
    const saved = WorldStorage.loadOptions();
    if (saved) {
      // One-time migration from pre-v2 heavy 'high' default to smooth 'medium' Balanced default
      if (saved.optionsSchemaVersion !== 2 && (saved.graphicsPreset === 'high' || saved.graphicsPreset === 'rtx')) {
        saved.graphicsPreset = 'medium';
      }
      this.options.applySettingsState(saved);
      if (!saved.graphicsVariant) {
        this.setGraphicsVariant('photoreal');
      }
    } else {
      const mobile = isEligibleMobileDevice();
      if (mobile) {
        this.currentRenderScale = 0.85;
      }
      let rendererStr = '';
      let maxTextureSize = 8192;
      try {
        const gl = this.renderer.getContext();
        const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
        if (dbg) {
          rendererStr = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
        }
        maxTextureSize = this.renderer.capabilities?.maxTextureSize ?? 8192;
      } catch {
        // Fallback cleanly in Node / restricted WebGL contexts
      }
      const recommended =
        this.isBenchmarkMode || this.benchPresetOverride
          ? 'medium'
          : detectRecommendedPreset({ rendererStr, maxTextureSize, isMobile: mobile });
      this.setGraphicsPreset(recommended, false, true);
      this.setGraphicsVariant('photoreal');
    }

    this.options.onSettingsChanged = () => {
      this.pausedRenderDirty = true;
      const state = this.options.getSettingsState();
      (state as any).optionsSchemaVersion = 2;
      WorldStorage.saveOptions(state);
    };
  }

  private setupTitleVista() {
    this.world.renderDistance = 3;
    // Warm center chunk immediately and dispatch surrounding 3D panorama + LODs cleanly on Web Workers
    this.world.generateImmediateSpawnArea(0, 0, { centerOnly: this.world.hasActiveWorkers() });
    this.world.updateAroundPlayer(0, 0, 0.016, true, 0, -1);
    const spawn = this.world.getSafeSpawnLocation(0, 0);
    this.titleCenter.set(spawn.x, Math.max(TerrainGenerator.SEA_LEVEL + 4, spawn.y + 3), spawn.z);
    this.titleWarmupFrames = 0;
    this.titleWarmupElapsedMs = 0;
    this.idleShaderWarmupStep = 0;
    this.idleShaderWarmupDone = false;
    this.isVistaRevealed = false;
    this.mainMenu.setVistaWarmupStatus(false, 'Streaming 3D Vista...');
    // Warm golden-hour sunlight slicing across terrain & lakes for the title panorama
    this.dayNight.time = 11350;
    this.dayNight.isTimeAdvancing = false;
    this.dayNight.update(0, this.titleCenter, 1.0, 'overworld');
    this.player.handContainer.visible = false;
    this.player.playerModel.group.visible = false;
    this.isPureTitleWorld =
      this.world.currentDimension === 'overworld' &&
      this.world.getDeltaCount() === 0 &&
      !this.isV1LegacyMode;
    this.scheduleMenuWorldPreload(120);
  }

  private initEvents() {
    window.addEventListener('resize', () => {
      this.applyResolution(this.currentResolutionPreset, this.currentRenderScale);
    });

    const flushSave = () => {
      if (this.isInGame && this.currentWorldMeta) {
        void this.saveCurrentWorld();
      }
    };

    window.addEventListener('beforeunload', flushSave);
    window.addEventListener('pagehide', flushSave);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushSave();
      }
    });
  }

  public saveCurrentWorld(): Promise<boolean> {
    if (
      !this.isInGame ||
      !this.currentWorldMeta ||
      this.currentWorldMeta.id === '__bench__' ||
      this.currentWorldMeta.id === '__coop_guest__' ||
      (this.multiplayer?.isActive && !this.multiplayer.isHost)
    ) {
      return Promise.resolve(false);
    }

    // Serialize saves so an explicit Save & Quit waits behind any autosave in progress.
    const request = this.saveQueue.then(() => this.performSaveCurrentWorld());
    this.saveQueue = request.then(() => undefined, () => undefined);
    return request;
  }

  private async performSaveCurrentWorld(): Promise<boolean> {
    if (
      !this.isInGame ||
      !this.currentWorldMeta ||
      this.currentWorldMeta.id === '__bench__' ||
      this.currentWorldMeta.id === '__coop_guest__' ||
      (this.multiplayer?.isActive && !this.multiplayer.isHost)
    ) {
      return false;
    }
    this.isSavingWorld = true;
    try {
      const modifiedRaw = this.world.exportModifiedChunks();
      const overworld: { cx: number; cz: number; rle: number[] }[] = [];
      const nether: { cx: number; cz: number; rle: number[] }[] = [];
      const end: { cx: number; cz: number; rle: number[] }[] = [];

      for (const entry of modifiedRaw) {
        const packed = {
          cx: entry.cx,
          cz: entry.cz,
          rle: Array.from(rleEncode(entry.data))
        };
        if (entry.dimension === 'overworld') overworld.push(packed);
        else if (entry.dimension === 'nether') nether.push(packed);
        else end.push(packed);
      }

      const serializedMobs: SerializedMob[] = [];
      for (const m of this.mobManager.mobs) {
        if (!m.isAlive) continue;
        const keepAlways = m.type === MobType.VILLAGER || m.type === MobType.IRON_GOLEM || m.isBoss;
        if (!keepAlways && m.position.distanceToSquared(this.player.position) > 64 * 64) continue;
        serializedMobs.push({
          type: m.type,
          dimension: this.world.currentDimension,
          pos: [m.position.x, m.position.y, m.position.z],
          health: m.health,
          isBaby: m.isBaby || undefined,
          isAngry: m.isAngry || undefined
        });
      }

      const serializedItems: SerializedDroppedItem[] = [];
      for (const item of this.interaction.itemEntities) {
        if (!item.isAlive || item.count <= 0) continue;
        serializedItems.push({
          id: item.id,
          count: item.count,
          pos: [item.position.x, item.position.y, item.position.z],
          age: item.age,
          durability: item.durability,
          maxDurability: item.maxDurability,
          enchantments: item.enchantments ? [...item.enchantments] : undefined
        });
      }

      const serializedVehicles: SerializedVehicle[] = [];
      for (const boat of this.interaction.boats) {
        if (!boat.isAlive) continue;
        serializedVehicles.push({
          kind: 'boat',
          dimension: this.world.currentDimension,
          pos: [boat.position.x, boat.position.y, boat.position.z],
          yaw: boat.rotationY
        });
      }
      for (const cart of this.interaction.minecarts) {
        if (!cart.isAlive) continue;
        serializedVehicles.push({
          kind: 'minecart',
          dimension: this.world.currentDimension,
          pos: [cart.position.x, cart.position.y, cart.position.z],
          yaw: cart.rotationY
        });
      }

      const brewingData = this.brewingManager.serialize();
      const state: SerializedWorldState = {
        version: CURRENT_SAVE_VERSION,
        savedAt: Date.now(),
        seed: this.currentWorldMeta.seed,
        worldType: this.currentWorldMeta.worldType,
        dimension: this.world.currentDimension,
        time: this.dayNight.time,
        dayCount: this.dayNight.dayCount,
        weather: this.weatherSystem.weatherType,
        player: {
          pos: [this.player.position.x, this.player.position.y, this.player.position.z],
          yaw: this.player.yaw,
          pitch: this.player.pitch,
          health: this.player.health,
          hunger: this.player.hunger,
          saturation: this.player.saturation,
          air: this.player.air,
          xp: this.player.xp,
          level: this.player.level,
          gameMode: this.player.gameMode,
          isFlying: this.player.isFlying,
          respawnPoint: this.player.respawnPoint
            ? [this.player.respawnPoint.x, this.player.respawnPoint.y, this.player.respawnPoint.z]
            : null
        },
        inventory: JSON.parse(this.inventory.serialize()),
        modifiedChunks: { overworld, nether, end },
        chests: this.chestManager.serialize(),
        furnaces: this.furnaceManager.serialize(),
        brewing: brewingData,
        brewingStands: brewingData,
        dragonDefeated: this.mobManager.dragonDefeated,
        endState: { dragonDefeated: this.mobManager.dragonDefeated },
        mobs: serializedMobs,
        droppedItems: serializedItems,
        vehicles: serializedVehicles,
        activePotions: this.potionManager.serialize(),
        redstoneLevers: this.redstoneManager.serializeLevers(),
        advancements: this.advancements.serialize()
      };

      await WorldStorage.saveWorld(this.currentWorldMeta.id, state);
      this.menuPreloader?.invalidate(this.currentWorldMeta.id);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      recordDiagnosticEvent('saveCurrentWorld', msg, err instanceof Error ? err.stack : undefined);
      const nowMs = Date.now();
      if (nowMs - this.lastSaveErrorToastMs > 45_000) {
        this.lastSaveErrorToastMs = nowMs;
        this.player?.showToast('Save failed! Storage may be full — export .mcweb');
      }
      return false;
    } finally {
      this.isSavingWorld = false;
    }
  }

  private async startWorld(meta: WorldSaveMetadata) {
    this.isTransitioningWorld = true;
    try {
      if (!this.isBootReady) {
        await this.bootPromise;
      }
      this.mainMenu.pendingWorldLaunch = null;
      this.mainMenu.hideTitleScreen();
      this.fpsGuardian.notifySpawnOrTransition(2.5);

      if (!this.storageCheckedOnce && meta.id !== '__bench__' && meta.id !== '__coop_guest__') {
        this.storageCheckedOnce = true;
        void WorldStorage.requestPersistentStorage();
        void WorldStorage.checkStorageQuota().then((q) => {
          if (q?.nearFull) {
            this.player?.showToast('Browser storage nearly full — export .mcweb backup');
          }
        });
      }

      const saved =
        meta.isNewWorld || meta.id === '__bench__' || meta.id === '__coop_guest__'
          ? null
          : await (this.menuPreloader
              ? this.menuPreloader.consumeSavedState(meta)
              : WorldStorage.loadWorld(meta.id));
      const prewarmedPayload = this.menuPreloader
        ? this.menuPreloader.consumePrewarmedChunks(meta, saved)
        : null;
      this.menuPreloader?.cancel();

      this.isInGame = true;
      this.simClock.reset(true);
      this.currentWorldMeta = meta;
      this.autoSaveTimer = 30.0;
      this.hudVisible = true;
      this.hud.setHudVisible(true);

      // Reset interaction transient entities
      for (const item of this.interaction.itemEntities) item.dispose();
      for (const orb of this.interaction.experienceOrbs) orb.dispose();
      for (const arrow of this.interaction.arrows) arrow.dispose();
      for (const boat of this.interaction.boats) boat.dispose();
      for (const cart of this.interaction.minecarts) cart.dispose();
      this.interaction.itemEntities = [];
      this.interaction.experienceOrbs = [];
      this.interaction.arrows = [];
      this.interaction.boats = [];
      this.interaction.minecarts = [];

      const canReuseWorld =
        (this.isPureTitleWorld || this.world.chunks.size === 0) &&
        !saved &&
        !this.benchPresetOverride &&
        this.world.generator.seed === meta.seed &&
        this.world.generator.worldType === meta.worldType &&
        this.world.currentDimension === 'overworld' &&
        this.world.getDeltaCount() === 0;
      this.isPureTitleWorld = false;

      this.mobManager.dispose();
      if (!canReuseWorld) {
        // Reuse hot Web Workers cleanly across worlds instead of spawning cold worker threads
        const recycledWorkers = this.world.detachWorkerPool();
        this.world.dispose();
        this.world = new World(this.scene, this.atlas, meta.seed, meta.worldType, {
          existingWorkers: recycledWorkers
        });
      }
      this.world.smoothLighting = this.options.smoothLighting;
      this.world.waterShimmer = this.options.waterShimmer;
      this.options.world = this.world;
      this.debugScreen.world = this.world;
      this.player.world = this.world;
      this.interaction.world = this.world;
      this.splashSystem.world = this.world;
      this.weatherSystem.world = this.world;
      this.weatherSystem.setSeed(this.world.generator.seed);
      this.atmosphere.resetColumnCache();
      this.lastBiomeBlockX = Number.NaN;
      this.lastBiomeBlockZ = Number.NaN;

      if (!canReuseWorld) {
        // Reapply current graphics preset & variant (preserving user's custom scale if locked)
        this.setGraphicsPreset((this.benchPresetOverride as AnyGraphicsPreset | null) || this.options.currentGraphicsPreset, true);
        this.setGraphicsVariant(this.activeGraphicsVariant);
      }
      this.wireEntityMaterials();
      if (!this.benchPresetOverride) {
        this.world.renderDistance = this.options.currentRenderDistance || 6;
      }

      this.mobManager = new MobManager(this.scene, this.world, this.sounds);
      this.mobManager.setSeed(this.world.generator.seed);
      this.mobManager.setMobCapForPreset(this.activeGraphicsPreset);
      this.mobManager.particleSystem = this.particleEmitter;
      this.mobManager.particleEmitter = (type, pos) => {
        if (type === 'explosion') {
          this.particleEmitter.spawnEmbers(pos, 18);
          this.particleEmitter.spawnDust(pos, 16, 0x555555);
        } else if (type === 'burn') {
          this.particleEmitter.spawnEmbers(pos, 5);
        } else if (type === 'heart') {
          this.particleEmitter.spawnCritStars(pos, 4);
        } else {
          this.particleEmitter.spawnDust(pos, 8, 0xe8eef5);
        }
      };
      this.interaction.mobManager = this.mobManager;
      this.mobManager.onVillagerInteract = () => {
        this.mainMenu.pendingWorldLaunch = null;
        this.ensureTradingGui().open();
      };
      this.mobManager.onPlayerDamage = (dmg) => this.player.takeDamage(dmg);
      this.mobManager.onSpawnDropItem = (id, count, pos) => {
        if (count <= 0) return;
        this.interaction.spawnDroppedItem(id, count, pos);
        this.interaction.spawnExperienceOrbs(pos, 2, 1);
      };
      this.mobManager.onDragonDefeated = () => {
        this.advancements.award('free_the_end');
        this.interaction.spawnExperienceOrbs(new THREE.Vector3(0, 58, 0), 120, 6);
      };

      this.furnaceManager = new FurnaceManager();
      if (this.furnaceGui) this.furnaceGui.furnaceManager = this.furnaceManager;
      this.brewingManager = new BrewingManager();
      if (this.brewingGui) {
        this.brewingGui.brewingManager = this.brewingManager;
        this.brewingManager.onStandUpdated = () => {
          if (this.brewingGui?.isOpen) this.brewingGui.render();
        };
      }
      this.interaction.brewingManager = this.brewingManager;
      this.chestManager = new ChestManager();
      if (this.chestGui) this.chestGui.chestManager = this.chestManager;
      this.interaction.chestManager = this.chestManager;

      this.redstoneManager.dispose();
      this.redstoneManager = new RedstoneManager(this.world, this.sounds, this.scene);
      this.redstoneManager.particleEmitter = this.particleEmitter;
      this.redstoneManager.setEntities(this.player, this.mobManager);
      this.interaction.redstoneManager = this.redstoneManager;
      this.redstoneManager.onSpawnDropItem = (id, count, pos) => {
        this.interaction.spawnDroppedItem(id, count, pos);
      };

      this.coop.wireGameplaySyncCallbacks();
      this.syncManagersDimension(this.world.currentDimension);

      this.dayNight.isTimeAdvancing = true;

      if (saved) {
        const migrated = migrateWorldState(saved);
        // Restore saved chunks before spawn generation
        const imported: any[] = [];
        const unpack = (dim: 'overworld' | 'nether' | 'end', list: { cx: number; cz: number; rle: number[] }[]) => {
          for (const item of list || []) {
            imported.push({
              dimension: dim,
              cx: item.cx,
              cz: item.cz,
              data: rleDecode(new Uint8Array(item.rle), CHUNK_VOLUME)
            });
          }
        };
        unpack('overworld', migrated.modifiedChunks?.overworld);
        unpack('nether', migrated.modifiedChunks?.nether);
        unpack('end', migrated.modifiedChunks?.end);
        this.world.importModifiedChunks(imported);

        if (migrated.dimension && migrated.dimension !== 'overworld') {
          this.world.switchDimension(migrated.dimension);
        }
        if (prewarmedPayload && prewarmedPayload.chunks.length > 0 && prewarmedPayload.dimension === this.world.currentDimension) {
          this.world.adoptPrewarmedChunks(prewarmedPayload.chunks);
        }

        this.player.gameMode = migrated.player.gameMode || meta.gameMode;
        this.player.isFlying = migrated.player.isFlying;
        this.player.health = migrated.player.health ?? 20;
        this.player.hunger = migrated.player.hunger ?? 20;
        this.player.saturation = migrated.player.saturation ?? 5.0;
        this.player.air = migrated.player.air ?? 300;
        this.player.xp = migrated.player.xp ?? 0;
        this.player.level = migrated.player.level ?? 0;
        this.player.yaw = migrated.player.yaw ?? 0;
        this.player.pitch = migrated.player.pitch ?? 0;
        this.player.respawnPoint = migrated.player.respawnPoint
          ? new THREE.Vector3(...migrated.player.respawnPoint)
          : null;

        this.inventory.deserialize(JSON.stringify(migrated.inventory));
        this.chestManager.deserialize(migrated.chests);
        this.furnaceManager.deserialize(migrated.furnaces);
        if (migrated.brewingStands ?? migrated.brewing) {
          this.brewingManager.deserialize(migrated.brewingStands ?? migrated.brewing);
        }
        this.mobManager.dragonDefeated = Boolean(migrated.endState?.dragonDefeated ?? migrated.dragonDefeated);
        this.potionManager.deserialize((migrated.activePotions || []) as any);
        this.redstoneManager.loadLevers(migrated.redstoneLevers || []);
        this.advancements.deserialize(migrated.advancements || []);

        this.dayNight.dayCount = migrated.dayCount ?? 0;
        this.dayNight.setTime(migrated.time ?? 4500);
        this.weatherSystem.setWeather(migrated.weather || 'clear');

        const [px, py, pz] = migrated.player.pos;
        this.world.generateImmediateSpawnArea(px >> 4, pz >> 4, { centerOnly: this.world.hasActiveWorkers() });
        this.world.updateAroundPlayer(px, pz, 0.016);
        this.player.setPosition(px, py, pz);

        for (const sm of migrated.mobs || []) {
          if (sm.dimension && sm.dimension !== this.world.currentDimension) continue;
          const spawned = this.mobManager.spawnMob(sm.type as MobType, sm.pos[0], sm.pos[1], sm.pos[2]);
          spawned.health = Math.max(1, Math.min(spawned.maxHealth, sm.health ?? spawned.maxHealth));
          if (sm.isBaby) {
            spawned.isBaby = true;
            spawned.group.scale.set(0.5, 0.5, 0.5);
          }
          if (sm.isAngry) {
            spawned.isAngry = true;
            spawned.isHostile = true;
          }
        }
        for (const di of migrated.droppedItems || []) {
          const entity = this.interaction.spawnDroppedItem(
            di.id,
            di.count,
            new THREE.Vector3(di.pos[0], di.pos[1], di.pos[2]),
            di.durability,
            di.maxDurability,
            di.enchantments
          );
          if (entity) entity.age = di.age ?? 0;
        }
        for (const sv of migrated.vehicles || []) {
          if (sv.dimension && sv.dimension !== this.world.currentDimension) continue;
          this.interaction.spawnVehicle(sv.kind, new THREE.Vector3(sv.pos[0], sv.pos[1], sv.pos[2]), sv.yaw ?? 0);
        }
      } else {
        this.potionManager.clearEffects();
        this.player.gameMode = meta.gameMode;
        this.player.isFlying = false;
        this.player.health = 20;
        this.player.hunger = 20;
        this.player.saturation = 5.0;
        this.player.air = 300;
        this.player.xp = 0;
        this.player.level = 0;
        this.player.respawnPoint = null;
        this.inventory.clear();
        this.inventory.initDefaultStartingItems();

        if (prewarmedPayload && prewarmedPayload.chunks.length > 0 && prewarmedPayload.dimension === this.world.currentDimension) {
          this.world.adoptPrewarmedChunks(prewarmedPayload.chunks);
        }
        this.world.generateImmediateSpawnArea(0, 0, { centerOnly: this.world.hasActiveWorkers() });
        this.world.updateAroundPlayer(0, 0, 0.016);
        const spawnLoc = this.world.getSafeSpawnLocation(0, 0);
        this.player.setPosition(spawnLoc.x + 0.5, spawnLoc.y + 1.2, spawnLoc.z + 0.5);
        this.dayNight.dayCount = 0;
        this.dayNight.setTime(4200); // Bright golden morning
        this.weatherSystem.setWeather('clear');
        if (meta.id !== '__coop_guest__') {
          this.mobManager.spawnNaturalHerds(this.player.position);
        }
      }

      this.controls.setCreativeModeUi(this.player.gameMode === 'creative');
      this.controls.setFlightUiState(this.player.isFlying);
      this.player.setHeldItem(this.inventory.getSelectedItem()?.id || 0);
      this.player.handContainer.visible = true;
      this.dayNight.update(0, this.player.position, this.weatherSystem.getSunAttenuation(), this.world.currentDimension);

      this.deathScreen.hide();
      this.revealCanvasVista();
      this.hud.show();
      this.hud.setFpsPillVisible(this.options.showFps);
      this.coop.syncMenusAndHud();
      this.sounds.startAmbientMusic();
      this.controls.lockPointer();
    } finally {
      this.isTransitioningWorld = false;
    }
  }

  private quitToTitle() {
    this.coop.teardown();
    this.isInGame = false;
    this.simClock.reset(true);
    this.currentWorldMeta = null;
    this.setLegacyEditionMode(false);
    this.player.isFlying = false;
    this.controls.setCreativeModeUi(false);
    this.controls.setFlightUiState(false);
    this.sounds.setCaveDepth(0);
    this.controls.resetTransientInputs();
    this.controls.unlockPointer();
    this.deathScreen.hide();
    this.hud.hide();
    this.hud.setTabListVisible(false);
    this.hud.updateCoopStatus(null);
    this.hud.updateBossBar(null, 0);
    this.inventoryGui.close();
    this.tradingGui?.close();
    this.furnaceGui?.close();
    this.chestGui?.close();
    this.enchantingGui?.close();
    this.brewingGui?.close();
    this.chat.close();
    this.pauseMenu.close();
    this.player.handContainer.visible = false;
    this.player.playerModel.group.visible = false;
    this.mainMenu.showTitleScreen();
    this.sounds.stopAmbientMusic();

    // Restore scenic Golden-Hour title vista
    if (this.world.currentDimension !== 'overworld') {
      this.world.switchDimension('overworld');
    }
    this.setupTitleVista();
  }

  private startLoop() {
    this.lastTime = performance.now();
    this.lastRenderTime = this.lastTime;

    const loop = (_rafTime: number) => {
      requestAnimationFrame(loop);

      const now = performance.now();
      if (this.isTransitioningWorld) {
        this.lastTime = now;
        this.lastRenderTime = now;
        this.simClock.reset();
        return;
      }
      if (this.fpsInterval > 0) {
        const elapsed = now - this.lastRenderTime;
        if (elapsed < this.fpsInterval - 0.5) return;
        this.lastRenderTime = now - Math.min(elapsed % this.fpsInterval, this.fpsInterval);
      } else {
        this.lastRenderTime = now;
      }

      const rawDtMs = Math.max(0.1, now - this.lastTime);
      const rawDtSec = rawDtMs / 1000;
      const dt = Math.max(0.0001, Math.min(rawDtSec, 0.05));
      const timeSec = now * 0.001;
      this.lastTime = now;

      this.atlas.update(dt, timeSec);

      if (!this.atlas.isPbrReady && this.activeGraphicsPreset !== 'potato' && this.activeGraphicsPreset !== 'low') {
        void this.warmupAtlasPbr();
      }

      if (this.isInGame) {
        const coopActive = Boolean(this.multiplayer?.isActive);
        if (this.pauseMenu.isPaused && !coopActive) {
          this.simClock.reset();
          if (!this.pausedRenderDirty && now - this.lastPausedRenderMs < 250) {
            return;
          }
          this.pausedRenderDirty = false;
          this.lastPausedRenderMs = now;
        }

        const anyUiOpen =
          this.pauseMenu.isPaused ||
          this.inventoryGui.isOpen ||
          !!this.tradingGui?.isOpen ||
          !!this.furnaceGui?.isOpen ||
          !!this.chestGui?.isOpen ||
          !!this.enchantingGui?.isOpen ||
          !!this.brewingGui?.isOpen ||
          this.chat.isOpen ||
          this.deathScreen.isOpen;

        if (!this.pauseMenu.isPaused || coopActive) {
          this.simClock.advance(rawDtSec, (tickDt) => {
            this.bedManager.update(tickDt);
            this.furnaceManager.update(tickDt);
            this.brewingManager.update(tickDt);
            if (!anyUiOpen || coopActive) {
              this.world.fluidSimulator.update(tickDt);
              this.mobManager.stepSimulation(
                tickDt,
                this.player.position,
                this.dayNight,
                this.player.currentHeldItemId,
                false
              );
              this.potionManager.update(tickDt);
              this.redstoneManager.update(tickDt);
            }
          });
        }

        if (!anyUiOpen || coopActive) {
          this.debugScreen.recordFrame(rawDtMs);
          if (!anyUiOpen) {
            if (!this.isBenchmarkMode) {
              const adaptive = this.fpsGuardian.recordAdaptiveFrame(dt);
              if (adaptive.qualityChanged) {
                this.applyAdaptiveQualityState(adaptive.state);
              }
              if (adaptive.renderScale !== null && this.options) {
                this.currentRenderScale = adaptive.renderScale;
                this.options.syncRenderScaleUI(adaptive.renderScale);
              }
            }

            if (this.isBenchmarkMode) {
              this.advanceBenchmarkFlight(dt, rawDtMs);
            } else {
              this.controls.pollGamepad(dt);
              this.player.update(dt);
            }
            this.interaction.update(dt);
          } else if (coopActive) {
            this.interaction.updatePassiveEntities(dt);
          }
          this.mobManager.syncVisuals(this.simClock.alpha, dt, this.player.position);
          this.remotePlayers?.update(dt, this.world.currentDimension);
          this.coop.tick(dt);
          const activeBoss = this.mobManager.getActiveBossInfo();
          this.hud.updateBossBar(
            activeBoss ? activeBoss.name : null,
            activeBoss ? activeBoss.health / activeBoss.maxHealth : 0
          );
          this.dayNight.isNightVisionActive = this.player.hasNightVision;
          const auroraBiomeBoost =
            this.cachedAtmosBiome === BiomeType.SNOWY_TAIGA || this.cachedAtmosBiome === BiomeType.MOUNTAINS
              ? 1.0
              : this.cachedAtmosBiome === BiomeType.DESERT ||
                  this.cachedAtmosBiome === BiomeType.BADLANDS ||
                  this.cachedAtmosBiome === BiomeType.SAVANNA
                ? 0.22
                : 0.65;
          const vCfg = GRAPHICS_VARIANT_CONFIGS[this.activeGraphicsVariant];
          const auroraStrength =
            auroraBiomeBoost *
            vCfg.auroraMult *
            Math.max(0.15, 1.0 - this.weatherSystem.rainIntensity * 0.85);
          this.dayNight.update(
            dt,
            this.player.position,
            this.weatherSystem.getSunAttenuation(),
            this.world.currentDimension,
            auroraStrength
          );
          const heldStack = this.inventory.getSelectedItem();
          const heldId = heldStack ? heldStack.id : -1;
          let hlInt = 0;
          let hlCol = 0xffaa44;
          let hlDist = 14.5;
          if (!this.isV1LegacyMode) {
            if (heldId === Block.TORCH) {
              hlInt = 1.15; hlCol = 0xffa844; hlDist = 14.5;
            } else if (heldId === Block.LANTERN) {
              hlInt = 1.24; hlCol = 0xffbe5c; hlDist = 15.5;
            } else if (heldId === Block.CAMPFIRE) {
              hlInt = 1.25; hlCol = 0xff9438; hlDist = 15.5;
            } else if (heldId === Block.GLOWSTONE) {
              hlInt = 1.18; hlCol = 0xffcc66; hlDist = 15.0;
            } else if (heldId === Block.SEA_LANTERN) {
              hlInt = 1.18; hlCol = 0xa2f2ff; hlDist = 15.0;
            } else if (heldId === Block.REDSTONE_TORCH) {
              hlInt = 0.85; hlCol = 0xff4433; hlDist = 10.5;
            } else if (heldId === ItemId.LAVA_BUCKET) {
              hlInt = 1.32; hlCol = 0xff6820; hlDist = 16.0;
            } else if (heldId === Block.AMETHYST_CLUSTER) {
              hlInt = 0.68; hlCol = 0xc78cff; hlDist = 9.0;
            }
          }
          if (hlInt > 0) {
            const pPos = this.player.position;
            const fwdX = -Math.sin(this.player.yaw);
            const fwdZ = -Math.cos(this.player.yaw);
            const rgtX = -fwdZ;
            const rgtZ = fwdX;
            this.world.setHeldLight(
              true,
              pPos.x + fwdX * 0.45 + rgtX * 0.25,
              pPos.y + Player.EYE_HEIGHT - 0.14,
              pPos.z + fwdZ * 0.45 + rgtZ * 0.25,
              hlInt,
              hlCol,
              hlDist
            );
          } else {
            this.world.setHeldLight(false);
          }
          this.tempLookDir.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
          this.world.updateAroundPlayer(
            this.player.position.x,
            this.player.position.z,
            dt,
            false,
            this.tempLookDir.x,
            this.tempLookDir.z
          );
          this.interaction.enchantingManager.update(dt, this.player.position, this.world);
          this.hud.update();

          // Auto-save every 30s
          this.autoSaveTimer -= dt;
          if (this.autoSaveTimer <= 0) {
            this.autoSaveTimer = 30.0;
            void this.saveCurrentWorld();
          }

          // Subterranean Cave Ambience
          if (this.player.position.y < 44 && this.world.currentDimension === 'overworld') {
            this.caveAmbienceTimer -= dt;
            if (this.caveAmbienceTimer <= 0) {
              this.sounds.playCaveDrone();
              this.caveAmbienceTimer = 45.0 + Math.random() * 60.0;
            }
          } else {
            this.caveAmbienceTimer = Math.max(this.caveAmbienceTimer - dt * 0.2, 10.0);
          }

          // Biome-specific Surface Ambience
          if (this.player.position.y >= 40 && this.world.currentDimension === 'overworld') {
            this.biomeAmbienceTimer -= dt;
            if (this.biomeAmbienceTimer <= 0) {
              const px = this.player.position.x;
              const py = this.player.position.y;
              const pz = this.player.position.z;
              const biome = this.world.generator.getBiome(px, pz);

              let isNearWater = biome === BiomeType.OCEAN || biome === BiomeType.BEACH || biome === BiomeType.SWAMP;
              if (!isNearWater && py <= TerrainGenerator.SEA_LEVEL + 3) {
                const bx = Math.floor(px);
                const by = Math.floor(py);
                const bz = Math.floor(pz);
                for (let ox = -3; ox <= 3 && !isNearWater; ox += 3) {
                  for (let oz = -3; oz <= 3 && !isNearWater; oz += 3) {
                    if (
                      this.world.getBlock(bx + ox, by, bz + oz) === Block.WATER ||
                      this.world.getBlock(bx + ox, by - 1, bz + oz) === Block.WATER
                    ) {
                      isNearWater = true;
                    }
                  }
                }
              }

              if (py > 88 || biome === BiomeType.MOUNTAINS || biome === BiomeType.SNOWY_TAIGA) {
                this.sounds.playWindAmbience();
              } else if (isNearWater) {
                this.sounds.playWaterLapping();
              } else if (biome === BiomeType.FOREST || biome === BiomeType.CHERRY_GROVE || biome === BiomeType.JUNGLE) {
                this.sounds.playForestBreeze();
              } else {
                this.sounds.playWindAmbience();
              }

              this.biomeAmbienceTimer = 25.0 + Math.random() * 35.0;
            }
          }

          if (this.player.isHeadUnderwater) {
            this.advancements.award('aqua_voyager');
          }
        }

        // Open container UIs re-render smoothly per frame while state ticks at 20 Hz
        if (this.furnaceGui?.isOpen) {
          this.furnaceGui.render();
        }
        if (this.brewingGui?.isOpen) {
          this.brewingGui.render();
        }

        // Weather (supports cold/alpine snow with cached biome check)
        const bx = Math.floor(this.player.position.x);
        const bz = Math.floor(this.player.position.z);
        if (
          Number.isNaN(this.lastBiomeBlockX) ||
          Math.abs(bx - this.lastBiomeBlockX) >= 4 ||
          Math.abs(bz - this.lastBiomeBlockZ) >= 4
        ) {
          this.lastBiomeBlockX = bx;
          this.lastBiomeBlockZ = bz;
          this.cachedAtmosBiome = this.world.generator.getBiome(this.player.position.x, this.player.position.z);
        }
        const isColdOrAlpine =
          this.cachedAtmosBiome === BiomeType.SNOWY_TAIGA ||
          (this.cachedAtmosBiome === BiomeType.MOUNTAINS && this.player.position.y >= 92);
        this.weatherSystem.update(dt, this.player.position, this.dayNight, isColdOrAlpine);

        // Pooled Water Splashes & Instanced Particles
        this.splashSystem.update(dt);
        this.tempLookDir.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
        const isDuskOrNight = this.dayNight.getSunElevation() < 0.08;
        this.particleEmitter.update(
          dt,
          this.player.position,
          this.world,
          this.player.currentHeldItemId,
          this.tempLookDir,
          isDuskOrNight
        );

        // Dynamic Atmospheric Fog & Cave Warmth
        this.atmosphere.update({
          scene: this.scene,
          fogEnabled: this.fogEnabled,
          world: this.world,
          player: this.player,
          dayNight: this.dayNight,
          weatherSystem: this.weatherSystem,
          lookDir: this.tempLookDir
        });
        this.sounds.setCaveDepth(this.currentUndergroundFactor);
        this.debugScreen.update(now);
      } else {
        this.simClock.reset();
        // Golden-hour 3D vista orbit on title screen with background chunk streaming
        this.atmosphere.resetUnderground();
        this.sounds.setCaveDepth(0);
        this.titlePanoramaAngle += dt * 0.065;
        const radius = 26;
        const camX = this.titleCenter.x + Math.sin(this.titlePanoramaAngle) * radius;
        const camZ = this.titleCenter.z + Math.cos(this.titlePanoramaAngle) * radius;
        const groundY = this.world.getLoadedOrEstimatedHeight(camX, camZ);
        const camY = Math.max(this.titleCenter.y + 8, groundY + 7);
        this.camera.position.set(camX, camY, camZ);
        this.camera.lookAt(this.titleCenter.x, this.titleCenter.y - 2, this.titleCenter.z);

        this.world.updateAroundPlayer(
          this.titleCenter.x,
          this.titleCenter.z,
          dt,
          true,
          this.titleCenter.x - camX,
          this.titleCenter.z - camZ
        );
        if (this.titleWarmupFrames >= 0) {
          this.titleWarmupFrames++;
          this.titleWarmupElapsedMs += rawDtMs;
          const mountedCore = this.world.countMountedChunksInRadius(0, 0, 1);
          if (this.titleWarmupFrames >= 2 && (mountedCore >= 9 || this.titleWarmupElapsedMs >= 1400)) {
            this.titleWarmupFrames = -1;
            this.isVistaRevealed = true;
            this.revealCanvasVista();
            this.mainMenu.dismissBootSplash();
            this.mainMenu.setVistaWarmupStatus(true, 'World Ready');
          }
        } else if (this.isVistaRevealed && !this.isTransitioningWorld) {
          this.stepIdleShaderWarmup();
        }

        this.dayNight.update(dt, this.titleCenter, 1.0, 'overworld', 0.68);
        this.particleEmitter.update(dt, this.titleCenter, this.world, undefined, this.tempLookDir, false);
      }

      // Sync PBR World Shaders + Atmospheric Aerial Perspective + Post-processing Sun
      const isHeadUnderwater = this.isInGame && this.player ? this.player.isHeadUnderwater : false;
      const sunIntensity =
        this.world.currentDimension === 'overworld'
          ? Math.max(0.05, this.dayNight.sunLight.intensity)
          : 0.4;

      const activeVariantCfg = GRAPHICS_VARIANT_CONFIGS[this.activeGraphicsVariant];
      const rainIntensity = this.isInGame ? this.weatherSystem.rainIntensity : 0.0;
      const wetness = this.isInGame ? this.weatherSystem.getSurfaceWetness() : 0.0;
      const windStrength = this.isInGame ? this.weatherSystem.getWindStrength() : 1.05;
      const sunElev = this.dayNight.getSunElevation();
      const goldenMist = THREE.MathUtils.clamp(1.0 - Math.abs(sunElev - 0.04) / 0.28, 0.0, 1.0);
      const mistStrength = this.isInGame
        ? THREE.MathUtils.clamp((0.20 + goldenMist * 0.30 + rainIntensity * 0.36) * activeVariantCfg.mistMult, 0.10, 0.85)
        : 0.32 * activeVariantCfg.mistMult;
      const lodRadius =
        this.world.currentDimension === 'overworld' ? this.world.lodManager.lodRadiusChunks : 0;
      const effectiveRadiusBlocks =
        lodRadius > this.world.renderDistance + 1
          ? lodRadius * 16.0 * 0.96
          : (this.world.renderDistance - 0.25) * 16.0;
      let fogRange = Math.max(this.isInGame ? 68.0 : 44.0, effectiveRadiusBlocks);

      if (this.world.currentDimension === 'nether') {
        this.shaderZenithScratch.setHex(0x220404);
        this.shaderHorizonScratch.setHex(0x350808);
        fogRange = Math.min(fogRange, 48.0);
      } else if (this.world.currentDimension === 'end') {
        this.shaderZenithScratch.setHex(0x05030c);
        this.shaderHorizonScratch.setHex(0x0b0614);
        fogRange = Math.min(fogRange, 66.0);
      } else {
        this.shaderZenithScratch.copy(this.dayNight.getZenithColor());
        this.shaderHorizonScratch.copy(this.dayNight.getAtmosphericHorizonColor());
        if (this.isInGame && this.currentUndergroundFactor > 0.01) {
          const caveBlend = this.currentUndergroundFactor * 0.96;
          this.shaderZenithScratch.lerp(this.caveDarkScratch, caveBlend);
          this.shaderHorizonScratch.lerp(this.caveDarkScratch, caveBlend);
          fogRange = THREE.MathUtils.lerp(fogRange, 36.0, this.currentUndergroundFactor);
        }
      }

      this.shaderExtraScratch.zenithColor = this.shaderZenithScratch;
      this.shaderExtraScratch.fogRange = fogRange;
      this.shaderExtraScratch.mistStrength = mistStrength;
      this.shaderExtraScratch.rainIntensity = rainIntensity;
      this.shaderExtraScratch.wetness = wetness;
      this.shaderExtraScratch.cloudOffset.copy(this.dayNight.getCloudOffset());
      this.shaderExtraScratch.windStrength = windStrength;

      this.world.updateShaders(
        timeSec,
        this.dayNight.getSunDirection(),
        this.dayNight.getSunColor(),
        this.dayNight.getSkyColor(),
        sunIntensity,
        isHeadUnderwater,
        this.shaderHorizonScratch,
        this.shaderExtraScratch
      );

      const lightRefPos = this.isInGame ? this.player.position : this.titleCenter;
      this.world.updateEntityLightGrid(lightRefPos.x, lightRefPos.y, lightRefPos.z, dt);
      const sectionCullDist = Math.max(fogRange * 1.15, (this.world.renderDistance + 1.5) * 16);
      this.world.updateSectionVisibility(
        this.camera,
        sectionCullDist,
        this.dayNight.csmEnabled ? 128 : 52
      );
      const farCascadeTex = this.dayNight.renderFarCascade(this.renderer, this.scene);
      this.world.updateFarCascade(farCascadeTex, this.dayNight.farShadowMatrix);

      this.renderer.info.reset();
      if (this.rtxPipeline?.isEnabled) {
        this.rtxPipeline.surfaceWetness = wetness;
        this.rtxPipeline.updateSun(
          this.dayNight.getSunPosition(),
          this.dayNight.getSunElevation(),
          timeSec,
          isHeadUnderwater,
          this.isInGame ? this.weatherSystem.getSunAttenuation() : 1.0
        );
        this.rtxPipeline.render(dt);
      } else {
        this.world.clearOpaqueSnapshot?.();
        this.renderer.render(this.scene, this.camera);
      }
    };

    requestAnimationFrame(loop);
  }

  private advanceBenchmarkFlight(dt: number, rawDtMs: number) {
    this.benchWarmupSec += Math.max(dt, Math.min(0.25, rawDtMs * 0.001));
    const isWarm = this.world.chunks.size >= 25 || this.benchWarmupSec >= 3.0;
    const angle = isWarm ? this.benchElapsedSec * 0.55 : 0;
    const radius = 18;
    const cx = Math.cos(angle) * radius;
    const cz = Math.sin(angle) * radius;
    const surfaceY = this.world.getLoadedOrEstimatedHeight(cx, cz);
    const cy = Math.max(66, surfaceY + 16);
    const centerSurface = this.world.getLoadedOrEstimatedHeight(0, 0);
    const lookY = Math.max(60, centerSurface + 4);

    this.player.isFlying = true;
    this.player.velocity.set(0, 0, 0);
    this.player.setPosition(cx, cy, cz);
    this.camera.position.set(cx, cy, cz);
    this.camera.lookAt(0, lookY, 0);

    if (!isWarm) return;

    this.benchElapsedSec += Math.max(dt, Math.min(0.25, rawDtMs * 0.001));
    this.benchFramesMs.push(rawDtMs);

    if (this.benchElapsedSec >= 3.0 && this.benchFramesMs.length >= 12 && !(window as any).__BENCH_RESULT__?.done) {
      const sorted = Float64Array.from(this.benchFramesMs).sort();
      const n = Math.max(1, sorted.length);
      let sum = 0;
      for (let i = 0; i < sorted.length; i++) sum += sorted[i];
      const avgBenchMs = sum / n;
      const p99Ms = sorted[Math.min(n - 1, Math.floor(n * 0.99))];
      const snap = this.debugScreen.getPerfSnapshot();
      (window as any).__BENCH_RESULT__ = {
        done: true,
        preset: this.activeGraphicsPreset,
        frames: this.benchFramesMs.length,
        avgBenchMs: Math.round(avgBenchMs * 100) / 100,
        avgBenchFps: Math.round((1000 / Math.max(0.1, avgBenchMs)) * 10) / 10,
        low1PctBenchFps: Math.round((1000 / Math.max(0.1, p99Ms)) * 10) / 10,
        maxBenchFrameMs: Math.round((sorted[n - 1] ?? avgBenchMs) * 100) / 100,
        ...snap
      };
    }
  }

  private syncManagersDimension(dim: WorkerDimension) {
    if (this.chestManager) this.chestManager.currentDimension = dim;
    if (this.furnaceManager) this.furnaceManager.currentDimension = dim;
    if (this.brewingManager) this.brewingManager.currentDimension = dim;
  }

  private revealCanvasVista() {
    this.renderer?.domElement?.classList?.add('vista-ready');
  }

  public async hostCoopFromCurrentWorld() {
    return this.coop.hostFromCurrentWorld();
  }

  public async joinCoopRoom(opts: { roomCode: string; playerName: string; relayUrl?: string }) {
    return this.coop.joinRoom(opts);
  }

  public dispose() {
    this.menuPreloader?.dispose();
    this.coop.teardown();
    MobResourceCache.onMaterialCreated = null;
    this.disposeWarmupProbeMaterials();
    this.dayNight?.dispose();
    this.world?.dispose();
    this.mobManager?.dispose();
    this.player?.dispose();
  }
}
