import {
  MAX_ROOM_PLAYERS,
  NetPacket,
  normalizeRoomCode,
  parseNetPacket,
  sanitizePlayerName
} from './Protocol';

import { InternetRoomSession } from './InternetTransport';

export type TransportKind = 'websocket' | 'internet' | 'webrtc' | 'broadcast' | 'memory' | 'auto';
export type ActiveTransportKind = 'websocket' | 'webrtc' | 'internet' | 'broadcast' | 'memory';
export type TransportStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'closed' | 'error';

export function isOnlineTransportKind(kind: string | undefined | null): boolean {
  return kind === 'websocket' || kind === 'webrtc' || kind === 'internet';
}

export interface TransportConnectOptions {
  playerName?: string;
  relayUrl?: string;
  connectTimeoutMs?: number;
  baseUrl?: string;
  isHost?: boolean;
  brokers?: readonly string[];
}

export interface MultiplayerTransport {
  readonly kind: TransportKind;
  readonly activeKind: ActiveTransportKind;
  readonly status: TransportStatus;
  readonly isConnected: boolean;
  connect(roomCode: string, peerId: string, opts?: TransportConnectOptions): Promise<void>;
  send(packet: NetPacket): void;
  onPacket(cb: (packet: NetPacket) => void): () => void;
  onStatusChange(cb: (status: TransportStatus, detail?: string) => void): () => void;
  close(): void;
}

type PacketHandler = (packet: NetPacket) => void;
type StatusHandler = (status: TransportStatus, detail?: string) => void;

class BaseTransport implements MultiplayerTransport {
  public readonly kind: TransportKind;
  public activeKind: ActiveTransportKind;
  public status: TransportStatus = 'idle';
  private packetHandlers: Set<PacketHandler> = new Set();
  private statusHandlers: Set<StatusHandler> = new Set();

  constructor(kind: TransportKind, activeKind: ActiveTransportKind) {
    this.kind = kind;
    this.activeKind = activeKind;
  }

  public get isConnected(): boolean {
    return this.status === 'connected';
  }

  protected setStatus(status: TransportStatus, detail?: string) {
    if (this.status === status && detail === undefined) return;
    this.status = status;
    for (const cb of this.statusHandlers) {
      cb(status, detail);
    }
  }

  protected emitPacket(packet: NetPacket) {
    for (const cb of this.packetHandlers) {
      cb(packet);
    }
  }

  public onPacket(cb: PacketHandler): () => void {
    this.packetHandlers.add(cb);
    return () => this.packetHandlers.delete(cb);
  }

  public onStatusChange(cb: StatusHandler): () => void {
    this.statusHandlers.add(cb);
    return () => this.statusHandlers.delete(cb);
  }

  public async connect(_roomCode: string, _peerId: string, _opts?: TransportConnectOptions): Promise<void> {
    throw new Error('Not implemented');
  }

  public send(_packet: NetPacket): void {}

  public close(): void {
    this.setStatus('closed');
  }
}

interface MemoryPeerEntry {
  peerId: string;
  transport: MemoryTransport;
}

/**
 * Deterministic in-process relay hub for unit & multi-peer integration tests.
 * Mirrors the exact relay semantics of the Cloudflare Durable Object & Vite WS relay.
 */
export class MemoryRelayHub {
  private rooms: Map<string, MemoryPeerEntry[]> = new Map();
  public latencyMs: number = 0;

  public createTransport(): MemoryTransport {
    return new MemoryTransport(this);
  }

  public getRoomPeerIds(roomCode: string): string[] {
    const code = normalizeRoomCode(roomCode) || roomCode;
    return (this.rooms.get(code) || []).map((e) => e.peerId);
  }

