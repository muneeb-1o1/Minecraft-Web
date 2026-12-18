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

export interface AdaptiveRtxQualityOptions {
  ssrEnabled?: boolean;
  ssaoScale?: number;
  bloomRate?: number;
  halfResScale?: number;
}

export interface OpaqueSnapshotInfo {
  colorTexture: THREE.Texture;
  depthTexture: THREE.DepthTexture | null;
  puddleColorTexture: THREE.Texture | null;
  prevViewProjMatrix: THREE.Matrix4;
  width: number;
  height: number;
  camera: THREE.PerspectiveCamera;
}

const CopyOpaqueShader = {
  uniforms: {
    tOpaqueColor: { value: null },
    tOpaqueDepth: { value: null }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tOpaqueColor;
    uniform sampler2D tOpaqueDepth;
    varying vec2 vUv;
    void main() {
      gl_FragColor = texture2D(tOpaqueColor, vUv);
      #if __VERSION__ >= 300
        gl_FragDepth = texture2D(tOpaqueDepth, vUv).r;
      #endif
    }
  `
};

const BlitCopyShader = {
  uniforms: {
    tDiffuse: { value: null }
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
    varying vec2 vUv;
    void main() {
      gl_FragColor = texture2D(tDiffuse, vUv);
    }
  `
};

// Splits scene rendering into Opaque/Cutout/Sky (Layer 0 -> snapshot) + Translucent Water/Ice/Glass (Layer 1)
class SplitSceneRenderPass extends RenderPass {
  public opaqueTarget: THREE.WebGLRenderTarget | null = null;
  public halfHistoryTarget: THREE.WebGLRenderTarget | null = null;
  public surfaceWetness: number = 0;
  public ssrActive: boolean = true;
  public onSnapshot?: (info: OpaqueSnapshotInfo) => void;

  private copyMat: THREE.ShaderMaterial;
  private blitMat: THREE.ShaderMaterial;
  private fsQuadMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private fsScene: THREE.Scene;
  private fsCam: THREE.OrthographicCamera;
  private prevViewProj: THREE.Matrix4 = new THREE.Matrix4();
  private hasPrevViewProj: boolean = false;

  constructor(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    onSnapshot?: (info: OpaqueSnapshotInfo) => void
  ) {
    super(scene, camera);
    this.onSnapshot = onSnapshot;
    this.copyMat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(CopyOpaqueShader.uniforms),
      vertexShader: CopyOpaqueShader.vertexShader,
      fragmentShader: CopyOpaqueShader.fragmentShader,
      depthTest: true,
      depthWrite: true,
      depthFunc: THREE.AlwaysDepth
    });
    this.blitMat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(BlitCopyShader.uniforms),
      vertexShader: BlitCopyShader.vertexShader,
      fragmentShader: BlitCopyShader.fragmentShader,
      depthTest: false,
      depthWrite: false
    });
    this.fsQuadMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.copyMat);
    this.fsQuadMesh.frustumCulled = false;
    this.fsScene = new THREE.Scene();
    this.fsScene.add(this.fsQuadMesh);
    this.fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  private ensureTargets(effW: number, effH: number, isWebGL2: boolean) {
    if (
      !this.opaqueTarget ||
      this.opaqueTarget.width !== effW ||
      this.opaqueTarget.height !== effH
    ) {
      this.opaqueTarget?.depthTexture?.dispose();
      this.opaqueTarget?.dispose();
      const depthTex = new THREE.DepthTexture(effW, effH, THREE.UnsignedIntType);
      depthTex.minFilter = THREE.NearestFilter;
      depthTex.magFilter = THREE.NearestFilter;
      this.opaqueTarget = new THREE.WebGLRenderTarget(effW, effH, {
        type: isWebGL2 ? THREE.HalfFloatType : THREE.UnsignedByteType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        depthBuffer: true,
        depthTexture: depthTex
      });
      this.opaqueTarget.texture.name = 'RTXPipeline.OpaqueSnapshot';
    }

    if (this.surfaceWetness > 0.03 && this.ssrActive) {
      const halfW = Math.max(1, Math.round(effW / 2));
      const halfH = Math.max(1, Math.round(effH / 2));
      if (
        !this.halfHistoryTarget ||
        this.halfHistoryTarget.width !== halfW ||
        this.halfHistoryTarget.height !== halfH
      ) {
        this.halfHistoryTarget?.dispose();
        this.halfHistoryTarget = new THREE.WebGLRenderTarget(halfW, halfH, {
          type: isWebGL2 ? THREE.HalfFloatType : THREE.UnsignedByteType,
          minFilter: THREE.LinearFilter,
          magFilter: THREE.LinearFilter,
          format: THREE.RGBAFormat,
          depthBuffer: false,
          stencilBuffer: false
        });
        this.halfHistoryTarget.texture.name = 'RTXPipeline.HalfHistory';
      }
    }
  }

  public override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime: number,
    maskActive: boolean
  ) {
    const isWebGL2 = renderer.capabilities?.isWebGL2 ?? true;
    const canSplit = Boolean(readBuffer && isWebGL2 && typeof THREE.DepthTexture === 'function');
    if (!canSplit) {
      super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
      return;
    }

    const effW = Math.max(1, readBuffer.width);
    const effH = Math.max(1, readBuffer.height);
    this.ensureTargets(effW, effH, isWebGL2);

    const cam = this.camera as THREE.PerspectiveCamera;
    if (!this.hasPrevViewProj) {
      this.prevViewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      this.hasPrevViewProj = true;
    }

    const prevMask = cam.layers.mask;
    const prevAutoClear = renderer.autoClear;
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevBackground = this.scene.background;

    try {
      // 1. Layer 0 (Opaque + Cutout + SkyDome + Mobs + Clouds) -> opaqueTarget
      cam.layers.set(0);
      renderer.setRenderTarget(this.opaqueTarget);
      renderer.autoClear = true;
      renderer.clear(true, true, true);
      renderer.render(this.scene, cam);

      // 2. Expose completed Opaque Color + Depth (+ previous-frame half history for puddles) to Water/Terrain shaders
      const wantPuddle = this.surfaceWetness > 0.03 && this.ssrActive && this.halfHistoryTarget !== null;
      this.onSnapshot?.({
        colorTexture: this.opaqueTarget!.texture,
        depthTexture: this.opaqueTarget!.depthTexture,
        puddleColorTexture: wantPuddle ? this.halfHistoryTarget!.texture : null,
        prevViewProjMatrix: this.prevViewProj,
        width: effW,
        height: effH,
        camera: cam
      });

      // 3. Blit opaque color + hardware depth onto composer readBuffer (renderTarget1)
      this.copyMat.uniforms.tOpaqueColor.value = this.opaqueTarget!.texture;
      this.copyMat.uniforms.tOpaqueDepth.value = this.opaqueTarget!.depthTexture;
      this.fsQuadMesh.material = this.copyMat;
      renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
      renderer.autoClear = false;
      renderer.render(this.fsScene, this.fsCam);

      // 4. Layer 1 (Translucent Water, Ice, Glass, Portals) -> readBuffer (reuse shadow map from Step 1)
      // Temporarily null scene.background so WebGLRenderer does not repaint background over the opaque blit in caves/Nether/End
      this.scene.background = null;
      cam.layers.set(1);
      renderer.shadowMap.autoUpdate = false;
      renderer.render(this.scene, cam);

      // 5. Update previous-frame half-res history only while rainy/wet (0 ms cost on dry frames)
      if (this.surfaceWetness > 0.03 && this.ssrActive && this.halfHistoryTarget) {
        this.blitMat.uniforms.tDiffuse.value = this.opaqueTarget!.texture;
        this.fsQuadMesh.material = this.blitMat;
        renderer.setRenderTarget(this.halfHistoryTarget);
        renderer.render(this.fsScene, this.fsCam);
        this.prevViewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      }
    } finally {
      this.scene.background = prevBackground;
      cam.layers.mask = prevMask;
      renderer.autoClear = prevAutoClear;
      renderer.shadowMap.autoUpdate = prevShadowAuto;
    }
  }

  public override dispose() {
    this.opaqueTarget?.depthTexture?.dispose();
    this.opaqueTarget?.dispose();
    this.halfHistoryTarget?.dispose();
    this.copyMat.dispose();
    this.blitMat.dispose();
    this.fsQuadMesh.geometry.dispose();
    super.dispose?.();
  }
}

