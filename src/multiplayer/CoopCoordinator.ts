import * as THREE from 'three';
import { TextureAtlas } from '../textures/TextureAtlas';
import { SoundManager } from '../audio/SoundManager';
import { World } from '../world/World';
import { TerrainGenerator } from '../world/TerrainGenerator';
import { WorkerDimension } from '../world/ChunkWorker';
import { Block, BLOCK_DEFS, ITEM_DEFS } from '../world/BlockTypes';
import { Player } from '../player/Player';
import { Inventory } from '../gameplay/Inventory';
import { BlockInteraction } from '../gameplay/BlockInteraction';
import { DayNightCycle } from '../gameplay/DayNightCycle';
import { MobManager } from '../entities/MobManager';
import { ChestManager } from '../gameplay/ChestManager';
import { FurnaceManager } from '../gameplay/FurnaceManager';
import { BrewingManager } from '../gameplay/BrewingManager';
import { RedstoneManager } from '../gameplay/RedstoneManager';
import { WeatherSystem } from '../gameplay/WeatherSystem';
import { HUD } from '../ui/HUD';
import { PauseMenu } from '../ui/PauseMenu';
import { MainMenu, WorldSaveMetadata } from '../ui/MainMenu';
import { Chat } from '../gameplay/Chat';
import { ChestGUI } from '../ui/ChestGUI';
import { FurnaceGUI } from '../ui/FurnaceGUI';
import { BrewingGUI } from '../ui/BrewingGUI';
import { buildShareUrl } from '../config/ShareLink';
import { GraphicsPreset, GraphicsVariant } from '../config/GraphicsSettings';
import { DroppedItemSnapshot, ItemPickupGrant, normalizeRoomCode, generateRoomCode } from './Protocol';
import { RemotePlayerPose, SessionManager, WorldSyncAdapter } from './SessionManager';
import { RemotePlayerManager } from './RemotePlayerManager';
import { VoiceManager } from './VoiceManager';

export interface GameCoopHost {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly atlas: TextureAtlas;
  readonly world: World;
  readonly player: Player;
  readonly inventory: Inventory;
  readonly interaction: BlockInteraction;
  readonly mobManager: MobManager;
  readonly redstoneManager: RedstoneManager;
  readonly chestManager: ChestManager;
  readonly furnaceManager: FurnaceManager;
  readonly brewingManager: BrewingManager;
  readonly dayNight: DayNightCycle;
  readonly weatherSystem: WeatherSystem;
  readonly hud: HUD;
  readonly pauseMenu: PauseMenu;
  readonly mainMenu: MainMenu;
  readonly chat: Chat;
  readonly sounds: SoundManager;
  readonly chestGui: ChestGUI | null;
  readonly furnaceGui: FurnaceGUI | null;
  readonly brewingGui: BrewingGUI | null;
  readonly isInGame: boolean;
  readonly isBootReady: boolean;
  readonly bootPromise: Promise<void>;
  readonly currentWorldMeta: WorldSaveMetadata | null;
  readonly activeGraphicsPreset: GraphicsPreset;
  readonly activeGraphicsVariant: GraphicsVariant;
  readonly tempLookDir: THREE.Vector3;
  startWorld(meta: WorldSaveMetadata): Promise<void>;
  quitToTitle(): void;
  syncManagersDimension(dim: WorkerDimension): void;
}

export class CoopCoordinator {
  private readonly host: GameCoopHost;
  public multiplayer: SessionManager | null = null;
  public remotePlayers: RemotePlayerManager | null = null;
  public voice: VoiceManager | null = null;
  private activeCoopRelayUrl: string | undefined = undefined;
  private mobSyncTimer: number = 0;
  private coopHudSyncTimer: number = 0;
  private readonly coopPalette: readonly string[] = [
    '#38bdf8',
    '#4ade80',
    '#f472b6',
    '#facc15',
    '#a78bfa',
    '#fb923c',
    '#2dd4bf',
    '#f87171'
  ];

  constructor(host: GameCoopHost) {
    this.host = host;
  }

  public bindVoiceSession(session: SessionManager, remoteMgr: RemotePlayerManager): void {
    this.voice?.dispose();
    const voice = new VoiceManager();
    this.voice = voice;
    voice.onStateChanged = () => {
      let someoneActive = voice.micActive;
      for (const peer of session.peers.values()) {
        if (peer.peerId !== session.peerId) {
          const info = voice.getPeerVoiceInfo(peer.peerId);
          const speaking = Boolean(info?.speaking && !info?.muted);
          if (speaking) someoneActive = true;
          remoteMgr.setPeerVoiceState(peer.peerId, {
            micActive: Boolean(info?.micActive),
            speaking
          });
        }
      }
      this.host.sounds.setVoiceDucking(someoneActive && !voice.deafened);
      this.syncMenusAndHud();
    };
    voice.bindSession(session, () => this.host.sounds.ensureContext());
    session.onVoicePacket = (pkt) => voice.handlePacket(pkt);
  }