  public join(roomCode: string, peerId: string, transport: MemoryTransport) {
    const code = normalizeRoomCode(roomCode) || roomCode;
    let roster = this.rooms.get(code);
    if (!roster) {
      roster = [];
      this.rooms.set(code, roster);
    }

    if (roster.length >= MAX_ROOM_PLAYERS) {
      this.deliverTo(transport, {
        v: 1,
        t: 'kick',
        targetPeerId: peerId,
        reason: `Room is full (max ${MAX_ROOM_PLAYERS} players)`,
        byPeerId: '_relay'
      });
      transport.forceDisconnect('Room is full');
      return;
    }

    roster = roster.filter((e) => e.peerId !== peerId);
    roster.push({ peerId, transport });
    this.rooms.set(code, roster);

    const hostId = roster[0].peerId;
    const peerIds = roster.map((e) => e.peerId);

    this.deliverTo(transport, {
      v: 1,
      t: '_relay_init',
      peerId,
      hostId,
      peerIds,
      roomCode: code
    });

    for (const entry of roster) {
      if (entry.peerId === peerId) continue;
      this.deliverTo(entry.transport, {
        v: 1,
        t: '_relay_peer_joined',
        peerId
      });
    }
  }

  public relay(roomCode: string, senderPeerId: string, packet: NetPacket) {
    const code = normalizeRoomCode(roomCode) || roomCode;
    const roster = this.rooms.get(code);
    if (!roster) return;

    const target = (packet as { _to?: string })._to;
    for (const entry of roster) {
      if (entry.peerId === senderPeerId) continue;
      if (target && entry.peerId !== target) continue;
      this.deliverTo(entry.transport, packet);
    }
  }

  public leave(roomCode: string, peerId: string, reason?: string) {
    const code = normalizeRoomCode(roomCode) || roomCode;
    const roster = this.rooms.get(code);
    if (!roster) return;
    const idx = roster.findIndex((e) => e.peerId === peerId);
    if (idx === -1) return;

    const removed = roster.splice(idx, 1)[0];
    if (roster.length === 0) {
      this.rooms.delete(code);
      return;
    }

    const newHostId = roster[0].peerId;
    for (const entry of roster) {
      this.deliverTo(entry.transport, {
        v: 1,
        t: '_relay_peer_left',
        peerId: removed.peerId,
        newHostId
      });
    }
    if (reason) {
      removed.transport.forceDisconnect(reason);
    }
  }

  private deliverTo(target: MemoryTransport, packet: NetPacket) {
    const clone = parseNetPacket(JSON.stringify(packet));
    if (!clone) return;
    if (this.latencyMs > 0) {
      setTimeout(() => {
        if (target.status === 'connected' || target.status === 'connecting') {
          target._receiveFromHub(clone);
        }
      }, this.latencyMs);
    } else {
      queueMicrotask(() => {
        if (target.status === 'connected' || target.status === 'connecting') {
          target._receiveFromHub(clone);
        }
      });
    }
  }
}

export class MemoryTransport extends BaseTransport {
  private hub: MemoryRelayHub;
  private roomCode: string = '';
  private peerId: string = '';

  constructor(hub: MemoryRelayHub) {
    super('memory', 'memory');
    this.hub = hub;
  }

  public async connect(roomCode: string, peerId: string): Promise<void> {
    this.roomCode = normalizeRoomCode(roomCode) || roomCode;
    this.peerId = peerId;
    this.setStatus('connecting');
    this.setStatus('connected', 'memory');
    this.hub.join(this.roomCode, this.peerId, this);
  }

  public send(packet: NetPacket): void {
    if (this.status !== 'connected') return;
    this.hub.relay(this.roomCode, this.peerId, packet);
  }

  public _receiveFromHub(packet: NetPacket): void {
    this.emitPacket(packet);
  }

  public forceDisconnect(detail?: string): void {
    this.setStatus('error', detail || 'Disconnected');
  }

  public close(): void {
    if (this.status === 'closed') return;
    this.hub.leave(this.roomCode, this.peerId);
    this.setStatus('closed');
  }
}

export class BroadcastChannelTransport extends BaseTransport {
  private channel: BroadcastChannel | null = null;
  private peerId: string = '';
  private beforeUnloadHandler: (() => void) | null = null;

  constructor() {
    super('broadcast', 'broadcast');
  }

