import type { CameraMode, DehazeParams, ProcessingQuality, ProcessingReport } from '../types';
import { analyzeSceneImageData } from './sceneAnalyzer';
import { wasmAccelerator } from './wasmAccelerator';
import { webgpuAccelerator } from './webgpuProcessor';

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** O(N) sliding-window separable 1D box mean filter (horizontal then vertical). */
export function fastBoxFilter(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  const r = Math.max(1, Math.floor(radius));
  const temp = new Float32Array(src.length);
  const dst = new Float32Array(src.length);

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    let count = 0;
    for (let x = 0; x <= Math.min(r, width - 1); x++) {
      sum += src[row + x];
      count++;
    }
    for (let x = 0; x < width; x++) {
      temp[row + x] = sum / count;
      const rightIdx = x + r + 1;
      const leftIdx = x - r;
      if (rightIdx < width) {
        sum += src[row + rightIdx];
        count++;
      }
      if (leftIdx >= 0) {
        sum -= src[row + leftIdx];
        count--;
      }
    }
  }

  // Vertical pass
  for (let x = 0; x < width; x++) {
    let sum = 0;
    let count = 0;
    for (let y = 0; y <= Math.min(r, height - 1); y++) {
      sum += temp[y * width + x];
      count++;
    }
    for (let y = 0; y < height; y++) {
      dst[y * width + x] = sum / count;
      const botIdx = y + r + 1;
      const topIdx = y - r;
      if (botIdx < height) {
        sum += temp[botIdx * width + x];
        count++;
      }
      if (topIdx >= 0) {
        sum -= temp[topIdx * width + x];
        count--;
      }
    }
  }
  return dst;
}

/** O(N) monotone-deque separable morphological minimum filter for Dark Channel Prior. */
export function fastMinFilter(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  const r = Math.max(1, Math.floor(radius));
  const temp = new Float32Array(src.length);
  const dst = new Float32Array(src.length);
  const maxDim = Math.max(width, height);
  const dqIdx = new Int32Array(maxDim);

  // Horizontal min
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let head = 0;
    let tail = 0;
    for (let x = 0; x < width; x++) {
      const val = src[row + x];
      while (tail > head && src[row + dqIdx[tail - 1]] >= val) tail--;
      dqIdx[tail++] = x;
      const outX = x - r;
      if (outX >= 0) {
        while (dqIdx[head] < outX - r) head++;
        temp[row + outX] = src[row + dqIdx[head]];
      }
    }
    for (let outX = Math.max(0, width - r); outX < width; outX++) {
      while (dqIdx[head] < outX - r) head++;
      temp[row + outX] = src[row + dqIdx[head]];
    }
  }

  // Vertical min
  for (let x = 0; x < width; x++) {
    let head = 0;
    let tail = 0;
    for (let y = 0; y < height; y++) {
      const val = temp[y * width + x];
      while (tail > head && temp[dqIdx[tail - 1] * width + x] >= val) tail--;
      dqIdx[tail++] = y;
      const outY = y - r;
      if (outY >= 0) {
        while (dqIdx[head] < outY - r) head++;
        dst[outY * width + x] = temp[dqIdx[head] * width + x];
      }
    }
    for (let outY = Math.max(0, height - r); outY < height; outY++) {
      while (dqIdx[head] < outY - r) head++;
      dst[outY * width + x] = temp[dqIdx[head] * width + x];
    }
  }

  return dst;
}

/**
 * Edge-preserving Guided Image Filter (He & Sun, 2015).
 * Refines coarse transmission map against luminance guidance image to eliminate halos.
 */
export function guidedFilter(
  guide: Float32Array,
  p: Float32Array,
  width: number,
  height: number,
  radius: number,
  eps: number,
): Float32Array {
  const n = width * height;
  const meanI = fastBoxFilter(guide, width, height, radius);
  const meanP = fastBoxFilter(p, width, height, radius);

  const ii = new Float32Array(n);
  const ip = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    ii[i] = guide[i] * guide[i];
    ip[i] = guide[i] * p[i];
  }

  const corrI = fastBoxFilter(ii, width, height, radius);
  const corrIp = fastBoxFilter(ip, width, height, radius);

  const a = new Float32Array(n);
  const b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const varI = Math.max(0, corrI[i] - meanI[i] * meanI[i]);
    const covIp = corrIp[i] - meanI[i] * meanP[i];
    a[i] = covIp / (varI + eps);
    b[i] = meanP[i] - a[i] * meanI[i];
  }

  const meanA = fastBoxFilter(a, width, height, radius);
  const meanB = fastBoxFilter(b, width, height, radius);

  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = clamp01(meanA[i] * guide[i] + meanB[i]);
  }
  return out;
}

