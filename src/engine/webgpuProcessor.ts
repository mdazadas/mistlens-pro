/**
 * Optional WebGPU compute shader accelerator for large image atmospheric recovery.
 * Follows safe progressive-enhancement lifecycle:
 * - Returns null / false whenever WebGPU is unavailable or adapter/device creation fails.
 * - Uses validation & out-of-memory error scopes before submitting or trusting readback.
 * - Handles device.lost cleanly and never throws into callers.
 */

const WORKGROUP_SIZE = 64;

const WGSL_DEHAZE = /* wgsl */ `
struct Params {
  count: u32,
  ar: f32,
  ag: f32,
  ab: f32,
  t0: f32,
  strength: f32,
  shadowFloor: f32,
  _pad: f32,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> srcPixels: array<u32>;
@group(0) @binding(2) var<storage, read> transMap: array<f32>;
@group(0) @binding(3) var<storage, read_write> dstPixels: array<u32>;

fn recover_channel(c: f32, a: f32, tInv: f32, strength: f32, shadowFloor: f32) -> u32 {
  let rec = clamp((c - a) * tInv + a, c * shadowFloor, 1.0);
  let blended = clamp(c + (rec - c) * strength, 0.0, 1.0);
  return u32(blended * 255.0 + 0.5);
}

@compute @workgroup_size(${WORKGROUP_SIZE})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = id.x + id.y * groups.x * ${WORKGROUP_SIZE}u;
  if (i >= params.count) { return; }

  let px = srcPixels[i];
  let r = f32(px & 0xFFu) / 255.0;
  let g = f32((px >> 8u) & 0xFFu) / 255.0;
  let b = f32((px >> 16u) & 0xFFu) / 255.0;
  let a = (px >> 24u) & 0xFFu;

  let t = max(transMap[i], params.t0);
  let tInv = 1.0 / t;

  let rr = recover_channel(r, params.ar, tInv, params.strength, params.shadowFloor);
  let rg = recover_channel(g, params.ag, tInv, params.strength, params.shadowFloor);
  let rb = recover_channel(b, params.ab, tInv, params.strength, params.shadowFloor);

  dstPixels[i] = rr | (rg << 8u) | (rb << 16u) | (a << 24u);
}
`;

// Minimal WebGPU types so TS compiles cleanly across standard DOM lib targets
interface GpuLikeBuffer {
  unmap(): void;
  destroy(): void;
  mapAsync(mode: number): Promise<void>;
  getMappedRange(): ArrayBuffer;
}
interface GpuLikeDevice {
  limits: {
    maxBufferSize: number;
    maxStorageBufferBindingSize: number;
    maxComputeWorkgroupsPerDimension: number;
  };
  queue: {
    writeBuffer(buf: GpuLikeBuffer, offset: number, data: ArrayBufferView): void;
    submit(cmds: unknown[]): void;
  };
  lost: Promise<{ reason: string }>;
  createShaderModule(desc: { code: string }): unknown;
  createComputePipelineAsync(desc: unknown): Promise<{ getBindGroupLayout(i: number): unknown }>;
  createBuffer(desc: { size: number; usage: number }): GpuLikeBuffer;
  createBindGroup(desc: unknown): unknown;
  createCommandEncoder(): {
    beginComputePass(): {
      setPipeline(p: unknown): void;
      setBindGroup(i: number, bg: unknown): void;
      dispatchWorkgroups(x: number, y: number): void;
      end(): void;
    };
    copyBufferToBuffer(src: GpuLikeBuffer, so: number, dst: GpuLikeBuffer, do_: number, sz: number): void;
    finish(): unknown;
  };
  pushErrorScope(filter: string): void;
  popErrorScope(): Promise<unknown>;
  addEventListener(name: string, fn: () => void): void;
  destroy(): void;
}

const USAGE_UNIFORM = 0x40;
const USAGE_STORAGE = 0x80;
const USAGE_COPY_SRC = 0x04;
const USAGE_COPY_DST = 0x08;
const USAGE_MAP_READ = 0x01;
const MAP_MODE_READ = 0x01;

export class WebGpuDehazeAccelerator {
  private device: GpuLikeDevice | null = null;
  private pipeline: { getBindGroupLayout(i: number): unknown } | null = null;
  private disabled = false;
  private initPromise: Promise<boolean> | null = null;

