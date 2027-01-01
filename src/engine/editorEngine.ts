import type { AspectRatioOption, EditorAdjustments } from '../types';
import { processDehazeImageData } from './dehazeEngine';

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

function aspectToNumber(ratio: AspectRatioOption, origW: number, origH: number): number {
  switch (ratio) {
    case '1:1':
      return 1;
    case '4:3':
      return 4 / 3;
    case '3:2':
      return 3 / 2;
    case '16:9':
      return 16 / 9;
    case '9:16':
      return 9 / 16;
    default:
      return origW / Math.max(1, origH);
  }
}

/**
 * Non-destructive full-featured photo editor pixel pipeline.
 * Always renders directly from original unedited ImageData / HTMLCanvasElement.
 */
export async function renderEditorAdjustments(
  source: HTMLCanvasElement,
  adj: EditorAdjustments,
  isPreview = false,
): Promise<HTMLCanvasElement> {
  // 1. Geometric pass: rotation, straighten, crop aspect, perspective skew
  const rotRad = (adj.rotation * Math.PI) / 180;
  const isSwap = adj.rotation === 90 || adj.rotation === 270;
  const baseW = isSwap ? source.height : source.width;
  const baseH = isSwap ? source.width : source.height;

  const targetRatio = aspectToNumber(adj.cropAspect, baseW, baseH);
  let cropW = baseW;
  let cropH = baseH;
  if (adj.cropAspect !== 'original') {
    const srcRatio = baseW / baseH;
    if (srcRatio > targetRatio) {
      cropW = Math.round(baseH * targetRatio);
    } else {
      cropH = Math.round(baseW / targetRatio);
    }
  }

  const maxDim = isPreview ? 1100 : Math.max(cropW, cropH);
  const scale = Math.min(1, maxDim / Math.max(cropW, cropH));
  const outW = Math.max(2, Math.round(cropW * scale));
  const outH = Math.max(2, Math.round(cropH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return canvas;

  ctx.save();
  ctx.translate(outW / 2, outH / 2);

  // Subtle perspective skew approximation + straighten zoom compensation so corners stay filled
  const straightRad = (adj.straighten * Math.PI) / 180;
  const zoomComp = Math.abs(adj.straighten) > 0.1 ? 1 + Math.abs(Math.sin(straightRad)) * 0.9 : 1;
  ctx.scale(scale * zoomComp, scale * zoomComp);
  if (adj.perspectiveX !== 0 || adj.perspectiveY !== 0) {
    ctx.transform(1, adj.perspectiveY * 0.008, adj.perspectiveX * 0.008, 1, 0, 0);
  }
  ctx.rotate(rotRad + straightRad);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  ctx.restore();

  let imageData = ctx.getImageData(0, 0, outW, outH);

  // 2. Dehaze pass (uses the real mathematical atmospheric dehazing engine!)
  if (adj.dehaze > 1) {
    const { output } = await processDehazeImageData(
      imageData,
      {
        strength: adj.dehaze,
        mode: 'fog',
        quality: isPreview ? 'instant' : 'ultra',
        autoWb: false,
        skyProtect: true,
        skinProtect: true,
        claheAmount: isPreview ? 0.1 : 0.25 * (adj.dehaze / 100),
        retinexAmount: isPreview ? 0 : 0.16 * (adj.dehaze / 100),
        gammaAdjust: false,
        sharpenAmount: 0,
        denoiseAmount: 0,
        clarityAmount: 0,
        hdrMode: 'off',
        warmthProtect: true,
      },
      { enableWasm: true, enableWebGpu: false },
    );
    imageData = output;
  }

  // 3. Per-pixel tonal & color pass
  const d = imageData.data;
  const expMul = Math.pow(2, adj.exposure / 55);
  const brightAdd = (adj.brightness / 100) * 58;
  const contrastFactor = Math.pow((adj.contrast + 100) / 100, 1.4);
  const gammaVal = Math.pow(2, -adj.gamma / 100);
  const satMul = 1 + adj.saturation / 100;
  const vibAmt = adj.vibrance / 100;
  const tempAdd = (adj.temperature / 100) * 32;
  const tintAdd = (adj.tint / 100) * 24;
  const hiAmt = adj.highlights / 100;
  const shAmt = adj.shadows / 100;
  const whAmt = adj.whites / 100;
  const blAmt = adj.blacks / 100;
  const vigAmt = adj.vignette / 100;

  const hasColorWork =
    adj.exposure !== 0 ||
    adj.brightness !== 0 ||
    adj.contrast !== 0 ||
    adj.highlights !== 0 ||
    adj.shadows !== 0 ||
    adj.whites !== 0 ||
    adj.blacks !== 0 ||
    adj.saturation !== 0 ||
    adj.vibrance !== 0 ||
    adj.temperature !== 0 ||
    adj.tint !== 0 ||
    adj.gamma !== 0 ||
    adj.vignette !== 0;

  if (hasColorWork) {
    const cx = outW * 0.5;
    const cy = outH * 0.5;
    const maxDist2 = cx * cx + cy * cy;

    for (let y = 0; y < outH; y++) {
      const dy = y - cy;
      const dy2 = dy * dy;
      const row = y * outW;
      for (let x = 0; x < outW; x++) {
        const p = (row + x) * 4;
        let r = d[p] * expMul + brightAdd;
        let g = d[p + 1] * expMul + brightAdd;
        let b = d[p + 2] * expMul + brightAdd;

        // Temperature & tint
        r += tempAdd;
        b -= tempAdd * 0.9;
        g -= tintAdd * 0.65;
        r += tintAdd * 0.35;
        b += tintAdd * 0.35;

        // Highlights / Shadows / Whites / Blacks
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        if (lum > 0.5 && hiAmt !== 0) {
          const w = (lum - 0.5) * 2;
          const delta = hiAmt * w * w * 55;
          r += delta;
          g += delta;
          b += delta;
        }
        if (lum < 0.5 && shAmt !== 0) {
          const w = (0.5 - lum) * 2;
          const delta = shAmt * w * w * 55;
          r += delta;
          g += delta;
          b += delta;
        }
        if (whAmt !== 0 && lum > 0.72) {
          const delta = whAmt * ((lum - 0.72) / 0.28) * 48;
          r += delta;
          g += delta;
          b += delta;
        }
        if (blAmt !== 0 && lum < 0.28) {
          const delta = blAmt * ((0.28 - lum) / 0.28) * 48;
          r += delta;
          g += delta;
          b += delta;
        }

        // Contrast around mid-gray
        r = (r - 127.5) * contrastFactor + 127.5;
        g = (g - 127.5) * contrastFactor + 127.5;
        b = (b - 127.5) * contrastFactor + 127.5;

        // Gamma
        if (adj.gamma !== 0) {
          r = Math.pow(Math.max(0, Math.min(255, r)) / 255, gammaVal) * 255;
          g = Math.pow(Math.max(0, Math.min(255, g)) / 255, gammaVal) * 255;
          b = Math.pow(Math.max(0, Math.min(255, b)) / 255, gammaVal) * 255;
        }

        // Saturation & Vibrance
        const gray = 0.299 * r + 0.587 * g + 0.114 * b;
        const maxC = Math.max(r, Math.max(g, b));
        const minC = Math.min(r, Math.min(g, b));
        const curSat = maxC > 0.001 ? (maxC - minC) / maxC : 0;
        const vibMul = 1 + vibAmt * (1 - curSat * 0.75);
        const totalSat = satMul * vibMul;
        r = gray + (r - gray) * totalSat;
        g = gray + (g - gray) * totalSat;
        b = gray + (b - gray) * totalSat;

        // Vignette
        if (vigAmt !== 0) {
          const dx = x - cx;
          const distNorm = (dx * dx + dy2) / maxDist2;
          const vFactor = Math.max(0.25, Math.min(1.35, 1 + vigAmt * distNorm * 0.85));
          r *= vFactor;
          g *= vFactor;
          b *= vFactor;
        }

        d[p] = clamp255(Math.round(r));
        d[p + 1] = clamp255(Math.round(g));
        d[p + 2] = clamp255(Math.round(b));
      }
    }
  }

  // 4. Spatial passes: Noise Reduction, Clarity/Texture, Sharpness
  if (adj.noiseReduction > 3) {
    const src = new Uint8ClampedArray(d);
    const amt = adj.noiseReduction / 100;
    const sigma2 = 2 * (12 + amt * 30) ** 2;
    for (let y = 1; y < outH - 1; y++) {
      for (let x = 1; x < outW - 1; x++) {
        const p = (y * outW + x) * 4;
        let ws = 1;
        let ar = src[p];
        let ag = src[p + 1];
        let ab = src[p + 2];
        const offs = [-4, 4, -outW * 4, outW * 4];
        for (const o of offs) {
          const q = p + o;
          const dist2 =
            (src[q] - src[p]) ** 2 + (src[q + 1] - src[p + 1]) ** 2 + (src[q + 2] - src[p + 2]) ** 2;
          const w = Math.exp(-dist2 / sigma2) * amt * 0.85;
          ar += src[q] * w;
          ag += src[q + 1] * w;
          ab += src[q + 2] * w;
          ws += w;
        }
        d[p] = clamp255(Math.round(ar / ws));
        d[p + 1] = clamp255(Math.round(ag / ws));
        d[p + 2] = clamp255(Math.round(ab / ws));
      }
    }
  }

  const spatialGain = adj.sharpness * 0.015 + adj.clarity * 0.008 + adj.texture * 0.006;
  if (Math.abs(spatialGain) > 0.01) {
    const src = new Uint8ClampedArray(d);
    const stepPx = adj.clarity !== 0 ? 2 : 1;
    for (let y = stepPx; y < outH - stepPx; y++) {
      for (let x = stepPx; x < outW - stepPx; x++) {
        const p = (y * outW + x) * 4;
        const pL = p - stepPx * 4;
        const pR = p + stepPx * 4;
        const pT = p - stepPx * outW * 4;
        const pB = p + stepPx * outW * 4;
        const avgR = (src[pL] + src[pR] + src[pT] + src[pB]) * 0.25;
        const avgG = (src[pL + 1] + src[pR + 1] + src[pT + 1] + src[pB + 1]) * 0.25;
        const avgB = (src[pL + 2] + src[pR + 2] + src[pT + 2] + src[pB + 2]) * 0.25;
        d[p] = clamp255(Math.round(src[p] + (src[p] - avgR) * spatialGain));
        d[p + 1] = clamp255(Math.round(src[p + 1] + (src[p + 1] - avgG) * spatialGain));
        d[p + 2] = clamp255(Math.round(src[p + 2] + (src[p + 2] - avgB) * spatialGain));
      }
    }
  }

  ctx.putImageData(imageData, 0, 0);
  return canvas;
}