// Half-Res Depth/Normal-Reconstructed Horizon GTAO + Sun/Moon Volumetric Shafts Shader
const HalfResAtmosShader = {
  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    hasDepth: { value: 0.0 },
    resolution: { value: new THREE.Vector2(1280, 720) },
    cameraNear: { value: 0.1 },
    cameraFar: { value: 1200.0 },
    uProjectionMatrix: { value: new THREE.Matrix4() },
    uInvProjectionMatrix: { value: new THREE.Matrix4() },
    uSunDirView: { value: new THREE.Vector3(0.4, 0.8, -0.3) },
    uSunEl: { value: 0.6 },
    ssaoStrength: { value: 0.55 },
    raysEnabled: { value: 0.0 },
    sunScreenPos: { value: new THREE.Vector2(0.5, 0.5) },
    sunColor: { value: new THREE.Color(1.0, 0.90, 0.68) },
    sunVisibility: { value: 0.0 },
    moonScreenPos: { value: new THREE.Vector2(0.5, 0.5) },
    moonColor: { value: new THREE.Color(0.52, 0.72, 1.0) },
    moonVisibility: { value: 0.0 },
    godRaysMult: { value: 1.0 },
    density: { value: 0.90 },
    weight: { value: 0.012 },
    decay: { value: 0.942 },
    exposure: { value: 0.25 }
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
    uniform mat4 uProjectionMatrix;
    uniform mat4 uInvProjectionMatrix;
    uniform vec3 uSunDirView;
    uniform float uSunEl;
    uniform float ssaoStrength;
    uniform float raysEnabled;
    uniform vec2 sunScreenPos;
    uniform vec3 sunColor;
    uniform float sunVisibility;
    uniform vec2 moonScreenPos;
    uniform vec3 moonColor;
    uniform float moonVisibility;
    uniform float godRaysMult;
    uniform float density;
    uniform float weight;
    uniform float decay;
    uniform float exposure;
    varying vec2 vUv;

    float interleavedGradientNoise(vec2 screenPos) {
      vec3 magic = vec3(0.06711056, 0.00583715, 52.9829189);
      return fract(magic.z * fract(dot(screenPos, magic.xy)));
    }

    vec3 getViewPos(vec2 uv, float rawD) {
      vec4 clipPos = vec4(uv * 2.0 - 1.0, rawD * 2.0 - 1.0, 1.0);
      vec4 viewPos = uInvProjectionMatrix * clipPos;
      return viewPos.xyz / max(viewPos.w, 0.0001);
    }

    void main() {
      float ao = 1.0;
      vec3 shafts = vec3(0.0);
      float noise = interleavedGradientNoise(gl_FragCoord.xy);

      // 1. Half-Res Normal-Reconstructed Horizon GTAO (6 spiral taps) + 4-step Micro Contact Shadows
      if (hasDepth > 0.5 && ssaoStrength > 0.01) {
        float centerRaw = texture2D(tDepth, vUv).r;
        if (centerRaw < 0.9990) {
          vec3 centerV = getViewPos(vUv, centerRaw);
          float viewZ = -centerV.z;
          float distFade = 1.0 - smoothstep(54.0, 96.0, viewZ);
          if (distFade > 0.01) {
            vec2 fullTexel = 1.0 / max(resolution, vec2(1.0));
            float dL = texture2D(tDepth, clamp(vUv - vec2(fullTexel.x, 0.0), 0.001, 0.999)).r;
            float dR = texture2D(tDepth, clamp(vUv + vec2(fullTexel.x, 0.0), 0.001, 0.999)).r;
            float dD = texture2D(tDepth, clamp(vUv - vec2(0.0, fullTexel.y), 0.001, 0.999)).r;
            float dU = texture2D(tDepth, clamp(vUv + vec2(0.0, fullTexel.y), 0.001, 0.999)).r;

            vec3 dx = abs(dR - centerRaw) < abs(centerRaw - dL)
              ? getViewPos(vUv + vec2(fullTexel.x, 0.0), dR) - centerV
              : centerV - getViewPos(vUv - vec2(fullTexel.x, 0.0), dL);
            vec3 dy = abs(dU - centerRaw) < abs(centerRaw - dD)
              ? getViewPos(vUv + vec2(0.0, fullTexel.y), dU) - centerV
              : centerV - getViewPos(vUv - vec2(0.0, fullTexel.y), dD);

            vec3 viewN = cross(dx, dy);
            float nLen2 = dot(viewN, viewN);
            viewN = nLen2 > 1e-8 ? viewN * inversesqrt(nLen2) : vec3(0.0, 0.0, 1.0);
            if (dot(viewN, -centerV) < 0.0) viewN = -viewN;

            float pxRadius = clamp((0.68 * resolution.y * 0.5) / max(viewZ, 1.0), 2.0, 14.0);
            float baseAngle = noise * 6.2831853;
            float occ = 0.0;

            for (int i = 0; i < 6; i++) {
              float fi = float(i);
              float ang = baseAngle + fi * 2.3999632;
              float ring = (fi + 0.5) / 6.0;
              vec2 tapUv = clamp(vUv + vec2(cos(ang), sin(ang)) * fullTexel * pxRadius * ring, 0.001, 0.999);
              float tapRaw = texture2D(tDepth, tapUv).r;
              if (tapRaw < 0.9995) {
                vec3 diff = getViewPos(tapUv, tapRaw) - centerV;
                float d2 = dot(diff, diff);
                if (d2 > 0.0006 && d2 < 3.8) {
                  float horizon = max(0.0, dot(viewN, diff * inversesqrt(d2)) - 0.18);
                  float falloff = 1.0 - smoothstep(0.55, 3.8, d2);
                  occ += horizon * falloff;
                }
              }
            }

            ao = 1.0 - clamp((occ / 6.0) * ssaoStrength * distFade * 0.95, 0.0, 0.44);

            if (uSunEl > 0.05 && viewZ < 30.0) {
              vec3 rayD = normalize(uSunDirView);
              float cShadow = 1.0;
              vec3 p0 = centerV + viewN * 0.035;
              float stepD = 0.16;
              float sunWeight = smoothstep(0.05, 0.24, uSunEl);
              for (int k = 0; k < 4; k++) {
                vec3 p = p0 + rayD * (stepD * (float(k) + 0.45 + noise * 0.22));
                vec4 clip = uProjectionMatrix * vec4(p, 1.0);
                if (clip.w > 0.05) {
                  vec2 cUv = (clip.xy / clip.w) * 0.5 + 0.5;
                  if (cUv.x >= 0.002 && cUv.x <= 0.998 && cUv.y >= 0.002 && cUv.y <= 0.998) {
                    float tapD = texture2D(tDepth, cUv).r;
                    if (tapD < 0.9995) {
                      float tapZ = -getViewPos(cUv, tapD).z;
                      float rayZ = -p.z;
                      float diff = rayZ - tapZ;
                      if (diff > 0.02 && diff < 0.24) {
                        cShadow *= (1.0 - 0.16 * (1.0 - float(k) * 0.18) * sunWeight);
                      }
                    }
                  }
                }
              }
              float contactFade = 1.0 - smoothstep(18.0, 30.0, viewZ);
              ao *= mix(1.0, clamp(cShadow, 0.68, 1.0), contactFade);
            }
          }
        }
      }

      // 2. Half-Res Silky Volumetric Sun & Moon Shafts (16 depth-only samples + smooth radial attenuation)
      if (raysEnabled > 0.5) {
        bool useSun = sunVisibility >= moonVisibility;
        float activeVis = useSun ? sunVisibility : moonVisibility;
        vec2 activePos = useSun ? sunScreenPos : moonScreenPos;
        vec3 activeCol = useSun ? sunColor : moonColor;

        if (activeVis > 0.001) {
          const int NUM_SAMPLES = 16;
          vec2 toLight = vUv - activePos;
          float rayLen = length(toLight);
          float maxRayLen = 0.72;
          vec2 clampedDir = rayLen > maxRayLen ? toLight * (maxRayLen / max(rayLen, 0.0001)) : toLight;
          vec2 deltaTextCoord = clampedDir * (1.0 / float(NUM_SAMPLES)) * density;
          vec2 textCoord = vUv - deltaTextCoord * (noise * 0.28);
          float illuminationDecay = 1.0;
          float rayAccum = 0.0;

          for (int i = 0; i < NUM_SAMPLES; i++) {
            textCoord -= deltaTextCoord;
            if (textCoord.x >= 0.0 && textCoord.x <= 1.0 && textCoord.y >= 0.0 && textCoord.y <= 1.0) {
              float shaftMask;
              if (hasDepth > 0.5) {
                float sampleDepth = texture2D(tDepth, textCoord).r;
                shaftMask = smoothstep(0.9960, 0.9997, sampleDepth);
              } else {
                vec3 sampleCol = texture2D(tDiffuse, textCoord).rgb;
                float luma = dot(sampleCol, vec3(0.2126, 0.7152, 0.0722));
                shaftMask = smoothstep(0.65, 1.15, luma);
              }
              rayAccum += shaftMask * illuminationDecay * (weight * 0.68);
            }
            illuminationDecay *= decay;
          }

          float radialGlow = exp(-rayLen * 1.90);
          shafts = clamp(activeCol * rayAccum * exposure * activeVis * godRaysMult * radialGlow * 1.85, vec3(0.0), vec3(0.68));
        }
      }

      gl_FragColor = vec4(ao, shafts);
    }
  `
};

// Separable Depth-Aware Bilateral Filter (crisp depth-aware AO + silky wide volumetric shaft scatter)
const BilateralBlurShader = {
  uniforms: {
    tHalfTex: { value: null },
    tDepth: { value: null },
    hasDepth: { value: 0.0 },
    uDirection: { value: new THREE.Vector2(1 / 640, 0) },
    cameraNear: { value: 0.1 },
    cameraFar: { value: 1200.0 }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tHalfTex;
    uniform sampler2D tDepth;
    uniform float hasDepth;
    uniform vec2 uDirection;
    uniform float cameraNear;
    uniform float cameraFar;
    varying vec2 vUv;

    float linearizeDepth(float d, float nearZ, float farZ) {
      float ndcZ = d * 2.0 - 1.0;
      return (2.0 * nearZ * farZ) / max(0.0001, farZ + nearZ - ndcZ * (farZ - nearZ));
    }

    void main() {
      vec4 centerVal = texture2D(tHalfTex, vUv);
      float centerZ = hasDepth > 0.5
        ? linearizeDepth(texture2D(tDepth, vUv).r, cameraNear, cameraFar)
        : 10.0;

      float aoSum = centerVal.r * 0.24;
      float aoWSum = 0.24;
      vec3 raySum = centerVal.gba * 0.24;
      float rayWSum = 0.24;

      for (int i = -3; i <= 3; i++) {
        if (i == 0) continue;
        float fi = float(i);
        float absI = abs(fi);
        float spatialW = absI < 1.5 ? 0.20 : absI < 2.5 ? 0.12 : 0.06;

        vec2 aoUv = clamp(vUv + uDirection * fi, 0.001, 0.999);
        vec4 aoTap = texture2D(tHalfTex, aoUv);
        float tapZ = hasDepth > 0.5
          ? linearizeDepth(texture2D(tDepth, aoUv).r, cameraNear, cameraFar)
          : 10.0;
        float depthW = hasDepth > 0.5 ? exp(-abs(centerZ - tapZ) * 0.52) : 1.0;
        float wAo = spatialW * depthW;
        aoSum += aoTap.r * wAo;
        aoWSum += wAo;

        vec2 rayUv = clamp(vUv + uDirection * (fi * 1.45), 0.001, 0.999);
        vec3 rayTap = texture2D(tHalfTex, rayUv).gba;
        raySum += rayTap * spatialW;
        rayWSum += spatialW;
      }

      gl_FragColor = vec4(aoSum / max(aoWSum, 0.0001), raySum / max(rayWSum, 0.0001));
    }
  `
};