  public async connect(roomCode: string, peerId: string): Promise<void> {
    if (typeof BroadcastChannel === 'undefined') {
      this.setStatus('error', 'BroadcastChannel unavailable');
      throw new Error('BroadcastChannel unavailable');
    }
    const code = normalizeRoomCode(roomCode) || roomCode;
    this.peerId = peerId;
    this.setStatus('connecting');

    this.channel = new BroadcastChannel(`mc_horizon_room_${code}`);
    this.channel.onmessage = (ev: MessageEvent) => {
      const parsed = parseNetPacket(ev.data);
      if (!parsed) return;
      const from = (ev.data as { _from?: string })?._from;
      if (from && from === this.peerId) return;
      const to = (parsed as { _to?: string })._to;
      if (to && to !== this.peerId) return;
      this.emitPacket(parsed);
    };

    if (typeof window !== 'undefined') {
      this.beforeUnloadHandler = () => {
        this.send({ v: 1, t: 'peer_leave', peerId: this.peerId, reason: 'closed tab' });
      };
      window.addEventListener('pagehide', this.beforeUnloadHandler);
    }

    this.setStatus('connected', 'Local Tab Co-op');
  }

  public send(packet: NetPacket): void {
    if (!this.channel || this.status !== 'connected') return;
    this.channel.postMessage({ ...packet, _from: this.peerId });
  }

  public close(): void {
    if (this.status === 'closed') return;
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
    if (typeof window !== 'undefined' && this.beforeUnloadHandler) {
      window.removeEventListener('pagehide', this.beforeUnloadHandler);
      this.beforeUnloadHandler = null;
    }
    this.setStatus('closed');
  }
}

export function buildRoomWebSocketUrl(
  roomCode: string,
  peerId: string,
  opts?: TransportConnectOptions
): string {
  const code = normalizeRoomCode(roomCode) || roomCode;
  const name = encodeURIComponent(sanitizePlayerName(opts?.playerName || 'Player'));
  const pid = encodeURIComponent(peerId);

  if (opts?.relayUrl && opts.relayUrl.trim()) {
    const raw = opts.relayUrl.trim();
    const u = new URL(raw.includes('://') ? raw : `wss://${raw}`);
    if (u.protocol === 'http:') u.protocol = 'ws:';
    if (u.protocol === 'https:') u.protocol = 'wss:';
    if (!u.pathname.includes('/api/room/')) {
      u.pathname = `${u.pathname.replace(/\/$/, '')}/api/room/${code}`;
    }
    u.searchParams.set('peerId', peerId);
    u.searchParams.set('name', sanitizePlayerName(opts?.playerName || 'Player'));
    return u.toString();
  }

  const base =
    opts?.baseUrl ||
    (typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost:5173');
  const parsed = new URL(base);
  const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProto}//${parsed.host}/api/room/${code}?peerId=${pid}&name=${name}`;
}

export class WebSocketRoomTransport extends BaseTransport {
  private ws: WebSocket | null = null;
  private roomCode: string = '';
  private peerId: string = '';
  private opts?: TransportConnectOptions;
  private manualClose: boolean = false;
  private reconnectAttempt: number = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingQueue: string[] = [];
  private networkRecoveryHandler: (() => void) | null = null;

  constructor() {
    super('websocket', 'websocket');
  }

  public async connect(roomCode: string, peerId: string, opts?: TransportConnectOptions): Promise<void> {
    if (typeof WebSocket === 'undefined') {
      this.setStatus('error', 'WebSocket unavailable');
      throw new Error('WebSocket unavailable');
    }
    this.roomCode = normalizeRoomCode(roomCode) || roomCode;
    this.peerId = peerId;
    this.opts = opts;
    this.manualClose = false;
    this.reconnectAttempt = 0;
    this.attachNetworkListeners();

    return this.openSocket(opts?.connectTimeoutMs ?? 6000, true);
  }