/** Bilinear downsample RGBA ImageData to a guide grid of maxDim on its longest edge. */
function downsampleGuide(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  targetW: number,
  targetH: number,
): { r: Float32Array; g: Float32Array; b: Float32Array; lum: Float32Array } {
  const n = targetW * targetH;
  const rr = new Float32Array(n);
  const gg = new Float32Array(n);
  const bb = new Float32Array(n);
  const lum = new Float32Array(n);
  const sx = w / targetW;
  const sy = h / targetH;
  for (let y = 0; y < targetH; y++) {
    const srcY = Math.min(h - 1, Math.floor((y + 0.5) * sy));
    const rowOut = y * targetW;
    const rowIn = srcY * w;
    for (let x = 0; x < targetW; x++) {
      const srcX = Math.min(w - 1, Math.floor((x + 0.5) * sx));
      const p = (rowIn + srcX) * 4;
      const rv = rgba[p] / 255;
      const gv = rgba[p + 1] / 255;
      const bv = rgba[p + 2] / 255;
      const idx = rowOut + x;
      rr[idx] = rv;
      gg[idx] = gv;
      bb[idx] = bv;
      lum[idx] = 0.299 * rv + 0.587 * gv + 0.114 * bv;
    }
  }
  return { r: rr, g: gg, b: bb, lum };
}

