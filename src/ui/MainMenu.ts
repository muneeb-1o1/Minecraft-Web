import type { MenuClickSound } from '../audio/MenuClickAudio';
import { MILESTONE_V1_LIVE_URL, parseLaunchParams } from '../config/ShareLink';
import { CURRENT_SAVE_VERSION, migrateWorldState, SerializedWorldState, WorldStorage } from '../persistence/WorldStorage';
import {
  hasAmbiguousRoomCodeChars,
  normalizeRoomCode,
  ROOM_CODE_LENGTH,
  sanitizeRoomCodeInput
} from '../multiplayer/RoomCode';

export interface WorldSaveMetadata {
  id: string;
  name: string;
  seed: number;
  gameMode: 'survival' | 'creative';
  worldType: 'default' | 'flat' | 'amplified';
  lastPlayed: number;
  isNewWorld?: boolean;
}

export function resolveWorldSeedInput(raw: string, fallbackSeed: number): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallbackSeed;
  const parsed = parseInt(trimmed, 10);
  if (!Number.isNaN(parsed)) return parsed;
  let h = 0;
  for (let i = 0; i < trimmed.length; i++) {
    h = (h << 5) - h + trimmed.charCodeAt(i);
    h |= 0;
  }
  return Math.abs(h);
}

export class MainMenu {
  public sounds: MenuClickSound;

  private titleScreenEl: HTMLElement;
  private splashTextEl: HTMLElement;

  private worldSelectScreenEl: HTMLElement;
  private worldListEl: HTMLElement;
  private createWorldScreenEl: HTMLElement;
  private optionsScreenEl: HTMLElement;
  private controlsScreenEl: HTMLElement;
  private v1MilestoneScreenEl: HTMLElement | null = null;
  private multiplayerScreenEl: HTMLElement | null = null;
  private coopStatusMsgEl: HTMLElement | null = null;
  private coopPlayerNameInput: HTMLInputElement | null = null;
  private coopRoomCodeInput: HTMLInputElement | null = null;
  private coopRelayInput: HTMLInputElement | null = null;
  private coopHostWorldSelect: HTMLSelectElement | null = null;
  private coopPvpCheckbox: HTMLInputElement | null = null;
  private coopActionBusy: boolean = false;
  private loadingScreenEl: HTMLElement | null = null;
  private loadingBarFill: HTMLElement | null = null;
  private loadingStatus: HTMLElement | null = null;

  private selectedWorldId: string | null = null;
  public pendingWorldLaunch: WorldSaveMetadata | null = null;
  private pendingCreateSeed: number | null = null;
  private createPreviewTimer: ReturnType<typeof setTimeout> | null = null;
  public onStartWorld?: (meta: WorldSaveMetadata) => Promise<void> | void;
  public onPreloadHint?: (meta: WorldSaveMetadata) => void;
  public onPlayV1Local?: () => void;
  public onHostRoom?: (opts: { playerName: string; worldMeta?: WorldSaveMetadata; pvp: boolean; relayUrl?: string; preferredMode?: 'creative' | 'survival' }) => Promise<void> | void;
  public onJoinRoom?: (opts: { roomCode: string; playerName: string; relayUrl?: string }) => Promise<void> | void;
  public onDeleteWorld?: (id: string) => void;
  public onToggleFullscreen?: () => void;
  public onToggleOrientation?: () => void;

  private titleFullscreenBtn: HTMLButtonElement | null = null;
  private titleRotateBtn: HTMLButtonElement | null = null;
  private quickPlayBtn: HTMLButtonElement | null = null;
  private vistaWarmingPill: HTMLElement | null = null;
  private titleEditionBadge: HTMLElement | null = null;
  private worldImportStatusEl: HTMLElement | null = null;
  public lastImportError: string | null = null;

  private splashes = [
    'Instant Browser Voxels!',
    'Explore Solo or Hangout!',
    'Wi-Fi & 4G Ready Co-op!',
    'Live Squad Voice!',
    'Horizon Edition!',
    '100% Pure WebGL!',
    'Smooth 60 FPS!',
    'Build Together Anywhere!'
  ];

  constructor(sounds: MenuClickSound) {
    this.sounds = sounds;

    this.titleScreenEl = document.getElementById('title-screen')!;
    this.splashTextEl = document.getElementById('splash-text')!;
    this.worldSelectScreenEl = document.getElementById('world-select-screen')!;
    this.worldListEl = document.getElementById('world-list')!;
    this.createWorldScreenEl = document.getElementById('create-world-screen')!;
    this.optionsScreenEl = document.getElementById('options-screen')!;
    this.controlsScreenEl = document.getElementById('controls-screen')!;
    this.v1MilestoneScreenEl = document.getElementById('v1-milestone-screen');
    this.multiplayerScreenEl = document.getElementById('multiplayer-screen');
    this.coopStatusMsgEl = document.getElementById('coop-status-msg');
    this.coopPlayerNameInput = document.getElementById('coop-player-name-input') as HTMLInputElement | null;
    this.coopRoomCodeInput = document.getElementById('coop-room-code-input') as HTMLInputElement | null;
    this.coopRelayInput = document.getElementById('coop-relay-input') as HTMLInputElement | null;
    this.coopHostWorldSelect = document.getElementById('coop-host-world-select') as HTMLSelectElement | null;
    this.coopPvpCheckbox = document.getElementById('coop-pvp-checkbox') as HTMLInputElement | null;
    this.loadingScreenEl = document.getElementById('loading-screen');
    this.loadingBarFill = document.getElementById('loading-bar-fill');
    this.loadingStatus = document.getElementById('loading-status');
    this.titleFullscreenBtn = document.getElementById('title-fullscreen-btn') as HTMLButtonElement | null;
    this.titleRotateBtn = document.getElementById('title-rotate-btn') as HTMLButtonElement | null;
    this.quickPlayBtn = document.getElementById('quick-play-btn') as HTMLButtonElement | null;
    this.vistaWarmingPill = document.getElementById('vista-warming-pill');
    this.titleEditionBadge = document.getElementById('title-edition-badge');
    this.isBootSplashVisible = Boolean(this.loadingScreenEl && !this.loadingScreenEl.classList.contains('hidden'));

    this.initSplashText();
    this.initButtons();
    this.syncQuickPlayLabel();
  }

