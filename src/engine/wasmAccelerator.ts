/**
 * Lightweight WebAssembly DSP kernel loader (public/wasm/mistlens_math.wasm).
 * Provides accelerated atmospheric scattering recovery and 256-entry LUT tone mapping
 * with automatic linear-memory tiling and seamless JS fallback when Wasm is unavailable.
 */

interface MistLensWasmExports {
  memory: WebAssembly.Memory;
  dehaze_recover: (
    srcPtr: number,
    transPtr: number,
    dstPtr: number,
    pixelCount: number,
    ar: number,
    ag: number,
    ab: number,
    t0: number,
    strength: number,
    shadowFloor: number,
  ) => void;
  apply_lut: (rgbaPtr: number, lutPtr: number, pixelCount: number) => void;
}

const TILE_PIXELS = 65536; // 64K pixels per tile = 256 KB RGBA + 256 KB trans + 256 KB dst

export class WasmAccelerator {
  private exports: MistLensWasmExports | null = null;
  private initPromise: Promise<boolean> | null = null;
  private ready = false;

  isReady(): boolean {
    return this.ready && this.exports !== null;
  }

  async init(wasmUrl = `${import.meta.env.BASE_URL}wasm/mistlens_math.wasm`): Promise<boolean> {
    if (this.ready) return true;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        if (typeof WebAssembly !== 'object') return false;
        const resp = await fetch(wasmUrl);
        if (!resp.ok) return false;
        const bytes = await resp.arrayBuffer();
        if (!WebAssembly.validate(bytes)) return false;
        const { instance } = await WebAssembly.instantiate(bytes, {});
        const exp = instance.exports as unknown as MistLensWasmExports;
        if (typeof exp.dehaze_recover !== 'function' || !exp.memory) return false;

        // Ensure at least 16 pages (1 MiB) for tiled 64K-pixel processing
        const neededPages = 16;
        const currentPages = exp.memory.buffer.byteLength / 65536;
        if (currentPages < neededPages) {
          exp.memory.grow(neededPages - currentPages);
        }
        this.exports = exp;
        this.ready = true;
        return true;
      } catch {
        this.exports = null;
        this.ready = false;
        return false;
      }
    })();

    return this.initPromise;
  }

  /**
   * Tiled atmospheric scattering recovery in WebAssembly:
   *   J(x) = clamp((I(x) - A) / max(t(x), t0) + A, shadowFloor * I(x), 1.0)
   * Falls back cleanly to typed-array JS math if Wasm is not initialized.
   */
  recoverDehaze(
    src: Uint8ClampedArray,
    transmission: Float32Array,
    dst: Uint8ClampedArray,
    airlight: [number, number, number],
    t0: number,
    strength: number,
    shadowFloor = 0.08,
  ): boolean {
    const pixelCount = transmission.length;
    const [ar, ag, ab] = airlight;

    if (this.ready && this.exports) {
      const exp = this.exports;
      const srcPtr = 0;
      const transPtr = TILE_PIXELS * 4; // 262144
      const dstPtr = transPtr + TILE_PIXELS * 4; // 524288

      let offset = 0;
      while (offset < pixelCount) {
        const count = Math.min(TILE_PIXELS, pixelCount - offset);
        const memU8 = new Uint8Array(exp.memory.buffer);
        const memF32 = new Float32Array(exp.memory.buffer, transPtr, count);

        memU8.set(src.subarray(offset * 4, (offset + count) * 4), srcPtr);
        memF32.set(transmission.subarray(offset, offset + count));

        exp.dehaze_recover(srcPtr, transPtr, dstPtr, count, ar, ag, ab, t0, strength, shadowFloor);

        const outSlice = new Uint8Array(exp.memory.buffer, dstPtr, count * 4);
        dst.set(outSlice, offset * 4);
        offset += count;
      }
      return true;
    }

    // Pure JS fallback (identical mathematical formula)
    for (let i = 0; i < pixelCount; i++) {
      const p = i * 4;
      const t = transmission[i] > t0 ? transmission[i] : t0;
      const tInv = 1 / t;

      const r = src[p] / 255;
      const g = src[p + 1] / 255;
      const b = src[p + 2] / 255;

      const rr = Math.min(1, Math.max(r * shadowFloor, (r - ar) * tInv + ar));
      const rg = Math.min(1, Math.max(g * shadowFloor, (g - ag) * tInv + ag));
      const rb = Math.min(1, Math.max(b * shadowFloor, (b - ab) * tInv + ab));

      dst[p] = Math.round(Math.min(1, Math.max(0, r + (rr - r) * strength)) * 255);
      dst[p + 1] = Math.round(Math.min(1, Math.max(0, g + (rg - g) * strength)) * 255);
      dst[p + 2] = Math.round(Math.min(1, Math.max(0, b + (rb - b) * strength)) * 255);
      dst[p + 3] = src[p + 3];
    }
    return false;
  }

  /**
   * Apply a 256-entry luminance/gamma LUT across RGBA bytes in-place via Wasm.
   */
  applyLut(rgba: Uint8ClampedArray, lut: Uint8Array): boolean {
    const pixelCount = rgba.length >> 2;
    if (this.ready && this.exports && lut.length === 256) {
      const exp = this.exports;
      const dataPtr = 0;
      const lutPtr = TILE_PIXELS * 4;
      let offset = 0;
      const memU8 = new Uint8Array(exp.memory.buffer);
      memU8.set(lut, lutPtr);
      while (offset < pixelCount) {
        const count = Math.min(TILE_PIXELS, pixelCount - offset);
        memU8.set(rgba.subarray(offset * 4, (offset + count) * 4), dataPtr);
        exp.apply_lut(dataPtr, lutPtr, count);
        rgba.set(memU8.subarray(dataPtr, dataPtr + count * 4), offset * 4);
        offset += count;
      }
      return true;
    }

    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = lut[rgba[i]];
      rgba[i + 1] = lut[rgba[i + 1]];
      rgba[i + 2] = lut[rgba[i + 2]];
    }
    return false;
  }
}

export const wasmAccelerator = new WasmAccelerator();
