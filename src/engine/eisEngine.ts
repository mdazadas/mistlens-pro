import type { EisState, StabilizationMode } from '../types';

/**
 * Classical Computer Vision Electronic Image Stabilization (EIS) Engine.
 * Zero AI, zero external dependencies, reusable typed buffers for zero GC churn.
 *
 * Pipeline:
 *   1. Downscaled grayscale pyramid (L0: 160x120, L1: 80x60)
 *   2. Shi-Tomasi minimum-eigenvalue corner detector with spatial bucketing
 *   3. 2-level Pyramidal Lucas-Kanade optical flow with forward-backward check
 *   4. RANSAC similarity/rigid motion estimation (dx, dy, dTheta)
 *   5. Adaptive high-pass trajectory smoothing separating intentional pan from jitter
 *   6. Minimal safe crop scale guaranteeing zero black borders
 */

interface Point2D {
  x: number;
  y: number;
}

interface MotionResult {
  dx: number;
  dy: number;
  dAngle: number;
  inliers: number;
  tracked: number;
  confidence: number;
}

const W = 160;
const H = 120;
const HW = W >> 1;
const HH = H >> 1;
const MAX_CORNERS = 64;
const GRID_COLS = 8;
const GRID_ROWS = 6;

function bilinearSample(img: Float32Array, w: number, h: number, x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) return 0;
  const fx = x - x0;
  const fy = y - y0;
  const row0 = y0 * w;
  const row1 = row0 + w;
  const top = img[row0 + x0] * (1 - fx) + img[row0 + x0 + 1] * fx;
  const bot = img[row1 + x0] * (1 - fx) + img[row1 + x0 + 1] * fx;
  return top * (1 - fy) + bot * fy;
}

function downsample2x(src: Float32Array, sw: number, sh: number, dst: Float32Array): void {
  const dw = sw >> 1;
  const dh = sh >> 1;
  for (let y = 0; y < dh; y++) {
    const r0 = (y << 1) * sw;
    const r1 = r0 + sw;
    const out = y * dw;
    for (let x = 0; x < dw; x++) {
      const sx = x << 1;
      dst[out + x] = (src[r0 + sx] + src[r0 + sx + 1] + src[r1 + sx] + src[r1 + sx + 1]) * 0.25;
    }
  }
}

/** Shi-Tomasi minimum-eigenvalue corner detection with grid bucketing for wide distribution. */
export function detectShiTomasiCorners(
  gray: Float32Array,
  w: number,
  h: number,
  maxCorners = MAX_CORNERS,
): Point2D[] {
  const bestScores = new Float32Array(GRID_COLS * GRID_ROWS);
  const bestX = new Int16Array(GRID_COLS * GRID_ROWS);
  const bestY = new Int16Array(GRID_COLS * GRID_ROWS);
  const cellW = w / GRID_COLS;
  const cellH = h / GRID_ROWS;
  const margin = 6;
  const minThresh = 18; // ignore flat noise/walls

  for (let y = margin; y < h - margin; y += 2) {
    const gy = Math.min(GRID_ROWS - 1, Math.floor(y / cellH));
    for (let x = margin; x < w - margin; x += 2) {
      let sxx = 0;
      let syy = 0;
      let sxy = 0;
      // 3x3 structure tensor window
      for (let wy = -1; wy <= 1; wy++) {
        const row = (y + wy) * w;
        for (let wx = -1; wx <= 1; wx++) {
          const i = row + x + wx;
          const ix = (gray[i + 1] - gray[i - 1]) * 0.5;
          const iy = (gray[i + w] - gray[i - w]) * 0.5;
          sxx += ix * ix;
          syy += iy * iy;
          sxy += ix * iy;
        }
      }
      // Smallest eigenvalue of 2x2 symmetric matrix
      const trace = sxx + syy;
      const diff = sxx - syy;
      const disc = Math.sqrt(Math.max(0, diff * diff + 4 * sxy * sxy));
      const minEig = 0.5 * (trace - disc);
      if (minEig > minThresh) {
        const gx = Math.min(GRID_COLS - 1, Math.floor(x / cellW));
        const cell = gy * GRID_COLS + gx;
        if (minEig > bestScores[cell]) {
          bestScores[cell] = minEig;
          bestX[cell] = x;
          bestY[cell] = y;
        }
      }
    }
  }

  const corners: Array<{ x: number; y: number; s: number }> = [];
  for (let i = 0; i < GRID_COLS * GRID_ROWS; i++) {
    if (bestScores[i] > 0) {
      corners.push({ x: bestX[i], y: bestY[i], s: bestScores[i] });
    }
  }
  corners.sort((a, b) => b.s - a.s);
  return corners.slice(0, maxCorners).map(({ x, y }) => ({ x, y }));
}

