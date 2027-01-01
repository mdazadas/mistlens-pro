import type { AspectRatioOption, ExportFormat } from '../types';

export function formatToMime(format: ExportFormat, fallback = 'image/jpeg'): string {
  switch (format) {
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    default:
      return fallback;
  }
}

export function mimeToExtension(mime: string): string {
  if (mime.includes('png')) return 'png';
  if (mime.includes('webp')) return 'webp';
  return 'jpg';
}

export async function exportBlobWithOptions(
  sourceBlob: Blob,
  options: {
    format: ExportFormat;
    quality: number; // 0.5..1.0
    aspectRatio: AspectRatioOption;
    stripMetadata?: boolean;
  },
): Promise<{ blob: Blob; width: number; height: number; mimeType: string }> {
  if (options.format === 'original' && options.aspectRatio === 'original' && !options.stripMetadata) {
    const bmp = await createImageBitmap(sourceBlob);
    const width = bmp.width;
    const height = bmp.height;
    bmp.close();
    return {
      blob: sourceBlob,
      width,
      height,
      mimeType: sourceBlob.type || 'image/jpeg',
    };
  }

  const bmp = await createImageBitmap(sourceBlob);
  const sw = bmp.width;
  const sh = bmp.height;

  let sx = 0;
  let sy = 0;
  let cw = sw;
  let ch = sh;

  if (options.aspectRatio !== 'original') {
    const target =
      options.aspectRatio === '1:1'
        ? 1
        : options.aspectRatio === '4:3'
          ? 4 / 3
          : options.aspectRatio === '3:2'
            ? 3 / 2
            : options.aspectRatio === '16:9'
              ? 16 / 9
              : 9 / 16;
    const srcRatio = sw / sh;
    if (srcRatio > target) {
      cw = Math.round(sh * target);
      sx = Math.floor((sw - cw) / 2);
    } else {
      ch = Math.round(sw / target);
      sy = Math.floor((sh - ch) / 2);
    }
  }

  // Drawing to canvas automatically strips EXIF/GPS metadata when stripMetadata is enabled
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bmp.close();
    throw new Error('Could not initialize export canvas.');
  }
  ctx.drawImage(bmp, sx, sy, cw, ch, 0, 0, cw, ch);
  bmp.close();

  const mime = formatToMime(options.format, sourceBlob.type || 'image/jpeg');
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Export encoding failed.'))),
      mime,
      mime === 'image/png' ? undefined : Math.max(0.5, Math.min(1, options.quality)),
    );
  });
  canvas.width = 0;
  canvas.height = 0;

  return { blob, width: cw, height: ch, mimeType: mime };
}

export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function shareOrDownload(blob: Blob, filename: string, title = 'MistLens Pro Photo'): Promise<'shared' | 'downloaded'> {
  const file = new File([blob], filename, { type: blob.type || 'image/jpeg' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (typeof nav.share === 'function' && (!nav.canShare || nav.canShare({ files: [file] }))) {
    try {
      await nav.share({ files: [file], title });
      return 'shared';
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        return 'shared';
      }
    }
  }
  triggerDownload(blob, filename);
  return 'downloaded';
}

export async function createThumbnailFromBlob(blob: Blob, maxSize = 320): Promise<Blob> {
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, maxSize / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const out = await new Promise<Blob>((resolve, reject) => {
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('Thumbnail failed'))), 'image/jpeg', 0.78);
  });
  c.width = 0;
  c.height = 0;
  return out;
}