  private attachNetworkListeners() {
    this.detachNetworkListeners();
    const handler = () => {
      if (this.manualClose || this.status === 'closed') return;
      if (this.ws && this.ws.readyState === WebSocket.OPEN) return;
      if (this.reconnectTimer !== null) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.reconnectAttempt = Math.min(this.reconnectAttempt, 2);
      this.setStatus('reconnecting', 'Network changed, reconnecting...');
      void this.openSocket(4500, false).catch(() => {
        this.scheduleReconnect();
      });
    };
    this.networkRecoveryHandler = handler;
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', handler);
    }
    const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
    nav?.connection?.addEventListener?.('change', handler);
  }

  private detachNetworkListeners() {
    if (!this.networkRecoveryHandler) return;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('online', this.networkRecoveryHandler);
    }
    const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
    nav?.connection?.removeEventListener?.('change', this.networkRecoveryHandler);
    this.networkRecoveryHandler = null;
  }

  private openSocket(timeoutMs: number, rejectOnInitialFailure: boolean): Promise<void> {
    const url = buildRoomWebSocketUrl(this.roomCode, this.peerId, this.opts);
    this.setStatus(this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting', url);

    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(url);
      this.ws = ws;

      const timer = setTimeout(() => {
        if (!settled && ws.readyState !== WebSocket.OPEN) {
          settled = true;
          try {
            ws.close(4000, 'Connect timeout');
          } catch {
            // ignore
          }
          if (rejectOnInitialFailure) {
            this.setStatus('error', 'WebSocket relay unreachable');
            reject(new Error('WebSocket relay connection timed out'));
          }
        }
      }, timeoutMs);

      ws.onopen = () => {
        clearTimeout(timer);
        if (this.manualClose) {
          ws.close();
          return;
        }
        settled = true;
        this.reconnectAttempt = 0;
        this.setStatus('connected', 'WebSocket Room');
        while (this.pendingQueue.length > 0 && ws.readyState === WebSocket.OPEN) {
          const msg = this.pendingQueue.shift()!;
          ws.send(msg);
        }
        resolve();
      };

      ws.onmessage = (ev: MessageEvent) => {
        if (typeof ev.data !== 'string') return;
        const parsed = parseNetPacket(ev.data);
        if (!parsed) return;
        if (parsed.t === 'kick' && parsed.targetPeerId === this.peerId) {
          this.manualClose = true;
        }
        this.emitPacket(parsed);
      };

      ws.onerror = () => {
        if (!settled) {
          clearTimeout(timer);
          settled = true;
          this.setStatus('error', 'WebSocket error');
          if (rejectOnInitialFailure) {
            reject(new Error('WebSocket connection failed'));
          }
        }
      };

      ws.onclose = (ev: CloseEvent) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          this.setStatus('error', ev.reason || 'Connection closed');
          if (rejectOnInitialFailure) {
            reject(new Error(ev.reason || 'WebSocket connection closed'));
          }
          return;
        }
        if (this.manualClose || ev.code === 1000 || ev.code === 4003 || ev.code === 4008) {
          this.setStatus('closed', ev.reason || undefined);
          return;
        }
        this.scheduleReconnect();
      };
    });
  }

  private scheduleReconnect() {
    if (this.manualClose || this.reconnectAttempt >= 10) {
      this.setStatus('error', 'Lost connection to room');
      return;
    }
    const delayMs = Math.min(8000, 800 * Math.pow(1.5, this.reconnectAttempt));
    this.reconnectAttempt++;
    this.setStatus('reconnecting', `Reconnecting (${this.reconnectAttempt}/10)...`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.manualClose) return;
      void this.openSocket(4000, false).catch(() => {
        this.scheduleReconnect();
      });
    }, delayMs);
  }

  public send(packet: NetPacket): void {
    if (this.manualClose) return;
    const payload = JSON.stringify(packet);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(payload);
    } else if (this.status === 'connecting' || this.status === 'reconnecting') {
      if (this.pendingQueue.length < 64) {
        this.pendingQueue.push(payload);
      }
    }
  }

  public close(): void {
    this.manualClose = true;
    this.detachNetworkListeners();
    this.pendingQueue.length = 0;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close(1000, 'Left room');
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.setStatus('closed');
  }
}

