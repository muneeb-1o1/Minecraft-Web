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
  sourceNode: MediaStreamAudioSourceNode | null;
  analyserNode: AnalyserNode | null;
  analyserBuf: Uint8Array<ArrayBuffer> | null;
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
}

const RELAY_TARGET_SAMPLE_RATE = 8000;
const RELAY_FRAME_SAMPLES = 1280; // 160ms @ 8 kHz (~1.7 KB base64 only when speaking)

function encodeMuLawSample(sample: number): number {
  const MULAW_MAX = 0x1fff;
  const MULAW_BIAS = 33;
  let pcm = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
  let sign = (pcm >> 8) & 0x80;
  if (sign !== 0) pcm = -pcm;
  if (pcm > MULAW_MAX) pcm = MULAW_MAX;
  pcm += MULAW_BIAS;

  let exponent = 7;
  for (let mask = 0x4000; (pcm & mask) === 0 && exponent > 0; exponent--, mask >>= 1) {
    // find highest set bit
  }
  const mantissa = (pcm >> (exponent + 3)) & 0x0f;
  return (~(sign | (exponent << 4) | mantissa)) & 0xff;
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
  private relayProcessor: ScriptProcessorNode | null = null;
  private relaySourceNode: MediaStreamAudioSourceNode | null = null;
  private relayMuteGain: GainNode | null = null;
  private relaySampleQueue: number[] = [];
  private relayResamplePos: number = 0;
  private relaySeqCounter: number = 1;
  private lastSpokeAtMs: number = 0;

  private slots: Map<string, RemoteVoiceSlot> = new Map();
  private deferredStates: Map<string, DeferredPeerState> = new Map();
  private audioRackEl: HTMLElement | null = null;
  private unlockHandler: (() => void) | null = null;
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
    this.monitorTimer = setInterval(() => this.sampleVoiceActivity(), 90);
    this.syncPeers(session.getSortedPeers(), session.peerId);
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
        // Request browser-native Opus AEC / NS / AGC
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1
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

    for (const peerId of Array.from(this.slots.keys())) {
      this.removePeer(peerId);
    }
    this.slots.clear();
    this.deferredStates.clear();

    try {
      this.localAnalyserSource?.disconnect();
      this.localAnalyser?.disconnect();
      this.relaySourceNode?.disconnect();
      this.relayProcessor?.disconnect();
      this.relayMuteGain?.disconnect();
    } catch {
      // ignore disconnect errors
    }
    this.localAnalyserSource = null;
    this.localAnalyser = null;
    this.localAnalyserBuf = null;
    this.relaySourceNode = null;
    this.relayProcessor = null;
    this.relayMuteGain = null;
    this.relaySampleQueue = [];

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

  private ensurePeerSlot(remotePeerId: string): RemoteVoiceSlot | null {
    if (this.closed || !remotePeerId || remotePeerId === this.localPeerId) return null;
    const existing = this.slots.get(remotePeerId);
    if (existing) return existing;
    if (typeof RTCPeerConnection === 'undefined') return null;

    const deferred = this.getOrCreateDeferred(remotePeerId);
    const polite = this.localPeerId.localeCompare(remotePeerId) > 0;
    const pc = new RTCPeerConnection({ iceServers: DEFAULT_ICE_SERVERS });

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
      sourceNode: null,
      analyserNode: null,
      analyserBuf: null,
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

    pc.onconnectionstatechange = () => {
      const nextConnected = pc.connectionState === 'connected';
      if (slot.connected !== nextConnected) {
        slot.connected = nextConnected;
        this.onStateChanged?.();
      }
    };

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

    // Prepare audio transceiver symmetrically so mic-less listeners always receive peer audio immediately
    if (this.localAudioTrack && this.micActive && this.localStream) {
      slot.audioSender = pc.addTrack(this.localAudioTrack, this.localStream);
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

  private async triggerNegotiation(slot: RemoteVoiceSlot) {
    if (this.closed || !this.session?.isActive || slot.makingOffer) return;
    if (slot.pc.signalingState !== 'stable') return;
    try {
      slot.makingOffer = true;
      const offer = await slot.pc.createOffer();
      if (slot.pc.signalingState !== 'stable') return;
      await slot.pc.setLocalDescription(offer);
      const localSdp = slot.pc.localDescription || offer;
      if (localSdp?.sdp && localSdp.type) {
        this.session.sendVoicePacket({
          v: 1,
          t: 'voice_offer',
          peerId: this.localPeerId,
          sdp: {
            type: localSdp.type,
            sdp: localSdp.sdp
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
        if (prevDir !== 'sendrecv' && slot.pc.signalingState === 'stable') {
          setTimeout(() => {
            if (!this.closed && slot.pc.signalingState === 'stable' && !slot.makingOffer) {
              void this.triggerNegotiation(slot);
            }
          }, 50);
        }
      } else if (slot.audioSender) {
        await slot.audioSender.replaceTrack(this.localAudioTrack);
      } else {
        slot.audioSender = slot.pc.addTrack(this.localAudioTrack, this.localStream);
      }
    } catch {
      try {
        slot.audioSender = slot.pc.addTrack(this.localAudioTrack, this.localStream);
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
      await pc.setRemoteDescription(sdp);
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
        await pc.setLocalDescription(answer);
        const localSdp = pc.localDescription || answer;
        if (localSdp?.sdp && this.session?.isActive) {
          this.session.sendVoicePacket({
            v: 1,
            t: 'voice_answer',
            peerId: this.localPeerId,
            sdp: {
              type: 'answer',
              sdp: localSdp.sdp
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
      this.relaySourceNode?.disconnect();
      this.relayProcessor?.disconnect();
      this.relayMuteGain?.disconnect();

      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      this.localAnalyserSource = src;
      this.localAnalyser = analyser;
      this.localAnalyserBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

      // Standby low-bandwidth G.711 mu-law relay capture (only encodes when P2P WebRTC isn't connected & user is speaking)
      if (typeof ctx.createScriptProcessor === 'function' && typeof ctx.createGain === 'function') {
        const proc = ctx.createScriptProcessor(2048, 1, 1);
        const zeroGain = ctx.createGain();
        zeroGain.gain.value = 0;
        const relaySrc = ctx.createMediaStreamSource(stream);
        relaySrc.connect(proc);
        proc.connect(zeroGain);
        zeroGain.connect(ctx.destination);
        proc.onaudioprocess = (ev) => this.handleMicRelayAudioProcess(ev, ctx.sampleRate || 48000);
        this.relaySourceNode = relaySrc;
        this.relayProcessor = proc;
        this.relayMuteGain = zeroGain;
      }
    } catch {
      // ignore if AudioContext unavailable/suspended
    }
  }

  private getRelayFallbackTargets(): string[] {
    if (!this.session?.isActive) return [];
    const now = Date.now();
    const targets: string[] = [];
    for (const slot of this.slots.values()) {
      if (slot.connected) continue;
      const state = slot.pc?.connectionState;
      const p2pFailed = state === 'failed' || state === 'disconnected';
      if (p2pFailed || now - slot.createdAtMs > 2400) {
        targets.push(slot.peerId);
      }
    }
    return targets;
  }

  private handleMicRelayAudioProcess(ev: AudioProcessingEvent, inputRate: number) {
    if (this.closed || !this.micActive || !this.session?.isActive) return;
    const targets = this.getRelayFallbackTargets();
    if (targets.length === 0) {
      this.relaySampleQueue = [];
      return;
    }

    const input = ev.inputBuffer.getChannelData(0);
    if (!input || input.length === 0) return;

    // Quick RMS gate with 420ms hangover so we don't stream silence over relay
    let sumSq = 0;
    for (let i = 0; i < input.length; i += 4) {
      const s = input[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, Math.ceil(input.length / 4)));
    const now = Date.now();
    if (rms > 0.015) {
      this.lastSpokeAtMs = now;
    }
    if (now - this.lastSpokeAtMs > 420 && this.relaySampleQueue.length === 0) {
      return;
    }

    const ratio = inputRate / RELAY_TARGET_SAMPLE_RATE;
    let pos = this.relayResamplePos;
    while (pos < input.length) {
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = input[idx];
      const s1 = idx + 1 < input.length ? input[idx + 1] : s0;
      const sample = s0 + (s1 - s0) * frac;
      this.relaySampleQueue.push(encodeMuLawSample(sample));
      pos += ratio;
    }
    this.relayResamplePos = pos - input.length;

    while (this.relaySampleQueue.length >= RELAY_FRAME_SAMPLES) {
      const chunk = new Uint8Array(this.relaySampleQueue.splice(0, RELAY_FRAME_SAMPLES));
      const b64 = bytesToBase64(chunk);
      const seq = this.relaySeqCounter++;
      for (const targetId of targets) {
        this.session.sendVoicePacket({
          v: 1,
          t: 'voice_audio',
          peerId: this.localPeerId,
          sr: RELAY_TARGET_SAMPLE_RATE,
          seq,
          ulaw: b64,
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
      const raw = base64ToBytes(pkt.ulaw);
      if (raw.length === 0) return;
      const buf = ctx.createBuffer(1, raw.length, pkt.sr);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < raw.length; i++) {
        ch[i] = decodeMuLawSample(raw[i]);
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

      const minStart = ctx.currentTime + 0.04;
      const prevNext = slot ? slot.nextRelayPlayTime : def.nextRelayPlayTime;
      const startAt = prevNext > ctx.currentTime && prevNext < ctx.currentTime + 0.45 ? prevNext : minStart;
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

    // Play remote WebRTC audio directly via DOM <audio> so Safari iOS, Android Chrome & Desktop AEC always work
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

    // Optional read-only analyser for visual speaking badge (never connected to ctx.destination)
    const ctx = this.getAudioContext?.() ?? null;
    if (ctx && typeof ctx.createMediaStreamSource === 'function' && typeof ctx.createAnalyser === 'function') {
      try {
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        slot.sourceNode = src;
        slot.analyserNode = analyser;
        slot.analyserBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      } catch {
        // Ignore on platforms restricting WebAudio MediaStreamSource
      }
    }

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
      slot.sourceNode?.disconnect();
      slot.analyserNode?.disconnect();
      slot.relayGainNode?.disconnect();
    } catch {
      // ignore
    }
    slot.sourceNode = null;
    slot.analyserNode = null;
    slot.relayGainNode = null;
    slot.analyserBuf = null;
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
      // If a polite/impolite connection stalled without negotiating within 2s, proactively nudge an offer once
      if (!slot.connected && !slot.retriedOffer && now - slot.createdAtMs > 2000 && slot.pc?.signalingState === 'stable') {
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

      let rmsSpeaking = false;
      if (slot.analyserNode && slot.analyserBuf) {
        const rms = this.computeRmsFromTimeDomain(slot.analyserNode, slot.analyserBuf);
        rmsSpeaking = rms > 0.018;
      }
      const relaySpeaking = now < slot.lastRelaySpeakingUntil;
      const nextSpeaking = !slot.muted && (slot.remoteReportedSpeaking || rmsSpeaking || relaySpeaking);
      if (nextSpeaking !== slot.speaking) {
        slot.speaking = nextSpeaking;
        changed = true;
      }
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
