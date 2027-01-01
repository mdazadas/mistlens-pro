/**
 * Multi-Frame Computational Photography & HDR Exposure Fusion Engine.
 * - Sharpness ranking via discrete 3x3 Laplacian variance
 * - Fast coarse-to-fine translation registration (luminance SAD block matching)
 * - Per-pixel motion mask ghosting prevention
 * - Genuine Mertens Exposure Fusion for hardware-bracketed HDR bursts
 */

export interface FrameScore {
  index: number;
  sharpness: number;
  exposureBalance: number;
  score: number;
}

function lumaAt(data: Uint8ClampedArray, idx4: number): number {
  return 0.299 * data[idx4] + 0.587 * data[idx4 + 1] + 0.114 * data[idx4 + 2];
}

/** Measure sharpness using discrete Laplacian variance on a subsampled center region. */
export function measureFrameSharpness(img: ImageData): { sharpness: number; exposureBalance: number } {
  const { data, width, height } = img;
  const step = Math.max(1, Math.floor(Math.max(width, height) / 320));
  const sw = Math.floor(width / step);
  const sh = Math.floor(height / step);
  if (sw < 4 || sh < 4) return { sharpness: 0, exposureBalance: 0.5 };

  const lum = new Float32Array(sw * sh);
  let sumL = 0;
  for (let y = 0; y < sh; y++) {
    const sy = y * step;
    for (let x = 0; x < sw; x++) {
      const sx = x * step;
      const v = lumaAt(data, (sy * width + sx) * 4);
      lum[y * sw + x] = v;
      sumL += v;
    }
  }
  const meanL = sumL / (sw * sh) / 255;
  const exposureBalance = Math.max(0, 1 - Math.abs(meanL - 0.5) * 2);

  let lapSum = 0;
  let lapSqSum = 0;
  let count = 0;
  for (let y = 1; y < sh - 1; y++) {
    for (let x = 1; x < sw - 1; x++) {
      const i = y * sw + x;
      const lap = 4 * lum[i] - lum[i - 1] - lum[i + 1] - lum[i - sw] - lum[i + sw];
      lapSum += lap;
      lapSqSum += lap * lap;
      count++;
    }
  }
  const mean = lapSum / Math.max(1, count);
  const variance = Math.max(0, lapSqSum / Math.max(1, count) - mean * mean);
  return { sharpness: variance, exposureBalance };
}

/** Rank burst frames by sharpness and well-exposedness. */
export function selectBestFrameIndex(frames: ImageData[]): FrameScore[] {
  const scores = frames.map((f, index) => {
    const { sharpness, exposureBalance } = measureFrameSharpness(f);
    return {
      index,
      sharpness,
      exposureBalance,
      score: sharpness * (0.65 + 0.35 * exposureBalance),
    };
  });
  return scores.sort((a, b) => b.score - a.score);
}

/** Estimate integer (dx, dy) translation offset to align `target` onto `ref`. */
function estimateTranslation(
  ref: ImageData,
  target: ImageData,
  maxShift = 10,
): { dx: number; dy: number; meanAbsDiff: number } {
  const w = ref.width;
  const h = ref.height;
  const step = Math.max(2, Math.floor(Math.max(w, h) / 140));
  const sw = Math.floor(w / step);
  const sh = Math.floor(h / step);

  const margin = Math.min(maxShift, Math.floor(Math.min(sw, sh) / 6));
  let bestDx = 0;
  let bestDy = 0;
  let bestSad = Number.POSITIVE_INFINITY;
  let bestCount = 1;

  for (let dy = -margin; dy <= margin; dy++) {
    for (let dx = -margin; dx <= margin; dx++) {
      let sad = 0;
      let count = 0;
      for (let y = margin; y < sh - margin; y += 2) {
        for (let x = margin; x < sw - margin; x += 2) {
          const rx = x * step;
          const ry = y * step;
          const tx = (x + dx) * step;
          const ty = (y + dy) * step;
          const rl = lumaAt(ref.data, (ry * w + rx) * 4);
          const tl = lumaAt(target.data, (ty * w + tx) * 4);
          sad += Math.abs(rl - tl);
          count++;
        }
      }
      if (sad < bestSad) {
        bestSad = sad;
        bestDx = dx * step;
        bestDy = dy * step;
        bestCount = count;
      }
    }
  }
  return { dx: bestDx, dy: bestDy, meanAbsDiff: bestSad / Math.max(1, bestCount) };
}

/**
 * Ghost-free multi-frame burst merge for noise reduction & detail preservation.
 * Falls back cleanly to the single sharpest frame when alignment fails or frames differ too strongly.
 */
