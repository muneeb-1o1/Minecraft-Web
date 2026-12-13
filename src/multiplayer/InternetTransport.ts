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
  { urls: 'stun:stun3.l.google.com:19302' },
  { urls: 'stun:stun4.l.google.com:19302' },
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
  _mid?: string;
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

interface BrokerConn {
  brokerIndex: number;
  brokerUrl: string;
  ws: WebSocket | null;
  rxBuffer: Uint8Array;
  pingTimer: ReturnType<typeof setInterval> | null;
  pongWatchdogTimer: ReturnType<typeof setTimeout> | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  connectTimer: ReturnType<typeof setTimeout> | null;
  reconnectAttempt: number;
  ready: boolean;
}

export class InternetRoomSession {
  private roomCode: string = '';
  private peerId: string = '';
  private isHost: boolean = false;
  private brokers: readonly string[];
  private primaryBrokerIndex: number = 0;
  private conns: Map<number, BrokerConn> = new Map();
  private probeTimers: ReturnType<typeof setTimeout>[] = [];
  private closed: boolean = false;
  private connectedOnce: boolean = false;
  private seenHostTraffic: boolean = false;
  private knownPeers: Set<string> = new Set();
  private peerBrokerMap: Map<string, number> = new Map();
  private seenMsgIds: Set<string> = new Set();
  private seenMsgQueue: string[] = [];
  private msgSeq: number = 1;
  private pendingEnvelopes: Array<{ topic: string; env: WireEnvelope; ts: number }> = [];
  private rtcPeers: Map<string, RtcPeerSlot> = new Map();
  private chunkBuffers: Map<string, { total: number; parts: string[]; ts: number }> = new Map();
  private chunkSeq: number = 1;
  private networkRecoveryHandler: (() => void) | null = null;
  private visibilityRecoveryHandler: (() => void) | null = null;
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
    this.clearAllTimersAndSockets();
    this.roomCode = normalizeRoomCode(roomCode) || roomCode;
    this.peerId = peerId;
    this.isHost = Boolean(opts?.isHost);
    this.closed = false;
    this.connectedOnce = false;
    this.seenHostTraffic = this.isHost;
    this.knownPeers.clear();
    this.peerBrokerMap.clear();
    this.seenMsgIds.clear();
    this.seenMsgQueue.length = 0;
    this.pendingEnvelopes.length = 0;
    this.chunkBuffers.clear();

    const perBrokerTimeout = opts?.timeoutMs ? Math.min(4000, opts.timeoutMs) : 3200;
    let lastErr: Error = new Error('Could not reach internet co-op relay');

    for (let idx = 0; idx < this.brokers.length; idx++) {
      if (this.closed) throw new Error('Connection closed');
      try {
        await this.connectToBroker(idx, perBrokerTimeout);
        this.primaryBrokerIndex = idx;
        this.connectedOnce = true;
        this.attachBrowserNetworkListeners();
        if (this.isHost) {
          this.connectSecondaryHostBrokers(idx);
        } else {
          this.scheduleGuestStaggeredProbes(idx);
        }
        return;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
        this.closeBrokerConn(idx, false);
      }
    }