  public isBootSplashVisible: boolean = false;

  public attachSoundManager(sounds: MenuClickSound): void {
    if (this.sounds !== sounds) {
      this.sounds?.dispose?.();
    }
    this.sounds = sounds;
  }

  public setEditionBadge(label: string) {
    if (!this.titleEditionBadge && typeof document !== 'undefined') {
      this.titleEditionBadge = document.getElementById('title-edition-badge');
    }
    if (this.titleEditionBadge) {
      this.titleEditionBadge.textContent = label;
    }
  }

  public setBootProgress(percent: number, label: string) {
    const clamped = Math.max(0, Math.min(100, percent));
    if (this.loadingBarFill) {
      this.loadingBarFill.style.width = `${clamped}%`;
    }
    if (this.loadingStatus) {
      this.loadingStatus.textContent = label;
    }
  }

  public dismissBootSplash() {
    if (!this.isBootSplashVisible) return;
    this.isBootSplashVisible = false;
    this.setBootProgress(100, 'Horizon Ready');
    const loadingEl = this.loadingScreenEl;
    if (!loadingEl) return;
    loadingEl.classList.add('fade-out');
    const finishHide = () => {
      loadingEl.classList.add('hidden');
      loadingEl.classList.remove('fade-out', 'boot-active');
      if (this.loadingBarFill) this.loadingBarFill.style.width = '0%';
    };
    if (typeof window !== 'undefined' && typeof setTimeout === 'function') {
      window.setTimeout(finishHide, 85);
    } else {
      finishHide();
    }
  }

  public setVistaWarmupStatus(ready: boolean, label?: string, opts?: { keepPillVisible?: boolean }) {
    this.titleScreenEl?.classList?.toggle('vista-warming', !ready);
    if (!this.vistaWarmingPill && typeof document !== 'undefined') {
      this.vistaWarmingPill = document.getElementById('vista-warming-pill');
    }
    if (!this.vistaWarmingPill) return;
    if (label) {
      this.vistaWarmingPill.textContent = label;
    }
    const hidePill = ready && !opts?.keepPillVisible;
    this.vistaWarmingPill.classList.toggle('ready', hidePill);
    this.vistaWarmingPill.classList.toggle('hidden', hidePill);
  }