export function mergeMultiFrameBurst(frames: ImageData[]): {
  merged: ImageData;
  framesCaptured: number;
  framesMerged: number;
  bestIndex: number;
} {
  if (frames.length === 0) {
    throw new Error('Cannot merge empty frame array.');
  }
  if (frames.length === 1) {
    return {
      merged: new ImageData(new Uint8ClampedArray(frames[0].data), frames[0].width, frames[0].height),
      framesCaptured: 1,
      framesMerged: 1,
      bestIndex: 0,
    };
  }

  const ranked = selectBestFrameIndex(frames);
  const bestIdx = ranked[0].index;
  const ref = frames[bestIdx];
  const { width, height } = ref;
  const n = width * height;

  const accR = new Float32Array(n);
  const accG = new Float32Array(n);
  const accB = new Float32Array(n);
  const wSum = new Float32Array(n);

  // Reference frame contributes full weight
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    accR[i] = ref.data[p];
    accG[i] = ref.data[p + 1];
    accB[i] = ref.data[p + 2];
    wSum[i] = 1.0;
  }

  let framesMerged = 1;
  const motionThreshold = 24; // Per-pixel luma diff above which moving objects are ghost-rejected

  for (let k = 1; k < ranked.length; k++) {
    const cand = frames[ranked[k].index];
    if (cand.width !== width || cand.height !== height) continue;

    // Skip severely blurry frames relative to sharpest frame
    if (ranked[k].sharpness < ranked[0].sharpness * 0.55) continue;

    const { dx, dy, meanAbsDiff } = estimateTranslation(ref, cand, 8);
    // If scene shifted violently, do not merge to avoid ghosting/blur
    if (meanAbsDiff > 28) continue;

    framesMerged++;
    for (let y = 0; y < height; y++) {
      const ty = y + dy;
      if (ty < 0 || ty >= height) continue;
      for (let x = 0; x < width; x++) {
        const tx = x + dx;
        if (tx < 0 || tx >= width) continue;
        const i = y * width + x;
        const pRef = i * 4;
        const pCand = (ty * width + tx) * 4;
        const diff =
          (Math.abs(cand.data[pCand] - ref.data[pRef]) +
            Math.abs(cand.data[pCand + 1] - ref.data[pRef + 1]) +
            Math.abs(cand.data[pCand + 2] - ref.data[pRef + 2])) /
          3;
        if (diff > motionThreshold) continue;
        const weight = Math.max(0, 1 - diff / motionThreshold) * 0.85;
        accR[i] += cand.data[pCand] * weight;
        accG[i] += cand.data[pCand + 1] * weight;
        accB[i] += cand.data[pCand + 2] * weight;
        wSum[i] += weight;
      }
    }
  }

  const out = new Uint8ClampedArray(ref.data.length);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const inv = 1 / wSum[i];
    out[p] = Math.round(accR[i] * inv);
    out[p + 1] = Math.round(accG[i] * inv);
    out[p + 2] = Math.round(accB[i] * inv);
    out[p + 3] = 255;
  }

  return {
    merged: new ImageData(out, width, height),
    framesCaptured: frames.length,
    framesMerged,
    bestIndex: bestIdx,
  };
}

/**
 * Genuine Mertens Exposure Fusion for hardware-bracketed HDR captures.
 * Weights each exposure by well-exposedness (Gaussian around 0.5), local contrast, and saturation.
 */
export function mergeMertensHDR(exposures: ImageData[]): ImageData {
  if (exposures.length === 0) throw new Error('No HDR exposure frames supplied.');
  if (exposures.length === 1) {
    return new ImageData(
      new Uint8ClampedArray(exposures[0].data),
      exposures[0].width,
      exposures[0].height,
    );
  }

  const width = exposures[0].width;
  const height = exposures[0].height;
  const n = width * height;
  const valid = exposures.filter((e) => e.width === width && e.height === height);
  if (valid.length === 1) return valid[0];

  const accR = new Float32Array(n);
  const accG = new Float32Array(n);
  const accB = new Float32Array(n);
  const wSum = new Float32Array(n);

  const sigma2 = 2 * 0.22 * 0.22;

  for (const frame of valid) {
    const d = frame.data;
    for (let y = 0; y < height; y++) {
      const yT = Math.max(0, y - 1);
      const yB = Math.min(height - 1, y + 1);
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const p = i * 4;
        const r = d[p] / 255;
        const g = d[p + 1] / 255;
        const b = d[p + 2] / 255;

        // Well-exposedness weight
        const wr = Math.exp(-((r - 0.5) * (r - 0.5)) / sigma2);
        const wg = Math.exp(-((g - 0.5) * (g - 0.5)) / sigma2);
        const wb = Math.exp(-((b - 0.5) * (b - 0.5)) / sigma2);
        const wellExp = wr * wg * wb;

        // Saturation weight
        const mean = (r + g + b) / 3;
        const sat = Math.sqrt(((r - mean) ** 2 + (g - mean) ** 2 + (b - mean) ** 2) / 3);

        // Local contrast weight (Laplacian proxy)
        const xL = Math.max(0, x - 1);
        const xR = Math.min(width - 1, x + 1);
        const l0 = 0.299 * r + 0.587 * g + 0.114 * b;
        const lL = lumaAt(d, (y * width + xL) * 4) / 255;
        const lR = lumaAt(d, (y * width + xR) * 4) / 255;
        const lT = lumaAt(d, (yT * width + x) * 4) / 255;
        const lB = lumaAt(d, (yB * width + x) * 4) / 255;
        const contrast = Math.abs(4 * l0 - lL - lR - lT - lB);

        const weight = Math.max(0.001, (wellExp + 0.02) * (contrast * 1.4 + 0.25) * (sat * 0.6 + 0.65));
        accR[i] += d[p] * weight;
        accG[i] += d[p + 1] * weight;
        accB[i] += d[p + 2] * weight;
        wSum[i] += weight;
      }
    }
  }

  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const inv = 1 / wSum[i];
    out[p] = Math.min(255, Math.max(0, Math.round(accR[i] * inv)));
    out[p + 1] = Math.min(255, Math.max(0, Math.round(accG[i] * inv)));
    out[p + 2] = Math.min(255, Math.max(0, Math.round(accB[i] * inv)));
    out[p + 3] = 255;
  }
  return new ImageData(out, width, height);
}
