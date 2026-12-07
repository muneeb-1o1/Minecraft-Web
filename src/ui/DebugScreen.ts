import * as THREE from 'three';
import { Player } from '../player/Player';
import { World } from '../world/World';

export interface PerfSnapshot {
  fps: number;
  low1PctFps: number;
  avgFrameMs: number;
  maxFrameMs: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  loadedChunks: number;
  activeSections: number;
  lodTiles: number;
  genQueue: number;
  meshQueue: number;
  priorityQueue: number;
  pendingWorkers: number;
}

const FRAME_HISTORY_LEN = 120;

export class DebugScreen {
  public player: Player;
  public world: World;
  public renderer?: THREE.WebGLRenderer;
  public renderBackendLabel: string = 'WebGL2 (Three.js)';
  public networkTelemetryProvider:
    | (() => {
        roomCode: string;
        role: string;
        transportKind: string;
        status: string;
        peerCount: number;
        pingMs: number;
        txPerSec: number;
        rxPerSec: number;
        pvp: boolean;
      } | null)
    | null = null;
  public isVisible: boolean = false;

  private debugContainer: HTMLElement;
  private leftEl: HTMLElement;
  private rightEl: HTMLElement;
  private fpsPillEl: HTMLElement | null;

  private frameCount: number = 0;
  private lastFpsUpdate: number = 0;
  private fps: number = 60;
  private lastRenderedFps: number = -1;
  private lastPanelUpdate: number = -Infinity;

  // Zero-GC rolling frame-time history for 1% low FPS & frame pacing analysis
  private frameTimesMs = new Float32Array(FRAME_HISTORY_LEN);
  private scratchSortedMs = new Float32Array(FRAME_HISTORY_LEN);
  private frameTimeIdx: number = 0;
  private frameTimeCount: number = 0;
  private cachedAvgFrameMs: number = 16.6;
  private cachedLow1PctFps: number = 60;
  private cachedMaxFrameMs: number = 16.6;

  public preset: string = '1080p';
  public variantLabel: string = 'Photoreal';
  public renderScale: number = 1.0;
  public bufferWidth: number = 1920;
  public bufferHeight: number = 1080;

  constructor(player: Player, world: World) {
    this.player = player;
    this.world = world;

    this.debugContainer = typeof document !== 'undefined' ? document.getElementById('debug-screen')! : (null as any);
    this.leftEl = typeof document !== 'undefined' ? document.getElementById('debug-info-left')! : (null as any);
    this.rightEl = typeof document !== 'undefined' ? document.getElementById('debug-info-right')! : (null as any);
    this.fpsPillEl = typeof document !== 'undefined' ? document.getElementById('fps-pill') : null;
  }

  public setResolutionInfo(preset: string, scale: number, width: number, height: number) {
    this.preset = preset;
    this.renderScale = scale;
    this.bufferWidth = width;
    this.bufferHeight = height;
  }

  public recordFrame(dtMs: number) {
    if (!Number.isFinite(dtMs) || dtMs <= 0) return;
    const clamped = Math.min(250, Math.max(0.25, dtMs));
    this.frameTimesMs[this.frameTimeIdx] = clamped;
    this.frameTimeIdx = (this.frameTimeIdx + 1) % FRAME_HISTORY_LEN;
    if (this.frameTimeCount < FRAME_HISTORY_LEN) {
      this.frameTimeCount++;
    }
  }

  private recomputeFrameMetrics() {
    const n = this.frameTimeCount;
    if (n === 0) return;

    let sum = 0;
    let maxVal = 0;
    for (let i = 0; i < n; i++) {
      const v = this.frameTimesMs[i];
      sum += v;
      if (v > maxVal) maxVal = v;
      this.scratchSortedMs[i] = v;
    }

    // Insertion/subarray sort into scratch buffer (zero heap allocations)
    const view = this.scratchSortedMs.subarray(0, n);
    view.sort();
    const p99Idx = Math.max(0, Math.min(n - 1, Math.floor(n * 0.99)));
    const p99Ms = view[p99Idx];

    this.cachedAvgFrameMs = sum / n;
    this.cachedMaxFrameMs = maxVal;
    this.cachedLow1PctFps = Math.max(1, Math.round(1000 / Math.max(1, p99Ms)));
  }