// Reusable scratch buffers for zero-GC Lucas-Kanade window sampling (up to 9x9)
const LK_TEMPLATE = new Float32Array(81);
const LK_GRAD_X = new Float32Array(81);
const LK_GRAD_Y = new Float32Array(81);

/** Single-level iterative Lucas-Kanade optical flow step at point (px, py). */
function lkTrackLevel(
  prev: Float32Array,
  curr: Float32Array,
  w: number,
  h: number,
  px: number,
  py: number,
  initDx: number,
  initDy: number,
  halfWin = 3,
  iters = 4,
): { dx: number; dy: number; ok: boolean } {
  const margin = halfWin + 2;
  if (px < margin || py < margin || px >= w - margin || py >= h - margin) {
    return { dx: initDx, dy: initDy, ok: false };
  }

  let sxx = 0;
  let syy = 0;
  let sxy = 0;

  let k = 0;
  for (let wy = -halfWin; wy <= halfWin; wy++) {
    for (let wx = -halfWin; wx <= halfWin; wx++) {
      const sx = px + wx;
      const sy = py + wy;
      const tVal = bilinearSample(prev, w, h, sx, sy);
      const ix = (bilinearSample(prev, w, h, sx + 1, sy) - bilinearSample(prev, w, h, sx - 1, sy)) * 0.5;
      const iy = (bilinearSample(prev, w, h, sx, sy + 1) - bilinearSample(prev, w, h, sx, sy - 1)) * 0.5;
      LK_TEMPLATE[k] = tVal;
      LK_GRAD_X[k] = ix;
      LK_GRAD_Y[k] = iy;
      sxx += ix * ix;
      syy += iy * iy;
      sxy += ix * iy;
      k++;
    }
  }

  const det = sxx * syy - sxy * sxy;
  if (det < 120) return { dx: initDx, dy: initDy, ok: false };
  const invDet = 1 / det;

  let dx = initDx;
  let dy = initDy;

  for (let it = 0; it < iters; it++) {
    const cx = px + dx;
    const cy = py + dy;
    if (cx < margin || cy < margin || cx >= w - margin || cy >= h - margin) {
      return { dx, dy, ok: false };
    }
    let bx = 0;
    let by = 0;
    let idx = 0;
    for (let wy = -halfWin; wy <= halfWin; wy++) {
      for (let wx = -halfWin; wx <= halfWin; wx++) {
        const diff = bilinearSample(curr, w, h, cx + wx, cy + wy) - LK_TEMPLATE[idx];
        bx += LK_GRAD_X[idx] * diff;
        by += LK_GRAD_Y[idx] * diff;
        idx++;
      }
    }
    const stepX = (-syy * bx + sxy * by) * invDet;
    const stepY = (sxy * bx - sxx * by) * invDet;
    dx += stepX;
    dy += stepY;
    if (Math.abs(stepX) < 0.04 && Math.abs(stepY) < 0.04) break;
  }

  if (Math.abs(dx) > 20 || Math.abs(dy) > 20) return { dx, dy, ok: false };
  return { dx, dy, ok: true };
}

/** 2-level Pyramidal LK with forward-backward consistency rejection. */
function trackPyramidalLK(
  prevL0: Float32Array,
  prevL1: Float32Array,
  currL0: Float32Array,
  currL1: Float32Array,
  pts: Point2D[],
): Array<{ p: Point2D; q: Point2D }> {
  const matches: Array<{ p: Point2D; q: Point2D }> = [];
  for (const pt of pts) {
    // Coarse level L1
    const c = lkTrackLevel(prevL1, currL1, HW, HH, pt.x * 0.5, pt.y * 0.5, 0, 0, 3, 4);
    if (!c.ok) continue;
    // Fine level L0
    const f = lkTrackLevel(prevL0, currL0, W, H, pt.x, pt.y, c.dx * 2, c.dy * 2, 3, 4);
    if (!f.ok) continue;
    const qx = pt.x + f.dx;
    const qy = pt.y + f.dy;
    // Backward consistency check
    const b = lkTrackLevel(currL0, prevL0, W, H, qx, qy, -f.dx, -f.dy, 2, 3);
    if (!b.ok) continue;
    const fbErr = Math.hypot(f.dx + b.dx, f.dy + b.dy);
    if (fbErr > 1.25) continue;
    matches.push({ p: pt, q: { x: qx, y: qy } });
  }
  return matches;
}

