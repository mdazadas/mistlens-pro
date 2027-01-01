import type { SceneMetrics } from '../types';

const BINS = 64;

/**
 * Pure mathematical scene analysis without AI or external models.
 * Estimates fog density via Dark Channel luminance, local contrast spread,
 * saturation suppression, and bright sky ratio, plus Immerkaer noise sigma
 * and discrete Laplacian variance sharpness.
 */
export function analyzeSceneImageData(
  imageData: ImageData,
  prevLumaSample?: Uint8Array | null,
): { metrics: SceneMetrics; lumaSample: Uint8Array } {
  const { data, width, height } = imageData;
  const total = width * height;
  if (total === 0) {
    return {
      metrics: emptyMetrics(),
      lumaSample: new Uint8Array(0),
    };
  }

  const histR = new Array<number>(BINS).fill(0);
  const histG = new Array<number>(BINS).fill(0);
  const histB = new Array<number>(BINS).fill(0);
  const histL = new Array<number>(BINS).fill(0);
  const luma256 = new Uint32Array(256);
  const lumaPlane = new Uint8Array(total);
  const darkChannel = new Uint8Array(total);

  let sumL = 0;
  let sumL2 = 0;
  let sumSat = 0;
  let sumDark = 0;
  let clipHigh = 0;
  let clipLow = 0;
  let skyCount = 0;
  let upperCount = 0;
  let skinCount = 0;
  let motionDiffSum = 0;

  // Candidate atmospheric light bins (top dark channel pixels weighted for upper scene)
  const topCandidates: Array<{ dc: number; lum: number; r: number; g: number; b: number }> = [];
  const sampleStep = Math.max(1, Math.floor(total / 2500));

  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];

    const lum = (0.299 * r + 0.587 * g + 0.114 * b) | 0;
    const lClamped = lum > 255 ? 255 : lum < 0 ? 0 : lum;
    lumaPlane[i] = lClamped;
    luma256[lClamped]++;

    const binR = r >> 2;
    const binG = g >> 2;
    const binB = b >> 2;
    const binL = lClamped >> 2;
    histR[binR]++;
    histG[binG]++;
    histB[binB]++;
    histL[binL]++;

    const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
    const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
    darkChannel[i] = minC;
    sumDark += minC;

    const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
    sumSat += sat;

    const lNorm = lClamped / 255;
    sumL += lNorm;
    sumL2 += lNorm * lNorm;

    if (maxC >= 250) clipHigh++;
    if (maxC <= 5) clipLow++;

    const y = (i / width) | 0;
    if (y < height * 0.45) {
      upperCount++;
      if (lNorm > 0.68 && sat < 0.22) skyCount++;
    }

    // YCbCr skin-tone heuristic for natural portrait protection (non-AI)
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    if (lClamped > 50 && cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173) {
      skinCount++;
    }

    if (prevLumaSample && prevLumaSample.length === total) {
      motionDiffSum += Math.abs(lClamped - prevLumaSample[i]);
    }

    if (i % sampleStep === 0) {
      topCandidates.push({ dc: minC, lum: lClamped, r, g, b });
    }
  }

  // Normalize histograms for display
  const maxHist = Math.max(1, ...histL, ...histR, ...histG, ...histB);
  const norm = (arr: number[]) => arr.map((v) => Math.min(1, v / maxHist));

  const meanLuminance = sumL / total;
  const varianceL = Math.max(0, sumL2 / total - meanLuminance * meanLuminance);
  const contrastStd = Math.sqrt(varianceL);
  const meanSaturation = sumSat / total;
  const meanDark = sumDark / (total * 255);
  const highlightClipRatio = clipHigh / total;
  const shadowClipRatio = clipLow / total;
  const skyRatio = upperCount > 0 ? skyCount / upperCount : 0;
  const skinRatio = skinCount / total;
  const motionScore =
    prevLumaSample && prevLumaSample.length === total
      ? Math.min(1, motionDiffSum / (total * 38))
      : 0;

  // Dynamic range p98 - p02
  let cum = 0;
  let p02 = 0;
  let p98 = 255;
  const loTarget = total * 0.02;
  const hiTarget = total * 0.98;
  for (let v = 0; v < 256; v++) {
    cum += luma256[v];
    if (cum >= loTarget && p02 === 0) p02 = v;
    if (cum >= hiTarget) {
      p98 = v;
      break;
    }
  }
  const dynamicRange = (p98 - p02) / 255;

  // Estimate Atmospheric Light A from top 0.5% highest dark channel pixels
  topCandidates.sort((a, b) => b.dc - a.dc);
  const topN = Math.max(1, Math.floor(topCandidates.length * 0.02));
  let bestR = 0;
  let bestG = 0;
  let bestB = 0;
  let countA = 0;
  for (let i = 0; i < topN; i++) {
    const c = topCandidates[i];
    // Cap slightly below pure clipped 1.0 to avoid blowing out highlights
    bestR += Math.min(248, c.r);
    bestG += Math.min(248, c.g);
    bestB += Math.min(248, c.b);
    countA++;
  }
  const atmosphericLight: [number, number, number] =
    countA > 0
      ? [
          Math.max(0.62, Math.min(0.98, bestR / countA / 255)),
          Math.max(0.62, Math.min(0.98, bestG / countA / 255)),
          Math.max(0.62, Math.min(0.98, bestB / countA / 255)),
        ]
      : [0.92, 0.92, 0.94];

  // Discrete 3x3 Laplacian variance (sharpness) & Immerkaer noise estimator
  let lapSum = 0;
  let lapSqSum = 0;
  let noiseSum = 0;
  let innerCount = 0;
  if (width >= 4 && height >= 4) {
    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const i = row + x;
        const c = lumaPlane[i];
        const l = lumaPlane[i - 1];
        const r = lumaPlane[i + 1];
        const t = lumaPlane[i - width];
        const b = lumaPlane[i + width];
        const lap = 4 * c - l - r - t - b;
        lapSum += lap;
        lapSqSum += lap * lap;

        // Immerkaer 3x3 fast noise kernel
        const tl = lumaPlane[i - width - 1];
        const tr = lumaPlane[i - width + 1];
        const bl = lumaPlane[i + width - 1];
        const br = lumaPlane[i + width + 1];
        const imm = Math.abs(4 * c - 2 * (l + r + t + b) + (tl + tr + bl + br));
        noiseSum += imm;
        innerCount++;
      }
    }
  }
  const lapMean = innerCount > 0 ? lapSum / innerCount : 0;
  const lapVar = innerCount > 0 ? Math.max(0, lapSqSum / innerCount - lapMean * lapMean) : 0;
  // Normalize into friendly display scale
  const sharpnessScore = Math.min(100, Math.round((Math.sqrt(lapVar) / 38) * 100));
  const noiseSigma = innerCount > 0 ? (noiseSum / innerCount) * (Math.sqrt(Math.PI / 2) / 6) : 0;
  const noiseEstimate = Math.min(1, noiseSigma / 22);

  // Fog density fusion (0..1):
  // Fog elevates dark-channel minimum while compressing contrast & saturation.
  // Subtract sky bias so clear blue/white skies aren't misread as heavy ground fog.
  const effectiveDark = Math.max(0, meanDark - skyRatio * 0.16);
  const darkTerm = Math.min(1, Math.max(0, (effectiveDark - 0.12) / 0.52));
  const contrastTerm = Math.min(1, Math.max(0, (0.26 - contrastStd) / 0.18));
  const satTerm = Math.min(1, Math.max(0, (0.38 - meanSaturation) / 0.30));
  const rangeTerm = Math.min(1, Math.max(0, (0.86 - dynamicRange) / 0.5));
  const rawFog = 0.36 * darkTerm + 0.30 * contrastTerm + 0.22 * satTerm + 0.12 * rangeTerm;
  const fogScore =
    meanLuminance < 0.18
      ? rawFog * 0.35 // Very dark night scene is not fog
      : Math.max(0, Math.min(1, rawFog));

  let fogLevel: SceneMetrics['fogLevel'] = 'clear';
  if (fogScore >= 0.78) fogLevel = 'extreme';
  else if (fogScore >= 0.58) fogLevel = 'heavy';
  else if (fogScore >= 0.38) fogLevel = 'moderate';
  else if (fogScore >= 0.20) fogLevel = 'light';

  const recommendedStrength =
    fogLevel === 'clear'
      ? 12
      : Math.round(Math.min(92, Math.max(20, 18 + fogScore * 78)));

  const obstructedLens = meanLuminance < 0.08 && contrastStd < 0.035;
  const lowLight = meanLuminance < 0.24 && !obstructedLens;
  const overexposed = highlightClipRatio > 0.14 || meanLuminance > 0.84;
  const underexposed = meanLuminance < 0.20 && shadowClipRatio > 0.28;
  const blurWarning = sharpnessScore < 14 && !obstructedLens && meanLuminance > 0.15;
  const shakeWarning = motionScore > 0.34;

  let suggestion: string | null = null;
  if (obstructedLens) suggestion = 'Check if lens is covered or blocked';
  else if (shakeWarning) suggestion = 'Hold steady for sharper capture';
  else if (overexposed && fogScore > 0.3) suggestion = 'Bright haze — lower exposure slightly';
  else if (overexposed) suggestion = 'Highlights clipping — tap sky to meter';
  else if (lowLight) suggestion = 'Low light — Night mode recommended';
  else if (blurWarning && fogScore < 0.45) suggestion = 'Tap subject to lock focus';
  else if (fogLevel === 'heavy' || fogLevel === 'extreme') suggestion = 'Heavy fog detected — Fog mode ready';

  return {
    metrics: {
      meanLuminance,
      contrastStd,
      dynamicRange,
      meanSaturation,
      fogScore,
      fogLevel,
      recommendedStrength,
      highlightClipRatio,
      shadowClipRatio,
      sharpnessScore,
      noiseEstimate,
      motionScore,
      obstructedLens,
      lowLight,
      overexposed,
      underexposed,
      blurWarning,
      shakeWarning,
      skyRatio,
      skinRatio,
      histogramR: norm(histR),
      histogramG: norm(histG),
      histogramB: norm(histB),
      histogramL: norm(histL),
      suggestion,
      atmosphericLight,
    },
    lumaSample: lumaPlane,
  };
}

export function emptyMetrics(): SceneMetrics {
  return {
    meanLuminance: 0.5,
    contrastStd: 0.2,
    dynamicRange: 0.8,
    meanSaturation: 0.25,
    fogScore: 0,
    fogLevel: 'clear',
    recommendedStrength: 20,
    highlightClipRatio: 0,
    shadowClipRatio: 0,
    sharpnessScore: 50,
    noiseEstimate: 0.05,
    motionScore: 0,
    obstructedLens: false,
    lowLight: false,
    overexposed: false,
    underexposed: false,
    blurWarning: false,
    shakeWarning: false,
    skyRatio: 0,
    skinRatio: 0,
    histogramR: new Array<number>(BINS).fill(0),
    histogramG: new Array<number>(BINS).fill(0),
    histogramB: new Array<number>(BINS).fill(0),
    histogramL: new Array<number>(BINS).fill(0),
    suggestion: null,
    atmosphericLight: [0.92, 0.92, 0.94],
  };
}
