export interface MusicAudioHost {
  hasWebAudio(): boolean;
  ensureContext(): AudioContext;
  getMusicGain(): GainNode | null;
}

export class AmbientMusicPlayer {
  private readonly host: MusicAudioHost;
  private isMusicPlaying: boolean = false;
  private musicTimer: number | null = null;
  private musicReverbInput: GainNode | null = null;
  private reverbInitTimer: ReturnType<typeof setTimeout> | null = null;
  private reverbBusCtx: AudioContext | null = null;
  private musicPhraseStep: number = 0;

  constructor(host: MusicAudioHost) {
    this.host = host;
  }

  public initReverbBus(ctx: AudioContext): void {
    const musicGain = this.host.getMusicGain();
    if (!musicGain) return;

    if (this.reverbBusCtx === ctx && this.musicReverbInput) {
      return;
    }

    if (this.reverbInitTimer !== null) {
      clearTimeout(this.reverbInitTimer);
      this.reverbInitTimer = null;
    }

    this.reverbBusCtx = ctx;
    const reverbInput = ctx.createGain();
    reverbInput.gain.setValueAtTime(1.0, ctx.currentTime);
    this.musicReverbInput = reverbInput;

    // Cross-delayed warm echo tail (lightweight nodes wired immediately; dry playback stays instant)
    const delayL = ctx.createDelay(1.0);
    const delayR = ctx.createDelay(1.0);
    delayL.delayTime.setValueAtTime(0.36, ctx.currentTime);
    delayR.delayTime.setValueAtTime(0.51, ctx.currentTime);

    const fbL = ctx.createGain();
    const fbR = ctx.createGain();
    fbL.gain.setValueAtTime(0.28, ctx.currentTime);
    fbR.gain.setValueAtTime(0.26, ctx.currentTime);

    const delayFilter = ctx.createBiquadFilter();
    delayFilter.type = 'lowpass';
    delayFilter.frequency.setValueAtTime(1600, ctx.currentTime);

    const delayOutGain = ctx.createGain();
    delayOutGain.gain.setValueAtTime(0.22, ctx.currentTime);

    reverbInput.connect(delayL);
    delayL.connect(fbL);
    fbL.connect(delayR);
    delayR.connect(fbR);
    fbR.connect(delayFilter);
    delayFilter.connect(delayL);

    delayL.connect(delayOutGain);
    delayR.connect(delayOutGain);
    delayOutGain.connect(musicGain);

    // Defer heavy 2.6s stereo Math.pow impulse-response AudioBuffer synthesis off startWorld()
    const scheduler =
      typeof window !== 'undefined' && typeof window.setTimeout === 'function'
        ? window.setTimeout.bind(window)
        : setTimeout;
    const handle = scheduler(() => {
      this.reverbInitTimer = null;
      this.attachConvolverReverb(ctx, reverbInput, musicGain);
    }, 60) as ReturnType<typeof setTimeout>;
    const maybeTimer = handle as unknown as { unref?: () => void } | null;
    if (maybeTimer && typeof maybeTimer.unref === 'function') {
      maybeTimer.unref();
    }
    this.reverbInitTimer = handle;
  }

  private attachConvolverReverb(
    ctx: AudioContext,
    reverbInput: GainNode,
    musicGain: GainNode
  ): void {
    if (this.reverbBusCtx !== ctx || this.musicReverbInput !== reverbInput || ctx.state === 'closed') {
      return;
    }

    // Algorithmic stereo impulse response for lush C418 spatial depth
    const convolver = ctx.createConvolver();
    const irSeconds = 2.6;
    const irLength = Math.max(1, Math.floor(ctx.sampleRate * irSeconds));
    const irBuffer = ctx.createBuffer(2, irLength, ctx.sampleRate);
    const ch0 = irBuffer.getChannelData(0);
    const ch1 = irBuffer.getChannelData(1);
    const invLength = 1 / irLength;
    let lp0 = 0;
    let lp1 = 0;
    for (let i = 0; i < irLength; i++) {
      const decay = Math.pow(1 - i * invLength, 2.4);
      const white0 = (Math.random() * 2 - 1) * decay;
      const white1 = (Math.random() * 2 - 1) * decay;
      lp0 = lp0 * 0.72 + white0 * 0.28;
      lp1 = lp1 * 0.72 + white1 * 0.28;
      ch0[i] = lp0 * 0.45;
      ch1[i] = lp1 * 0.45;
    }
    convolver.buffer = irBuffer;

    const wetGain = ctx.createGain();
    wetGain.gain.setValueAtTime(0.42, ctx.currentTime);

    reverbInput.connect(convolver);
    convolver.connect(wetGain);
    wetGain.connect(musicGain);
  }