  public getPrimaryLaunchCandidate(): WorldSaveMetadata {
    const worlds = this.loadWorldsFromStorage();
    if (worlds.length > 0) {
      return { ...worlds.slice().sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0))[0] };
    }
    return {
      id: '__default_preview__',
      name: 'Horizon Survival',
      seed: 2026,
      gameMode: 'survival',
      worldType: 'default',
      lastPlayed: 0
    };
  }

  public syncQuickPlayLabel() {
    if (!this.quickPlayBtn) {
      this.quickPlayBtn = document.getElementById('quick-play-btn') as HTMLButtonElement | null;
    }
    if (!this.quickPlayBtn) return;
    const worlds = this.loadWorldsFromStorage();
    if (worlds.length > 0) {
      const latest = worlds.slice().sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0))[0];
      this.quickPlayBtn.textContent = `Continue: ${latest.name}`;
    } else {
      this.quickPlayBtn.textContent = 'Explore Solo';
    }
  }

  public syncFullscreenState(active: boolean) {
    if (!this.titleFullscreenBtn) {
      this.titleFullscreenBtn = document.getElementById('title-fullscreen-btn') as HTMLButtonElement | null;
    }
    if (!this.titleFullscreenBtn) return;
    this.titleFullscreenBtn.classList.toggle('active', active);
    this.titleFullscreenBtn.textContent = active ? '⛶ Exit Full' : '⛶ Fullscreen';
  }

  public syncOrientationState(locked: boolean) {
    if (!this.titleRotateBtn) {
      this.titleRotateBtn = document.getElementById('title-rotate-btn') as HTMLButtonElement | null;
    }
    if (!this.titleRotateBtn) return;
    this.titleRotateBtn.classList.toggle('active', locked);
    this.titleRotateBtn.textContent = locked ? '↻ Landscape' : '↻ Rotate';
  }

  private initSplashText() {
    const splash = this.splashes[Math.floor(Math.random() * this.splashes.length)];
    this.splashTextEl.textContent = splash;
  }

  private initButtons() {
    // 0. Title Corner Native Action Pills
    this.titleFullscreenBtn?.addEventListener('click', () => {
      this.sounds.playClick();
      this.onToggleFullscreen?.();
    });

    this.titleRotateBtn?.addEventListener('click', () => {
      this.sounds.playClick();
      this.onToggleOrientation?.();
    });

    if (typeof document !== 'undefined') {
      document.addEventListener('fullscreenchange', () => {
        this.syncFullscreenState(!!document.fullscreenElement);
      });
    }

    // 0b. 1-Click Quick Play / Resume Last World
    this.quickPlayBtn?.addEventListener('click', () => {
      this.sounds.playClick();
      const worlds = this.loadWorldsFromStorage();
      let targetWorld: WorldSaveMetadata;
      let isFreshWorld = false;
      if (worlds.length > 0) {
        const latest = worlds.slice().sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0))[0];
        targetWorld = { ...latest, lastPlayed: Date.now() };
      } else {
        isFreshWorld = true;
        targetWorld = {
          id: `world_${Date.now()}`,
          name: 'Horizon Survival',
          seed: 2026,
          gameMode: 'survival',
          worldType: 'default',
          lastPlayed: Date.now()
        };
      }
      this.saveWorldToStorage(targetWorld);
      this.syncQuickPlayLabel();
      this.launchWorld(isFreshWorld ? { ...targetWorld, isNewWorld: true } : targetWorld);
    });

    // 1. Singleplayer
    document.getElementById('singleplayer-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      this.openWorldSelect();
    });

    // 2. Options
    document.getElementById('title-options-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      this.optionsScreenEl.classList.remove('hidden');
    });

    // 3. Unified Controls & Guide
    document.getElementById('title-controls-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      this.controlsScreenEl.classList.remove('hidden');
    });

    // 5. Play v1.0.0 Milestone Archive Modal
    document.getElementById('play-v1-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      if (!this.v1MilestoneScreenEl && typeof document !== 'undefined') {
        this.v1MilestoneScreenEl = document.getElementById('v1-milestone-screen');
      }
      this.v1MilestoneScreenEl?.classList.remove('hidden');
    });

    document.getElementById('close-v1-milestone-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      this.v1MilestoneScreenEl?.classList.add('hidden');
    });

    document.getElementById('launch-v1-live-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      if (typeof window !== 'undefined') {
        const opened = window.open?.(MILESTONE_V1_LIVE_URL, '_blank', 'noopener,noreferrer');
        if (!opened && window.location) {
          window.location.href = MILESTONE_V1_LIVE_URL;
        }
      }
    });

    document.getElementById('launch-v1-local-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      this.v1MilestoneScreenEl?.classList.add('hidden');
      if (this.onPlayV1Local) {
        this.onPlayV1Local();
        return;
      }
      const v1Meta: WorldSaveMetadata = {
        id: '__v1_milestone__',
        name: 'Horizon v1.0.0',
        seed: 2026,
        gameMode: 'survival',
        worldType: 'default',
        lastPlayed: Date.now()
      };
      this.launchWorld(v1Meta);
    });

    document.getElementById('multiplayer-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      this.openMultiplayerModal();
    });

    document.getElementById('close-multiplayer-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      this.closeMultiplayerModal();
    });

    const applyRoomCodeSanitization = (rawOverride?: string) => {
      if (!this.coopRoomCodeInput) return;
      const input = this.coopRoomCodeInput;
      const raw = rawOverride !== undefined ? rawOverride : input.value;
      const selStart = input.selectionStart ?? raw.length;
      const sanitized = sanitizeRoomCodeInput(raw);

      // Compute caret position aligned to kept alphanumeric characters
      let targetCaret = sanitized.length;
      if (rawOverride === undefined) {
        let keptBeforeCaret = 0;
        const limit = Math.min(selStart, raw.length);
        for (let i = 0; i < limit; i++) {
          if (/[A-Za-z0-9]/.test(raw[i])) {
            keptBeforeCaret++;
          }
        }
        targetCaret = Math.min(sanitized.length, keptBeforeCaret);
      }

      if (input.value !== sanitized) {
        input.value = sanitized;
        if (typeof document !== 'undefined' && document.activeElement === input && typeof input.setSelectionRange === 'function') {
          try {
            input.setSelectionRange(targetCaret, targetCaret);
          } catch {
            // ignore unsupported input selection environments
          }
        }
      }

      if (hasAmbiguousRoomCodeChars(raw)) {
        this.setMultiplayerStatus('Room codes use uppercase A-Z and 2-9 (no 0, 1, O, or I).', true);
      }
    };

    this.coopRoomCodeInput?.addEventListener('input', () => {
      applyRoomCodeSanitization();
    });
    this.coopRoomCodeInput?.addEventListener('change', () => {
      applyRoomCodeSanitization();
    });
    this.coopRoomCodeInput?.addEventListener('compositionend', () => {
      applyRoomCodeSanitization();
    });
    this.coopRoomCodeInput?.addEventListener('paste', (e) => {
      const pasted = e.clipboardData?.getData('text')?.trim();
      if (!pasted || !this.coopRoomCodeInput) return;
      const queryStart = pasted.indexOf('?');
      const inviteQuery = queryStart >= 0 ? pasted.slice(queryStart).split('#', 1)[0] : pasted;
      const isInviteLink = /(?:^|[?&])(?:room|relay)=/i.test(inviteQuery);
      const parsedInvite = isInviteLink ? parseLaunchParams(inviteQuery) : null;

      e.preventDefault();
      if (isInviteLink) {
        if (!parsedInvite?.room) {
          this.setMultiplayerStatus('This invite link does not contain a valid room code.', true);
          return;
        }
        this.coopRoomCodeInput.value = parsedInvite.room;
        if (parsedInvite.relay && this.coopRelayInput && !this.coopRelayInput.value.trim()) {
          this.coopRelayInput.value = parsedInvite.relay;
        }
        this.setMultiplayerStatus(`Invite ready for room ${parsedInvite.room}. Press Join Room.`, false);
        return;
      }
      applyRoomCodeSanitization(pasted);
    });
    this.coopRoomCodeInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        document.getElementById('coop-join-btn')?.click();
      }
    });

    const setCoopBusy = (busy: boolean) => {
      this.coopActionBusy = busy;
      const joinBtn = document.getElementById('coop-join-btn') as HTMLButtonElement | null;
      const hostBtn = document.getElementById('coop-host-start-btn') as HTMLButtonElement | null;
      if (joinBtn) joinBtn.disabled = busy;
      if (hostBtn) hostBtn.disabled = busy;
    };

    document.getElementById('coop-join-btn')?.addEventListener('click', async () => {
      if (this.coopActionBusy) return;
      this.sounds.playClick();
      const playerName = this.readAndPersistPlayerName();
      if (this.coopRoomCodeInput) {
        this.coopRoomCodeInput.value = sanitizeRoomCodeInput(this.coopRoomCodeInput.value);
      }
      const rawCode = this.coopRoomCodeInput?.value || '';
      const relayUrl = this.readAndPersistRelayUrl();
      if (rawCode.length !== ROOM_CODE_LENGTH) {
        this.setMultiplayerStatus('Enter a valid 6-character uppercase room code.', true);
        return;
      }
      const code = normalizeRoomCode(rawCode);
      if (!code) {
        this.setMultiplayerStatus('Room codes use uppercase A-Z and 2-9 (no 0, 1, O, or I).', true);
        return;
      }
      setCoopBusy(true);
      this.setMultiplayerStatus(`Connecting to room ${code}...`, false);
      try {
        await this.onJoinRoom?.({ roomCode: code, playerName, relayUrl });
      } catch (err) {
        this.setMultiplayerStatus(err instanceof Error ? err.message : 'Failed to join room', true);
      } finally {
        setCoopBusy(false);
      }
    });

    document.getElementById('coop-host-start-btn')?.addEventListener('click', async () => {
      if (this.coopActionBusy) return;
      this.sounds.playClick();
      const playerName = this.readAndPersistPlayerName();
      const selectedId = this.coopHostWorldSelect?.value || '';
      const worlds = this.loadWorldsFromStorage();
      const preferredMode =
        selectedId === '__preset_creative__'
          ? 'creative'
          : selectedId === '__preset_survival__'
            ? 'survival'
            : undefined;
      const worldMeta = preferredMode ? undefined : worlds.find((w) => w.id === selectedId);
      const pvp = Boolean(this.coopPvpCheckbox?.checked);
      const relayUrl = this.readAndPersistRelayUrl();
      setCoopBusy(true);
      this.setMultiplayerStatus('Opening room...', false);
      try {
        await this.onHostRoom?.({ playerName, worldMeta, pvp, relayUrl, preferredMode });
      } catch (err) {
        this.setMultiplayerStatus(err instanceof Error ? err.message : 'Failed to host room', true);
      } finally {
        setCoopBusy(false);
      }
    });

    this.coopHostWorldSelect?.addEventListener('change', () => {
      const selectedId = this.coopHostWorldSelect?.value || '';
      if (!selectedId || selectedId === '__preset_creative__' || selectedId === '__preset_survival__') {
        return;
      }
      const match = this.loadWorldsFromStorage().find((w) => w.id === selectedId);
      if (match) {
        this.onPreloadHint?.({ ...match });
      }
    });

    // Options Done
    document.getElementById('options-done-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      this.optionsScreenEl.classList.add('hidden');
    });

    // Controls Done
    document.getElementById('controls-done-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      this.controlsScreenEl.classList.add('hidden');
    });

    // Create World Screen state & preview helpers
    let createGamemode: 'survival' | 'creative' = 'survival';
    let createWorldType: 'default' | 'flat' | 'amplified' = 'default';

    const buildCreatePreviewMeta = (): WorldSaveMetadata => {
      const nameInput = document.getElementById('new-world-name') as HTMLInputElement | null;
      const seedInput = document.getElementById('new-world-seed') as HTMLInputElement | null;
      const fallbackSeed = this.pendingCreateSeed ?? Math.floor(Math.random() * 1000000);
      this.pendingCreateSeed = fallbackSeed;
      return {
        id: '__create_preview__',
        name: (nameInput?.value ?? '').trim() || 'New World',
        seed: resolveWorldSeedInput(seedInput?.value ?? '', fallbackSeed),
        gameMode: createGamemode,
        worldType: createWorldType,
        lastPlayed: 0,
        isNewWorld: true
      };
    };

    const scheduleCreatePreviewHint = () => {
      this.clearCreatePreviewTimer();
      if (this.createWorldScreenEl.classList.contains('hidden')) return;
      this.createPreviewTimer = setTimeout(() => {
        this.createPreviewTimer = null;
        if (this.createWorldScreenEl.classList.contains('hidden')) return;
        this.onPreloadHint?.(buildCreatePreviewMeta());
      }, 180);
    };

    // World Select Buttons
    document.getElementById('create-new-world-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      this.clearCreatePreviewTimer();
      this.pendingCreateSeed = Math.floor(Math.random() * 1000000);
      const seedInput = document.getElementById('new-world-seed') as HTMLInputElement | null;
      if (seedInput) {
        seedInput.value = '';
      }
      this.worldSelectScreenEl.classList.add('hidden');
      this.createWorldScreenEl.classList.remove('hidden');
      this.onPreloadHint?.(buildCreatePreviewMeta());
    });

    document.getElementById('cancel-world-select-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      this.worldSelectScreenEl.classList.add('hidden');
      this.titleScreenEl.classList.remove('hidden');
    });

    document.getElementById('play-selected-world-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      if (this.selectedWorldId) {
        const worlds = this.loadWorldsFromStorage();
        const world = worlds.find(w => w.id === this.selectedWorldId);
        if (world) {
          const updated: WorldSaveMetadata = { ...world, lastPlayed: Date.now() };
          this.saveWorldToStorage(updated);
          this.worldSelectScreenEl.classList.add('hidden');
          this.launchWorld(updated);
        }
      }
    });

    document.getElementById('export-world-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      if (this.selectedWorldId) {
        void this.exportSelectedWorld(this.selectedWorldId);
      }
    });

    const importInput = document.getElementById('import-world-input') as HTMLInputElement | null;
    document.getElementById('import-world-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      importInput?.click();
    });
    importInput?.addEventListener('change', async () => {
      const file = importInput.files?.[0];
      importInput.value = '';
      if (!file) return;
      await this.importWorldArchiveFile(file);
    });

    // Create World Screen
    const gmBtn = document.getElementById('gamemode-toggle-btn');
    const gmHint = document.getElementById('gamemode-hint');
    gmBtn?.addEventListener('click', () => {
      this.sounds.playClick();
      if (createGamemode === 'survival') {
        createGamemode = 'creative';
        gmBtn.textContent = 'Game Mode: Creative';
        if (gmHint) gmHint.textContent = 'Unlimited resources, free flying, and destroy blocks instantly.';
      } else {
        createGamemode = 'survival';
        gmBtn.textContent = 'Game Mode: Survival';
        if (gmHint) gmHint.textContent = 'Search for resources, craft, gain levels, health and hunger.';
      }
      scheduleCreatePreviewHint();
    });

    const wtBtn = document.getElementById('worldtype-toggle-btn');
    wtBtn?.addEventListener('click', () => {
      this.sounds.playClick();
      if (createWorldType === 'default') {
        createWorldType = 'flat';
        wtBtn.textContent = 'World Type: Superflat';
      } else if (createWorldType === 'flat') {
        createWorldType = 'amplified';
        wtBtn.textContent = 'World Type: Amplified';
      } else {
        createWorldType = 'default';
        wtBtn.textContent = 'World Type: Default';
      }
      scheduleCreatePreviewHint();
    });

    document.getElementById('cancel-create-world-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      this.clearCreatePreviewTimer();
      this.pendingCreateSeed = null;
      this.createWorldScreenEl.classList.add('hidden');
      this.worldSelectScreenEl.classList.remove('hidden');
    });

    const submitCreateWorld = () => {
      document.getElementById('confirm-create-world-btn')?.click();
    };
    document.getElementById('new-world-name')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitCreateWorld();
      }
    });
    const newWorldSeedEl = document.getElementById('new-world-seed');
    newWorldSeedEl?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitCreateWorld();
      }
    });
    newWorldSeedEl?.addEventListener('input', () => {
      scheduleCreatePreviewHint();
    });
    newWorldSeedEl?.addEventListener('change', () => {
      scheduleCreatePreviewHint();
    });

    document.getElementById('confirm-create-world-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      this.clearCreatePreviewTimer();
      const nameInput = document.getElementById('new-world-name') as HTMLInputElement | null;
      const seedInput = document.getElementById('new-world-seed') as HTMLInputElement | null;

      const worldName = (nameInput?.value ?? '').trim() || 'New World';
      const fallbackSeed = this.pendingCreateSeed ?? Math.floor(Math.random() * 1000000);
      const seed = resolveWorldSeedInput(seedInput?.value ?? '', fallbackSeed);
      this.pendingCreateSeed = null;

      const meta: WorldSaveMetadata = {
        id: `world_${Date.now()}`,
        name: worldName,
        seed,
        gameMode: createGamemode,
        worldType: createWorldType,
        lastPlayed: Date.now()
      };

      this.saveWorldToStorage(meta);
      this.createWorldScreenEl.classList.add('hidden');
      this.launchWorld({ ...meta, isNewWorld: true });
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        if (this.multiplayerScreenEl && !this.multiplayerScreenEl.classList.contains('hidden')) {
          this.closeMultiplayerModal();
        } else if (this.v1MilestoneScreenEl && !this.v1MilestoneScreenEl.classList.contains('hidden')) {
          this.v1MilestoneScreenEl.classList.add('hidden');
        } else if (!this.createWorldScreenEl.classList.contains('hidden')) {
          this.clearCreatePreviewTimer();
          this.pendingCreateSeed = null;
          this.createWorldScreenEl.classList.add('hidden');
          this.worldSelectScreenEl.classList.remove('hidden');
        } else if (!this.worldSelectScreenEl.classList.contains('hidden')) {
          this.worldSelectScreenEl.classList.add('hidden');
          this.titleScreenEl.classList.remove('hidden');
        } else if (!this.titleScreenEl.classList.contains('hidden')) {
          if (!this.optionsScreenEl.classList.contains('hidden')) {
            this.optionsScreenEl.classList.add('hidden');
          } else if (!this.controlsScreenEl.classList.contains('hidden')) {
            this.controlsScreenEl.classList.add('hidden');
          }
        }
      });
    }
  }

  public openWorldSelect() {
    this.titleScreenEl.classList.add('hidden');
    this.worldSelectScreenEl.classList.remove('hidden');
    this.renderWorldList();
  }

  public renderWorldList() {
    const worlds = this.loadWorldsFromStorage();
    this.worldListEl.innerHTML = '';

    const playBtn = document.getElementById('play-selected-world-btn') as HTMLButtonElement | null;
    const exportBtn = document.getElementById('export-world-btn') as HTMLButtonElement | null;
    if (playBtn) playBtn.disabled = true;
    if (exportBtn) exportBtn.disabled = true;
    this.selectedWorldId = null;

    if (worlds.length === 0) {
      this.worldListEl.innerHTML = '<div style="color: #888; padding: 12px; text-align: center;">No worlds found. Create one!</div>';
      return;
    }

    worlds.forEach(w => {
      const item = document.createElement('div');
      item.className = 'world-item';

      const infoEl = document.createElement('div');
      const nameEl = document.createElement('div');
      nameEl.style.fontWeight = 'bold';
      nameEl.style.color = '#fff';
      nameEl.textContent = w.name;

      const subEl = document.createElement('div');
      subEl.style.fontSize = '10px';
      subEl.style.color = '#aaa';
      subEl.textContent = `${w.gameMode.toUpperCase()} • ${w.worldType.toUpperCase()} • Seed: ${w.seed}`;

      infoEl.appendChild(nameEl);
      infoEl.appendChild(subEl);

      const metaRight = document.createElement('div');
      metaRight.className = 'world-item-meta';

      const dateEl = document.createElement('div');
      dateEl.style.fontSize = '10px';
      dateEl.style.color = '#888';
      dateEl.textContent = new Date(w.lastPlayed).toLocaleDateString();

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'mc-btn world-delete-btn';
      deleteBtn.textContent = 'Delete';
      deleteBtn.title = `Delete ${w.name}`;
      deleteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.sounds.playClick();
        this.deleteWorld(w.id);
      });

      metaRight.appendChild(dateEl);
      metaRight.appendChild(deleteBtn);

      item.appendChild(infoEl);
      item.appendChild(metaRight);

      item.addEventListener('click', () => {
        this.sounds.playClick();
        this.worldListEl.querySelectorAll('.world-item').forEach(el => el.classList.remove('selected'));
        item.classList.add('selected');
        this.selectedWorldId = w.id;
        if (playBtn) playBtn.disabled = false;
        if (exportBtn) exportBtn.disabled = false;
        this.onPreloadHint?.({ ...w });
      });

      item.addEventListener('dblclick', () => {
        this.sounds.playClick();
        const updated: WorldSaveMetadata = { ...w, lastPlayed: Date.now() };
        this.saveWorldToStorage(updated);
        this.worldSelectScreenEl.classList.add('hidden');
        this.launchWorld(updated);
      });

      this.worldListEl.appendChild(item);
    });
  }

  private deleteWorld(id: string) {
    const worlds = this.loadWorldsFromStorage().filter(w => w.id !== id);
    localStorage.setItem('minecraft_worlds', JSON.stringify(worlds));
    this.onDeleteWorld?.(id);
    this.renderWorldList();
    this.syncQuickPlayLabel();
  }

  private loadWorldsFromStorage(): WorldSaveMetadata[] {
    try {
      const data = localStorage.getItem('minecraft_worlds');
      return data ? JSON.parse(data) : [];
    } catch {
      return [];
    }
  }

  public saveWorldToStorage(meta: WorldSaveMetadata) {
    const persisted: WorldSaveMetadata = {
      id: meta.id,
      name: meta.name,
      seed: meta.seed,
      gameMode: meta.gameMode,
      worldType: meta.worldType,
      lastPlayed: meta.lastPlayed
    };
    const worlds = this.loadWorldsFromStorage();
    const existingIdx = worlds.findIndex(w => w.id === persisted.id);
    if (existingIdx >= 0) {
      worlds[existingIdx] = persisted;
    } else {
      worlds.unshift(persisted);
    }
    localStorage.setItem('minecraft_worlds', JSON.stringify(worlds));
    this.syncQuickPlayLabel();
  }

  private clearCreatePreviewTimer() {
    if (this.createPreviewTimer !== null) {
      clearTimeout(this.createPreviewTimer);
      this.createPreviewTimer = null;
    }
  }

  public async launchWorld(meta: WorldSaveMetadata) {
    this.clearCreatePreviewTimer();
    this.isBootSplashVisible = false;
    this.pendingWorldLaunch = meta;
    this.titleScreenEl.classList.add('hidden');
    if (this.loadingScreenEl) {
      this.loadingScreenEl.classList.remove('hidden', 'fade-out', 'boot-active');
      if (this.loadingBarFill) this.loadingBarFill.style.width = '60%';
      if (this.loadingStatus) this.loadingStatus.textContent = 'Generating Terrain...';
    }

    const yieldFrame = typeof requestAnimationFrame === 'function'
      ? (cb: () => void) => requestAnimationFrame(() => cb())
      : (cb: () => void) => setTimeout(cb, 0);

    await new Promise<void>((resolve) => yieldFrame(resolve));

    if (this.loadingScreenEl) {
      if (this.loadingBarFill) this.loadingBarFill.style.width = '92%';
      if (this.loadingStatus) this.loadingStatus.textContent = 'Entering World...';
    }

    try {
      await Promise.resolve(this.onStartWorld?.(meta));
    } finally {
      if (this.loadingScreenEl) {
        if (this.loadingBarFill) this.loadingBarFill.style.width = '100%';
        this.loadingScreenEl.classList.add('hidden');
        if (this.loadingBarFill) this.loadingBarFill.style.width = '0%';
      }
    }
  }

  public ensureSharedWorldMeta(opts: {
    seed: number;
    name?: string;
    gameMode?: 'survival' | 'creative';
    worldType?: 'default' | 'flat' | 'amplified';
  }): WorldSaveMetadata {
    const seed = Math.trunc(opts.seed);
    const gameMode = opts.gameMode || 'survival';
    const worldType = opts.worldType || 'default';
    const id = `shared_${seed}_${worldType}_${gameMode}`;
    const worlds = this.loadWorldsFromStorage();
    const existing = worlds.find((w) => w.id === id);
    const meta: WorldSaveMetadata = {
      id,
      name: opts.name || existing?.name || `Shared World (${seed})`,
      seed,
      gameMode,
      worldType,
      lastPlayed: Date.now()
    };
    this.saveWorldToStorage(meta);
    return meta;
  }

  public async exportSelectedWorld(worldId: string): Promise<void> {
    const worlds = this.loadWorldsFromStorage();
    const meta = worlds.find((w) => w.id === worldId);
    if (!meta) return;

    const loaded = await WorldStorage.loadWorld(worldId);
    const baseState: SerializedWorldState =
      loaded ||
      migrateWorldState({
        version: CURRENT_SAVE_VERSION,
        savedAt: Date.now(),
        seed: meta.seed,
        worldType: meta.worldType,
        dimension: 'overworld',
        time: 4200,
        dayCount: 0,
        weather: 'clear',
        player: {
          pos: [0, 72, 0],
          yaw: 0,
          pitch: 0,
          health: 20,
          hunger: 20,
          saturation: 5,
          air: 300,
          xp: 0,
          level: 0,
          gameMode: meta.gameMode,
          isFlying: meta.gameMode === 'creative',
          respawnPoint: null
        },
        inventory: { slots: [], armorSlots: [], selectedHotbarIndex: 0 },
        modifiedChunks: { overworld: [], nether: [], end: [] },
        chests: {},
        furnaces: [],
        redstoneLevers: [],
        advancements: []
      });

    const bytes = await WorldStorage.packWorldArchive(meta, baseState);
    if (typeof document === 'undefined' || typeof URL === 'undefined') return;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: 'application/gzip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeName = (meta.name || 'world').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 32) || 'world';
    a.download = `${safeName}.mcweb`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  private setWorldImportStatus(msg: string, isError: boolean) {
    if (typeof document === 'undefined' || !this.worldSelectScreenEl) return;
    if (!this.worldImportStatusEl && typeof document.getElementById === 'function') {
      this.worldImportStatusEl = document.getElementById('world-import-status');
    }
    if (!this.worldImportStatusEl && typeof document.createElement === 'function' && typeof this.worldSelectScreenEl.querySelector === 'function') {
      const dialog = this.worldSelectScreenEl.querySelector('.world-select-dialog') ?? this.worldSelectScreenEl;
      if (typeof dialog.appendChild === 'function') {
        const el = document.createElement('div');
        el.id = 'world-import-status';
        el.style.marginTop = '8px';
        el.style.fontSize = '12px';
        el.style.textAlign = 'center';
        dialog.appendChild(el);
        this.worldImportStatusEl = el;
      }
    }
    if (!this.worldImportStatusEl) return;
    this.worldImportStatusEl.textContent = msg;
    if (this.worldImportStatusEl.style) {
      this.worldImportStatusEl.style.color = isError ? '#f87171' : '#4ade80';
    }
  }

  public async importWorldArchiveFile(file: File): Promise<WorldSaveMetadata | null> {
    this.lastImportError = null;
    try {
      const buf = await file.arrayBuffer();
      const { meta, state } = await WorldStorage.unpackWorldArchive(new Uint8Array(buf));
      const existing = this.loadWorldsFromStorage();
      const collision = existing.some((w) => w.id === meta.id);
      const finalId = collision ? `world_${Date.now()}` : meta.id;
      const finalMeta: WorldSaveMetadata = {
        ...meta,
        id: finalId,
        lastPlayed: Date.now()
      };
      await WorldStorage.saveWorld(finalId, state);
      this.saveWorldToStorage(finalMeta);
      this.renderWorldList();
      this.setWorldImportStatus(`Imported "${finalMeta.name}"`, false);
      return finalMeta;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid .mcweb world file';
      this.lastImportError = msg;
      this.setWorldImportStatus(`Import failed: ${msg}`, true);
      return null;
    }
  }

  public showTitleScreen() {
    this.syncQuickPlayLabel();
    this.titleScreenEl.classList.remove('hidden');
  }

  public hideTitleScreen() {
    this.titleScreenEl.classList.add('hidden');
  }

  public getPreferredPlayerName(): string {
    let saved = '';
    try {
      saved = localStorage?.getItem('mc_coop_name') || '';
    } catch {
      saved = '';
    }
    const clean = saved.trim().slice(0, 16);
    if (clean) return clean;
    const generated = `Builder${Math.floor(10 + Math.random() * 89)}`;
    try {
      localStorage?.setItem('mc_coop_name', generated);
    } catch {
      // ignore storage failure in restricted environments
    }
    return generated;
  }

  private readAndPersistPlayerName(): string {
    const raw = (this.coopPlayerNameInput?.value || '').trim().slice(0, 16);
    const name = raw || this.getPreferredPlayerName();
    try {
      localStorage?.setItem('mc_coop_name', name);
    } catch {
      // ignore
    }
    if (this.coopPlayerNameInput) this.coopPlayerNameInput.value = name;
    return name;
  }

  public getPreferredRelayUrl(): string | undefined {
    const field = (this.coopRelayInput?.value || '').trim().slice(0, 180);
    if (field) return field;
    try {
      const saved = (localStorage?.getItem('mc_coop_relay') || '').trim().slice(0, 180);
      return saved || undefined;
    } catch {
      return undefined;
    }
  }

  private readAndPersistRelayUrl(): string | undefined {
    const raw = (this.coopRelayInput?.value || '').trim().slice(0, 180);
    try {
      if (raw) {
        localStorage?.setItem('mc_coop_relay', raw);
      } else {
        localStorage?.removeItem('mc_coop_relay');
      }
    } catch {
      // ignore
    }
    return raw || undefined;
  }

  public openMultiplayerModal(prefillRoom?: string, prefillRelay?: string, statusMsg?: string) {
    if (!this.multiplayerScreenEl && typeof document !== 'undefined') {
      this.multiplayerScreenEl = document.getElementById('multiplayer-screen');
      this.coopStatusMsgEl = document.getElementById('coop-status-msg');
      this.coopPlayerNameInput = document.getElementById('coop-player-name-input') as HTMLInputElement | null;
      this.coopRoomCodeInput = document.getElementById('coop-room-code-input') as HTMLInputElement | null;
      this.coopRelayInput = document.getElementById('coop-relay-input') as HTMLInputElement | null;
      this.coopHostWorldSelect = document.getElementById('coop-host-world-select') as HTMLSelectElement | null;
      this.coopPvpCheckbox = document.getElementById('coop-pvp-checkbox') as HTMLInputElement | null;
    }

    if (this.coopPlayerNameInput) {
      this.coopPlayerNameInput.value = this.getPreferredPlayerName();
    }
    if (this.coopRoomCodeInput && prefillRoom) {
      this.coopRoomCodeInput.value = sanitizeRoomCodeInput(prefillRoom);
    }
    if (this.coopRelayInput) {
      if (prefillRelay) {
        this.coopRelayInput.value = prefillRelay;
      } else if (!this.coopRelayInput.value.trim()) {
        const savedRelay = this.getPreferredRelayUrl();
        if (savedRelay) this.coopRelayInput.value = savedRelay;
      }
    }
    if (this.coopHostWorldSelect) {
      const worlds = this.loadWorldsFromStorage();
      this.coopHostWorldSelect.textContent = '';
      const creativePreset = document.createElement('option');
      creativePreset.value = '__preset_creative__';
      creativePreset.textContent = 'New Creative Hangout (Build & Fly)';
      this.coopHostWorldSelect.appendChild(creativePreset);

      const survivalPreset = document.createElement('option');
      survivalPreset.value = '__preset_survival__';
      survivalPreset.textContent = 'New Survival Adventure';
      this.coopHostWorldSelect.appendChild(survivalPreset);

      for (const w of worlds.slice().sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0))) {
        const opt = document.createElement('option');
        opt.value = w.id;
        opt.textContent = `${w.name} (${w.gameMode}, ${w.worldType})`;
        this.coopHostWorldSelect.appendChild(opt);
      }
    }
    if (statusMsg) {
      this.setMultiplayerStatus(statusMsg, false);
    } else {
      this.setMultiplayerStatus('Works over Wi-Fi, 4G/5G & mobile. Enter a code or open a room.', false);
    }
    this.multiplayerScreenEl?.classList.remove('hidden');
  }

  public closeMultiplayerModal() {
    this.multiplayerScreenEl?.classList.add('hidden');
  }

  public setMultiplayerStatus(msg: string, isError: boolean = false) {
    if (!this.coopStatusMsgEl && typeof document !== 'undefined') {
      this.coopStatusMsgEl = document.getElementById('coop-status-msg');
    }
    if (!this.coopStatusMsgEl) return;
    this.coopStatusMsgEl.textContent = msg;
    this.coopStatusMsgEl.classList.toggle('error', isError);
  }
}
