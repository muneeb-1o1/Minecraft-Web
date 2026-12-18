import { Block } from '../world/BlockTypes';
import { WorkerDimension, WorkerWorldType } from '../world/ChunkWorker';
import { WeatherType } from '../gameplay/WeatherSystem';
import { BatchBlockEdit, World } from '../world/World';
import {
  ContainerSyncKind,
  createPeerId,
  DroppedItemSnapshot,
  GameMode,
  ItemPickupGrant,
  MAX_ROOM_PLAYERS,
  NetPacket,
  normalizeRoomCode,
  PeerSummary,
  PROTOCOL_VERSION,
  sanitizeChatText,
  sanitizePlayerName,
  SerializedMobSnapshotEntry,
  VoiceNetPacket
} from './Protocol';
import {
  AutoRoomTransport,
  MultiplayerTransport,
  TransportConnectOptions,
  TransportStatus
} from './Transport';

export const PLAYER_ACCENT_COLORS = [
  '#38bdf8', // Sky
  '#4ade80', // Emerald
  '#f472b6', // Rose
  '#facc15', // Amber
  '#a78bfa', // Violet
  '#fb923c', // Coral
  '#2dd4bf', // Teal
  '#f87171'  // Crimson
] as const;

export interface LocalPlayerSnapshot {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  vx: number;
  vy: number;
  vz: number;
  dim: WorkerDimension;
  sneaking: boolean;
  sprinting: boolean;
  swinging: boolean;
  flying?: boolean;
  swimming?: boolean;
  held: number;
  armor: [number, number, number, number];
  health: number;
  gm: GameMode;
}

export interface RemotePlayerPose {
  peerId: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  vx: number;
  vy: number;
  vz: number;
  dim: WorkerDimension;
  sneaking: boolean;
  sprinting: boolean;
  swinging: boolean;
  flying?: boolean;
  swimming?: boolean;
  held: number;
  armor: [number, number, number, number];
  health: number;
  gm: GameMode;
  updatedAt: number;
}

export interface WorldSyncAdapter {
  world: World;
  getTime: () => number;
  getDayCount: () => number;
  setTime: (time: number, dayCount?: number) => void;
  getWeather: () => WeatherType;
  setWeather: (weather: WeatherType) => void;
  getSpawnPoint: () => [number, number, number];
  exportChests: () => Record<string, any>;
  importChests: (data: Record<string, any>) => void;
  applyChestSync?: (key: string, data: any) => void;
  exportFurnaces: () => Record<string, any>;
  importFurnaces: (data: Record<string, any>) => void;
  applyFurnaceSync?: (key: string, data: any) => void;
  exportBrewing: () => Record<string, any>;
  importBrewing: (data: Record<string, any>) => void;
  applyBrewingSync?: (key: string, data: any) => void;
  exportLevers: () => [string, boolean][];
  importLevers: (levers: [string, boolean][]) => void;
  applyLeverSync?: (key: string, active: boolean) => void;
  getDragonDefeated?: () => boolean;
  setDragonDefeated?: (defeated: boolean) => void;
  exportDroppedItems?: () => DroppedItemSnapshot[];
  importDroppedItems?: (items: DroppedItemSnapshot[]) => void;
}

export interface HostRoomOptions {
  roomCode: string;
  playerName: string;
  seed: number;
  worldType: WorkerWorldType;
  worldName: string;
  pvp?: boolean;
  adapter: WorldSyncAdapter;
  transport?: MultiplayerTransport;
  connectOptions?: TransportConnectOptions;
}

export interface JoinRoomOptions {
  roomCode: string;
  playerName: string;
  transport?: MultiplayerTransport;
  connectOptions?: TransportConnectOptions;
  timeoutMs?: number;
}

export interface WelcomePayload {
  roomCode: string;
  seed: number;
  worldType: WorkerWorldType;
  worldName: string;
  pvp: boolean;
  hostId: string;
  peerId: string;
}

export interface NetStatsSnapshot {
  roomCode: string;
  role: 'Host' | 'Guest';
  transportKind: string;
  status: TransportStatus;
  peerCount: number;
  pingMs: number;
  txPerSec: number;
  rxPerSec: number;
  pvp: boolean;
}

export class SessionManager {
  public readonly peerId: string;
  public playerName: string = 'Player';
  public roomCode: string = '';
  public hostId: string = '';
  public isHost: boolean = false;
  public isActive: boolean = false;
  public isWorldReady: boolean = false;
  public pvpEnabled: boolean = false;
  public worldSeed: number = 0;
  public worldType: WorkerWorldType = 'default';
  public worldName: string = 'Horizon Co-op';

  public peers: Map<string, PeerSummary> = new Map();
  public remotePoses: Map<string, RemotePlayerPose> = new Map();
  public pingMs: number = 0;

  private transport: MultiplayerTransport | null = null;
  private adapter: WorldSyncAdapter | null = null;
  private unsubTransport: (() => void)[] = [];
  private queuedUntilReady: NetPacket[] = [];
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private hostSyncTimer: ReturnType<typeof setInterval> | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private sessionStartedAt: number = 0;
  private rttSamples: number[] = [];
  private lastPoseSentMs: number = 0;
  private lastPoseSignature: string = '';
  private seqCounter: number = 1;
  private txBytesWindow: number = 0;
  private rxBytesWindow: number = 0;
  private txPerSec: number = 0;
  private rxPerSec: number = 0;

  private joinResolve: ((welcome: WelcomePayload) => void) | null = null;
  private joinReject: ((err: Error) => void) | null = null;
  private joinTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private helloRetryTimer: ReturnType<typeof setInterval> | null = null;
  private helloBurstTimer: ReturnType<typeof setInterval> | null = null;
  private wasConnectedOnce: boolean = false;
  private lastWelcomeSentMs: Map<string, number> = new Map();
  public maxSurvivalEditReach: number = 14;
  public maxCreativeEditReach: number = 24;
  private editViolations: Map<string, { count: number; windowStart: number }> = new Map();