// Full-Res Depth-Weighted Bilateral Upsample Composite Shader
const AtmosphereDepthShader = {
  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    tHalfAtmos: { value: null },
    hasDepth: { value: 0.0 },
    resolution: { value: new THREE.Vector2(1280, 720) },
    halfResolution: { value: new THREE.Vector2(640, 360) },
    cameraNear: { value: 0.1 },
    cameraFar: { value: 1200.0 },
    ssaoStrength: { value: 0.55 },
    raysEnabled: { value: 0.0 },
    sunScreenPos: { value: new THREE.Vector2(0.5, 0.5) },
    sunColor: { value: new THREE.Color(1.0, 0.90, 0.68) },
    sunVisibility: { value: 0.0 },
    moonScreenPos: { value: new THREE.Vector2(0.5, 0.5) },
    moonColor: { value: new THREE.Color(0.52, 0.72, 1.0) },
    moonVisibility: { value: 0.0 },
    godRaysMult: { value: 1.0 },
    density: { value: 0.90 },
    weight: { value: 0.012 },
    decay: { value: 0.942 },
    exposure: { value: 0.25 }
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
    uniform sampler2D tHalfAtmos;
    uniform float hasDepth;
    uniform vec2 halfResolution;
    uniform float cameraNear;
    uniform float cameraFar;
    uniform float ssaoStrength;
    uniform float raysEnabled;
    uniform float sunVisibility;
    uniform float moonVisibility;
    varying vec2 vUv;

    float linearizeDepth(float d, float nearZ, float farZ) {
      float ndcZ = d * 2.0 - 1.0;
      return (2.0 * nearZ * farZ) / max(0.0001, farZ + nearZ - ndcZ * (farZ - nearZ));
    }

    void main() {
      vec4 baseColor = texture2D(tDiffuse, vUv);
      vec3 outRgb = baseColor.rgb;
      bool wantAo = hasDepth > 0.5 && ssaoStrength > 0.01;
      bool wantRays = raysEnabled > 0.5 && (sunVisibility > 0.001 || moonVisibility > 0.001);

      if (wantAo) {
        float accumAo = 0.0;
        float wSum = 0.0;
        vec2 hTexel = 1.0 / max(halfResolution, vec2(1.0));
        float centerZ = linearizeDepth(texture2D(tDepth, vUv).r, cameraNear, cameraFar);

        for (int j = 0; j < 2; j++) {
          for (int i = 0; i < 2; i++) {
            vec2 off = (vec2(float(i), float(j)) - 0.5) * hTexel;
            vec2 tapUv = clamp(vUv + off, 0.001, 0.999);
            float hAo = texture2D(tHalfAtmos, tapUv).r;
            float tapZ = linearizeDepth(texture2D(tDepth, tapUv).r, cameraNear, cameraFar);
            float w = 1.0 / (0.04 + abs(centerZ - tapZ));
            accumAo += hAo * w;
            wSum += w;
          }
        }
        outRgb *= clamp(accumAo / max(wSum, 0.0001), 0.48, 1.0);
      }

      if (wantRays) {
        vec3 smoothShafts = texture2D(tHalfAtmos, vUv).gba;
        outRgb += max(smoothShafts, vec3(0.0));
      }

      gl_FragColor = vec4(outRgb, baseColor.a);
    }
  `
};

class AtmosphereDepthPass extends ShaderPass {
  public primaryDepthTexture: THREE.DepthTexture | null = null;
  public halfResScale: number = 1.0;
  private projMatrix: THREE.Matrix4 = new THREE.Matrix4();
  private invProjMatrix: THREE.Matrix4 = new THREE.Matrix4();
  private sunDirView: THREE.Vector3 = new THREE.Vector3(0.4, 0.8, -0.3);
  private sunEl: number = 0.6;
  private halfResTargetA: THREE.WebGLRenderTarget | null = null;
  private halfResTargetB: THREE.WebGLRenderTarget | null = null;
  private halfAtmosMat: THREE.ShaderMaterial;
  private blurMat: THREE.ShaderMaterial;
  private halfQuad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private halfScene: THREE.Scene;
  private halfCam: THREE.OrthographicCamera;

  constructor() {
    super(AtmosphereDepthShader);
    this.material.depthTest = false;
    this.material.depthWrite = false;

    this.halfAtmosMat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(HalfResAtmosShader.uniforms),
      vertexShader: HalfResAtmosShader.vertexShader,
      fragmentShader: HalfResAtmosShader.fragmentShader,
      depthTest: false,
      depthWrite: false
    });
    this.blurMat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(BilateralBlurShader.uniforms),
      vertexShader: BilateralBlurShader.vertexShader,
      fragmentShader: BilateralBlurShader.fragmentShader,
      depthTest: false,
      depthWrite: false
    });

    this.halfQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.halfAtmosMat);
    this.halfQuad.frustumCulled = false;
    this.halfScene = new THREE.Scene();
    this.halfScene.add(this.halfQuad);
    this.halfCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  public setInvProjectionMatrix(m: THREE.Matrix4) {
    this.invProjMatrix.copy(m);
  }

  public setProjectionMatrix(m: THREE.Matrix4) {
    this.projMatrix.copy(m);
  }

  public setSunView(dirView: THREE.Vector3, sunElevation: number) {
    this.sunDirView.copy(dirView);
    this.sunEl = sunElevation;
  }

  private ensureHalfResTargets(halfW: number, halfH: number, isWebGL2: boolean) {
    const texType = isWebGL2 ? THREE.HalfFloatType : THREE.UnsignedByteType;
    if (
      !this.halfResTargetA ||
      this.halfResTargetA.width !== halfW ||
      this.halfResTargetA.height !== halfH
    ) {
      this.halfResTargetA?.dispose();
      this.halfResTargetB?.dispose();
      const opts: THREE.RenderTargetOptions = {
        type: texType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        depthBuffer: false,
        stencilBuffer: false
      };
      this.halfResTargetA = new THREE.WebGLRenderTarget(halfW, halfH, opts);
      this.halfResTargetA.texture.name = 'Atmosphere.HalfA';
      this.halfResTargetB = new THREE.WebGLRenderTarget(halfW, halfH, opts);
      this.halfResTargetB.texture.name = 'Atmosphere.HalfB';
    }
  }

  public override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime: number,
    maskActive: boolean
  ) {
    const depthTex = this.primaryDepthTexture ?? readBuffer?.depthTexture ?? null;
    this.uniforms.tDepth.value = depthTex;
    this.uniforms.hasDepth.value = depthTex ? 1.0 : 0.0;

    const res: THREE.Vector2 = this.uniforms.resolution.value;
    const effW = Math.max(1, Math.round(res.x));
    const effH = Math.max(1, Math.round(res.y));
    const halfScale = Math.max(0.35, Math.min(1.0, this.halfResScale));
    const halfW = Math.max(1, Math.round((effW / 2) * halfScale));
    const halfH = Math.max(1, Math.round((effH / 2) * halfScale));
    this.uniforms.halfResolution.value.set(halfW, halfH);

    const ssaoStr = this.uniforms.ssaoStrength.value;
    const raysOn =
      this.uniforms.raysEnabled.value > 0.5 &&
      (this.uniforms.sunVisibility.value > 0.001 || this.uniforms.moonVisibility.value > 0.001);

    if ((depthTex && ssaoStr > 0.01) || raysOn) {
      const isWebGL2 = renderer.capabilities?.isWebGL2 ?? true;
      this.ensureHalfResTargets(halfW, halfH, isWebGL2);

      const prevTarget = renderer.getRenderTarget();

      // 1. Half-res Horizon GTAO + Micro Contact Shadows + Sun/Moon Volumetric Shafts -> halfResTargetA
      const ha = this.halfAtmosMat.uniforms;
      ha.tDiffuse.value = readBuffer.texture;
      ha.tDepth.value = depthTex;
      ha.hasDepth.value = depthTex ? 1.0 : 0.0;
      ha.resolution.value.set(effW, effH);
      ha.cameraNear.value = this.uniforms.cameraNear.value;
      ha.cameraFar.value = this.uniforms.cameraFar.value;
      ha.uProjectionMatrix.value.copy(this.projMatrix);
      ha.uInvProjectionMatrix.value.copy(this.invProjMatrix);
      ha.uSunDirView.value.copy(this.sunDirView);
      ha.uSunEl.value = this.sunEl;
      ha.ssaoStrength.value = ssaoStr;
      ha.raysEnabled.value = this.uniforms.raysEnabled.value;
      ha.sunScreenPos.value.copy(this.uniforms.sunScreenPos.value);
      ha.sunColor.value.copy(this.uniforms.sunColor.value);
      ha.sunVisibility.value = this.uniforms.sunVisibility.value;
      ha.moonScreenPos.value.copy(this.uniforms.moonScreenPos.value);
      ha.moonColor.value.copy(this.uniforms.moonColor.value);
      ha.moonVisibility.value = this.uniforms.moonVisibility.value;
      ha.godRaysMult.value = this.uniforms.godRaysMult.value;
      ha.density.value = this.uniforms.density.value;
      ha.weight.value = this.uniforms.weight.value;
      ha.decay.value = this.uniforms.decay.value;
      ha.exposure.value = this.uniforms.exposure.value;

      this.halfQuad.material = this.halfAtmosMat;
      renderer.setRenderTarget(this.halfResTargetA);
      renderer.render(this.halfScene, this.halfCam);

      // 2. Separable Depth-Aware Bilateral Blur Horizontal (A -> B)
      const bl = this.blurMat.uniforms;
      bl.tHalfTex.value = this.halfResTargetA!.texture;
      bl.tDepth.value = depthTex;
      bl.hasDepth.value = depthTex ? 1.0 : 0.0;
      bl.cameraNear.value = this.uniforms.cameraNear.value;
      bl.cameraFar.value = this.uniforms.cameraFar.value;
      bl.uDirection.value.set(1.0 / halfW, 0.0);

      this.halfQuad.material = this.blurMat;
      renderer.setRenderTarget(this.halfResTargetB);
      renderer.render(this.halfScene, this.halfCam);

      // 3. Separable Depth-Aware Bilateral Blur Vertical (B -> A)
      bl.tHalfTex.value = this.halfResTargetB!.texture;
      bl.uDirection.value.set(0.0, 1.0 / halfH);
      renderer.setRenderTarget(this.halfResTargetA);
      renderer.render(this.halfScene, this.halfCam);

      renderer.setRenderTarget(prevTarget);
      this.uniforms.tHalfAtmos.value = this.halfResTargetA!.texture;
    }

    super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
  }

  public override dispose() {
    this.halfResTargetA?.dispose();
    this.halfResTargetB?.dispose();
    this.halfAtmosMat.dispose();
    this.blurMat.dispose();
    this.halfQuad.geometry.dispose();
    super.dispose();
  }
}

// Cinematic ACES Filmic Grading & Output Encoding (outputs display sRGB in RGB and luma in A)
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
    uniform float time;
    uniform float vignetteStrength;
    uniform float saturation;
    uniform float contrast;
    uniform float exposure;
    uniform float warmth;
    uniform float shadowCoolness;
    uniform float isUnderwater;
    varying vec2 vUv;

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

      // Underwater wave refraction + subtle chromatic edge dispersion
      if (isUnderwater > 0.5) {
        float waveX = sin(uv.y * 18.0 + time * 2.1) * 0.0010;
        float waveY = cos(uv.x * 16.0 + time * 1.8) * 0.0010;
        vec2 refractedUv = clamp(uv + vec2(waveX, waveY), 0.001, 0.999);

        vec2 radial = uv - 0.5;
        float edgeDist = dot(radial, radial);
        vec2 chromaShift = radial * (0.0007 + edgeDist * 0.0030);

        float r = texture2D(tDiffuse, clamp(refractedUv + chromaShift, 0.001, 0.999)).r;
        float g = texture2D(tDiffuse, refractedUv).g;
        float b = texture2D(tDiffuse, clamp(refractedUv - chromaShift, 0.001, 0.999)).b;
        rgb = vec3(r, g, b);
      } else {
        rgb = texture2D(tDiffuse, uv).rgb;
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

      // Encode linear output to sRGB once & pack perceptual luma into alpha for FXAA 3.11
      vec3 srgb = linearToSrgb(clamp(rgb, 0.0, 1.0));
      float fxaaLuma = dot(srgb, vec3(0.299, 0.587, 0.114));
      gl_FragColor = vec4(srgb, fxaaLuma);
    }
  `
};