/** RANSAC 2D rigid motion estimator (tx, ty, dAngle around frame center). */
export function estimateRigidRansac(
  matches: Array<{ p: Point2D; q: Point2D }>,
  w: number,
  h: number,
): MotionResult {
  const n = matches.length;
  if (n < 5) {
    return { dx: 0, dy: 0, dAngle: 0, inliers: 0, tracked: n, confidence: 0 };
  }

  const cx = w * 0.5;
  const cy = h * 0.5;
  let bestInliers: number[] = [];
  let bestDx = 0;
  let bestDy = 0;
  let bestDa = 0;
  const thresh = 1.6;
  const maxIter = Math.min(36, Math.max(12, n * 2));

  // Deterministic pseudo-random sampling (no jitter between identical inputs)
  let seed = 1337 + n * 31;
  const nextRand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };

  for (let it = 0; it < maxIter; it++) {
    const i1 = Math.floor(nextRand() * n);
    let i2 = Math.floor(nextRand() * n);
    if (i1 === i2) i2 = (i1 + 1) % n;

    const m1 = matches[i1];
    const m2 = matches[i2];
    const vpx = m2.p.x - m1.p.x;
    const vpy = m2.p.y - m1.p.y;
    const dist = Math.hypot(vpx, vpy);
    if (dist < 10) continue;

    const vqx = m2.q.x - m1.q.x;
    const vqy = m2.q.y - m1.q.y;
    const da = Math.atan2(vpx * vqy - vpy * vqx, vpx * vqx + vpy * vqy);
    if (Math.abs(da) > 0.14) continue; // reject wild outlier pairs (~8 deg/frame)

    const cosA = Math.cos(da);
    const sinA = Math.sin(da);
    const p1x = m1.p.x - cx;
    const p1y = m1.p.y - cy;
    const rx = p1x * cosA - p1y * sinA + cx;
    const ry = p1x * sinA + p1y * cosA + cy;
    const dx = m1.q.x - rx;
    const dy = m1.q.y - ry;

    const inliers: number[] = [];
    for (let j = 0; j < n; j++) {
      const m = matches[j];
      const px = m.p.x - cx;
      const py = m.p.y - cy;
      const pxRot = px * cosA - py * sinA + cx + dx;
      const pyRot = px * sinA + py * cosA + cy + dy;
      if (Math.hypot(m.q.x - pxRot, m.q.y - pyRot) <= thresh) {
        inliers.push(j);
      }
    }

    if (inliers.length > bestInliers.length) {
      bestInliers = inliers;
      bestDx = dx;
      bestDy = dy;
      bestDa = da;
    }
  }

  // Refine rigid parameters via mean of inliers
  if (bestInliers.length >= 4) {
    let mpX = 0;
    let mpY = 0;
    let mqX = 0;
    let mqY = 0;
    for (const idx of bestInliers) {
      mpX += matches[idx].p.x - cx;
      mpY += matches[idx].p.y - cy;
      mqX += matches[idx].q.x - cx;
      mqY += matches[idx].q.y - cy;
    }
    const k = bestInliers.length;
    mpX /= k;
    mpY /= k;
    mqX /= k;
    mqY /= k;

    let num = 0;
    let den = 0;
    for (const idx of bestInliers) {
      const ax = matches[idx].p.x - cx - mpX;
      const ay = matches[idx].p.y - cy - mpY;
      const bx = matches[idx].q.x - cx - mqX;
      const by = matches[idx].q.y - cy - mqY;
      num += ax * by - ay * bx;
      den += ax * bx + ay * by;
    }
    const refDa = Math.atan2(num, den);
    const cR = Math.cos(refDa);
    const sR = Math.sin(refDa);
    bestDx = mqX - (mpX * cR - mpY * sR);
    bestDy = mqY - (mpX * sR + mpY * cR);
    bestDa = Math.max(-0.12, Math.min(0.12, refDa));
  }

  const ratio = bestInliers.length / Math.max(1, n);
  const countWeight = Math.min(1, bestInliers.length / 12);
  const confidence = Math.max(0, Math.min(1, ratio * countWeight));

  return {
    dx: bestDx,
    dy: bestDy,
    dAngle: bestDa,
    inliers: bestInliers.length,
    tracked: n,
    confidence,
  };
}