  // C418-inspired emotional generative ambient soundtrack (Rhodes harmonic tones + lush pad + stereo reverb/delay)
  public start(): void {
    if (!this.host.hasWebAudio()) return;
    if (this.isMusicPlaying) return;
    this.isMusicPlaying = true;
    this.musicPhraseStep = 0;
    this.scheduleNextMusicNote();
  }

  public stop(): void {
    this.isMusicPlaying = false;
    if (this.musicTimer !== null) {
      clearTimeout(this.musicTimer);
      this.musicTimer = null;
    }
  }

  private scheduleNextMusicNote(): void {
    if (!this.isMusicPlaying) return;

    const ctx = this.host.ensureContext();
    const now = ctx.currentTime;

    // Warm F# Major / D# Minor pentatonic & Lydian-inspired C418 chord voicings
    const progressions: { pad: number[]; melody: number[] }[] = [
      // F#maj9 ("Sweden" / "Subwoofer Lullaby" warmth)
      { pad: [92.5, 138.59, 185.0, 233.08, 277.18], melody: [369.99, 415.3, 466.16, 554.37, 622.25] },
      // D#m9
      { pad: [77.78, 116.54, 155.56, 233.08, 277.18], melody: [311.13, 369.99, 415.3, 466.16, 554.37] },
      // Bmaj7
      { pad: [123.47, 185.0, 233.08, 246.94, 311.13], melody: [369.99, 466.16, 493.88, 622.25, 739.99] },
      // C#add9
      { pad: [69.3, 138.59, 207.65, 277.18, 311.13], melody: [415.3, 466.16, 554.37, 622.25, 830.61] }
    ];

    const chord = progressions[this.musicPhraseStep % progressions.length];
    this.musicPhraseStep++;

    // Swell a soft low-passed pad chord on every other phrase
    if (this.musicPhraseStep % 2 === 1) {
      const padNotes = chord.pad.slice(0, 3);
      padNotes.forEach((freq, idx) => {
        this.playPadVoice(freq, now + idx * 0.25, 7.5, (idx - 1) * 0.35);
      });
    }

    // Play a 2 to 4 note expressive electric-piano / Rhodes motif scheduled cleanly via ctx.currentTime
    const motifLength = 2 + Math.floor(Math.random() * 3);
    let cursor = 0.05;
    for (let i = 0; i < motifLength; i++) {
      const freq = chord.melody[Math.floor(Math.random() * chord.melody.length)];
      const pan = (Math.random() * 2 - 1) * 0.55;
      const duration = 2.8 + Math.random() * 1.6;
      this.playRhodesTone(freq, now + cursor, duration, pan);
      cursor += 0.65 + Math.random() * 1.1;
    }

    // Peaceful breathing space between phrases (5.5 to 9.5 seconds)
    const nextMs = (cursor + 3.2 + Math.random() * 4.2) * 1000;
    this.musicTimer = window.setTimeout(() => {
      this.scheduleNextMusicNote();
    }, nextMs);
  }