  // Engine UI & Gameplay Callbacks
  public onChatMessage?: (sender: string, text: string, kind: 'chat' | 'system' | 'death') => void;
  public onPeerListChanged?: (peers: PeerSummary[]) => void;
  public onRemotePose?: (pose: RemotePlayerPose, summary?: PeerSummary) => void;
  public onRemoteEmote?: (peerId: string, name: string, emote: 'wave' | 'celebrate' | 'here', x: number, y: number, z: number) => void;
  public onPeerRemoved?: (peerId: string, name: string, reason?: string) => void;
  public onRemoteBlockFx?: (dim: WorkerDimension, x: number, y: number, z: number, block: Block, fx?: 'break' | 'place', prevBlock?: Block) => void;
  public onRemoteTntPrime?: (dim: WorkerDimension, x: number, y: number, z: number) => void;
  public onMobSnapshot?: (dim: WorkerDimension, mobs: SerializedMobSnapshotEntry[]) => void;
  public onMobHitRequest?: (peerId: string, mobId: number, damage: number, kx: number, ky: number, kz: number) => void;
  public validateRemoteMobHit?: (
    peerId: string,
    mobId: number,
    damage: number,
    pose: RemotePlayerPose
  ) => boolean;
  public onItemSpawn?: (pkt: Extract<NetPacket, { t: 'item_spawn' }>) => void;
  public onItemSpawnRejected?: (itemUid: string) => void;
  public validateRemoteItemSpawn?: (
    pkt: Extract<NetPacket, { t: 'item_spawn' }>,
    pose: RemotePlayerPose
  ) => boolean;
  public onItemPickup?: (pickedUpBy: string, itemUid: string, item?: ItemPickupGrant) => void;
  public resolveRemoteItemPickup?: (
    peerId: string,
    itemUid: string,
    pose: RemotePlayerPose
  ) => ItemPickupGrant | null;
  public onPlayerDamage?: (dmg: number, attackerId: string, kx: number, ky: number, kz: number) => void;
  public onKicked?: (reason: string) => void;
  public onStatusChanged?: (status: TransportStatus, detail?: string) => void;
  public onReconnected?: () => void;
  public onBecameHost?: () => void;
  public onWorldSnapshotApplied?: (snapshot: Extract<NetPacket, { t: 'world_snapshot' }>) => void;
  private _onVoicePacket?: (pkt: VoiceNetPacket) => void;
  private queuedVoicePackets: VoiceNetPacket[] = [];

  public get onVoicePacket(): ((pkt: VoiceNetPacket) => void) | undefined {
    return this._onVoicePacket;
  }

  public set onVoicePacket(cb: ((pkt: VoiceNetPacket) => void) | undefined) {
    this._onVoicePacket = cb;
    if (cb && this.queuedVoicePackets.length > 0) {
      const pending = this.queuedVoicePackets.splice(0);
      for (const pkt of pending) {
        cb(pkt);
      }
    }
  }

  constructor(peerId?: string) {
    this.peerId = peerId || createPeerId();
  }

  public get activeTransportKind(): string {
    return this.transport?.activeKind || 'none';
  }

  public get transportStatus(): TransportStatus {
    return this.transport?.status || 'idle';
  }

  public getNetStats(): NetStatsSnapshot {
    return {
      roomCode: this.roomCode,
      role: this.isHost ? 'Host' : 'Guest',
      transportKind: this.activeTransportKind,
      status: this.transportStatus,
      peerCount: this.peers.size,
      pingMs: this.pingMs,
      txPerSec: this.txPerSec,
      rxPerSec: this.rxPerSec,
      pvp: this.pvpEnabled
    };
  }

  public async startHost(opts: HostRoomOptions): Promise<string> {
    this.dispose();
    const code = normalizeRoomCode(opts.roomCode);
    if (!code) throw new Error('Invalid room code');

    this.roomCode = code;
    this.playerName = sanitizePlayerName(opts.playerName);
    this.worldSeed = opts.seed;
    this.worldType = opts.worldType;
    this.worldName = opts.worldName || 'Horizon Co-op';
    this.pvpEnabled = Boolean(opts.pvp);
    this.adapter = opts.adapter;
    this.isHost = true;
    this.hostId = this.peerId;
    this.isActive = false;
    this.isWorldReady = true;

    const selfPeer: PeerSummary = {
      peerId: this.peerId,
      name: this.playerName,
      colorIndex: 0,
      isHost: true,
      joinedAt: Date.now(),
      pingMs: 0,
      dimension: this.adapter.world.currentDimension,
      gameMode: 'survival',
      sneaking: false,
      health: 20
    };
    this.peers.set(this.peerId, selfPeer);

    this.wireWorldCallbacks(this.adapter.world, true);

    const transport = opts.transport || new AutoRoomTransport();
    this.attachTransport(transport);
    await transport.connect(code, this.peerId, {
      ...opts.connectOptions,
      playerName: this.playerName,
      isHost: true
    });

    this.isActive = true;
    this.startTimers();
    this.onPeerListChanged?.(this.getSortedPeers());
    return code;
  }

  public async joinRoom(opts: JoinRoomOptions): Promise<WelcomePayload> {
    this.dispose();
    const code = normalizeRoomCode(opts.roomCode);
    if (!code) {
      throw new Error('Room code must be 6 characters (excluding 0/O/1/I)');
    }

    this.roomCode = code;
    this.playerName = sanitizePlayerName(opts.playerName);
    this.isHost = false;
    this.isActive = false;
    this.isWorldReady = false;

    const transport = opts.transport || new AutoRoomTransport();
    this.attachTransport(transport);
    await transport.connect(code, this.peerId, {
      ...opts.connectOptions,
      playerName: this.playerName,
      isHost: false
    });

    this.isActive = true;
    return new Promise<WelcomePayload>((resolve, reject) => {
      this.joinResolve = resolve;
      this.joinReject = reject;

      const sendHello = () => {
        if (!this.isActive || !this.joinReject) return;
        this.sendPacket({
          v: 1,
          t: 'hello',
          peerId: this.peerId,
          name: this.playerName,
          protocol: PROTOCOL_VERSION
        });
      };

      const timeoutMs = opts.timeoutMs ?? 15000;
      this.joinTimeoutTimer = setTimeout(() => {
        this.clearJoinTimers();
        if (this.joinReject) {
          const rej = this.joinReject;
          this.joinResolve = null;
          this.joinReject = null;
          this.dispose();
          rej(new Error(`No host found in room ${code}`));
        }
      }, timeoutMs);

      sendHello();
      let burstCount = 0;
      this.helloBurstTimer = setInterval(() => {
        if (++burstCount > 3 || !this.isActive || !this.joinReject) {
          if (this.helloBurstTimer !== null) {
            clearInterval(this.helloBurstTimer);
            this.helloBurstTimer = null;
          }
          return;
        }
        sendHello();
      }, 750);
      this.helloRetryTimer = setInterval(sendHello, 1100);
    });
  }