  public getPerfSnapshot(): PerfSnapshot {
    this.recomputeFrameMetrics();
    const worldStats = typeof this.world.getPerfStats === 'function'
      ? this.world.getPerfStats()
      : {
          loadedChunks: this.world.chunks.size,
          activeSections: 0,
          lodTiles: 0,
          genQueue: 0,
          meshQueue: 0,
          priorityQueue: 0,
          pendingWorkers: 0
        };
    const rInfo = this.renderer?.info;
    return {
      fps: this.fps,
      low1PctFps: this.cachedLow1PctFps,
      avgFrameMs: Number(this.cachedAvgFrameMs.toFixed(2)),
      maxFrameMs: Number(this.cachedMaxFrameMs.toFixed(2)),
      drawCalls: rInfo?.render?.calls ?? 0,
      triangles: rInfo?.render?.triangles ?? 0,
      geometries: rInfo?.memory?.geometries ?? 0,
      textures: rInfo?.memory?.textures ?? 0,
      ...worldStats
    };
  }

  public toggle() {
    this.isVisible = !this.isVisible;
    if (this.isVisible) {
      this.lastPanelUpdate = -Infinity;
      this.debugContainer?.classList.remove('hidden');
    } else {
      this.debugContainer?.classList.add('hidden');
    }
  }

