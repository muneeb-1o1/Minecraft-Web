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
  pannerNode: PannerNode | null;
  gainNode: GainNode | null;
  analyserNode: AnalyserNode | null;
  analyserBuf: Uint8Array<ArrayBuffer> | null;
  micActive: boolean;
  deafened: boolean;
  speaking: boolean;
  muted: boolean;
  volume: number;
  connected: boolean;
  spatialAtten: number;
}

interface DeferredPeerState {
  micActive: boolean;
  deafened: boolean;
  speaking: boolean;
  muted: boolean;
  volume: number;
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
  private lastSpokeAtMs: number = 0;

  private slots: Map<string, RemoteVoiceSlot> = new Map();
  private deferredStates: Map<string, DeferredPeerState> = new Map();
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
    if (this.micActive) {
      this.disableMic();
      return false;
    }
    return this.enableMic();
  }

  public async enableMic(): Promise<boolean> {
    if (this.closed) return false;
    if (this.micActive && this.localAudioTrack && this.localAudioTrack.readyState === 'live') {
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
    if (this.localAudioTrack) {
      this.localAudioTrack.enabled = false;
    }
    this.broadcastLocalState(true);
    this.onStateChanged?.();
  }

  public setDeafened(deafened: boolean) {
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
    if (this.channelMode === mode) return;
    this.channelMode = mode;
    for (const slot of this.slots.values()) {
      if (mode === 'squad') {
        slot.spatialAtten = 1.0;
        if (slot.pannerNode && slot.sourceNode && slot.gainNode) {
          this.rewireAudioGraph(slot);
        }
      } else {
        this.rewireAudioGraph(slot);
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
          slot.speaking !== pkt.speaking;
        slot.micActive = pkt.micActive;
        slot.deafened = pkt.deafened;
        slot.speaking = pkt.speaking;
        if (changed) {
          this.onStateChanged?.();
        }
      } else {
        this.onStateChanged?.();
      }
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
    forward: { x: number; y: number; z: number },
    localDim: WorkerDimension,
    remotePoses: Map<string, { x: number; y: number; z: number; dim: WorkerDimension }>
  ) {
    if (this.closed || this.slots.size === 0) return;

    const ctx = this.getAudioContext?.() ?? null;
    if (ctx && this.channelMode === 'proximity') {
      const listener = ctx.listener;
      if (listener) {
        const t = ctx.currentTime;
        if (listener.positionX) {
          listener.positionX.setValueAtTime(listenerPos.x, t);
          listener.positionY.setValueAtTime(listenerPos.y + 1.6, t);
          listener.positionZ.setValueAtTime(listenerPos.z, t);
          listener.forwardX.setValueAtTime(forward.x, t);
          listener.forwardY.setValueAtTime(forward.y, t);
          listener.forwardZ.setValueAtTime(forward.z, t);
          listener.upX.setValueAtTime(0, t);
          listener.upY.setValueAtTime(1, t);
          listener.upZ.setValueAtTime(0, t);
        } else if (typeof (listener as any).setPosition === 'function') {
          (listener as any).setPosition(listenerPos.x, listenerPos.y + 1.6, listenerPos.z);
          (listener as any).setOrientation(forward.x, forward.y, forward.z, 0, 1, 0);
        }
      }
    }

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

      if (slot.pannerNode && ctx) {
        const t = ctx.currentTime;
        if (slot.pannerNode.positionX) {
          slot.pannerNode.positionX.setValueAtTime(pose.x, t);
          slot.pannerNode.positionY.setValueAtTime(pose.y + 1.6, t);
          slot.pannerNode.positionZ.setValueAtTime(pose.z, t);
        } else if (typeof (slot.pannerNode as any).setPosition === 'function') {
          (slot.pannerNode as any).setPosition(pose.x, pose.y + 1.6, pose.z);
        }
      }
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

    for (const peerId of Array.from(this.slots.keys())) {
      this.removePeer(peerId);
    }
    this.slots.clear();
    this.deferredStates.clear();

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
    this.localAudioTrack = null;
    this.micActive = false;
    this.deafened = false;
    this.localSpeaking = false;
    this.micError = null;
    this.session = null;
    this.lastBroadcastStateSig = '';
  }

  private getOrCreateDeferred(peerId: string): DeferredPeerState {
    let entry = this.deferredStates.get(peerId);
    if (!entry) {
      entry = {
        micActive: false,
        deafened: false,
        speaking: false,
        muted: false,
        volume: 1.0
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
      pannerNode: null,
      gainNode: null,
      analyserNode: null,
      analyserBuf: null,
      micActive: deferred.micActive,
      deafened: deferred.deafened,
      speaking: deferred.speaking,
      muted: deferred.muted,
      volume: deferred.volume,
      connected: false,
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

    pc.onnegotiationneeded = async () => {
      if (this.closed || !this.session?.isActive) return;
      try {
        slot.makingOffer = true;
        await pc.setLocalDescription();
        if (pc.localDescription?.sdp && pc.localDescription.type) {
          this.session.sendVoicePacket({
            v: 1,
            t: 'voice_offer',
            peerId: this.localPeerId,
            sdp: {
              type: pc.localDescription.type,
              sdp: pc.localDescription.sdp
            },
            _to: remotePeerId
          });
        }
      } catch {
        // ignore negotiation abort during close/teardown
      } finally {
        slot.makingOffer = false;
      }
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
      this.attachRemoteStream(slot, stream);
    };

    // Prepare bidirectional transceiver so mic-less listeners still receive peer audio immediately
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

  private async attachLocalTrackToSlot(slot: RemoteVoiceSlot) {
    if (!this.localAudioTrack || !this.localStream) return;
    try {
      const transceivers = slot.pc.getTransceivers?.() ?? [];
      const audioTx = transceivers.find((t) => t.sender === slot.audioSender || t.receiver?.track?.kind === 'audio');
      if (audioTx) {
        await audioTx.sender.replaceTrack(this.localAudioTrack);
        audioTx.direction = 'sendrecv';
        slot.audioSender = audioTx.sender;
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
        await pc.setLocalDescription();
        if (pc.localDescription?.sdp && this.session?.isActive) {
          this.session.sendVoicePacket({
            v: 1,
            t: 'voice_answer',
            peerId: this.localPeerId,
            sdp: {
              type: 'answer',
              sdp: pc.localDescription.sdp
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
      if (!slot.ignoreOffer) {
        // ignore late candidate
      }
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
      // ignore if AudioContext suspended
    }
  }

  private attachRemoteStream(slot: RemoteVoiceSlot, stream: MediaStream) {
    this.teardownSlotAudio(slot);
    slot.stream = stream;

    // Chromium requires attaching remote WebRTC MediaStream to an <audio> element to keep pulling decoded frames
    if (typeof document !== 'undefined') {
      try {
        const audioEl = document.createElement('audio');
        audioEl.autoplay = true;
        (audioEl as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
        audioEl.srcObject = stream;
        slot.audioEl = audioEl;
      } catch {
        slot.audioEl = null;
      }
    }

    const ctx = this.getAudioContext?.() ?? null;
    if (ctx && typeof ctx.createMediaStreamSource === 'function') {
      try {
        if (slot.audioEl) {
          slot.audioEl.muted = true; // Web Audio graph handles gain & 3D spatial output
        }
        const src = ctx.createMediaStreamSource(stream);
        const gain = ctx.createGain();
        const panner = typeof ctx.createPanner === 'function' ? ctx.createPanner() : null;
        if (panner) {
          panner.panningModel = 'HRTF';
          panner.distanceModel = 'linear';
          panner.refDistance = 4;
          panner.maxDistance = 36;
          panner.rolloffFactor = 1;
        }
        const analyser = typeof ctx.createAnalyser === 'function' ? ctx.createAnalyser() : null;
        if (analyser) {
          analyser.fftSize = 256;
          slot.analyserBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
        }

        slot.sourceNode = src;
        slot.gainNode = gain;
        slot.pannerNode = panner;
        slot.analyserNode = analyser;

        this.rewireAudioGraph(slot);
      } catch {
        // Fallback cleanly to plain HTMLAudioElement playback
        if (slot.audioEl) {
          slot.audioEl.muted = false;
        }
      }
    }

    if (slot.audioEl) {
      void slot.audioEl.play?.().catch(() => {});
    }
    this.applySlotOutputGain(slot);
  }

  private rewireAudioGraph(slot: RemoteVoiceSlot) {
    const ctx = this.getAudioContext?.() ?? null;
    if (!ctx || !slot.sourceNode || !slot.gainNode) return;
    try {
      slot.sourceNode.disconnect();
      slot.analyserNode?.disconnect();
      slot.pannerNode?.disconnect();
      slot.gainNode.disconnect();

      let tail: AudioNode = slot.sourceNode;
      if (slot.analyserNode) {
        tail.connect(slot.analyserNode);
        tail = slot.analyserNode;
      }
      if (this.channelMode === 'proximity' && slot.pannerNode) {
        tail.connect(slot.pannerNode);
        tail = slot.pannerNode;
      }
      tail.connect(slot.gainNode);
      slot.gainNode.connect(ctx.destination);
    } catch {
      // ignore graph rewire issues on teardown
    }
  }

  private applySlotOutputGain(slot: RemoteVoiceSlot) {
    const effective =
      this.deafened || slot.muted
        ? 0
        : Math.max(0, Math.min(2, slot.volume * (this.channelMode === 'proximity' ? slot.spatialAtten : 1.0)));

    if (slot.gainNode) {
      const ctx = this.getAudioContext?.() ?? null;
      if (ctx) {
        slot.gainNode.gain.setValueAtTime(effective, ctx.currentTime);
      } else {
        slot.gainNode.gain.value = effective;
      }
    }
    if (slot.audioEl && !slot.sourceNode) {
      slot.audioEl.muted = effective <= 0.001;
      slot.audioEl.volume = Math.max(0, Math.min(1, effective));
    }
  }

  private teardownSlotAudio(slot: RemoteVoiceSlot) {
    try {
      slot.sourceNode?.disconnect();
      slot.analyserNode?.disconnect();
      slot.pannerNode?.disconnect();
      slot.gainNode?.disconnect();
    } catch {
      // ignore
    }
    slot.sourceNode = null;
    slot.analyserNode = null;
    slot.pannerNode = null;
    slot.gainNode = null;
    slot.analyserBuf = null;
    if (slot.audioEl) {
      try {
        slot.audioEl.pause?.();
        slot.audioEl.srcObject = null;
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
      if (rms > 0.024) {
        this.lastSpokeAtMs = now;
      }
      const nextSpeaking = rms > 0.024 || now - this.lastSpokeAtMs < 240;
      if (nextSpeaking !== this.localSpeaking) {
        this.localSpeaking = nextSpeaking;
        changed = true;
      }
    } else if (this.localSpeaking) {
      this.localSpeaking = false;
      changed = true;
    }

    for (const slot of this.slots.values()) {
      if (slot.analyserNode && slot.analyserBuf) {
        const rms = this.computeRmsFromTimeDomain(slot.analyserNode, slot.analyserBuf);
        const active = !slot.muted && slot.micActive && rms > 0.018;
        if (active !== slot.speaking) {
          slot.speaking = active;
          changed = true;
        }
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
