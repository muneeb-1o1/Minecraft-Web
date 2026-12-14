export interface AmbienceAudioHost {
  hasWebAudio(): boolean;
  ensureContext(): AudioContext;
  getContext(): AudioContext | null;
  getAmbienceGain(): GainNode | null;
  getMasterGain(): GainNode | null;
  getSfxGain(): GainNode | null;
  getNoiseBuffer(duration: number, pink?: boolean): AudioBuffer;
  createNoiseSource(duration: number, startTime: number, pink?: boolean): AudioBufferSourceNode;
  tryAcquireVoice(soundKey: string, durationMs?: number, minCooldownMs?: number): boolean;
}

export class AmbienceSynth {
  private readonly host: AmbienceAudioHost;
  private rainSource: AudioBufferSourceNode | null = null;
  private rainGain: GainNode | null = null;
  private isRainPlaying: boolean = false;

  constructor(host: AmbienceAudioHost) {
    this.host = host;
  }

  public startRainSound(intensity: number = 1.0): void {
    if (typeof window === 'undefined') return;
    if (this.isRainPlaying) {
      this.setRainIntensity(intensity);
      return;
    }
    const ctx = this.host.ensureContext();
    this.isRainPlaying = true;

    const noise = ctx.createBufferSource();
    noise.buffer = this.host.getNoiseBuffer(3.0, true);
    noise.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1400, ctx.currentTime);

    this.rainGain = ctx.createGain();
    this.rainGain.gain.setValueAtTime(0.01, ctx.currentTime);
    this.rainGain.gain.linearRampToValueAtTime(0.22 * Math.min(1.0, intensity), ctx.currentTime + 1.5);

    noise.connect(filter);
    filter.connect(this.rainGain);
    this.rainGain.connect((this.host.getAmbienceGain() || this.host.getMasterGain())!);