  private clearJoinTimers() {
    if (this.joinTimeoutTimer !== null) {
      clearTimeout(this.joinTimeoutTimer);
      this.joinTimeoutTimer = null;
    }
    if (this.helloBurstTimer !== null) {
      clearInterval(this.helloBurstTimer);
      this.helloBurstTimer = null;
    }
    if (this.helloRetryTimer !== null) {
      clearInterval(this.helloRetryTimer);
      this.helloRetryTimer = null;
    }
  }

  /**
   * Called by GameEngine once the joining guest's matching seed world has been constructed.
   * Flushes any buffered world_snapshot or early block edits atomically.
   */
  public bindGuestWorldAdapter(adapter: WorldSyncAdapter) {
    this.adapter = adapter;
    this.isWorldReady = true;
    this.wireWorldCallbacks(adapter.world, this.isHost);

    const buffered = this.queuedUntilReady.splice(0, this.queuedUntilReady.length);
    for (const pkt of buffered) {
      this.processWorldPacket(pkt);
    }

    this.startTimers();
    this.onPeerListChanged?.(this.getSortedPeers());
  }

  private wireWorldCallbacks(world: World, authoritative: boolean) {
    world.fluidSimulator.enabled = authoritative;
    world.onLocalBlockEdit = (dim, x, y, z, block, prevBlock) => {
      if (!this.isActive) return;
      this.sendPacket({
        v: 1,
        t: 'block_set',
        peerId: this.peerId,
        dim,
        x,
        y,
        z,
        block,
        fx: block === Block.AIR ? 'break' : 'place',
        prevBlock
      });
    };
    world.onLocalBlocksBatch = (dim, edits: ReadonlyArray<BatchBlockEdit>, fx) => {
      if (!this.isActive || edits.length === 0) return;
      const chunkSize = 400;
      for (let i = 0; i < edits.length; i += chunkSize) {
        const slice = edits.slice(i, i + chunkSize).map((e) => ({
          x: Math.floor(e.x),
          y: Math.floor(e.y),
          z: Math.floor(e.z),
          block: e.block
        }));
        this.sendPacket({
          v: 1,
          t: 'block_batch',
          peerId: this.peerId,
          dim,
          edits: slice,
          fx: fx || 'place'
        });
      }
    };
  }

  private attachTransport(transport: MultiplayerTransport) {
    this.transport = transport;
    this.unsubTransport.push(
      transport.onPacket((pkt) => this.handleIncomingPacket(pkt)),
      transport.onStatusChange((status, detail) => {
        if (status === 'connected') {
          const isReconnect = this.wasConnectedOnce;
          this.wasConnectedOnce = true;
          if (isReconnect && this.isActive) {
            if (!this.isHost) {
              this.sendPacket({
                v: 1,
                t: 'hello',
                peerId: this.peerId,
                name: this.playerName,
                protocol: PROTOCOL_VERSION
              });
            }
            this.onReconnected?.();
          }
        }
        this.onStatusChanged?.(status, detail);
      })
    );
  }

  private startTimers() {
    this.stopTimers();
    this.sessionStartedAt = Date.now();
    this.rttSamples = [];

    this.pingTimer = setInterval(() => {
      if (!this.isActive || !this.transport?.isConnected) return;
      if (Date.now() - this.sessionStartedAt < 1800) return;
      this.sendPacket({
        v: 1,
        t: 'ping',
        peerId: this.peerId,
        sentAt: Date.now()
      });
    }, 2500);

    this.hostSyncTimer = setInterval(() => {
      if (!this.isActive || !this.isHost || !this.adapter || !this.transport?.isConnected) return;
      this.broadcastTimeWeather();
    }, 1000);

    this.statsTimer = setInterval(() => {
      this.txPerSec = this.txBytesWindow;
      this.rxPerSec = this.rxBytesWindow;
      this.txBytesWindow = 0;
      this.rxBytesWindow = 0;
    }, 1000);
  }