/** Bilinear upsample a Float32Array plane to full resolution. */
function upsampleBilinear(
  src: Float32Array,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
): Float32Array {
  if (sw === dw && sh === dh) return src;
  const dst = new Float32Array(dw * dh);
  const xRatio = (sw - 1) / Math.max(1, dw - 1);
  const yRatio = (sh - 1) / Math.max(1, dh - 1);
  for (let y = 0; y < dh; y++) {
    const fy = y * yRatio;
    const y0 = Math.floor(fy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const wy = fy - y0;
    const row0 = y0 * sw;
    const row1 = y1 * sw;
    const outRow = y * dw;
    for (let x = 0; x < dw; x++) {
      const fx = x * xRatio;
      const x0 = Math.floor(fx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const wx = fx - x0;
      const top = src[row0 + x0] * (1 - wx) + src[row0 + x1] * wx;
      const bot = src[row1 + x0] * (1 - wx) + src[row1 + x1] * wx;
      dst[outRow + x] = top * (1 - wy) + bot * wy;
    }
  }
  return dst;
}

/** Estimate Atmospheric Light A from the top 0.2% brightest pixels in the Dark Channel. */
export function estimateAtmosphericLight(
  r: Float32Array,
  g: Float32Array,
  b: Float32Array,
  dc: Float32Array,
  w: number,
  h: number,
): [number, number, number] {
  const n = w * h;
  const topK = Math.max(1, Math.min(400, Math.floor(n * 0.002)));
  // Sample indices if large for O(N) quick threshold
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) {
    const bin = Math.min(255, Math.max(0, Math.floor(dc[i] * 255)));
    hist[bin]++;
  }
  let threshBin = 255;
  let acc = 0;
  for (let bin = 255; bin >= 0; bin--) {
    acc += hist[bin];
    if (acc >= topK) {
      threshBin = bin;
      break;
    }
  }
  const thresh = threshBin / 255;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let wSum = 0;
  for (let i = 0; i < n; i++) {
    if (dc[i] >= thresh) {
      const y = (i / w) | 0;
      // Slightly prefer upper atmosphere so foreground white headlights/snow dominate less
      const weight = y < h * 0.65 ? 1.25 : 0.7;
      sumR += r[i] * weight;
      sumG += g[i] * weight;
      sumB += b[i] * weight;
      wSum += weight;
    }
  }
  if (wSum <= 0) return [0.92, 0.92, 0.94];
  return [
    clamp01(Math.max(0.62, Math.min(0.97, sumR / wSum))),
    clamp01(Math.max(0.62, Math.min(0.97, sumG / wSum))),
    clamp01(Math.max(0.62, Math.min(0.97, sumB / wSum))),
  ];
}

/**
 * Luminance-only CLAHE (Contrast Limited Adaptive Histogram Equalization)
 * with bilinear tile interpolation so colors remain completely natural.
 */
export function applyClaheLuminance(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  strength: number,
  clipLimit = 2.2,
  tilesX = 8,
  tilesY = 8,
): void {
  if (strength <= 0.01) return;
  const tx = Math.max(2, Math.min(tilesX, Math.floor(width / 32) || 2));
  const ty = Math.max(2, Math.min(tilesY, Math.floor(height / 32) || 2));
  const bins = 256;
  const luts: Uint8Array[] = new Array(tx * ty);

  const tileW = width / tx;
  const tileH = height / ty;

  for (let gy = 0; gy < ty; gy++) {
    const y0 = Math.floor(gy * tileH);
    const y1 = Math.min(height, Math.floor((gy + 1) * tileH));
    for (let gx = 0; gx < tx; gx++) {
      const x0 = Math.floor(gx * tileW);
      const x1 = Math.min(width, Math.floor((gx + 1) * tileW));
      const hist = new Float32Array(bins);
      let count = 0;
      for (let y = y0; y < y1; y++) {
        const row = y * width;
        for (let x = x0; x < x1; x++) {
          const p = (row + x) * 4;
          const lum = Math.min(255, Math.max(0, Math.round(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2])));
          hist[lum]++;
          count++;
        }
      }

      if (count === 0) {
        const identity = new Uint8Array(bins);
        for (let i = 0; i < bins; i++) identity[i] = i;
        luts[gy * tx + gx] = identity;
        continue;
      }

      const maxBin = Math.max(1, (clipLimit * count) / bins);
      let excess = 0;
      for (let i = 0; i < bins; i++) {
        if (hist[i] > maxBin) {
          excess += hist[i] - maxBin;
          hist[i] = maxBin;
        }
      }
      const addAll = excess / bins;
      for (let i = 0; i < bins; i++) hist[i] += addAll;

      const lut = new Uint8Array(bins);
      let cdf = 0;
      for (let i = 0; i < bins; i++) {
        cdf += hist[i];
        lut[i] = Math.min(255, Math.max(0, Math.round((cdf / count) * 255)));
      }
      luts[gy * tx + gx] = lut;
    }
  }

  for (let y = 0; y < height; y++) {
    const gyf = (y + 0.5) / tileH - 0.5;
    const gy0 = Math.max(0, Math.min(ty - 1, Math.floor(gyf)));
    const gy1 = Math.max(0, Math.min(ty - 1, gy0 + 1));
    const wy = clamp01(gyf - gy0);
    const row = y * width;

    for (let x = 0; x < width; x++) {
      const gxf = (x + 0.5) / tileW - 0.5;
      const gx0 = Math.max(0, Math.min(tx - 1, Math.floor(gxf)));
      const gx1 = Math.max(0, Math.min(tx - 1, gx0 + 1));
      const wx = clamp01(gxf - gx0);

      const p = (row + x) * 4;
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      const lum = Math.min(255, Math.max(0, Math.round(0.299 * r + 0.587 * g + 0.114 * b)));

      const v00 = luts[gy0 * tx + gx0][lum];
      const v10 = luts[gy0 * tx + gx1][lum];
      const v01 = luts[gy1 * tx + gx0][lum];
      const v11 = luts[gy1 * tx + gx1][lum];
      const top = v00 * (1 - wx) + v10 * wx;
      const bot = v01 * (1 - wx) + v11 * wx;
      const targetLum = top * (1 - wy) + bot * wy;

      // Protect bright skies/snow & near-black noise from aggressive equalization
      const skyDamp = 1 - smoothstep(205, 248, lum) * 0.72;
      const shadowDamp = smoothstep(4, 24, lum);
      const eff = strength * skyDamp * shadowDamp;
      const newLum = lum + (targetLum - lum) * eff;

      if (lum > 1) {
        // Luminance ratio scaling preserves hue & saturation naturally
        const scale = Math.min(1.65, Math.max(0.55, newLum / lum));
        rgba[p] = clamp255(Math.round(r * scale));
        rgba[p + 1] = clamp255(Math.round(g * scale));
        rgba[p + 2] = clamp255(Math.round(b * scale));
      } else {
        const delta = newLum - lum;
        rgba[p] = clamp255(Math.round(r + delta));
        rgba[p + 1] = clamp255(Math.round(g + delta));
        rgba[p + 2] = clamp255(Math.round(b + delta));
      }
    }
  }
}