// Post-Tonemap FXAA 3.11 Quality + Post-AA 5-Tap Contrast-Adaptive Sharpening (CAS)
const FXAACasShader = {
  uniforms: {
    tDiffuse: { value: null },
    resolution: { value: new THREE.Vector2(1280, 720) },
    sharpenStrength: { value: 0.28 },
    fxaaEnabled: { value: 1.0 }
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
    uniform float sharpenStrength;
    uniform float fxaaEnabled;
    varying vec2 vUv;

    vec3 applyPostCas(vec3 c, vec3 n, vec3 s, vec3 e, vec3 w, float strength) {
      if (strength <= 0.01) return c;
      float lc = dot(c, vec3(0.299, 0.587, 0.114));
      float ln = dot(n, vec3(0.299, 0.587, 0.114));
      float ls = dot(s, vec3(0.299, 0.587, 0.114));
      float le = dot(e, vec3(0.299, 0.587, 0.114));
      float lw = dot(w, vec3(0.299, 0.587, 0.114));

      float mnL = min(lc, min(min(ln, ls), min(le, lw)));
      float mxL = max(lc, max(max(ln, ls), max(le, lw)));
      float softRange = max(mxL - mnL, 0.0001);
      float amp = clamp(min(mnL, max(1.0 - mxL, 0.0)) / max(mxL, 0.02), 0.0, 1.0);
      float edgeMask = 1.0 - smoothstep(0.16, 0.48, softRange);
      float wTap = -0.052 * strength * sqrt(amp) * edgeMask;

      vec3 sharp = (c + (n + s + e + w) * wTap) / (1.0 + 4.0 * wTap);
      return clamp(sharp, min(c, min(min(n, s), min(e, w))) * 0.96, max(c, max(max(n, s), max(e, w))) * 1.04);
    }

    void main() {
      vec2 rcpFrame = 1.0 / max(resolution, vec2(1.0));
      vec4 rgbyM = texture2D(tDiffuse, vUv);
      vec4 rgbyN = texture2D(tDiffuse, clamp(vUv + vec2(0.0, rcpFrame.y), 0.0005, 0.9995));
      vec4 rgbyS = texture2D(tDiffuse, clamp(vUv - vec2(0.0, rcpFrame.y), 0.0005, 0.9995));
      vec4 rgbyE = texture2D(tDiffuse, clamp(vUv + vec2(rcpFrame.x, 0.0), 0.0005, 0.9995));
      vec4 rgbyW = texture2D(tDiffuse, clamp(vUv - vec2(rcpFrame.x, 0.0), 0.0005, 0.9995));

      vec3 aaColor = rgbyM.rgb;
      if (fxaaEnabled > 0.5) {
        float lumaM = rgbyM.a;
        float lumaN = rgbyN.a;
        float lumaS = rgbyS.a;
        float lumaE = rgbyE.a;
        float lumaW = rgbyW.a;

        float lumaMin = min(lumaM, min(min(lumaN, lumaS), min(lumaE, lumaW)));
        float lumaMax = max(lumaM, max(max(lumaN, lumaS), max(lumaE, lumaW)));
        float range = lumaMax - lumaMin;

        if (range >= max(0.0312, lumaMax * 0.125)) {
          float lumaNW = texture2D(tDiffuse, clamp(vUv + vec2(-rcpFrame.x, rcpFrame.y), 0.0005, 0.9995)).a;
          float lumaNE = texture2D(tDiffuse, clamp(vUv + vec2(rcpFrame.x, rcpFrame.y), 0.0005, 0.9995)).a;
          float lumaSW = texture2D(tDiffuse, clamp(vUv + vec2(-rcpFrame.x, -rcpFrame.y), 0.0005, 0.9995)).a;
          float lumaSE = texture2D(tDiffuse, clamp(vUv + vec2(rcpFrame.x, -rcpFrame.y), 0.0005, 0.9995)).a;

          float lumaNS = lumaN + lumaS;
          float lumaWE = lumaW + lumaE;
          float subpixAvg = (2.0 * (lumaNS + lumaWE) + (lumaNW + lumaNE + lumaSW + lumaSE)) * (1.0 / 12.0);
          float subpixL = clamp(abs(subpixAvg - lumaM) / range, 0.0, 1.0);
          float subpixBlend = pow(smoothstep(0.0, 1.0, subpixL), 2.0) * 0.72;

          float edgeHorz =
            abs(-2.0 * lumaW + lumaNW + lumaSW) +
            abs(-2.0 * lumaM + lumaN + lumaS) * 2.0 +
            abs(-2.0 * lumaE + lumaNE + lumaSE);
          float edgeVert =
            abs(-2.0 * lumaS + lumaSW + lumaSE) +
            abs(-2.0 * lumaM + lumaW + lumaE) * 2.0 +
            abs(-2.0 * lumaN + lumaNW + lumaNE);
          bool isHorz = edgeHorz >= edgeVert;

          float luma1 = isHorz ? lumaS : lumaW;
          float luma2 = isHorz ? lumaN : lumaE;
          float grad1 = abs(luma1 - lumaM);
          float grad2 = abs(luma2 - lumaM);
          bool is1Steeper = grad1 >= grad2;
          float gradScaled = 0.25 * max(grad1, grad2);

          float stepLen = isHorz ? rcpFrame.y : rcpFrame.x;
          float lumaLocalAvg = is1Steeper ? 0.5 * (luma1 + lumaM) : 0.5 * (luma2 + lumaM);
          if (is1Steeper) stepLen = -stepLen;

          vec2 currentUv = vUv;
          if (isHorz) currentUv.y += stepLen * 0.5;
          else currentUv.x += stepLen * 0.5;

          vec2 offset = isHorz ? vec2(rcpFrame.x, 0.0) : vec2(0.0, rcpFrame.y);
          vec2 uv1 = currentUv - offset;
          vec2 uv2 = currentUv + offset;
          float lumaEnd1 = 0.0;
          float lumaEnd2 = 0.0;
          bool reached1 = false;
          bool reached2 = false;

          for (int i = 0; i < 4; i++) {
            float mul = (i == 0) ? 1.0 : (i == 1) ? 1.5 : (i == 2) ? 2.0 : 4.0;
            if (!reached1) {
              lumaEnd1 = texture2D(tDiffuse, clamp(uv1, 0.0005, 0.9995)).a - lumaLocalAvg;
              reached1 = abs(lumaEnd1) >= gradScaled;
              if (!reached1) uv1 -= offset * mul;
            }
            if (!reached2) {
              lumaEnd2 = texture2D(tDiffuse, clamp(uv2, 0.0005, 0.9995)).a - lumaLocalAvg;
              reached2 = abs(lumaEnd2) >= gradScaled;
              if (!reached2) uv2 += offset * mul;
            }
            if (reached1 && reached2) break;
          }

          float dist1 = isHorz ? (vUv.x - uv1.x) : (vUv.y - uv1.y);
          float dist2 = isHorz ? (uv2.x - vUv.x) : (uv2.y - vUv.y);
          bool isDir1 = dist1 < dist2;
          float distMin = min(dist1, dist2);
          float edgeSpan = max(dist1 + dist2, 0.0001);
          bool isLumaCenterSmaller = lumaM < lumaLocalAvg;
          bool goodSpan = ((isDir1 ? lumaEnd1 : lumaEnd2) < 0.0) != isLumaCenterSmaller;
          float edgeOffset = goodSpan ? (0.5 - distMin / edgeSpan) : 0.0;
          float finalOffset = max(edgeOffset, subpixBlend);

          vec2 finalUv = vUv;
          if (isHorz) finalUv.y += finalOffset * stepLen;
          else finalUv.x += finalOffset * stepLen;
          aaColor = texture2D(tDiffuse, clamp(finalUv, 0.0005, 0.9995)).rgb;
        }
      }

      vec3 sharpened = applyPostCas(aaColor, rgbyN.rgb, rgbyS.rgb, rgbyE.rgb, rgbyW.rgb, sharpenStrength);
      gl_FragColor = vec4(clamp(sharpened, 0.0, 1.0), 1.0);
    }
  `
};

export class RTXPipeline {
  public composer: EffectComposer | null = null;
  public renderPass: SplitSceneRenderPass | null = null;
  public atmospherePass: AtmosphereDepthPass | null = null;
  public bloomPass: UnrealBloomPass | null = null;
  public godRaysPass: ShaderPass | null = null;
  public gradingPass: ShaderPass | null = null;
  public aaPass: ShaderPass | null = null;
  private _onOpaqueSnapshot?: (info: OpaqueSnapshotInfo) => void;
  public get onOpaqueSnapshot(): ((info: OpaqueSnapshotInfo) => void) | undefined {
    return this._onOpaqueSnapshot;
  }
  public set onOpaqueSnapshot(cb: ((info: OpaqueSnapshotInfo) => void) | undefined) {
    this._onOpaqueSnapshot = cb;
    if (this.renderPass) {
      this.renderPass.onSnapshot = cb;
    }
  }

  public isEnabled: boolean = false;
  public godRaysEnabled: boolean = false;
  public bloomEnabled: boolean = false;
  public currentPreset: GraphicsPreset = 'medium';
  public currentVariant: GraphicsVariant = 'photoreal';
  public surfaceWetness: number = 0.0;

  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private hdrRenderTarget: THREE.WebGLRenderTarget | null = null;
  private tempVec: THREE.Vector3 = new THREE.Vector3();
  private tempMoonPos: THREE.Vector3 = new THREE.Vector3();
  private sizeScratch: THREE.Vector2 = new THREE.Vector2();
  private savedToneMapping: THREE.ToneMapping;

  private viewportWidth: number = 1280;
  private viewportHeight: number = 720;
  private sizedSafeW: number = 0;
  private sizedSafeH: number = 0;
  private sizedEffW: number = 0;
  private sizedEffH: number = 0;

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
  private adaptiveSsrEnabled: boolean = true;
  private adaptiveSsaoScale: number = 1.0;
  private adaptiveBloomRate: number = 1.0;
  private adaptiveHalfResScale: number = 1.0;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.camera.layers?.enable?.(0);
    this.camera.layers?.enable?.(1);
    this.savedToneMapping = renderer.toneMapping === THREE.NoToneMapping
      ? THREE.ACESFilmicToneMapping
      : renderer.toneMapping;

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

    const rt1 = this.composer.renderTarget1;
    const rt2 = this.composer.renderTarget2;
    if (rt2?.depthTexture) {
      rt2.depthTexture.dispose();
      (rt2 as { depthTexture: THREE.DepthTexture | null }).depthTexture = null;
      rt2.dispose();
    }
    if (rt1) {
      const needsFresh =
        !rt1.depthTexture ||
        rt1.depthTexture.image?.width !== effW ||
        rt1.depthTexture.image?.height !== effH;
      if (needsFresh) {
        rt1.depthTexture?.dispose();
        const depthTex = new THREE.DepthTexture(effW, effH, THREE.UnsignedIntType);
        depthTex.minFilter = THREE.NearestFilter;
        depthTex.magFilter = THREE.NearestFilter;
        rt1.depthTexture = depthTex;
        rt1.dispose();
      }
      if (this.atmospherePass) {
        this.atmospherePass.primaryDepthTexture = rt1.depthTexture;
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
    this.gradingSharpen = Math.min(0.65, pCfg.sharpenStrength * vCfg.sharpenMult);
    this.effectiveSsao = pCfg.ssaoStrength * vCfg.ssaoMult;
    this.godRaysMult = vCfg.godRaysMult;
  }

  private applyUniforms() {
    if (this.renderPass) {
      this.renderPass.ssrActive =
        GRAPHICS_PRESET_CONFIGS[this.currentPreset].ssrEnabled && this.adaptiveSsrEnabled;
      this.renderPass.onSnapshot = this.onOpaqueSnapshot;
    }
    if (this.bloomPass) {
      this.bloomPass.strength = this.bloomStrength * this.adaptiveBloomRate;
      this.bloomPass.radius = this.bloomRadius;
      this.bloomPass.threshold = this.bloomThreshold;
      this.bloomPass.enabled = this.isEnabled && this.bloomEnabled && this.adaptiveBloomRate > 0.01;
    }
    if (this.atmospherePass) {
      const effectiveSsao = this.effectiveSsao * this.adaptiveSsaoScale;
      this.atmospherePass.halfResScale = this.adaptiveHalfResScale;
      this.atmospherePass.uniforms.ssaoStrength.value = effectiveSsao;
      this.atmospherePass.uniforms.raysEnabled.value = this.godRaysEnabled ? 1.0 : 0.0;
      this.atmospherePass.uniforms.godRaysMult.value = this.godRaysMult;
      this.atmospherePass.uniforms.cameraNear.value = this.camera.near;
      this.atmospherePass.uniforms.cameraFar.value = this.camera.far;
      this.atmospherePass.setProjectionMatrix(this.camera.projectionMatrix);
      this.atmospherePass.setInvProjectionMatrix(this.camera.projectionMatrixInverse);
      this.atmospherePass.enabled = this.isEnabled && (this.godRaysEnabled || effectiveSsao > 0.01);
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
    if (this.aaPass) {
      this.aaPass.uniforms.sharpenStrength.value = this.gradingSharpen;
      this.aaPass.uniforms.fxaaEnabled.value = 1.0;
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
    this.sizedSafeW = width;
    this.sizedSafeH = height;
    this.sizedEffW = effW;
    this.sizedEffH = effH;

    // 1. Split Opaque (Layer 0 -> snapshot) + Translucent (Layer 1) render pass
    this.renderPass = new SplitSceneRenderPass(this.scene, this.camera, this.onOpaqueSnapshot);
    this.composer.addPass(this.renderPass);

    // 2. Half-Res Bilateral GTAO + Depth-Occluded Sun/Moon Volumetric Shafts composite
    this.atmospherePass = new AtmosphereDepthPass();
    this.atmospherePass.uniforms.resolution.value.set(effW, effH);
    this.atmospherePass.uniforms.halfResolution.value.set(Math.max(1, Math.round(effW / 2)), Math.max(1, Math.round(effH / 2)));
    this.atmospherePass.uniforms.cameraNear.value = this.camera.near;
    this.atmospherePass.uniforms.cameraFar.value = this.camera.far;
    this.atmospherePass.setInvProjectionMatrix(this.camera.projectionMatrixInverse);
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

    // 4. HDR ACES Filmic Grading & sRGB pass
    this.gradingPass = new ShaderPass(RTXGradingShader);
    this.gradingPass.material.depthTest = false;
    this.gradingPass.material.depthWrite = false;
    this.gradingPass.uniforms.resolution.value.set(effW, effH);
    this.composer.addPass(this.gradingPass);

    // 5. Post-Tonemap FXAA 3.11 Quality + Post-AA 5-Tap CAS Sharpening
    this.aaPass = new ShaderPass(FXAACasShader);
    this.aaPass.material.depthTest = false;
    this.aaPass.material.depthWrite = false;
    this.aaPass.uniforms.resolution.value.set(effW, effH);
    this.composer.addPass(this.aaPass);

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

    if (
      this.composer &&
      this.sizedSafeW === safeW &&
      this.sizedSafeH === safeH &&
      this.sizedEffW === effW &&
      this.sizedEffH === effH
    ) {
      return;
    }

    if (this.composer) {
      this.sizedSafeW = safeW;
      this.sizedSafeH = safeH;
      this.sizedEffW = effW;
      this.sizedEffH = effH;
      this.composer.setSize(safeW, safeH);
      this.syncComposerDepthTextures(effW, effH);
    }
    if (this.atmospherePass) {
      this.atmospherePass.uniforms.resolution.value.set(effW, effH);
      this.atmospherePass.uniforms.halfResolution.value.set(Math.max(1, Math.round(effW / 2)), Math.max(1, Math.round(effH / 2)));
    }
    if (this.bloomPass) {
      this.bloomPass.setSize(Math.max(1, Math.round(effW / 2)), Math.max(1, Math.round(effH / 2)));
    }
    if (this.gradingPass) {
      this.gradingPass.uniforms.resolution.value.set(effW, effH);
    }
    if (this.aaPass) {
      this.aaPass.uniforms.resolution.value.set(effW, effH);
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

    this.atmospherePass.setProjectionMatrix(this.camera.projectionMatrix);
    this.atmospherePass.setInvProjectionMatrix(this.camera.projectionMatrixInverse);
    this.tempVec.copy(sunWorldPos).sub(this.camera.position).normalize().transformDirection(this.camera.matrixWorldInverse);
    this.atmospherePass.setSunView(this.tempVec, sunElevation);

    this.tempVec.copy(sunWorldPos).project(this.camera);

    const inFront = this.tempVec.z < 1.0;
    const screenX = (this.tempVec.x + 1.0) / 2.0;
    const screenY = (this.tempVec.y + 1.0) / 2.0;
    const onScreen = inFront && screenX >= -0.25 && screenX <= 1.25 && screenY >= -0.25 && screenY <= 1.25;

    // Project antipodal moon world position relative to camera for night moonlight shafts
    this.tempMoonPos.copy(this.camera.position).multiplyScalar(2.0).sub(sunWorldPos);
    this.tempMoonPos.project(this.camera);
    const moonInFront = this.tempMoonPos.z < 1.0;
    const moonScreenX = (this.tempMoonPos.x + 1.0) / 2.0;
    const moonScreenY = (this.tempMoonPos.y + 1.0) / 2.0;
    const moonOnScreen =
      moonInFront && moonScreenX >= -0.25 && moonScreenX <= 1.25 && moonScreenY >= -0.25 && moonScreenY <= 1.25;

    const sunRaysActive = this.isEnabled && this.godRaysEnabled && onScreen && sunElevation > -0.02 && !isHeadUnderwater;
    const moonRaysActive = this.isEnabled && this.godRaysEnabled && moonOnScreen && sunElevation < -0.02 && !isHeadUnderwater;
    const effectiveSsao = isHeadUnderwater ? 0.0 : this.effectiveSsao * this.adaptiveSsaoScale;

    this.atmospherePass.uniforms.cameraNear.value = this.camera.near;
    this.atmospherePass.uniforms.cameraFar.value = this.camera.far;
    this.atmospherePass.uniforms.ssaoStrength.value = effectiveSsao;
    this.atmospherePass.uniforms.raysEnabled.value = (sunRaysActive || moonRaysActive) ? 1.0 : 0.0;
    this.atmospherePass.enabled = this.isEnabled && (sunRaysActive || moonRaysActive || effectiveSsao > 0.01);

    if (sunRaysActive) {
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

    if (moonRaysActive) {
      const mDist = Math.hypot(moonScreenX - 0.5, moonScreenY - 0.5);
      const mFactor = Math.max(0, 1.0 - mDist * 0.75);
      const mElevFade = Math.min(1.0, Math.max(0.0, (-sunElevation - 0.02) * 4.0));
      const weatherAtten = 0.40 + 0.60 * THREE.MathUtils.clamp(sunIntensity, 0.0, 1.0);
      this.atmospherePass.uniforms.moonScreenPos.value.set(moonScreenX, moonScreenY);
      this.atmospherePass.uniforms.moonVisibility.value = mFactor * mElevFade * weatherAtten * 0.62;
    } else {
      this.atmospherePass.uniforms.moonVisibility.value = 0.0;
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
      this.camera.layers?.enable?.(0);
      this.camera.layers?.enable?.(1);
      if (this.renderPass) {
        this.renderPass.ssrActive = cfg.ssrEnabled && this.adaptiveSsrEnabled;
      }
      if (this.bloomPass) this.bloomPass.enabled = false;
      if (this.atmospherePass) this.atmospherePass.enabled = false;
      const directToneMapping = THREE.ACESFilmicToneMapping;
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

  public setAdaptiveHalfResScale(scale: number): void {
    const next = Number.isFinite(scale) ? Math.max(0.35, Math.min(1.0, scale)) : 1.0;
    if (Math.abs(this.adaptiveHalfResScale - next) < 1e-4) return;
    this.adaptiveHalfResScale = next;
    if (this.atmospherePass) {
      this.atmospherePass.halfResScale = next;
    }
  }

  public setAdaptiveQuality(opts: AdaptiveRtxQualityOptions): void {
    if (!opts) return;
    if (opts.ssrEnabled !== undefined) {
      this.adaptiveSsrEnabled = Boolean(opts.ssrEnabled);
    }
    if (opts.ssaoScale !== undefined && Number.isFinite(opts.ssaoScale)) {
      this.adaptiveSsaoScale = Math.max(0, Math.min(1, opts.ssaoScale));
    }
    if (opts.bloomRate !== undefined && Number.isFinite(opts.bloomRate)) {
      this.adaptiveBloomRate = Math.max(0, Math.min(1, opts.bloomRate));
    }
    if (opts.halfResScale !== undefined) {
      this.setAdaptiveHalfResScale(opts.halfResScale);
    }
    this.applyUniforms();
  }

  public getAdaptiveQuality(): Required<AdaptiveRtxQualityOptions> {
    return {
      ssrEnabled: this.adaptiveSsrEnabled,
      ssaoScale: this.adaptiveSsaoScale,
      bloomRate: this.adaptiveBloomRate,
      halfResScale: this.adaptiveHalfResScale
    };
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
      const effectiveSsao = this.effectiveSsao * this.adaptiveSsaoScale;
      this.atmospherePass.uniforms.raysEnabled.value = this.godRaysEnabled && this.isEnabled ? 1.0 : 0.0;
      this.atmospherePass.enabled = this.isEnabled && (this.godRaysEnabled || effectiveSsao > 0.01);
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
      this.bloomPass.enabled = this.bloomEnabled && this.isEnabled && this.adaptiveBloomRate > 0.01;
    }
    return this.bloomEnabled;
  }

  public render(dt: number) {
    if (this.isEnabled) {
      this.ensureInitialized();
      if (this.renderPass) {
        this.renderPass.surfaceWetness = this.surfaceWetness;
        this.renderPass.ssrActive =
          GRAPHICS_PRESET_CONFIGS[this.currentPreset].ssrEnabled && this.adaptiveSsrEnabled;
        this.renderPass.onSnapshot = this.onOpaqueSnapshot;
      }
      if (this.renderer.toneMapping !== THREE.NoToneMapping) {
        this.savedToneMapping = this.renderer.toneMapping;
        this.renderer.toneMapping = THREE.NoToneMapping;
      }
      if (this.composer && this.composer.readBuffer !== this.composer.renderTarget1) {
        this.composer.readBuffer = this.composer.renderTarget1;
        this.composer.writeBuffer = this.composer.renderTarget2;
      }
      this.composer!.render(dt);
    } else {
      this.camera.layers?.enable?.(0);
      this.camera.layers?.enable?.(1);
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
    this.renderPass?.dispose?.();
    this.atmospherePass?.dispose();
    this.bloomPass?.dispose();
    this.gradingPass?.dispose();
    this.aaPass?.dispose();
    this.composer = null;
    this.hdrRenderTarget = null;
    this.renderPass = null;
    this.atmospherePass = null;
    this.godRaysPass = null;
    this.bloomPass = null;
    this.gradingPass = null;
    this.aaPass = null;
    this.sizedSafeW = 0;
    this.sizedSafeH = 0;
    this.sizedEffW = 0;
    this.sizedEffH = 0;
  }
}
