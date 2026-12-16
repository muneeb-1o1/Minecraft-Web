import { SoundGroup } from '../world/BlockTypes';
import { AmbientMusicPlayer } from './AmbientMusicPlayer';
import { AmbienceSynth } from './AmbienceSynth';

export class SoundManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private ambienceGain: GainNode | null = null;
  private underwaterFilter: BiquadFilterNode | null = null;
  private isUnderwater: boolean = false;
  private caveDepth: number = 0;
  private volume: number = 0.8;
  private musicVolume: number = 0.4;
  private sfxVolume: number = 1.0;
  private ambienceVolume: number = 0.8;
  private readonly musicPlayer: AmbientMusicPlayer;
  private readonly ambienceSynth: AmbienceSynth;

  // Pre-generated noise buffers (zero per-sound buffer allocations!)
  private noiseBuffer1s: AudioBuffer | null = null;
  private noiseBuffer3s: AudioBuffer | null = null;
  private pinkNoiseBuffer3s: AudioBuffer | null = null;
  private noiseBufferTimer: ReturnType<typeof setTimeout> | null = null;


  // Concurrent SFX voice limiter & anti-distortion cooldown tracking
  private readonly maxConcurrentVoices: number = 16;
  private activeVoiceUntilMs: number[] = [];
  private lastSoundTriggerMs: Map<string, number> = new Map();

  constructor() {
    this.musicPlayer = new AmbientMusicPlayer({
      hasWebAudio: () => this.hasWebAudio(),
      ensureContext: () => this.ensureContext(),
      getMusicGain: () => this.musicGain
    });
    this.ambienceSynth = new AmbienceSynth({
      hasWebAudio: () => this.hasWebAudio(),
      ensureContext: () => this.ensureContext(),
      getContext: () => this.ctx,
      getAmbienceGain: () => this.ambienceGain,
      getMasterGain: () => this.masterGain,
      getSfxGain: () => this.sfxGain,
      getNoiseBuffer: (duration, pink) => this.getNoiseBuffer(duration, pink),
      createNoiseSource: (duration, startTime, pink) => this.createNoiseSource(duration, startTime, pink),
      tryAcquireVoice: (key, durationMs, minCooldownMs) => this.tryAcquireVoice(key, durationMs, minCooldownMs)
    });
    // AudioContext will be initialized on first user interaction.
    // Include touchstart & pointerdown because touch controls call preventDefault() on touchstart,
    // which suppresses synthetic click events on mobile browsers.
    if (typeof window !== 'undefined') {
      const unlock = () => this.ensureContext();
      window.addEventListener('touchstart', unlock, { once: true, passive: true });
      window.addEventListener('pointerdown', unlock, { once: true, passive: true });
      window.addEventListener('click', unlock, { once: true });
      window.addEventListener('keydown', unlock, { once: true });
    }
  }

  private hasWebAudio(): boolean {
    if (typeof window === 'undefined') return false;
    const win = window as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    return Boolean(win.AudioContext || win.webkitAudioContext);
  }

  public getMaxConcurrentVoices(): number {
    return this.maxConcurrentVoices;
  }

  public getActiveVoiceCount(
    nowMs: number = typeof performance !== 'undefined' ? performance.now() : Date.now()
  ): number {
    for (let i = this.activeVoiceUntilMs.length - 1; i >= 0; i--) {
      if (this.activeVoiceUntilMs[i] <= nowMs) {
        this.activeVoiceUntilMs.splice(i, 1);
      }
    }
    return this.activeVoiceUntilMs.length;
  }

  public tryAcquireVoice(
    soundKey: string,
    durationMs: number = 200,
    minCooldownMs: number = 25,
    nowMs: number = typeof performance !== 'undefined' ? performance.now() : Date.now()
  ): boolean {
    for (let i = this.activeVoiceUntilMs.length - 1; i >= 0; i--) {
      if (this.activeVoiceUntilMs[i] <= nowMs) {
        this.activeVoiceUntilMs.splice(i, 1);
      }
    }

    const prevTrigger = this.lastSoundTriggerMs.get(soundKey);
    if (prevTrigger !== undefined && nowMs - prevTrigger < minCooldownMs) {
      return false;
    }

    if (this.activeVoiceUntilMs.length >= this.maxConcurrentVoices) {
      return false;
    }

    this.lastSoundTriggerMs.set(soundKey, nowMs);
    this.activeVoiceUntilMs.push(nowMs + Math.max(10, durationMs));
    return true;
  }

  public ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtxClass = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtxClass();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.setValueAtTime(this.volume, this.ctx.currentTime);

      this.underwaterFilter = this.ctx.createBiquadFilter();
      this.underwaterFilter.type = 'lowpass';
      this.underwaterFilter.frequency.setValueAtTime(this.computeMasterFilterFreq(), this.ctx.currentTime);
      this.underwaterFilter.Q.setValueAtTime(1.0, this.ctx.currentTime);

      this.masterGain.connect(this.underwaterFilter);
      this.underwaterFilter.connect(this.ctx.destination);

      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.setValueAtTime(this.sfxVolume, this.ctx.currentTime);
      this.sfxGain.connect(this.masterGain);

      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.setValueAtTime(this.musicVolume * 0.35, this.ctx.currentTime);
      this.musicGain.connect(this.masterGain);

      this.ambienceGain = this.ctx.createGain();
      this.ambienceGain.gain.setValueAtTime(this.ambienceVolume, this.ctx.currentTime);
      this.ambienceGain.connect(this.masterGain);

      const createdCtx = this.ctx;
      if (this.noiseBufferTimer !== null) {
        clearTimeout(this.noiseBufferTimer);
      }
      this.noiseBufferTimer = this.scheduleDeferredTask(() => {
        this.noiseBufferTimer = null;
        if (this.ctx !== createdCtx || createdCtx.state === 'closed') return;
        this.initCachedNoiseBuffers(createdCtx);
      }, 0);
      this.musicPlayer.initReverbBus(createdCtx);
    }

    if (this.ctx.state === 'suspended') {
      try {
        const resumePromise = this.ctx.resume?.();
        if (resumePromise && typeof resumePromise.catch === 'function') {
          resumePromise.catch(() => {});
        }
      } catch (_) {}
    }

    return this.ctx;
  }

  private scheduleDeferredTask(fn: () => void, delayMs: number): ReturnType<typeof setTimeout> {
    const scheduler =
      typeof window !== 'undefined' && typeof window.setTimeout === 'function'
        ? window.setTimeout.bind(window)
        : setTimeout;
    const handle = scheduler(fn, delayMs) as ReturnType<typeof setTimeout>;
    const maybeTimer = handle as unknown as { unref?: () => void } | null;
    if (maybeTimer && typeof maybeTimer.unref === 'function') {
      maybeTimer.unref();
    }
    return handle;
  }

  private ensureWhiteNoiseBuffer(ctx: AudioContext, durationSeconds: 1.0 | 3.0): AudioBuffer {
    if (durationSeconds === 1.0 && this.noiseBuffer1s) return this.noiseBuffer1s;
    if (durationSeconds === 3.0 && this.noiseBuffer3s) return this.noiseBuffer3s;

    const rate = ctx.sampleRate;
    const len = Math.max(1, Math.floor(rate * durationSeconds));
    const buffer = ctx.createBuffer(1, len, rate);
    const out = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) {
      out[i] = Math.random() * 2 - 1;
    }

    if (durationSeconds === 1.0) {
      this.noiseBuffer1s = buffer;
    } else {
      this.noiseBuffer3s = buffer;
    }
    return buffer;
  }

  private ensurePinkNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.pinkNoiseBuffer3s) return this.pinkNoiseBuffer3s;

    const rate = ctx.sampleRate;
    const len3 = Math.max(1, Math.floor(rate * 3.0));
    const buffer = ctx.createBuffer(1, len3, rate);
    const pinkOut = buffer.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len3; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const sample = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
      pinkOut[i] = Math.max(-1, Math.min(1, sample));
    }
    this.pinkNoiseBuffer3s = buffer;
    return buffer;
  }

  private initCachedNoiseBuffers(ctx: AudioContext) {
    this.ensureWhiteNoiseBuffer(ctx, 1.0);
    this.ensureWhiteNoiseBuffer(ctx, 3.0);
    this.ensurePinkNoiseBuffer(ctx);
  }

  private getNoiseBuffer(duration: number, pink: boolean = false): AudioBuffer {
    const ctx = this.ensureContext();
    if (pink) {
      return this.pinkNoiseBuffer3s ?? this.ensurePinkNoiseBuffer(ctx);
    }
    if (duration <= 1.0) {
      return this.noiseBuffer1s ?? this.ensureWhiteNoiseBuffer(ctx, 1.0);
    }
    return this.noiseBuffer3s ?? this.ensureWhiteNoiseBuffer(ctx, 3.0);
  }

  private createNoiseSource(duration: number, startTime: number, pink: boolean = false): AudioBufferSourceNode {
    const ctx = this.ensureContext();
    const buffer = this.getNoiseBuffer(duration, pink);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    if (duration > buffer.duration) {
      source.loop = true;
    }
    const maxOffset = Math.max(0, buffer.duration - Math.min(duration, buffer.duration));
    const offset = maxOffset > 0.01 ? Math.random() * maxOffset : 0;
    source.start(startTime, offset);
    source.stop(startTime + duration);
    return source;
  }

  private voiceDucking: boolean = false;

  public setVoiceDucking(active: boolean) {
    if (this.voiceDucking === active) return;
    this.voiceDucking = active;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const musicScale = active ? 0.35 : 1.0;
    const sfxScale = active ? 0.72 : 1.0;
    const ambScale = active ? 0.45 : 1.0;
    this.musicGain?.gain.setTargetAtTime(this.musicVolume * 0.35 * musicScale, t, 0.16);
    this.sfxGain?.gain.setTargetAtTime(this.sfxVolume * sfxScale, t, 0.16);
    this.ambienceGain?.gain.setTargetAtTime(this.ambienceVolume * ambScale, t, 0.16);
  }

  public setVolume(val: number) {
    this.volume = Math.max(0, Math.min(1, val));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.05);
    }
  }

  public setMusicVolume(val: number) {
    this.musicVolume = Math.max(0, Math.min(1, val));
    if (this.musicGain && this.ctx) {
      const scale = this.voiceDucking ? 0.35 : 1.0;
      this.musicGain.gain.setTargetAtTime(this.musicVolume * 0.35 * scale, this.ctx.currentTime, 0.05);
    }
  }

  public setSfxVolume(val: number) {
    this.sfxVolume = Math.max(0, Math.min(1, val));
    if (this.sfxGain && this.ctx) {
      const scale = this.voiceDucking ? 0.72 : 1.0;
      this.sfxGain.gain.setTargetAtTime(this.sfxVolume * scale, this.ctx.currentTime, 0.05);
    }
  }

  public setAmbienceVolume(val: number) {
    this.ambienceVolume = Math.max(0, Math.min(1, val));
    if (this.ambienceGain && this.ctx) {
      const scale = this.voiceDucking ? 0.45 : 1.0;
      this.ambienceGain.gain.setTargetAtTime(this.ambienceVolume * scale, this.ctx.currentTime, 0.05);
    }
  }

  private computeMasterFilterFreq(): number {
    if (this.isUnderwater) return 380;
    return 20000 - this.caveDepth * 15800;
  }

  private updateMasterFilterFrequency() {
    if (this.ctx && this.underwaterFilter) {
      const targetFreq = this.computeMasterFilterFreq();
      this.underwaterFilter.frequency.setTargetAtTime(targetFreq, this.ctx.currentTime, 0.08);
    }
  }

  public setUnderwater(underwater: boolean) {
    if (this.isUnderwater === underwater) return;
    this.isUnderwater = underwater;
    this.updateMasterFilterFrequency();
  }

  public setCaveDepth(factor: number) {
    const clamped = Math.max(0, Math.min(1, factor));
    if (
      Math.abs(this.caveDepth - clamped) < 0.02 &&
      !(clamped === 0 && this.caveDepth > 0) &&
      !(clamped === 1 && this.caveDepth < 1)
    ) {
      return;
    }
    this.caveDepth = clamped;
    this.updateMasterFilterFrequency();
  }

  // Play footstep sound
  public playFootstep(group: SoundGroup = 'grass') {
    if (!this.tryAcquireVoice('footstep', 120)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    if (group === 'grass' || group === 'gravel' || group === 'sand') {
      const noise = this.createNoiseSource(0.12, now, group === 'grass');

      const filter = ctx.createBiquadFilter();
      filter.type = group === 'grass' ? 'lowpass' : 'bandpass';
      filter.frequency.setValueAtTime(group === 'grass' ? 600 : 1200, now);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.2, now);
      gain.gain.exponentialRampToValueAtTime(0.01, now + 0.1);

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(this.sfxGain!);
    } else if (group === 'wood') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(140 + Math.random() * 30, now);
      osc.frequency.exponentialRampToValueAtTime(60, now + 0.08);

      gain.gain.setValueAtTime(0.25, now);
      gain.gain.exponentialRampToValueAtTime(0.01, now + 0.08);

      osc.connect(gain);
      gain.connect(this.sfxGain!);

      osc.start(now);
      osc.stop(now + 0.08);
    } else {
      // stone / glass
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(180 + Math.random() * 40, now);
      osc.frequency.exponentialRampToValueAtTime(80, now + 0.06);

      gain.gain.setValueAtTime(0.15, now);
      gain.gain.exponentialRampToValueAtTime(0.01, now + 0.06);

      osc.connect(gain);
      gain.connect(this.sfxGain!);

      osc.start(now);
      osc.stop(now + 0.06);
    }
  }

  // Block hit / dig sound
  public playDig(group: SoundGroup = 'stone') {
    if (!this.tryAcquireVoice('dig', 90)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const noise = this.createNoiseSource(0.08, now, group === 'grass');

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(group === 'stone' ? 1400 : 800, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.25, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.08);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);
  }

  // Block break sound (crunchy burst)
  public playBreak(group: SoundGroup = 'stone') {
    if (!this.tryAcquireVoice('break', 210)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const noise = this.createNoiseSource(0.2, now, false);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(group === 'wood' ? 600 : (group === 'grass' ? 800 : 1600), now);
    filter.Q.setValueAtTime(2, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.4, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.2);

    // Thump underneath
    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(120, now);
    osc.frequency.exponentialRampToValueAtTime(40, now + 0.15);

    oscGain.gain.setValueAtTime(0.3, now);
    oscGain.gain.exponentialRampToValueAtTime(0.01, now + 0.15);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);

    osc.connect(oscGain);
    oscGain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.15);
  }

  // Block place sound (solid thud)
  public playPlace(group: SoundGroup = 'stone') {
    if (!this.tryAcquireVoice('place', 130)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(group === 'wood' ? 180 : 140, now);
    osc.frequency.exponentialRampToValueAtTime(50, now + 0.12);

    gain.gain.setValueAtTime(0.35, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.12);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.12);
  }

  // Classic item pickup "pop"
  public playPop() {
    if (!this.tryAcquireVoice('pop', 90)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(440, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.06);

    gain.gain.setValueAtTime(0.3, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.08);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.08);
  }

  // Player hurt "Oof!"
  public playHurt() {
    if (!this.tryAcquireVoice('hurt', 190)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(170, now);
    osc.frequency.exponentialRampToValueAtTime(80, now + 0.18);

    gain.gain.setValueAtTime(0.45, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.18);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.18);
  }

  // Water splash
  public playSplash() {
    if (!this.tryAcquireVoice('splash', 350)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const noise = this.createNoiseSource(0.35, now, true);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2000, now);
    filter.frequency.exponentialRampToValueAtTime(400, now + 0.35);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.4, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.35);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);
  }

  // UI Button click
  public playClick() {
    if (!this.tryAcquireVoice('click', 45)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(900, now);
    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.03);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.03);
  }

  // Tool Break sound (ceramic/metallic snap + wooden splinter)
  public playItemBreak() {
    if (!this.tryAcquireVoice('itemBreak', 200)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const noise = this.createNoiseSource(0.18, now, false);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2200, now);
    filter.frequency.exponentialRampToValueAtTime(700, now + 0.18);
    filter.Q.setValueAtTime(3, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.5, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.18);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);

    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(540, now);
    osc.frequency.exponentialRampToValueAtTime(140, now + 0.14);

    oscGain.gain.setValueAtTime(0.4, now);
    oscGain.gain.exponentialRampToValueAtTime(0.01, now + 0.14);

    osc.connect(oscGain);
    oscGain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.14);
  }

  // Experience Orb pickup chime (harmonic sparkle)
  public playOrb() {
    if (!this.tryAcquireVoice('orb', 120)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const baseFreq = 850 + Math.random() * 150;
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();

    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(baseFreq, now);
    osc1.frequency.exponentialRampToValueAtTime(baseFreq * 1.5, now + 0.09);

    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(baseFreq * 2, now);
    osc2.frequency.exponentialRampToValueAtTime(baseFreq * 3, now + 0.09);

    gain.gain.setValueAtTime(0.25, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.15);

    osc1.connect(gain);
    osc2.connect(gain);
    gain.connect(this.sfxGain!);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.15);
    osc2.stop(now + 0.15);
  }

  public playXpOrb(pitchMultiplier: number = 1.0) {
    this.playExpOrb(pitchMultiplier);
  }

  // Level up fanfare (sample-accurate WebAudio scheduled ascending chimes)
  public playLevelUp() {
    if (!this.tryAcquireVoice('levelUp', 450)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const notes = [659.25, 830.61, 987.77, 1318.51]; // E5, G#5, B5, E6
    notes.forEach((freq, idx) => {
      const t = now + idx * 0.11;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.28, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.008, t + 0.24);
      osc.connect(gain);
      gain.connect(this.sfxGain!);
      osc.start(t);
      osc.stop(t + 0.25);
    });
  }

  // Gentle water swim stroke
  public playSwim() {
    if (!this.tryAcquireVoice('swim', 220)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const noise = this.createNoiseSource(0.2, now, true);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(650, now);
    filter.frequency.exponentialRampToValueAtTime(320, now + 0.2);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.2);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);
  }

  // Drowning damage gasp / impact
  public playDrown() {
    if (!this.tryAcquireVoice('drown', 240)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(95, now);
    osc.frequency.exponentialRampToValueAtTime(45, now + 0.25);

    gain.gain.setValueAtTime(0.45, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.25);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.25);
  }

  // Chest open squeak
  public playChestOpen() {
    if (!this.tryAcquireVoice('chestOpen', 280)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.linearRampToValueAtTime(380, now + 0.16);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(600, now);

    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.18);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.18);
  }

  // Chest close thud
  public playChestClose() {
    if (!this.tryAcquireVoice('chestClose', 250)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(260, now);
    osc.frequency.exponentialRampToValueAtTime(80, now + 0.12);

    gain.gain.setValueAtTime(0.3, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.12);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.12);
  }

  // Dimensional Portal Warp Swoosh
  public playPortalWarp() {
    if (!this.tryAcquireVoice('portalWarp', 550)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(80, now);
    osc.frequency.exponentialRampToValueAtTime(440, now + 0.6);
    osc.frequency.exponentialRampToValueAtTime(110, now + 1.2);

    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(300, now);
    filter.frequency.exponentialRampToValueAtTime(1200, now + 0.6);
    filter.frequency.exponentialRampToValueAtTime(200, now + 1.2);

    gain.gain.setValueAtTime(0.01, now);
    gain.gain.linearRampToValueAtTime(0.45, now + 0.5);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 1.3);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 1.3);
  }

  // Mechanical lever / redstone switch toggle
  public playLeverClick() {
    if (!this.tryAcquireVoice('leverClick', 80)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'square';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(180, now + 0.04);

    gain.gain.setValueAtTime(0.3, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.04);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.04);
  }

  public playLever() {
    this.playLeverClick();
  }

  // Experience orb pickup chime with ascending harmonic pitch
  public playExpOrb(pitchMultiplier: number = 1.0) {
    if (!this.tryAcquireVoice('expOrb', 120)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    const baseFreq = 880 * Math.max(0.5, Math.min(2.5, pitchMultiplier));
    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.linearRampToValueAtTime(baseFreq * 1.05, now + 0.15);

    gain.gain.setValueAtTime(0.25, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.15);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.15);
  }

  // Arcane enchanting chime
  public playEnchant() {
    if (!this.tryAcquireVoice('enchant', 400)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const chords = [523.25, 659.25, 783.99, 1046.50]; // C Major arpeggio
    chords.forEach((freq, idx) => {
      const t = now + idx * 0.08;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);

      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.2, t + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.005, t + 0.4);

      osc.connect(gain);
      gain.connect(this.sfxGain!);

      osc.start(t);
      osc.stop(t + 0.45);
    });
  }

  // Eating crunch sound
  public playEat() {
    if (!this.tryAcquireVoice('eat', 160)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    for (let i = 0; i < 2; i++) {
      const offset = i * 0.1;
      const noise = this.createNoiseSource(0.08, now + offset, false);

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1600 + Math.random() * 400, now + offset);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.35, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.01, now + offset + 0.08);

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(this.sfxGain!);
    }
  }

  // --- MOB PROCEDURAL AUDIO ---

  // Cow Moo
  public playCow() {
    if (!this.tryAcquireVoice('cow', 350)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.linearRampToValueAtTime(80, now + 0.8);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(450, now);

    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.35, now + 0.1);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.85);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.85);
  }

  // Pig Oink
  public playPig() {
    if (!this.tryAcquireVoice('pig', 250)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(190, now);
    osc.frequency.exponentialRampToValueAtTime(120, now + 0.2);

    gain.gain.setValueAtTime(0.3, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.22);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.22);
  }

  // Sheep Baa
  public playSheep() {
    if (!this.tryAcquireVoice('sheep', 320)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(175, now);

    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(7, now);
    lfoGain.gain.setValueAtTime(18, now);
    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);

    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(650, now);

    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.3, now + 0.08);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.6);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);

    lfo.start(now);
    osc.start(now);
    lfo.stop(now + 0.6);
    osc.stop(now + 0.6);
  }

  // Chicken Cluck
  public playChicken() {
    if (!this.tryAcquireVoice('chicken', 220)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(580, now);
    osc.frequency.exponentialRampToValueAtTime(360, now + 0.12);

    gain.gain.setValueAtTime(0.25, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.14);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.14);
  }

  // Villager "Hrmm..."
  public playVillager() {
    if (!this.tryAcquireVoice('villager', 320)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(145, now);
    osc.frequency.linearRampToValueAtTime(125, now + 0.4);

    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(340, now);
    filter.Q.setValueAtTime(3, now);

    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.4, now + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.42);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.42);
  }

  // Zombie Groan
  public playZombie() {
    if (!this.tryAcquireVoice('zombie', 350)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(85, now);
    osc.frequency.linearRampToValueAtTime(65, now + 0.7);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(220, now);

    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.35, now + 0.1);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.75);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.75);
  }

  // Creeper Fuse Hiss
  public playCreeperHiss() {
    if (!this.tryAcquireVoice('creeperHiss', 650)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const noise = this.createNoiseSource(1.4, now, false);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1400, now);
    filter.frequency.linearRampToValueAtTime(3200, now + 1.4);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.05, now);
    gain.gain.linearRampToValueAtTime(0.45, now + 1.3);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 1.4);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);
  }

  // Steam Hiss (Water extinguishing lava)
  public playExtinguish() {
    if (!this.tryAcquireVoice('extinguish', 450)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const noise = this.createNoiseSource(0.8, now, false);

    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(1800, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.35, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.75);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);
  }

  // Explosion Boom (Creeper / TNT)
  public playExplosion() {
    if (!this.tryAcquireVoice('explosion', 750)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(80, now);
    osc.frequency.exponentialRampToValueAtTime(25, now + 0.6);

    oscGain.gain.setValueAtTime(0.6, now);
    oscGain.gain.exponentialRampToValueAtTime(0.01, now + 0.6);

    const noise = this.createNoiseSource(0.9, now, true);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1200, now);
    filter.frequency.exponentialRampToValueAtTime(100, now + 0.9);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.6, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.01, now + 0.9);

    osc.connect(oscGain);
    oscGain.connect(this.sfxGain!);

    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.6);
  }

  // Mob Hurt / Strike
  public playMobHit() {
    if (!this.tryAcquireVoice('mobHit', 120)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(90, now + 0.1);

    gain.gain.setValueAtTime(0.4, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.1);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.1);
  }

  // C418-inspired emotional generative ambient soundtrack (Rhodes harmonic tones + lush pad + stereo reverb/delay)
  public startAmbientMusic() {
    this.musicPlayer.start();
  }

  public stopAmbientMusic() {
    this.musicPlayer.stop();
  }

  public startRainSound(intensity: number = 1.0) {
    this.ambienceSynth.startRainSound(intensity);
  }

  public setRainIntensity(intensity: number) {
    this.ambienceSynth.setRainIntensity(intensity);
  }

  public stopRainSound() {
    this.ambienceSynth.stopRainSound();
  }

  public playThunderSound() {
    this.ambienceSynth.playThunderSound();
  }

  // Critical hit impact sparks sound
  public playCritHit() {
    if (!this.tryAcquireVoice('critHit', 130)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(600, now);
    osc.frequency.exponentialRampToValueAtTime(200, now + 0.12);

    gain.gain.setValueAtTime(0.35, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.12);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.12);
  }

  // --- Authentic Mob Vocals ---
  public playCowMoo() {
    if (!this.tryAcquireVoice('cowMoo', 350)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(110 + Math.random() * 15, now);
    osc.frequency.linearRampToValueAtTime(95, now + 0.35);
    osc.frequency.linearRampToValueAtTime(105, now + 0.7);
    osc.frequency.exponentialRampToValueAtTime(70, now + 1.1);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(420, now);

    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.25, now + 0.15);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 1.1);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 1.1);
  }

  public playPigOink() {
    if (!this.tryAcquireVoice('pigOink', 250)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(240, now);
    osc.frequency.exponentialRampToValueAtTime(140, now + 0.18);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(650, now);
    filter.Q.setValueAtTime(4, now);

    gain.gain.setValueAtTime(0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.18);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.18);
  }

  public playSheepBaa() {
    if (!this.tryAcquireVoice('sheepBaa', 320)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(220, now);
    // Vibrato
    osc.frequency.linearRampToValueAtTime(240, now + 0.15);
    osc.frequency.linearRampToValueAtTime(215, now + 0.30);
    osc.frequency.linearRampToValueAtTime(235, now + 0.45);
    osc.frequency.exponentialRampToValueAtTime(160, now + 0.65);

    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.65);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.65);
  }

  public playWolfBark() {
    if (!this.tryAcquireVoice('wolfBark', 240)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(340 + Math.random() * 55, now);
    osc.frequency.exponentialRampToValueAtTime(165, now + 0.14);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1100, now);

    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.16);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);
    osc.start(now);
    osc.stop(now + 0.16);
  }

  public playWolfGrowl() {
    if (!this.tryAcquireVoice('wolfGrowl', 400)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(92, now);
    osc.frequency.linearRampToValueAtTime(78, now + 0.28);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(360, now);

    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.30);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);
    osc.start(now);
    osc.stop(now + 0.30);
  }

  public playRabbitHop() {
    if (!this.tryAcquireVoice('rabbitHop', 220)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(520 + Math.random() * 80, now);
    osc.frequency.exponentialRampToValueAtTime(840, now + 0.06);
    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.005, now + 0.07);
    osc.connect(gain);
    gain.connect(this.sfxGain!);
    osc.start(now);
    osc.stop(now + 0.07);
  }

  public playBeeBuzz() {
    if (!this.tryAcquireVoice('beeBuzz', 550)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(215 + Math.random() * 18, now);
    osc.frequency.linearRampToValueAtTime(232, now + 0.14);
    osc.frequency.linearRampToValueAtTime(212, now + 0.28);
    gain.gain.setValueAtTime(0.01, now);
    gain.gain.linearRampToValueAtTime(0.075, now + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.005, now + 0.30);
    osc.connect(gain);
    gain.connect(this.sfxGain!);
    osc.start(now);
    osc.stop(now + 0.30);
  }

  public playSquidSplash() {
    if (!this.tryAcquireVoice('squidSplash', 450)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(190, now);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.12);
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.005, now + 0.14);
    osc.connect(gain);
    gain.connect(this.sfxGain!);
    osc.start(now);
    osc.stop(now + 0.14);
  }

  public playShear() {
    if (!this.tryAcquireVoice('shearSnip', 160)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(1450, now);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.08);
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.005, now + 0.09);
    osc.connect(gain);
    gain.connect(this.sfxGain!);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  public playZombieGroan() {
    if (!this.tryAcquireVoice('zombieGroan', 380)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(75 + Math.random() * 20, now);
    osc.frequency.linearRampToValueAtTime(60, now + 0.5);
    osc.frequency.exponentialRampToValueAtTime(45, now + 0.9);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(320, now);

    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.25, now + 0.15);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.9);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.9);
  }

  public playSkeletonRattle() {
    if (!this.tryAcquireVoice('skeletonRattle', 240)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    for (let i = 0; i < 3; i++) {
      const t = now + i * 0.06;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(450 + Math.random() * 100, t);
      osc.frequency.exponentialRampToValueAtTime(120, t + 0.04);

      gain.gain.setValueAtTime(0.18, t);
      gain.gain.exponentialRampToValueAtTime(0.01, t + 0.04);

      osc.connect(gain);
      gain.connect(this.sfxGain!);
      osc.start(t);
      osc.stop(t + 0.04);
    }
  }



  public playBurp() {
    if (!this.tryAcquireVoice('burp', 260)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(95, now);
    osc.frequency.linearRampToValueAtTime(130, now + 0.15);
    osc.frequency.exponentialRampToValueAtTime(60, now + 0.4);

    gain.gain.setValueAtTime(0.3, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.4);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.4);
  }

  // --- Bow & Arrow Combat Audio ---
  public playBowPull() {
    if (!this.tryAcquireVoice('bowPull', 250)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    // Wooden creak / string tension
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.exponentialRampToValueAtTime(320, now + 0.35);

    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.35);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.35);
  }

  public playBowShoot() {
    if (!this.tryAcquireVoice('bowShoot', 180)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    // Sharp snap release
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(120, now + 0.12);

    gain.gain.setValueAtTime(0.45, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.12);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.12);
  }

  public playArrowHit() {
    if (!this.tryAcquireVoice('arrowHit', 140)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    // Solid wooden/stone impact thud
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(280, now);
    osc.frequency.exponentialRampToValueAtTime(40, now + 0.08);

    gain.gain.setValueAtTime(0.4, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.08);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.08);
  }

  // --- Armor & Gear Audio ---
  public playArmorEquip() {
    if (!this.tryAcquireVoice('armorEquip', 160)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    // Metallic clink
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(800, now);
    osc.frequency.exponentialRampToValueAtTime(240, now + 0.15);

    gain.gain.setValueAtTime(0.3, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.15);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.15);
  }

  // --- Nether Portal Eerie Drone Audio ---
  public playPortalHum() {
    if (!this.tryAcquireVoice('portalHum', 400)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();

    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(65, now);
    osc1.frequency.linearRampToValueAtTime(70, now + 1.0);

    osc2.type = 'sawtooth';
    osc2.frequency.setValueAtTime(97.5, now); // Harmonic fifth

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(180, now);

    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 1.2);

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(gain);
    gain.connect(this.ambienceGain || this.masterGain!);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 1.2);
    osc2.stop(now + 1.2);
  }

  // Zombie Pigman calm grunt
  public playPigmanGrunt() {
    if (!this.tryAcquireVoice('pigmanGrunt', 300)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(75, now + 0.35);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(420, now);

    gain.gain.setValueAtTime(0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.38);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.38);
  }

  // Zombie Pigman furious screech / battle roar
  public playPigmanAngry() {
    if (!this.tryAcquireVoice('pigmanAngry', 350)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const mod = ctx.createOscillator();
    const modGain = ctx.createGain();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(450, now);
    osc.frequency.linearRampToValueAtTime(220, now + 0.6);

    mod.frequency.setValueAtTime(32, now); // FM growl
    modGain.gain.setValueAtTime(120, now);
    mod.connect(osc.frequency);

    gain.gain.setValueAtTime(0.35, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.65);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    mod.start(now);
    osc.start(now);
    mod.stop(now + 0.65);
    osc.stop(now + 0.65);
  }

  // Ghast high sorrowful mournful weep
  public playGhastWeep() {
    if (!this.tryAcquireVoice('ghastWeep', 500)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(680, now);
    osc.frequency.linearRampToValueAtTime(820, now + 0.5);
    osc.frequency.linearRampToValueAtTime(540, now + 1.2);

    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.2);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 1.25);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 1.25);
  }

  // Ghast shooting screech
  public playGhastShoot() {
    if (!this.tryAcquireVoice('ghastShoot', 300)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(280, now);
    osc.frequency.exponentialRampToValueAtTime(950, now + 0.25);
    osc.frequency.exponentialRampToValueAtTime(120, now + 0.7);

    gain.gain.setValueAtTime(0.35, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.75);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.75);
  }

  // Blaze breathing crackle
  public playBlazeBreathe() {
    if (!this.tryAcquireVoice('blazeBreathe', 350)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const noise = this.createNoiseSource(0.35, now, false);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(800, now);
    filter.Q.setValueAtTime(3.0, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.35);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);
  }

  // Potion drinking rhythmic glug-glug sound
  public playDrinkPotion() {
    if (!this.tryAcquireVoice('drinkPotion', 420)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    for (let i = 0; i < 3; i++) {
      const offset = i * 0.18;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(320 + i * 40, now + offset);
      osc.frequency.exponentialRampToValueAtTime(540 + i * 50, now + offset + 0.08);

      gain.gain.setValueAtTime(0.25, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.01, now + offset + 0.12);

      osc.connect(gain);
      gain.connect(this.sfxGain!);

      osc.start(now + offset);
      osc.stop(now + offset + 0.12);
    }
  }

  public playPotionDrink() {
    this.playDrinkPotion();
  }

  // Potion magic effect activation chime
  public playPotionEffectChime() {
    if (!this.tryAcquireVoice('potionChime', 380)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const notes = [523.25, 659.25, 783.99, 1046.50]; // C5, E5, G5, C6
    notes.forEach((freq, idx) => {
      const offset = idx * 0.07;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + offset);

      gain.gain.setValueAtTime(0.25, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.01, now + offset + 0.3);

      osc.connect(gain);
      gain.connect(this.sfxGain!);

      osc.start(now + offset);
      osc.stop(now + offset + 0.3);
    });
  }

  public playPotionChime() {
    this.playPotionEffectChime();
  }

  // Blaze fireball shoot
  public playBlazeShoot() {
    if (!this.tryAcquireVoice('blazeShoot', 220)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(600, now);
    osc.frequency.exponentialRampToValueAtTime(220, now + 0.2);

    gain.gain.setValueAtTime(0.35, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.2);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.2);
  }

  // --- Iron Golem Guardian Audio ---
  public playIronGolemWalk() {
    if (!this.tryAcquireVoice('ironGolemWalk', 220)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(75, now);
    osc.frequency.exponentialRampToValueAtTime(32, now + 0.12);

    gain.gain.setValueAtTime(0.3, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.14);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.14);
  }

  public playIronGolemAttack() {
    if (!this.tryAcquireVoice('ironGolemAttack', 320)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    // Resonant metallic hammer slam
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(65, now + 0.25);

    gain.gain.setValueAtTime(0.5, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.25);

    const noise = this.createNoiseSource(0.18, now, false);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1600, now);
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.3, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.01, now + 0.18);

    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(this.sfxGain!);

    osc.connect(gain);
    gain.connect(this.sfxGain!);

    osc.start(now);
    osc.stop(now + 0.25);
  }

  public playIronGolemHit() {
    if (!this.tryAcquireVoice('ironGolemHit', 240)) return;
    if (!this.hasWebAudio()) return;
    const ctx = this.ensureContext();
    const now = ctx.currentTime;

    // Heavy iron clank
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();

    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(480, now);
    osc1.frequency.exponentialRampToValueAtTime(140, now + 0.32);

    osc2.type = 'sawtooth';
    osc2.frequency.setValueAtTime(720, now);
    osc2.frequency.exponentialRampToValueAtTime(210, now + 0.28);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(800, now);
    filter.Q.setValueAtTime(3.5, now);

    gain.gain.setValueAtTime(0.35, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.35);

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain!);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.35);
    osc2.stop(now + 0.35);
  }

  // --- Subterranean Spooky Cave Ambience Drone ---
  public playCaveDrone() {
    this.ambienceSynth.playCaveDrone();
  }

  public playWindAmbience() {
    this.ambienceSynth.playWindAmbience();
  }

  public playWaterLapping() {
    this.ambienceSynth.playWaterLapping();
  }

  public playForestBreeze() {
    this.ambienceSynth.playForestBreeze();
  }

  public playBiomeAmbience(biome: string, altitude: number, isNearWater: boolean = false) {
    this.ambienceSynth.playBiomeAmbience(biome, altitude, isNearWater);
  }
}
