import { DEFAULT_ICE_SERVERS } from './InternetTransport';
import { PeerSummary, VoiceNetPacket } from './Protocol';
import type { SessionManager } from './SessionManager';
import type { WorkerDimension } from '../world/ChunkWorker';

export type VoiceChannelMode = 'squad' | 'proximity';

export interface VoicePeerInfo {
  peerId: string;
  micActive: boolean;
  deafened: boolean;
  speaking: boolean;
  muted: boolean;
  volume: number;
  connected: boolean;
}

interface RemoteVoiceSlot {
  peerId: string;
  pc: RTCPeerConnection;
  audioSender: RTCRtpSender | null;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  pendingIce: RTCIceCandidateInit[];
  stream: MediaStream | null;
  audioEl: HTMLAudioElement | null;
  relayGainNode: GainNode | null;
  nextRelayPlayTime: number;
  lastRelaySpeakingUntil: number;
  remoteReportedSpeaking: boolean;
  micActive: boolean;
  deafened: boolean;
  speaking: boolean;
  muted: boolean;
  volume: number;
  connected: boolean;
  createdAtMs: number;
  retriedOffer: boolean;
  iceRestarted: boolean;
  disconnectedSinceMs?: number;
  spatialAtten: number;
}

interface DeferredPeerState {
  micActive: boolean;
  deafened: boolean;
  speaking: boolean;
  muted: boolean;
  volume: number;
  nextRelayPlayTime: number;
  lastRelaySpeakingUntil: number;
  lastPacketRxMs?: number;
  adaptiveCushionSec?: number;
}

const RELAY_TARGET_SAMPLE_RATE = 16000;
const RELAY_FRAME_SAMPLES = 1600; // 100ms wideband HD voice @ 16 kHz (~804 bytes ADPCM)
const RELAY_FALLBACK_DELAY_MS = 2200;

const IMA_INDEX_TABLE = [
  -1, -1, -1, -1, 2, 4, 6, 8,
  -1, -1, -1, -1, 2, 4, 6, 8
];
const IMA_STEP_TABLE = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31,
  34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143,
  157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658,
  724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024,
  3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
  15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767
];

export function encodeImaAdpcm(samples: Float32Array): Uint8Array {
  const numSamples = samples.length;
  const out = new Uint8Array(4 + Math.ceil(numSamples / 2));
  let predictor = Math.max(-32768, Math.min(32767, Math.round((samples[0] || 0) * 32767)));
  let stepIndex = 0;

  out[0] = predictor & 0xff;
  out[1] = (predictor >> 8) & 0xff;
  out[2] = stepIndex & 0xff;
  out[3] = 0;

  let outByteIdx = 4;
  for (let i = 0; i < numSamples; i++) {
    const pcm = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767)));
    let diff = pcm - predictor;
    let code = 0;
    if (diff < 0) {
      code = 8;
      diff = -diff;
    }
    const step = IMA_STEP_TABLE[stepIndex];
    let delta = step >> 3;
    if (diff >= step) {
      code |= 4;
      diff -= step;
      delta += step;
    }
    if (diff >= step >> 1) {
      code |= 2;
      diff -= step >> 1;
      delta += step >> 1;
    }
    if (diff >= step >> 2) {
      code |= 1;
      delta += step >> 2;
    }

    if (code & 8) predictor -= delta;
    else predictor += delta;
    if (predictor > 32767) predictor = 32767;
    else if (predictor < -32768) predictor = -32768;

    stepIndex += IMA_INDEX_TABLE[code];
    if (stepIndex < 0) stepIndex = 0;
    else if (stepIndex > 88) stepIndex = 88;

    if ((i & 1) === 0) {
      out[outByteIdx] = code & 0x0f;
    } else {
      out[outByteIdx] |= (code & 0x0f) << 4;
      outByteIdx++;
    }
  }
  return out;
}

export function decodeImaAdpcm(bytes: Uint8Array, expectedSamples?: number): Float32Array {
  if (bytes.length < 4) return new Float32Array(0);
  let predictor = bytes[0] | (bytes[1] << 8);
  if (predictor & 0x8000) predictor -= 0x10000;
  let stepIndex = Math.max(0, Math.min(88, bytes[2]));

  const maxSamples = (bytes.length - 4) * 2;
  const count = expectedSamples ? Math.min(expectedSamples, maxSamples) : maxSamples;
  const out = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const byte = bytes[4 + (i >> 1)];
    const code = (i & 1) === 0 ? (byte & 0x0f) : ((byte >> 4) & 0x0f);
    const step = IMA_STEP_TABLE[stepIndex];
    let delta = step >> 3;
    if (code & 4) delta += step;
    if (code & 2) delta += step >> 1;
    if (code & 1) delta += step >> 2;

    if (code & 8) predictor -= delta;
    else predictor += delta;
    if (predictor > 32767) predictor = 32767;
    else if (predictor < -32768) predictor = -32768;

    stepIndex += IMA_INDEX_TABLE[code];
    if (stepIndex < 0) stepIndex = 0;
    else if (stepIndex > 88) stepIndex = 88;

    out[i] = predictor / 32768;
  }
  return out;
}

function decodeMuLawSample(mulawByte: number): number {
  const v = (~mulawByte) & 0xff;
  const sign = v & 0x80;
  const exponent = (v >> 4) & 0x07;
  const mantissa = v & 0x0f;
  let sample = ((mantissa << 3) + 0x84) << exponent;
  sample -= 0x84;
  return (sign !== 0 ? -sample : sample) / 32768;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  if (typeof btoa === 'function') return btoa(bin);
  const gBuf = (globalThis as unknown as { Buffer?: { from(d: Uint8Array): { toString(enc: string): string } } }).Buffer;
  return gBuf ? gBuf.from(bytes).toString('base64') : '';
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  const gBuf = (globalThis as unknown as { Buffer?: { from(s: string, enc: string): Uint8Array } }).Buffer;
  return gBuf ? new Uint8Array(gBuf.from(b64, 'base64')) : new Uint8Array(0);
}

/**
 * Tunes Opus SDP parameters for HD fullband speech clarity (WhatsApp / PUBG Mobile / Discord parity):
 * 48 kHz max playback & capture, 48 kbps target average bitrate, in-band FEC packet recovery, no DTX cutoff.
 */
