import * as THREE from 'three';
import { detectRecommendedPreset, GraphicsPreset } from '../config/GraphicsSettings';

export interface RenderCapabilities {
  backend: 'webgl2' | 'webgl1';
  rendererName: string;
  maxTextureSize: number;
  maxAnisotropy: number;
  webgpuAvailable: boolean;
  recommendedPreset: GraphicsPreset;
}

export function detectRenderCapabilities(
  renderer?: THREE.WebGLRenderer | null,
  nav?: { gpu?: unknown; hardwareConcurrency?: number; deviceMemory?: number } | null,
  isMobile: boolean = false
): RenderCapabilities {
  let backend: 'webgl2' | 'webgl1' = 'webgl2';
  let rendererName = 'Unknown GPU';
  let maxTextureSize = 8192;
  let maxAnisotropy = 1;

  if (renderer) {
    backend = renderer.capabilities?.isWebGL2 ? 'webgl2' : 'webgl1';
    maxTextureSize = renderer.capabilities?.maxTextureSize || 8192;
    maxAnisotropy = Math.max(1, renderer.capabilities?.getMaxAnisotropy?.() || 1);
    try {
      const gl = renderer.getContext?.();
      if (gl) {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        const unmasked = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null;
        const base = gl.getParameter(gl.RENDERER);
        rendererName = String(unmasked || base || 'WebGL GPU');
      }
    } catch {
      rendererName = 'WebGL GPU';
    }
  }

  const webgpuAvailable = Boolean(nav && typeof nav === 'object' && 'gpu' in nav && nav.gpu);
  const recommendedPreset = detectRecommendedPreset({
    isMobile,
    hardwareConcurrency: nav?.hardwareConcurrency,
    deviceMemory: nav?.deviceMemory,
    maxTextureSize,
    rendererStr: rendererName
  });

  return {
    backend,
    rendererName,
    maxTextureSize,
    maxAnisotropy,
    webgpuAvailable,
    recommendedPreset
  };
}

export class RenderBackend {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly capabilities: RenderCapabilities;

  constructor(canvas: HTMLCanvasElement, isMobile: boolean = false) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      powerPreference: 'high-performance',
      stencil: false
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.info.autoReset = false;

    const nav = typeof navigator !== 'undefined' ? (navigator as any) : undefined;
    this.capabilities = detectRenderCapabilities(this.renderer, nav, isMobile);
  }

  public resize(width: number, height: number): void {
    this.renderer.setSize(width, height, false);
  }

  public render(scene: THREE.Scene, camera: THREE.Camera): void {
    this.renderer.render(scene, camera);
  }

  public getInfo(): { calls: number; triangles: number; geometries: number; textures: number; programs: number } {
    return {
      calls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
      programs: this.renderer.info.programs?.length ?? 0
    };
  }

  public dispose(): void {
    this.renderer.dispose();
  }
}
