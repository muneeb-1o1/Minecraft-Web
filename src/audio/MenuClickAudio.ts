export interface MenuClickSound {
  playClick(): void;
  setMasterVolume?(vol: number): void;
  dispose?(): void;
}

export class MenuClickAudio implements MenuClickSound {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private volume: number = 0.8;
  private lastClickMs: number = -Infinity;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const win = window as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const AudioCtxClass = win.AudioContext || win.webkitAudioContext;
    if (!AudioCtxClass) return null;

    try {
      if (!this.ctx) {
        const ctx = new AudioCtxClass();
        const masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(this.volume, ctx.currentTime);
        masterGain.connect(ctx.destination);
        this.ctx = ctx;
        this.masterGain = masterGain;
      }

      if (this.ctx.state === 'suspended') {
        const resumePromise = this.ctx.resume?.();
        if (resumePromise && typeof resumePromise.catch === 'function') {
          resumePromise.catch(() => {});
        }
      }

      return this.ctx;
    } catch {
      this.ctx = null;
      this.masterGain = null;
      return null;
    }
  }

  public setMasterVolume(vol: number): void {
    if (!Number.isFinite(vol)) return;
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx) {
      try {
        this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.05);
      } catch {
        // Ignore errors if context is closing or closed
      }
    }
  }

  public playClick(): void {
    const nowMs =
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
    if (nowMs - this.lastClickMs < 45) return;

    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;

    this.lastClickMs = nowMs;

    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(900, now);
      gain.gain.setValueAtTime(0.2, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.03);

      osc.connect(gain);
      gain.connect(this.masterGain);

      osc.start(now);
      osc.stop(now + 0.03);
    } catch {
      // Ignore WebAudio node scheduling errors
    }
  }

  public dispose(): void {
    try {
      const closeResult = this.ctx?.close?.();
      if (closeResult && typeof (closeResult as Promise<void>).catch === 'function') {
        (closeResult as Promise<void>).catch(() => {});
      }
    } catch {
      // Ignore close errors
    } finally {
      this.ctx = null;
      this.masterGain = null;
    }
  }
}
