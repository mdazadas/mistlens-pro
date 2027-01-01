import type { FogClassification, SceneMetrics } from '../types';

const BINS = 64;

export interface ShakeInput {
  dtMs: number;
  zoom: number;
  eisSpeedPxPerSec?: number;
  eisJitterPx?: number;
  eisIsPanning?: boolean;
  eisConfidence?: number;
}

/**
 * Pure mathematical scene analysis without AI or external models.
 *
 * Key fixes over legacy estimator:
 *  - Separates real outdoor atmospheric scattering from white indoor walls,
 *    ceilings, curtains, dark furniture, low-light rooms, and overcast skies.
 *  - Combines dark-channel percentiles, Sobel edge density, local patch texture
 *    variance, saturation suppression, dynamic range, and sky/wall balance.
 *  - Outputs honest confidence + classification ('clear' | 'light' | 'moderate' | 'heavy' | 'uncertain').
 *  - Normalizes shake motion by frame timing (dt) and zoom level so minor hand
 *    movements or smooth panning never trigger false shake warnings.
 */
export function analyzeSceneImageData(
  imageData: ImageData,
  prevLumaSample?: Uint8Array | null,
  shakeInput?: ShakeInput,
): { metrics: SceneMetrics; lumaSample: Uint8Array } {
  const { data, width, height } = imageData;
  const total = width * height;
  if (total === 0) {
    return { metrics: emptyMetrics(), lumaSample: new Uint8Array(0) };
  }

  const histR = new Array<number>(BINS).fill(0);
  const histG = new Array<number>(BINS).fill(0);
  const histB = new Array<number>(BINS).fill(0);
  const histL = new Array<number>(BINS).fill(0);
  const luma256 = new Uint32Array(256);
  const dark256 = new Uint32Array(256);
  const lumaPlane = new Uint8Array(total);

  let sumL = 0;
  let sumL2 = 0;
  let sumSat = 0;
  let clipHigh = 0;
  let clipLow = 0;
  let skyCount = 0;
  let upperCount = 0;
  let lowerDarkCount = 0;
  let lowerCount = 0;
  let skinCount = 0;
  let wallFlatCount = 0;
  let motionDiffSum = 0;
  let warmPixelCount = 0;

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

    histR[r >> 2]++;
    histG[g >> 2]++;
    histB[b >> 2]++;
    histL[lClamped >> 2]++;

    const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
    const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
    dark256[minC]++;

    const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
    sumSat += sat;

    const lNorm = lClamped / 255;
    sumL += lNorm;
    sumL2 += lNorm * lNorm;

    if (maxC >= 250) clipHigh++;
    if (maxC <= 5) clipLow++;

    // Warm indoor tungsten/beige cast indicator (R noticeably above B)
    if (r - b > 18 && lNorm > 0.2 && lNorm < 0.85) warmPixelCount++;

    const y = (i / width) | 0;
    if (y < height * 0.45) {
      upperCount++;
      if (lNorm > 0.68 && sat < 0.22) skyCount++;
    } else if (y > height * 0.55) {
      lowerCount++;
      if (lNorm < 0.22) lowerDarkCount++;
    }

    // YCbCr skin-tone heuristic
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

  const maxHist = Math.max(1, ...histL, ...histR, ...histG, ...histB);
  const norm = (arr: number[]) => arr.map((v) => Math.min(1, v / maxHist));

  const meanLuminance = sumL / total;
  const varianceL = Math.max(0, sumL2 / total - meanLuminance * meanLuminance);
  const contrastStd = Math.sqrt(varianceL);
  const meanSaturation = sumSat / total;
  const highlightClipRatio = clipHigh / total;
  const shadowClipRatio = clipLow / total;
  const skyRatio = upperCount > 0 ? skyCount / upperCount : 0;
  const lowerDarkRatio = lowerCount > 0 ? lowerDarkCount / lowerCount : 0;
  const skinRatio = skinCount / total;
  const warmRatio = warmPixelCount / total;

  // Dynamic range p98 - p02 and Dark Channel percentiles (p10, p50, p90)
  const percentileFromHist = (hist: Uint32Array, p: number): number => {
    const target = total * p;
    let cum = 0;
    for (let v = 0; v < 256; v++) {
      cum += hist[v];
      if (cum >= target) return v / 255;
    }
    return 1;
  };
  const p02 = percentileFromHist(luma256, 0.02);
  const p98 = percentileFromHist(luma256, 0.98);
  const dynamicRange = Math.max(0, p98 - p02);

  // Use dark-channel p15 and p50 (p15 stays LOW in clear indoor rooms with dark furniture,
  // while atmospheric fog lifts EVEN the darkest 15% of pixels uniformly toward airlight!)
  const darkP15 = percentileFromHist(dark256, 0.15);
  const darkP50 = percentileFromHist(dark256, 0.50);
  const darkP90 = percentileFromHist(dark256, 0.90);

  // Estimate Atmospheric Light A from top 1% dark channel pixels
  topCandidates.sort((a, b) => b.dc - a.dc);
  const topN = Math.max(1, Math.floor(topCandidates.length * 0.015));
  let bestR = 0;
  let bestG = 0;
  let bestB = 0;
  let countA = 0;
  for (let i = 0; i < topN; i++) {
    const c = topCandidates[i];
    bestR += Math.min(248, c.r);
    bestG += Math.min(248, c.g);
    bestB += Math.min(248, c.b);
    countA++;
  }
  const atmosphericLight: [number, number, number] =
    countA > 0
      ? [
          Math.max(0.60, Math.min(0.98, bestR / countA / 255)),
          Math.max(0.60, Math.min(0.98, bestG / countA / 255)),
          Math.max(0.60, Math.min(0.98, bestB / countA / 255)),
        ]
      : [0.92, 0.92, 0.94];
  const airlightLum =
    0.299 * atmosphericLight[0] + 0.587 * atmosphericLight[1] + 0.114 * atmosphericLight[2];
  const airlightNeutrality =
    1 -
    Math.min(
      1,
      (Math.abs(atmosphericLight[0] - atmosphericLight[1]) +
        Math.abs(atmosphericLight[1] - atmosphericLight[2]) +
        Math.abs(atmosphericLight[0] - atmosphericLight[2])) *
        2.5,
    );

  // Discrete 3x3 Laplacian variance, Sobel edge density, flat-wall ratio & Immerkaer noise sigma
  let lapSum = 0;
  let lapSqSum = 0;
  let noiseSum = 0;
  let edgeCount = 0;
  let innerCount = 0;
  let localVarSum = 0;
  let patchCount = 0;

  if (width >= 6 && height >= 6) {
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

        const gx = Math.abs(r - l);
        const gy = Math.abs(b - t);
        const grad = gx + gy;
        if (grad > 22) edgeCount++;
        if (grad < 6) wallFlatCount++;

        const tl = lumaPlane[i - width - 1];
        const tr = lumaPlane[i - width + 1];
        const bl = lumaPlane[i + width - 1];
        const br = lumaPlane[i + width + 1];
        const imm = Math.abs(4 * c - 2 * (l + r + t + b) + (tl + tr + bl + br));
        noiseSum += imm;
        innerCount++;
      }
    }

    // 4x4 patch texture variance proxy
    for (let y = 0; y < height - 4; y += 4) {
      for (let x = 0; x < width - 4; x += 4) {
        let s = 0;
        let s2 = 0;
        for (let py = 0; py < 4; py++) {
          const row = (y + py) * width + x;
          for (let px = 0; px < 4; px++) {
            const v = lumaPlane[row + px] / 255;
            s += v;
            s2 += v * v;
          }
        }
        const m = s / 16;
        localVarSum += Math.max(0, s2 / 16 - m * m);
        patchCount++;
      }
    }
  }

  const lapMean = innerCount > 0 ? lapSum / innerCount : 0;
  const lapVar = innerCount > 0 ? Math.max(0, lapSqSum / innerCount - lapMean * lapMean) : 0;
  const sharpnessScore = Math.min(100, Math.round((Math.sqrt(lapVar) / 38) * 100));
  const noiseSigma = innerCount > 0 ? (noiseSum / innerCount) * (Math.sqrt(Math.PI / 2) / 6) : 0;
  const noiseEstimate = Math.min(1, noiseSigma / 22);
  const edgeDensity = innerCount > 0 ? edgeCount / innerCount : 0;
  const flatRatio = innerCount > 0 ? wallFlatCount / innerCount : 0;
  const textureScore = patchCount > 0 ? Math.min(1, Math.sqrt(localVarSum / patchCount) / 0.14) : 0;

  // --- Accurate Outdoor Fog vs Clear Indoor Room Classifier ---
  // In real atmospheric fog:
  //   1. Even the darkest 15% of pixels (darkP15) are lifted substantially (> 0.22)
  //   2. Transmission across the scene stays compressed (1 - darkP50/A is moderate-low)
  //   3. Atmospheric light is bright & fairly neutral (cool-white daylight haze, not warm indoor bulb)
  //   4. Saturation AND local contrast are BOTH depressed across the frame
  //   5. Scene is NOT dominated by flat bright wall next to deep black shadows (bimodal room)
  const effectiveDarkLift = Math.max(0, darkP15 - 0.16);
  const darkFloorTerm = Math.min(1, effectiveDarkLift / 0.36);
  const medianDarkNorm = Math.min(1, Math.max(0, (darkP50 / Math.max(0.65, airlightLum) - 0.32) / 0.48));
  const contrastCompress = Math.min(1, Math.max(0, (0.24 - contrastStd) / 0.16));
  const satSuppress = Math.min(1, Math.max(0, (0.34 - meanSaturation) / 0.26));
  const rangeCompress = Math.min(1, Math.max(0, (0.82 - dynamicRange) / 0.42));
  const edgeAtten = Math.min(1, Math.max(0, (0.28 - edgeDensity) / 0.20));

  // Indoor / clear-room discriminators:
  //  - True dark shadows in lower frame (furniture/floor) + bright upper ceiling/wall -> room, NOT fog
  //  - High warm tungsten ratio + low sky ratio -> indoor artificial lighting
  //  - Very low edge density + high flat area -> blank painted wall
  //  - High texture/saturation & low dark floor -> crisp clear outdoor daylight
  const bimodalRoom = lowerDarkRatio > 0.24 && (darkP90 - darkP15) > 0.58;
  // A featureless painted wall / ceiling has virtually no edges and very high flatness;
  // genuine outdoor fog still preserves faint veiled ridge/tree/road edges.
  const blankWall = edgeDensity < 0.035 && flatRatio > 0.80;
  const warmIndoor = warmRatio > 0.38 && skyRatio < 0.18 && darkP15 < 0.28;
  const clearDarkBase = darkP15 < 0.18 && contrastStd > 0.18;
  const lowLightNight = meanLuminance < 0.24;

  const indoorLikely = !lowLightNight && (bimodalRoom || blankWall || warmIndoor);

  // Raw atmospheric haze density (0..1)
  let rawFog =
    0.34 * darkFloorTerm +
    0.22 * medianDarkNorm +
    0.16 * contrastCompress +
    0.14 * satSuppress +
    0.08 * rangeCompress +
    0.06 * edgeAtten;

  // Penalize non-fog scenarios cleanly
  if (lowLightNight) rawFog *= 0.2;
  if (clearDarkBase) rawFog *= 0.32;
  if (bimodalRoom) rawFog *= 0.30;
  if (blankWall) rawFog *= 0.18;
  if (warmIndoor) rawFog *= 0.35;
  // Clear bright blue/white sky without ground haze
  if (skyRatio > 0.55 && darkP15 < 0.22) rawFog *= 0.40;

  const fogScore = Math.max(0, Math.min(1, rawFog));

  // Confidence that this reading actually reflects outdoor atmospheric haze
  let fogConfidence = 0.72;
  if (lowLightNight) fogConfidence -= 0.48;
  if (blankWall) fogConfidence -= 0.52;
  if (bimodalRoom) fogConfidence -= 0.42;
  if (warmIndoor) fogConfidence -= 0.36;
  if (airlightLum < 0.66) fogConfidence -= 0.28;
  if (airlightNeutrality < 0.65) fogConfidence -= 0.20;
  if (edgeDensity < 0.04) fogConfidence -= 0.28;
  if (skinRatio > 0.22) fogConfidence -= 0.22; // close-up portrait indoors
  // Boost confidence when dark floor genuinely lifted with outdoor neutral haze
  if (darkP15 > 0.24 && airlightNeutrality > 0.78 && edgeDensity > 0.07) {
    fogConfidence += 0.20;
  }
  fogConfidence = Math.max(0, Math.min(1, fogConfidence));

  let fogLevel: FogClassification;
  if (lowLightNight || blankWall || (fogConfidence < 0.32 && fogScore >= 0.24)) {
    fogLevel = 'uncertain';
  } else if (fogScore >= 0.62 && fogConfidence >= 0.45) {
    fogLevel = 'heavy';
  } else if (fogScore >= 0.42 && fogConfidence >= 0.40) {
    fogLevel = 'moderate';
  } else if (fogScore >= 0.26 && fogConfidence >= 0.38) {
    fogLevel = 'light';
  } else {
    fogLevel = 'clear';
  }

  // Only recommend non-zero dehaze when we have genuine outdoor haze!
  const recommendedStrength =
    fogLevel === 'clear' || fogLevel === 'uncertain'
      ? 0
      : Math.round(Math.min(92, Math.max(24, 18 + fogScore * 82)));

  // --- Normalized Motion & Shake Calculation (dt + zoom aware) ---
  const dtSec = shakeInput?.dtMs ? Math.max(0.03, Math.min(1.0, shakeInput.dtMs / 1000)) : 0.25;
  const zoomFactor = Math.max(1, shakeInput?.zoom ?? 1);
  const rawMadPerSec =
    prevLumaSample && prevLumaSample.length === total
      ? motionDiffSum / total / dtSec
      : 0;

  let motionSpeedPxPerSec: number;
  let isPanning = false;
  let motionScore: number;

  if (typeof shakeInput?.eisSpeedPxPerSec === 'number' && (shakeInput.eisConfidence ?? 0) > 0.35) {
    motionSpeedPxPerSec = shakeInput.eisSpeedPxPerSec;
    isPanning = Boolean(shakeInput.eisIsPanning);
    const jitter = shakeInput.eisJitterPx ?? 0;
    // Normalize jitter against frame width (160px baseline) and zoom amplification
    motionScore = isPanning
      ? Math.min(1, jitter / (18 / Math.sqrt(zoomFactor)))
      : Math.min(1, (motionSpeedPxPerSec / 140) * Math.sqrt(zoomFactor));
  } else {
    // Fallback MAD normalized by time & zoom (much higher threshold so subtle movement is ignored)
    motionSpeedPxPerSec = rawMadPerSec;
    motionScore = Math.min(1, Math.max(0, (rawMadPerSec - 28) / (115 / Math.sqrt(zoomFactor))));
  }

  const obstructedLens = meanLuminance < 0.06 && contrastStd < 0.03;
  const lowLight = meanLuminance < 0.22 && !obstructedLens;
  const overexposed = highlightClipRatio > 0.16 || meanLuminance > 0.86;
  const underexposed = meanLuminance < 0.18 && shadowClipRatio > 0.30;
  const blurWarning =
    sharpnessScore < 11 && !obstructedLens && meanLuminance > 0.16 && flatRatio < 0.72;
  // Raw instantaneous shake flag (SceneTemporalTracker adds hysteresis before displaying!)
  const shakeWarning = !isPanning && motionScore > 0.62;

  let suggestion: string | null = null;
  if (obstructedLens) suggestion = 'Check if lens is covered';
  else if (shakeWarning) suggestion = 'Hold steady for sharper capture';
  else if (overexposed && fogLevel !== 'clear' && fogLevel !== 'uncertain') {
    suggestion = 'Bright haze — lower exposure slightly';
  } else if (overexposed) suggestion = 'Highlights clipping — tap sky to meter';
  else if (lowLight) suggestion = 'Low light — Night mode recommended';
  else if (fogLevel === 'heavy') suggestion = 'Heavy haze detected — Fog mode ready';

  return {
    metrics: {
      meanLuminance,
      contrastStd,
      dynamicRange,
      meanSaturation,
      edgeDensity,
      textureScore,
      fogScore,
      fogConfidence,
      fogLevel,
      indoorLikely,
      recommendedStrength,
      highlightClipRatio,
      shadowClipRatio,
      sharpnessScore,
      noiseEstimate,
      motionScore,
      motionSpeedPxPerSec,
      isPanning,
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

/**
 * Stateful temporal smoother & hysteresis gate for live preview metrics.
 * Eliminates flickering fog classifications and prevents false/sticky shake warnings.
 */
export class SceneTemporalTracker {
  private fogEma = 0;
  private confEma = 0.5;
  private motionEma = 0;
  private airlightEma: [number, number, number] = [0.92, 0.92, 0.94];
  private shakeOnCount = 0;
  private shakeOffCount = 0;
  private shakeActive = false;
  private initialized = false;
  private stableLevel: FogClassification = 'clear';
  private pendingLevel: FogClassification = 'clear';
  private pendingLevelCount = 0;

  reset(): void {
    this.initialized = false;
    this.shakeOnCount = 0;
    this.shakeOffCount = 0;
    this.shakeActive = false;
    this.stableLevel = 'clear';
    this.pendingLevel = 'clear';
    this.pendingLevelCount = 0;
  }

  update(raw: SceneMetrics): SceneMetrics {
    if (!this.initialized) {
      this.fogEma = raw.fogScore;
      this.confEma = raw.fogConfidence;
      this.motionEma = raw.motionScore;
      this.airlightEma = [...raw.atmosphericLight];
      this.stableLevel = raw.fogLevel;
      this.initialized = true;
    } else {
      const aFog = 0.14;
      const aAir = 0.10;
      this.fogEma += (raw.fogScore - this.fogEma) * aFog;
      this.confEma += (raw.fogConfidence - this.confEma) * aFog;
      this.motionEma += (raw.motionScore - this.motionEma) * 0.25;
      for (let i = 0; i < 3; i++) {
        this.airlightEma[i] += (raw.atmosphericLight[i] - this.airlightEma[i]) * aAir;
      }
    }

    // Hysteresis on fog classification (require 3 consistent samples before switching label)
    if (raw.fogLevel === this.stableLevel) {
      this.pendingLevelCount = 0;
    } else if (raw.fogLevel === this.pendingLevel) {
      this.pendingLevelCount++;
      if (this.pendingLevelCount >= 3) {
        this.stableLevel = raw.fogLevel;
        this.pendingLevelCount = 0;
      }
    } else {
      this.pendingLevel = raw.fogLevel;
      this.pendingLevelCount = 1;
    }

    // Hysteresis on shake warning:
    //  - Trigger only after 3 consecutive high-jitter frames (ignoring intentional pan)
    //  - Clear after 4 calm frames
    const isUnstableNow = !raw.isPanning && this.motionEma > 0.62;
    const isCalmNow = raw.isPanning || this.motionEma < 0.36;
    if (isUnstableNow) {
      this.shakeOnCount++;
      this.shakeOffCount = 0;
      if (this.shakeOnCount >= 3) this.shakeActive = true;
    } else if (isCalmNow) {
      this.shakeOffCount++;
      this.shakeOnCount = 0;
      if (this.shakeOffCount >= 4) this.shakeActive = false;
    }

    const recommendedStrength =
      this.stableLevel === 'clear' || this.stableLevel === 'uncertain'
        ? 0
        : Math.round(Math.min(92, Math.max(24, 18 + this.fogEma * 82)));

    let suggestion: string | null = null;
    if (raw.obstructedLens) suggestion = 'Check if lens is covered';
    else if (this.shakeActive) suggestion = 'Hold steady for sharper capture';
    else if (raw.overexposed && this.stableLevel !== 'clear' && this.stableLevel !== 'uncertain') {
      suggestion = 'Bright haze — lower exposure slightly';
    } else if (raw.lowLight) suggestion = 'Low light — Night mode recommended';
    else if (this.stableLevel === 'heavy') suggestion = 'Heavy haze detected — Fog mode ready';

    return {
      ...raw,
      fogScore: this.fogEma,
      fogConfidence: this.confEma,
      fogLevel: this.stableLevel,
      motionScore: this.motionEma,
      shakeWarning: this.shakeActive,
      recommendedStrength,
      atmosphericLight: [...this.airlightEma],
      suggestion,
    };
  }
}

export function emptyMetrics(): SceneMetrics {
  return {
    meanLuminance: 0.5,
    contrastStd: 0.2,
    dynamicRange: 0.8,
    meanSaturation: 0.25,
    edgeDensity: 0.15,
    textureScore: 0.4,
    fogScore: 0,
    fogConfidence: 0,
    fogLevel: 'clear',
    indoorLikely: false,
    recommendedStrength: 0,
    highlightClipRatio: 0,
    shadowClipRatio: 0,
    sharpnessScore: 50,
    noiseEstimate: 0.05,
    motionScore: 0,
    motionSpeedPxPerSec: 0,
    isPanning: false,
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