  private stopTimers() {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.hostSyncTimer !== null) {
      clearInterval(this.hostSyncTimer);
      this.hostSyncTimer = null;
    }
    if (this.statsTimer !== null) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
  }

  public sendPacket(packet: NetPacket) {
    if (!this.transport || !this.isActive) return;
    const len = JSON.stringify(packet).length;
    this.txBytesWindow += len;
    this.transport.send(packet);
  }

  public sendPlayerState(pose: LocalPlayerSnapshot, force: boolean = false) {
    if (!this.isActive || !this.transport?.isConnected) return;
    const now = Date.now();
    const sig = `${pose.dim}|${pose.sneaking}|${pose.swinging}|${Boolean(pose.flying)}|${Boolean(pose.swimming)}|${pose.held}|${pose.gm}|${pose.armor.join(',')}`;
    const elapsed = now - this.lastPoseSentMs;
    if (!force && sig === this.lastPoseSignature && elapsed < 55) {
      return;
    }
    this.lastPoseSentMs = now;
    this.lastPoseSignature = sig;

    const self = this.peers.get(this.peerId);
    if (self) {
      self.dimension = pose.dim;
      self.sneaking = pose.sneaking;
      self.health = pose.health;
      self.gameMode = pose.gm;
    }

    this.sendPacket({
      v: 1,
      t: 'player_state',
      peerId: this.peerId,
      x: Number(pose.x.toFixed(3)),
      y: Number(pose.y.toFixed(3)),
      z: Number(pose.z.toFixed(3)),
      yaw: Number(pose.yaw.toFixed(4)),
      pitch: Number(pose.pitch.toFixed(4)),
      vx: Number(pose.vx.toFixed(2)),
      vy: Number(pose.vy.toFixed(2)),
      vz: Number(pose.vz.toFixed(2)),
      dim: pose.dim,
      sneaking: pose.sneaking,
      sprinting: pose.sprinting,
      swinging: pose.swinging,
      ...(pose.flying ? { flying: true } : {}),
      ...(pose.swimming ? { swimming: true } : {}),
      held: pose.held,
      armor: pose.armor,
      health: Number(pose.health.toFixed(1)),
      gm: pose.gm
    });
  }

  public sendEmote(emote: 'wave' | 'celebrate' | 'here', pos: { x: number; y: number; z: number }) {
    if (!this.isActive) return;
    this.sendPacket({
      v: 1,
      t: 'emote',
      peerId: this.peerId,
      emote,
      x: Number(pos.x.toFixed(2)),
      y: Number(pos.y.toFixed(2)),
      z: Number(pos.z.toFixed(2)),
      ts: Date.now()
    });
  }

  public sendChat(text: string, kind: 'chat' | 'system' | 'death' = 'chat') {
    const clean = sanitizeChatText(text);
    if (!clean || !this.isActive) return;
    this.sendPacket({
      v: 1,
      t: 'chat',
      peerId: this.peerId,
      sender: this.playerName,
      text: clean,
      kind
    });
  }

  public sendContainerSync(kind: ContainerSyncKind, key: string, data: any) {
    if (!this.isActive) return;
    this.sendPacket({
      v: 1,
      t: 'container_sync',
      peerId: this.peerId,
      kind,
      key,
      data
    });
  }

  public sendMobSnapshot(dim: WorkerDimension, mobs: SerializedMobSnapshotEntry[]) {
    if (!this.isActive || !this.isHost) return;
    this.sendPacket({
      v: 1,
      t: 'mob_snapshot',
      dim,
      mobs: mobs.slice(0, 16)
    });
  }

  public sendMobHit(mobId: number, damage: number, kx: number, ky: number, kz: number) {
    if (!this.isActive || this.isHost) return;
    this.sendPacket({
      v: 1,
      t: 'mob_hit',
      peerId: this.peerId,
      mobId,
      damage,
      kx,
      ky,
      kz,
      _to: this.hostId || undefined
    });
  }

  public sendItemSpawn(pkt: Omit<Extract<NetPacket, { t: 'item_spawn' }>, 'v' | 't' | 'peerId'>) {
    if (!this.isActive) return;
    this.sendPacket({
      v: 1,
      t: 'item_spawn',
      peerId: this.peerId,
      status: this.isHost ? 'accepted' : 'request',
      ...pkt
    });
  }

  public sendItemPickup(itemUid: string) {
    if (!this.isActive) return;
    this.sendPacket({
      v: 1,
      t: 'item_pickup',
      peerId: this.peerId,
      itemUid,
      status: this.isHost ? 'accepted' : 'request',
      pickedUpBy: this.peerId
    });
  }

  public sendPlayerDamage(targetPeerId: string, damage: number, kx: number, ky: number, kz: number) {
    if (!this.isActive || !this.pvpEnabled) return;
    this.sendPacket({
      v: 1,
      t: 'player_damage',
      targetPeerId,
      attackerId: this.peerId,
      damage,
      kx,
      ky,
      kz,
      _to: targetPeerId
    });
  }

  public sendTntPrime(dim: WorkerDimension, x: number, y: number, z: number) {
    if (!this.isActive) return;
    this.sendPacket({
      v: 1,
      t: 'tnt_prime',
      peerId: this.peerId,
      dim,
      x: Math.floor(x),
      y: Math.floor(y),
      z: Math.floor(z)
    });
  }

  public setPvpEnabled(enabled: boolean) {
    if (!this.isHost) return;
    this.pvpEnabled = enabled;
    this.broadcastTimeWeather();
    this.sendChat(enabled ? 'PvP is now ON' : 'PvP is now OFF', 'system');
  }

  public broadcastTimeWeather(sleeper?: string) {
    if (!this.isActive || !this.isHost || !this.adapter) return;
    this.sendPacket({
      v: 1,
      t: 'time_weather',
      peerId: this.peerId,
      time: this.adapter.getTime(),
      dayCount: this.adapter.getDayCount(),
      weather: this.adapter.getWeather(),
      pvp: this.pvpEnabled,
      sleeper
    });
  }

  public kickPeer(targetPeerId: string, reason: string = 'Removed by host'): boolean {
    if (!this.isHost || targetPeerId === this.peerId) return false;
    const victim = this.peers.get(targetPeerId);
    if (!victim) return false;
    this.sendPacket({
      v: 1,
      t: 'kick',
      targetPeerId,
      reason,
      byPeerId: this.peerId,
      _to: targetPeerId
    });
    this.removePeerInternal(targetPeerId, reason);
    this.sendPacket({
      v: 1,
      t: 'peer_leave',
      peerId: targetPeerId,
      reason
    });
    return true;
  }

  public getSortedPeers(): PeerSummary[] {
    return Array.from(this.peers.values()).sort((a, b) => {
      if (a.isHost !== b.isHost) return a.isHost ? -1 : 1;
      return a.joinedAt - b.joinedAt;
    });
  }

  private allocateColorIndex(): number {
    const used = new Set<number>();
    for (const p of this.peers.values()) used.add(p.colorIndex);
    for (let i = 0; i < MAX_ROOM_PLAYERS; i++) {
      if (!used.has(i)) return i;
    }
    return this.peers.size % PLAYER_ACCENT_COLORS.length;
  }

  private handleIncomingPacket(pkt: NetPacket) {
    this.rxBytesWindow += JSON.stringify(pkt).length;
    const targetedTo = (pkt as { _to?: string })._to;
    if (targetedTo && targetedTo !== this.peerId) {
      return;
    }

    switch (pkt.t) {
      case '_relay_init': {
        this.hostId = pkt.hostId;
        const shouldBeHost = pkt.hostId === this.peerId;
        if (shouldBeHost && !this.isHost && !this.joinReject && this.isWorldReady) {
          this.promoteToHost();
        }
        return;
      }
      case '_relay_peer_joined': {
        // Relay notified us of raw connection; wait for peer's 'hello'
        return;
      }
      case '_relay_peer_left': {
        this.removePeerInternal(pkt.peerId, 'disconnected', pkt.newHostId || undefined);
        return;
      }
      case 'hello': {
        this.handleHello(pkt);
        return;
      }
      case 'welcome': {
        this.handleWelcome(pkt);
        return;
      }
      case 'kick': {
        if (pkt.targetPeerId === this.peerId) {
          if (this.joinReject) {
            const trustedPreJoin =
              pkt.byPeerId === '_relay' || !this.hostId || pkt.byPeerId === this.hostId;
            if (!trustedPreJoin) return;
            const rej = this.joinReject;
            this.joinResolve = null;
            this.joinReject = null;
            this.clearJoinTimers();
            this.dispose();
            rej(new Error(pkt.reason || 'Kicked from room'));
            return;
          }
          if (this.isHost) return;
          if (this.hostId && pkt.byPeerId !== this.hostId) {
            return;
          }
          const reason = pkt.reason || 'Kicked from room';
          this.dispose();
          this.onKicked?.(reason);
        }
        return;
      }
      case 'peer_join': {
        if (pkt.peer.peerId === this.peerId) return;
        const existed = this.peers.has(pkt.peer.peerId);
        this.peers.set(pkt.peer.peerId, pkt.peer);
        if (!existed) {
          this.onChatMessage?.('Server', `§e${pkt.peer.name} joined the game`, 'system');
        }
        this.onPeerListChanged?.(this.getSortedPeers());
        return;
      }
      case 'peer_leave': {
        this.removePeerInternal(pkt.peerId, pkt.reason, pkt.newHostId);
        return;
      }
      case 'host_migrate': {
        if (this.isHost && pkt.newHostId !== this.peerId) {
          return;
        }
        if (this.hostId && this.hostId !== pkt.newHostId && this.peers.has(this.hostId)) {
          return;
        }
        this.hostId = pkt.newHostId;
        this.isHost = pkt.newHostId === this.peerId;
        for (const summary of pkt.peers) {
          const existing = this.peers.get(summary.peerId);
          if (existing) {
            existing.isHost = summary.peerId === pkt.newHostId;
          } else {
            this.peers.set(summary.peerId, summary);
          }
        }
        if (this.isHost && this.adapter) {
          this.adapter.world.fluidSimulator.enabled = true;
          this.onBecameHost?.();
        }
        const hostName = this.peers.get(pkt.newHostId)?.name || 'Player';
        this.onChatMessage?.('Server', `§e${hostName} is now the room host`, 'system');
        this.onPeerListChanged?.(this.getSortedPeers());
        return;
      }
      case 'ping': {
        this.sendPacket({
          v: 1,
          t: 'pong',
          peerId: this.peerId,
          sentAt: pkt.sentAt,
          pingMs: this.pingMs,
          _to: pkt.peerId
        });
        return;
      }
      case 'pong': {
        const rtt = Math.max(0, Date.now() - pkt.sentAt);
        if (rtt < 10000) {
          this.rttSamples.push(rtt);
          if (this.rttSamples.length > 3) {
            this.rttSamples.shift();
          }
          // Main-thread WebGL/GC pauses only add positive delay; never lock an
          // uncorroborated >500ms first probe as baseline, and use the rolling
          // min-of-3 to reject isolated frame stalls while preserving sustained latency.
          const filtered = Math.min(...this.rttSamples);
          if (this.pingMs === 0 && this.rttSamples.length < 3 && filtered > 500) {
            // Wait for 3 corroborating probes before reporting >500ms startup baseline
          } else {
            this.pingMs =
              this.pingMs === 0
                ? filtered
                : Math.round(this.pingMs * 0.65 + filtered * 0.35);
            const self = this.peers.get(this.peerId);
            if (self) self.pingMs = this.pingMs;
          }
        }
        const remote = this.peers.get(pkt.peerId);
        if (remote) {
          remote.pingMs = pkt.pingMs !== undefined ? pkt.pingMs : this.pingMs;
          this.onPeerListChanged?.(this.getSortedPeers());
        }
        return;
      }
      case 'chat': {
        this.onChatMessage?.(pkt.sender, pkt.text, pkt.kind || 'chat');
        return;
      }
      case 'voice_offer':
      case 'voice_answer':
      case 'voice_ice':
      case 'voice_state':
      case 'voice_audio': {
        if (pkt.peerId !== this.peerId) {
          if (this._onVoicePacket) {
            this._onVoicePacket(pkt);
          } else if (this.queuedVoicePackets.length < 128) {
            this.queuedVoicePackets.push(pkt);
          }
        }
        return;
      }
      default: {
        if (!this.isWorldReady) {
          if (this.queuedUntilReady.length < 2048) {
            this.queuedUntilReady.push(pkt);
          }
          return;
        }
        this.processWorldPacket(pkt);
      }
    }
  }

  public sendVoicePacket(pkt: VoiceNetPacket): void {
    if (!this.isActive) return;
    this.sendPacket(pkt);
  }

  private handleHello(pkt: Extract<NetPacket, { t: 'hello' }>) {
    if (!this.isHost || !this.adapter) return;
    if (pkt.peerId === this.peerId) return;

    if (pkt.protocol !== PROTOCOL_VERSION) {
      this.sendPacket({
        v: 1,
        t: 'kick',
        targetPeerId: pkt.peerId,
        reason: `Protocol version mismatch (${pkt.protocol} vs ${PROTOCOL_VERSION})`,
        byPeerId: this.peerId,
        _to: pkt.peerId
      });
      return;
    }

    if (this.peers.size >= MAX_ROOM_PLAYERS && !this.peers.has(pkt.peerId)) {
      this.sendPacket({
        v: 1,
        t: 'kick',
        targetPeerId: pkt.peerId,
        reason: `Room is full (${MAX_ROOM_PLAYERS}/${MAX_ROOM_PLAYERS})`,
        byPeerId: this.peerId,
        _to: pkt.peerId
      });
      return;
    }

    let summary = this.peers.get(pkt.peerId);
    const isNew = !summary;
    const now = Date.now();
    const lastSent = this.lastWelcomeSentMs.get(pkt.peerId) ?? 0;
    if (!isNew && now - lastSent < 800) {
      return;
    }
    this.lastWelcomeSentMs.set(pkt.peerId, now);

    if (!summary) {
      summary = {
        peerId: pkt.peerId,
        name: pkt.name,
        colorIndex: this.allocateColorIndex(),
        isHost: false,
        joinedAt: now,
        pingMs: 0,
        dimension: 'overworld',
        gameMode: 'survival',
        sneaking: false,
        health: 20
      };
      this.peers.set(pkt.peerId, summary);
    } else {
      summary.name = pkt.name;
    }

    const sortedPeers = this.getSortedPeers();

    // Targeted handshake + full sparse delta snapshot directly to joining guest
    this.sendPacket({
      v: 1,
      t: 'welcome',
      peerId: pkt.peerId,
      hostId: this.peerId,
      roomCode: this.roomCode,
      seed: this.worldSeed,
      worldType: this.worldType,
      worldName: this.worldName,
      pvp: this.pvpEnabled,
      peers: sortedPeers,
      seq: this.seqCounter++,
      _to: pkt.peerId
    });

    this.sendPacket({
      v: 1,
      t: 'world_snapshot',
      hostId: this.peerId,
      dimension: this.adapter.world.currentDimension,
      time: this.adapter.getTime(),
      dayCount: this.adapter.getDayCount(),
      weather: this.adapter.getWeather(),
      spawn: this.adapter.getSpawnPoint(),
      dimensionDeltas: this.adapter.world.exportDeltaPairs(),
      chests: this.adapter.exportChests(),
      furnaces: this.adapter.exportFurnaces(),
      brewingStands: this.adapter.exportBrewing(),
      levers: this.adapter.exportLevers(),
      dragonDefeated: this.adapter.getDragonDefeated?.() ?? false,
      droppedItems: this.adapter.exportDroppedItems?.() ?? [],
      _to: pkt.peerId
    });

    if (isNew) {
      // Notify everyone else only on fresh join so network handoff reconnects stay silent
      this.sendPacket({
        v: 1,
        t: 'peer_join',
        peer: summary
      });
      this.onChatMessage?.('Server', `§e${summary.name} joined the game`, 'system');
    }
    this.onPeerListChanged?.(this.getSortedPeers());
  }

  private handleWelcome(pkt: Extract<NetPacket, { t: 'welcome' }>) {
    if (pkt.peerId !== this.peerId || this.isHost) return;

    this.hostId = pkt.hostId;
    this.roomCode = pkt.roomCode;
    this.worldSeed = pkt.seed;
    this.worldType = pkt.worldType;
    this.worldName = pkt.worldName;
    this.pvpEnabled = pkt.pvp;

    this.peers.clear();
    for (const p of pkt.peers) {
      this.peers.set(p.peerId, p);
    }
    if (!this.peers.has(this.peerId)) {
      this.peers.set(this.peerId, {
        peerId: this.peerId,
        name: this.playerName,
        colorIndex: this.allocateColorIndex(),
        isHost: false,
        joinedAt: Date.now(),
        pingMs: 0,
        dimension: 'overworld',
        gameMode: 'survival',
        sneaking: false,
        health: 20
      });
    }

    this.clearJoinTimers();

    const resolve = this.joinResolve;
    this.joinResolve = null;
    this.joinReject = null;

    this.onPeerListChanged?.(this.getSortedPeers());

    resolve?.({
      roomCode: pkt.roomCode,
      seed: pkt.seed,
      worldType: pkt.worldType,
      worldName: pkt.worldName,
      pvp: pkt.pvp,
      hostId: pkt.hostId,
      peerId: pkt.peerId
    });
  }

  private isRemoteEditAllowed(peerId: string, dim: WorkerDimension, x: number, y: number, z: number): boolean {
    if (!this.isHost) return true;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      return false;
    }
    const pose = this.remotePoses.get(peerId);
    if (!pose) {
      return this.peers.has(peerId);
    }
    if (pose.dim !== dim) {
      return false;
    }
    const maxReach = pose.gm === 'creative' ? this.maxCreativeEditReach : this.maxSurvivalEditReach;
    const dx = x + 0.5 - pose.x;
    const dy = y + 0.5 - (pose.y + 1.0);
    const dz = z + 0.5 - pose.z;
    return dx * dx + dy * dy + dz * dz <= maxReach * maxReach;
  }

  private isRemoteContainerSyncAllowed(
    peerId: string,
    kind: ContainerSyncKind,
    key: string,
    data: any
  ): boolean {
    if (!this.isHost) return true;
    const match = /^(overworld|nether|end):(-?\d+),(-?\d+),(-?\d+)$/.exec(key);
    const pose = this.remotePoses.get(peerId);
    if (!match || !pose || Date.now() - pose.updatedAt > 5000) return false;
    const dim = match[1] as WorkerDimension;
    const x = Number(match[2]);
    const y = Number(match[3]);
    const z = Number(match[4]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || pose.dim !== dim) return false;
    const dx = x + 0.5 - pose.x;
    const dy = y + 0.5 - (pose.y + 1.0);
    const dz = z + 0.5 - pose.z;
    if (dx * dx + dy * dy + dz * dz > 6.5 * 6.5) return false;

    const expectedBlock =
      kind === 'chest'
        ? Block.CHEST
        : kind === 'furnace'
          ? Block.FURNACE
          : kind === 'brewing'
            ? Block.BREWING_STAND
            : Block.LEVER;
    const actualBlock = this.adapter?.world.getBlockInDimension(dim, x, y, z);
    return actualBlock === expectedBlock || (data == null && actualBlock === Block.AIR);
  }

  private recordEditViolation(peerId: string): boolean {
    const now = Date.now();
    let entry = this.editViolations.get(peerId);
    if (!entry || now - entry.windowStart > 30_000) {
      entry = { count: 0, windowStart: now };
      this.editViolations.set(peerId, entry);
    }
    entry.count++;
    if (this.isHost && entry.count >= 12) {
      this.editViolations.delete(peerId);
      this.kickPeer(peerId, 'Invalid block edit reach');
      return true;
    }
    return false;
  }

  private removePeerInternal(peerId: string, reason?: string, relayNewHostId?: string) {
    const existing = this.peers.get(peerId);
    this.peers.delete(peerId);
    this.remotePoses.delete(peerId);
    this.lastWelcomeSentMs.delete(peerId);
    this.editViolations.delete(peerId);

    if (existing) {
      this.onChatMessage?.('Server', `§e${existing.name} left the game`, 'system');
      this.onPeerRemoved?.(peerId, existing.name, reason);
    }

    if (peerId === this.hostId) {
      const nextHostId = relayNewHostId || this.pickDeterministicNextHost();
      if (nextHostId) {
        this.hostId = nextHostId;
        const candidate = this.peers.get(nextHostId);
        if (candidate) candidate.isHost = true;
        if (nextHostId === this.peerId && !this.isHost) {
          this.promoteToHost();
        }
      }
    }

    this.onPeerListChanged?.(this.getSortedPeers());
  }

  private pickDeterministicNextHost(): string | null {
    const sorted = this.getSortedPeers();
    return sorted[0]?.peerId || null;
  }

  private promoteToHost() {
    this.isHost = true;
    this.hostId = this.peerId;
    const self = this.peers.get(this.peerId);
    if (self) self.isHost = true;
    for (const p of this.peers.values()) {
      p.isHost = p.peerId === this.peerId;
    }
    if (this.adapter) {
      this.adapter.world.fluidSimulator.enabled = true;
    }
    this.onChatMessage?.('Server', `§e${this.playerName} is now the room host`, 'system');
    this.sendPacket({
      v: 1,
      t: 'host_migrate',
      newHostId: this.peerId,
      peers: this.getSortedPeers()
    });
    this.onBecameHost?.();
    this.onPeerListChanged?.(this.getSortedPeers());
  }

  private processWorldPacket(pkt: NetPacket) {
    const adapter = this.adapter;
    if (!adapter) return;

    switch (pkt.t) {
      case 'world_snapshot': {
        if (this.isHost || (this.hostId && pkt.hostId !== this.hostId)) return;
        adapter.world.applyDeltaPairs(pkt.dimensionDeltas);
        adapter.setTime(pkt.time, pkt.dayCount);
        adapter.setWeather(pkt.weather);
        adapter.importChests(pkt.chests);
        adapter.importFurnaces(pkt.furnaces);
        adapter.importBrewing(pkt.brewingStands);
        adapter.importLevers(pkt.levers);
        if (pkt.dragonDefeated !== undefined) {
          adapter.setDragonDefeated?.(pkt.dragonDefeated);
        }
        adapter.importDroppedItems?.(pkt.droppedItems ?? []);
        this.onWorldSnapshotApplied?.(pkt);
        return;
      }
      case 'player_state': {
        if (pkt.peerId === this.peerId) return;
        const pose: RemotePlayerPose = {
          peerId: pkt.peerId,
          x: pkt.x,
          y: pkt.y,
          z: pkt.z,
          yaw: pkt.yaw,
          pitch: pkt.pitch,
          vx: pkt.vx,
          vy: pkt.vy,
          vz: pkt.vz,
          dim: pkt.dim,
          sneaking: pkt.sneaking,
          sprinting: pkt.sprinting,
          swinging: pkt.swinging,
          ...(pkt.flying ? { flying: true } : {}),
          ...(pkt.swimming ? { swimming: true } : {}),
          held: pkt.held,
          armor: pkt.armor,
          health: pkt.health,
          gm: pkt.gm,
          updatedAt: Date.now()
        };
        this.remotePoses.set(pkt.peerId, pose);
        const summary = this.peers.get(pkt.peerId);
        if (summary) {
          summary.dimension = pkt.dim;
          summary.sneaking = pkt.sneaking;
          summary.health = pkt.health;
          summary.gameMode = pkt.gm;
        }
        this.onRemotePose?.(pose, summary);
        return;
      }
      case 'emote': {
        if (pkt.peerId === this.peerId) return;
        const senderName = this.peers.get(pkt.peerId)?.name || 'Friend';
        this.onRemoteEmote?.(pkt.peerId, senderName, pkt.emote, pkt.x, pkt.y, pkt.z);
        return;
      }
      case 'block_set': {
        if (pkt.peerId === this.peerId) return;
        if (this.isHost) {
          if (!this.isRemoteEditAllowed(pkt.peerId, pkt.dim, pkt.x, pkt.y, pkt.z)) {
            this.recordEditViolation(pkt.peerId);
            return;
          }
        } else if (pkt.peerId !== this.hostId) {
          // Guests only apply edits the host accepted and rebroadcast.
          return;
        }
        const prev = adapter.world.getBlock(pkt.x, pkt.y, pkt.z);
        adapter.world.setBlockInDimension(pkt.dim, pkt.x, pkt.y, pkt.z, pkt.block, { isRemote: true });
        this.onRemoteBlockFx?.(pkt.dim, pkt.x, pkt.y, pkt.z, pkt.block, pkt.fx, pkt.prevBlock ?? prev);
        if (this.isHost) {
          this.sendPacket({ ...pkt, peerId: this.peerId });
        }
        return;
      }
      case 'block_batch': {
        if (pkt.peerId === this.peerId) return;
        let edits = pkt.edits;
        if (this.isHost) {
          edits = pkt.edits.filter((e) => this.isRemoteEditAllowed(pkt.peerId, pkt.dim, e.x, e.y, e.z));
          if (edits.length < pkt.edits.length) {
            this.recordEditViolation(pkt.peerId);
          }
          if (edits.length === 0) return;
        } else if (pkt.peerId !== this.hostId) {
          // Guests only apply batches the host accepted and rebroadcast.
          return;
        }
        adapter.world.setBlocksBatchInDimension(pkt.dim, edits, { isRemote: true });
        if (this.isHost) {
          this.sendPacket({ ...pkt, peerId: this.peerId, edits });
        }
        return;
      }
      case 'time_weather': {
        if (this.isHost || (this.hostId && pkt.peerId && pkt.peerId !== this.hostId)) return;
        adapter.setTime(pkt.time, pkt.dayCount);
        adapter.setWeather(pkt.weather);
        if (pkt.pvp !== undefined) {
          this.pvpEnabled = pkt.pvp;
        }
        if (pkt.sleeper) {
          this.onChatMessage?.('Server', `§e${pkt.sleeper} slept through the night`, 'system');
        }
        return;
      }
      case 'container_sync': {
        if (pkt.peerId === this.peerId) return;
        if (this.isHost) {
          if (!this.isRemoteContainerSyncAllowed(pkt.peerId, pkt.kind, pkt.key, pkt.data)) return;
        } else if (pkt.peerId !== this.hostId) {
          return;
        }
        if (pkt.kind === 'chest') adapter.applyChestSync?.(pkt.key, pkt.data);
        else if (pkt.kind === 'furnace') adapter.applyFurnaceSync?.(pkt.key, pkt.data);
        else if (pkt.kind === 'brewing') adapter.applyBrewingSync?.(pkt.key, pkt.data);
        else if (pkt.kind === 'lever') adapter.applyLeverSync?.(pkt.key, Boolean(pkt.data));
        if (this.isHost) {
          this.sendPacket({ ...pkt, peerId: this.peerId });
        }
        return;
      }
      case 'mob_snapshot': {
        if (this.isHost) return;
        this.onMobSnapshot?.(pkt.dim, pkt.mobs);
        return;
      }
      case 'mob_hit': {
        if (!this.isHost) return;
        const pose = this.remotePoses.get(pkt.peerId);
        if (
          !pose ||
          Date.now() - pose.updatedAt > 5000 ||
          !this.validateRemoteMobHit?.(pkt.peerId, pkt.mobId, pkt.damage, pose)
        ) {
          return;
        }
        this.onMobHitRequest?.(pkt.peerId, pkt.mobId, pkt.damage, pkt.kx, pkt.ky, pkt.kz);
        return;
      }
      case 'item_spawn': {
        if (pkt.peerId === this.peerId) return;
        if (this.isHost) {
          if (pkt.status !== 'request') return;
          const pose = this.remotePoses.get(pkt.peerId);
          if (
            !pose ||
            Date.now() - pose.updatedAt > 5000 ||
            !this.validateRemoteItemSpawn?.(pkt, pose)
          ) {
            this.sendPacket({
              ...pkt,
              peerId: this.peerId,
              status: 'rejected',
              _to: pkt.peerId
            });
            return;
          }
          const approved = { ...pkt, peerId: this.peerId, status: 'accepted' as const };
          this.onItemSpawn?.(approved);
          this.sendPacket(approved);
        } else if (pkt.peerId === this.hostId) {
          if (pkt.status === 'accepted') this.onItemSpawn?.(pkt);
          else if (pkt.status === 'rejected' && pkt._to === this.peerId) {
            this.onItemSpawnRejected?.(pkt.itemUid);
          }
        }
        return;
      }
      case 'item_pickup': {
        if (pkt.peerId === this.peerId) return;
        if (this.isHost) {
          // Guests may request a pickup, but only the host can publish an accepted grant.
          if (pkt.status === 'accepted') return;
          const pose = this.remotePoses.get(pkt.peerId);
          const grant = pose
            ? this.resolveRemoteItemPickup?.(pkt.peerId, pkt.itemUid, pose) ?? null
            : null;
          if (!grant) return;
          this.onItemPickup?.(pkt.peerId, pkt.itemUid);
          this.sendPacket({
            v: 1,
            t: 'item_pickup',
            peerId: this.peerId,
            itemUid: pkt.itemUid,
            status: 'accepted',
            pickedUpBy: pkt.peerId,
            item: grant
          });
        } else if (pkt.peerId === this.hostId && pkt.status === 'accepted') {
          this.onItemPickup?.(pkt.pickedUpBy ?? '', pkt.itemUid, pkt.item);
        }
        return;
      }
      case 'player_damage': {
        if (pkt.targetPeerId === this.peerId && this.pvpEnabled) {
          this.onPlayerDamage?.(pkt.damage, pkt.attackerId, pkt.kx, pkt.ky, pkt.kz);
        }
        return;
      }
      case 'tnt_prime': {
        if (pkt.peerId === this.peerId) return;
        this.onRemoteTntPrime?.(pkt.dim, pkt.x, pkt.y, pkt.z);
        return;
      }
    }
  }

  public dispose() {
    this.stopTimers();
    this.clearJoinTimers();
    if (this.joinReject) {
      const rej = this.joinReject;
      this.joinResolve = null;
      this.joinReject = null;
      rej(new Error('Multiplayer session closed'));
    }

    if (this.adapter) {
      this.adapter.world.onLocalBlockEdit = null;
      this.adapter.world.onLocalBlocksBatch = null;
      this.adapter.world.fluidSimulator.enabled = true;
      this.adapter = null;
    }

    if (this.isActive && this.transport?.isConnected) {
      this.transport.send({
        v: 1,
        t: 'peer_leave',
        peerId: this.peerId,
        reason: 'left room'
      });
    }

    for (const unsub of this.unsubTransport) unsub();
    this.unsubTransport = [];
    this.transport?.close();
    this.transport = null;

    this.queuedUntilReady.length = 0;
    this.peers.clear();
    this.remotePoses.clear();
    this.lastWelcomeSentMs.clear();
    this.editViolations.clear();
    this.wasConnectedOnce = false;
    this.isActive = false;
    this.isHost = false;
    this.isWorldReady = false;
    this.hostId = '';
    this.roomCode = '';
    this.pingMs = 0;
    this.sessionStartedAt = 0;
    this.rttSamples = [];
    this.txPerSec = 0;
    this.rxPerSec = 0;
    this.lastPoseSignature = '';
  }
}
