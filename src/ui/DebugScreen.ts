import { Player } from '../player/Player';
import { World } from '../world/World';

export class DebugScreen {
  public player: Player;
  public world: World;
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

  public preset: string = '1080p';
  public renderScale: number = 1.0;
  public bufferWidth: number = 1920;
  public bufferHeight: number = 1080;

  constructor(player: Player, world: World) {
    this.player = player;
    this.world = world;

    this.debugContainer = document.getElementById('debug-screen')!;
    this.leftEl = document.getElementById('debug-info-left')!;
    this.rightEl = document.getElementById('debug-info-right')!;
    this.fpsPillEl = document.getElementById('fps-pill');
  }

  public setResolutionInfo(preset: string, scale: number, width: number, height: number) {
    this.preset = preset;
    this.renderScale = scale;
    this.bufferWidth = width;
    this.bufferHeight = height;
  }

  public toggle() {
    this.isVisible = !this.isVisible;
    if (this.isVisible) {
      this.lastPanelUpdate = -Infinity;
      this.debugContainer.classList.remove('hidden');
    } else {
      this.debugContainer.classList.add('hidden');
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

    if (!this.isVisible) return;
    if (now - this.lastPanelUpdate < 100) return;
    this.lastPanelUpdate = now;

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

    const dprNum = window.devicePixelRatio || 1;
    const dpr = dprNum.toFixed(2);
    const physW = Math.round(window.innerWidth * dprNum);
    const physH = Math.round(window.innerHeight * dprNum);

    // Left info panel
    this.leftEl.innerHTML = `
      <strong>Minecraft Web &bull; Horizon Edition 1.20</strong><br>
      ${this.fps} fps<br>
      <br>
      XYZ: ${pos.x.toFixed(3)} / ${pos.y.toFixed(5)} / ${pos.z.toFixed(3)}<br>
      Block: ${bx} ${by} ${bz}<br>
      Chunk: ${lx} ${by} ${lz} in ${cx} 0 ${cz}<br>
      Facing: ${facing}<br>
      Biome: ${biome}<br>
      Light: ${combinedLight} (${light.sky} sky, ${light.block} block)
    `;

    const screenPhysW = Math.round(window.screen.width * dprNum);
    const screenPhysH = Math.round(window.screen.height * dprNum);

    // Right info panel
    this.rightEl.innerHTML = `
      Display: ${screenPhysW}x${screenPhysH} (${window.screen.width}x${window.screen.height} @ ${dpr}x DPR)<br>
      Window: ${window.innerWidth}x${window.innerHeight} (${physW}x${physH} Px)<br>
      Render Resolution: ${this.bufferWidth}x${this.bufferHeight} (${this.preset.toUpperCase()} @ ${Math.round(this.renderScale * 100)}%)<br>
      Renderer: WebGL (Three.js)<br>
      Dimension: ${this.world.currentDimension.toUpperCase()}<br>
      Camera: ${this.player.perspective === 0 ? 'FIRST_PERSON' : (this.player.perspective === 1 ? 'THIRD_PERSON_BACK' : (this.player.perspective === 2 ? 'THIRD_PERSON_FRONT' : 'THIRD_PERSON_ISOMETRIC'))}<br>
      Loaded Chunks: ${this.world.chunks.size}<br>
      Render Distance: ${this.world.renderDistance} chunks<br>
      Gamemode: ${this.player.gameMode.toUpperCase()}
    `;
  }

  private updateFpsPill() {
    if (this.fps === this.lastRenderedFps) return;
    if (!this.fpsPillEl) {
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
    if (!this.fpsPillEl) {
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