export class InternetRoomTransport extends BaseTransport {
  private session: InternetRoomSession | null = null;

  constructor() {
    super('internet', 'internet');
  }

  public async connect(roomCode: string, peerId: string, opts?: TransportConnectOptions): Promise<void> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('Browser is offline');
    }
    this.session?.close();
    this.session = new InternetRoomSession(
      {
        onPacket: (pkt) => this.emitPacket(pkt),
        onStatus: (st, detail) => this.setStatus(st, detail),
        onActiveKindChange: (kind) => {
          this.activeKind = kind;
        }
      },
      opts?.brokers
    );
    await this.session.connect(roomCode, peerId, {
      isHost: opts?.isHost,
      timeoutMs: opts?.connectTimeoutMs
    });
  }

  public send(packet: NetPacket): void {
    this.session?.send(packet);
  }

  public close(): void {
    if (this.status === 'closed') return;
    this.session?.close();
    this.session = null;
    this.setStatus('closed');
  }
}

/**
 * Connects via `/api/room/:code` WebSocket relay when available, automatically
 * switching to zero-config Internet P2P/WSS room transport on static hosts (such as
 * Cloudflare Pages / GitHub Pages), and falling back to local BroadcastChannel
 * only when offline or when internet brokers are unreachable.
 */
export class AutoRoomTransport extends BaseTransport {
  private inner: MultiplayerTransport | null = null;
  private innerUnsubs: (() => void)[] = [];

  constructor() {
    super('auto', 'websocket');
  }

  public async connect(roomCode: string, peerId: string, opts?: TransportConnectOptions): Promise<void> {
    this.cleanupInner();

    // 1. Custom relay URL -> direct WebSocket relay only
    if (opts?.relayUrl && opts.relayUrl.trim()) {
      const ws = new WebSocketRoomTransport();
      this.attachInner(ws);
      await ws.connect(roomCode, peerId, {
        ...opts,
        connectTimeoutMs: opts.connectTimeoutMs ?? 5000
      });
      this.activeKind = 'websocket';
      return;
    }

    // 2. Same-origin /api/room/:code WebSocket relay (Vite dev / Cloudflare Worker)
    const ws = new WebSocketRoomTransport();
    this.attachInner(ws);
    try {
      await ws.connect(roomCode, peerId, {
        ...opts,
        connectTimeoutMs: opts?.connectTimeoutMs ?? 1800
      });
      this.activeKind = 'websocket';
      return;
    } catch {
      this.cleanupInner();
      ws.close();
    }

    // 3. Zero-config Internet P2P + WSS broker signaling/relay (works on static hosts!)
    const internet = new InternetRoomTransport();
    this.attachInner(internet);
    try {
      await internet.connect(roomCode, peerId, opts);
      this.activeKind = internet.activeKind;
      return;
    } catch (netErr) {
      this.cleanupInner();
      internet.close();

      // 4. Offline / airgapped same-browser tab co-op fallback
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannelTransport();
        this.attachInner(bc);
        await bc.connect(roomCode, peerId);
        this.activeKind = 'broadcast';
        return;
      }
      throw netErr;
    }
  }

  private attachInner(inner: MultiplayerTransport) {
    this.inner = inner;
    this.activeKind = inner.activeKind;
    this.innerUnsubs.push(
      inner.onPacket((p) => this.emitPacket(p)),
      inner.onStatusChange((st, detail) => {
        if (this.inner) {
          this.activeKind = this.inner.activeKind;
        }
        this.setStatus(st, detail);
      })
    );
  }

  private cleanupInner() {
    for (const unsub of this.innerUnsubs) unsub();
    this.innerUnsubs = [];
  }

  public send(packet: NetPacket): void {
    this.inner?.send(packet);
  }

  public close(): void {
    this.cleanupInner();
    this.inner?.close();
    this.inner = null;
    this.setStatus('closed');
  }
}