  public toggleMic(): void {
    if (!this.host.isInGame || !this.multiplayer?.isActive || !this.voice) return;
    void this.voice.toggleMic().then((enabled) => {
      if (this.voice?.micError && !enabled) {
        this.host.player?.showToast(this.voice.micError);
      } else {
        this.host.player?.showToast(enabled ? 'Live Mic ON' : 'Mic Muted');
      }
      this.syncMenusAndHud();
    });
  }

  public toggleSpeaker(): void {
    if (!this.host.isInGame || !this.multiplayer?.isActive || !this.voice) return;
    const deaf = this.voice.toggleDeafen();
    this.host.player?.showToast(deaf ? 'Squad Speaker Muted' : 'Squad Speaker ON');
    this.syncMenusAndHud();
  }

  public toggleVoiceMode(): void {
    if (!this.host.isInGame || !this.multiplayer?.isActive || !this.voice) return;
    const mode = this.voice.toggleChannelMode();
    this.host.player?.showToast(mode === 'squad' ? 'Voice: Team All' : 'Voice: 3D Proximity');
    this.syncMenusAndHud();
  }

  public wireGameplaySyncCallbacks(): void {
    this.host.world.onDimensionChanged = (dim) => {
      this.host.syncManagersDimension(dim);
    };
    this.host.chestManager.onChestChanged = (key, payload) => {
      this.multiplayer?.sendContainerSync('chest', key, payload);
    };
    this.host.furnaceManager.onFurnaceSynced = (key, data) => {
      this.multiplayer?.sendContainerSync('furnace', key, data);
    };
    this.host.brewingManager.onStandSynced = (key, data) => {
      this.multiplayer?.sendContainerSync('brewing', key, data);
    };
    this.host.redstoneManager.onLeverToggled = (key, active) => {
      this.multiplayer?.sendContainerSync('lever', key, active);
    };
    this.host.redstoneManager.onTntPrimed = (dim, x, y, z) => {
      this.multiplayer?.sendTntPrime(dim, x, y, z);
    };
    this.host.interaction.isMultiplayerGuest = Boolean(this.multiplayer?.isActive && !this.multiplayer.isHost);
    this.host.interaction.onAttackRemotePlayer = (origin, dir, maxDist, damage) => {
      if (!this.multiplayer?.isActive || !this.multiplayer.pvpEnabled || !this.remotePlayers) {
        return false;
      }
      const hit = this.remotePlayers.raycastPlayers(origin, dir, maxDist, this.host.world.currentDimension);
      if (!hit) return false;
      this.remotePlayers.triggerHurtFlash(hit.peerId);
      const kb = dir.clone().setY(0.32).normalize();
      this.multiplayer.sendPlayerDamage(hit.peerId, damage, kb.x, kb.y, kb.z);
      return true;
    };
    this.host.interaction.onNetworkMobHit = (mobId, dmg, kb) => {
      this.multiplayer?.sendMobHit(mobId, dmg, kb.x, kb.y, kb.z);
    };
    this.host.interaction.onNetworkItemSpawn = (item) => {
      this.multiplayer?.sendItemSpawn({
        itemUid: item.uid,
        id: item.id,
        count: item.count,
        x: item.position.x,
        y: item.position.y,
        z: item.position.z,
        vx: item.velocity.x,
        vy: item.velocity.y,
        vz: item.velocity.z,
        dur: item.durability,
        maxDur: item.maxDurability,
        ench: item.enchantments,
        dim: this.host.world.currentDimension
      });
    };
    this.host.interaction.onNetworkItemPickup = (itemUid) => {
      this.multiplayer?.sendItemPickup(itemUid);
    };
  }

