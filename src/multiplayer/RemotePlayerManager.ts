import * as THREE from 'three';
import { PlayerModel } from '../player/PlayerModel';
import { TextureAtlas } from '../textures/TextureAtlas';
import { WorkerDimension } from '../world/ChunkWorker';
import { PeerSummary } from './Protocol';
import { PLAYER_ACCENT_COLORS, RemotePlayerPose } from './SessionManager';

function lerpAngle(a: number, b: number, t: number): number {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

export interface RemotePoseSnapshot {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  vx: number;
  vy: number;
  vz: number;
  receivedAtMs: number;
}

interface RemoteAvatar {
  peerId: string;
  name: string;
  colorIndex: number;
  model: PlayerModel;
  nametag: THREE.Sprite | null;
  nametagTexture: THREE.CanvasTexture | null;
  nametagMat: THREE.SpriteMaterial | null;
  currX: number;
  currY: number;
  currZ: number;
  currYaw: number;
  currPitch: number;
  targetPose: RemotePlayerPose;
  snapshots: RemotePoseSnapshot[];
  swingPhase: number;
  hurtTimer: number;
  lastArmorKey: string;
  lastHeldId: number;
  voiceSpeaking: boolean;
  voiceMicActive: boolean;
  emoteBanner?: 'wave' | 'celebrate' | 'here';
  emoteUntilMs: number;
}

export class RemotePlayerManager {
  public interpolationDelayMs: number = 100;
  public maxExtrapolationMs: number = 150;
  private scene: THREE.Scene;
  private atlas: TextureAtlas;
  private avatars: Map<string, RemoteAvatar> = new Map();
  private materialPatcher: ((mat: THREE.Material) => void) | null = null;
  private readonly boxScratch = new THREE.Box3();
  private readonly rayScratch = new THREE.Ray();
  private readonly hitPointScratch = new THREE.Vector3();

  constructor(scene: THREE.Scene, atlas: TextureAtlas, materialPatcher?: (mat: THREE.Material) => void) {
    this.scene = scene;
    this.atlas = atlas;
    this.materialPatcher = materialPatcher || null;
  }

  public getAvatarCount(): number {
    return this.avatars.size;
  }

  public getAvatar(peerId: string): RemoteAvatar | undefined {
    return this.avatars.get(peerId);
  }

  public setMaterialPatcher(patcher: ((mat: THREE.Material) => void) | null) {
    this.materialPatcher = patcher;
    if (!patcher) return;
    for (const avatar of this.avatars.values()) {
      avatar.model.patchMaterials(patcher);
    }
  }

  public triggerEmote(peerId: string, emote: 'wave' | 'celebrate' | 'here') {
    const avatar = this.avatars.get(peerId);
    if (!avatar) return;
    avatar.emoteBanner = emote;
    avatar.emoteUntilMs = Date.now() + 3200;
    avatar.swingPhase = 0.25;
    const color = PLAYER_ACCENT_COLORS[avatar.colorIndex % PLAYER_ACCENT_COLORS.length] || '#38bdf8';
    this.rebuildAvatarNametag(avatar, avatar.name, color, avatar.voiceSpeaking, avatar.emoteBanner);
  }

  public upsertPose(pose: RemotePlayerPose, summary?: PeerSummary, receivedAtMsOverride?: number) {
    let avatar = this.avatars.get(pose.peerId);
    const displayName = summary?.name || 'Player';
    const colorIdx = summary?.colorIndex ?? 0;
    const receivedAtMs = receivedAtMsOverride ?? pose.updatedAt ?? Date.now();
    const snap: RemotePoseSnapshot = {
      x: pose.x,
      y: pose.y,
      z: pose.z,
      yaw: pose.yaw,
      pitch: pose.pitch,
      vx: pose.vx,
      vy: pose.vy,
      vz: pose.vz,
      receivedAtMs
    };

    if (!avatar) {
      const model = new PlayerModel(this.atlas);
      const color = PLAYER_ACCENT_COLORS[colorIdx % PLAYER_ACCENT_COLORS.length] || '#38bdf8';
      model.setShirtColor(color);
      if (this.materialPatcher) {
        model.patchMaterials(this.materialPatcher);
      }
      model.group.position.set(pose.x, pose.y, pose.z);
      model.group.rotation.y = pose.yaw;
      this.scene.add(model.group);

      const tag = this.createNametagSprite(displayName, color);
      if (tag) {
        tag.sprite.position.set(0, 2.18, 0);
        model.group.add(tag.sprite);
      }

      avatar = {
        peerId: pose.peerId,
        name: displayName,
        colorIndex: colorIdx,
        model,
        nametag: tag?.sprite || null,
        nametagTexture: tag?.texture || null,
        nametagMat: tag?.material || null,
        currX: pose.x,
        currY: pose.y,
        currZ: pose.z,
        currYaw: pose.yaw,
        currPitch: pose.pitch,
        targetPose: { ...pose },
        snapshots: [snap],
        swingPhase: 0,
        hurtTimer: 0,
        lastArmorKey: '',
        lastHeldId: -999,
        voiceSpeaking: false,
        voiceMicActive: false,
        emoteUntilMs: 0
      };
      this.avatars.set(pose.peerId, avatar);
    } else {
      // Snap on teleport (>12 blocks) or dimension jump relative to previous received pose
      const distSq =
        (pose.x - avatar.targetPose.x) ** 2 +
        (pose.y - avatar.targetPose.y) ** 2 +
        (pose.z - avatar.targetPose.z) ** 2;
      if (distSq > 144 || pose.dim !== avatar.targetPose.dim) {
        avatar.currX = pose.x;
        avatar.currY = pose.y;
        avatar.currZ = pose.z;
        avatar.currYaw = pose.yaw;
        avatar.currPitch = pose.pitch;
        avatar.snapshots = [snap];
      } else {
        const last = avatar.snapshots[avatar.snapshots.length - 1];
        if (!last || receivedAtMs >= last.receivedAtMs) {
          avatar.snapshots.push(snap);
        } else {
          // Preserve chronological order if snapshots arrive slightly out of sequence
          const insertIdx = avatar.snapshots.findIndex((s) => s.receivedAtMs > receivedAtMs);
          if (insertIdx === -1) avatar.snapshots.push(snap);
          else avatar.snapshots.splice(insertIdx, 0, snap);
        }
        while (avatar.snapshots.length > 16) {
          avatar.snapshots.shift();
        }
      }

      if (summary && (avatar.name !== displayName || avatar.colorIndex !== colorIdx)) {
        avatar.name = displayName;
        avatar.colorIndex = colorIdx;
        const color = PLAYER_ACCENT_COLORS[colorIdx % PLAYER_ACCENT_COLORS.length] || '#38bdf8';
        avatar.model.setShirtColor(color);
        const activeEmote = avatar.emoteBanner && Date.now() < avatar.emoteUntilMs ? avatar.emoteBanner : undefined;
        this.rebuildAvatarNametag(avatar, displayName, color, avatar.voiceSpeaking, activeEmote);
      }

      avatar.targetPose = { ...pose };
    }
  }

  public setPeerVoiceState(peerId: string, state: { micActive: boolean; speaking: boolean }) {
    const avatar = this.avatars.get(peerId);
    if (!avatar) return;
    if (avatar.voiceSpeaking === state.speaking && avatar.voiceMicActive === state.micActive) {
      return;
    }
    const prevSpeaking = avatar.voiceSpeaking;
    avatar.voiceMicActive = state.micActive;
    avatar.voiceSpeaking = state.speaking;
    if (prevSpeaking !== state.speaking) {
      const color = PLAYER_ACCENT_COLORS[avatar.colorIndex % PLAYER_ACCENT_COLORS.length] || '#38bdf8';
      const activeEmote = avatar.emoteBanner && Date.now() < avatar.emoteUntilMs ? avatar.emoteBanner : undefined;
      this.rebuildAvatarNametag(avatar, avatar.name, color, avatar.voiceSpeaking, activeEmote);
    }
  }

  public triggerHurtFlash(peerId: string) {
    const avatar = this.avatars.get(peerId);
    if (!avatar) return;
    avatar.hurtTimer = 0.25;
    avatar.model.setHurtFlash(true);
  }

  public removePeer(peerId: string) {
    const avatar = this.avatars.get(peerId);
    if (!avatar) return;
    this.disposeAvatar(avatar);
    this.avatars.delete(peerId);
  }

  public update(dt: number, localDimension: WorkerDimension, nowMsOverride?: number) {
    const alpha = 1 - Math.exp(-15.0 * dt);
    const nowMs = nowMsOverride ?? Date.now();
    const renderTimeMs = nowMs - this.interpolationDelayMs;

    for (const avatar of this.avatars.values()) {
      const pose = avatar.targetPose;
      const inSameDim = pose.dim === localDimension;
      avatar.model.group.visible = inSameDim;

      if (avatar.emoteBanner && nowMs >= avatar.emoteUntilMs) {
        avatar.emoteBanner = undefined;
        avatar.emoteUntilMs = 0;
        const color = PLAYER_ACCENT_COLORS[avatar.colorIndex % PLAYER_ACCENT_COLORS.length] || '#38bdf8';
        this.rebuildAvatarNametag(avatar, avatar.name, color, avatar.voiceSpeaking);
      }

      if (avatar.nametag) {
        avatar.nametag.visible = inSameDim && !pose.sneaking;
      }

      const snaps = avatar.snapshots;
      while (snaps.length > 2 && snaps[1].receivedAtMs <= renderTimeMs) {
        snaps.shift();
      }

      let sampleX = pose.x;
      let sampleY = pose.y;
      let sampleZ = pose.z;
      let sampleYaw = pose.yaw;
      let samplePitch = pose.pitch;
      let usedBufferInterp = false;

      if (snaps.length >= 2 && renderTimeMs >= snaps[0].receivedAtMs) {
        const last = snaps[snaps.length - 1];
        if (renderTimeMs <= last.receivedAtMs) {
          for (let i = 0; i < snaps.length - 1; i++) {
            const a = snaps[i];
            const b = snaps[i + 1];
            if (renderTimeMs >= a.receivedAtMs && renderTimeMs <= b.receivedAtMs) {
              const span = b.receivedAtMs - a.receivedAtMs;
              const t = span > 0 ? THREE.MathUtils.clamp((renderTimeMs - a.receivedAtMs) / span, 0, 1) : 1;
              sampleX = THREE.MathUtils.lerp(a.x, b.x, t);
              sampleY = THREE.MathUtils.lerp(a.y, b.y, t);
              sampleZ = THREE.MathUtils.lerp(a.z, b.z, t);
              sampleYaw = lerpAngle(a.yaw, b.yaw, t);
              samplePitch = THREE.MathUtils.lerp(a.pitch, b.pitch, t);
              usedBufferInterp = true;
              break;
            }
          }
        } else {
          const extrapMs = Math.min(this.maxExtrapolationMs, Math.max(0, renderTimeMs - last.receivedAtMs));
          const extrapSec = extrapMs * 0.001;
          sampleX = last.x + last.vx * extrapSec;
          sampleY = last.y + last.vy * extrapSec;
          sampleZ = last.z + last.vz * extrapSec;
          sampleYaw = last.yaw;
          samplePitch = last.pitch;
          usedBufferInterp = true;
        }
      } else {
        const ageSec = Math.min(this.maxExtrapolationMs * 0.001, Math.max(0, (nowMs - pose.updatedAt) * 0.001));
        sampleX = pose.x + pose.vx * ageSec * 0.55;
        sampleY = pose.y + pose.vy * ageSec * 0.35;
        sampleZ = pose.z + pose.vz * ageSec * 0.55;
      }

      const snapDistSq =
        (sampleX - avatar.currX) ** 2 +
        (sampleY - avatar.currY) ** 2 +
        (sampleZ - avatar.currZ) ** 2;
      const prevX = avatar.currX;
      const prevZ = avatar.currZ;

      if (snapDistSq > 144) {
        avatar.currX = sampleX;
        avatar.currY = sampleY;
        avatar.currZ = sampleZ;
        avatar.currYaw = sampleYaw;
        avatar.currPitch = samplePitch;
      } else if (usedBufferInterp) {
        avatar.currX = sampleX;
        avatar.currY = sampleY;
        avatar.currZ = sampleZ;
        avatar.currYaw = sampleYaw;
        avatar.currPitch = samplePitch;
      } else {
        avatar.currX = THREE.MathUtils.lerp(avatar.currX, sampleX, alpha);
        avatar.currY = THREE.MathUtils.lerp(avatar.currY, sampleY, alpha);
        avatar.currZ = THREE.MathUtils.lerp(avatar.currZ, sampleZ, alpha);
        avatar.currYaw = lerpAngle(avatar.currYaw, sampleYaw, alpha);
        avatar.currPitch = THREE.MathUtils.lerp(avatar.currPitch, samplePitch, alpha);
      }

      const flyHover = pose.flying ? Math.sin(nowMs * 0.005) * 0.14 : 0;
      avatar.model.group.position.set(avatar.currX, avatar.currY + flyHover, avatar.currZ);
      avatar.model.group.rotation.y = avatar.currYaw;
      avatar.model.group.rotation.x = pose.swimming
        ? 0.72
        : pose.flying
          ? Math.min(0.28, Math.hypot(pose.vx, pose.vz) * 0.03)
          : 0;

      if (!inSameDim) continue;

      const waving = Boolean(avatar.emoteBanner && nowMs < avatar.emoteUntilMs);
      if (pose.swinging || waving) {
        avatar.swingPhase = (avatar.swingPhase + dt * (waving ? 6.0 : 4.5)) % 1.0;
      } else {
        avatar.swingPhase = 0;
      }

      const horizSpeedSq = pose.vx * pose.vx + pose.vz * pose.vz;
      const deltaMoveSq = (avatar.currX - prevX) ** 2 + (avatar.currZ - prevZ) ** 2;
      const isMoving = horizSpeedSq > 0.08 || deltaMoveSq > 0.0004;

      avatar.model.update(
        dt,
        avatar.currPitch,
        0,
        isMoving,
        pose.sprinting,
        pose.sneaking,
        pose.swinging || waving,
        avatar.swingPhase,
        false,
        0
      );

      if (avatar.lastHeldId !== pose.held) {
        avatar.lastHeldId = pose.held;
        avatar.model.updateHeldItem(pose.held);
      }

      const armorKey = `${pose.armor[0]},${pose.armor[1]},${pose.armor[2]},${pose.armor[3]}`;
      if (avatar.lastArmorKey !== armorKey) {
        avatar.lastArmorKey = armorKey;
        avatar.model.updateArmorIds(pose.armor[0], pose.armor[1], pose.armor[2], pose.armor[3]);
      }

      if (avatar.hurtTimer > 0) {
        avatar.hurtTimer = Math.max(0, avatar.hurtTimer - dt);
        if (avatar.hurtTimer === 0) {
          avatar.model.setHurtFlash(false);
        }
      }
    }
  }

  public raycastPlayers(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
    localDim: WorkerDimension
  ): { peerId: string; name: string; distance: number; hitPoint: THREE.Vector3 } | null {
    this.rayScratch.origin.copy(origin);
    this.rayScratch.direction.copy(dir).normalize();

    let bestDist = maxDist;
    let best: { peerId: string; name: string; distance: number; hitPoint: THREE.Vector3 } | null = null;

    for (const avatar of this.avatars.values()) {
      if (avatar.targetPose.dim !== localDim) continue;
      const h = avatar.targetPose.sneaking ? 1.55 : 1.85;
      this.boxScratch.min.set(avatar.currX - 0.35, avatar.currY, avatar.currZ - 0.35);
      this.boxScratch.max.set(avatar.currX + 0.35, avatar.currY + h, avatar.currZ + 0.35);
      const hit = this.rayScratch.intersectBox(this.boxScratch, this.hitPointScratch);
      if (!hit) continue;
      const d = origin.distanceTo(hit);
      if (d <= bestDist) {
        bestDist = d;
        best = {
          peerId: avatar.peerId,
          name: avatar.name,
          distance: d,
          hitPoint: hit.clone()
        };
      }
    }

    return best;
  }

  private rebuildAvatarNametag(
    avatar: RemoteAvatar,
    name: string,
    accentHex: string,
    speaking: boolean = false,
    emoteBanner?: 'wave' | 'celebrate' | 'here'
  ) {
    if (avatar.nametag) {
      avatar.model.group.remove(avatar.nametag);
    }
    avatar.nametagMat?.dispose();
    avatar.nametagTexture?.dispose();

    const tag = this.createNametagSprite(name, accentHex, speaking, emoteBanner);
    if (tag) {
      tag.sprite.position.set(0, 2.18, 0);
      avatar.model.group.add(tag.sprite);
      avatar.nametag = tag.sprite;
      avatar.nametagTexture = tag.texture;
      avatar.nametagMat = tag.material;
    } else {
      avatar.nametag = null;
      avatar.nametagTexture = null;
      avatar.nametagMat = null;
    }
  }

  private createNametagSprite(
    name: string,
    accentHex: string,
    speaking: boolean = false,
    emoteBanner?: 'wave' | 'celebrate' | 'here'
  ): { sprite: THREE.Sprite; texture: THREE.CanvasTexture; material: THREE.SpriteMaterial } | null {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 48;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const emotePrefix = emoteBanner === 'wave' ? '👋 ' : emoteBanner === 'here' ? '📍 ' : emoteBanner === 'celebrate' ? '★ ' : '';
    const label = emotePrefix ? `${emotePrefix}${name}` : speaking ? `◉ ${name}` : name;
    ctx.font = 'bold 24px "Courier New", monospace';
    const measured = Math.min(242, Math.max(72, Math.ceil(ctx.measureText(label).width) + 28));
    const boxX = (canvas.width - measured) * 0.5;

    ctx.fillStyle = emoteBanner
      ? 'rgba(30, 58, 108, 0.88)'
      : speaking
        ? 'rgba(10, 46, 26, 0.84)'
        : 'rgba(10, 14, 22, 0.68)';
    ctx.fillRect(boxX, 6, measured, 34);
    ctx.fillStyle = emoteBanner ? '#fde047' : speaking ? '#4ade80' : accentHex;
    ctx.fillRect(boxX, 6, 5, 34);
    if (speaking || emoteBanner) {
      ctx.strokeStyle = emoteBanner ? '#fde047' : '#4ade80';
      ctx.lineWidth = 2;
      ctx.strokeRect(boxX + 1, 7, measured - 2, 32);
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.fillText(label, canvas.width * 0.5 + 2, 24 + 1);
    ctx.fillStyle = emoteBanner ? '#fef08a' : speaking ? '#dcfce7' : '#ffffff';
    ctx.fillText(label, canvas.width * 0.5, 23);

    const texture = new THREE.CanvasTexture(canvas);
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthTest: true,
      depthWrite: false
    });
    const sprite = new THREE.Sprite(material);
    sprite.scale.set(1.65, 0.31, 1);
    return { sprite, texture, material };
  }

  private disposeAvatar(avatar: RemoteAvatar) {
    if (avatar.nametag) {
      avatar.model.group.remove(avatar.nametag);
    }
    avatar.nametagMat?.dispose();
    avatar.nametagTexture?.dispose();
    this.scene.remove(avatar.model.group);
    avatar.model.dispose();
  }

  public dispose() {
    for (const avatar of this.avatars.values()) {
      this.disposeAvatar(avatar);
    }
    this.avatars.clear();
  }
}