    this.callbacks.onStatus('error', lastErr.message);
    throw lastErr;
  }

  private attachBrowserNetworkListeners() {
    this.detachBrowserNetworkListeners();
    const triggerRecovery = () => {
      if (this.closed || !this.connectedOnce) return;
      for (const conn of Array.from(this.conns.values())) {
        if (this.closed) return;
        if (!conn.ws || conn.ws.readyState !== WebSocket.OPEN || !conn.ready) {
          if (conn.reconnectTimer !== null) {
            clearTimeout(conn.reconnectTimer);
            conn.reconnectTimer = null;
          }
          conn.reconnectAttempt = Math.min(conn.reconnectAttempt, 1);
          if (!this.hasAnyReadyBroker()) {
            this.callbacks.onStatus('reconnecting', 'Network changed, reconnecting...');
          }
          void this.connectToBroker(conn.brokerIndex, 3500).catch(() => {
            this.scheduleConnReconnect(conn);
          });
        } else {
          this.sendPingWithWatchdog(conn);
        }
      }
    };
    this.networkRecoveryHandler = triggerRecovery;
    this.visibilityRecoveryHandler = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        triggerRecovery();
      }
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', triggerRecovery);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', this.visibilityRecoveryHandler);
    }
    const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
    nav?.connection?.addEventListener?.('change', triggerRecovery);
  }

  private detachBrowserNetworkListeners() {
    if (this.networkRecoveryHandler) {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('online', this.networkRecoveryHandler);
      }
      const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
      nav?.connection?.removeEventListener?.('change', this.networkRecoveryHandler);
      this.networkRecoveryHandler = null;
    }
    if (this.visibilityRecoveryHandler && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this.visibilityRecoveryHandler);
      this.visibilityRecoveryHandler = null;
    }
  }

  private connectSecondaryHostBrokers(primaryIdx: number) {
    if (!this.isHost || this.closed || this.brokers.length <= 1) return;
    for (let offset = 1; offset < this.brokers.length; offset++) {
      const idx = (primaryIdx + offset) % this.brokers.length;
      if (idx === primaryIdx || this.conns.has(idx)) continue;
      void this.connectToBroker(idx, 3800).catch(() => {
        // Optional secondary broker bridge may be blocked on this network
      });
    }
  }

  private scheduleGuestStaggeredProbes(primaryIdx: number) {
    this.clearProbeTimers();
    if (this.isHost || this.seenHostTraffic || this.closed || this.brokers.length <= 1) return;
    const delaysMs = [1500, 3000];
    let step = 0;
    for (let offset = 1; offset < this.brokers.length && step < delaysMs.length; offset++) {
      const altIdx = (primaryIdx + offset) % this.brokers.length;
      if (altIdx === primaryIdx) continue;
      const delay = delaysMs[step++];
      const t = setTimeout(() => {
        if (this.closed || this.seenHostTraffic || this.isHost) return;
        if (this.conns.has(altIdx)) return;
        void this.connectToBroker(altIdx, 3000).catch(() => {
          this.closeBrokerConn(altIdx, false);
        });
      }, delay);
      this.probeTimers.push(t);
    }
  }

  private clearProbeTimers() {
    for (const t of this.probeTimers) {
      clearTimeout(t);
    }
    this.probeTimers.length = 0;
  }

  private adoptGuestBroker(sourceIdx: number) {
    if (this.isHost) return;
    this.primaryBrokerIndex = sourceIdx;
    for (const idx of Array.from(this.conns.keys())) {
      if (idx !== sourceIdx) {
        this.closeBrokerConn(idx, false);
      }
    }
  }

  private hasAnyReadyBroker(): boolean {
    for (const conn of this.conns.values()) {
      if (conn.ready && conn.ws && conn.ws.readyState === WebSocket.OPEN) return true;
    }
    return false;
  }

  private connectToBroker(brokerIdx: number, timeoutMs: number): Promise<void> {
    if (this.closed) return Promise.reject(new Error('Connection closed'));
    const brokerUrl = this.brokers[brokerIdx];
    if (!brokerUrl) return Promise.reject(new Error('Missing broker URL'));

    this.closeBrokerConn(brokerIdx, false);
    const conn: BrokerConn = {
      brokerIndex: brokerIdx,
      brokerUrl,
      ws: null,
      rxBuffer: new Uint8Array(0),
      pingTimer: null,
      pongWatchdogTimer: null,
      reconnectTimer: null,
      connectTimer: null,
      reconnectAttempt: 0,
      ready: false
    };
    this.conns.set(brokerIdx, conn);

    if (!this.hasAnyReadyBroker()) {
      this.callbacks.onStatus('connecting', brokerUrl);
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let ws: WebSocket;
      try {
        ws = new WebSocket(brokerUrl, 'mqtt');
      } catch (err) {
        this.conns.delete(brokerIdx);
        reject(err instanceof Error ? err : new Error('WebSocket open failed'));
        return;
      }
      ws.binaryType = 'arraybuffer';
      conn.ws = ws;

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        if (conn.connectTimer !== null) {
          clearTimeout(conn.connectTimer);
          conn.connectTimer = null;
        }
        reject(err);
      };

      const timer = setTimeout(() => {
        conn.connectTimer = null;
        try {
          ws.close();
        } catch {
          // ignore
        }
        fail(new Error(`Broker timeout (${brokerUrl})`));
      }, timeoutMs);
      conn.connectTimer = timer;

      ws.onopen = () => {
        if (this.closed || conn.ws !== ws) {
          ws.close();
          return;
        }
        const safePeer = this.peerId.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 14);
        const safeClientId = `mc_${safePeer}_${brokerIdx}`;
        const willPayload = textEncoder.encode(JSON.stringify({ _from: this.peerId, _sys: 'leave' }));
        ws.send(
          encodeMqttConnect(safeClientId, 15, {
            topic: this.topicBroadcast(),
            payload: willPayload
          })
        );
      };

      ws.onmessage = (ev: MessageEvent) => {
        if (conn.ws !== ws || this.closed) return;
        let chunk: Uint8Array;
        if (ev.data instanceof ArrayBuffer) {
          chunk = new Uint8Array(ev.data);
        } else if (ev.data instanceof Uint8Array) {
          chunk = ev.data;
        } else {
          return;
        }
        conn.rxBuffer = conn.rxBuffer.length > 0 ? concatBytes([conn.rxBuffer, chunk]) : chunk;
        const { packets, consumed } = parseMqttPackets(conn.rxBuffer);
        if (consumed > 0) {
          conn.rxBuffer = conn.rxBuffer.subarray(consumed);
        }

        if (packets.length > 0 && conn.pongWatchdogTimer !== null) {
          clearTimeout(conn.pongWatchdogTimer);
          conn.pongWatchdogTimer = null;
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
              if (conn.connectTimer !== null) {
                clearTimeout(conn.connectTimer);
                conn.connectTimer = null;
              }
              conn.ready = true;
              conn.reconnectAttempt = 0;
              this.startConnKeepAlive(conn);
              this.callbacks.onStatus('connected', 'Internet P2P');
              this.callbacks.onActiveKindChange?.(this.hasAnyOpenRtc() ? 'webrtc' : 'internet');
              this.flushPendingEnvelopes(conn);
              if (this.isHost) {
                this.publishEnvelopeToConn(conn, this.topicBroadcast(), { _from: this.peerId, _sys: 'host_here' });
              } else {
                this.publishEnvelopeToConn(conn, this.topicBroadcast(), { _from: this.peerId, _sys: 'peer_join' });
              }
              resolve();
            }
          } else if (pkt.type === 'publish') {
            this.handleMqttPayload(pkt.payload, brokerIdx);
          }
        }
      };

      ws.onerror = () => {
        fail(new Error(`Broker error (${brokerUrl})`));
      };

      ws.onclose = () => {
        if (conn.connectTimer === timer) {
          clearTimeout(timer);
          conn.connectTimer = null;
        } else {
          clearTimeout(timer);
        }
        if (conn.ws !== ws) return;
        this.stopConnKeepAlive(conn);
        conn.ready = false;
        conn.ws = null;
        if (!settled) {
          fail(new Error(`Broker closed (${brokerUrl})`));
          return;
        }
        if (!this.closed && this.connectedOnce) {
          if (!this.hasAnyReadyBroker()) {
            this.callbacks.onStatus('reconnecting', 'Reconnecting Internet Relay...');
          }
          this.scheduleConnReconnect(conn);
        }
      };
    });
  }

  private scheduleConnReconnect(conn: BrokerConn) {
    if (this.closed) return;
    if (conn.reconnectTimer !== null) {
      clearTimeout(conn.reconnectTimer);
      conn.reconnectTimer = null;
    }
    if (conn.reconnectAttempt >= 12) {
      if (!this.hasAnyReadyBroker()) {
        this.callbacks.onStatus('error', 'Lost internet room connection');
      }
      return;
    }
    const delayMs = Math.min(8000, Math.round(700 * Math.pow(1.45, conn.reconnectAttempt)));
    conn.reconnectAttempt++;
    const nextIdx =
      !this.isHost && this.brokers.length > 1
        ? (conn.brokerIndex + (conn.reconnectAttempt > 1 ? 1 : 0)) % this.brokers.length
        : conn.brokerIndex;

    conn.reconnectTimer = setTimeout(() => {
      conn.reconnectTimer = null;
      if (this.closed) return;
      const attemptCount = conn.reconnectAttempt;
      if (nextIdx !== conn.brokerIndex) {
        this.conns.delete(conn.brokerIndex);
      }
      void this.connectToBroker(nextIdx, 3800)
        .then(() => {
          const updated = this.conns.get(nextIdx);
          if (updated) updated.reconnectAttempt = 0;
        })
        .catch(() => {
          if (this.closed) return;
          const cur = this.conns.get(nextIdx) ?? conn;
          cur.reconnectAttempt = attemptCount;
          this.scheduleConnReconnect(cur);
        });
    }, delayMs);
  }

  private sendPingWithWatchdog(conn: BrokerConn) {
    if (this.closed || !conn.ws || conn.ws.readyState !== WebSocket.OPEN) return;
    if (conn.pongWatchdogTimer !== null) {
      clearTimeout(conn.pongWatchdogTimer);
      conn.pongWatchdogTimer = null;
    }
    try {
      conn.ws.send(encodeMqttPingreq());
      conn.pongWatchdogTimer = setTimeout(() => {
        conn.pongWatchdogTimer = null;
        if (this.closed || !conn.ws) return;
        const staleWs = conn.ws;
        conn.ready = false;
        conn.ws = null;
        this.stopConnKeepAlive(conn);
        try {
          staleWs.close();
        } catch {
          // ignore
        }
        if (!this.hasAnyReadyBroker()) {
          this.callbacks.onStatus('reconnecting', 'Reconnecting Internet Relay...');
        }
        this.scheduleConnReconnect(conn);
      }, 7000);
    } catch {
      // onclose or next tick handles recovery
    }
  }

  private startConnKeepAlive(conn: BrokerConn) {
    this.stopConnKeepAlive(conn);
    conn.pingTimer = setInterval(() => {
      this.sendPingWithWatchdog(conn);
    }, 12000);
  }

  private stopConnKeepAlive(conn: BrokerConn) {
    if (conn.pingTimer !== null) {
      clearInterval(conn.pingTimer);
      conn.pingTimer = null;
    }
    if (conn.pongWatchdogTimer !== null) {
      clearTimeout(conn.pongWatchdogTimer);
      conn.pongWatchdogTimer = null;
    }
  }

  private closeBrokerConn(brokerIdx: number, sendDisconnect: boolean) {
    const conn = this.conns.get(brokerIdx);
    if (!conn) return;
    this.conns.delete(brokerIdx);
    this.stopConnKeepAlive(conn);
    if (conn.connectTimer !== null) {
      clearTimeout(conn.connectTimer);
      conn.connectTimer = null;
    }
    if (conn.reconnectTimer !== null) {
      clearTimeout(conn.reconnectTimer);
      conn.reconnectTimer = null;
    }
    conn.ready = false;
    if (conn.ws) {
      const ws = conn.ws;
      conn.ws = null;
      try {
        if (sendDisconnect && ws.readyState === WebSocket.OPEN) {
          ws.send(encodeMqttDisconnect());
        }
        ws.close();
      } catch {
        // ignore
      }
    }
  }

  private flushPendingEnvelopes(conn: BrokerConn) {
    if (this.pendingEnvelopes.length === 0 || !conn.ready || !conn.ws || conn.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const now = Date.now();
    const queued = this.pendingEnvelopes.splice(0);
    for (const item of queued) {
      if (now - item.ts > 20000) continue;
      this.publishEnvelopeToConn(conn, item.topic, item.env, true);
    }
  }

  private hasAnyOpenRtc(): boolean {
    for (const slot of this.rtcPeers.values()) {
      if (slot.dc && slot.dc.readyState === 'open') return true;
    }
    return false;
  }

  private nextMessageId(): string {
    return `${this.peerId.slice(-6)}_${this.msgSeq++}`;
  }

  private recordSeenMessage(mid: string): boolean {
    if (this.seenMsgIds.has(mid)) return false;
    this.seenMsgIds.add(mid);
    this.seenMsgQueue.push(mid);
    while (this.seenMsgQueue.length > 512) {
      const oldest = this.seenMsgQueue.shift();
      if (oldest) this.seenMsgIds.delete(oldest);
    }
    return true;
  }

  private publishEnvelopeToConn(conn: BrokerConn, topic: string, env: WireEnvelope, skipAutoMid: boolean = false): boolean {
    if (!conn.ws || conn.ws.readyState !== WebSocket.OPEN) return false;
    const finalEnv: WireEnvelope =
      skipAutoMid || env._mid || env._cid
        ? env
        : { ...env, _mid: this.nextMessageId() };
    const raw = JSON.stringify(finalEnv);
    if (raw.length <= MQTT_CHUNK_LIMIT) {
      conn.ws.send(encodeMqttPublish(topic, textEncoder.encode(raw)));
      return true;
    }
    const cid = `${this.peerId.slice(-6)}_${this.chunkSeq++}`;
    const total = Math.ceil(raw.length / MQTT_CHUNK_LIMIT);
    for (let i = 0; i < total; i++) {
      const slice = raw.slice(i * MQTT_CHUNK_LIMIT, (i + 1) * MQTT_CHUNK_LIMIT);
      const frag: WireEnvelope = {
        _from: finalEnv._from,
        _cid: cid,
        _i: i,
        _n: total,
        _d: slice
      };
      conn.ws.send(encodeMqttPublish(topic, textEncoder.encode(JSON.stringify(frag))));
    }
    return true;
  }

  private publishEnvelope(topic: string, env: WireEnvelope, targetPeerId?: string) {
    if (this.closed) return;
    const stamped: WireEnvelope =
      env._mid || env._cid ? env : { ...env, _mid: this.nextMessageId() };

    let sent = false;
    if (targetPeerId && this.isHost) {
      const preferredIdx = this.peerBrokerMap.get(targetPeerId);
      if (preferredIdx !== undefined) {
        const preferredConn = this.conns.get(preferredIdx);
        if (preferredConn && preferredConn.ready && this.publishEnvelopeToConn(preferredConn, topic, stamped, true)) {
          return;
        }
      }
    }

    for (const conn of this.conns.values()) {
      if (!conn.ready) continue;
      if (this.publishEnvelopeToConn(conn, topic, stamped, true)) {
        sent = true;
        if (!this.isHost && this.seenHostTraffic) break;
      }
    }

    if (!sent && !this.closed && stamped.pkt && stamped.pkt.t !== 'player_state' && stamped.pkt.t !== 'voice_audio') {
      if (this.pendingEnvelopes.length < 64) {
        this.pendingEnvelopes.push({ topic, env: stamped, ts: Date.now() });
      }
    }
  }

  private handleMqttPayload(bytes: Uint8Array, sourceBrokerIdx: number) {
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
          this.handleDecodedEnvelope(full, sourceBrokerIdx);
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

    this.handleDecodedEnvelope(env, sourceBrokerIdx);
  }

  private handleDecodedEnvelope(env: WireEnvelope, sourceBrokerIdx: number) {
    if (!env || env._from === this.peerId) return;
    const from = String(env._from || '').slice(0, 48);
    if (!from) return;

    if (typeof env._mid === 'string' && !this.recordSeenMessage(env._mid)) {
      return;
    }

    this.knownPeers.add(from);
    this.peerBrokerMap.set(from, sourceBrokerIdx);

    if (env._sys === 'host_here') {
      this.seenHostTraffic = true;
      this.clearProbeTimers();
      if (!this.isHost) {
        this.adoptGuestBroker(sourceBrokerIdx);
        void this.ensureRtcOfferTo(from);
      }
      return;
    }

    if (env._sys === 'peer_join') {
      if (this.isHost) {
        const sourceConn = this.conns.get(sourceBrokerIdx);
        if (sourceConn && sourceConn.ready) {
          this.publishEnvelopeToConn(sourceConn, this.topicPeer(from), { _from: this.peerId, _sys: 'host_here' });
        } else {
          this.publishEnvelope(this.topicPeer(from), { _from: this.peerId, _sys: 'host_here' }, from);
        }
      }
      return;
    }

    if (env._sys === 'leave') {
      this.knownPeers.delete(from);
      this.peerBrokerMap.delete(from);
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
        this.clearProbeTimers();
        if (!this.isHost) {
          this.adoptGuestBroker(sourceBrokerIdx);
        }
      }
      if (parsed.t === 'hello' && this.isHost && !this.rtcPeers.has(from)) {
        // Respond directly on the broker this Guest used so cross-network discovery works immediately
        this.publishEnvelope(this.topicPeer(from), { _from: this.peerId, _sys: 'host_here' }, from);
      }
      // Host Bridges broadcast packets from Guests on one broker to Guests on other brokers
      const explicitTarget = (parsed as { _to?: string })._to;
      if (this.isHost && !explicitTarget && this.conns.size > 1) {
        const bridgedEnv: WireEnvelope = env._mid
          ? { _from: from, _mid: env._mid, pkt: parsed }
          : { _from: from, _mid: this.nextMessageId(), pkt: parsed };
        this.recordSeenMessage(bridgedEnv._mid!);
        for (const conn of this.conns.values()) {
          if (conn.brokerIndex === sourceBrokerIdx || !conn.ready) continue;
          this.publishEnvelopeToConn(conn, this.topicBroadcast(), bridgedEnv, true);
        }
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
        this.publishEnvelope(
          this.topicPeer(remotePeerId),
          {
            _from: this.peerId,
            _sys: 'rtc_ice',
            candidate: ev.candidate.toJSON()
          },
          remotePeerId
        );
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
          this.clearProbeTimers();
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
      this.publishEnvelope(
        this.topicPeer(remotePeerId),
        {
          _from: this.peerId,
          _sys: 'rtc_offer',
          sdp: slot.pc.localDescription || offer
        },
        remotePeerId
      );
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
      this.publishEnvelope(
        this.topicPeer(remotePeerId),
        {
          _from: this.peerId,
          _sys: 'rtc_answer',
          sdp: slot.pc.localDescription || answer
        },
        remotePeerId
      );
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
      this.publishEnvelope(this.topicPeer(target), { _from: this.peerId, pkt: packet }, target);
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
      if (sentRtcCount > 0 && this.knownPeers.size > 0) {
        for (const pid of this.knownPeers) {
          const slot = this.rtcPeers.get(pid);
          if (!slot?.dc || slot.dc.readyState !== 'open') {
            this.publishEnvelope(this.topicPeer(pid), { _from: this.peerId, pkt: packet }, pid);
          }
        }
      } else {
        this.publishEnvelope(this.topicBroadcast(), { _from: this.peerId, pkt: packet });
      }
    }
  }

  private clearAllTimersAndSockets() {
    this.clearProbeTimers();
    for (const idx of Array.from(this.conns.keys())) {
      this.closeBrokerConn(idx, false);
    }
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.detachBrowserNetworkListeners();
    this.clearProbeTimers();
    if (this.roomCode) {
      for (const conn of this.conns.values()) {
        if (conn.ws && conn.ws.readyState === WebSocket.OPEN) {
          this.publishEnvelopeToConn(conn, this.topicBroadcast(), { _from: this.peerId, _sys: 'leave' });
        }
      }
    }
    for (const idx of Array.from(this.conns.keys())) {
      this.closeBrokerConn(idx, true);
    }
    for (const pid of Array.from(this.rtcPeers.keys())) {
      this.closeRtcPeer(pid);
    }
    this.knownPeers.clear();
    this.peerBrokerMap.clear();
    this.seenMsgIds.clear();
    this.seenMsgQueue.length = 0;
    this.pendingEnvelopes.length = 0;
    this.chunkBuffers.clear();
    this.callbacks.onStatus('closed');
  }
}