  public createWorldSyncAdapter(): WorldSyncAdapter {
    return {
      world: this.host.world,
      getTime: () => this.host.dayNight.time,
      getDayCount: () => this.host.dayNight.dayCount,
      setTime: (time, dayCount) => {
        this.host.dayNight.setTime(time);
        if (dayCount !== undefined) this.host.dayNight.dayCount = dayCount;
      },
      getWeather: () => this.host.weatherSystem.weatherType,
      setWeather: (weather) => this.host.weatherSystem.setWeather(weather),
      getSpawnPoint: () => [
        Number(this.host.player.position.x.toFixed(2)),
        Number(this.host.player.position.y.toFixed(2)),
        Number(this.host.player.position.z.toFixed(2))
      ],
      exportChests: () => this.host.chestManager.serialize(),
      importChests: (data) => {
        this.host.chestManager.deserialize(data as Parameters<ChestManager['deserialize']>[0]);
        if (this.host.chestGui?.isOpen) this.host.chestGui.render();
      },
      applyChestSync: (key, data) => {
        this.host.chestManager.applyRemoteChest(key, data);
        if (this.host.chestGui?.isOpen) this.host.chestGui.render();
      },
      exportFurnaces: () => this.host.furnaceManager.serialize(),
      importFurnaces: (data) => {
        this.host.furnaceManager.deserialize(data);
        if (this.host.furnaceGui?.isOpen) this.host.furnaceGui.render();
      },
      applyFurnaceSync: (key, data) => {
        this.host.furnaceManager.applyRemoteFurnace(key, data);
        if (this.host.furnaceGui?.isOpen) this.host.furnaceGui.render();
      },
      exportBrewing: () => this.host.brewingManager.serialize(),
      importBrewing: (data) => {
        this.host.brewingManager.deserialize(data as Parameters<BrewingManager['deserialize']>[0]);
        if (this.host.brewingGui?.isOpen) this.host.brewingGui.render();
      },
      applyBrewingSync: (key, data) => {
        this.host.brewingManager.applyRemoteStand(key, data);
        if (this.host.brewingGui?.isOpen) this.host.brewingGui.render();
      },
      exportLevers: () => this.host.redstoneManager.serializeLevers(),
      importLevers: (levers) => this.host.redstoneManager.loadLevers(levers),
      applyLeverSync: (key, active) => this.host.redstoneManager.applyRemoteLever(key, active),
      exportDroppedItems: (): DroppedItemSnapshot[] =>
        this.host.interaction.itemEntities
          .filter((item) => item.isAlive && item.count > 0)
          .slice(0, 512)
          .map((item) => ({
            itemUid: item.uid,
            id: item.id,
            count: item.count,
            pos: [item.position.x, item.position.y, item.position.z] as [number, number, number],
            velocity: [item.velocity.x, item.velocity.y, item.velocity.z] as [number, number, number],
            age: item.age,
            ...(item.durability !== undefined ? { durability: item.durability } : {}),
            ...(item.maxDurability !== undefined ? { maxDurability: item.maxDurability } : {}),
            ...(item.enchantments ? { enchantments: [...item.enchantments] } : {})
          })),
      importDroppedItems: (items) => {
        for (const existing of [...this.host.interaction.itemEntities]) {
          this.host.interaction.removeDroppedItemByUid(existing.uid);
        }
        for (const item of items) {
          const spawned = this.host.interaction.spawnRemoteDroppedItem(
            item.itemUid,
            item.id,
            item.count,
            new THREE.Vector3(item.pos[0], item.pos[1], item.pos[2]),
            { x: item.velocity[0], y: item.velocity[1], z: item.velocity[2] },
            item.durability,
            item.maxDurability,
            item.enchantments
          );
          if (spawned) spawned.age = item.age;
        }
      },
      getDragonDefeated: () => this.host.mobManager.dragonDefeated,
      setDragonDefeated: (defeated) => {
        this.host.mobManager.dragonDefeated = defeated;
      }
    };
  }

  public triggerLocalEmote(emote: 'wave' | 'celebrate' | 'here'): void {
    if (!this.host.isInGame || this.host.pauseMenu.isPaused) return;
    if (this.host.player) {
      this.host.player.swingProgress = 0;
      this.host.player.isSwinging = true;
    }
    this.host.sounds.playClick();
    if (this.multiplayer?.isActive) {
      this.multiplayer.sendEmote(emote, this.host.player.position);
      const msg = emote === 'here' ? 'Pinged location!' : emote === 'celebrate' ? 'Cheered!' : 'Waved to friends!';
      this.host.player?.showToast(msg);
    }
  }

  public teleportToPeer(peerId: string): boolean {
    if (!this.multiplayer?.isActive) return false;
    const pose = this.multiplayer.remotePoses.get(peerId);
    if (!pose) {
      this.host.player?.showToast('Friend position not synced yet');
      return false;
    }
    const peer = this.multiplayer.peers.get(peerId);
    if (pose.dim !== this.host.world.currentDimension) {
      this.host.world.switchDimension(pose.dim);
      this.host.syncManagersDimension(this.host.world.currentDimension);
    }
    const tx = pose.x + 1.2;
    const tz = pose.z;
    this.host.world.generateImmediateSpawnArea(Math.floor(tx) >> 4, Math.floor(tz) >> 4);
    this.host.world.updateAroundPlayer(tx, tz, 0.016);
    const feet = this.host.world.getBlock(Math.floor(tx), Math.floor(pose.y), Math.floor(tz));
    const head = this.host.world.getBlock(Math.floor(tx), Math.floor(pose.y) + 1, Math.floor(tz));
    if (!BLOCK_DEFS[feet]?.solid && !BLOCK_DEFS[head]?.solid) {
      this.host.player.setPosition(tx, pose.y + 0.15, tz);
    } else {
      const safe = this.host.world.getSafeSpawnLocation(Math.floor(pose.x), Math.floor(pose.z));
      this.host.player.setPosition(safe.x + 0.5, safe.y + 0.25, safe.z + 0.5);
    }
    this.host.player.velocity.set(0, 0, 0);
    this.host.sounds.playClick();
    this.host.player.showToast(`Teleported to ${peer?.name || 'Friend'}`);
    return true;
  }

