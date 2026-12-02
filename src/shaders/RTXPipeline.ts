import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import {
  AnyGraphicsPreset,
  GRAPHICS_PRESET_CONFIGS,
  GRAPHICS_VARIANT_CONFIGS,
  GraphicsPreset,
  GraphicsVariant,
  normalizeGraphicsPreset,
  normalizeGraphicsVariant
} from '../config/GraphicsSettings';

// Combined Depth-Aware Contact AO (SSAO) + Depth-Occluded Volumetric God Rays Shader
const AtmosphereDepthShader = {
  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    hasDepth: { value: 0.0 },
    resolution: { value: new THREE.Vector2(1280, 720) },
    cameraNear: { value: 0.1 },
    cameraFar: { value: 1200.0 },
    ssaoStrength: { value: 0.55 },
    raysEnabled: { value: 0.0 },
    sunScreenPos: { value: new THREE.Vector2(0.5, 0.5) },
    sunColor: { value: new THREE.Color(1.0, 0.90, 0.68) },
    sunVisibility: { value: 0.0 },
    godRaysMult: { value: 1.0 },
    density: { value: 0.88 },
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
    uniform sampler2D tDepth;
    uniform float hasDepth;
    uniform vec2 resolution;
    uniform float cameraNear;
    uniform float cameraFar;
    uniform float ssaoStrength;
    uniform float raysEnabled;
    uniform vec2 sunScreenPos;
    uniform vec3 sunColor;
    uniform float sunVisibility;
    uniform float godRaysMult;
    uniform float density;
    uniform float weight;
    uniform float decay;
    uniform float exposure;
    varying vec2 vUv;

    // Jorge Jimenez's Interleaved Gradient Noise to eliminate radial & AO banding
    float interleavedGradientNoise(vec2 screenPos) {
      vec3 magic = vec3(0.06711056, 0.00583715, 52.9829189);
      return fract(magic.z * fract(dot(screenPos, magic.xy)));
    }

    float linearizeDepth(float d, float nearZ, float farZ) {
      float ndcZ = d * 2.0 - 1.0;
      return (2.0 * nearZ * farZ) / max(0.0001, farZ + nearZ - ndcZ * (farZ - nearZ));
    }

    void main() {
      vec4 baseColor = texture2D(tDiffuse, vUv);
      vec3 outRgb = baseColor.rgb;
      float noise = interleavedGradientNoise(gl_FragCoord.xy);

      // 1. 8-Tap Horizon-Aware Screen-Space Contact AO (grounds corners, grass blades & blocks cleanly)
      if (hasDepth > 0.5 && ssaoStrength > 0.01) {
        float centerRaw = texture2D(tDepth, vUv).r;
        if (centerRaw < 0.9990) {
          float viewZ = linearizeDepth(centerRaw, cameraNear, cameraFar);
          float distFade = 1.0 - smoothstep(56.0, 96.0, viewZ);
          if (distFade > 0.01) {
            vec2 texel = 1.0 / max(resolution, vec2(1.0));
            float pxRadius = clamp(32.0 / max(viewZ, 1.2), 2.5, 22.0);
            float baseAngle = noise * 6.2831853;
            float occ = 0.0;

            for (int i = 0; i < 8; i++) {
              float fi = float(i);
              float ang = baseAngle + fi * 2.3999632; // golden angle spiral
              float ring = (fi + 0.5) / 8.0;
              vec2 tapUv = clamp(vUv + vec2(cos(ang), sin(ang)) * texel * pxRadius * ring, 0.001, 0.999);
              float tapRaw = texture2D(tDepth, tapUv).r;
              float tapZ = linearizeDepth(tapRaw, cameraNear, cameraFar);
              float dz = viewZ - tapZ;
              // Strict range check prevents dark halo outlines against distant sky/mountains
              float hit = smoothstep(0.055, 0.26, dz) * (1.0 - smoothstep(0.95, 2.15, dz));
              occ += hit;
            }

            float ao = 1.0 - clamp((occ / 8.0) * ssaoStrength * distFade * 0.68, 0.0, 0.48);
            outRgb *= ao;
          }
        }
      }

      // 2. Depth-Occluded 12-Tap Volumetric God Rays (shafts originate strictly from sky pixels)
      if (raysEnabled > 0.5 && sunVisibility > 0.001) {
        const int NUM_SAMPLES = 12;
        vec2 deltaTextCoord = (vUv - sunScreenPos) * (1.0 / float(NUM_SAMPLES)) * density;
        vec2 textCoord = vUv - deltaTextCoord * noise;
        float illuminationDecay = pow(decay, noise);
        vec3 rayAccum = vec3(0.0);

        for (int i = 0; i < NUM_SAMPLES; i++) {
          textCoord -= deltaTextCoord;
          vec2 clampedUv = clamp(textCoord, 0.0, 1.0);
          vec3 sampleCol = texture2D(tDiffuse, clampedUv).rgb;
          float luma = dot(sampleCol, vec3(0.2126, 0.7152, 0.0722));

          float shaftMask;
          if (hasDepth > 0.5) {
            float sampleDepth = texture2D(tDepth, clampedUv).r;
            float skyOccluded = smoothstep(0.9975, 0.9993, sampleDepth);
            shaftMask = skyOccluded * smoothstep(0.32, 0.95, luma);
          } else {
            shaftMask = smoothstep(0.62, 1.15, luma);
          }

          rayAccum += sampleCol * shaftMask * illuminationDecay * weight;
          illuminationDecay *= decay;
        }

        vec3 finalRays = rayAccum * sunColor * exposure * sunVisibility * godRaysMult * 1.60;
        outRgb += finalRays;
      }

      gl_FragColor = vec4(outRgb, baseColor.a);
    }
  `
};

class AtmosphereDepthPass extends ShaderPass {
  constructor() {
    super(AtmosphereDepthShader);
    this.material.depthTest = false;
    this.material.depthWrite = false;
  }

  public override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime: number,
    maskActive: boolean
  ) {
    const depthTex = readBuffer?.depthTexture ?? null;
    this.uniforms.tDepth.value = depthTex;
    this.uniforms.hasDepth.value = depthTex ? 1.0 : 0.0;
    super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
  }
}

// Cinematic RTX Grading, 5-Tap CAS-Lite Sharpening, Shadow-Safe ACES Filmic & Underwater Caustics
const RTXGradingShader = {
  uniforms: {
    tDiffuse: { value: null },
    resolution: { value: new THREE.Vector2(1280, 720) },
    time: { value: 0.0 },
    vignetteStrength: { value: 0.015 },
    saturation: { value: 1.04 },
    contrast: { value: 1.02 },
    exposure: { value: 1.03 },
    warmth: { value: 0.04 },
    shadowCoolness: { value: 0.16 },
    sharpenStrength: { value: 0.28 },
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
    uniform vec2 resolution;
    uniform float time;
    uniform float vignetteStrength;
    uniform float saturation;
    uniform float contrast;
    uniform float exposure;
    uniform float warmth;
    uniform float shadowCoolness;
    uniform float sharpenStrength;
    uniform float isUnderwater;
    varying vec2 vUv;

    // Three.js / Narkowicz RRT+ODT ACES Filmic tonemapping curve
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

    vec3 sampleCasSharpened(sampler2D tex, vec2 uv, vec2 res, float strength) {
      vec4 centerSample = texture2D(tex, uv);
      vec3 c = centerSample.rgb;
      if (strength <= 0.01) return c;

      vec2 texel = 1.0 / max(res, vec2(1.0));
      vec3 n = texture2D(tex, clamp(uv + vec2(0.0, texel.y), 0.001, 0.999)).rgb;
      vec3 s = texture2D(tex, clamp(uv - vec2(0.0, texel.y), 0.001, 0.999)).rgb;
      vec3 e = texture2D(tex, clamp(uv + vec2(texel.x, 0.0), 0.001, 0.999)).rgb;
      vec3 w = texture2D(tex, clamp(uv - vec2(texel.x, 0.0), 0.001, 0.999)).rgb;

      float lc = dot(c, vec3(0.299, 0.587, 0.114));
      float ln = dot(n, vec3(0.299, 0.587, 0.114));
      float ls = dot(s, vec3(0.299, 0.587, 0.114));
      float le = dot(e, vec3(0.299, 0.587, 0.114));
      float lw = dot(w, vec3(0.299, 0.587, 0.114));

      float mnL = min(lc, min(min(ln, ls), min(le, lw)));
      float mxL = max(lc, max(max(ln, ls), max(le, lw)));
      float softRange = max(mxL - mnL, 0.0001);
      float amp = clamp(min(mnL, max(1.0 - mxL, 0.0)) / max(mxL, 0.02), 0.0, 1.0);
      // Suppress sharpening on already high-contrast silhouettes to prevent aliasing halo
      float edgeMask = 1.0 - smoothstep(0.35, 0.85, softRange);
      float wTap = -0.14 * strength * sqrt(amp) * edgeMask;

      vec3 sharp = (c + (n + s + e + w) * wTap) / (1.0 + 4.0 * wTap);
      return clamp(sharp, min(c, min(min(n, s), min(e, w))) * 0.92, max(c, max(max(n, s), max(e, w))) * 1.08);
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
        rgb = sampleCasSharpened(tDiffuse, uv, resolution, sharpenStrength);
        alpha = tex.a;
      }

      // Single-stage HDR exposure & ACES Filmic tonemapping (linear HDR -> display [0,1])
      vec3 hdr = max(rgb, vec3(0.0)) * exposure;
      rgb = ACESFilmic(hdr);

      // Cool skylight fill in deep shadows (prevents crushed maroon/black shadows during sunset/night)
      float lumPost = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
      float shadowMask = 1.0 - smoothstep(0.03, 0.36, lumPost);
      rgb += vec3(0.004, 0.013, 0.028) * shadowCoolness * shadowMask;

      // Subtle highlight warmth on sunlit peaks without muddying shadows
      rgb += vec3(0.042, 0.022, -0.010) * warmth * smoothstep(0.45, 0.94, lumPost);

      // Shadow-preserving S-curve contrast & natural saturation
      vec3 sCurve = rgb * rgb * (3.0 - 2.0 * rgb);
      rgb = clamp(mix(rgb, sCurve, clamp((contrast - 1.0) * 1.45, -0.45, 0.65)), 0.0, 1.0);
      float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
      rgb = clamp(mix(vec3(luma), rgb, saturation), 0.0, 1.0);

      // Gentle optical vignette
      vec2 coord = (vUv - 0.5) * 2.0;
      float vig = 1.0 - dot(coord, coord) * vignetteStrength;
      rgb *= clamp(vig, 0.0, 1.0);

      // Underwater azure optical absorption and subtle sunlit surface caustic shimmer
      if (isUnderwater > 0.5) {
        rgb = mix(rgb, vec3(0.03, 0.24, 0.44), 0.14);
        vec2 cUv = uv * 6.5 + vec2(time * 0.14, time * 0.10);
        float c1 = rtxVoronoi(cUv, time * 1.15);
        float c2 = rtxVoronoi(cUv * 1.55 + vec2(3.7, -2.4), time * 0.95);
        float submergedCaustics = clamp(c1 * 0.6 + c2 * 0.5, 0.0, 1.0);
        float dappleMask = smoothstep(0.10, 0.85, uv.y) * smoothstep(0.04, 0.48, lumPost);
        rgb += vec3(0.24, 0.70, 0.98) * submergedCaustics * (0.055 * dappleMask);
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
  public atmospherePass: AtmosphereDepthPass | null = null;
  public bloomPass: UnrealBloomPass | null = null;
  public godRaysPass: ShaderPass | null = null;
  public gradingPass: ShaderPass | null = null;

  public isEnabled: boolean = false;
  public godRaysEnabled: boolean = false;
  public bloomEnabled: boolean = false;
  public currentPreset: GraphicsPreset = 'medium';
  public currentVariant: GraphicsVariant = 'photoreal';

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

  // Cached preset * variant parameters so switching stays synchronized before & after init
  private bloomStrength: number = 0.15;
  private bloomRadius: number = 0.35;
  private bloomThreshold: number = 0.92;
  private gradingContrast: number = 1.02;
  private gradingSaturation: number = 1.04;
  private gradingExposure: number = 1.03;
  private gradingVignette: number = 0.015;
  private gradingWarmth: number = 0.04;
  private gradingShadowCoolness: number = 0.16;
  private gradingSharpen: number = 0.28;
  private effectiveSsao: number = 0.55;
  private godRaysMult: number = 1.0;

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

  private getEffectiveDimensions(width: number, height: number): { effW: number; effH: number } {
    const dpr = this.renderer.getPixelRatio ? this.renderer.getPixelRatio() : 1;
    const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    return {
      effW: Math.max(1, Math.round(width * safeDpr)),
      effH: Math.max(1, Math.round(height * safeDpr))
    };
  }

  private syncComposerDepthTextures(effW: number, effH: number) {
    if (!this.composer) return;
    const isWebGL2 = this.renderer.capabilities?.isWebGL2 ?? true;
    if (!isWebGL2 || typeof THREE.DepthTexture !== 'function') return;

    const seenSources = new Set<any>();
    for (const rt of [this.composer.renderTarget1, this.composer.renderTarget2]) {
      if (!rt) continue;
      const needsFresh =
        !rt.depthTexture ||
        seenSources.has(rt.depthTexture.source) ||
        rt.depthTexture.image?.width !== effW ||
        rt.depthTexture.image?.height !== effH;
      if (needsFresh) {
        rt.depthTexture?.dispose();
        const depthTex = new THREE.DepthTexture(effW, effH, THREE.UnsignedIntType);
        depthTex.minFilter = THREE.NearestFilter;
        depthTex.magFilter = THREE.NearestFilter;
        rt.depthTexture = depthTex;
        rt.dispose();
      }
      if (rt.depthTexture?.source) {
        seenSources.add(rt.depthTexture.source);
      }
    }
  }

  private recomputeEffectiveParameters() {
    const pCfg = GRAPHICS_PRESET_CONFIGS[this.currentPreset];
    const vCfg = GRAPHICS_VARIANT_CONFIGS[this.currentVariant];

    this.bloomStrength = pCfg.bloomStrength * vCfg.bloomMult;
    this.bloomRadius = pCfg.bloomRadius;
    this.bloomThreshold = pCfg.bloomThreshold;

    this.gradingContrast = pCfg.contrast * vCfg.contrast;
    this.gradingSaturation = pCfg.saturation * vCfg.saturation;
    this.gradingExposure = pCfg.exposure * vCfg.exposureMult;
    this.gradingVignette = pCfg.vignetteStrength * vCfg.vignetteMult;
    this.gradingWarmth = vCfg.warmth;
    this.gradingShadowCoolness = vCfg.shadowCoolness;
    this.gradingSharpen = pCfg.sharpenStrength * vCfg.sharpenMult;
    this.effectiveSsao = pCfg.ssaoStrength * vCfg.ssaoMult;
    this.godRaysMult = vCfg.godRaysMult;
  }

  private applyUniforms() {
    if (this.bloomPass) {
      this.bloomPass.strength = this.bloomStrength;
      this.bloomPass.radius = this.bloomRadius;
      this.bloomPass.threshold = this.bloomThreshold;
      this.bloomPass.enabled = this.bloomEnabled && this.isEnabled;
    }
    if (this.atmospherePass) {
      this.atmospherePass.uniforms.ssaoStrength.value = this.effectiveSsao;
      this.atmospherePass.uniforms.godRaysMult.value = this.godRaysMult;
      this.atmospherePass.uniforms.cameraNear.value = this.camera.near;
      this.atmospherePass.uniforms.cameraFar.value = this.camera.far;
      this.atmospherePass.enabled = this.isEnabled && (this.godRaysEnabled || this.effectiveSsao > 0.01);
    }
    if (this.gradingPass) {
      this.gradingPass.uniforms.contrast.value = this.gradingContrast;
      this.gradingPass.uniforms.saturation.value = this.gradingSaturation;
      this.gradingPass.uniforms.exposure.value = this.gradingExposure;
      this.gradingPass.uniforms.vignetteStrength.value = this.gradingVignette;
      this.gradingPass.uniforms.warmth.value = this.gradingWarmth;
      this.gradingPass.uniforms.shadowCoolness.value = this.gradingShadowCoolness;
      this.gradingPass.uniforms.sharpenStrength.value = this.gradingSharpen;
    }
    if (!this.isEnabled) {
      this.renderer.toneMappingExposure = this.gradingExposure;
    }
  }

  private ensureInitialized() {
    if (this.composer) return;

    const width = Math.max(1, Math.round(this.viewportWidth));
    const height = Math.max(1, Math.round(this.viewportHeight));
    const { effW, effH } = this.getEffectiveDimensions(width, height);

    // Create HalfFloatType HDR render target when WebGL2 supports it (eliminates 8-bit banding)
    const isWebGL2 = this.renderer.capabilities?.isWebGL2 ?? true;
    const renderTarget = new THREE.WebGLRenderTarget(effW, effH, {
      type: isWebGL2 ? THREE.HalfFloatType : THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat
    });
    renderTarget.texture.name = 'RTXPipeline.HDRTarget';
    this.hdrRenderTarget = renderTarget;

    this.composer = new EffectComposer(this.renderer, renderTarget);
    this.composer.setSize(width, height);
    this.syncComposerDepthTextures(effW, effH);

    // 1. Scene render pass (captures linear HDR color + hardware depth)
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);

    // 2. Combined Depth-Aware Contact AO (SSAO) + Depth-Occluded Volumetric God Rays pass
    this.atmospherePass = new AtmosphereDepthPass();
    this.atmospherePass.uniforms.resolution.value.set(effW, effH);
    this.atmospherePass.uniforms.cameraNear.value = this.camera.near;
    this.atmospherePass.uniforms.cameraFar.value = this.camera.far;
    this.godRaysPass = this.atmospherePass;
    this.composer.addPass(this.atmospherePass);

    // 3. Selective Unreal Bloom pass (high threshold isolates sun, torches, lanterns, lava, amethyst, ores)
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, Math.round(effW / 2)), Math.max(1, Math.round(effH / 2))),
      this.bloomStrength,
      this.bloomRadius,
      this.bloomThreshold
    );
    this.bloomPass.enabled = this.bloomEnabled;
    this.composer.addPass(this.bloomPass);

    // 4. Final 5-Tap CAS-Lite Sharpening + ACES Filmic Grading & Output pass (tonemap + sRGB once)
    this.gradingPass = new ShaderPass(RTXGradingShader);
    this.gradingPass.material.depthTest = false;
    this.gradingPass.material.depthWrite = false;
    this.gradingPass.uniforms.resolution.value.set(effW, effH);
    this.composer.addPass(this.gradingPass);

    this.applyUniforms();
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
    const { effW, effH } = this.getEffectiveDimensions(safeW, safeH);

    if (this.composer) {
      this.composer.setSize(safeW, safeH);
      this.syncComposerDepthTextures(effW, effH);
    }
    if (this.atmospherePass) {
      this.atmospherePass.uniforms.resolution.value.set(effW, effH);
    }
    if (this.bloomPass) {
      this.bloomPass.setSize(Math.max(1, Math.round(effW / 2)), Math.max(1, Math.round(effH / 2)));
    }
    if (this.gradingPass) {
      this.gradingPass.uniforms.resolution.value.set(effW, effH);
    }
    this.renderer.setSize(safeW, safeH, false);
    if (this.renderer.domElement) {
      this.renderer.domElement.style.width = '100vw';
      this.renderer.domElement.style.height = '100vh';
    }
  }

  public updateSun(
    sunWorldPos: THREE.Vector3,
    sunElevation: number,
    timeSeconds: number,
    isHeadUnderwater: boolean,
    sunIntensity: number = 1.0
  ) {
    if (!this.isEnabled || !this.composer || !this.atmospherePass || !this.gradingPass) {
      return;
    }

    this.tempVec.copy(sunWorldPos).project(this.camera);

    const inFront = this.tempVec.z < 1.0;
    const screenX = (this.tempVec.x + 1.0) / 2.0;
    const screenY = (this.tempVec.y + 1.0) / 2.0;

    const onScreen = inFront && screenX >= -0.25 && screenX <= 1.25 && screenY >= -0.25 && screenY <= 1.25;
    const shouldRunRays = this.isEnabled && this.godRaysEnabled && onScreen && sunElevation > -0.02 && !isHeadUnderwater;
    const effectiveSsao = isHeadUnderwater ? 0.0 : this.effectiveSsao;

    this.atmospherePass.uniforms.cameraNear.value = this.camera.near;
    this.atmospherePass.uniforms.cameraFar.value = this.camera.far;
    this.atmospherePass.uniforms.ssaoStrength.value = effectiveSsao;
    this.atmospherePass.uniforms.raysEnabled.value = shouldRunRays ? 1.0 : 0.0;
    this.atmospherePass.enabled = this.isEnabled && (shouldRunRays || effectiveSsao > 0.01);

    if (shouldRunRays) {
      const centerDist = Math.hypot(screenX - 0.5, screenY - 0.5);
      const rayFactor = Math.max(0, 1.0 - centerDist * 0.72);
      const elevFade = Math.min(1.0, Math.max(0.0, (sunElevation + 0.02) * 4.5));
      const weatherAtten = 0.42 + 0.58 * THREE.MathUtils.clamp(sunIntensity, 0.0, 1.0);

      this.atmospherePass.uniforms.sunScreenPos.value.set(screenX, screenY);
      this.atmospherePass.uniforms.sunVisibility.value = rayFactor * elevFade * weatherAtten;

      if (sunElevation < 0.28) {
        this.atmospherePass.uniforms.sunColor.value.setRGB(1.0, 0.68, 0.36);
      } else {
        this.atmospherePass.uniforms.sunColor.value.setRGB(1.0, 0.93, 0.76);
      }
    } else {
      this.atmospherePass.uniforms.sunVisibility.value = 0.0;
    }

    this.gradingPass.uniforms.time.value = timeSeconds;
    this.gradingPass.uniforms.isUnderwater.value = isHeadUnderwater ? 1.0 : 0.0;
    const goldenWarmthBoost =
      THREE.MathUtils.clamp(1.0 - Math.abs(sunElevation - 0.08) / 0.28, 0.0, 1.0) *
      (this.currentVariant === 'vanilla-plus' ? 0.02 : 0.05);
    this.gradingPass.uniforms.warmth.value = this.gradingWarmth + goldenWarmthBoost;
  }

  public setGraphicsPreset(preset: AnyGraphicsPreset) {
    const normalized = normalizeGraphicsPreset(preset);
    this.currentPreset = normalized;
    const cfg = GRAPHICS_PRESET_CONFIGS[normalized];

    this.isEnabled = cfg.pipelineEnabled;
    this.bloomEnabled = cfg.bloomEnabled;
    this.godRaysEnabled = cfg.godRaysEnabled;
    this.recomputeEffectiveParameters();

    if (!cfg.pipelineEnabled) {
      this.isEnabled = false;
      if (this.bloomPass) this.bloomPass.enabled = false;
      if (this.atmospherePass) this.atmospherePass.enabled = false;
      const directToneMapping =
        normalized === 'potato' || normalized === 'low'
          ? THREE.LinearToneMapping
          : THREE.ACESFilmicToneMapping;
      this.savedToneMapping = directToneMapping;
      this.renderer.toneMapping = directToneMapping;
      this.renderer.toneMappingExposure = this.gradingExposure;
    } else {
      this.ensureInitialized();
      this.applyUniforms();
      this.syncRendererToneMapping();
    }
  }

  public setGraphicsVariant(variant: GraphicsVariant | string) {
    this.currentVariant = normalizeGraphicsVariant(variant);
    this.recomputeEffectiveParameters();
    this.applyUniforms();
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
    if (this.atmospherePass) {
      this.atmospherePass.uniforms.raysEnabled.value = this.godRaysEnabled && this.isEnabled ? 1.0 : 0.0;
      this.atmospherePass.enabled = this.isEnabled && (this.godRaysEnabled || this.effectiveSsao > 0.01);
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
    this.composer?.renderTarget1?.depthTexture?.dispose();
    this.composer?.renderTarget2?.depthTexture?.dispose();
    this.composer?.dispose();
    this.hdrRenderTarget?.depthTexture?.dispose();
    this.hdrRenderTarget?.dispose();
    this.atmospherePass?.dispose();
    this.bloomPass?.dispose();
    this.gradingPass?.dispose();
    this.composer = null;
    this.hdrRenderTarget = null;
    this.renderPass = null;
    this.atmospherePass = null;
    this.godRaysPass = null;
    this.bloomPass = null;
    this.gradingPass = null;
  }
}