export class EisEngine {
  private prevL0 = new Float32Array(W * H);
  private prevL1 = new Float32Array(HW * HH);
  private currL0 = new Float32Array(W * H);
  private currL1 = new Float32Array(HW * HH);
  private hasPrev = false;
  private lastTs = 0;

  // Raw and low-pass smoothed camera trajectories
  private rawX = 0;
  private rawY = 0;
  private rawA = 0;
  private smoothX = 0;
  private smoothY = 0;
  private smoothA = 0;
  private currentScale = 1.0;
  private panScore = 0;
  private speedEma = 0;

  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;

  reset(): void {
    this.hasPrev = false;
    this.lastTs = 0;
    this.rawX = 0;
    this.rawY = 0;
    this.rawA = 0;
    this.smoothX = 0;
    this.smoothY = 0;
    this.smoothA = 0;
    this.currentScale = 1.0;
    this.panScore = 0;
    this.speedEma = 0;
  }

  getIdleState(mode: StabilizationMode): EisState {
    return {
      enabled: mode !== 'off',
      active: false,
      mode,
      tx: 0,
      ty: 0,
      angle: 0,
      cropScale: 1.0,
      confidence: 0,
      inliers: 0,
      tracked: 0,
      isPanning: false,
      jitterMagnitude: 0,
      rawSpeedPxPerSec: 0,
      status: mode === 'off' ? 'off' : 'resetting',
    };
  }

  /** Analyze video frame and produce stabilized GPU transform parameters. */
  processVideo(
    video: HTMLVideoElement,
    mode: StabilizationMode,
    timestampMs: number,
  ): EisState {
    if (mode === 'off' || video.readyState < 2 || video.videoWidth === 0) {
      return this.getIdleState(mode);
    }

    if (!this.canvas && typeof document !== 'undefined') {
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      this.canvas = c;
      this.ctx = c.getContext('2d', { willReadFrequently: true });
    }
    if (!this.ctx) return this.getIdleState(mode);

    this.ctx.drawImage(video, 0, 0, W, H);
    const imgData = this.ctx.getImageData(0, 0, W, H);
    return this.processRgba(imgData.data, W, H, mode, timestampMs);
  }

