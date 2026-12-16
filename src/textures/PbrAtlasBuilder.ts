import { ATLAS_SIZE, TILE_SIZE, packRgba32 } from './TextureUtils';

export interface PbrAtlasInput {
  heightBuffer: Float32Array;
  roughnessBuffer: Float32Array;
  metalnessBuffer: Float32Array;
  emissiveBuffer: Uint8ClampedArray;
  dirtyPbrTiles?: Uint8Array;
  atlasSize?: number;
  tileSize?: number;
}

export interface PbrAtlasPixelBuffers {
  normalData: Uint8ClampedArray;
  roughnessData: Uint8ClampedArray;
  emissiveData: Uint8ClampedArray;
  metalnessData: Uint8ClampedArray;
}

/**
 * Pure, DOM-free and Three-free Sobel PBR map synthesizer.
 * Computes tangent-space normal (+ height packed in alpha), roughness,
 * emissive, and metalness RGBA buffers from raw atlas paint buffers.
 */
export function buildPbrAtlasMaps(
  input: PbrAtlasInput,
  targets?: Partial<PbrAtlasPixelBuffers>
): PbrAtlasPixelBuffers {
  const S = input.atlasSize ?? ATLAS_SIZE;
  const T = input.tileSize ?? TILE_SIZE;
  const tilesPerRow = Math.floor(S / T);
  const pixelCount = S * S;

  const normalData = targets?.normalData ?? new Uint8ClampedArray(pixelCount * 4);
  const roughnessData = targets?.roughnessData ?? new Uint8ClampedArray(pixelCount * 4);
  const emissiveData = targets?.emissiveData ?? new Uint8ClampedArray(pixelCount * 4);
  const metalnessData = targets?.metalnessData ?? new Uint8ClampedArray(pixelCount * 4);

  const hb = input.heightBuffer;
  const rb = input.roughnessBuffer;
  const mb = input.metalnessBuffer;
  const eb = input.emissiveBuffer;
  const dirtyPbrTiles = input.dirtyPbrTiles;

  const nd32 =
    normalData.byteLength === pixelCount * 4
      ? new Uint32Array(normalData.buffer, normalData.byteOffset, pixelCount)
      : null;
  const rd32 =
    roughnessData.byteLength === pixelCount * 4
      ? new Uint32Array(roughnessData.buffer, roughnessData.byteOffset, pixelCount)
      : null;
  const ed32 =
    emissiveData.byteLength === pixelCount * 4
      ? new Uint32Array(emissiveData.buffer, emissiveData.byteOffset, pixelCount)
      : null;
  const md32 =
    metalnessData.byteLength === pixelCount * 4
      ? new Uint32Array(metalnessData.buffer, metalnessData.byteOffset, pixelCount)
      : null;

  if (nd32 && rd32 && ed32 && md32) {
    nd32.fill(packRgba32(128, 128, 255, 128));
    rd32.fill(packRgba32(217, 217, 217, 255));
    md32.fill(packRgba32(0, 0, 0, 255));
    ed32.fill(packRgba32(0, 0, 0, 255));
  }

  // Tile-local clamped Sobel-like derivative avoids normal bleeding across neighbor tiles
  const strength = 3.4;
  for (let ty = 0; ty < tilesPerRow; ty++) {
    const oy = ty * T;
    for (let tx = 0; tx < tilesPerRow; tx++) {
      const tileIndex = ty * tilesPerRow + tx;
      if (nd32 && rd32 && ed32 && md32 && dirtyPbrTiles && dirtyPbrTiles[tileIndex] === 0) {
        continue;
      }
      const ox = tx * T;
      for (let py = 0; py < T; py++) {
        const gy = oy + py;
        const rowBase = gy * S;
        const ymRow = (oy + (py > 0 ? py - 1 : 0)) * S;
        const ypRow = (oy + (py < T - 1 ? py + 1 : T - 1)) * S;
        for (let px = 0; px < T; px++) {
          const gx = ox + px;
          const xm = ox + (px > 0 ? px - 1 : 0);
          const xp = ox + (px < T - 1 ? px + 1 : T - 1);

          const hL = hb[rowBase + xm];
          const hR = hb[rowBase + xp];
          const hU = hb[ymRow + gx];
          const hD = hb[ypRow + gx];

          const dx = (hL - hR) * strength;
          const dy = (hU - hD) * strength;

          const bufIdx = rowBase + gx;
          const idx = bufIdx * 4;

          let nxByte = 128;
          let nyByte = 128;
          let nzByte = 255;
          if (dx !== 0 || dy !== 0) {
            const invLen = 1.0 / Math.sqrt(dx * dx + dy * dy + 1.0);
            const nxVal = (dx * invLen * 0.5 + 0.5) * 255;
            const nyVal = (dy * invLen * 0.5 + 0.5) * 255;
            const nzVal = (invLen * 0.5 + 0.5) * 255;
            nxByte = nxVal <= 0 ? 0 : nxVal >= 255 ? 255 : (nxVal + 0.5) | 0;
            nyByte = nyVal <= 0 ? 0 : nyVal >= 255 ? 255 : (nyVal + 0.5) | 0;
            nzByte = nzVal <= 0 ? 0 : nzVal >= 255 ? 255 : (nzVal + 0.5) | 0;
          }
          const hVal = hb[bufIdx] * 255;
          const hByte = hVal <= 0 ? 0 : hVal >= 255 ? 255 : (hVal + 0.5) | 0;
          const rVal = rb[bufIdx] * 255;
          const rByte = rVal <= 0 ? 0 : rVal >= 255 ? 255 : (rVal + 0.5) | 0;
          const mVal = mb[bufIdx] * 255;
          const mByte = mVal <= 0 ? 0 : mVal >= 255 ? 255 : (mVal + 0.5) | 0;

          if (nd32 && rd32 && ed32 && md32) {
            // Pack height into normalTexture.a so parallax relief + puddle crevice pooling share zero extra samplers
            nd32[bufIdx] = packRgba32(nxByte, nyByte, nzByte, hByte);
            rd32[bufIdx] = packRgba32(rByte, rByte, rByte, 255);
            md32[bufIdx] = packRgba32(mByte, mByte, mByte, 255);
            ed32[bufIdx] = packRgba32(eb[idx], eb[idx + 1], eb[idx + 2], 255);
          } else {
            normalData[idx] = nxByte;
            normalData[idx + 1] = nyByte;
            normalData[idx + 2] = nzByte;
            normalData[idx + 3] = hByte;

            roughnessData[idx] = rByte;
            roughnessData[idx + 1] = rByte;
            roughnessData[idx + 2] = rByte;
            roughnessData[idx + 3] = 255;

            metalnessData[idx] = mByte;
            metalnessData[idx + 1] = mByte;
            metalnessData[idx + 2] = mByte;
            metalnessData[idx + 3] = 255;

            emissiveData[idx] = eb[idx];
            emissiveData[idx + 1] = eb[idx + 1];
            emissiveData[idx + 2] = eb[idx + 2];
            emissiveData[idx + 3] = 255;
          }
        }
      }
    }
  }

  return { normalData, roughnessData, emissiveData, metalnessData };
}