  public async hostFromMenu(opts: {
    playerName: string;
    worldMeta?: WorldSaveMetadata;
    pvp: boolean;
    relayUrl?: string;
    preferredMode?: 'creative' | 'survival';
  }): Promise<void> {
    if (!this.host.isBootReady) await this.host.bootPromise;
    this.teardown();
    const relayUrl = opts.relayUrl?.trim() || undefined;

    let targetMeta = opts.worldMeta;
    if (!targetMeta) {
      const mode = opts.preferredMode || 'creative';
      targetMeta = {
        id: `world_${Date.now()}`,
        name: mode === 'survival' ? `${opts.playerName}'s Survival` : `${opts.playerName}'s Hangout`,
        seed: Math.floor(Math.random() * 2147483647),
        gameMode: mode,
        worldType: 'default',
        lastPlayed: Date.now()
      };
      this.host.mainMenu.saveWorldToStorage(targetMeta);
    }

    this.host.mainMenu.closeMultiplayerModal();
    this.host.mainMenu.hideTitleScreen();
    await this.host.startWorld(targetMeta);

    const roomCode = generateRoomCode();
    const session = new SessionManager();
    const remoteMgr = new RemotePlayerManager(this.host.scene, this.host.atlas, (mat) => this.host.world.patchEntityMaterial(mat));
    this.multiplayer = session;
    this.remotePlayers = remoteMgr;
    this.activeCoopRelayUrl = relayUrl;
    this.host.chat.localPlayerName = opts.playerName;
    this.bindSessionCallbacks(session, remoteMgr);

    await session.startHost({
      roomCode,
      playerName: opts.playerName,
      seed: targetMeta.seed,
      worldType: targetMeta.worldType,
      worldName: targetMeta.name,
      pvp: opts.pvp,
      adapter: this.createWorldSyncAdapter(),
      connectOptions: relayUrl ? { relayUrl } : undefined
    });
    this.bindVoiceSession(session, remoteMgr);

    this.host.interaction.isMultiplayerGuest = false;
    this.host.mobManager.remoteGuestMode = false;
    this.syncMenusAndHud();
    const modeNote =
      session.activeTransportKind === 'websocket'
        ? '§bONLINE Relay§7'
        : session.activeTransportKind === 'webrtc' || session.activeTransportKind === 'internet'
          ? '§bONLINE Internet§7'
          : '§7LOCAL Tab (offline fallback)§7';
    this.host.chat.addMessage(`§aHosting Co-op Room §e${roomCode} §7[${modeNote}§7] (Share from Esc menu)`, true);
    this.host.player.showToast(`Co-op Room: ${roomCode}`);
  }

  public async hostFromCurrentWorld(): Promise<void> {
    const meta = this.host.currentWorldMeta;
    if (!this.host.isInGame || !meta) return;
    if (this.multiplayer?.isActive) {
      this.host.player.showToast(`Room active: ${this.multiplayer.roomCode}`);
      return;
    }
    const relayUrl = this.activeCoopRelayUrl || this.host.mainMenu.getPreferredRelayUrl();
    const roomCode = generateRoomCode();
    const playerName = this.host.mainMenu.getPreferredPlayerName();
    const session = new SessionManager();
    const remoteMgr = new RemotePlayerManager(this.host.scene, this.host.atlas, (mat) => this.host.world.patchEntityMaterial(mat));
    this.multiplayer = session;
    this.remotePlayers = remoteMgr;
    this.activeCoopRelayUrl = relayUrl;
    this.host.chat.localPlayerName = playerName;
    this.bindSessionCallbacks(session, remoteMgr);

    await session.startHost({
      roomCode,
      playerName,
      seed: meta.seed,
      worldType: meta.worldType,
      worldName: meta.name,
      pvp: false,
      adapter: this.createWorldSyncAdapter(),
      connectOptions: relayUrl ? { relayUrl } : undefined
    });
    this.bindVoiceSession(session, remoteMgr);

    this.host.interaction.isMultiplayerGuest = false;
    this.host.mobManager.remoteGuestMode = false;
    this.syncMenusAndHud();

    const url = this.buildInviteUrl(false);
    if (url && typeof navigator !== 'undefined') {
      void navigator.clipboard?.writeText(url).catch(() => {});
    }
    const modeNote =
      session.activeTransportKind === 'websocket'
        ? '§bONLINE Relay§7'
        : session.activeTransportKind === 'webrtc' || session.activeTransportKind === 'internet'
          ? '§bONLINE Internet§7'
          : '§7LOCAL Tab (offline fallback)§7';
    this.host.chat.addMessage(`§aOpened world to Co-op! Room Code: §e${roomCode} §7[${modeNote}§7]`, true);
    this.host.player.showToast(`Room ${roomCode} Ready`);
  }