  private playRhodesTone(freq: number, startTime: number, duration: number, pan: number = 0): void {
    const ctx = this.host.ensureContext();
    const musicGain = this.host.getMusicGain();
    if (!musicGain) return;

    // Fundamental + bell tine overtone + warm 2nd harmonic
    const fund = ctx.createOscillator();
    const harm2 = ctx.createOscillator();
    const tine = ctx.createOscillator();

    fund.type = 'sine';
    fund.frequency.setValueAtTime(freq, startTime);

    harm2.type = 'triangle';
    harm2.frequency.setValueAtTime(freq * 2, startTime);

    tine.type = 'sine';
    tine.frequency.setValueAtTime(freq * 4, startTime);

    const fundGain = ctx.createGain();
    fundGain.gain.setValueAtTime(0.0001, startTime);
    fundGain.gain.linearRampToValueAtTime(0.16, startTime + 0.035);
    fundGain.gain.exponentialRampToValueAtTime(0.0008, startTime + duration);

    const harm2Gain = ctx.createGain();
    harm2Gain.gain.setValueAtTime(0.0001, startTime);
    harm2Gain.gain.linearRampToValueAtTime(0.045, startTime + 0.02);
    harm2Gain.gain.exponentialRampToValueAtTime(0.0005, startTime + duration * 0.55);

    const tineGain = ctx.createGain();
    tineGain.gain.setValueAtTime(0.0001, startTime);
    tineGain.gain.linearRampToValueAtTime(0.035, startTime + 0.008);
    tineGain.gain.exponentialRampToValueAtTime(0.0005, startTime + 0.25);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2400, startTime);
    lp.frequency.exponentialRampToValueAtTime(750, startTime + duration);

    const panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    if (panner) {
      panner.pan.setValueAtTime(pan, startTime);
      fund.connect(fundGain);
      harm2.connect(harm2Gain);
      tine.connect(tineGain);
      fundGain.connect(lp);
      harm2Gain.connect(lp);
      tineGain.connect(lp);
      lp.connect(panner);
      panner.connect(musicGain);
      if (this.musicReverbInput) panner.connect(this.musicReverbInput);
    } else {
      fund.connect(fundGain);
      harm2.connect(harm2Gain);
      tine.connect(tineGain);
      fundGain.connect(lp);
      harm2Gain.connect(lp);
      tineGain.connect(lp);
      lp.connect(musicGain);
      if (this.musicReverbInput) lp.connect(this.musicReverbInput);
    }

    fund.start(startTime);
    harm2.start(startTime);
    tine.start(startTime);
    fund.stop(startTime + duration + 0.05);
    harm2.stop(startTime + duration + 0.05);
    tine.stop(startTime + 0.3);
  }

  private playPadVoice(freq: number, startTime: number, duration: number, pan: number = 0): void {
    const ctx = this.host.ensureContext();
    const musicGain = this.host.getMusicGain();
    if (!musicGain) return;

    const oscA = ctx.createOscillator();
    const oscB = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscB.type = 'triangle';
    oscA.frequency.setValueAtTime(freq, startTime);
    oscB.frequency.setValueAtTime(freq * 1.003, startTime); // Gentle chorus detune

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(380, startTime);
    lp.frequency.linearRampToValueAtTime(640, startTime + duration * 0.45);
    lp.frequency.exponentialRampToValueAtTime(280, startTime + duration);
    lp.Q.setValueAtTime(0.7, startTime);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(0.055, startTime + 1.8);
    gain.gain.exponentialRampToValueAtTime(0.0005, startTime + duration);

    oscA.connect(lp);
    oscB.connect(lp);
    lp.connect(gain);

    if (ctx.createStereoPanner) {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(pan, startTime);
      gain.connect(panner);
      panner.connect(musicGain);
      if (this.musicReverbInput) panner.connect(this.musicReverbInput);
    } else {
      gain.connect(musicGain);
      if (this.musicReverbInput) gain.connect(this.musicReverbInput);
    }

    oscA.start(startTime);
    oscB.start(startTime);
    oscA.stop(startTime + duration + 0.05);
    oscB.stop(startTime + duration + 0.05);
  }
}