export function tuneOpusSdp(sdp: string): string {
  if (!sdp || !sdp.includes('opus/48000')) return sdp;
  const match = sdp.match(/a=rtpmap:(\d+)\s+opus\/48000/i);
  if (!match) return sdp;
  const pt = match[1];
  const hdParams =
    'minptime=10;useinbandfec=1;usedtx=0;maxaveragebitrate=48000;maxplaybackrate=48000;sprop-maxcapturerate=48000;stereo=0';
  const fmtpRegex = new RegExp(`(a=fmtp:${pt}\\s+)([^\\r\\n]+)`, 'i');
  if (fmtpRegex.test(sdp)) {
    return sdp.replace(fmtpRegex, (_m, prefix, existing) => {
      const merged = new Map<string, string>();
      for (const pair of String(existing).split(';')) {
        const [k, v] = pair.trim().split('=');
        if (k && v !== undefined) merged.set(k.trim(), v.trim());
      }
      for (const pair of hdParams.split(';')) {
        const [k, v] = pair.split('=');
        if (k && v !== undefined) merged.set(k, v);
      }
      const serialized = Array.from(merged.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join(';');
      return `${prefix}${serialized}`;
    });
  }
  return sdp.replace(
    new RegExp(`(a=rtpmap:${pt}\\s+opus\\/48000[^\\r\\n]*\\r?\\n)`, 'i'),
    `$1a=fmtp:${pt} ${hdParams}\r\n`
  );
}

export class VoiceManager {
  private session: SessionManager | null = null;
  private localPeerId: string = '';
  private getAudioContext: (() => AudioContext | null) | null = null;

  public micActive: boolean = false;
  public deafened: boolean = false;
  public localSpeaking: boolean = false;
  public channelMode: VoiceChannelMode = 'squad';
  public micPermissionDenied: boolean = false;
  public micError: string | null = null;

  private localStream: MediaStream | null = null;
  private localAudioTrack: MediaStreamTrack | null = null;
  private localAnalyser: AnalyserNode | null = null;
  private localAnalyserSource: MediaStreamAudioSourceNode | null = null;
  private localAnalyserBuf: Uint8Array<ArrayBuffer> | null = null;

  // Lazy anti-aliased wideband relay capture (created ONLY when WebRTC P2P cannot connect)
  private relayProcessor: ScriptProcessorNode | null = null;
  private relaySourceNode: MediaStreamAudioSourceNode | null = null;
  private relayHpFilter: BiquadFilterNode | null = null;
  private relayLpFilter: BiquadFilterNode | null = null;
  private relayMuteGain: GainNode | null = null;
  private relaySampleQueue: number[] = [];
  private relayResamplePos: number = 0;
  private relaySeqCounter: number = 1;
  private lastSpokeAtMs: number = 0;

  private slots: Map<string, RemoteVoiceSlot> = new Map();
  private deferredStates: Map<string, DeferredPeerState> = new Map();
  private audioRackEl: HTMLElement | null = null;
  private unlockHandler: (() => void) | null = null;
  private networkChangeHandler: (() => void) | null = null;
  private monitorTimer: ReturnType<typeof setInterval> | null = null;
  private micAcquirePromise: Promise<boolean> | null = null;
  private lastBroadcastStateSig: string = '';
  private closed: boolean = false;

  public onStateChanged?: () => void;

  public bindSession(session: SessionManager, getAudioContext?: () => AudioContext | null) {
    this.dispose();
    this.closed = false;
    this.session = session;
    this.localPeerId = session.peerId;
    this.getAudioContext = getAudioContext || null;

    this.ensureAudioRack();
    this.attachGestureUnlockListeners();
    this.attachNetworkListeners();
    this.monitorTimer = setInterval(() => this.sampleVoiceActivity(), 90);
    this.syncPeers(session.getSortedPeers(), session.peerId);
    this.broadcastLocalState(true);
  }

  private attachNetworkListeners() {
    this.detachNetworkListeners();
    const handler = () => this.handleNetworkChange();
    this.networkChangeHandler = handler;
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', handler);
    }
    const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
    nav?.connection?.addEventListener?.('change', handler);
  }

  private detachNetworkListeners() {
    if (!this.networkChangeHandler) return;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('online', this.networkChangeHandler);
    }
    const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
    nav?.connection?.removeEventListener?.('change', this.networkChangeHandler);
    this.networkChangeHandler = null;
  }

  public handleNetworkChange() {
    if (this.closed || !this.session?.isActive) return;
    for (const slot of this.slots.values()) {
      slot.iceRestarted = false;
      slot.disconnectedSinceMs = 0;
      void this.triggerNegotiation(slot, true);
    }
    this.broadcastLocalState(true);
  }

  public syncPeers(peers: PeerSummary[], localPeerId: string) {
    if (this.closed) return;
    this.localPeerId = localPeerId;
    const activeIds = new Set<string>();
    for (const p of peers) {
      if (p.peerId && p.peerId !== localPeerId) {
        activeIds.add(p.peerId);
        this.ensurePeerSlot(p.peerId);
      }
    }
    for (const peerId of Array.from(this.slots.keys())) {
      if (!activeIds.has(peerId)) {
        this.removePeer(peerId);
      }
    }
  }

  public async toggleMic(): Promise<boolean> {
    this.unlockPlayback();
    if (this.micActive) {
      this.disableMic();
      return false;
    }
    return this.enableMic();
  }

  public async enableMic(): Promise<boolean> {
    if (this.closed) return false;
    this.unlockPlayback();

    if (this.localAudioTrack && this.localAudioTrack.readyState === 'live' && this.localStream) {
      this.localAudioTrack.enabled = true;
      this.micActive = true;
      this.micPermissionDenied = false;
      this.micError = null;
      this.attachLocalAnalyser(this.localStream);
      for (const slot of this.slots.values()) {
        const hasSender = slot.pc.getSenders?.().some((s) => s.track === this.localAudioTrack);
        if (!hasSender) {
          await this.attachLocalTrackToSlot(slot);
        }
      }
      this.broadcastLocalState(true);
      this.onStateChanged?.();
      return true;
    }

    if (this.micAcquirePromise) return this.micAcquirePromise;

    this.micAcquirePromise = (async () => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        this.micError = 'Microphone API unavailable in this browser';
        this.onStateChanged?.();
        return false;
      }

      try {
        // Request studio HD speech capture with browser-native AEC3 / NS / AGC
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
            sampleRate: { ideal: 48000 },
            sampleSize: { ideal: 16 }
          },
          video: false
        });
        if (this.closed) {
          stream.getTracks().forEach((t) => t.stop());
          return false;
        }
        const track = stream.getAudioTracks()[0] || null;
        if (!track) {
          stream.getTracks().forEach((t) => t.stop());
          this.micError = 'No microphone input track found';
          this.onStateChanged?.();
          return false;
        }

        try {
          (track as MediaStreamTrack & { contentHint?: string }).contentHint = 'speech';
        } catch {
          // ignore read-only contentHint in restricted browsers
        }

        this.localStream?.getTracks().forEach((t) => t.stop());
        this.localStream = stream;
        this.localAudioTrack = track;
        track.enabled = true;
        this.micActive = true;
        this.micPermissionDenied = false;
        this.micError = null;
        this.attachLocalAnalyser(stream);

        // Attach live mic track to every peer RTCPeerConnection
        for (const slot of this.slots.values()) {
          await this.attachLocalTrackToSlot(slot);
        }

        this.broadcastLocalState(true);
        this.onStateChanged?.();
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Microphone permission denied';
        this.micPermissionDenied = /denied|notallowed|permission/i.test(msg);
        this.micError = this.micPermissionDenied ? 'Mic permission denied in browser' : msg;
        this.micActive = false;
        this.localSpeaking = false;
        this.onStateChanged?.();
        return false;
      } finally {
        this.micAcquirePromise = null;
      }
    })();

    return this.micAcquirePromise;
  }

  public disableMic() {
    if (!this.micActive && !this.localSpeaking) return;
    this.micActive = false;
    this.localSpeaking = false;
    this.relaySampleQueue = [];
    if (this.localAudioTrack) {
      this.localAudioTrack.enabled = false;
    }
    this.broadcastLocalState(true);
    this.onStateChanged?.();
  }

  public setDeafened(deafened: boolean) {
    this.unlockPlayback();
    if (this.deafened === deafened) return;
    this.deafened = deafened;
    for (const slot of this.slots.values()) {
      this.applySlotOutputGain(slot);
    }
    this.broadcastLocalState(true);
    this.onStateChanged?.();
  }

  public toggleDeafen(): boolean {
    this.setDeafened(!this.deafened);
    return this.deafened;
  }

  public setChannelMode(mode: VoiceChannelMode) {
    this.unlockPlayback();
    if (this.channelMode === mode) return;
    this.channelMode = mode;
    for (const slot of this.slots.values()) {
      if (mode === 'squad') {
        slot.spatialAtten = 1.0;
      }
      this.applySlotOutputGain(slot);
    }
    this.onStateChanged?.();
  }

  public toggleChannelMode(): VoiceChannelMode {
    const next: VoiceChannelMode = this.channelMode === 'squad' ? 'proximity' : 'squad';
    this.setChannelMode(next);
    return next;
  }

  public setPeerMuted(peerId: string, muted: boolean) {
    const slot = this.slots.get(peerId);
    if (slot) {
      slot.muted = muted;
      this.applySlotOutputGain(slot);
    }
    const deferred = this.getOrCreateDeferred(peerId);
    deferred.muted = muted;
    this.onStateChanged?.();
  }

  public togglePeerMute(peerId: string): boolean {
    const cur = this.getPeerVoiceInfo(peerId)?.muted ?? false;
    this.setPeerMuted(peerId, !cur);
    return !cur;
  }

  public setPeerVolume(peerId: string, volume: number) {
    const clamped = Math.max(0, Math.min(2, Number.isFinite(volume) ? volume : 1));
    const slot = this.slots.get(peerId);
    if (slot) {
      slot.volume = clamped;
      this.applySlotOutputGain(slot);
    }
    const deferred = this.getOrCreateDeferred(peerId);
    deferred.volume = clamped;
    this.onStateChanged?.();
  }

  public getPeerVoiceInfo(peerId: string): VoicePeerInfo | undefined {
    const slot = this.slots.get(peerId);
    if (slot) {
      return {
        peerId,
        micActive: slot.micActive,
        deafened: slot.deafened,
        speaking: slot.speaking,
        muted: slot.muted,
        volume: slot.volume,
        connected: slot.connected
      };
    }
    const d = this.deferredStates.get(peerId);
    if (!d) return undefined;
    return {
      peerId,
      micActive: d.micActive,
      deafened: d.deafened,
      speaking: d.speaking,
      muted: d.muted,
      volume: d.volume,
      connected: false
    };
  }

  public getSpeakingNames(peers: PeerSummary[], localPeerId: string): string[] {
    const names: string[] = [];
    for (const peer of peers) {
      if (peer.peerId === localPeerId) {
        if (this.localSpeaking && this.micActive) {
          names.push(peer.name);
        }
      } else {
        const info = this.getPeerVoiceInfo(peer.peerId);
        if (info?.speaking && !info.muted && !this.deafened) {
          names.push(peer.name);
        }
      }
    }
    return names;
  }

  public handlePacket(pkt: VoiceNetPacket): void {
    if (this.closed || pkt.peerId === this.localPeerId) return;

    if (pkt.t === 'voice_state') {
      const def = this.getOrCreateDeferred(pkt.peerId);
      def.micActive = pkt.micActive;
      def.deafened = pkt.deafened;
      def.speaking = pkt.speaking;

      const slot = this.slots.get(pkt.peerId);
      if (slot) {
        const changed =
          slot.micActive !== pkt.micActive ||
          slot.deafened !== pkt.deafened ||
          slot.remoteReportedSpeaking !== pkt.speaking;
        slot.micActive = pkt.micActive;
        slot.deafened = pkt.deafened;
        slot.remoteReportedSpeaking = pkt.speaking;
        slot.speaking = !slot.muted && (pkt.speaking || Date.now() < slot.lastRelaySpeakingUntil);
        if (changed) {
          this.onStateChanged?.();
        }
      } else {
        this.onStateChanged?.();
      }
      return;
    }

    if (pkt.t === 'voice_audio') {
      this.handleRelayAudioPacket(pkt);
      return;
    }

    const slot = this.ensurePeerSlot(pkt.peerId);
    if (!slot) return;

    if (pkt.t === 'voice_offer' || pkt.t === 'voice_answer') {
      void this.handleSdp(slot, pkt.sdp);
      return;
    }

    if (pkt.t === 'voice_ice') {
      void this.handleIceCandidate(slot, pkt.candidate);
    }
  }

  public updateSpatial(
    listenerPos: { x: number; y: number; z: number },
    _forward: { x: number; y: number; z: number },
    localDim: WorkerDimension,
    remotePoses: Map<string, { x: number; y: number; z: number; dim: WorkerDimension }>
  ) {
    if (this.closed || this.slots.size === 0) return;

    for (const slot of this.slots.values()) {
      if (this.channelMode === 'squad') {
        if (slot.spatialAtten !== 1.0) {
          slot.spatialAtten = 1.0;
          this.applySlotOutputGain(slot);
        }
        continue;
      }

      const pose = remotePoses.get(slot.peerId);
      if (!pose || pose.dim !== localDim) {
        slot.spatialAtten = 0.0;
        this.applySlotOutputGain(slot);
        continue;
      }

      const dx = pose.x - listenerPos.x;
      const dy = pose.y - listenerPos.y;
      const dz = pose.z - listenerPos.z;
      const dist = Math.hypot(dx, dy, dz);
      // Smooth proximity falloff: full volume inside 6 blocks, fading cleanly out to 36 blocks
      const atten =
        dist <= 6
          ? 1.0
          : dist >= 36
            ? 0.0
            : Math.max(0, 1.0 - (dist - 6) / 30);
      slot.spatialAtten = atten * atten;
      this.applySlotOutputGain(slot);
    }
  }

  public removePeer(peerId: string) {
    const slot = this.slots.get(peerId);
    if (!slot) return;
    this.slots.delete(peerId);
    this.teardownSlotAudio(slot);
    try {
      slot.pc.onnegotiationneeded = null;
      slot.pc.onicecandidate = null;
      slot.pc.ontrack = null;
      slot.pc.onconnectionstatechange = null;
      slot.pc.oniceconnectionstatechange = null;
      slot.pc.close();
    } catch {
      // ignore close errors
    }
    this.onStateChanged?.();
  }

  public dispose() {
    this.closed = true;
    if (this.monitorTimer !== null) {
      clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }

    this.detachGestureUnlockListeners();
    this.detachNetworkListeners();

    for (const peerId of Array.from(this.slots.keys())) {
      this.removePeer(peerId);
    }
    this.slots.clear();
    this.deferredStates.clear();

    this.teardownRelayCapture();
    try {
      this.localAnalyserSource?.disconnect();
      this.localAnalyser?.disconnect();
    } catch {
      // ignore disconnect errors
    }
    this.localAnalyserSource = null;
    this.localAnalyser = null;
    this.localAnalyserBuf = null;

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.localStream = null;
    }
    if (this.audioRackEl?.parentNode) {
      try {
        this.audioRackEl.parentNode.removeChild(this.audioRackEl);
      } catch {
        // ignore
      }
    }
    this.audioRackEl = null;

    this.localAudioTrack = null;
    this.micActive = false;
    this.deafened = false;
    this.localSpeaking = false;
    this.micError = null;
    this.session = null;
    this.lastBroadcastStateSig = '';
  }

  private ensureAudioRack() {
    if (typeof document === 'undefined' || !document.body) return;
    if (this.audioRackEl && this.audioRackEl.isConnected) return;
    let rack = document.getElementById('voice-audio-rack');
    if (!rack) {
      rack = document.createElement('div');
      rack.id = 'voice-audio-rack';
      rack.style.position = 'fixed';
      rack.style.left = '0';
      rack.style.bottom = '0';
      rack.style.width = '1px';
      rack.style.height = '1px';
      rack.style.opacity = '0.001';
      rack.style.pointerEvents = 'none';
      rack.style.overflow = 'hidden';
      document.body.appendChild(rack);
    }
    this.audioRackEl = rack;
  }

  private attachGestureUnlockListeners() {
    if (typeof window === 'undefined' || this.unlockHandler) return;
    this.unlockHandler = () => this.unlockPlayback();
    window.addEventListener('pointerdown', this.unlockHandler, { passive: true });
    window.addEventListener('touchstart', this.unlockHandler, { passive: true });
    window.addEventListener('click', this.unlockHandler, { passive: true });
    window.addEventListener('keydown', this.unlockHandler, { passive: true });
  }

  private detachGestureUnlockListeners() {
    if (typeof window === 'undefined' || !this.unlockHandler) return;
    window.removeEventListener('pointerdown', this.unlockHandler);
    window.removeEventListener('touchstart', this.unlockHandler);
    window.removeEventListener('click', this.unlockHandler);
    window.removeEventListener('keydown', this.unlockHandler);
    this.unlockHandler = null;
  }

  public unlockPlayback() {
    if (this.closed) return;
    try {
      const ctx = this.getAudioContext?.() ?? null;
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume?.().catch(() => {});
      }
      if (ctx && ctx.state === 'running' && this.localStream && !this.localAnalyser) {
        this.attachLocalAnalyser(this.localStream);
      }
    } catch {
      // ignore unlock errors
    }
    for (const slot of this.slots.values()) {
      if (slot.audioEl) {
        this.applySlotOutputGain(slot);
        if (slot.audioEl.paused) {
          void slot.audioEl.play?.().catch(() => {});
        }
      }
    }
  }

  private getOrCreateDeferred(peerId: string): DeferredPeerState {
    let entry = this.deferredStates.get(peerId);
    if (!entry) {
      entry = {
        micActive: false,
        deafened: false,
        speaking: false,
        muted: false,
        volume: 1.0,
        nextRelayPlayTime: 0,
        lastRelaySpeakingUntil: 0
      };
      this.deferredStates.set(peerId, entry);
    }
    return entry;
  }

  private syncSlotConnectionState(slot: RemoteVoiceSlot) {
    const connState = slot.pc?.connectionState;
    const iceState = slot.pc?.iceConnectionState;
    const nextConnected =
      connState === 'connected' || iceState === 'connected' || iceState === 'completed';
    if (nextConnected) {
      slot.disconnectedSinceMs = 0;
    } else if (iceState === 'disconnected' || connState === 'disconnected') {
      if (!slot.disconnectedSinceMs) {
        slot.disconnectedSinceMs = Date.now();
      }
    }
    if (slot.connected !== nextConnected) {
      slot.connected = nextConnected;
      if (nextConnected) {
        // Tear down lazy relay capture if every peer is now direct WebRTC P2P
        if (this.getRelayFallbackTargets().length === 0) {
          this.teardownRelayCapture();
        }
      }
      this.onStateChanged?.();
    }
  }

  private ensurePeerSlot(remotePeerId: string): RemoteVoiceSlot | null {
    if (this.closed || !remotePeerId || remotePeerId === this.localPeerId) return null;
    const existing = this.slots.get(remotePeerId);
    if (existing) return existing;
    if (typeof RTCPeerConnection === 'undefined') return null;

    const deferred = this.getOrCreateDeferred(remotePeerId);
    const polite = this.localPeerId.localeCompare(remotePeerId) > 0;
    const pc = new RTCPeerConnection({
      iceServers: DEFAULT_ICE_SERVERS,
      iceCandidatePoolSize: 4,
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require'
    });

    const slot: RemoteVoiceSlot = {
      peerId: remotePeerId,
      pc,
      audioSender: null,
      polite,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      pendingIce: [],
      stream: null,
      audioEl: null,
      relayGainNode: null,
      nextRelayPlayTime: deferred.nextRelayPlayTime,
      lastRelaySpeakingUntil: deferred.lastRelaySpeakingUntil,
      remoteReportedSpeaking: deferred.speaking,
      micActive: deferred.micActive,
      deafened: deferred.deafened,
      speaking: deferred.speaking,
      muted: deferred.muted,
      volume: deferred.volume,
      connected: false,
      createdAtMs: Date.now(),
      retriedOffer: false,
      iceRestarted: false,
      disconnectedSinceMs: 0,
      spatialAtten: 1.0
    };
    this.slots.set(remotePeerId, slot);

    pc.onicecandidate = (ev) => {
      if (this.closed || !ev.candidate || !this.session?.isActive) return;
      const json = ev.candidate.toJSON();
      if (!json.candidate) return;
      this.session.sendVoicePacket({
        v: 1,
        t: 'voice_ice',
        peerId: this.localPeerId,
        candidate: {
          candidate: json.candidate,
          sdpMid: json.sdpMid ?? null,
          sdpMLineIndex: json.sdpMLineIndex ?? null
        },
        _to: remotePeerId
      });
    };

    pc.onnegotiationneeded = () => {
      void this.triggerNegotiation(slot);
    };

    pc.onconnectionstatechange = () => this.syncSlotConnectionState(slot);
    pc.oniceconnectionstatechange = () => this.syncSlotConnectionState(slot);

    pc.ontrack = (ev) => {
      const stream = ev.streams?.[0] || new MediaStream([ev.track]);
      ev.track.onunmute = () => {
        if (slot.audioEl) {
          this.applySlotOutputGain(slot);
          void slot.audioEl.play?.().catch(() => {});
        }
      };
      this.attachRemoteStream(slot, stream);
    };

    if (this.localAudioTrack && this.micActive && this.localStream) {
      slot.audioSender = pc.addTrack(this.localAudioTrack, this.localStream);
      void this.configureSenderBitrate(slot.audioSender);
    } else if (!polite && typeof pc.addTransceiver === 'function') {
      try {
        const tx = pc.addTransceiver('audio', { direction: 'recvonly' });
        slot.audioSender = tx.sender;
      } catch {
        // ignore in mock/restricted browsers
      }
    }

    return slot;
  }

  private async configureSenderBitrate(sender: RTCRtpSender | null) {
    if (!sender || typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
      return;
    }
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = 64000;
      (params.encodings[0] as RTCRtpEncodingParameters & { priority?: string; networkPriority?: string }).priority = 'high';
      (params.encodings[0] as RTCRtpEncodingParameters & { priority?: string; networkPriority?: string }).networkPriority = 'high';
      await sender.setParameters(params);
    } catch {
      // ignore unsupported setParameters fields
    }
  }

  private async triggerNegotiation(slot: RemoteVoiceSlot, iceRestart: boolean = false) {
    if (this.closed || !this.session?.isActive || slot.makingOffer) return;
    if (!iceRestart && slot.pc.signalingState !== 'stable') return;
    try {
      slot.makingOffer = true;
      const offer = await slot.pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
      if (!iceRestart && slot.pc.signalingState !== 'stable') return;
      const tunedSdp = offer.sdp ? tuneOpusSdp(offer.sdp) : '';
      const finalOffer: RTCSessionDescriptionInit = { type: offer.type, sdp: tunedSdp };
      await slot.pc.setLocalDescription(finalOffer);
      const localSdp = slot.pc.localDescription || finalOffer;
      if (localSdp?.sdp && localSdp.type) {
        this.session.sendVoicePacket({
          v: 1,
          t: 'voice_offer',
          peerId: this.localPeerId,
          sdp: {
            type: localSdp.type,
            sdp: tuneOpusSdp(localSdp.sdp)
          },
          _to: slot.peerId
        });
      }
    } catch {
      // ignore negotiation abort during close/teardown
    } finally {
      slot.makingOffer = false;
    }
  }

  private async attachLocalTrackToSlot(slot: RemoteVoiceSlot) {
    if (!this.localAudioTrack || !this.localStream) return;
    try {
      const transceivers = slot.pc.getTransceivers?.() ?? [];
      const audioTx = transceivers.find((t) => t.sender === slot.audioSender || t.receiver?.track?.kind === 'audio');
      if (audioTx) {
        const prevDir = audioTx.direction;
        await audioTx.sender.replaceTrack(this.localAudioTrack);
        audioTx.direction = 'sendrecv';
        slot.audioSender = audioTx.sender;
        await this.configureSenderBitrate(audioTx.sender);
        if (prevDir !== 'sendrecv' && slot.pc.signalingState === 'stable') {
          setTimeout(() => {
            if (!this.closed && slot.pc.signalingState === 'stable' && !slot.makingOffer) {
              void this.triggerNegotiation(slot);
            }
          }, 50);
        }
      } else if (slot.audioSender) {
        await slot.audioSender.replaceTrack(this.localAudioTrack);
        await this.configureSenderBitrate(slot.audioSender);
      } else {
        slot.audioSender = slot.pc.addTrack(this.localAudioTrack, this.localStream);
        await this.configureSenderBitrate(slot.audioSender);
      }
    } catch {
      try {
        slot.audioSender = slot.pc.addTrack(this.localAudioTrack, this.localStream);
        await this.configureSenderBitrate(slot.audioSender);
      } catch {
        // ignore
      }
    }
  }

  private async handleSdp(slot: RemoteVoiceSlot, sdp: { type: RTCSdpType; sdp: string }) {
    const pc = slot.pc;
    try {
      const readyForOffer =
        !slot.makingOffer &&
        (pc.signalingState === 'stable' || slot.isSettingRemoteAnswerPending);
      const offerCollision = sdp.type === 'offer' && !readyForOffer;
      slot.ignoreOffer = !slot.polite && offerCollision;
      if (slot.ignoreOffer) return;

      slot.isSettingRemoteAnswerPending = sdp.type === 'answer';
      await pc.setRemoteDescription({ type: sdp.type, sdp: tuneOpusSdp(sdp.sdp) });
      slot.isSettingRemoteAnswerPending = false;

      for (const cand of slot.pendingIce.splice(0)) {
        await pc.addIceCandidate(cand).catch(() => {});
      }

      if (sdp.type === 'offer') {
        if (this.localAudioTrack && this.micActive && this.localStream) {
          const alreadyHasSender = pc.getSenders?.().some((s) => s.track === this.localAudioTrack);
          if (!alreadyHasSender) {
            await this.attachLocalTrackToSlot(slot);
          }
        }
        const answer = await pc.createAnswer();
        const tunedAnsSdp = answer.sdp ? tuneOpusSdp(answer.sdp) : '';
        await pc.setLocalDescription({ type: 'answer', sdp: tunedAnsSdp });
        const localSdp = pc.localDescription || { type: 'answer' as RTCSdpType, sdp: tunedAnsSdp };
        if (localSdp?.sdp && this.session?.isActive) {
          this.session.sendVoicePacket({
            v: 1,
            t: 'voice_answer',
            peerId: this.localPeerId,
            sdp: {
              type: 'answer',
              sdp: tuneOpusSdp(localSdp.sdp)
            },
            _to: slot.peerId
          });
        }
      }
    } catch {
      slot.isSettingRemoteAnswerPending = false;
    }
  }

  private async handleIceCandidate(slot: RemoteVoiceSlot, candidate: RTCIceCandidateInit) {
    try {
      if (!slot.pc.remoteDescription) {
        if (slot.pendingIce.length < 48) {
          slot.pendingIce.push(candidate);
        }
        return;
      }
      await slot.pc.addIceCandidate(candidate);
    } catch {
      // ignore late/unmatched candidate
    }
  }

  private attachLocalAnalyser(stream: MediaStream) {
    const ctx = this.getAudioContext?.() ?? null;
    if (!ctx || typeof ctx.createAnalyser !== 'function') return;
    try {
      this.localAnalyserSource?.disconnect();
      this.localAnalyser?.disconnect();

      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      this.localAnalyserSource = src;
      this.localAnalyser = analyser;
      this.localAnalyserBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    } catch {
      // ignore if AudioContext unavailable/suspended
    }
  }

  private ensureRelayCapture() {
    if (this.relayProcessor || !this.localStream || !this.micActive) return;
    const ctx = this.getAudioContext?.() ?? null;
    if (
      !ctx ||
      ctx.state !== 'running' ||
      typeof ctx.createScriptProcessor !== 'function' ||
      typeof ctx.createGain !== 'function' ||
      typeof ctx.createMediaStreamSource !== 'function'
    ) {
      return;
    }
    try {
      const src = ctx.createMediaStreamSource(this.localStream);
      const zeroGain = ctx.createGain();
      zeroGain.gain.value = 0;
      const proc = ctx.createScriptProcessor(2048, 1, 1);

      let chain: AudioNode = src;
      if (typeof ctx.createBiquadFilter === 'function') {
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 85;
        hp.Q.value = 0.707;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 6800; // Cleanly prevents aliasing before 16 kHz decimation
        lp.Q.value = 0.707;
        chain.connect(hp);
        hp.connect(lp);
        chain = lp;
        this.relayHpFilter = hp;
        this.relayLpFilter = lp;
      }

      chain.connect(proc);
      proc.connect(zeroGain);
      zeroGain.connect(ctx.destination);
      proc.onaudioprocess = (ev) => this.handleMicRelayAudioProcess(ev, ctx.sampleRate || 48000);
      this.relaySourceNode = src;
      this.relayProcessor = proc;
      this.relayMuteGain = zeroGain;
    } catch {
      this.teardownRelayCapture();
    }
  }

  private teardownRelayCapture() {
    try {
      this.relaySourceNode?.disconnect();
      this.relayHpFilter?.disconnect();
      this.relayLpFilter?.disconnect();
      this.relayProcessor?.disconnect();
      this.relayMuteGain?.disconnect();
    } catch {
      // ignore
    }
    if (this.relayProcessor) {
      this.relayProcessor.onaudioprocess = null;
    }
    this.relaySourceNode = null;
    this.relayHpFilter = null;
    this.relayLpFilter = null;
    this.relayProcessor = null;
    this.relayMuteGain = null;
    this.relaySampleQueue = [];
  }

  private getRelayFallbackTargets(): string[] {
    if (!this.session?.isActive) return [];
    const now = Date.now();
    const targets: string[] = [];
    for (const slot of this.slots.values()) {
      if (slot.connected) continue;
      const iceState = slot.pc?.iceConnectionState;
      if (iceState === 'connected' || iceState === 'completed') continue;
      const connState = slot.pc?.connectionState;
      const p2pFailed = iceState === 'failed' || connState === 'failed';
      const stalledDisconnect = Boolean(slot.disconnectedSinceMs && now - slot.disconnectedSinceMs > 1800);
      if (p2pFailed || stalledDisconnect || now - slot.createdAtMs > RELAY_FALLBACK_DELAY_MS) {
        targets.push(slot.peerId);
      }
    }
    return targets;
  }

  private handleMicRelayAudioProcess(ev: AudioProcessingEvent, inputRate: number) {
    if (this.closed || !this.micActive || !this.session?.isActive) return;
    const targets = this.getRelayFallbackTargets();
    if (targets.length === 0) {
      this.teardownRelayCapture();
      return;
    }

    const input = ev.inputBuffer.getChannelData(0);
    if (!input || input.length === 0) return;

    // Gentle VAD gate with generous 550ms speech tail so syllables stay smooth
    let sumSq = 0;
    for (let i = 0; i < input.length; i += 4) {
      const s = input[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, Math.ceil(input.length / 4)));
    const now = Date.now();
    if (rms > 0.014) {
      this.lastSpokeAtMs = now;
    }
    if (now - this.lastSpokeAtMs > 550 && this.relaySampleQueue.length === 0) {
      return;
    }

    const ratio = inputRate / RELAY_TARGET_SAMPLE_RATE;
    let pos = this.relayResamplePos;
    while (pos < input.length) {
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = input[idx];
      const s1 = idx + 1 < input.length ? input[idx + 1] : s0;
      this.relaySampleQueue.push(s0 + (s1 - s0) * frac);
      pos += ratio;
    }
    this.relayResamplePos = pos - input.length;

    while (this.relaySampleQueue.length >= RELAY_FRAME_SAMPLES) {
      const frame = new Float32Array(this.relaySampleQueue.splice(0, RELAY_FRAME_SAMPLES));
      const adpcmBytes = encodeImaAdpcm(frame);
      const payload = `adpcm:${bytesToBase64(adpcmBytes)}`;
      const seq = this.relaySeqCounter++;
      for (const targetId of targets) {
        this.session.sendVoicePacket({
          v: 1,
          t: 'voice_audio',
          peerId: this.localPeerId,
          sr: RELAY_TARGET_SAMPLE_RATE,
          seq,
          ulaw: payload,
          _to: targetId
        });
      }
    }
  }

  private handleRelayAudioPacket(pkt: Extract<VoiceNetPacket, { t: 'voice_audio' }>) {
    if (this.deafened) return;
    const def = this.getOrCreateDeferred(pkt.peerId);
    const slot = this.slots.get(pkt.peerId);
    if (slot?.connected || slot?.muted || def.muted) return;

    const nowMs = Date.now();
    const rxGapMs = def.lastPacketRxMs ? nowMs - def.lastPacketRxMs : 100;
    def.lastPacketRxMs = nowMs;
    const curCushion = def.adaptiveCushionSec ?? 0.12;
    def.adaptiveCushionSec =
      rxGapMs > 155
        ? Math.min(0.2, curCushion + 0.025)
        : Math.max(0.11, curCushion - 0.008);

    def.lastRelaySpeakingUntil = nowMs + 360;
    if (slot) {
      slot.micActive = true;
      slot.lastRelaySpeakingUntil = def.lastRelaySpeakingUntil;
      if (!slot.speaking) {
        slot.speaking = true;
        this.onStateChanged?.();
      }
    }

    const ctx = this.getAudioContext?.() ?? null;
    if (!ctx || typeof ctx.createBuffer !== 'function' || typeof ctx.createBufferSource !== 'function') {
      return;
    }
    if (ctx.state === 'suspended') {
      void ctx.resume?.().catch(() => {});
    }

    try {
      let pcm: Float32Array;
      if (pkt.ulaw.startsWith('adpcm:')) {
        const raw = base64ToBytes(pkt.ulaw.slice(6));
        pcm = decodeImaAdpcm(raw);
      } else {
        const raw = base64ToBytes(pkt.ulaw);
        pcm = new Float32Array(raw.length);
        for (let i = 0; i < raw.length; i++) {
          pcm[i] = decodeMuLawSample(raw[i]);
        }
      }
      if (pcm.length === 0) return;

      const buf = ctx.createBuffer(1, pcm.length, pkt.sr);
      const ch = buf.getChannelData(0);

      // 4ms soft edge taper on discontiguous packet bursts prevents clicks/pops
      const fadeSamples = Math.min(Math.floor(pkt.sr * 0.004), Math.floor(pcm.length / 4));
      const prevNext = slot ? slot.nextRelayPlayTime : def.nextRelayPlayTime;
      const isContinuous = prevNext > ctx.currentTime && prevNext < ctx.currentTime + 0.55;
      ch.set(pcm);
      if (!isContinuous && fadeSamples > 1) {
        for (let i = 0; i < fadeSamples; i++) {
          ch[i] *= i / fadeSamples;
        }
      }

      const effectiveGain = this.computeEffectiveGain(slot);
      if (effectiveGain <= 0.001) return;

      let gainNode = slot?.relayGainNode ?? null;
      if (!gainNode && typeof ctx.createGain === 'function') {
        gainNode = ctx.createGain();
        gainNode.connect(ctx.destination);
        if (slot) slot.relayGainNode = gainNode;
      }
      if (gainNode) {
        gainNode.gain.setValueAtTime(effectiveGain, ctx.currentTime);
      }

      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(gainNode || ctx.destination);

      // Adaptive jitter cushion (110ms-200ms) absorbs Wi-Fi/4G cellular arrival variance smoothly
      const startAt = isContinuous ? prevNext : ctx.currentTime + (def.adaptiveCushionSec ?? 0.12);
      src.start(startAt);
      const nextTime = startAt + buf.duration;
      def.nextRelayPlayTime = nextTime;
      if (slot) slot.nextRelayPlayTime = nextTime;
    } catch {
      // ignore malformed audio frame
    }
  }

  private attachRemoteStream(slot: RemoteVoiceSlot, stream: MediaStream) {
    this.teardownSlotAudio(slot);
    slot.stream = stream;
    this.ensureAudioRack();

    // Pure native DOM <audio> routing guarantees full hardware AEC3 on Android/iOS/Chrome without WebAudio feedback
    if (typeof document !== 'undefined') {
      try {
        const audioEl = document.createElement('audio');
        audioEl.autoplay = true;
        (audioEl as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
        audioEl.srcObject = stream;
        if (this.audioRackEl) {
          this.audioRackEl.appendChild(audioEl);
        }
        slot.audioEl = audioEl;
      } catch {
        slot.audioEl = null;
      }
    }

    stream.onaddtrack = () => {
      if (slot.audioEl) {
        this.applySlotOutputGain(slot);
        void slot.audioEl.play?.().catch(() => {});
      }
    };

    this.applySlotOutputGain(slot);
    if (slot.audioEl) {
      void slot.audioEl.play?.().catch(() => {});
    }
  }

  private computeEffectiveGain(slot?: RemoteVoiceSlot): number {
    if (this.deafened) return 0;
    if (!slot) return 1.0;
    if (slot.muted) return 0;
    return Math.max(0, Math.min(2, slot.volume * (this.channelMode === 'proximity' ? slot.spatialAtten : 1.0)));
  }

  private applySlotOutputGain(slot: RemoteVoiceSlot) {
    const effective = this.computeEffectiveGain(slot);
    if (slot.relayGainNode) {
      const ctx = this.getAudioContext?.() ?? null;
      if (ctx) {
        slot.relayGainNode.gain.setValueAtTime(effective, ctx.currentTime);
      } else {
        slot.relayGainNode.gain.value = effective;
      }
    }
    if (slot.audioEl) {
      slot.audioEl.muted = effective <= 0.001;
      slot.audioEl.volume = Math.max(0, Math.min(1, effective));
    }
  }

  private teardownSlotAudio(slot: RemoteVoiceSlot) {
    try {
      slot.relayGainNode?.disconnect();
    } catch {
      // ignore
    }
    slot.relayGainNode = null;
    if (slot.audioEl) {
      try {
        slot.audioEl.pause?.();
        slot.audioEl.srcObject = null;
        slot.audioEl.parentNode?.removeChild(slot.audioEl);
      } catch {
        // ignore
      }
      slot.audioEl = null;
    }
    slot.stream = null;
  }

  private computeRmsFromTimeDomain(analyser: AnalyserNode, buf: Uint8Array<ArrayBuffer>): number {
    analyser.getByteTimeDomainData(buf);
    let sumSq = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = (buf[i] - 128) / 128;
      sumSq += v * v;
    }
    return Math.sqrt(sumSq / Math.max(1, buf.length));
  }

  private sampleVoiceActivity() {
    if (this.closed) return;
    let changed = false;
    const now = Date.now();

    if (this.micActive && this.localAnalyser && this.localAnalyserBuf) {
      const rms = this.computeRmsFromTimeDomain(this.localAnalyser, this.localAnalyserBuf);
      if (rms > 0.022) {
        this.lastSpokeAtMs = now;
      }
      const nextSpeaking = rms > 0.022 || now - this.lastSpokeAtMs < 260;
      if (nextSpeaking !== this.localSpeaking) {
        this.localSpeaking = nextSpeaking;
        changed = true;
      }
    } else if (this.localSpeaking) {
      this.localSpeaking = false;
      changed = true;
    }

    for (const slot of this.slots.values()) {
      this.syncSlotConnectionState(slot);

      // Nudge stalled negotiation once at 1.8s
      if (!slot.connected && !slot.retriedOffer && now - slot.createdAtMs > 1800 && slot.pc?.signalingState === 'stable') {
        slot.retriedOffer = true;
        if (!slot.pc.localDescription && !slot.pc.remoteDescription && typeof slot.pc.addTransceiver === 'function') {
          try {
            if (slot.pc.getTransceivers?.().length === 0) {
              const tx = slot.pc.addTransceiver('audio', { direction: 'recvonly' });
              slot.audioSender = tx.sender;
            }
          } catch {
            // ignore
          }
        }
        void this.triggerNegotiation(slot);
      }

      // Automatic ICE restart if P2P ICE failed or stalled disconnected for >2s
      const stalledDisconnect = Boolean(slot.disconnectedSinceMs && now - slot.disconnectedSinceMs > 2000);
      if (
        !slot.connected &&
        !slot.iceRestarted &&
        (slot.pc?.iceConnectionState === 'failed' || stalledDisconnect) &&
        slot.pc?.signalingState === 'stable'
      ) {
        slot.iceRestarted = true;
        void this.triggerNegotiation(slot, true);
      }

      const relaySpeaking = now < slot.lastRelaySpeakingUntil;
      const nextSpeaking = !slot.muted && (slot.remoteReportedSpeaking || relaySpeaking);
      if (nextSpeaking !== slot.speaking) {
        slot.speaking = nextSpeaking;
        changed = true;
      }
    }

    // Only instantiate relay DSP capture when mic is active AND a peer truly needs relay fallback
    if (this.micActive && this.getRelayFallbackTargets().length > 0) {
      this.ensureRelayCapture();
    } else if (this.relayProcessor) {
      this.teardownRelayCapture();
    }

    this.broadcastLocalState(false);
    if (changed) {
      this.onStateChanged?.();
    }
  }

  private broadcastLocalState(force: boolean) {
    if (this.closed || !this.session?.isActive) return;
    const sig = `${this.micActive ? 1 : 0}:${this.deafened ? 1 : 0}:${this.localSpeaking ? 1 : 0}`;
    if (!force && sig === this.lastBroadcastStateSig) return;
    this.lastBroadcastStateSig = sig;
    this.session.sendVoicePacket({
      v: 1,
      t: 'voice_state',
      peerId: this.localPeerId,
      micActive: this.micActive,
      deafened: this.deafened,
      speaking: this.localSpeaking
    });
  }
}
