import { Player } from '../player/Player';
import { SoundManager } from '../audio/SoundManager';

export class PauseMenu {
  public player: Player;
  public sounds: SoundManager;
  public isPaused: boolean = false;

  private pauseMenuEl: HTMLElement;
  private gamemodeBtn: HTMLElement;
  private saveQuitBtn: HTMLButtonElement | null;
  private pauseFullscreenBtn: HTMLButtonElement | null;
  private pauseRotateBtn: HTMLButtonElement | null;
  private copyShareLinkBtn: HTMLButtonElement | null;
  private pauseCoopBadge: HTMLElement | null;
  private pauseHostCoopBtn: HTMLButtonElement | null;
  private pauseCopyInviteBtn: HTMLButtonElement | null;
  private pauseVoiceRow: HTMLElement | null;
  private pauseVoiceMicBtn: HTMLButtonElement | null;
  private pauseVoiceSpeakerBtn: HTMLButtonElement | null;
  private pauseVoiceModeBtn: HTMLButtonElement | null;
  private currentCoopRoomCode: string | null = null;
  private coopBadgeFlashTimer: ReturnType<typeof setTimeout> | null = null;

  public onResume?: () => void;
  public onSaveWorld?: () => Promise<void> | void;
  public onQuitToTitle?: () => void;
  public onToggleFullscreen?: () => void;
  public onToggleOrientation?: () => void;
  public onBuildShareUrl?: () => string | null;
  public onHostCoopRoom?: () => Promise<void> | void;
  public onCopyCoopInvite?: () => string | null;
  public onToggleVoiceMic?: () => void;
  public onToggleVoiceSpeaker?: () => void;
  public onToggleVoiceMode?: () => void;

  constructor(player: Player, sounds: SoundManager) {
    this.player = player;
    this.sounds = sounds;

    this.pauseMenuEl = document.getElementById('pause-menu')!;
    this.gamemodeBtn = document.getElementById('switch-gamemode-btn')!;
    this.saveQuitBtn = document.getElementById('save-quit-btn') as HTMLButtonElement | null;
    this.pauseFullscreenBtn = document.getElementById('pause-fullscreen-btn') as HTMLButtonElement | null;
    this.pauseRotateBtn = document.getElementById('pause-rotate-btn') as HTMLButtonElement | null;
    this.copyShareLinkBtn = document.getElementById('copy-share-link-btn') as HTMLButtonElement | null;
    this.pauseCoopBadge = document.getElementById('pause-coop-badge');
    this.pauseHostCoopBtn = document.getElementById('pause-host-coop-btn') as HTMLButtonElement | null;
    this.pauseCopyInviteBtn = document.getElementById('pause-copy-invite-btn') as HTMLButtonElement | null;
    this.pauseVoiceRow = document.getElementById('pause-voice-row');
    this.pauseVoiceMicBtn = document.getElementById('pause-voice-mic-btn') as HTMLButtonElement | null;
    this.pauseVoiceSpeakerBtn = document.getElementById('pause-voice-speaker-btn') as HTMLButtonElement | null;
    this.pauseVoiceModeBtn = document.getElementById('pause-voice-mode-btn') as HTMLButtonElement | null;

    this.initButtons();
  }

  public syncFullscreenState(active: boolean) {
    if (!this.pauseFullscreenBtn) {
      this.pauseFullscreenBtn = document.getElementById('pause-fullscreen-btn') as HTMLButtonElement | null;
    }
    if (!this.pauseFullscreenBtn) return;
    this.pauseFullscreenBtn.classList.toggle('active', active);
    this.pauseFullscreenBtn.textContent = `Fullscreen: ${active ? 'ON' : 'OFF'}`;
  }

  public syncOrientationState(locked: boolean) {
    if (!this.pauseRotateBtn) {
      this.pauseRotateBtn = document.getElementById('pause-rotate-btn') as HTMLButtonElement | null;
    }
    if (!this.pauseRotateBtn) return;
    this.pauseRotateBtn.classList.toggle('active', locked);
    this.pauseRotateBtn.textContent = locked ? 'View: Landscape' : 'Rotate View';
  }

  private initButtons() {
    // Clicking menu backdrop resumes immediately
    this.pauseMenuEl.addEventListener('click', (e) => {
      if (e.target === this.pauseMenuEl) {
        this.resume();
      }
    });

    // Back to Game
    document.getElementById('resume-game-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      this.resume();
    });