/** Gentle multi-scale Retinex local contrast boost in log-luminance space. */
function applyMultiscaleRetinex(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  amount: number,
): void {
  if (amount <= 0.01) return;
  const n = width * height;
  const scaleW = Math.min(width, 320);
  const scaleH = Math.max(16, Math.round((height / width) * scaleW));
  const guide = downsampleGuide(rgba, width, height, scaleW, scaleH);

  const blurSmall = fastBoxFilter(guide.lum, scaleW, scaleH, Math.max(2, Math.round(scaleW * 0.025)));
  const blurLarge = fastBoxFilter(guide.lum, scaleW, scaleH, Math.max(6, Math.round(scaleW * 0.085)));

  const reflSmall = new Float32Array(scaleW * scaleH);
  for (let i = 0; i < reflSmall.length; i++) {
    const l = Math.max(0.015, guide.lum[i]);
    const r1 = Math.log(l) - Math.log(Math.max(0.015, blurSmall[i]));
    const r2 = Math.log(l) - Math.log(Math.max(0.015, blurLarge[i]));
    reflSmall[i] = (r1 * 0.55 + r2 * 0.45) * 0.35;
  }
  const refl = upsampleBilinear(reflSmall, scaleW, scaleH, width, height);

  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const lum = (0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]) / 255;
    const skyDamp = 1 - smoothstep(0.76, 0.96, lum) * 0.78;
    const gain = Math.exp(refl[i] * amount * skyDamp);
    const clampedGain = Math.min(1.42, Math.max(0.72, gain));
    rgba[p] = clamp255(Math.round(rgba[p] * clampedGain));
    rgba[p + 1] = clamp255(Math.round(rgba[p + 1] * clampedGain));
    rgba[p + 2] = clamp255(Math.round(rgba[p + 2] * clampedGain));
  }
}

/** Robust Gray-World + White-Patch white balance with conservative damping. */
function applyAdaptiveWhiteBalance(rgba: Uint8ClampedArray, warmthProtect: boolean): void {
  const step = Math.max(1, Math.floor(rgba.length / 4 / 20000));
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;
  for (let i = 0; i < rgba.length; i += 4 * step) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    // Ignore clipped whites and noisy shadows
    if (lum > 28 && lum < 236) {
      sumR += r;
      sumG += g;
      sumB += b;
      count++;
    }
  }
  if (count < 20) return;
  const meanR = sumR / count;
  const meanG = sumG / count;
  const meanB = sumB / count;
  const meanGray = (meanR + meanG + meanB) / 3;

  // Conservative blend factor keeps authentic sunset/golden hour warmth intact
  const blend = warmthProtect ? 0.18 : 0.42;
  const gR = Math.min(1.16, Math.max(0.86, 1 + (meanGray / Math.max(1, meanR) - 1) * blend));
  const gG = Math.min(1.10, Math.max(0.90, 1 + (meanGray / Math.max(1, meanG) - 1) * blend));
  const gB = Math.min(1.18, Math.max(0.84, 1 + (meanGray / Math.max(1, meanB) - 1) * blend));

  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = clamp255(Math.round(rgba[i] * gR));
    rgba[i + 1] = clamp255(Math.round(rgba[i + 1] * gG));
    rgba[i + 2] = clamp255(Math.round(rgba[i + 2] * gB));
  }
}

/** Edge-preserving bilateral-lite smoothing when image noise estimate is elevated. */
function applyNoiseReduction(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  amount: number,
): void {
  if (amount <= 0.04) return;
  const copy = new Uint8ClampedArray(rgba);
  const rangeThresh = 14 + amount * 28;
  const invRange2 = 1 / (2 * rangeThresh * rangeThresh);

  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = row + x;
      const p = i * 4;
      const r0 = copy[p];
      const g0 = copy[p + 1];
      const b0 = copy[p + 2];

      let wSum = 1;
      let ar = r0;
      let ag = g0;
      let ab = b0;

      const offsets = [-4, 4, -width * 4, width * 4];
      for (let k = 0; k < 4; k++) {
        const q = p + offsets[k];
        const dr = copy[q] - r0;
        const dg = copy[q + 1] - g0;
        const db = copy[q + 2] - b0;
        const d2 = dr * dr + dg * dg + db * db;
        const w = Math.exp(-d2 * invRange2) * amount * 0.72;
        ar += copy[q] * w;
        ag += copy[q + 1] * w;
        ab += copy[q + 2] * w;
        wSum += w;
      }

      rgba[p] = clamp255(Math.round(ar / wSum));
      rgba[p + 1] = clamp255(Math.round(ag / wSum));
      rgba[p + 2] = clamp255(Math.round(ab / wSum));
    }
  }
}

/**
 * Noise-aware & edge-aware unsharp masking.
 * Avoids sharpening flat sky, dense fog noise, and smooth human skin tones.
 */
