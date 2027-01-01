import { processDehazeImageData } from './dehazeEngine';
import { mergeMertensHDR, mergeMultiFrameBurst } from './multiFrameEngine';
import type { DehazeParams, ProcessingReport } from '../types';
import type { WorkerRequest, WorkerResponse } from '../workers/processingWorker';

export interface ProcessJobInput {
  id: string;
  blobs: Blob[];
  isBracketedHdr: boolean;
  params: DehazeParams;
  exportMime: string;
  exportQuality: number;
  enableWebGpu: boolean;
}

export interface ProcessJobResult {
  id: string;
  enhancedBlob: Blob;
  thumbBlob: Blob;
  width: number;
  height: number;
  report: ProcessingReport;
}

const MAX_PENDING_JOBS = 4;

/**
 * Bounded background image processing queue.
 * Uses a dedicated ES module Web Worker with OffscreenCanvas when supported,
 * and gracefully falls back to main-thread Canvas 2D processing otherwise.
 */
export class ProcessingQueue {
  private worker: Worker | null = null;
  private workerSupported = false;
  private pending = new Map<
    string,
    { resolve: (res: ProcessJobResult) => void; reject: (err: Error) => void }
  >();
  private queueDepth = 0;

  constructor() {
    if (typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined') {
      try {
        this.worker = new Worker(new URL('../workers/processingWorker.ts', import.meta.url), {
          type: 'module',
        });
        this.worker.onmessage = (evt: MessageEvent<WorkerResponse>) => {
          const msg = evt.data;
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          this.pending.delete(msg.id);
          this.queueDepth = Math.max(0, this.queueDepth - 1);
          if (msg.ok && msg.enhancedBlob && msg.thumbBlob && msg.width && msg.height && msg.report) {
            entry.resolve({
              id: msg.id,
              enhancedBlob: msg.enhancedBlob,
              thumbBlob: msg.thumbBlob,
              width: msg.width,
              height: msg.height,
              report: msg.report,
            });
          } else {
            entry.reject(new Error(msg.error || 'Image processing failed.'));
          }
        };
        this.worker.onerror = () => {
          // Disable worker and let subsequent jobs use safe fallback
          this.workerSupported = false;
        };
        this.workerSupported = true;
      } catch {
        this.worker = null;
        this.workerSupported = false;
      }
    }
  }

  getQueueDepth(): number {
    return this.queueDepth;
  }

  canAcceptJob(): boolean {
    return this.queueDepth < MAX_PENDING_JOBS;
  }

  async enqueue(job: ProcessJobInput): Promise<ProcessJobResult> {
    if (this.queueDepth >= MAX_PENDING_JOBS) {
      throw new Error('Processing queue full — wait a moment for current photos to finish.');
    }

    if (this.worker && this.workerSupported) {
      this.queueDepth++;
      return new Promise<ProcessJobResult>((resolve, reject) => {
        this.pending.set(job.id, { resolve, reject });
        const req: WorkerRequest = {
          id: job.id,
          blobs: job.blobs,
          isBracketedHdr: job.isBracketedHdr,
          params: job.params,
          exportMime: job.exportMime,
          exportQuality: job.exportQuality,
          enableWebGpu: job.enableWebGpu,
        };
        try {
          this.worker!.postMessage(req);
        } catch (err) {
          this.pending.delete(job.id);
          this.queueDepth = Math.max(0, this.queueDepth - 1);
          reject(err instanceof Error ? err : new Error('Worker dispatch failed'));
        }
      });
    }

    // Fallback path (browsers without OffscreenCanvas in Workers)
    this.queueDepth++;
    try {
      return await this.runOnMainThread(job);
    } finally {
      this.queueDepth = Math.max(0, this.queueDepth - 1);
    }
  }

  private async runOnMainThread(job: ProcessJobInput): Promise<ProcessJobResult> {
    const t0 = performance.now();
    const decoded: ImageData[] = [];
    for (const b of job.blobs) {
      const bmp = await createImageBitmap(b);
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Canvas 2D unavailable.');
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
      decoded.push(ctx.getImageData(0, 0, c.width, c.height));
      c.width = 0;
      c.height = 0;
    }

    let working = decoded[0];
    let framesMerged = 1;
    let hdrLabel: ProcessingReport['hdrLabel'] = 'Off';
    if (job.isBracketedHdr && decoded.length >= 2) {
      working = mergeMertensHDR(decoded);
      framesMerged = decoded.length;
      hdrLabel = 'Bracketed HDR';
    } else if (decoded.length >= 2) {
      const merged = mergeMultiFrameBurst(decoded);
      working = merged.merged;
      framesMerged = merged.framesMerged;
    }

    const { output, report } = await processDehazeImageData(
      working,
      {
        ...job.params,
        hdrMode: hdrLabel === 'Bracketed HDR' ? 'bracketed' : job.params.hdrMode,
      },
      { enableWebGpu: false, enableWasm: true },
    );
    report.framesCaptured = decoded.length;
    report.framesMerged = framesMerged;
    report.hdrLabel = hdrLabel === 'Bracketed HDR' ? 'Bracketed HDR' : report.hdrLabel;
    report.processingMs = Math.round(performance.now() - t0);

    const outC = document.createElement('canvas');
    outC.width = output.width;
    outC.height = output.height;
    outC.getContext('2d')!.putImageData(output, 0, 0);
    const enhancedBlob = await new Promise<Blob>((resolve, reject) => {
      outC.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Encode failed'))),
        job.exportMime,
        job.exportQuality,
      );
    });

    const scale = Math.min(1, 320 / Math.max(output.width, output.height));
    const tc = document.createElement('canvas');
    tc.width = Math.max(1, Math.round(output.width * scale));
    tc.height = Math.max(1, Math.round(output.height * scale));
    tc.getContext('2d')!.drawImage(outC, 0, 0, tc.width, tc.height);
    const thumbBlob = await new Promise<Blob>((resolve, reject) => {
      tc.toBlob((b) => (b ? resolve(b) : reject(new Error('Thumb failed'))), 'image/jpeg', 0.78);
    });
    outC.width = 0;
    outC.height = 0;
    tc.width = 0;
    tc.height = 0;

    return {
      id: job.id,
      enhancedBlob,
      thumbBlob,
      width: output.width,
      height: output.height,
      report,
    };
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    for (const [, entry] of this.pending) {
      entry.reject(new Error('Processing queue disposed.'));
    }
    this.pending.clear();
    this.queueDepth = 0;
  }
}

export const processingQueue = new ProcessingQueue();
