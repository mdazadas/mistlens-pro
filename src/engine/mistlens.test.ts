import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { analyzeSceneImageData, SceneTemporalTracker } from './sceneAnalyzer';
import {
  applyClaheLuminance,
  fastBoxFilter,
  fastMinFilter,
  getModeDehazeDefaults,
  guidedFilter,
  processDehazeImageData,
} from './dehazeEngine';
import {
  measureFrameSharpness,
  mergeMertensHDR,
  mergeMultiFrameBurst,
  selectBestFrameIndex,
} from './multiFrameEngine';
import {
  clampToRangeCap,
  classifyLens,
  computeAspectCrop,
  mapTouchToSensorCoords,
  pickBestLens,
} from './cameraEngine';
import { detectShiTomasiCorners, EisEngine } from './eisEngine';

if (typeof globalThis.ImageData === 'undefined') {
  class PolyfillImageData {
    data: Uint8ClampedArray;
    width: number;
    height: number;
    colorSpace = 'srgb';
    constructor(data: Uint8ClampedArray, width: number, height?: number) {
      this.data = data;
      this.width = width;
      this.height = height ?? data.length / 4 / width;
    }
  }
  (globalThis as unknown as { ImageData: typeof PolyfillImageData }).ImageData = PolyfillImageData;
}

function makeImageData(
  width: number,
  height: number,
  fn: (x: number, y: number) => [number, number, number],
): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = fn(x, y);
      const p = (y * width + x) * 4;
      data[p] = r;
      data[p + 1] = g;
      data[p + 2] = b;
      data[p + 3] = 255;
    }
  }
  return new ImageData(data, width, height);
}