function applyAdaptiveSharpening(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  amount: number,
  noiseEstimate: number,
): void {
  // Automatically dial back sharpening when noise sigma is high
  const noiseDamp = Math.max(0.15, 1 - noiseEstimate * 1.15);
  const gain = amount * noiseDamp;
  if (gain <= 0.03) return;

  const src = new Uint8ClampedArray(rgba);
  const edgeThreshold = 6 + noiseEstimate * 22;

  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const p = (row + x) * 4;
      const r0 = src[p];
      const g0 = src[p + 1];
      const b0 = src[p + 2];

      const pL = p - 4;
      const pR = p + 4;
      const pT = p - width * 4;
      const pB = p + width * 4;

      const lumL = 0.299 * src[pL] + 0.587 * src[pL + 1] + 0.114 * src[pL + 2];
      const lumR = 0.299 * src[pR] + 0.587 * src[pR + 1] + 0.114 * src[pR + 2];
      const lumT = 0.299 * src[pT] + 0.587 * src[pT + 1] + 0.114 * src[pT + 2];
      const lumB = 0.299 * src[pB] + 0.587 * src[pB + 1] + 0.114 * src[pB + 2];

      const edgeMag = Math.abs(lumR - lumL) + Math.abs(lumB - lumT);
      if (edgeMag < edgeThreshold) continue;

      // Skin-tone guard
      const cb = 128 - 0.168736 * r0 - 0.331264 * g0 + 0.5 * b0;
      const cr = 128 + 0.5 * r0 - 0.418688 * g0 - 0.081312 * b0;
      const isSkin = cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173 ? 0.32 : 1.0;

      const lum0 = 0.299 * r0 + 0.587 * g0 + 0.114 * b0;
      const avgLum = (lumL + lumR + lumT + lumB) * 0.25;
      const hp = lum0 - avgLum;
      const softGate = smoothstep(edgeThreshold, edgeThreshold * 2.5, edgeMag);
      const delta = hp * gain * softGate * isSkin * 1.45;
      const clampedDelta = Math.max(-28, Math.min(28, delta));

      rgba[p] = clamp255(Math.round(r0 + clampedDelta));
      rgba[p + 1] = clamp255(Math.round(g0 + clampedDelta));
      rgba[p + 2] = clamp255(Math.round(b0 + clampedDelta));
    }
  }
}

/** Build a 256-entry adaptive gamma + soft highlight roll-off LUT. */
function buildToneLut(meanLum: number, gammaEnabled: boolean, singleDrc: boolean): Uint8Array {
  const lut = new Uint8Array(256);
  let gamma = 1.0;
  if (gammaEnabled) {
    if (meanLum < 0.36) {
      gamma = Math.max(0.76, 1.0 - (0.36 - meanLum) * 0.65);
    } else if (meanLum > 0.66) {
      gamma = Math.min(1.18, 1.0 + (meanLum - 0.66) * 0.48);
    }
  }
  for (let i = 0; i < 256; i++) {
    let x = i / 255;
    if (gamma !== 1.0) x = Math.pow(x, gamma);
    if (singleDrc) {
      // Gentle shadow lift + shoulder highlight roll-off
      const shadowBoost = (1 - smoothstep(0, 0.38, x)) * 0.055;
      x = x + shadowBoost;
      if (x > 0.86) {
        const over = x - 0.86;
        x = 0.86 + over / (1 + over * 2.4);
      }
    }
    lut[i] = clamp255(Math.round(clamp01(x) * 255));
  }
  return lut;
}

/** Derive default DehazeParams tailored to the active camera mode & quality preset. */
export function getModeDehazeDefaults(
  mode: CameraMode,
  quality: ProcessingQuality,
  fogStrength: number,
  autoHdr: boolean,
  sharpnessSetting: number,
  noiseReductionSetting: number,
): DehazeParams {
  const baseSharp = sharpnessSetting / 100;
  const baseDenoise = noiseReductionSetting / 100;
  const warmthProtect = mode === 'sunrise' || mode === 'portrait';

  let clahe = 0.28;
  let retinex = 0.16;
  let sharpen = baseSharp;
  let denoise = baseDenoise;

  switch (mode) {
    case 'fog':
      clahe = 0.42;
      retinex = 0.26;
      sharpen = Math.max(baseSharp, 0.42);
      break;
    case 'mountain':
      clahe = 0.38;
      retinex = 0.28;
      sharpen = Math.max(baseSharp, 0.50);
      break;
    case 'forest':
      clahe = 0.32;
      retinex = 0.22;
      sharpen = Math.max(baseSharp, 0.44);
      break;
    case 'sunrise':
      clahe = 0.22;
      retinex = 0.14;
      sharpen = Math.max(baseSharp, 0.30);
      break;
    case 'night':
      clahe = 0.18;
      retinex = 0.10;
      sharpen = Math.min(baseSharp, 0.20);
      denoise = Math.max(baseDenoise, 0.52);
      break;
    case 'portrait':
      clahe = 0.14;
      retinex = 0.06;
      sharpen = Math.min(baseSharp, 0.22);
      denoise = Math.max(baseDenoise, 0.34);
      break;
    case 'cinematic':
      clahe = 0.26;
      retinex = 0.14;
      sharpen = Math.min(baseSharp, 0.32);
      break;
    case 'fast':
      clahe = 0.16;
      retinex = 0;
      sharpen = 0.18;
      denoise = 0;
      break;
    case 'ultrahd':
      clahe = 0.36;
      retinex = 0.24;
      sharpen = Math.max(baseSharp, 0.46);
      break;
    default:
      break;
  }

  if (quality === 'instant') {
    clahe *= 0.55;
    retinex = 0;
    denoise = 0;
  } else if (quality === 'ultra') {
    clahe = Math.min(0.6, clahe * 1.15);
    retinex = Math.min(0.45, retinex * 1.18);
  }

  // Respect explicit 0% dehaze: skip all enhancement defaults in Fog mode for strict identity
  if (fogStrength <= 0 && mode === 'fog') {
    clahe = 0;
    retinex = 0;
    sharpen = 0;
    denoise = 0;
  }

  return {
    strength: quality === 'original' ? 0 : fogStrength,
    mode,
    quality,
    autoWb: !(fogStrength <= 0 && mode === 'fog'),
    skyProtect: true,
    skinProtect: true,
    claheAmount: clahe,
    retinexAmount: retinex,
    gammaAdjust: !(fogStrength <= 0 && mode === 'fog'),
    sharpenAmount: sharpen,
    denoiseAmount: denoise,
    clarityAmount: mode === 'mountain' || mode === 'fog' ? 0.3 : 0.18,
    hdrMode: autoHdr ? 'auto' : 'off',
    warmthProtect: warmthProtect || mode === 'cinematic',
  };
}

