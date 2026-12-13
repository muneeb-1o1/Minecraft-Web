import { NetPacket, normalizeRoomCode, parseNetPacket } from './Protocol';

export const DEFAULT_INTERNET_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt'
] as const;

export const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:global.stun.twilio.com:3478' }
];

const MQTT_CHUNK_LIMIT = 18000;
const MAX_RTC_BUFFERED = 256 * 1024;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function encodeVarInt(value: number): number[] {
  const bytes: number[] = [];
  let x = value;
  do {
    let encoded = x & 0x7f;
    x >>>= 7;
    if (x > 0) encoded |= 0x80;
    bytes.push(encoded);
  } while (x > 0);
  return bytes;
}

function encodeMqttString(str: string): Uint8Array {
  const bytes = textEncoder.encode(str);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export function encodeMqttConnect(
  clientId: string,
  keepAliveSec: number = 25,
  will?: { topic: string; payload: Uint8Array }
): Uint8Array {
  const protoName = encodeMqttString('MQTT');
  const flags = will ? 0x06 : 0x02; // CleanSession (0x02) + optional WillFlag (0x04)
  const varHeader = new Uint8Array(protoName.length + 4);
  varHeader.set(protoName, 0);
  varHeader[protoName.length] = 0x04; // MQTT 3.1.1
  varHeader[protoName.length + 1] = flags;
  varHeader[protoName.length + 2] = (keepAliveSec >> 8) & 0xff;
  varHeader[protoName.length + 3] = keepAliveSec & 0xff;

  const payloadParts: Uint8Array[] = [encodeMqttString(clientId)];
  if (will) {
    payloadParts.push(encodeMqttString(will.topic));
    const lenBuf = new Uint8Array(2 + will.payload.length);
    lenBuf[0] = (will.payload.length >> 8) & 0xff;
    lenBuf[1] = will.payload.length & 0xff;
    lenBuf.set(will.payload, 2);
    payloadParts.push(lenBuf);
  }

  const body = concatBytes([varHeader, ...payloadParts]);
  const remLen = encodeVarInt(body.length);
  const header = new Uint8Array(1 + remLen.length);
  header[0] = 0x10;
  header.set(remLen, 1);
  return concatBytes([header, body]);
}

export function encodeMqttSubscribe(packetId: number, topics: string[]): Uint8Array {
  const idBytes = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
  const topicParts: Uint8Array[] = [];
  for (const topic of topics) {
    const t = encodeMqttString(topic);
    const qos = new Uint8Array([0x00]);
    topicParts.push(t, qos);
  }
  const body = concatBytes([idBytes, ...topicParts]);
  const remLen = encodeVarInt(body.length);
  const header = new Uint8Array(1 + remLen.length);
  header[0] = 0x82;
  header.set(remLen, 1);
  return concatBytes([header, body]);
}

export function encodeMqttPublish(topic: string, payload: Uint8Array): Uint8Array {
  const topicBytes = encodeMqttString(topic);
  const body = concatBytes([topicBytes, payload]);
  const remLen = encodeVarInt(body.length);
  const header = new Uint8Array(1 + remLen.length);
  header[0] = 0x30; // PUBLISH QoS 0, retain 0
  header.set(remLen, 1);
  return concatBytes([header, body]);
}

export function encodeMqttPingreq(): Uint8Array {
  return new Uint8Array([0xc0, 0x00]);
}

export function encodeMqttDisconnect(): Uint8Array {
  return new Uint8Array([0xe0, 0x00]);
}

export type MqttParsedPacket =
  | { type: 'connack'; returnCode: number }
  | { type: 'suback'; packetId: number }
  | { type: 'pingresp' }
  | { type: 'publish'; topic: string; payload: Uint8Array }
  | { type: 'other'; packetType: number };

export function parseMqttPackets(buf: Uint8Array): { packets: MqttParsedPacket[]; consumed: number } {
  const packets: MqttParsedPacket[] = [];
  let offset = 0;

  while (offset + 2 <= buf.length) {
    const firstByte = buf[offset];
    const packetType = (firstByte >> 4) & 0x0f;
    const qos = (firstByte >> 1) & 0x03;

    let multiplier = 1;
    let remLen = 0;
    let lenBytes = 0;
    let completeHeader = false;

    for (let i = 1; i <= 4; i++) {
      if (offset + i >= buf.length) break;
      const b = buf[offset + i];
      remLen += (b & 0x7f) * multiplier;
      lenBytes++;
      if ((b & 0x80) === 0) {
        completeHeader = true;
        break;
      }
      multiplier *= 128;
    }

    if (!completeHeader) break;
    const packetStart = offset + 1 + lenBytes;
    const packetEnd = packetStart + remLen;
    if (packetEnd > buf.length) break;

    if (packetType === 2 && remLen >= 2) {
      packets.push({ type: 'connack', returnCode: buf[packetStart + 1] });
    } else if (packetType === 9 && remLen >= 2) {
      const packetId = (buf[packetStart] << 8) | buf[packetStart + 1];
      packets.push({ type: 'suback', packetId });
    } else if (packetType === 13) {
      packets.push({ type: 'pingresp' });
    } else if (packetType === 3 && remLen >= 2) {
      const topicLen = (buf[packetStart] << 8) | buf[packetStart + 1];
      const topicStart = packetStart + 2;
      const topicEnd = topicStart + topicLen;
      if (topicEnd <= packetEnd) {
        const topic = textDecoder.decode(buf.subarray(topicStart, topicEnd));
        const payloadStart = topicEnd + (qos > 0 ? 2 : 0);
        if (payloadStart <= packetEnd) {
          packets.push({
            type: 'publish',
            topic,
            payload: buf.slice(payloadStart, packetEnd)
          });
        }
      }
    } else {
      packets.push({ type: 'other', packetType });
    }

    offset = packetEnd;
  }

  return { packets, consumed: offset };
}

export interface InternetTransportCallbacks {
  onPacket: (packet: NetPacket) => void;
  onStatus: (status: 'connecting' | 'connected' | 'reconnecting' | 'closed' | 'error', detail?: string) => void;
  onActiveKindChange?: (kind: 'internet' | 'webrtc') => void;
}

interface WireEnvelope {
  _from: string;
  _sys?: 'host_here' | 'peer_join' | 'leave' | 'rtc_offer' | 'rtc_answer' | 'rtc_ice';
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  pkt?: NetPacket;
  _cid?: string;
  _i?: number;
  _n?: number;
  _d?: string;
}

interface RtcPeerSlot {
  peerId: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  pendingIce: RTCIceCandidateInit[];
  remoteDescSet: boolean;
}

export class InternetRoomSession {
  private roomCode: string = '';
  private peerId: string = '';
  private isHost: boolean = false;
  private brokers: readonly string[];
  private brokerIndex: number = 0;
  private ws: WebSocket | null = null;
  private rxBuffer: Uint8Array = new Uint8Array(0);
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private brokerProbeTimer: ReturnType<typeof setTimeout> | null = null;
  private closed: boolean = false;
  private connectedOnce: boolean = false;
  private seenHostTraffic: boolean = false;
  private knownPeers: Set<string> = new Set();
  private rtcPeers: Map<string, RtcPeerSlot> = new Map();
  private chunkBuffers: Map<string, { total: number; parts: string[]; ts: number }> = new Map();
  private chunkSeq: number = 1;
  private callbacks: InternetTransportCallbacks;

  constructor(callbacks: InternetTransportCallbacks, brokers?: readonly string[]) {
    this.callbacks = callbacks;
    this.brokers = brokers && brokers.length > 0 ? brokers : DEFAULT_INTERNET_BROKERS;
  }

  private topicBroadcast(): string {
    return `mcweb/v1/r/${this.roomCode}/b`;
  }

  private topicPeer(targetId: string): string {
    return `mcweb/v1/r/${this.roomCode}/p/${targetId}`;
  }

  public async connect(roomCode: string, peerId: string, opts?: { isHost?: boolean; timeoutMs?: number }): Promise<void> {
    if (typeof WebSocket === 'undefined') {
      throw new Error('WebSocket unavailable');
    }
    this.roomCode = normalizeRoomCode(roomCode) || roomCode;
    this.peerId = peerId;
    this.isHost = Boolean(opts?.isHost);
    this.closed = false;
    this.connectedOnce = false;
    this.seenHostTraffic = this.isHost;
    this.knownPeers.clear();

    const perBrokerTimeout = opts?.timeoutMs ? Math.min(4000, opts.timeoutMs) : 3200;
    let lastErr: Error = new Error('Could not reach internet co-op relay');

    for (let idx = 0; idx < this.brokers.length; idx++) {
      if (this.closed) throw new Error('Connection closed');
      try {
        await this.connectToBroker(idx, perBrokerTimeout);
        this.connectedOnce = true;
        this.scheduleGuestBrokerFailoverIfSilent();
        return;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
        this.teardownSocketOnly();
      }
    }

    this.callbacks.onStatus('error', lastErr.message);
    throw lastErr;
  }

  private scheduleGuestBrokerFailoverIfSilent() {
    if (this.isHost || this.seenHostTraffic || this.closed) return;
    if (this.brokerIndex + 1 >= this.brokers.length) return;
    if (this.brokerProbeTimer !== null) clearTimeout(this.brokerProbeTimer);
    this.brokerProbeTimer = setTimeout(() => {
      this.brokerProbeTimer = null;
      if (this.closed || this.seenHostTraffic || this.isHost) return;
      const nextIdx = this.brokerIndex + 1;
      if (nextIdx >= this.brokers.length) return;
      this.teardownSocketOnly();
      void this.connectToBroker(nextIdx, 3000)
        .then(() => {
          this.scheduleGuestBrokerFailoverIfSilent();
        })
        .catch(() => {
          // Keep trying remaining brokers if any
          if (!this.closed && nextIdx + 1 < this.brokers.length) {
            this.brokerIndex = nextIdx;
            this.scheduleGuestBrokerFailoverIfSilent();
          }
        });
    }, 3400);
  }

  private connectToBroker(brokerIdx: number, timeoutMs: number): Promise<void> {
    this.brokerIndex = brokerIdx;
    const brokerUrl = this.brokers[brokerIdx];
    this.callbacks.onStatus('connecting', brokerUrl);
    this.rxBuffer = new Uint8Array(0);

    return new Promise((resolve, reject) => {
      let settled = false;
      let ws: WebSocket;
      try {
        ws = new WebSocket(brokerUrl, 'mqtt');
      } catch (err) {
        reject(err instanceof Error ? err : new Error('WebSocket open failed'));
        return;
      }
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };

      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // ignore
        }
        fail(new Error(`Broker timeout (${brokerUrl})`));
      }, timeoutMs);

      ws.onopen = () => {
        if (this.closed) {
          ws.close();
          return;
        }
        const safeClientId = `mc_${this.peerId.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 18)}`;
        const willPayload = textEncoder.encode(JSON.stringify({ _from: this.peerId, _sys: 'leave' }));
        ws.send(
          encodeMqttConnect(safeClientId, 25, {
            topic: this.topicBroadcast(),
            payload: willPayload
          })
        );
      };

      ws.onmessage = (ev: MessageEvent) => {
        let chunk: Uint8Array;
        if (ev.data instanceof ArrayBuffer) {
          chunk = new Uint8Array(ev.data);
        } else if (ev.data instanceof Uint8Array) {
          chunk = ev.data;
        } else {
          return;
        }
        this.rxBuffer = this.rxBuffer.length > 0 ? concatBytes([this.rxBuffer, chunk]) : chunk;
        const { packets, consumed } = parseMqttPackets(this.rxBuffer);
        if (consumed > 0) {
          this.rxBuffer = this.rxBuffer.subarray(consumed);
        }

        for (const pkt of packets) {
          if (pkt.type === 'connack') {
            if (pkt.returnCode !== 0) {
              fail(new Error(`MQTT CONNACK rejected (${pkt.returnCode})`));
              return;
            }
            ws.send(encodeMqttSubscribe(1, [this.topicBroadcast(), this.topicPeer(this.peerId)]));
          } else if (pkt.type === 'suback') {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              this.startKeepAlive();
              this.callbacks.onStatus('connected', 'Internet P2P');
              this.callbacks.onActiveKindChange?.(this.hasAnyOpenRtc() ? 'webrtc' : 'internet');
              if (this.isHost) {
                this.publishEnvelope(this.topicBroadcast(), { _from: this.peerId, _sys: 'host_here' });
              } else {
                this.publishEnvelope(this.topicBroadcast(), { _from: this.peerId, _sys: 'peer_join' });
              }
              resolve();
            }
          } else if (pkt.type === 'publish') {
            this.handleMqttPayload(pkt.payload);
          }
        }
      };

      ws.onerror = () => {
        fail(new Error(`Broker error (${brokerUrl})`));
      };

      ws.onclose = () => {
        clearTimeout(timer);
        if (!settled) {
          fail(new Error(`Broker closed (${brokerUrl})`));
          return;
        }
        if (!this.closed && this.connectedOnce) {
          this.stopKeepAlive();
          // Reconnect silently in background
          this.callbacks.onStatus('reconnecting', 'Reconnecting Internet Relay...');
          setTimeout(() => {
            if (!this.closed) {
              void this.connectToBroker(this.brokerIndex, 3500).catch(() => {
                if (!this.closed) {
                  this.callbacks.onStatus('error', 'Lost internet room connection');
                }
              });
            }
          }, 1000);
        }
      };
    });
  }

  private startKeepAlive() {
    this.stopKeepAlive();
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(encodeMqttPingreq());
      }
    }, 18000);
  }

  private stopKeepAlive() {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private hasAnyOpenRtc(): boolean {
    for (const slot of this.rtcPeers.values()) {
      if (slot.dc && slot.dc.readyState === 'open') return true;
    }
    return false;
  }

  private publishEnvelope(topic: string, env: WireEnvelope) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const raw = JSON.stringify(env);
    if (raw.length <= MQTT_CHUNK_LIMIT) {
      this.ws.send(encodeMqttPublish(topic, textEncoder.encode(raw)));
      return;
    }
    const cid = `${this.peerId.slice(-6)}_${this.chunkSeq++}`;
    const total = Math.ceil(raw.length / MQTT_CHUNK_LIMIT);
    for (let i = 0; i < total; i++) {
      const slice = raw.slice(i * MQTT_CHUNK_LIMIT, (i + 1) * MQTT_CHUNK_LIMIT);
      const frag: WireEnvelope = {
        _from: this.peerId,
        _cid: cid,
        _i: i,
        _n: total,
        _d: slice
      };
      this.ws.send(encodeMqttPublish(topic, textEncoder.encode(JSON.stringify(frag))));
    }
  }

  private handleMqttPayload(bytes: Uint8Array) {
    let env: WireEnvelope;
    try {
      env = JSON.parse(textDecoder.decode(bytes));
    } catch {
      return;
    }
    if (!env || typeof env !== 'object' || env._from === this.peerId) return;

    if (typeof env._cid === 'string' && typeof env._i === 'number' && typeof env._n === 'number' && typeof env._d === 'string') {
      const now = Date.now();
      let entry = this.chunkBuffers.get(env._cid);
      if (!entry) {
        entry = { total: env._n, parts: new Array(env._n).fill(''), ts: now };
        this.chunkBuffers.set(env._cid, entry);
      }
      if (env._i >= 0 && env._i < entry.total) {
        entry.parts[env._i] = env._d;
      }
      if (entry.parts.every((p) => p.length > 0)) {
        this.chunkBuffers.delete(env._cid);
        try {
          const full = JSON.parse(entry.parts.join('')) as WireEnvelope;
          this.handleDecodedEnvelope(full);
        } catch {
          // ignore corrupt reassembly
        }
      }
      if (this.chunkBuffers.size > 16) {
        for (const [k, v] of this.chunkBuffers.entries()) {
          if (now - v.ts > 15000) this.chunkBuffers.delete(k);
        }
      }
      return;
    }

    this.handleDecodedEnvelope(env);
  }

  private handleDecodedEnvelope(env: WireEnvelope) {
    if (!env || env._from === this.peerId) return;
    const from = String(env._from || '').slice(0, 48);
    if (!from) return;

    this.knownPeers.add(from);

    if (env._sys === 'host_here') {
      this.seenHostTraffic = true;
      if (!this.isHost) {
        void this.ensureRtcOfferTo(from);
      }
      return;
    }

    if (env._sys === 'peer_join') {
      if (this.isHost) {
        this.publishEnvelope(this.topicPeer(from), { _from: this.peerId, _sys: 'host_here' });
      }
      return;
    }

    if (env._sys === 'leave') {
      this.knownPeers.delete(from);
      this.closeRtcPeer(from);
      this.callbacks.onPacket({
        v: 1,
        t: '_relay_peer_left',
        peerId: from,
        newHostId: null
      });
      return;
    }

    if (env._sys === 'rtc_offer' && env.sdp) {
      void this.handleRtcOffer(from, env.sdp);
      return;
    }
    if (env._sys === 'rtc_answer' && env.sdp) {
      void this.handleRtcAnswer(from, env.sdp);
      return;
    }
    if (env._sys === 'rtc_ice' && env.candidate) {
      void this.handleRtcIce(from, env.candidate);
      return;
    }

    if (env.pkt) {
      const parsed = parseNetPacket(env.pkt);
      if (!parsed) return;
      if (parsed.t === 'welcome' || parsed.t === 'world_snapshot') {
        this.seenHostTraffic = true;
      }
      if (parsed.t === 'hello' && this.isHost && !this.rtcPeers.has(from)) {
        // Let guest know host is present so guest starts WebRTC offer
        this.publishEnvelope(this.topicPeer(from), { _from: this.peerId, _sys: 'host_here' });
      }
      this.callbacks.onPacket(parsed);
    }
  }

  private createRtcSlot(remotePeerId: string): RtcPeerSlot | null {
    if (typeof RTCPeerConnection === 'undefined') return null;
    const existing = this.rtcPeers.get(remotePeerId);
    if (existing) return existing;

    const pc = new RTCPeerConnection({ iceServers: DEFAULT_ICE_SERVERS });
    const slot: RtcPeerSlot = {
      peerId: remotePeerId,
      pc,
      dc: null,
      pendingIce: [],
      remoteDescSet: false
    };
    this.rtcPeers.set(remotePeerId, slot);

    pc.onicecandidate = (ev) => {
      if (ev.candidate && !this.closed) {
        this.publishEnvelope(this.topicPeer(remotePeerId), {
          _from: this.peerId,
          _sys: 'rtc_ice',
          candidate: ev.candidate.toJSON()
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.closeRtcPeer(remotePeerId);
        this.callbacks.onActiveKindChange?.(this.hasAnyOpenRtc() ? 'webrtc' : 'internet');
      }
    };

    pc.ondatachannel = (ev) => {
      this.attachDataChannel(slot, ev.channel);
    };

    return slot;
  }

  private attachDataChannel(slot: RtcPeerSlot, dc: RTCDataChannel) {
    slot.dc = dc;
    dc.onopen = () => {
      this.callbacks.onActiveKindChange?.('webrtc');
      this.callbacks.onStatus('connected', 'Online P2P (WebRTC)');
    };
    dc.onclose = () => {
      if (slot.dc === dc) slot.dc = null;
      this.callbacks.onActiveKindChange?.(this.hasAnyOpenRtc() ? 'webrtc' : 'internet');
    };
    dc.onerror = () => {
      if (slot.dc === dc) slot.dc = null;
    };
    dc.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      try {
        const msg = JSON.parse(ev.data) as { _from?: string; pkt?: unknown };
        if (msg._from === this.peerId || !msg.pkt) return;
        const parsed = parseNetPacket(msg.pkt);
        if (!parsed) return;
        if (parsed.t === 'welcome' || parsed.t === 'world_snapshot') {
          this.seenHostTraffic = true;
        }
        this.callbacks.onPacket(parsed);
      } catch {
        // ignore malformed DC frame
      }
    };
  }

  private async ensureRtcOfferTo(remotePeerId: string) {
    if (this.rtcPeers.has(remotePeerId) || typeof RTCPeerConnection === 'undefined') return;
    const slot = this.createRtcSlot(remotePeerId);
    if (!slot) return;
    try {
      const dc = slot.pc.createDataChannel('mcweb', { ordered: true });
      this.attachDataChannel(slot, dc);
      const offer = await slot.pc.createOffer();
      await slot.pc.setLocalDescription(offer);
      this.publishEnvelope(this.topicPeer(remotePeerId), {
        _from: this.peerId,
        _sys: 'rtc_offer',
        sdp: slot.pc.localDescription || offer
      });
    } catch {
      this.closeRtcPeer(remotePeerId);
    }
  }

  private async handleRtcOffer(remotePeerId: string, sdp: RTCSessionDescriptionInit) {
    const slot = this.createRtcSlot(remotePeerId);
    if (!slot) return;
    try {
      await slot.pc.setRemoteDescription(sdp);
      slot.remoteDescSet = true;
      for (const c of slot.pendingIce.splice(0)) {
        await slot.pc.addIceCandidate(c).catch(() => {});
      }
      const answer = await slot.pc.createAnswer();
      await slot.pc.setLocalDescription(answer);
      this.publishEnvelope(this.topicPeer(remotePeerId), {
        _from: this.peerId,
        _sys: 'rtc_answer',
        sdp: slot.pc.localDescription || answer
      });
    } catch {
      this.closeRtcPeer(remotePeerId);
    }
  }

  private async handleRtcAnswer(remotePeerId: string, sdp: RTCSessionDescriptionInit) {
    const slot = this.rtcPeers.get(remotePeerId);
    if (!slot) return;
    try {
      await slot.pc.setRemoteDescription(sdp);
      slot.remoteDescSet = true;
      for (const c of slot.pendingIce.splice(0)) {
        await slot.pc.addIceCandidate(c).catch(() => {});
      }
    } catch {
      this.closeRtcPeer(remotePeerId);
    }
  }

  private async handleRtcIce(remotePeerId: string, candidate: RTCIceCandidateInit) {
    const slot = this.rtcPeers.get(remotePeerId);
    if (!slot) return;
    if (!slot.remoteDescSet) {
      if (slot.pendingIce.length < 32) slot.pendingIce.push(candidate);
      return;
    }
    await slot.pc.addIceCandidate(candidate).catch(() => {});
  }

  private closeRtcPeer(peerId: string) {
    const slot = this.rtcPeers.get(peerId);
    if (!slot) return;
    this.rtcPeers.delete(peerId);
    try {
      slot.dc?.close();
    } catch {
      // ignore
    }
    try {
      slot.pc.close();
    } catch {
      // ignore
    }
  }

  public send(packet: NetPacket): void {
    if (this.closed) return;
    const target = (packet as { _to?: string })._to;

    if (target) {
      const slot = this.rtcPeers.get(target);
      if (slot?.dc && slot.dc.readyState === 'open') {
        if (packet.t === 'player_state' && slot.dc.bufferedAmount > MAX_RTC_BUFFERED) return;
        try {
          slot.dc.send(JSON.stringify({ _from: this.peerId, pkt: packet }));
          return;
        } catch {
          // fallback to MQTT below
        }
      }
      this.publishEnvelope(this.topicPeer(target), { _from: this.peerId, pkt: packet });
      return;
    }

    // Broadcast: deliver directly over open WebRTC DataChannels, and via MQTT to remaining/undiscovered peers
    let sentRtcCount = 0;
    const dcPayload = JSON.stringify({ _from: this.peerId, pkt: packet });
    for (const slot of this.rtcPeers.values()) {
      if (slot.dc && slot.dc.readyState === 'open') {
        if (packet.t === 'player_state' && slot.dc.bufferedAmount > MAX_RTC_BUFFERED) {
          sentRtcCount++;
          continue;
        }
        try {
          slot.dc.send(dcPayload);
          sentRtcCount++;
        } catch {
          // fallback via MQTT below
        }
      }
    }

    if (this.knownPeers.size === 0 || sentRtcCount < this.knownPeers.size) {
      // If some known peers lack open WebRTC, only target them when at least one peer has open WebRTC
      if (sentRtcCount > 0 && this.knownPeers.size > 0) {
        for (const pid of this.knownPeers) {
          const slot = this.rtcPeers.get(pid);
          if (!slot?.dc || slot.dc.readyState !== 'open') {
            this.publishEnvelope(this.topicPeer(pid), { _from: this.peerId, pkt: packet });
          }
        }
      } else {
        this.publishEnvelope(this.topicBroadcast(), { _from: this.peerId, pkt: packet });
      }
    }
  }

  private teardownSocketOnly() {
    this.stopKeepAlive();
    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(encodeMqttDisconnect());
        }
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.brokerProbeTimer !== null) {
      clearTimeout(this.brokerProbeTimer);
      this.brokerProbeTimer = null;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.roomCode) {
      this.publishEnvelope(this.topicBroadcast(), { _from: this.peerId, _sys: 'leave' });
    }
    for (const pid of Array.from(this.rtcPeers.keys())) {
      this.closeRtcPeer(pid);
    }
    this.knownPeers.clear();
    this.chunkBuffers.clear();
    this.teardownSocketOnly();
    this.callbacks.onStatus('closed');
  }
}