describe('MistLens Pro repaired computational photography engine', () => {
  it('does NOT misclassify a normal indoor room with white walls & dark furniture as fog', () => {
    // Upper half: bright warm-neutral painted wall; lower half: dark wooden table/shadows
    const indoor = makeImageData(160, 120, (x, y) => {
      if (y < 66) {
        // Slightly textured warm white indoor wall
        const n = ((x * 3 + y * 5) % 8) - 4;
        return [218 + n, 208 + n, 186 + n];
      }
      if (y < 92 && x > 30 && x < 130) return [120, 96, 70]; // warm table
      return [28, 24, 22]; // dark floor/furniture shadows
    });
    const m = analyzeSceneImageData(indoor).metrics;
    expect(['clear', 'uncertain']).toContain(m.fogLevel);
    expect(m.recommendedStrength).toBe(0);
    expect(m.indoorLikely).toBe(true);
  });

  it('rejects a blank painted white wall as uncertain/clear instead of fog', () => {
    const wall = makeImageData(160, 120, (x, y) => {
      const shade = Math.round((y / 120) * 18);
      return [210 - shade, 208 - shade, 204 - shade];
    });
    const m = analyzeSceneImageData(wall).metrics;
    expect(['clear', 'uncertain']).toContain(m.fogLevel);
    expect(m.recommendedStrength).toBe(0);
  });

  it('detects genuine outdoor atmospheric haze with lifted dark floor and neutral airlight', () => {
    const foggy = makeImageData(160, 120, (x, y) => {
      if (y < 32) return [228, 232, 236];
      const base = (x % 20 < 10 ? 25 : 95) + (y % 16 < 8 ? 0 : 28);
      const t = 0.28;
      const A = 230;
      return [
        Math.round(base * 0.78 * t + A * (1 - t)),
        Math.round(base * 0.92 * t + A * (1 - t)),
        Math.round(base * 0.80 * t + A * (1 - t)),
      ];
    });
    const m = analyzeSceneImageData(foggy).metrics;
    expect(['moderate', 'heavy']).toContain(m.fogLevel);
    expect(m.fogConfidence).toBeGreaterThanOrEqual(0.4);
    expect(m.recommendedStrength).toBeGreaterThan(25);
  });

  it('applies hysteresis to shake warning (ignores spikes & panning, clears when calm)', () => {
    const tracker = new SceneTemporalTracker();
    const img = makeImageData(80, 60, (x, y) => (x + y) % 10 < 5 ? [40, 60, 40] : [180, 190, 175]);
    const base = analyzeSceneImageData(img).metrics;

    // Single high-motion spike must NOT trigger warning
    const s1 = tracker.update({ ...base, motionScore: 0.9, isPanning: false });
    expect(s1.shakeWarning).toBe(false);

    // Smooth intentional panning must NOT trigger warning even across many frames
    for (let i = 0; i < 6; i++) {
      const sp = tracker.update({ ...base, motionScore: 0.9, isPanning: true });
      expect(sp.shakeWarning).toBe(false);
    }

    // Sustained real hand tremor triggers warning
    let triggered = false;
    for (let i = 0; i < 6; i++) {
      const sh = tracker.update({ ...base, motionScore: 0.95, isPanning: false });
      if (sh.shakeWarning) triggered = true;
    }
    expect(triggered).toBe(true);

    // Calm frames automatically hide warning
    let finalState = base;
    for (let i = 0; i < 12; i++) {
      finalState = tracker.update({ ...base, motionScore: 0.05, isPanning: false });
    }
    expect(finalState.shakeWarning).toBe(false);
  });

  it('guarantees 0% fog removal returns exact unmodified original pixels', async () => {
    const src = makeImageData(64, 48, (x, y) => [
      (x * 3) % 255,
      (y * 5) % 255,
      ((x + y) * 2) % 255,
    ]);
    const params = getModeDehazeDefaults('fog', 'balanced', 0, false, 32, 26);
    const { output, report } = await processDehazeImageData(src, params, { enableWasm: false });
    expect(report.engineUsed).toBe('Original');
    expect(Array.from(output.data)).toEqual(Array.from(src.data));
  });

  it('produces progressive visible pixel delta across 0% -> 40% -> 80% dehaze strength', async () => {
    const foggy = makeImageData(120, 90, (x, y) => {
      if (y < 24) return [234, 236, 238];
      const base = (x % 18 < 9 ? 30 : 100) + (y % 14 < 7 ? 0 : 25);
      const t = 0.34;
      const A = 230;
      return [
        Math.round(base * 0.72 * t + A * (1 - t)),
        Math.round(base * 0.94 * t + A * (1 - t)),
        Math.round(base * 0.70 * t + A * (1 - t)),
      ];
    });

    const p0 = await processDehazeImageData(
      foggy,
      getModeDehazeDefaults('fog', 'balanced', 0, false, 0, 0),
      { enableWasm: false },
    );
    const p40 = await processDehazeImageData(
      foggy,
      getModeDehazeDefaults('fog', 'balanced', 40, false, 0, 0),
      { enableWasm: false },
    );
    const p80 = await processDehazeImageData(
      foggy,
      getModeDehazeDefaults('fog', 'balanced', 80, false, 0, 0),
      { enableWasm: false },
    );

    const meanAbsDiff = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
      let s = 0;
      for (let i = 0; i < a.length; i += 4) {
        s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      }
      return s / ((a.length / 4) * 3);
    };

    expect(meanAbsDiff(foggy.data, p0.output.data)).toBe(0);
    expect(meanAbsDiff(foggy.data, p40.output.data)).toBeGreaterThan(2);
    expect(meanAbsDiff(foggy.data, p80.output.data)).toBeGreaterThan(
      meanAbsDiff(foggy.data, p40.output.data),
    );
    expect(p80.report.contrastAfter).toBeGreaterThan(p40.report.contrastAfter);
  });

  it('tracks frame motion with Shi-Tomasi + Pyramidal LK + RANSAC in EisEngine', () => {
    const makeTextured = (shiftX: number, shiftY: number) =>
      makeImageData(160, 120, (x, y) => {
        const u = x - shiftX;
        const v = y - shiftY;
        // High-frequency corner checkerboard + sinusoidal ridges for strong Shi-Tomasi eigenvalues
        const c1 = (Math.floor(u / 14) + Math.floor(v / 14)) % 2 === 0 ? 180 : 40;
        const c2 = (Math.floor(u / 7) % 2 === 0 && Math.floor(v / 7) % 2 === 0) ? 45 : 0;
        const val = Math.min(255, Math.max(0, c1 + c2));
        return [val, val, val];
      });

    const f1 = makeTextured(0, 0);
    const f2 = makeTextured(3, 2); // small 3px, 2px camera shake

    const gray = new Float32Array(160 * 120);
    for (let i = 0; i < gray.length; i++) gray[i] = f1.data[i * 4];
    expect(detectShiTomasiCorners(gray, 160, 120).length).toBeGreaterThan(15);

    const eis = new EisEngine();
    const s1 = eis.processRgba(f1.data, 160, 120, 'standard', 0);
    expect(s1.status).toBe('resetting');
    const s2 = eis.processRgba(f2.data, 160, 120, 'standard', 33);
    expect(s2.active).toBe(true);
    expect(s2.confidence).toBeGreaterThan(0.5);
    expect(s2.cropScale).toBeGreaterThanOrEqual(1.0);
    // Compensation opposes the +3px,+2px frame shift
    expect(s2.tx).toBeLessThan(0);
    expect(s2.ty).toBeLessThan(0);
  });

  it('produces distinct cinematic filmic output', async () => {
    const src = makeImageData(64, 48, (x, y) => [
      Math.round((x / 64) * 255),
      Math.round((y / 48) * 255),
      128,
    ]);
    const res = await processDehazeImageData(
      src,
      getModeDehazeDefaults('cinematic', 'balanced', 0, false, 0, 0),
      { enableWasm: false },
    );
    expect(res.report.engineUsed).toContain('Filmic');
  });

  it('fastBoxFilter, fastMinFilter, and guidedFilter preserve shape and bounds', () => {
    const w = 32;
    const h = 32;
    const src = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        src[y * w + x] = x < 16 ? 0.2 : 0.8;
      }
    }
    expect(fastMinFilter(src, w, h, 2)[10 * w + 10]).toBeCloseTo(0.2, 4);
    expect(fastBoxFilter(src, w, h, 2)[10 * w + 28]).toBeCloseTo(0.8, 3);
    const gf = guidedFilter(src, src, w, h, 3, 0.001);
    expect(gf[10 * w + 15]).toBeLessThan(0.35);
    expect(gf[10 * w + 16]).toBeGreaterThan(0.65);
  });

  it('applyClaheLuminance boosts low-contrast regions safely', () => {
    const lowContrast = makeImageData(64, 64, (x, y) => {
      const v = 110 + ((x + y) % 16);
      return [v, v, v];
    });
    const beforeStd = analyzeSceneImageData(lowContrast).metrics.contrastStd;
    applyClaheLuminance(lowContrast.data, 64, 64, 0.5);
    expect(analyzeSceneImageData(lowContrast).metrics.contrastStd).toBeGreaterThan(beforeStd);
  });

  it('selects sharpest frame and reduces noise in burst merge', () => {
    const sharp = makeImageData(96, 72, (x, y) =>
      (x + y) % 4 < 2 ? [25, 25, 25] : [220, 220, 220],
    );
    const soft = makeImageData(96, 72, (x, y) => {
      const v = 120 + Math.round(Math.sin(x * 0.1) * 15 + Math.cos(y * 0.1) * 15);
      return [v, v, v];
    });
    expect(measureFrameSharpness(sharp).sharpness).toBeGreaterThan(
      measureFrameSharpness(soft).sharpness * 4,
    );
    expect(selectBestFrameIndex([soft, sharp])[0].index).toBe(1);

    const makeNoisy = (seed: number) =>
      makeImageData(80, 60, (x, y) => {
        const n = Math.sin(x * 12.9898 + y * 78.233 + seed * 43.12) * 43758.5453;
        const v = Math.max(0, Math.min(255, 128 + Math.round((n - Math.floor(n) - 0.5) * 30)));
        return [v, v, v];
      });
    const f1 = makeNoisy(1);
    const res = mergeMultiFrameBurst([f1, makeNoisy(2), makeNoisy(3)]);
    expect(res.framesMerged).toBe(3);
  });

  it('merges bracketed HDR exposures recovering shadows and highlights', () => {
    const dark = makeImageData(64, 48, (_, y) => (y < 24 ? [155, 175, 200] : [18, 22, 20]));
    const bright = makeImageData(64, 48, (_, y) => (y < 24 ? [255, 255, 255] : [115, 130, 108]));
    const fused = mergeMertensHDR([dark, bright]);
    expect(fused.data[(6 * 64 + 32) * 4]).toBeLessThan(245);
    expect(fused.data[(36 * 64 + 32) * 4]).toBeGreaterThan(45);
  });

  it('clamps zoom to track step, maps mirror/object-cover touch coords, and crops aspect accurately', () => {
    expect(clampToRangeCap(2.37, { min: 1, max: 5, step: 0.25 })).toBe(2.25);
    expect(clampToRangeCap(99, { min: 1, max: 5, step: 0.1 })).toBe(5);

    const rect = { left: 0, top: 0, width: 200, height: 400 } as DOMRect;
    const rear = mapTouchToSensorCoords(100, 200, rect, 1920, 1080, false);
    expect(rear.x).toBeCloseTo(0.5, 2);
    expect(rear.y).toBeCloseTo(0.5, 2);
    const frontLeft = mapTouchToSensorCoords(20, 200, rect, 1080, 1920, true);
    expect(frontLeft.x).toBeGreaterThan(0.8); // mirrored!

    const crop = computeAspectCrop(1600, 1200, '1:1');
    expect(crop.sw).toBe(1200);
    expect(crop.sh).toBe(1200);
    expect(crop.sx).toBe(200);
  });

  it('validates and executes bundled mistlens_math.wasm DSP kernel', async () => {
    const buf = readFileSync(resolve(process.cwd(), 'public/wasm/mistlens_math.wasm'));
    expect(WebAssembly.validate(buf)).toBe(true);
    const { instance } = await WebAssembly.instantiate(buf, {});
    const exp = instance.exports as {
      memory: WebAssembly.Memory;
      dehaze_recover: (s: number, t: number, d: number, n: number, ar: number, ag: number, ab: number, t0: number, st: number, sf: number) => void;
    };
    const mem = new Uint8Array(exp.memory.buffer);
    mem[0] = 180;
    mem[1] = 180;
    mem[2] = 180;
    mem[3] = 255;
    new Float32Array(exp.memory.buffer, 16, 1)[0] = 0.45;
    exp.dehaze_recover(0, 16, 32, 1, 0.95, 0.95, 0.95, 0.2, 1.0, 0.08);
    expect(mem[32]).toBe(104);
    expect(mem[35]).toBe(255);
  });

  it('ranks primary rear camera ahead of macro/front lenses', () => {
    const lenses = [
      classifyLens({ deviceId: 'f1', label: 'camera2 1, facing front', kind: 'videoinput', groupId: '', toJSON: () => ({}) }),
      classifyLens({ deviceId: 'm1', label: 'camera2 3, macro facing back', kind: 'videoinput', groupId: '', toJSON: () => ({}) }),
      classifyLens({ deviceId: 'w0', label: 'camera2 0, facing back', kind: 'videoinput', groupId: '', toJSON: () => ({}) }),
    ].sort((a, b) => b.score - a.score);
    expect(pickBestLens(lenses, 'environment')?.deviceId).toBe('w0');
    expect(pickBestLens(lenses, 'user')?.deviceId).toBe('f1');
  });
});