/**
 * Full-resolution mathematical atmospheric dehazing pipeline.
 * Runs cleanly inside a Web Worker (or directly in Vitest / Node).
 */
export async function processDehazeImageData(
  input: ImageData,
  params: DehazeParams,
  options?: { enableWebGpu?: boolean; enableWasm?: boolean },
): Promise<{ output: ImageData; report: ProcessingReport }> {
  const startMs = performance.now();
  const { width, height } = input;
  const n = width * height;
  const outBytes = new Uint8ClampedArray(input.data);
  const notes: string[] = [];

  const analysisW = Math.min(width, 240);
  const analysisH = Math.max(16, Math.round((height / width) * analysisW));
  const analysisRgba = new Uint8ClampedArray(analysisW * analysisH * 4);
  for (let y = 0; y < analysisH; y++) {
    const sy = Math.min(height - 1, Math.floor((y + 0.5) * (height / analysisH)));
    for (let x = 0; x < analysisW; x++) {
      const sx = Math.min(width - 1, Math.floor((x + 0.5) * (width / analysisW)));
      const sp = (sy * width + sx) * 4;
      const dp = (y * analysisW + x) * 4;
      analysisRgba[dp] = input.data[sp];
      analysisRgba[dp + 1] = input.data[sp + 1];
      analysisRgba[dp + 2] = input.data[sp + 2];
      analysisRgba[dp + 3] = 255;
    }
  }
  const { metrics: before } = analyzeSceneImageData(new ImageData(analysisRgba, analysisW, analysisH));

  // Strict identity guarantee for Original quality OR explicit 0% manual fog removal with no HDR/tone overrides
  const isStrictBypass =
    params.quality === 'original' ||
    (params.strength <= 0 &&
      params.claheAmount <= 0 &&
      params.retinexAmount <= 0 &&
      params.sharpenAmount <= 0 &&
      params.denoiseAmount <= 0 &&
      params.hdrMode === 'off' &&
      !params.autoWb &&
      !params.gammaAdjust &&
      params.mode !== 'cinematic');

  if (isStrictBypass) {
    return {
      output: new ImageData(outBytes, width, height),
      report: {
        engineUsed: 'Original',
        fogScoreBefore: before.fogScore,
        fogScoreAfter: before.fogScore,
        fogLabelBefore: before.fogLevel,
        fogConfidence: before.fogConfidence,
        sharpnessScore: before.sharpnessScore,
        contrastBefore: before.contrastStd,
        contrastAfter: before.contrastStd,
        hdrLabel: 'Off',
        framesCaptured: 1,
        framesMerged: 1,
        processingMs: Math.round(performance.now() - startMs),
        usedWasm: false,
        usedWebGpu: false,
        notes: ['Returned unmodified original pixels.'],
      },
    };
  }

  let usedWasm = false;
  let usedWebGpu = false;
  const engines: string[] = [];
  const normStrength = clamp01(params.strength / 100);

  // In Auto mode, respect genuine fog confidence so clear indoor rooms are NOT over-dehazed!
  const adaptiveScale =
    params.mode === 'auto'
      ? before.fogLevel === 'clear' || before.fogLevel === 'uncertain'
        ? 0
        : Math.max(0.35, Math.min(1.0, before.fogScore * 1.45 * before.fogConfidence))
      : 1.0;
  const effectiveStrength = normStrength * adaptiveScale;

  if (effectiveStrength > 0.005) {
    const maxGuideDim = params.quality === 'ultra' ? 640 : params.quality === 'balanced' ? 420 : 280;
    const guideScale = Math.min(1, maxGuideDim / Math.max(width, height));
    const gw = Math.max(16, Math.round(width * guideScale));
    const gh = Math.max(16, Math.round(height * guideScale));
    const guide = downsampleGuide(outBytes, width, height, gw, gh);

    const dcRaw = new Float32Array(gw * gh);
    for (let i = 0; i < gw * gh; i++) {
      dcRaw[i] = Math.min(guide.r[i], Math.min(guide.g[i], guide.b[i]));
    }
    const patchRadius = Math.max(2, Math.round(Math.min(gw, gh) * 0.018));
    const dcEroded = fastMinFilter(dcRaw, gw, gh, patchRadius);
    const airlight = estimateAtmosphericLight(guide.r, guide.g, guide.b, dcEroded, gw, gh);

    const normMin = new Float32Array(gw * gh);
    for (let i = 0; i < gw * gh; i++) {
      normMin[i] = Math.min(
        guide.r[i] / airlight[0],
        Math.min(guide.g[i] / airlight[1], guide.b[i] / airlight[2]),
      );
    }
    const normMinEroded = fastMinFilter(normMin, gw, gh, patchRadius);

    // Progressive omega & t0 floor so slider adjustments produce unmistakable, smooth pixel change
    const omega = clamp01(0.50 + effectiveStrength * 0.44);
    const coarseT = new Float32Array(gw * gh);
    for (let i = 0; i < gw * gh; i++) {
      let t = 1 - omega * normMinEroded[i];
      if (params.skyProtect) {
        const l = guide.lum[i];
        const mx = Math.max(guide.r[i], Math.max(guide.g[i], guide.b[i]));
        const mn = Math.min(guide.r[i], Math.min(guide.g[i], guide.b[i]));
        const sat = mx > 0.001 ? (mx - mn) / mx : 0;
        const y = (i / gw) | 0;
        const upperBias = smoothstep(0.68, 0.08, y / gh);
        const skyW = smoothstep(0.72, 0.95, l) * (1 - smoothstep(0.10, 0.28, sat)) * (0.4 + 0.6 * upperBias);
        t = Math.max(t, t + (0.90 - t) * skyW * 0.85);
      }
      coarseT[i] = clamp01(Math.max(0.15, t));
    }

    const refinedT =
      params.quality === 'instant'
        ? coarseT
        : guidedFilter(guide.lum, coarseT, gw, gh, Math.max(4, patchRadius * 3), 0.0024);
    const fullT = upsampleBilinear(refinedT, gw, gh, width, height);

    const t0 = Math.max(0.15, 0.34 - effectiveStrength * 0.19);
    const shadowFloor = params.mode === 'portrait' ? 0.25 : 0.08;

    let recoveredByGpu = false;
    if (options?.enableWebGpu && n >= 262144) {
      const gpuOut = await webgpuAccelerator.recoverDehaze(
        outBytes,
        fullT,
        airlight,
        t0,
        effectiveStrength,
        shadowFloor,
      );
      if (gpuOut) {
        outBytes.set(gpuOut);
        usedWebGpu = true;
        recoveredByGpu = true;
        engines.push('WebGPU');
      }
    }

    if (!recoveredByGpu) {
      if (options?.enableWasm !== false && !wasmAccelerator.isReady()) {
        await wasmAccelerator.init().catch(() => false);
      }
      usedWasm = wasmAccelerator.recoverDehaze(
        outBytes,
        fullT,
        outBytes,
        airlight,
        t0,
        effectiveStrength,
        shadowFloor,
      );
      engines.push(usedWasm ? 'DCP+Guided+Wasm' : 'DCP+Guided');
    } else {
      engines.unshift('DCP+Guided');
    }
    notes.push(
      `Atmospheric light A=(${airlight.map((c) => c.toFixed(2)).join(', ')}), ω=${omega.toFixed(2)}, t₀=${t0.toFixed(2)}`,
    );
  }

  // Adaptive white balance (skip aggressive shift on warm sunset/sunrise, cinematic, or portrait)
  if (params.autoWb && params.quality !== 'instant') {
    applyAdaptiveWhiteBalance(outBytes, params.warmthProtect);
  }

  // Adaptive luminance gamma + single-frame DRC
  const singleDrc = params.hdrMode === 'auto' || params.hdrMode === 'single-drc';
  if (params.gammaAdjust || singleDrc) {
    const lut = buildToneLut(before.meanLuminance, params.gammaAdjust, singleDrc);
    wasmAccelerator.applyLut(outBytes, lut);
    if (singleDrc) notes.push('Applied single-frame dynamic range optimization.');
  }

  // Distinct filmic tone curve for Cinematic mode
  if (params.mode === 'cinematic') {
    for (let i = 0; i < outBytes.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const s = outBytes[i + c] / 255;
        const curve = s * s * (3 - 2 * s);
        let v = s + (curve - s) * 0.42;
        if (c === 0) v += 0.012;
        else if (c === 2) v -= 0.010;
        outBytes[i + c] = clamp255(Math.round(clamp01(v) * 255));
      }
    }
    engines.push('Filmic');
  }

  // Luminance-only CLAHE (disabled in strict clear auto scenes or 0% Fog mode)
  if (params.claheAmount > 0.04 && (effectiveStrength > 0.02 || params.mode === 'mountain' || params.mode === 'forest')) {
    const claheWeight =
      params.claheAmount * (0.42 + 0.58 * Math.max(effectiveStrength, before.fogScore));
    applyClaheLuminance(outBytes, width, height, Math.min(0.65, claheWeight));
    engines.push('CLAHE');
  }

  // Multi-scale Retinex local contrast (Balanced & Ultra)
  if (params.retinexAmount > 0.04 && params.quality !== 'instant' && effectiveStrength > 0.02) {
    applyMultiscaleRetinex(outBytes, width, height, params.retinexAmount * (0.45 + 0.55 * effectiveStrength));
    engines.push('MSR');
  }

  // Subtle saturation recovery (only when haze suppressed natural colors)
  if (effectiveStrength > 0.08 && before.meanSaturation < 0.38) {
    const satBoost = Math.min(0.28, effectiveStrength * 0.24 * (1 - before.meanSaturation));
    for (let i = 0; i < outBytes.length; i += 4) {
      const r = outBytes[i];
      const g = outBytes[i + 1];
      const b = outBytes[i + 2];
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      const maxC = Math.max(r, Math.max(g, b));
      const minC = Math.min(r, Math.min(g, b));
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
      const vib = 1 + satBoost * (1 - sat * 0.72);
      outBytes[i] = clamp255(Math.round(gray + (r - gray) * vib));
      outBytes[i + 1] = clamp255(Math.round(gray + (g - gray) * vib));
      outBytes[i + 2] = clamp255(Math.round(gray + (b - gray) * vib));
    }
  }

  // Noise reduction before sharpening so grain is never amplified
  const adaptiveDenoise = Math.min(0.85, params.denoiseAmount + before.noiseEstimate * 0.55);
  if (
    params.quality !== 'instant' &&
    adaptiveDenoise > 0.18 &&
    (before.noiseEstimate > 0.08 || params.mode === 'night')
  ) {
    applyNoiseReduction(outBytes, width, height, adaptiveDenoise * 0.55);
    engines.push('Denoise');
  }

  // Noise-aware & edge-aware sharpening
  if (params.sharpenAmount > 0.04) {
    applyAdaptiveSharpening(outBytes, width, height, params.sharpenAmount, before.noiseEstimate);
    engines.push('EdgeSharp');
  }

  // Measure post-processing fog & contrast metrics
  for (let y = 0; y < analysisH; y++) {
    const sy = Math.min(height - 1, Math.floor((y + 0.5) * (height / analysisH)));
    for (let x = 0; x < analysisW; x++) {
      const sx = Math.min(width - 1, Math.floor((x + 0.5) * (width / analysisW)));
      const sp = (sy * width + sx) * 4;
      const dp = (y * analysisW + x) * 4;
      analysisRgba[dp] = outBytes[sp];
      analysisRgba[dp + 1] = outBytes[sp + 1];
      analysisRgba[dp + 2] = outBytes[sp + 2];
    }
  }
  const { metrics: after } = analyzeSceneImageData(new ImageData(analysisRgba, analysisW, analysisH));

  return {
    output: new ImageData(outBytes, width, height),
    report: {
      engineUsed: engines.length > 0 ? engines.join('+') : 'Natural',
      fogScoreBefore: before.fogScore,
      fogScoreAfter: after.fogScore,
      fogLabelBefore: before.fogLevel,
      fogConfidence: before.fogConfidence,
      sharpnessScore: after.sharpnessScore,
      contrastBefore: before.contrastStd,
      contrastAfter: after.contrastStd,
      hdrLabel: params.hdrMode === 'bracketed' ? 'Bracketed HDR' : singleDrc ? 'Single-Frame DRC' : 'Off',
      framesCaptured: 1,
      framesMerged: 1,
      processingMs: Math.round(performance.now() - startMs),
      usedWasm,
      usedWebGpu,
      notes,
    },
  };
}