  async init(): Promise<boolean> {
    if (this.disabled) return false;
    if (this.device && this.pipeline) return true;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        const nav = navigator as Navigator & {
          gpu?: { requestAdapter(): Promise<{ requestDevice(opts?: object): Promise<GpuLikeDevice> } | null> };
        };
        if (!nav?.gpu) {
          this.disabled = true;
          return false;
        }
        const adapter = await nav.gpu.requestAdapter();
        if (!adapter) {
          this.disabled = true;
          return false;
        }
        const device = await adapter.requestDevice({});
        device.addEventListener('uncapturederror', () => {
          if (this.device === device) this.fallback();
        });
        device.lost.then((info) => {
          if (info.reason !== 'destroyed' && this.device === device) this.fallback();
        });

        const module = device.createShaderModule({ code: WGSL_DEHAZE });
        const pipeline = await device.createComputePipelineAsync({
          layout: 'auto',
          compute: { module, entryPoint: 'main' },
        });
        this.device = device;
        this.pipeline = pipeline;
        return true;
      } catch {
        this.fallback();
        return false;
      }
    })();

    return this.initPromise;
  }

  private fallback(): void {
    if (this.device) {
      try {
        this.device.destroy();
      } catch {
        // ignore
      }
    }
    this.device = null;
    this.pipeline = null;
    this.disabled = true;
  }

  async recoverDehaze(
    src: Uint8ClampedArray,
    transmission: Float32Array,
    airlight: [number, number, number],
    t0: number,
    strength: number,
    shadowFloor = 0.08,
  ): Promise<Uint8ClampedArray | null> {
    const ok = await this.init();
    if (!ok || !this.device || !this.pipeline) return null;

    const device = this.device;
    const count = transmission.length;
    const byteLen = count * 4;
    const maxBytes = Math.min(device.limits.maxBufferSize, device.limits.maxStorageBufferBindingSize);
    if (byteLen > maxBytes || byteLen === 0) return null;

    let paramsBuf: GpuLikeBuffer | null = null;
    let srcBuf: GpuLikeBuffer | null = null;
    let transBuf: GpuLikeBuffer | null = null;
    let dstBuf: GpuLikeBuffer | null = null;
    let stagingBuf: GpuLikeBuffer | null = null;

    try {
      device.pushErrorScope('out-of-memory');
      device.pushErrorScope('validation');
      paramsBuf = device.createBuffer({ size: 32, usage: USAGE_UNIFORM | USAGE_COPY_DST });
      srcBuf = device.createBuffer({ size: byteLen, usage: USAGE_STORAGE | USAGE_COPY_DST });
      transBuf = device.createBuffer({ size: byteLen, usage: USAGE_STORAGE | USAGE_COPY_DST });
      dstBuf = device.createBuffer({ size: byteLen, usage: USAGE_STORAGE | USAGE_COPY_SRC });
      stagingBuf = device.createBuffer({ size: byteLen, usage: USAGE_MAP_READ | USAGE_COPY_DST });
      const valErr = await device.popErrorScope();
      const oomErr = await device.popErrorScope();
      if (valErr || oomErr) {
        this.fallback();
        return null;
      }

      const paramData = new ArrayBuffer(32);
      new Uint32Array(paramData, 0, 1)[0] = count;
      new Float32Array(paramData, 4, 7).set([
        airlight[0],
        airlight[1],
        airlight[2],
        t0,
        strength,
        shadowFloor,
        0,
      ]);

      device.queue.writeBuffer(paramsBuf, 0, new Uint8Array(paramData));
      device.queue.writeBuffer(srcBuf, 0, new Uint8Array(src.buffer, src.byteOffset, byteLen));
      device.queue.writeBuffer(transBuf, 0, new Uint8Array(transmission.buffer, transmission.byteOffset, byteLen));

      const bindGroup = device.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 1, resource: { buffer: srcBuf } },
          { binding: 2, resource: { buffer: transBuf } },
          { binding: 3, resource: { buffer: dstBuf } },
        ],
      });

      const groups = Math.ceil(count / WORKGROUP_SIZE);
      const gx = Math.min(groups, device.limits.maxComputeWorkgroupsPerDimension);
      const gy = Math.ceil(groups / gx);

      device.pushErrorScope('validation');
      const enc = device.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(gx, gy);
      pass.end();
      enc.copyBufferToBuffer(dstBuf, 0, stagingBuf, 0, byteLen);
      device.queue.submit([enc.finish()]);
      if (await device.popErrorScope()) {
        this.fallback();
        return null;
      }

      await stagingBuf.mapAsync(MAP_MODE_READ);
      const copy = new Uint8ClampedArray(stagingBuf.getMappedRange().slice(0));
      stagingBuf.unmap();
      return copy;
    } catch {
      this.fallback();
      return null;
    } finally {
      paramsBuf?.destroy();
      srcBuf?.destroy();
      transBuf?.destroy();
      dstBuf?.destroy();
      stagingBuf?.destroy();
    }
  }
}

export const webgpuAccelerator = new WebGpuDehazeAccelerator();