  public async joinRoom(opts: { roomCode: string; playerName: string; relayUrl?: string }): Promise<void> {
    if (!this.host.isBootReady) await this.host.bootPromise;
    const normalizedCode = normalizeRoomCode(opts.roomCode);
    if (!normalizedCode) {
      throw new Error('Invalid room code. Use 6 uppercase letters/numbers (A-Z, 2-9).');
    }
    this.teardown();
    const relayUrl = opts.relayUrl?.trim() || undefined;

    const session = new SessionManager();
    this.multiplayer = session;
    this.host.chat.localPlayerName = opts.playerName;

    const welcome = await session.joinRoom({
      roomCode: normalizedCode,
      playerName: opts.playerName,
      connectOptions: { relayUrl }
    });

    this.host.mainMenu.closeMultiplayerModal();
    this.host.mainMenu.hideTitleScreen();

    const guestMeta: WorldSaveMetadata = {
      id: '__coop_guest__',
      name: welcome.worldName || 'Co-op World',
      seed: welcome.seed,
      gameMode: 'survival',
      worldType: welcome.worldType,
      lastPlayed: Date.now()
    };

    await this.host.startWorld(guestMeta);
    this.activeCoopRelayUrl = relayUrl;

    const remoteMgr = new RemotePlayerManager(this.host.scene, this.host.atlas, (mat) => this.host.world.patchEntityMaterial(mat));
    this.remotePlayers = remoteMgr;
    this.bindSessionCallbacks(session, remoteMgr);
    this.bindVoiceSession(session, remoteMgr);

    this.host.mobManager.remoteGuestMode = !session.isHost;
    this.host.interaction.isMultiplayerGuest = !session.isHost;

    session.bindGuestWorldAdapter(this.createWorldSyncAdapter());
    this.syncMenusAndHud();
    const modeNote =
      session.activeTransportKind === 'websocket' ||
      session.activeTransportKind === 'webrtc' ||
      session.activeTransportKind === 'internet'
        ? '§bONLINE'
        : '§7LOCAL Tab';
    this.host.chat.addMessage(`§aJoined Co-op Room §e${welcome.roomCode} §7[${modeNote}§7]`, true);
    this.host.player.showToast(`Joined Room ${welcome.roomCode}`);
  }