    // Options in pause
    document.getElementById('options-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      document.getElementById('options-screen')?.classList.remove('hidden');
    });

    // Controls in pause
    document.getElementById('controls-btn')?.addEventListener('click', () => {
      this.sounds.playClick();
      document.getElementById('controls-screen')?.classList.remove('hidden');
    });

    // Fullscreen & Rotate buttons
    this.pauseFullscreenBtn?.addEventListener('click', () => {
      this.sounds.playClick();
      this.onToggleFullscreen?.();
    });

    this.pauseRotateBtn?.addEventListener('click', () => {
      this.sounds.playClick();
      this.onToggleOrientation?.();
    });

    // Copy instant playable Share Link
    this.copyShareLinkBtn?.addEventListener('click', async () => {
      this.sounds.playClick();
      const shareUrl = this.onBuildShareUrl?.();
      if (!shareUrl || !this.copyShareLinkBtn) return;
      this.copyShareLinkBtn.dataset.lastShareUrl = shareUrl;
      const prev = this.copyShareLinkBtn.textContent || 'Share World';
      this.copyShareLinkBtn.textContent = 'Link Copied!';
      setTimeout(() => {
        if (this.copyShareLinkBtn) {
          this.copyShareLinkBtn.textContent = prev;
        }
      }, 1500);
      try {
        await navigator.clipboard?.writeText(shareUrl);
      } catch {
        // Fallback when clipboard permission is unavailable in non-secure / headless contexts
      }
    });

    if (typeof document !== 'undefined') {
      document.addEventListener('fullscreenchange', () => {
        this.syncFullscreenState(!!document.fullscreenElement);
      });
    }

    // Switch gamemode cleanly without leaving stuck flight/sneak toggles
    this.gamemodeBtn.addEventListener('click', () => {
      this.sounds.playClick();
      const ctrl = this.player.controls as {
        setFlightUiState?: (flying: boolean) => void;
        setCreativeModeUi?: (creative: boolean) => void;
        clearSneak?: () => void;
      };
      this.player.isFlying = false;
      ctrl?.clearSneak?.();
      ctrl?.setFlightUiState?.(false);
      if (this.player.gameMode === 'survival') {
        this.player.gameMode = 'creative';
        this.gamemodeBtn.textContent = 'Mode: Creative';
        ctrl?.setCreativeModeUi?.(true);
      } else {
        this.player.gameMode = 'survival';
        this.gamemodeBtn.textContent = 'Mode: Survival';
        ctrl?.setCreativeModeUi?.(false);
      }
    });

    this.pauseCoopBadge?.addEventListener('click', async () => {
      if (!this.currentCoopRoomCode || !this.pauseCoopBadge) return;
      this.sounds.playClick();
      const code = this.currentCoopRoomCode;
      const badge = this.pauseCoopBadge;
      const defaultText = badge.getAttribute?.('data-default-badge-text') || (!badge.textContent?.startsWith('Copied Code:') ? badge.textContent || '' : '');
      if (defaultText && badge.setAttribute) {
        badge.setAttribute('data-default-badge-text', defaultText);
      }
      if (this.coopBadgeFlashTimer !== null) {
        clearTimeout(this.coopBadgeFlashTimer);
      }
      badge.textContent = `Copied Code: ${code}!`;
      this.coopBadgeFlashTimer = setTimeout(() => {
        if (this.pauseCoopBadge) {
          this.pauseCoopBadge.textContent = defaultText || this.pauseCoopBadge.getAttribute?.('data-default-badge-text') || '';
        }
        this.coopBadgeFlashTimer = null;
      }, 1400);
      try {
        await navigator.clipboard?.writeText(code);
      } catch {
        // Fallback when clipboard permission is unavailable
      }
    });

    // Save and Quit
    this.pauseHostCoopBtn?.addEventListener('click', async () => {
      this.sounds.playClick();
      if (this.pauseHostCoopBtn) this.pauseHostCoopBtn.disabled = true;
      try {
        await this.onHostCoopRoom?.();
      } finally {
        if (this.pauseHostCoopBtn) this.pauseHostCoopBtn.disabled = false;
      }
    });

    this.pauseCopyInviteBtn?.addEventListener('click', async () => {
      this.sounds.playClick();
      const url = this.onCopyCoopInvite?.() || this.onBuildShareUrl?.();
      if (!url || !this.pauseCopyInviteBtn) return;
      this.pauseCopyInviteBtn.dataset.lastInviteUrl = url;
      this.pauseCopyInviteBtn.textContent = 'Room Link Copied!';
      setTimeout(() => {
        if (this.pauseCopyInviteBtn) {
          this.pauseCopyInviteBtn.textContent = 'Copy Room Link';
        }
      }, 1800);
      try {
        await navigator.clipboard?.writeText(url);
      } catch {
        // fallback in headless contexts
      }
    });

    this.pauseVoiceMicBtn?.addEventListener('click', () => {
      this.sounds.playClick();
      this.onToggleVoiceMic?.();
    });
    this.pauseVoiceSpeakerBtn?.addEventListener('click', () => {
      this.sounds.playClick();
      this.onToggleVoiceSpeaker?.();
    });
    this.pauseVoiceModeBtn?.addEventListener('click', () => {
      this.sounds.playClick();
      this.onToggleVoiceMode?.();
    });

    this.saveQuitBtn?.addEventListener('click', async () => {
      this.sounds.playClick();
      if (this.saveQuitBtn) this.saveQuitBtn.disabled = true;
      try {
        await this.onQuitToTitle?.();
      } finally {
        if (this.saveQuitBtn) this.saveQuitBtn.disabled = false;
        this.close();
      }
    });
  }

  public syncCoopState(info: { active: boolean; roomCode?: string; isHost?: boolean; peerCount?: number; transport?: string }) {
    if (!info.active || !info.roomCode) {
      this.currentCoopRoomCode = null;
      this.pauseCoopBadge?.classList.add('hidden');
      this.pauseVoiceRow?.classList.add('hidden');
      this.pauseHostCoopBtn?.classList.remove('hidden');
      this.pauseCopyInviteBtn?.classList.add('hidden');
      this.copyShareLinkBtn?.classList.remove('hidden');
      if (this.saveQuitBtn) {
        this.saveQuitBtn.textContent = 'Save & Quit';
      }
      return;
    }
    const normalizedCode = info.roomCode.toUpperCase();
    this.currentCoopRoomCode = normalizedCode;
    if (this.pauseCoopBadge) {
      const isOnline =
        info.transport === 'websocket' || info.transport === 'webrtc' || info.transport === 'internet';
      const modeTag = isOnline ? 'ONLINE' : 'LOCAL';
      const label = `Room: ${normalizedCode} · ${modeTag} · ${info.peerCount ?? 1}/8 Players (${info.isHost ? 'Host' : 'Guest'})`;
      this.pauseCoopBadge.setAttribute?.('data-default-badge-text', label);
      this.pauseCoopBadge.textContent = label;
      this.pauseCoopBadge.title = 'Click to copy Room Code';
      this.pauseCoopBadge.classList.remove('hidden');
    }
    this.pauseVoiceRow?.classList.remove('hidden');
    this.pauseHostCoopBtn?.classList.add('hidden');
    this.pauseCopyInviteBtn?.classList.remove('hidden');
    this.copyShareLinkBtn?.classList.add('hidden');
    if (this.saveQuitBtn) {
      this.saveQuitBtn.textContent = info.isHost ? 'Save & Close Room' : 'Disconnect & Quit';
    }
  }

  public syncVoiceState(info: { active: boolean; micActive?: boolean; deafened?: boolean; mode?: 'squad' | 'proximity' }) {
    if (!this.pauseVoiceRow && typeof document !== 'undefined') {
      this.pauseVoiceRow = document.getElementById('pause-voice-row');
      this.pauseVoiceMicBtn = document.getElementById('pause-voice-mic-btn') as HTMLButtonElement | null;
      this.pauseVoiceSpeakerBtn = document.getElementById('pause-voice-speaker-btn') as HTMLButtonElement | null;
      this.pauseVoiceModeBtn = document.getElementById('pause-voice-mode-btn') as HTMLButtonElement | null;
    }
    if (!info.active) {
      this.pauseVoiceRow?.classList.add('hidden');
      return;
    }
    this.pauseVoiceRow?.classList.remove('hidden');
    if (this.pauseVoiceMicBtn) {
      this.pauseVoiceMicBtn.textContent = info.micActive ? 'Mic: LIVE' : 'Mic: OFF';
      this.pauseVoiceMicBtn.classList.toggle('active', Boolean(info.micActive));
    }
    if (this.pauseVoiceSpeakerBtn) {
      this.pauseVoiceSpeakerBtn.textContent = info.deafened ? 'Speaker: MUTED' : 'Speaker: ON';
      this.pauseVoiceSpeakerBtn.classList.toggle('active', !info.deafened);
    }
    if (this.pauseVoiceModeBtn) {
      this.pauseVoiceModeBtn.textContent = info.mode === 'proximity' ? 'Voice: 3D' : 'Voice: ALL';
    }
  }

  public open() {
    this.isPaused = true;
    this.player.controls.unlockPointer();
    this.gamemodeBtn.textContent = `Mode: ${this.player.gameMode === 'creative' ? 'Creative' : 'Survival'}`;
    if (typeof document !== 'undefined') {
      this.syncFullscreenState(!!document.fullscreenElement);
    }
    this.pauseMenuEl.classList.remove('hidden');
  }

  public close() {
    this.isPaused = false;
    this.pauseMenuEl.classList.add('hidden');
  }

  public resume() {
    this.close();
    this.player.controls.lockPointer();
    this.onResume?.();
  }

  public toggle() {
    if (this.isPaused) {
      this.resume();
    } else {
      this.open();
    }
  }
}