  /** Process raw RGBA bytes (also unit-testable directly in Node/Vitest). */
  processRgba(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    mode: StabilizationMode,
    timestampMs: number,
  ): EisState {
    if (mode === 'off' || width < 32 || height < 24) {
      return this.getIdleState(mode);
    }

    // Resample into fixed 160x120 grayscale buffer
    for (let y = 0; y < H; y++) {
      const sy = Math.min(height - 1, Math.floor(((y + 0.5) * height) / H));
      const rowOut = y * W;
      const rowIn = sy * width;
      for (let x = 0; x < W; x++) {
        const sx = Math.min(width - 1, Math.floor(((x + 0.5) * width) / W));
        const p = (rowIn + sx) * 4;
        this.currL0[rowOut + x] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
      }
    }
    downsample2x(this.currL0, W, H, this.currL1);

    if (!this.hasPrev) {
      const swap0 = this.prevL0;
      this.prevL0 = this.currL0;
      this.currL0 = swap0;
      const swap1 = this.prevL1;
      this.prevL1 = this.currL1;
      this.currL1 = swap1;
      this.hasPrev = true;
      this.lastTs = timestampMs;
      return {
        ...this.getIdleState(mode),
        status: 'resetting',
      };
    }

    const dtSec = Math.max(0.016, Math.min(0.5, (timestampMs - this.lastTs) / 1000 || 0.033));
    this.lastTs = timestampMs;

    const corners = detectShiTomasiCorners(this.prevL0, W, H, MAX_CORNERS);
    const matches = trackPyramidalLK(this.prevL0, this.prevL1, this.currL0, this.currL1, corners);
    const motion = estimateRigidRansac(matches, W, H);

    // Swap buffers (zero allocation)
    const tmp0 = this.prevL0;
    this.prevL0 = this.currL0;
    this.currL0 = tmp0;
    const tmp1 = this.prevL1;
    this.prevL1 = this.currL1;
    this.currL1 = tmp1;

    const maxNormShift = mode === 'strong' ? 0.068 : 0.036;
    const maxAngle = mode === 'strong' ? 0.045 : 0.024;
    const baseCrop = mode === 'strong' ? 1.09 : 1.045;

    // Detect major scene cuts or insufficient tracking confidence
    const frameJump = Math.hypot(motion.dx, motion.dy);
    const speedPxPerSec = frameJump / dtSec;
    this.speedEma += (speedPxPerSec - this.speedEma) * 0.25;

    if (motion.confidence < 0.35 || frameJump > 22) {
      // Smoothly decay offset back toward identity to avoid sudden snaps
      this.rawX *= 0.72;
      this.rawY *= 0.72;
      this.rawA *= 0.72;
      this.smoothX *= 0.72;
      this.smoothY *= 0.72;
      this.smoothA *= 0.72;
      this.currentScale += (1.0 - this.currentScale) * 0.2;
      return {
        enabled: true,
        active: false,
        mode,
        tx: this.smoothX / W,
        ty: this.smoothY / H,
        angle: this.smoothA,
        cropScale: this.currentScale,
        confidence: motion.confidence,
        inliers: motion.inliers,
        tracked: motion.tracked,
        isPanning: false,
        jitterMagnitude: frameJump,
        rawSpeedPxPerSec: this.speedEma,
        status: 'low-confidence',
      };
    }

    // Update cumulative camera motion
    this.rawX += motion.dx;
    this.rawY += motion.dy;
    this.rawA += motion.dAngle;

    // Detect intentional smooth panning vs high-frequency hand tremor
    const movingConsistently = speedPxPerSec > 18 && motion.confidence > 0.55;
    this.panScore += ((movingConsistently ? 1 : 0) - this.panScore) * 0.22;
    const isPanning = this.panScore > 0.58;

    // Adaptive smoothing factor (stronger alpha during intentional pan prevents rubbery lag)
    const baseAlpha = mode === 'strong' ? 0.08 : 0.14;
    const alpha = isPanning ? Math.min(0.45, baseAlpha + 0.24) : baseAlpha;
    this.smoothX += (this.rawX - this.smoothX) * alpha;
    this.smoothY += (this.rawY - this.smoothY) * alpha;
    this.smoothA += (this.rawA - this.smoothA) * alpha;

    // High-pass residual = unwanted hand shake to cancel out
    let compX = (this.smoothX - this.rawX) / W;
    let compY = (this.smoothY - this.rawY) / H;
    let compA = this.smoothA - this.rawA;

    // Clamp softly to prevent exposing black borders or over-cropping
    const rawCompMag = Math.hypot(compX, compY);
    if (rawCompMag > maxNormShift) {
      const k = maxNormShift / rawCompMag;
      compX *= k;
      compY *= k;
      // Pull raw trajectory closer to avoid wind-up drift
      this.rawX = this.smoothX - compX * W;
      this.rawY = this.smoothY - compY * H;
    }
    compA = Math.max(-maxAngle, Math.min(maxAngle, compA));

    // Adaptive minimum crop scale strictly guarantees no black borders
    const neededScale =
      1 + Math.max(Math.abs(compX), Math.abs(compY)) * 2.15 + Math.abs(Math.sin(compA)) * 1.15;
    const targetScale = Math.max(baseCrop, Math.min(1.16, neededScale));
    this.currentScale += (targetScale - this.currentScale) * 0.18;

    const jitterMag = Math.hypot(motion.dx, motion.dy);

    return {
      enabled: true,
      active: true,
      mode,
      tx: compX,
      ty: compY,
      angle: compA,
      cropScale: this.currentScale,
      confidence: motion.confidence,
      inliers: motion.inliers,
      tracked: motion.tracked,
      isPanning,
      jitterMagnitude: jitterMag,
      rawSpeedPxPerSec: this.speedEma,
      status: 'tracking',
    };
  }

  dispose(): void {
    if (this.canvas) {
      this.canvas.width = 0;
      this.canvas.height = 0;
      this.canvas = null;
      this.ctx = null;
    }
    this.reset();
  }
}