  private bindSessionCallbacks(session: SessionManager, remoteMgr: RemotePlayerManager): void {
    session.onChatMessage = (sender, text, kind) => {
      if (kind === 'chat') {
        this.host.chat.addMessage(`<${sender}> ${text}`);
      } else {
        this.host.chat.addMessage(text, true);
      }
    };
    session.onPeerListChanged = () => {
      this.voice?.syncPeers(session.getSortedPeers(), session.peerId);
      this.syncMenusAndHud();
    };
    session.onRemotePose = (pose, summary) => {
      remoteMgr.upsertPose(pose, summary);
    };
    session.onRemoteEmote = (peerId, name, emote) => {
      remoteMgr.triggerEmote(peerId, emote);
      const action = emote === 'here' ? 'pinged location!' : emote === 'celebrate' ? 'cheered!' : 'waved!';
      this.host.chat.addMessage(`§b${name} ${action}`, true);
    };
    session.onPeerRemoved = (peerId) => {
      remoteMgr.removePeer(peerId);
      this.voice?.removePeer(peerId);
      this.syncMenusAndHud();
    };
    session.onRemoteBlockFx = (dim, x, y, z, block, fx, prevBlock) => {
      if (dim !== this.host.world.currentDimension || !this.host.isInGame) return;
      const pos = new THREE.Vector3(x, y, z);
      if (fx === 'break' || block === Block.AIR) {
        this.host.interaction.spawnBlockParticles(pos, prevBlock ?? Block.STONE);
        this.host.sounds.playBreak('stone');
      } else {
        this.host.sounds.playPlace('stone');
      }
    };
    session.onRemoteTntPrime = (dim, x, y, z) => {
      if (dim === this.host.world.currentDimension) {
        this.host.redstoneManager.primeTNT(x, y, z, 3.0, true);
      }
    };
    session.onMobSnapshot = (dim, mobs) => {
      this.host.mobManager.applyMobSnapshot(dim, mobs);
    };
    session.validateRemoteMobHit = (_peerId, mobId, damage, pose: RemotePlayerPose) => {
      if (
        pose.dim !== this.host.world.currentDimension ||
        damage <= 0 ||
        damage > 30
      ) {
        return false;
      }
      const mob = this.host.mobManager.findMobById(mobId);
      if (!mob?.isAlive) return false;
      const dx = mob.position.x - pose.x;
      const dy = mob.position.y - (pose.y + 0.8);
      const dz = mob.position.z - pose.z;
      return dx * dx + dy * dy + dz * dz <= 4.8 * 4.8;
    };
    session.onMobHitRequest = (_peerId, mobId, damage, kx, ky, kz) => {
      const mob = this.host.mobManager.findMobById(mobId);
      if (!mob?.isAlive) return;
      const knockback = new THREE.Vector3(kx, ky, kz).clampLength(0, 1.5);
      mob.takeDamage(Math.min(30, Math.max(0, damage)), knockback);
    };
    session.onItemSpawn = (pkt) => {
      if (pkt.dim !== this.host.world.currentDimension) return;
      this.host.interaction.spawnRemoteDroppedItem(
        pkt.itemUid,
        pkt.id,
        pkt.count,
        new THREE.Vector3(pkt.x, pkt.y, pkt.z),
        pkt.vx !== undefined ? { x: pkt.vx, y: pkt.vy ?? 0, z: pkt.vz ?? 0 } : undefined,
        pkt.dur,
        pkt.maxDur,
        pkt.ench
      );
    };
    session.onItemSpawnRejected = (itemUid) => {
      this.host.interaction.removeDroppedItemByUid(itemUid);
    };
    session.validateRemoteItemSpawn = (pkt, pose: RemotePlayerPose) => {
      if (
        Date.now() - pose.updatedAt > 5000 ||
        pose.dim !== this.host.world.currentDimension ||
        pkt.dim !== pose.dim ||
        !Number.isInteger(pkt.id) ||
        pkt.id <= 0 ||
        pkt.count <= 0 ||
        pkt.count > (ITEM_DEFS[pkt.id]?.maxStack ?? 64) ||
        (!BLOCK_DEFS[pkt.id] && !ITEM_DEFS[pkt.id])
      ) {
        return false;
      }
      const dx = pkt.x - pose.x;
      const dy = pkt.y - (pose.y + 0.8);
      const dz = pkt.z - pose.z;
      const maxReach = pose.gm === 'creative' ? 26 : 16;
      return dx * dx + dy * dy + dz * dz <= maxReach * maxReach;
    };
    session.onItemPickup = (pickedUpBy, itemUid, grant) => {
      this.host.interaction.removeDroppedItemByUid(itemUid);
      if (pickedUpBy !== session.peerId || !grant) return;
      const added = this.host.inventory.addItem(
        grant.id,
        grant.count,
        grant.durability,
        grant.maxDurability,
        grant.enchantments
      );
      if (!added) {
        // Inventory space can change while the request is in flight; return the grant to the world.
        this.host.interaction.spawnDroppedItem(
          grant.id,
          grant.count,
          new THREE.Vector3(
            this.host.player.position.x,
            this.host.player.position.y + 0.5,
            this.host.player.position.z
          ),
          grant.durability,
          grant.maxDurability,
          grant.enchantments
        );
        this.host.player.showToast('Inventory full');
      }
    };
    session.resolveRemoteItemPickup = (_peerId, itemUid, pose: RemotePlayerPose): ItemPickupGrant | null => {
      if (Date.now() - pose.updatedAt > 5000 || pose.dim !== this.host.world.currentDimension) return null;
      const item = this.host.interaction.itemEntities.find((entry) => entry.uid === itemUid && entry.isAlive);
      if (!item) return null;
      const dx = item.position.x - pose.x;
      const dy = item.position.y - (pose.y + 0.8);
      const dz = item.position.z - pose.z;
      // The local request triggers inside 0.9 blocks; allow item simulation drift on the host.
      if (dx * dx + dy * dy + dz * dz >= 2.5 * 2.5) return null;
      return {
        id: item.id,
        count: item.count,
        ...(item.durability !== undefined ? { durability: item.durability } : {}),
        ...(item.maxDurability !== undefined ? { maxDurability: item.maxDurability } : {}),
        ...(item.enchantments ? { enchantments: item.enchantments.map((enchantment) => ({ ...enchantment })) } : {})
      };
    };
    session.onPlayerDamage = (dmg, _attackerId, kx, ky, kz) => {
      if (this.host.player.isDead) return;
      this.host.player.takeDamage(dmg);
      this.host.player.velocity.x += kx * 7.5;
      this.host.player.velocity.y += Math.max(2.5, ky * 5.0);
      this.host.player.velocity.z += kz * 7.5;
      this.host.sounds.playCritHit();
    };
    session.onWorldSnapshotApplied = (snap) => {
      if (snap.dimension !== this.host.world.currentDimension) {
        this.host.world.switchDimension(snap.dimension);
      }
      const [sx, sy, sz] = snap.spawn;
      const scx = Math.floor(sx) >> 4;
      const scz = Math.floor(sz) >> 4;
      let missingSpawnChunk = false;
      for (let dx = -1; dx <= 1 && !missingSpawnChunk; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          if (!this.host.world.getChunk(scx + dx, scz + dz)) {
            missingSpawnChunk = true;
            break;
          }
        }
      }
      if (missingSpawnChunk) {
        this.host.world.generateImmediateSpawnArea(scx, scz);
      }
      this.host.world.updateAroundPlayer(sx, sz, 0.016);

      const offsets: [number, number][] = [
        [1.5, 0],
        [-1.5, 0],
        [0, 1.5],
        [0, -1.5],
        [1.5, 1.5],
        [-1.5, 1.5],
        [1.5, -1.5],
        [-1.5, -1.5],
        [2.5, 0],
        [0, 0]
      ];
      let spawnX = sx + 1.5;
      let spawnY = Math.round(sy);
      let spawnZ = sz;
      let foundPocket = false;
      const refY = Math.max(2, Math.min(TerrainGenerator.CHUNK_HEIGHT - 4, Math.round(sy)));
      for (const [ox, oz] of offsets) {
        const candX = Math.floor(sx + ox);
        const candZ = Math.floor(sz + oz);
        for (let y = refY + 3; y >= Math.max(2, refY - 5); y--) {
          const ground = this.host.world.getBlock(candX, y - 1, candZ);
          const feet = this.host.world.getBlock(candX, y, candZ);
          const head = this.host.world.getBlock(candX, y + 1, candZ);
          if (
            ground !== Block.AIR &&
            ground !== Block.WATER &&
            ground !== Block.LAVA &&
            BLOCK_DEFS[ground]?.solid &&
            feet !== Block.WATER &&
            feet !== Block.LAVA &&
            !BLOCK_DEFS[feet]?.solid &&
            head !== Block.WATER &&
            head !== Block.LAVA &&
            !BLOCK_DEFS[head]?.solid
          ) {
            spawnX = candX + 0.5;
            spawnY = y + 0.15;
            spawnZ = candZ + 0.5;
            foundPocket = true;
            break;
          }
        }
        if (foundPocket) break;
      }
      if (!foundPocket) {
        const safe = this.host.world.getSafeSpawnLocation(Math.floor(sx + 1.5), Math.floor(sz));
        spawnX = safe.x + 0.5;
        spawnY = safe.y + 0.25;
        spawnZ = safe.z + 0.5;
      }
      this.host.player.setPosition(spawnX, spawnY, spawnZ);

      if (this.host.chestGui?.isOpen) this.host.chestGui.render();
      if (this.host.furnaceGui?.isOpen) this.host.furnaceGui.render();
      if (this.host.brewingGui?.isOpen) this.host.brewingGui.render();
    };
    session.onBecameHost = () => {
      this.host.mobManager.remoteGuestMode = false;
      this.host.interaction.isMultiplayerGuest = false;
      this.syncMenusAndHud();
      this.host.player.showToast('You are now the Room Host!');
    };
    session.onKicked = (reason) => {
      this.host.quitToTitle();
      this.host.mainMenu.openMultiplayerModal(undefined, undefined, reason);
    };
    session.onStatusChanged = () => {
      this.syncMenusAndHud();
    };
    session.onReconnected = () => {
      this.voice?.handleNetworkChange();
      this.syncMenusAndHud();
      this.host.player?.showToast('Reconnected to Room!');
    };
  }

  public tick(dt: number): void {
    const session = this.multiplayer;
    if (!session || !session.isActive) return;

    const heldId = this.host.inventory.getSelectedItem()?.id || 0;
    const armor: [number, number, number, number] = [
      this.host.inventory.getArmorSlot(0)?.id ?? -1,
      this.host.inventory.getArmorSlot(1)?.id ?? -1,
      this.host.inventory.getArmorSlot(2)?.id ?? -1,
      this.host.inventory.getArmorSlot(3)?.id ?? -1
    ];

    session.sendPlayerState({
      x: this.host.player.position.x,
      y: this.host.player.position.y,
      z: this.host.player.position.z,
      yaw: this.host.player.yaw,
      pitch: this.host.player.pitch,
      vx: this.host.player.velocity.x,
      vy: this.host.player.velocity.y,
      vz: this.host.player.velocity.z,
      dim: this.host.world.currentDimension,
      sneaking: this.host.player.isSneaking,
      sprinting: this.host.player.isSprinting,
      swinging: this.host.player.isSwinging,
      flying: this.host.player.isFlying,
      swimming: this.host.player.isInWater,
      held: heldId,
      armor,
      health: this.host.player.health,
      gm: this.host.player.gameMode
    });

    if (this.voice) {
      this.host.tempLookDir.set(0, 0, -1).applyQuaternion(this.host.camera.quaternion);
      this.voice.updateSpatial(
        this.host.player.position,
        this.host.tempLookDir,
        this.host.world.currentDimension,
        session.remotePoses
      );
    }

    if (session.isHost) {
      this.mobSyncTimer += dt;
      if (this.mobSyncTimer >= 0.1) {
        this.mobSyncTimer = 0;
        const snap = this.host.mobManager.exportMobSnapshot(this.host.world.currentDimension, 16);
        session.sendMobSnapshot(this.host.world.currentDimension, snap);
      }
    }

    this.coopHudSyncTimer += dt;
    if (this.coopHudSyncTimer >= 0.25) {
      this.coopHudSyncTimer = 0;
      this.syncMenusAndHud();
    }
  }

  public syncMenusAndHud(): void {
    const session = this.multiplayer;
    if (!session || !session.isActive) {
      this.host.hud.updateCoopStatus(null);
      this.host.hud.updateVoiceStatus(null);
      this.host.pauseMenu.syncCoopState({ active: false });
      this.host.pauseMenu.syncVoiceState({ active: false });
      return;
    }
    const transport = session.activeTransportKind;
    this.host.hud.updateCoopStatus({
      active: true,
      roomCode: session.roomCode,
      peerCount: session.peers.size,
      pingMs: session.pingMs,
      transport,
      status: session.transportStatus
    });
    this.host.pauseMenu.syncCoopState({
      active: true,
      roomCode: session.roomCode,
      isHost: session.isHost,
      peerCount: session.peers.size,
      transport
    });
    if (this.voice) {
      const speakingNames = this.voice.getSpeakingNames(session.getSortedPeers(), session.peerId);
      this.host.hud.updateVoiceStatus({
        active: true,
        micActive: this.voice.micActive,
        deafened: this.voice.deafened,
        speaking: this.voice.localSpeaking,
        mode: this.voice.channelMode,
        speakingNames
      });
      this.host.pauseMenu.syncVoiceState({
        active: true,
        micActive: this.voice.micActive,
        deafened: this.voice.deafened,
        mode: this.voice.channelMode
      });
    } else {
      this.host.hud.updateVoiceStatus(null);
      this.host.pauseMenu.syncVoiceState({ active: false });
    }
  }

  public renderTabOverlay(visible: boolean): void {
    if (!visible || !this.multiplayer?.isActive) {
      this.host.hud.setTabListVisible(false);
      return;
    }
    const peers = this.multiplayer.getSortedPeers();
    const voiceStates: Record<string, { micActive: boolean; speaking: boolean; muted: boolean }> = {};
    if (this.voice) {
      for (const peer of peers) {
        if (peer.peerId === this.multiplayer.peerId) {
          voiceStates[peer.peerId] = {
            micActive: this.voice.micActive,
            speaking: this.voice.localSpeaking,
            muted: false
          };
        } else {
          const info = this.voice.getPeerVoiceInfo(peer.peerId);
          if (info) {
            voiceStates[peer.peerId] = {
              micActive: info.micActive,
              speaking: info.speaking,
              muted: info.muted
            };
          }
        }
      }
    }
    const peerPositions: Record<string, { x: number; y: number; z: number; dim: string }> = {};
    for (const [pid, pose] of this.multiplayer.remotePoses.entries()) {
      peerPositions[pid] = { x: pose.x, y: pose.y, z: pose.z, dim: pose.dim };
    }
    this.host.hud.setTabListVisible(true, {
      roomCode: this.multiplayer.roomCode,
      transport: this.multiplayer.activeTransportKind,
      peers,
      isHost: this.multiplayer.isHost,
      localPeerId: this.multiplayer.peerId,
      paletteColors: this.coopPalette,
      voiceStates,
      peerPositions,
      localPos: {
        x: this.host.player.position.x,
        y: this.host.player.position.y,
        z: this.host.player.position.z,
        dim: this.host.world.currentDimension
      },
      onTogglePeerMute: (peerId) => {
        this.voice?.togglePeerMute(peerId);
        this.renderTabOverlay(true);
      },
      onKick: (peerId) => {
        this.multiplayer?.kickPeer(peerId, 'Removed by host');
        this.renderTabOverlay(true);
      },
      onTeleportToPeer: (peerId) => {
        if (this.teleportToPeer(peerId)) {
          this.renderTabOverlay(false);
        }
      },
      onCopyRoomCode: () => {
        const code = this.multiplayer?.roomCode || '';
        if (code && typeof navigator !== 'undefined') {
          void navigator.clipboard?.writeText(code).catch(() => {});
        }
        this.host.player?.showToast(`Copied Room ${code}`);
      },
      onSendEmote: (emote) => {
        this.triggerLocalEmote(emote);
        this.renderTabOverlay(false);
      }
    });
  }

  public buildInviteUrl(includeSeedWhenSolo: boolean): string | null {
    const meta = this.host.currentWorldMeta;
    if (!meta) return null;
    const baseHref =
      typeof window !== 'undefined' && typeof window.location?.href === 'string'
        ? window.location.href
        : 'https://minecraft-web-2nn.pages.dev/';
    const activeRoom = this.multiplayer?.isActive ? this.multiplayer.roomCode : undefined;
    if (!activeRoom && !includeSeedWhenSolo) return null;
    return buildShareUrl(
      baseHref,
      meta,
      this.host.activeGraphicsPreset,
      this.host.activeGraphicsVariant,
      activeRoom ? { room: activeRoom, relay: this.activeCoopRelayUrl } : undefined
    );
  }

  public teardown(): void {
    this.voice?.dispose();
    this.voice = null;
    this.host.sounds?.setVoiceDucking?.(false);
    this.remotePlayers?.dispose();
    this.remotePlayers = null;
    this.multiplayer?.dispose();
    this.multiplayer = null;
    this.activeCoopRelayUrl = undefined;
    if (this.host.mobManager) {
      this.host.mobManager.remoteGuestMode = false;
    }
    if (this.host.interaction) {
      this.host.interaction.isMultiplayerGuest = false;
    }
    this.host.hud?.setTabListVisible(false);
    this.host.hud?.updateCoopStatus(null);
    this.host.hud?.updateVoiceStatus(null);
    this.host.pauseMenu?.syncCoopState({ active: false });
    this.host.pauseMenu?.syncVoiceState({ active: false });
  }
}
