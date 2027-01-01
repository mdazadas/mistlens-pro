import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { analyzeSceneImageData } from './sceneAnalyzer';
import {
  applyClaheLuminance,
  fastBoxFilter,
  fastMinFilter,
  guidedFilter,
  processDehazeImageData,
} from './dehazeEngine';
import {
  measureFrameSharpness,
  mergeMertensHDR,
  mergeMultiFrameBurst,
  selectBestFrameIndex,
} from './multiFrameEngine';
import { classifyLens, pickBestLens } from './cameraEngine';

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

describe('MistLens Pro computational photography engine', () => {
  it('scores heavy fog scene higher than clear high-contrast scene', () => {
    const clear = makeImageData(120, 90, (x, y) => {
      if (y < 30) return [120, 175, 235]; // sky
      return (x + y) % 12 < 6 ? [22, 65, 28] : [180, 145, 70];
    });
    // Blend clear scene with dense white atmospheric veil (t = 0.28, A = 232)
    const foggy = makeImageData(120, 90, (x, y) => {
      const [r, g, b] =
        y < 30
          ? [210, 220, 232]
          : (x + y) % 12 < 6
            ? [22, 65, 28]
            : [180, 145, 70];
      const t = 0.28;
      const A = 232;
      return [
        Math.round(r * t + A * (1 - t)),
        Math.round(g * t + A * (1 - t)),
        Math.round(b * t + A * (1 - t)),
      ];
    });

    const mClear = analyzeSceneImageData(clear).metrics;
    const mFog = analyzeSceneImageData(foggy).metrics;
    expect(mFog.fogScore).toBeGreaterThan(mClear.fogScore + 0.2);
    expect(mFog.recommendedStrength).toBeGreaterThan(mClear.recommendedStrength);
  });

  it('reduces haze and increases contrast via DCP + Guided Filter dehazing', async () => {
    const foggy = makeImageData(160, 120, (x, y) => {
      if (y < 38) return [236, 238, 240]; // bright overcast sky
      const ridge = (x % 24 < 12 ? 32 : 95) + (y % 20 < 10 ? 0 : 25);
      const t = 0.34;
      const A = 232;
      return [
        Math.round(ridge * 0.72 * t + A * (1 - t)),
        Math.round(ridge * 0.95 * t + A * (1 - t)),
        Math.round(ridge * 0.68 * t + A * (1 - t)),
      ];
    });

    const { output, report } = await processDehazeImageData(
      foggy,
      {
        strength: 75,
        mode: 'fog',
        quality: 'ultra',
        autoWb: true,
        skyProtect: true,
        skinProtect: true,
        claheAmount: 0.35,
        retinexAmount: 0.22,
        gammaAdjust: true,
        sharpenAmount: 0.3,
        denoiseAmount: 0.15,
        clarityAmount: 0.25,
        hdrMode: 'single-drc',
        warmthProtect: false,
      },
      { enableWasm: false, enableWebGpu: false },
    );

    expect(output.width).toBe(160);
    expect(output.height).toBe(120);
    expect(report.contrastAfter).toBeGreaterThan(report.contrastBefore);
    expect(report.fogScoreAfter).toBeLessThan(report.fogScoreBefore);
    // Ensure bright sky stays bright and natural (not darkened/crushed)
    const skyIdx = (10 * 160 + 80) * 4;
    expect(output.data[skyIdx]).toBeGreaterThan(190);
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
    const minF = fastMinFilter(src, w, h, 2);
    expect(minF[10 * w + 10]).toBeCloseTo(0.2, 4);
    expect(minF[10 * w + 24]).toBeCloseTo(0.8, 4);

    const box = fastBoxFilter(src, w, h, 2);
    expect(box[10 * w + 5]).toBeCloseTo(0.2, 3);
    expect(box[10 * w + 28]).toBeCloseTo(0.8, 3);

    const gf = guidedFilter(src, src, w, h, 3, 0.001);
    // Edge remains crisp after guided filtering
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
    const afterStd = analyzeSceneImageData(lowContrast).metrics.contrastStd;
    expect(afterStd).toBeGreaterThan(beforeStd);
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
    const ranked = selectBestFrameIndex([soft, sharp]);
    expect(ranked[0].index).toBe(1);

    // Pseudo-random deterministic noise across 3 identical frames
    const makeNoisy = (seed: number) =>
      makeImageData(80, 60, (x, y) => {
        const n = Math.sin(x * 12.9898 + y * 78.233 + seed * 43.12) * 43758.5453;
        const delta = Math.round((n - Math.floor(n) - 0.5) * 30);
        const v = Math.max(0, Math.min(255, 128 + delta));
        return [v, v, v];
      });
    const f1 = makeNoisy(1);
    const f2 = makeNoisy(2);
    const f3 = makeNoisy(3);
    const res = mergeMultiFrameBurst([f1, f2, f3]);
    expect(res.framesMerged).toBe(3);

    const std = (img: ImageData) => {
      let s = 0;
      let s2 = 0;
      const n = img.width * img.height;
      for (let i = 0; i < n; i++) {
        const v = img.data[i * 4];
        s += v;
        s2 += v * v;
      }
      const m = s / n;
      return Math.sqrt(Math.max(0, s2 / n - m * m));
    };
    expect(std(res.merged)).toBeLessThan(std(f1));
  });

  it('merges bracketed HDR exposures recovering shadows and highlights', () => {
    const dark = makeImageData(64, 48, (_, y) =>
      y < 24 ? [155, 175, 200] : [18, 22, 20],
    );
    const bright = makeImageData(64, 48, (_, y) =>
      y < 24 ? [255, 255, 255] : [115, 130, 108],
    );
    const fused = mergeMertensHDR([dark, bright]);
    const sky = fused.data[(6 * 64 + 32) * 4];
    const ground = fused.data[(36 * 64 + 32) * 4];
    expect(sky).toBeLessThan(245); // retained highlight detail
    expect(ground).toBeGreaterThan(45); // lifted shadow detail
  });

  it('validates and executes bundled mistlens_math.wasm DSP kernel', async () => {
    const wasmPath = resolve(process.cwd(), 'public/wasm/mistlens_math.wasm');
    const buf = readFileSync(wasmPath);
    expect(WebAssembly.validate(buf)).toBe(true);
    const { instance } = await WebAssembly.instantiate(buf, {});
    const exp = instance.exports as {
      memory: WebAssembly.Memory;
      dehaze_recover: (
        s: number,
        t: number,
        d: number,
        n: number,
        ar: number,
        ag: number,
        ab: number,
        t0: number,
        st: number,
        sf: number,
      ) => void;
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
