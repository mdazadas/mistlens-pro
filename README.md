# MistLens Pro

Offline-first, mobile-first computational photography camera PWA built for foggy mountains, heavy mist, forests, hill stations, and low-visibility outdoor environments.

**Zero AI · Zero external APIs · Zero backend/cloud · 100% on-device processing**

## Key Capabilities

- **Live GPU Fog Removal (WebGL2 GLSL ES 3.00):** Real-time dark-channel veil estimation, atmospheric scattering inversion, bright-sky/cloud/snow protection, YCbCr skin-tone guard, multi-scale local clarity, adaptive shadow lift, edge-aware sharpening, focus peaking (`#C5F86B`), and highlight/shadow clipping zebras.
- **Full-Resolution Atmospheric Dehazing Engine (Web Worker + OffscreenCanvas + WebAssembly):**
  - O(N) separable monotone-deque Dark Channel Prior min filter
  - Sky-weighted Atmospheric Light estimation
  - Fast Guided Image Filter (He & Sun, 2015) for halo-free edges around ridges and foliage
  - Bundled 619-byte WebAssembly DSP kernel (`public/wasm/mistlens_math.wasm`) with optional WebGPU compute path and exact JS fallback
  - Luminance-only 8×8 CLAHE with bilinear interpolation
  - Multi-scale Retinex (MSR) log-luminance local contrast
  - Conservative Gray-World white balance (softened in Sunrise & Portrait modes)
  - Adaptive luminance gamma + single-frame DRC shoulder roll-off
  - Immerkaer noise-aware bilateral denoising + edge-aware unsharp masking
- **Multi-Frame & HDR Processing:**
  - Laplacian variance sharpness ranking & best-frame selection
  - Luminance SAD translation registration with per-pixel motion ghost suppression
  - Mertens exposure fusion HDR when hardware `exposureCompensation` bracketing is available (accurately labeled `Single-Frame DRC` otherwise)
- **Hardware Camera Controls:** Automatic primary rear lens selection, `getCapabilities`/`getSettings`/`applyConstraints` probing, `ImageCapture.takePhoto()` max-resolution capture, native camera capture fallback, and original gallery photo import.
- **Non-Destructive Photo Editor & High-Quality Export:** 20+ sliders (Dehaze, Clarity, Light, Color, Detail, Crop/Rotate/Straighten/Perspective), undo/redo, hold-to-compare, pinch zoom, JPEG/WebP/PNG/Original export, optional EXIF stripping, Web Share API.
- **Private Local Gallery (IndexedDB):** All, Enhanced, Originals, Favorites, and Recently Deleted tabs, multi-selection, swipe lightbox, storage usage readout, and full offline operation.
- **Installable Offline PWA & Bilingual UI:** Workbox precached assets including bundled `@fontsource/inter`, English and Hindi (`हिन्दी`), left-handed mode, battery saver, strict CSP blocking outbound requests.

## Local Development

```bash
npm install
npm run dev
```

## Build, Test & Verify

```bash
npm run typecheck      # Strict TypeScript check
npm run lint           # ESLint (0 warnings)
npm test               # Vitest computational photography unit tests
npm run build          # Production build + offline PWA service worker
npm run preview        # Serve production dist/ locally
python3 tests/e2e_verify.py  # Playwright E2E, viewport, offline & visual tests
```

To regenerate the bundled WebAssembly DSP kernel (requires Python 3 only):

```bash
python3 scripts/build_wasm.py
```

## Deployment (Free Static Hosting)

- **Vercel:** Connect repository or run `npx vercel --prod`. `vercel.json` is preconfigured with strict privacy headers (`Permissions-Policy: camera=(self), microphone=(), geolocation=()`), `application/wasm` MIME type, and SPA rewrites.
- **Netlify:** Connect repository or deploy `dist/`. `netlify.toml` is preconfigured with the same headers and redirects.

> **Important:** Camera hardware access (`getUserMedia`) requires HTTPS (or `http://localhost`).
