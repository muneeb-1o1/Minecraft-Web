import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import {
  AnyGraphicsPreset,
  GRAPHICS_PRESET_CONFIGS,
  GraphicsPreset,
  normalizeGraphicsPreset
} from '../config/GraphicsSettings';

// Volumetric Crepuscular Sun Rays Shader (10-tap dithered radial march using interleaved gradient noise)
const GodRaysShader = {
  uniforms: {
    tDiffuse: { value: null },
    sunScreenPos: { value: new THREE.Vector2(0.5, 0.5) },
    sunColor: { value: new THREE.Color(1.0, 0.88, 0.62) },
    sunVisibility: { value: 0.0 },
    density: { value: 0.84 },
    weight: { value: 0.011 },
    decay: { value: 0.945 },
    exposure: { value: 0.24 }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 sunScreenPos;
    uniform vec3 sunColor;
    uniform float sunVisibility;
    uniform float density;
    uniform float weight;
    uniform float decay;
    uniform float exposure;
    varying vec2 vUv;

    // Jorge Jimenez's Interleaved Gradient Noise to eliminate radial ring banding
    float interleavedGradientNoise(vec2 screenPos) {
      vec3 magic = vec3(0.06711056, 0.00583715, 52.9829189);
      return fract(magic.z * fract(dot(screenPos, magic.xy)));
    }

    void main() {
      vec4 baseColor = texture2D(tDiffuse, vUv);
      if (sunVisibility <= 0.001) {
        gl_FragColor = baseColor;
        return;
      }

      const int NUM_SAMPLES = 10;
      vec2 deltaTextCoord = (vUv - sunScreenPos) * (1.0 / float(NUM_SAMPLES)) * density;
      float jitter = interleavedGradientNoise(gl_FragCoord.xy);
      vec2 textCoord = vUv - deltaTextCoord * jitter;

      float illuminationDecay = pow(decay, jitter);
      vec3 rayAccum = vec3(0.0);

      for (int i = 0; i < NUM_SAMPLES; i++) {
        textCoord -= deltaTextCoord;
        vec2 clampedUv = clamp(textCoord, 0.0, 1.0);
        vec3 sampleCol = texture2D(tDiffuse, clampedUv).rgb;

        // Isolate bright solar sky & horizon shafts cleanly without boosting dark geometry
        float luma = dot(sampleCol, vec3(0.2126, 0.7152, 0.0722));
        float shaftMask = smoothstep(0.62, 1.15, luma);
        rayAccum += sampleCol * shaftMask * illuminationDecay * weight;
        illuminationDecay *= decay;
      }

      vec3 finalRays = rayAccum * sunColor * exposure * sunVisibility * 1.65;
      gl_FragColor = vec4(baseColor.rgb + finalRays, baseColor.a);
    }
  `
};

// Cinematic RTX Grading, Single ACES Filmic Tonemap, Vignette & Underwater Caustics Shader
const RTXGradingShader = {
  uniforms: {
    tDiffuse: { value: null },
    time: { value: 0.0 },
    vignetteStrength: { value: 0.015 },
    saturation: { value: 1.03 },
    contrast: { value: 1.00 },
    exposure: { value: 1.02 },
    warmth: { value: 0.08 },
    isUnderwater: { value: 0.0 }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float time;
    uniform float vignetteStrength;
    uniform float saturation;
    uniform float contrast;
    uniform float exposure;
    uniform float warmth;
    uniform float isUnderwater;
    varying vec2 vUv;

    // Three.js / Narkowicz RRT+ODT ACES Filmic tonemapping curve (applied once cleanly)
    vec3 ACESFilmic(vec3 color) {
      const mat3 ACESInputMat = mat3(
        vec3(0.59719, 0.07600, 0.02840),
        vec3(0.35458, 0.90834, 0.13383),
        vec3(0.04823, 0.01566, 0.83777)
      );
      const mat3 ACESOutputMat = mat3(
        vec3( 1.60475, -0.10208, -0.00327),
        vec3(-0.53108,  1.10813, -0.07276),
        vec3(-0.07367, -0.00605,  1.07602)
      );

      vec3 v = ACESInputMat * (color / 0.6);
      vec3 a = v * (v + 0.0245786) - 0.000090537;
      vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
      return clamp(ACESOutputMat * (a / b), 0.0, 1.0);
    }

    vec3 linearToSrgb(vec3 lin) {
      vec3 low = lin * 12.92;
      vec3 high = pow(max(lin, vec3(0.0)), vec3(1.0 / 2.4)) * 1.055 - 0.055;
      return mix(high, low, step(lin, vec3(0.0031308)));
    }

    vec2 rtxHash22(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.xx + p3.yz) * p3.zy);
    }

    float rtxVoronoi(vec2 x, float t) {
      vec2 n = floor(x);
      vec2 f = fract(x);
      float md1 = 8.0;
      float md2 = 8.0;
      for (int j = -1; j <= 1; j++) {
        for (int i = -1; i <= 1; i++) {
          vec2 g = vec2(float(i), float(j));
          vec2 o = rtxHash22(n + g);
          o = 0.5 + 0.42 * sin(t + 6.2831 * o);
          vec2 r = g + o - f;
          float d = dot(r, r);
          if (d < md1) {
            md2 = md1;
            md1 = d;
          } else if (d < md2) {
            md2 = d;
          }
        }
      }
      float edge = sqrt(md2) - sqrt(md1);
      return smoothstep(0.18, 0.0, edge);
    }

    void main() {
      vec2 uv = vUv;
      vec3 rgb;
      float alpha = 1.0;

      // Underwater wave refraction + subtle chromatic edge dispersion
      if (isUnderwater > 0.5) {
        float waveX = sin(uv.y * 26.0 + time * 3.1) * 0.0036;
        float waveY = cos(uv.x * 24.0 + time * 2.7) * 0.0036;
        vec2 refractedUv = clamp(uv + vec2(waveX, waveY), 0.001, 0.999);

        vec2 radial = uv - 0.5;
        float edgeDist = dot(radial, radial);
        vec2 chromaShift = radial * (0.0028 + edgeDist * 0.012);

        float r = texture2D(tDiffuse, clamp(refractedUv + chromaShift, 0.001, 0.999)).r;
        vec4 gSample = texture2D(tDiffuse, refractedUv);
        float b = texture2D(tDiffuse, clamp(refractedUv - chromaShift, 0.001, 0.999)).b;
        rgb = vec3(r, gSample.g, b);
        alpha = gSample.a;
      } else {
        vec4 tex = texture2D(tDiffuse, uv);
        rgb = tex.rgb;
        alpha = tex.a;
      }

      // Single-stage HDR exposure & ACES Filmic tonemapping (linear HDR -> display [0,1])
      vec3 hdr = max(rgb, vec3(0.0)) * exposure;
      rgb = ACESFilmic(hdr);

      // Subtle warm highlight lift on sunlit peaks without muddying shadows
      float peakLum = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
      rgb += vec3(0.055, 0.028, -0.015) * warmth * smoothstep(0.45, 0.95, peakLum);

      // Clean midtone contrast & natural saturation
      rgb = clamp((rgb - 0.5) * contrast + 0.5, 0.0, 1.0);
      float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
      rgb = clamp(mix(vec3(luma), rgb, saturation), 0.0, 1.0);

      // Gentle optical vignette
      vec2 coord = (vUv - 0.5) * 2.0;
      float vig = 1.0 - dot(coord, coord) * vignetteStrength;
      rgb *= clamp(vig, 0.0, 1.0);

      // Underwater azure absorption and dual-octave Voronoi cellular caustics
      if (isUnderwater > 0.5) {
        rgb = mix(rgb, vec3(0.04, 0.28, 0.50), 0.24);
        vec2 cUv = uv * 5.2 + vec2(time * 0.14, time * 0.10);
        float c1 = rtxVoronoi(cUv, time * 1.15);
        float c2 = rtxVoronoi(cUv * 1.55 + vec2(3.7, -2.4), time * 0.95);
        float submergedCaustics = clamp(c1 * 0.65 + c2 * 0.55, 0.0, 1.0);
        rgb += vec3(0.26, 0.72, 1.0) * submergedCaustics * 0.26;
      }

      // Encode linear output to sRGB once at final output
      rgb = linearToSrgb(clamp(rgb, 0.0, 1.0));
      gl_FragColor = vec4(rgb, alpha);
    }
  `
};

export class RTXPipeline {
  public composer: EffectComposer | null = null;
  public renderPass: RenderPass | null = null;
  public bloomPass: UnrealBloomPass | null = null;
  public godRaysPass: ShaderPass | null = null;
  public gradingPass: ShaderPass | null = null;

  public isEnabled: boolean = false;
  public godRaysEnabled: boolean = false;
  public bloomEnabled: boolean = false;
  public currentPreset: GraphicsPreset = 'medium';

  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private hdrRenderTarget: THREE.WebGLRenderTarget | null = null;
  private tempVec: THREE.Vector3 = new THREE.Vector3();
  private sizeScratch: THREE.Vector2 = new THREE.Vector2();
  private savedToneMapping: THREE.ToneMapping;
  private savedExposure: number;

  private viewportWidth: number = 1280;
  private viewportHeight: number = 720;

  // Cached preset parameters so switching presets before composer init stays synchronized
  private bloomStrength: number = 0.15;
  private bloomRadius: number = 0.35;
  private bloomThreshold: number = 0.92;
  private gradingContrast: number = 1.00;
  private gradingSaturation: number = 1.03;
  private gradingExposure: number = 1.02;
  private gradingVignette: number = 0.015;
  private gradingWarmth: number = 0.08;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.savedToneMapping = renderer.toneMapping === THREE.NoToneMapping
      ? THREE.ACESFilmicToneMapping
      : renderer.toneMapping;
    this.savedExposure = renderer.toneMappingExposure;

    renderer.getSize(this.sizeScratch);
    this.viewportWidth = Math.max(1, Math.round(this.sizeScratch.x || 1280));
    this.viewportHeight = Math.max(1, Math.round(this.sizeScratch.y || 720));

    // Stay lightweight on Balanced (medium) / Performance (fast): do NOT allocate FBOs/composer until enabled
    this.syncRendererToneMapping();
  }

  private ensureInitialized() {
    if (this.composer) return;

    const width = Math.max(1, Math.round(this.viewportWidth));
    const height = Math.max(1, Math.round(this.viewportHeight));

    // Create HalfFloatType HDR render target when WebGL2 supports it (eliminates 8-bit banding)
    const isWebGL2 = this.renderer.capabilities?.isWebGL2 ?? true;
    const renderTarget = new THREE.WebGLRenderTarget(width, height, {
      type: isWebGL2 ? THREE.HalfFloatType : THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat
    });
    renderTarget.texture.name = 'RTXPipeline.HDRTarget';
    this.hdrRenderTarget = renderTarget;

    this.composer = new EffectComposer(this.renderer, renderTarget);
    this.composer.setSize(width, height);

    // 1. Scene render pass
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);

    // 2. Selective Unreal Bloom pass (high threshold isolates sun, torches, lanterns, lava, amethyst, ores)
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, Math.round(width / 2)), Math.max(1, Math.round(height / 2))),
      this.bloomStrength,
      this.bloomRadius,
      this.bloomThreshold
    );
    this.bloomPass.enabled = this.bloomEnabled;
    this.composer.addPass(this.bloomPass);

    // 3. 10-tap dithered Volumetric God Rays pass
    this.godRaysPass = new ShaderPass(GodRaysShader);
    this.godRaysPass.enabled = this.godRaysEnabled;
    this.composer.addPass(this.godRaysPass);

    // 4. Final ACES Filmic Grading & Output pass (handles tonemapping + sRGB once)
    this.gradingPass = new ShaderPass(RTXGradingShader);
    this.gradingPass.uniforms.contrast.value = this.gradingContrast;
    this.gradingPass.uniforms.saturation.value = this.gradingSaturation;
    this.gradingPass.uniforms.exposure.value = this.gradingExposure;
    this.gradingPass.uniforms.vignetteStrength.value = this.gradingVignette;
    this.gradingPass.uniforms.warmth.value = this.gradingWarmth;
    this.composer.addPass(this.gradingPass);
  }

  private syncRendererToneMapping() {
    if (this.isEnabled) {
      if (this.renderer.toneMapping !== THREE.NoToneMapping) {
        this.savedToneMapping = this.renderer.toneMapping;
      }
      this.renderer.toneMapping = THREE.NoToneMapping;
    } else {
      this.renderer.toneMapping =
        this.savedToneMapping === THREE.NoToneMapping
          ? THREE.ACESFilmicToneMapping
          : this.savedToneMapping;
    }
  }

  public setSize(width: number, height: number) {
    const safeW = Number.isFinite(width) ? Math.max(1, Math.round(width)) : 1;
    const safeH = Number.isFinite(height) ? Math.max(1, Math.round(height)) : 1;
    this.viewportWidth = safeW;
    this.viewportHeight = safeH;

    if (this.composer) {
      this.composer.setSize(safeW, safeH);
    }
    if (this.bloomPass) {
      this.bloomPass.setSize(Math.max(1, Math.round(safeW / 2)), Math.max(1, Math.round(safeH / 2)));
    }
    this.renderer.setSize(safeW, safeH, false);
    if (this.renderer.domElement) {
      this.renderer.domElement.style.width = '100vw';
      this.renderer.domElement.style.height = '100vh';
    }
  }

  public updateSun(sunWorldPos: THREE.Vector3, sunElevation: number, timeSeconds: number, isHeadUnderwater: boolean) {
    if (!this.isEnabled || !this.composer || !this.godRaysPass || !this.gradingPass) {
      return;
    }

    this.tempVec.copy(sunWorldPos).project(this.camera);

    const inFront = this.tempVec.z < 1.0;
    const screenX = (this.tempVec.x + 1.0) / 2.0;
    const screenY = (this.tempVec.y + 1.0) / 2.0;

    const onScreen = inFront && screenX >= -0.25 && screenX <= 1.25 && screenY >= -0.25 && screenY <= 1.25;
    const shouldRunRays = this.isEnabled && this.godRaysEnabled && onScreen && sunElevation > -0.02 && !isHeadUnderwater;
    this.godRaysPass.enabled = shouldRunRays;

    if (shouldRunRays) {
      const centerDist = Math.hypot(screenX - 0.5, screenY - 0.5);
      const rayFactor = Math.max(0, 1.0 - centerDist * 0.72);
      const elevFade = Math.min(1.0, Math.max(0.0, (sunElevation + 0.02) * 4.5));

      this.godRaysPass.uniforms.sunScreenPos.value.set(screenX, screenY);
      this.godRaysPass.uniforms.sunVisibility.value = rayFactor * elevFade;

      if (sunElevation < 0.28) {
        this.godRaysPass.uniforms.sunColor.value.setRGB(1.0, 0.66, 0.34);
      } else {
        this.godRaysPass.uniforms.sunColor.value.setRGB(1.0, 0.92, 0.74);
      }
    } else {
      this.godRaysPass.uniforms.sunVisibility.value = 0.0;
    }

    this.gradingPass.uniforms.time.value = timeSeconds;
    this.gradingPass.uniforms.isUnderwater.value = isHeadUnderwater ? 1.0 : 0.0;
    const goldenWarmthBoost = THREE.MathUtils.clamp(1.0 - Math.abs(sunElevation - 0.08) / 0.28, 0.0, 1.0) * 0.065;
    const baseWarmth =
      this.currentPreset === 'cinematic' ? 0.14 :
      this.currentPreset === 'ultra' ? 0.11 :
      this.currentPreset === 'high' ? 0.08 : 0.04;
    this.gradingPass.uniforms.warmth.value = baseWarmth + goldenWarmthBoost;
  }

  public setGraphicsPreset(preset: AnyGraphicsPreset) {
    const normalized = normalizeGraphicsPreset(preset);
    this.currentPreset = normalized;
    const cfg = GRAPHICS_PRESET_CONFIGS[normalized];

    this.isEnabled = cfg.pipelineEnabled;
    this.bloomEnabled = cfg.bloomEnabled;
    this.godRaysEnabled = cfg.godRaysEnabled;

    this.bloomStrength = cfg.bloomStrength;
    this.bloomRadius = cfg.bloomRadius;
    this.bloomThreshold = cfg.bloomThreshold;

    this.gradingContrast = cfg.contrast;
    this.gradingSaturation = cfg.saturation;
    this.gradingExposure = cfg.exposure;
    this.gradingVignette = cfg.vignetteStrength;
    this.gradingWarmth =
      normalized === 'cinematic' ? 0.14 :
      normalized === 'ultra' ? 0.11 :
      normalized === 'high' ? 0.08 : 0.04;

    if (!cfg.pipelineEnabled) {
      this.isEnabled = false;
      if (this.bloomPass) this.bloomPass.enabled = false;
      if (this.godRaysPass) this.godRaysPass.enabled = false;
      const directToneMapping =
        normalized === 'potato' || normalized === 'low'
          ? THREE.LinearToneMapping
          : THREE.ACESFilmicToneMapping;
      this.savedToneMapping = directToneMapping;
      this.renderer.toneMapping = directToneMapping;
      this.renderer.toneMappingExposure = cfg.exposure;
    } else {
      this.ensureInitialized();
      if (this.bloomPass) {
        this.bloomPass.strength = this.bloomStrength;
        this.bloomPass.radius = this.bloomRadius;
        this.bloomPass.threshold = this.bloomThreshold;
        this.bloomPass.enabled = cfg.bloomEnabled;
      }
      if (this.godRaysPass) {
        this.godRaysPass.enabled = cfg.godRaysEnabled;
      }
      if (this.gradingPass) {
        this.gradingPass.uniforms.contrast.value = this.gradingContrast;
        this.gradingPass.uniforms.saturation.value = this.gradingSaturation;
        this.gradingPass.uniforms.exposure.value = this.gradingExposure;
        this.gradingPass.uniforms.vignetteStrength.value = this.gradingVignette;
        this.gradingPass.uniforms.warmth.value = this.gradingWarmth;
      }
      this.syncRendererToneMapping();
    }
  }

  public toggleGodRays(): boolean {
    this.godRaysEnabled = !this.godRaysEnabled;
    if (this.godRaysEnabled && !this.isEnabled) {
      this.isEnabled = true;
      this.ensureInitialized();
      this.syncRendererToneMapping();
    } else if (!this.godRaysEnabled && !this.bloomEnabled && !GRAPHICS_PRESET_CONFIGS[this.currentPreset].pipelineEnabled) {
      this.isEnabled = false;
      this.syncRendererToneMapping();
    }
    if (this.godRaysPass) {
      this.godRaysPass.enabled = this.godRaysEnabled && this.isEnabled;
    }
    return this.godRaysEnabled;
  }

  public toggleBloom(): boolean {
    this.bloomEnabled = !this.bloomEnabled;
    if (this.bloomEnabled && !this.isEnabled) {
      this.isEnabled = true;
      this.ensureInitialized();
      this.syncRendererToneMapping();
    } else if (!this.bloomEnabled && !this.godRaysEnabled && !GRAPHICS_PRESET_CONFIGS[this.currentPreset].pipelineEnabled) {
      this.isEnabled = false;
      this.syncRendererToneMapping();
    }
    if (this.bloomPass) {
      this.bloomPass.enabled = this.bloomEnabled && this.isEnabled;
    }
    return this.bloomEnabled;
  }

  public render(dt: number) {
    if (this.isEnabled) {
      this.ensureInitialized();
      if (this.renderer.toneMapping !== THREE.NoToneMapping) {
        this.savedToneMapping = this.renderer.toneMapping;
        this.renderer.toneMapping = THREE.NoToneMapping;
      }
      this.composer!.render(dt);
    } else {
      if (this.renderer.toneMapping === THREE.NoToneMapping && this.savedToneMapping !== THREE.NoToneMapping) {
        this.renderer.toneMapping = this.savedToneMapping;
      }
      this.renderer.render(this.scene, this.camera);
    }
  }

  public dispose() {
    this.composer?.dispose();
    this.hdrRenderTarget?.dispose();
    this.bloomPass?.dispose();
    this.godRaysPass?.dispose();
    this.gradingPass?.dispose();
    this.composer = null;
    this.hdrRenderTarget = null;
    this.renderPass = null;
    this.bloomPass = null;
    this.godRaysPass = null;
    this.gradingPass = null;
  }
}
