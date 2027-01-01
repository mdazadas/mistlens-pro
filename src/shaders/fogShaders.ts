import type { CameraMode } from '../types';

export interface PreviewShaderParams {
  fogStrength: number; // 0..1 (0 = exact raw original pixels!)
  mode: CameraMode;
  airlight: [number, number, number];
  exposureEV: number; // software preview trim (-1..1)
  brightness: number; // -0.5..0.5
  focusPeaking: boolean;
  clippingWarnings: boolean;
  compareOriginal: boolean;
  mirrorX: boolean;
  // GPU Electronic Image Stabilization affine transform
  eisTx?: number;
  eisTy?: number;
  eisAngle?: number;
  eisScale?: number;
}

const VERT_SRC = `#version 300 es
precision highp float;
in vec2 a_pos;
in vec2 a_uv;
uniform float u_mirrorX;
uniform vec2 u_eisOffset;
uniform float u_eisAngle;
uniform float u_eisScale;
out vec2 v_uv;
void main() {
  // Apply GPU-accelerated EIS around center with safe crop scale (zero black borders)
  vec2 centered = a_uv - 0.5;
  float c = cos(u_eisAngle);
  float s = sin(u_eisAngle);
  vec2 rotated = mat2(c, -s, s, c) * (centered / max(1.0, u_eisScale));
  vec2 uv = clamp(rotated + 0.5 + u_eisOffset, 0.0, 1.0);
  v_uv = vec2(mix(uv.x, 1.0 - uv.x, u_mirrorX), uv.y);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform float u_strength;       // 0..1
uniform vec3 u_airlight;        // estimated atmospheric light (0.6..0.98)
uniform float u_contrastBoost;  // mode-driven local contrast
uniform float u_satBoost;       // mode-driven saturation recovery
uniform float u_warmth;         // subtle color balance (-0.1..0.1)
uniform float u_sharpen;        // 0..1 edge-aware sharpen
uniform float u_exposure;       // EV multiplier bias
uniform float u_brightness;     // -0.35..0.35
uniform float u_skyProtect;     // 0..1
uniform float u_skinProtect;    // 0..1
uniform float u_cinematic;      // 0 or 1 filmic curve
uniform float u_focusPeaking;   // 0 or 1
uniform float u_clipWarnings;   // 0 or 1
uniform float u_compare;        // 0 = enhanced, 1 = original

float luminance(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

float darkChannel(vec3 c) {
  return min(c.r, min(c.g, c.b));
}

// Non-AI YCbCr skin-tone guard weight (0..1)
float skinMask(vec3 c) {
  float cb = 0.5 - 0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b;
  float cr = 0.5 + 0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b;
  float cbW = 1.0 - smoothstep(0.08, 0.14, abs(cb - 0.40));
  float crW = 1.0 - smoothstep(0.06, 0.12, abs(cr - 0.60));
  float lumW = smoothstep(0.18, 0.32, luminance(c));
  return cbW * crW * lumW;
}

void main() {
  vec3 orig = texture(u_tex, v_uv).rgb;
  vec3 col = orig;

  // Apply explicit exposure/brightness trim if non-zero
  if (abs(u_exposure) > 0.001) {
    col *= exp2(u_exposure);
  }
  if (abs(u_brightness) > 0.001) {
    col = clamp(col + u_brightness, 0.0, 1.0);
  }

  // Exact bypass when holding to compare or when dehaze slider is 0% (unless cinematic tone)
  if (u_compare < 0.5 && (u_strength > 0.005 || u_cinematic > 0.5)) {
    vec2 d1 = u_texel * 2.5;
    vec2 d2 = u_texel * 8.0;
    vec3 nL = texture(u_tex, clamp(v_uv + vec2(-d1.x, 0.0), 0.0, 1.0)).rgb;
    vec3 nR = texture(u_tex, clamp(v_uv + vec2(d1.x, 0.0), 0.0, 1.0)).rgb;
    vec3 nT = texture(u_tex, clamp(v_uv + vec2(0.0, -d1.y), 0.0, 1.0)).rgb;
    vec3 nB = texture(u_tex, clamp(v_uv + vec2(0.0, d1.y), 0.0, 1.0)).rgb;

    vec3 fTL = texture(u_tex, clamp(v_uv + vec2(-d2.x, -d2.y), 0.0, 1.0)).rgb;
    vec3 fTR = texture(u_tex, clamp(v_uv + vec2(d2.x, -d2.y), 0.0, 1.0)).rgb;
    vec3 fBL = texture(u_tex, clamp(v_uv + vec2(-d2.x, d2.y), 0.0, 1.0)).rgb;
    vec3 fBR = texture(u_tex, clamp(v_uv + vec2(d2.x, d2.y), 0.0, 1.0)).rgb;

    if (u_strength > 0.005) {
      // 1. Multi-radius dark-channel veil estimate (eliminates halos around edges)
      float dc0 = darkChannel(col);
      float dcNear = min(min(darkChannel(nL), darkChannel(nR)), min(darkChannel(nT), darkChannel(nB)));
      float dcWide = (darkChannel(fTL) + darkChannel(fTR) + darkChannel(fBL) + darkChannel(fBR)) * 0.25;
      float dcSmooth = mix(min(dc0, dcNear), dcWide, 0.45);

      vec3 A = max(u_airlight, vec3(0.62));
      float normDark = min(min(col.r / A.r, col.g / A.g), col.b / A.b);
      float veil = mix(dcSmooth / max(A.g, 0.65), normDark, 0.42);

      // 2. Sky / cloud / snow soft protection
      float lum = luminance(col);
      float maxC = max(col.r, max(col.g, col.b));
      float minC = min(col.r, min(col.g, col.b));
      float sat = maxC > 0.001 ? (maxC - minC) / maxC : 0.0;
      float skyW = smoothstep(0.72, 0.95, lum) * (1.0 - smoothstep(0.10, 0.28, sat));
      float upperBias = smoothstep(0.65, 0.05, v_uv.y);
      float protect = clamp(skyW * (0.40 + 0.60 * upperBias) * u_skyProtect, 0.0, 0.85);

      // 3. Human skin protection
      float skinW = skinMask(col) * u_skinProtect;

      // Progressive atmospheric inversion scaling smoothly from 0% -> 100%
      float omega = clamp(u_strength * 0.92 * (1.0 - protect) * (1.0 - 0.55 * skinW), 0.0, 0.92);
      float t0 = mix(0.32, 0.16, u_strength);
      float t = clamp(1.0 - omega * veil, t0, 1.0);

      vec3 rec = (col - A) / t + A;
      // Gentle shadow floor guard prevents crushed blacks
      rec = max(rec, col * mix(0.26, 0.10, u_strength));
      rec = clamp(rec, 0.0, 1.0);
      col = mix(col, rec, clamp(u_strength, 0.0, 1.0));

      // 4. Local multi-scale clarity (Retinex detail recovery)
      vec3 localAvg = (nL + nR + nT + nB + fTL + fTR + fBL + fBR) * 0.125;
      float localDiff = luminance(col) - luminance(localAvg);
      float clarityGain = u_contrastBoost * u_strength * (1.0 - 0.65 * skyW) * (1.0 - 0.5 * skinW);
      col += vec3(localDiff * clarityGain);

      // 5. Midtone shadow lift
      float lumPost = luminance(clamp(col, 0.0, 1.0));
      col += vec3((1.0 - smoothstep(0.0, 0.34, lumPost)) * 0.04 * u_strength);

      // 6. Natural vibrance compensation (protects already saturated colors & skin)
      float curMax = max(col.r, max(col.g, col.b));
      float curMin = min(col.r, min(col.g, col.b));
      float curSat = curMax > 0.001 ? (curMax - curMin) / curMax : 0.0;
      float vibGain = u_satBoost * u_strength * (1.0 - curSat * 0.72) * (1.0 - 0.55 * skinW);
      float gray = luminance(col);
      col = mix(vec3(gray), col, 1.0 + vibGain);

      // 7. Subtle mode color warmth
      col.r += u_warmth * u_strength;
      col.b -= u_warmth * u_strength * 0.8;

      // 8. Edge-aware unsharp mask
      vec3 fineAvg = (nL + nR + nT + nB) * 0.25;
      float edgeMag = abs(luminance(nR) - luminance(nL)) + abs(luminance(nB) - luminance(nT));
      float edgeGate = smoothstep(0.03, 0.12, edgeMag);
      col += (orig - fineAvg) * (u_sharpen * u_strength * edgeGate * (1.0 - 0.55 * skinW));
    }

    // Distinct filmic S-curve for Cinematic mode
    if (u_cinematic > 0.5) {
      vec3 s = clamp(col, 0.0, 1.0);
      vec3 curve = s * s * (3.0 - 2.0 * s);
      col = mix(s, curve, 0.42);
      col.r += 0.014;
      col.b -= 0.010;
      col = clamp(col, 0.0, 1.0);
    }

    // Soft highlight roll-off to preserve clouds and snow
    vec3 over = max(col - 0.90, 0.0);
    col = min(col, 0.90) + over / (1.0 + over * 2.5);
    col = clamp(col, 0.0, 1.0);
  }

  // Optional live Focus Peaking (Sobel edge highlight in #C5F86B)
  if (u_focusPeaking > 0.5) {
    vec2 dp = u_texel * 2.0;
    float lL = luminance(texture(u_tex, clamp(v_uv + vec2(-dp.x, 0.0), 0.0, 1.0)).rgb);
    float lR = luminance(texture(u_tex, clamp(v_uv + vec2(dp.x, 0.0), 0.0, 1.0)).rgb);
    float lT = luminance(texture(u_tex, clamp(v_uv + vec2(0.0, -dp.y), 0.0, 1.0)).rgb);
    float lB = luminance(texture(u_tex, clamp(v_uv + vec2(0.0, dp.y), 0.0, 1.0)).rgb);
    float grad = abs(lR - lL) + abs(lB - lT);
    float peak = smoothstep(0.14, 0.28, grad);
    col = mix(col, vec3(0.773, 0.973, 0.420), peak * 0.9);
  }

  // Optional live highlight/shadow clipping indicators
  if (u_clipWarnings > 0.5) {
    float mx = max(orig.r, max(orig.g, orig.b));
    float mn = min(orig.r, min(orig.g, orig.b));
    if (mx >= 0.985) {
      col = mix(col, vec3(1.0, 0.24, 0.22), 0.55);
    } else if (mn <= 0.015) {
      col = mix(col, vec3(0.22, 0.52, 1.0), 0.45);
    }
  }

  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type);
  if (!s) throw new Error('Failed to create WebGL2 shader');
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(s) || 'Shader compile error';
    gl.deleteShader(s);
    throw new Error(info);
  }
  return s;
}

function getModeShaderTuning(mode: CameraMode) {
  switch (mode) {
    case 'fog':
      return { contrastBoost: 0.62, satBoost: 0.26, warmth: 0.01, sharpen: 0.52, skyProtect: 0.85, skinProtect: 0.85, cinematic: 0 };
    case 'mountain':
      return { contrastBoost: 0.68, satBoost: 0.22, warmth: -0.008, sharpen: 0.58, skyProtect: 0.92, skinProtect: 0.7, cinematic: 0 };
    case 'forest':
      return { contrastBoost: 0.48, satBoost: 0.34, warmth: 0.008, sharpen: 0.46, skyProtect: 0.75, skinProtect: 0.75, cinematic: 0 };
    case 'sunrise':
      return { contrastBoost: 0.36, satBoost: 0.22, warmth: 0.048, sharpen: 0.34, skyProtect: 0.96, skinProtect: 0.85, cinematic: 0 };
    case 'night':
      return { contrastBoost: 0.24, satBoost: 0.14, warmth: 0.0, sharpen: 0.16, skyProtect: 0.5, skinProtect: 0.85, cinematic: 0 };
    case 'portrait':
      return { contrastBoost: 0.22, satBoost: 0.10, warmth: 0.018, sharpen: 0.18, skyProtect: 0.8, skinProtect: 1.0, cinematic: 0 };
    case 'cinematic':
      return { contrastBoost: 0.40, satBoost: 0.16, warmth: 0.022, sharpen: 0.32, skyProtect: 0.88, skinProtect: 0.90, cinematic: 1 };
    case 'ultrahd':
      return { contrastBoost: 0.50, satBoost: 0.18, warmth: 0.005, sharpen: 0.52, skyProtect: 0.88, skinProtect: 0.85, cinematic: 0 };
    case 'fast':
      return { contrastBoost: 0.28, satBoost: 0.16, warmth: 0.0, sharpen: 0.20, skyProtect: 0.8, skinProtect: 0.8, cinematic: 0 };
    default:
      return { contrastBoost: 0.42, satBoost: 0.20, warmth: 0.006, sharpen: 0.36, skyProtect: 0.85, skinProtect: 0.88, cinematic: 0 };
  }
}

export class WebGL2FogRenderer {
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private tex: WebGLTexture | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private contextLost = false;
  private canvas: HTMLCanvasElement;
  private smoothedAirlight: [number, number, number] = [0.92, 0.92, 0.94];
  private smoothedStrength = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.init();
  }

  private init(): void {
    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'default',
      preserveDrawingBuffer: false,
    });
    if (!gl) return;
    this.gl = gl;

    const handleLost = (e: Event) => {
      e.preventDefault();
      this.contextLost = true;
    };
    const handleRestored = () => {
      this.contextLost = false;
      this.init();
    };
    this.canvas.addEventListener('webglcontextlost', handleLost, false);
    this.canvas.addEventListener('webglcontextrestored', handleRestored, false);

    try {
      const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
      const prog = gl.createProgram();
      if (!prog) return;
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        gl.deleteProgram(prog);
        return;
      }
      this.program = prog;

      const quad = new Float32Array([
        -1, -1, 0, 1,
        1, -1, 1, 1,
        -1, 1, 0, 0,
        1, 1, 1, 0,
      ]);

      const vao = gl.createVertexArray();
      const vbo = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);

      const posLoc = gl.getAttribLocation(prog, 'a_pos');
      const uvLoc = gl.getAttribLocation(prog, 'a_uv');
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(uvLoc);
      gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 16, 8);
      gl.bindVertexArray(null);

      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      this.vao = vao;
      this.vbo = vbo;
      this.tex = tex;

      const names = [
        'u_tex',
        'u_texel',
        'u_mirrorX',
        'u_eisOffset',
        'u_eisAngle',
        'u_eisScale',
        'u_strength',
        'u_airlight',
        'u_contrastBoost',
        'u_satBoost',
        'u_warmth',
        'u_exposure',
        'u_brightness',
        'u_sharpen',
        'u_skyProtect',
        'u_skinProtect',
        'u_cinematic',
        'u_focusPeaking',
        'u_clipWarnings',
        'u_compare',
      ];
      for (const n of names) {
        this.uniforms[n] = gl.getUniformLocation(prog, n);
      }
    } catch {
      this.gl = null;
      this.program = null;
    }
  }

  isReady(): boolean {
    return !this.contextLost && this.gl !== null && this.program !== null && this.tex !== null;
  }

  render(video: HTMLVideoElement | HTMLCanvasElement | HTMLImageElement, params: PreviewShaderParams): boolean {
    if (!this.isReady()) return false;
    const gl = this.gl!;
    const srcW =
      video instanceof HTMLVideoElement
        ? video.videoWidth
        : video instanceof HTMLImageElement
          ? video.naturalWidth
          : video.width;
    const srcH =
      video instanceof HTMLVideoElement
        ? video.videoHeight
        : video instanceof HTMLImageElement
          ? video.naturalHeight
          : video.height;
    if (srcW <= 0 || srcH <= 0) return false;

    // Cap backing store at 1280px max edge for smooth mobile 30-60 FPS
    const maxDim = 1280;
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const tw = Math.max(2, Math.round(srcW * scale));
    const th = Math.max(2, Math.round(srcH * scale));
    if (this.canvas.width !== tw || this.canvas.height !== th) {
      this.canvas.width = tw;
      this.canvas.height = th;
    }

    // Smooth strength updates while ensuring 0 snaps cleanly to exact 0
    if (params.fogStrength <= 0.001) {
      this.smoothedStrength = 0;
    } else {
      this.smoothedStrength += (params.fogStrength - this.smoothedStrength) * 0.35;
    }
    for (let i = 0; i < 3; i++) {
      this.smoothedAirlight[i] += (params.airlight[i] - this.smoothedAirlight[i]) * 0.12;
    }

    const tuning = getModeShaderTuning(params.mode);

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    } catch {
      return false;
    }

    gl.uniform1i(this.uniforms.u_tex, 0);
    gl.uniform2f(this.uniforms.u_texel, 1 / this.canvas.width, 1 / this.canvas.height);
    gl.uniform1f(this.uniforms.u_mirrorX, params.mirrorX ? 1 : 0);
    gl.uniform2f(this.uniforms.u_eisOffset, params.eisTx ?? 0, params.eisTy ?? 0);
    gl.uniform1f(this.uniforms.u_eisAngle, params.eisAngle ?? 0);
    gl.uniform1f(this.uniforms.u_eisScale, params.eisScale ?? 1);
    gl.uniform1f(this.uniforms.u_strength, this.smoothedStrength);
    gl.uniform3f(
      this.uniforms.u_airlight,
      this.smoothedAirlight[0],
      this.smoothedAirlight[1],
      this.smoothedAirlight[2],
    );
    gl.uniform1f(this.uniforms.u_contrastBoost, tuning.contrastBoost);
    gl.uniform1f(this.uniforms.u_satBoost, tuning.satBoost);
    gl.uniform1f(this.uniforms.u_warmth, tuning.warmth);
    gl.uniform1f(this.uniforms.u_exposure, params.exposureEV);
    gl.uniform1f(this.uniforms.u_brightness, params.brightness);
    gl.uniform1f(this.uniforms.u_sharpen, tuning.sharpen);
    gl.uniform1f(this.uniforms.u_skyProtect, tuning.skyProtect);
    gl.uniform1f(this.uniforms.u_skinProtect, tuning.skinProtect);
    gl.uniform1f(this.uniforms.u_cinematic, tuning.cinematic);
    gl.uniform1f(this.uniforms.u_focusPeaking, params.focusPeaking ? 1 : 0);
    gl.uniform1f(this.uniforms.u_clipWarnings, params.clippingWarnings ? 1 : 0);
    gl.uniform1f(this.uniforms.u_compare, params.compareOriginal ? 1 : 0);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    return true;
  }

  dispose(): void {
    const gl = this.gl;
    if (!gl) return;
    try {
      if (this.tex) gl.deleteTexture(this.tex);
      if (this.vbo) gl.deleteBuffer(this.vbo);
      if (this.vao) gl.deleteVertexArray(this.vao);
      if (this.program) gl.deleteProgram(this.program);
    } catch {
      // ignore teardown errors
    }
    this.tex = null;
    this.vbo = null;
    this.vao = null;
    this.program = null;
    this.gl = null;
  }
}