  public update(now: number) {
    // Always calculate FPS every 500ms so #fps-pill stays live even when F3 screen is closed
    this.frameCount++;
    if (this.lastFpsUpdate === 0) {
      this.lastFpsUpdate = now;
    } else if (now - this.lastFpsUpdate >= 500) {
      this.fps = Math.round((this.frameCount * 1000) / (now - this.lastFpsUpdate));
      this.frameCount = 0;
      this.lastFpsUpdate = now;
      this.updateFpsPill();
    }

    if (!this.isVisible || !this.leftEl || !this.rightEl) return;
    if (now - this.lastPanelUpdate < 150) return;
    this.lastPanelUpdate = now;

    const snap = this.getPerfSnapshot();
    const pos = this.player.position;
    const bx = Math.floor(pos.x);
    const by = Math.floor(pos.y);
    const bz = Math.floor(pos.z);

    const { cx, cz, lx, lz } = this.world.worldToChunkCoords(bx, bz);
    const biome = this.world.generator.getBiome(bx, bz);
    const light = this.world.getLight(bx, Math.max(0, by + 1), bz);
    const combinedLight = Math.max(light.sky, light.block);

    // Calculate facing direction based on yaw
    let normalizedYaw = this.player.yaw % (Math.PI * 2);
    if (normalizedYaw < 0) normalizedYaw += Math.PI * 2;

    let facing = 'south (towards +Z)';
    if (normalizedYaw >= Math.PI * 0.25 && normalizedYaw < Math.PI * 0.75) {
      facing = 'west (towards -X)';
    } else if (normalizedYaw >= Math.PI * 0.75 && normalizedYaw < Math.PI * 1.25) {
      facing = 'north (towards -Z)';
    } else if (normalizedYaw >= Math.PI * 1.25 && normalizedYaw < Math.PI * 1.75) {
      facing = 'east (towards +X)';
    }

    const dprNum = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
    const dpr = dprNum.toFixed(2);
    const winW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const winH = typeof window !== 'undefined' ? window.innerHeight : 720;
    const scrW = typeof window !== 'undefined' ? window.screen.width : winW;
    const scrH = typeof window !== 'undefined' ? window.screen.height : winH;
    const physW = Math.round(winW * dprNum);
    const physH = Math.round(winH * dprNum);
    const screenPhysW = Math.round(scrW * dprNum);
    const screenPhysH = Math.round(scrH * dprNum);

    // Left info panel
    this.leftEl.innerHTML = `
      <strong>Minecraft Web &bull; Horizon Engine v2</strong><br>
      ${snap.fps} fps (1% low: ${snap.low1PctFps} fps &bull; ${snap.avgFrameMs.toFixed(1)} ms avg / ${snap.maxFrameMs.toFixed(1)} ms max)<br>
      <br>
      XYZ: ${pos.x.toFixed(3)} / ${pos.y.toFixed(5)} / ${pos.z.toFixed(3)}<br>
      Block: ${bx} ${by} ${bz}<br>
      Chunk: ${lx} ${by & 15} ${lz} in ${cx} ${Math.floor(by / 16)} ${cz}<br>
      Facing: ${facing}<br>
      Biome: ${biome}<br>
      Light: ${combinedLight} (${light.sky} sky, ${light.block} block)
    `;

    // Right info panel (Display + Performance Lab telemetry)
    this.rightEl.innerHTML = `
      Display: ${screenPhysW}x${screenPhysH} (${scrW}x${scrH} @ ${dpr}x DPR)<br>
      Window: ${winW}x${winH} (${physW}x${physH} Px)<br>
      Render Resolution: ${this.bufferWidth}x${this.bufferHeight} (${this.preset.toUpperCase()} @ ${Math.round(this.renderScale * 100)}%)<br>
      Backend: ${this.renderBackendLabel} &bull; Style: ${this.variantLabel}<br>
      Dimension: ${this.world.currentDimension.toUpperCase()}<br>
      Camera: ${this.player.perspective === 0 ? 'FIRST_PERSON' : (this.player.perspective === 1 ? 'THIRD_PERSON_BACK' : (this.player.perspective === 2 ? 'THIRD_PERSON_FRONT' : 'THIRD_PERSON_ISOMETRIC'))}<br>
      Chunks: ${snap.loadedChunks} (Sections: ${snap.activeSections}, LOD Tiles: ${snap.lodTiles})<br>
      Render Distance: ${this.world.renderDistance} chunks<br>
      Draw Calls: ${snap.drawCalls} &bull; Tris: ${(snap.triangles / 1000).toFixed(1)}k<br>
      GPU Memory: ${snap.geometries} geos &bull; ${snap.textures} texs<br>
      Queues: prio ${snap.priorityQueue} | gen ${snap.genQueue} | mesh ${snap.meshQueue} | workers ${snap.pendingWorkers}<br>
      Gamemode: ${this.player.gameMode.toUpperCase()}${(() => {
        const net = this.networkTelemetryProvider?.();
        if (!net) return '';
        return `<br>Net: ${net.roomCode} (${net.role} &bull; ${net.transportKind.toUpperCase()}) &bull; ${net.peerCount}p &bull; ${net.pingMs}ms &bull; TX ${Math.round(net.txPerSec / 1024)}k / RX ${Math.round(net.rxPerSec / 1024)}k B/s &bull; PvP ${net.pvp ? 'ON' : 'OFF'}`;
      })()}
    `;
  }

  private updateFpsPill() {
    if (this.fps === this.lastRenderedFps) return;
    if (!this.fpsPillEl && typeof document !== 'undefined') {
      this.fpsPillEl = document.getElementById('fps-pill');
    }
    if (!this.fpsPillEl) return;

    this.lastRenderedFps = this.fps;
    this.fpsPillEl.textContent = `${this.fps} FPS`;
    this.fpsPillEl.classList.remove('fps-mid', 'fps-low');
    if (this.fps < 30) {
      this.fpsPillEl.classList.add('fps-low');
    } else if (this.fps < 50) {
      this.fpsPillEl.classList.add('fps-mid');
    }
  }

  public setFpsPillVisible(visible: boolean) {
    if (!this.fpsPillEl && typeof document !== 'undefined') {
      this.fpsPillEl = document.getElementById('fps-pill');
    }
    if (!this.fpsPillEl) return;
    if (visible) {
      this.fpsPillEl.classList.remove('hidden');
    } else {
      this.fpsPillEl.classList.add('hidden');
    }
  }
}
