/// <reference lib="webworker" />

import { processDehazeImageData } from '../engine/dehazeEngine';
import { mergeMertensHDR, mergeMultiFrameBurst } from '../engine/multiFrameEngine';
import type { DehazeParams, ProcessingReport } from '../types';

export interface WorkerRequest {
  id: string;
  blobs: Blob[];
  isBracketedHdr: boolean;
  params: DehazeParams;
  exportMime: string;
  exportQuality: number;
  enableWebGpu: boolean;
}

export interface WorkerResponse {
  id: string;
  ok: boolean;
  enhancedBlob?: Blob;
  thumbBlob?: Blob;
  width?: number;
  height?: number;
  report?: ProcessingReport;
  error?: string;
}

async function decodeBlobToImageData(blob: Blob): Promise<ImageData> {
  const bmp = await createImageBitmap(blob);
  const w = bmp.width;
  const h = bmp.height;
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    bmp.close();
    throw new Error('Worker OffscreenCanvas 2D context unavailable.');
  }
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const data = ctx.getImageData(0, 0, w, h);
  // Release canvas memory promptly
  canvas.width = 0;
  canvas.height = 0;
  return data;
}

async function encodeImageData(
  img: ImageData,
  mimeType: string,
  quality: number,
): Promise<Blob> {
  const canvas = new OffscreenCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not create OffscreenCanvas for encoding.');
  ctx.putImageData(img, 0, 0);
  const blob = await canvas.convertToBlob({
    type: mimeType,
    quality: Math.max(0.5, Math.min(1, quality)),
  });
  canvas.width = 0;
  canvas.height = 0;
  return blob;
}

async function createThumb(img: ImageData, maxSize = 320): Promise<Blob> {
  const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
  const tw = Math.max(1, Math.round(img.width * scale));
  const th = Math.max(1, Math.round(img.height * scale));
  const srcCanvas = new OffscreenCanvas(img.width, img.height);
  const sctx = srcCanvas.getContext('2d');
  if (!sctx) throw new Error('Thumb src context failed.');
  sctx.putImageData(img, 0, 0);

  const dstCanvas = new OffscreenCanvas(tw, th);
  const dctx = dstCanvas.getContext('2d');
  if (!dctx) throw new Error('Thumb dst context failed.');
  dctx.drawImage(srcCanvas, 0, 0, tw, th);
  srcCanvas.width = 0;
  srcCanvas.height = 0;
  const blob = await dstCanvas.convertToBlob({ type: 'image/jpeg', quality: 0.78 });
  dstCanvas.width = 0;
  dstCanvas.height = 0;
  return blob;
}

let queue: Promise<void> = Promise.resolve();

self.addEventListener('message', (evt: MessageEvent<WorkerRequest>) => {
  const req = evt.data;
  queue = queue
    .then(async () => {
      const t0 = performance.now();
      const decoded: ImageData[] = [];
      for (const b of req.blobs) {
        decoded.push(await decodeBlobToImageData(b));
      }

      let working: ImageData;
      let framesCaptured = decoded.length;
      let framesMerged = 1;
      let hdrLabel: ProcessingReport['hdrLabel'] = 'Off';

      if (req.isBracketedHdr && decoded.length >= 2) {
        working = mergeMertensHDR(decoded);
        framesMerged = decoded.length;
        hdrLabel = 'Bracketed HDR';
      } else if (decoded.length >= 2) {
        const res = mergeMultiFrameBurst(decoded);
        working = res.merged;
        framesCaptured = res.framesCaptured;
        framesMerged = res.framesMerged;
      } else {
        working = decoded[0];
      }

      const { output, report } = await processDehazeImageData(
        working,
        {
          ...req.params,
          hdrMode: hdrLabel === 'Bracketed HDR' ? 'bracketed' : req.params.hdrMode,
        },
        { enableWebGpu: req.enableWebGpu, enableWasm: true },
      );

      report.framesCaptured = framesCaptured;
      report.framesMerged = framesMerged;
      report.hdrLabel =
        hdrLabel === 'Bracketed HDR' ? 'Bracketed HDR' : report.hdrLabel;
      report.processingMs = Math.round(performance.now() - t0);

      const enhancedBlob = await encodeImageData(output, req.exportMime, req.exportQuality);
      const thumbBlob = await createThumb(output, 320);

      const msg: WorkerResponse = {
        id: req.id,
        ok: true,
        enhancedBlob,
        thumbBlob,
        width: output.width,
        height: output.height,
        report,
      };
      self.postMessage(msg);
    })
    .catch((err) => {
      const msg: WorkerResponse = {
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : 'Background processing failed.',
      };
      self.postMessage(msg);
    });
});