    noise.start();
    this.rainSource = noise;
  }

  public setRainIntensity(intensity: number): void {
    const ctx = this.host.getContext();
    if (!this.rainGain || !ctx) return;
    const targetVol = 0.22 * Math.min(1.0, Math.max(0, intensity));
    this.rainGain.gain.setTargetAtTime(targetVol, ctx.currentTime, 0.5);
  }

  public stopRainSound(): void {
    if (!this.isRainPlaying) return;
    this.isRainPlaying = false;
    const ctx = this.host.getContext();
    if (this.rainGain && ctx) {
      this.rainGain.gain.linearRampToValueAtTime(0.001, ctx.currentTime + 1.0);
      setTimeout(() => {
        if (this.rainSource) {
          try { this.rainSource.stop(); } catch (_) {}
          this.rainSource.disconnect();
          this.rainSource = null;
        }
      }, 1100);
    }
  }

  // Deep booming thunder strike accompanied by sharp lightning crack
  public playThunderSound(): void {
    if (!this.host.tryAcquireVoice('thunder', 850)) return;
    if (!this.host.hasWebAudio()) return;
    const ctx = this.host.ensureContext();
    const now = ctx.currentTime;
    const sfxGain = this.host.getSfxGain()!;

    const crack = this.host.createNoiseSource(0.25, now, false);
    const crackFilter = ctx.createBiquadFilter();
    crackFilter.type = 'bandpass';
    crackFilter.frequency.setValueAtTime(2400, now);
    crackFilter.Q.setValueAtTime(2.2, now);

    const crackGain = ctx.createGain();
    crackGain.gain.setValueAtTime(0.9, now);
    crackGain.gain.exponentialRampToValueAtTime(0.01, now + 0.25);

    crack.connect(crackFilter);
    crackFilter.connect(crackGain);
    crackGain.connect(sfxGain);

    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(95, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 1.8);

    oscGain.gain.setValueAtTime(0.85, now);
    oscGain.gain.exponentialRampToValueAtTime(0.01, now + 1.8);

    osc.connect(oscGain);
    oscGain.connect(sfxGain);

    const noise = this.host.createNoiseSource(2.6, now, true);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(480, now);
    filter.frequency.exponentialRampToValueAtTime(110, now + 2.6);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.75, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.01, now + 2.6);

    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(sfxGain);

    osc.start(now);
    osc.stop(now + 1.8);
  }

  // --- Subterranean Spooky Cave Ambience Drone ---
  public playCaveDrone(): void {
    if (!this.host.tryAcquireVoice('ambience:cave', 900, 500)) return;
    if (!this.host.hasWebAudio()) return;
    const ctx = this.host.ensureContext();
    const now = ctx.currentTime;

    // Dark resonant drone (sweeps low frequencies)
    const osc = ctx.createOscillator();
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(58.27, now); // A#1
    osc.frequency.linearRampToValueAtTime(43.65, now + 3.8); // F1

    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(1.5, now);
    lfoGain.gain.setValueAtTime(8.0, now);
    lfo.connect(osc.frequency);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(220, now);
    filter.frequency.linearRampToValueAtTime(540, now + 2.0);
    filter.frequency.exponentialRampToValueAtTime(120, now + 4.2);
    filter.Q.setValueAtTime(4.0, now);

    // Envelope swells slowly, lingers, then fades out
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.28, now + 1.2);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 4.5);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect((this.host.getAmbienceGain() || this.host.getMasterGain())!);

    lfo.start(now);
    osc.start(now);
    lfo.stop(now + 4.5);
    osc.stop(now + 4.5);
  }

  // --- High Altitude / Mountain Wind Ambience ---
  public playWindAmbience(): void {
    if (!this.host.tryAcquireVoice('ambience:wind', 900, 500)) return;
    if (!this.host.hasWebAudio()) return;
    const ctx = this.host.ensureContext();
    const now = ctx.currentTime;
    const duration = 4.8;

    const noise = this.host.createNoiseSource(duration, now, true);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(320, now);
    filter.frequency.linearRampToValueAtTime(560, now + 2.0);
    filter.frequency.exponentialRampToValueAtTime(280, now + duration);
    filter.Q.setValueAtTime(2.5, now);

    // LFO for wind gust oscillation
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(0.4, now);
    lfoGain.gain.setValueAtTime(120, now);
    lfo.connect(filter.frequency);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 1.6);
    gain.gain.linearRampToValueAtTime(0.20, now + 3.0);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect((this.host.getAmbienceGain() || this.host.getMasterGain())!);

    lfo.start(now);
    lfo.stop(now + duration);
  }

  // --- Ocean Coast & Water Lapping Ambience ---
  public playWaterLapping(): void {
    if (!this.host.tryAcquireVoice('ambience:water', 900, 500)) return;
    if (!this.host.hasWebAudio()) return;
    const ctx = this.host.ensureContext();
    const now = ctx.currentTime;
    const duration = 3.6;

    // Gentle wave swell noise
    const noise = this.host.createNoiseSource(duration, now, true);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(260, now);
    filter.frequency.linearRampToValueAtTime(780, now + 1.2);
    filter.frequency.exponentialRampToValueAtTime(220, now + duration);
    filter.Q.setValueAtTime(1.5, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 1.1);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect((this.host.getAmbienceGain() || this.host.getMasterGain())!);

    // Subtle gentle ripple harmonic resonance
    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(540, now + 1.0);
    osc.frequency.exponentialRampToValueAtTime(720, now + 1.25);
    oscGain.gain.setValueAtTime(0.001, now + 1.0);
    oscGain.gain.linearRampToValueAtTime(0.05, now + 1.1);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 1.5);

    osc.connect(oscGain);
    oscGain.connect((this.host.getAmbienceGain() || this.host.getMasterGain())!);
    osc.start(now + 1.0);
    osc.stop(now + 1.5);
  }

  // --- Peaceful Forest Breeze with Bird Chirps ---
  public playForestBreeze(): void {
    if (!this.host.tryAcquireVoice('ambience:forest', 900, 500)) return;
    if (!this.host.hasWebAudio()) return;
    const ctx = this.host.ensureContext();
    const now = ctx.currentTime;
    const duration = 4.2;

    // Rustling foliage noise
    const noise = this.host.createNoiseSource(duration, now, true);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1400, now);
    filter.frequency.linearRampToValueAtTime(1900, now + 1.8);
    filter.frequency.exponentialRampToValueAtTime(1100, now + duration);
    filter.Q.setValueAtTime(1.8, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.14, now + 1.2);
    gain.gain.linearRampToValueAtTime(0.12, now + 2.5);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect((this.host.getAmbienceGain() || this.host.getMasterGain())!);

    // Delicate synthetic bird chirps
    const playChirp = (delay: number, startFreq: number, peakFreq: number, endFreq: number) => {
      const birdOsc = ctx.createOscillator();
      const birdGain = ctx.createGain();
      const chirpTime = now + delay;

      birdOsc.type = 'sine';
      birdOsc.frequency.setValueAtTime(startFreq, chirpTime);
      birdOsc.frequency.linearRampToValueAtTime(peakFreq, chirpTime + 0.05);
      birdOsc.frequency.exponentialRampToValueAtTime(endFreq, chirpTime + 0.12);

      birdGain.gain.setValueAtTime(0.001, chirpTime);
      birdGain.gain.linearRampToValueAtTime(0.06, chirpTime + 0.03);
      birdGain.gain.exponentialRampToValueAtTime(0.001, chirpTime + 0.14);

      birdOsc.connect(birdGain);
      birdGain.connect((this.host.getAmbienceGain() || this.host.getMasterGain())!);

      birdOsc.start(chirpTime);
      birdOsc.stop(chirpTime + 0.15);
    };

    playChirp(0.7, 2800, 3600, 3100);
    playChirp(0.9, 3200, 4100, 3400);
  }

  // --- Biome Ambience Dispatcher ---
  public playBiomeAmbience(biome: string, altitude: number, isNearWater: boolean = false): void {
    if (altitude > 48 || biome === 'Mountains') {
      this.playWindAmbience();
    } else if (biome === 'Ocean' || isNearWater) {
      this.playWaterLapping();
    } else if (biome === 'Forest') {
      this.playForestBreeze();
    } else {
      // Default / Plains
      this.playWindAmbience();
    }
  }
}
