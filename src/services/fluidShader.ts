import { SIDECAR_BASE, withSidecarToken } from './api';

export type BgEffectStyle = 'soft' | 'fluid' | 'aurora' | 'cover' | 'particles' | 'gradient';

const MODE_INDEX: Record<BgEffectStyle, number> = {
  soft: 0,
  fluid: 1,
  aurora: 2,
  cover: 3,
  particles: 4,
  gradient: 5,
};

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision highp float;
varying vec2 v_uv;

uniform float u_time;
uniform vec2 u_res;
uniform int u_mode;
uniform vec3 u_base;
uniform vec3 u_c0;
uniform vec3 u_c1;
uniform vec3 u_c2;
uniform vec3 u_c3;
uniform sampler2D u_cover;
uniform float u_hasCover;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p = rot * p * 2.02 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

// Static Interleaved Gradient Noise (no time dependency -> zero flicker, invisible ±0.5/255 anti-banding)
float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

vec3 srgbToOklab(vec3 c) {
  vec3 lin = pow(max(c, vec3(0.0)), vec3(2.2));
  float l = 0.4122214708 * lin.r + 0.5363325363 * lin.g + 0.0514459929 * lin.b;
  float m = 0.2119034982 * lin.r + 0.6806995451 * lin.g + 0.1073969566 * lin.b;
  float s = 0.0883024619 * lin.r + 0.2817188376 * lin.g + 0.6299787005 * lin.b;
  float l_ = pow(max(l, 0.0), 1.0 / 3.0);
  float m_ = pow(max(m, 0.0), 1.0 / 3.0);
  float s_ = pow(max(s, 0.0), 1.0 / 3.0);
  return vec3(
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  );
}

vec3 oklabToSrgb(vec3 lab) {
  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;
  vec3 lin = vec3(
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
  return pow(clamp(lin, 0.0, 1.0), vec3(1.0 / 2.2));
}

vec3 normalizeCoverTone(vec3 texCol) {
  float luma = dot(texCol, vec3(0.299, 0.587, 0.114));
  vec3 vivid = mix(vec3(luma), texCol, 1.24);
  // Softly compress overly bright covers so white lyrics stay effortlessly legible
  float maxL = 0.58;
  float scale = luma > maxL ? (maxL / max(luma, 0.001)) * 0.80 + 0.20 : 1.0;
  return clamp(vivid * scale, 0.0, 1.0);
}

vec3 renderSoftFlow(vec2 uv, float t) {
  // Perceptually uniform Oklab normalized mesh blending + optional soft cover swirl fusion
  vec2 aspect = vec2(u_res.x / max(1.0, u_res.y), 1.0);
  vec2 p = uv * aspect;
  vec2 flow = vec2(
    sin(p.y * 1.9 + t * 0.32) * 0.09,
    cos(p.x * 1.7 - t * 0.28) * 0.09
  );
  vec2 pf = p + flow;

  vec2 o0 = vec2(0.24 + 0.24 * sin(t * 0.38 + 0.2), 0.30 + 0.22 * cos(t * 0.31 + 0.8)) * aspect;
  vec2 o1 = vec2(0.76 + 0.22 * cos(t * 0.35 + 1.4), 0.68 + 0.22 * sin(t * 0.44 + 0.4)) * aspect;
  vec2 o2 = vec2(0.70 + 0.21 * sin(t * 0.49 + 2.6), 0.24 + 0.21 * cos(t * 0.40 + 2.1)) * aspect;
  vec2 o3 = vec2(0.28 + 0.20 * cos(t * 0.42 + 3.8), 0.76 + 0.19 * sin(t * 0.36 + 3.1)) * aspect;

  float wb = 0.32;
  float w0 = exp(-dot(pf - o0, pf - o0) * 2.2) * 1.30;
  float w1 = exp(-dot(pf - o1, pf - o1) * 2.1) * 1.25;
  float w2 = exp(-dot(pf - o2, pf - o2) * 2.4) * 1.15;
  float w3 = exp(-dot(pf - o3, pf - o3) * 2.3) * 1.05;

  vec3 labSum =
    srgbToOklab(u_base) * wb +
    srgbToOklab(u_c0) * w0 +
    srgbToOklab(u_c1) * w1 +
    srgbToOklab(u_c2) * w2 +
    srgbToOklab(u_c3) * w3;
  vec3 mixedLab = labSum / (wb + w0 + w1 + w2 + w3);

  if (u_hasCover > 0.5) {
    vec2 cp = uv - 0.5;
    float a0 = t * 0.08 + length(cp) * 0.9;
    float a1 = -t * 0.07 - length(cp) * 0.75;
    vec2 r0 = mat2(cos(a0), -sin(a0), sin(a0), cos(a0)) * cp;
    vec2 r1 = mat2(cos(a1), -sin(a1), sin(a1), cos(a1)) * cp;
    vec2 uv0 = clamp(0.5 + r0 * 0.74, 0.06, 0.94);
    vec2 uv1 = clamp(0.5 + r1 * 0.70 + vec2(0.06, -0.05), 0.06, 0.94);
    vec3 cTex =
      texture2D(u_cover, vec2(uv0.x, 1.0 - uv0.y)).rgb * 0.55 +
      texture2D(u_cover, vec2(uv1.x, 1.0 - uv1.y)).rgb * 0.45;
    vec3 covLab = srgbToOklab(normalizeCoverTone(cTex));
    mixedLab = mix(mixedLab, covLab, 0.48);
  }

  return oklabToSrgb(mixedLab);
}

vec3 renderFluid(vec2 uv, float t) {
  vec2 p = uv * 2.0 - 1.0;
  p.x *= u_res.x / max(1.0, u_res.y);

  // Domain-warped organic silk flow (crisp fold ridges, zero 2D blur muddiness)
  vec2 q = vec2(
    fbm(p * 1.15 + vec2(t * 0.14, -t * 0.11)),
    fbm(p * 1.15 + vec2(-t * 0.12 + 3.2, t * 0.15 + 1.4))
  );
  vec2 r = vec2(
    fbm(p * 1.45 + 1.9 * q + vec2(1.7, 9.2) + t * 0.09),
    fbm(p * 1.45 + 1.9 * q + vec2(8.3, 2.8) - t * 0.08)
  );
  float f = fbm(p * 1.35 + 1.65 * r);

  vec3 col = mix(u_base * 0.9, u_c0, smoothstep(0.12, 0.68, f));
  col = mix(col, u_c1, smoothstep(0.18, 0.82, length(q) * 0.85));
  col = mix(col, u_c2, smoothstep(0.25, 0.88, r.x));
  col = mix(col, u_c3, smoothstep(0.45, 0.95, r.y) * 0.65);

  // Subtle crisp silk highlight ridge
  float ridge = smoothstep(0.54, 0.84, f) * smoothstep(0.3, 0.78, q.x);
  col += (u_c0 + u_c2) * 0.14 * ridge;
  return col;
}

vec3 renderAurora(vec2 uv, float t) {
  vec2 p = uv;
  vec3 col = u_base * 0.78;

  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float freq = 2.6 + fi * 0.65;
    float wave =
      sin(p.x * freq + t * (0.42 + fi * 0.11) + fi * 1.9) * 0.11 +
      cos(p.x * (freq * 0.55) - t * 0.28 + fi * 2.4) * 0.06 +
      (noise(vec2(p.x * 3.5 + t * 0.18, fi * 4.1)) - 0.5) * 0.08;

    float centerY = 0.24 + fi * 0.18 + wave;
    float dist = abs(p.y - centerY);
    // Sharp bright ribbon core + soft vertical curtain trail
    float core = exp(-dist * 18.0);
    float trail = exp(-max(0.0, p.y - centerY) * 5.2) * smoothstep(centerY - 0.06, centerY + 0.02, p.y);
    float shimmer = 0.75 + 0.25 * sin(p.x * 16.0 + t * 1.1 + fi * 3.0);

    vec3 bandCol = i == 0 ? u_c0 : (i == 1 ? u_c1 : (i == 2 ? u_c2 : u_c3));
    col += bandCol * (core * 0.52 + trail * 0.34) * shimmer;
  }
  return col;
}

vec3 renderCoverMesh(vec2 uv, float t) {
  if (u_hasCover < 0.5) {
    return renderSoftFlow(uv, t);
  }
  vec2 p = uv - 0.5;
  float dist = length(p);
  float ang0 = t * 0.10 + dist * 1.05;
  float ang1 = -t * 0.08 + dist * 0.82;
  vec2 rot0 = mat2(cos(ang0), -sin(ang0), sin(ang0), cos(ang0)) * p;
  vec2 rot1 = mat2(cos(ang1), -sin(ang1), sin(ang1), cos(ang1)) * p;

  vec2 warp = vec2(
    sin(rot0.y * 3.6 + t * 0.30) * 0.075 + cos(rot0.x * 2.8 - t * 0.22) * 0.05,
    cos(rot0.x * 3.4 - t * 0.28) * 0.075 + sin(rot0.y * 2.9 + t * 0.24) * 0.05
  );

  // 4-layer soft swirl sampling directly from pre-blurred GPU album art texture
  vec2 s0 = clamp(0.5 + rot0 * 0.66 + warp, 0.06, 0.94);
  vec2 s1 = clamp(0.5 + rot1 * 0.64 - warp * 0.75 + vec2(0.06, -0.05), 0.06, 0.94);
  vec2 s2 = clamp(0.5 + rot0 * 0.74 + warp * 0.45 + vec2(-0.06, 0.05), 0.06, 0.94);
  vec2 s3 = clamp(0.5 + p * 0.72 + warp * 0.55, 0.06, 0.94);

  vec3 texCol = (
    texture2D(u_cover, vec2(s0.x, 1.0 - s0.y)).rgb * 0.32 +
    texture2D(u_cover, vec2(s1.x, 1.0 - s1.y)).rgb * 0.26 +
    texture2D(u_cover, vec2(s2.x, 1.0 - s2.y)).rgb * 0.22 +
    texture2D(u_cover, vec2(s3.x, 1.0 - s3.y)).rgb * 0.20
  );

  vec3 normLab = srgbToOklab(normalizeCoverTone(texCol));
  vec3 baseLab = srgbToOklab(u_base);
  return oklabToSrgb(mix(baseLab, normLab, 0.86));
}

vec3 renderParticles(vec2 uv, float t) {
  vec2 p = uv * 2.0 - 1.0;
  p.x *= u_res.x / max(1.0, u_res.y);

  // Deep velvety gradient bed
  vec3 col = mix(u_base * 0.85, u_c0 * 0.65, smoothstep(-1.1, 1.1, p.x * 0.5 + p.y * 0.4));
  col = mix(col, u_c1 * 0.58, smoothstep(-0.9, 1.2, -p.x * 0.45 + p.y * 0.55) * 0.7);

  // 3 depth layers of crisp glowing bokeh stardust
  for (int layer = 0; layer < 3; layer++) {
    float fl = float(layer);
    float scale = 4.2 + fl * 3.1;
    vec2 gUv = p * scale;
    gUv.y -= t * (0.22 + fl * 0.14);
    gUv.x += sin(t * 0.25 + fl * 2.1) * 0.45;

    vec2 id = floor(gUv);
    vec2 f = fract(gUv) - 0.5;
    float rnd = hash21(id + fl * 17.3);

    if (rnd > 0.42) {
      vec2 offset = vec2(
        sin(rnd * 62.8 + t * 0.7) * 0.28,
        cos(rnd * 91.2 + t * 0.6) * 0.28
      );
      float d = length(f - offset);
      float radius = (0.045 + fract(rnd * 13.7) * 0.085) * (1.25 - fl * 0.22);
      float core = smoothstep(radius, radius * 0.15, d);
      float halo = exp(-d * (7.5 + fl * 2.2)) * 0.42;
      float twinkle = 0.55 + 0.45 * sin(t * (1.8 + fract(rnd * 5.3) * 2.0) + rnd * 40.0);

      vec3 pCol = mod(id.x + id.y + fl, 2.0) < 1.0 ? mix(u_c0, vec3(1.0), 0.55) : mix(u_c2, vec3(1.0), 0.55);
      col += pCol * (core * 0.72 + halo) * twinkle * (0.85 - fl * 0.16);
    }
  }
  return col;
}

vec3 renderGradient(vec2 uv, float t) {
  float a = t * 0.22;
  vec2 cA = vec2(0.28 + 0.16 * sin(a), 0.30 + 0.14 * cos(a * 0.8));
  vec2 cB = vec2(0.74 - 0.16 * cos(a * 0.9), 0.72 - 0.14 * sin(a * 0.7));
  float dA = exp(-length(uv - cA) * 1.85);
  float dB = exp(-length(uv - cB) * 1.95);
  vec3 col = u_base * 0.88;
  col = mix(col, u_c0 * 0.88, clamp(dA * 0.85, 0.0, 0.85));
  col = mix(col, u_c1 * 0.85, clamp(dB * 0.78, 0.0, 0.78));
  return col;
}

void main() {
  vec3 col;
  if (u_mode == 1) {
    col = renderFluid(v_uv, u_time);
  } else if (u_mode == 2) {
    col = renderAurora(v_uv, u_time);
  } else if (u_mode == 3) {
    col = renderCoverMesh(v_uv, u_time);
  } else if (u_mode == 4) {
    col = renderParticles(v_uv, u_time);
  } else if (u_mode == 5) {
    col = renderGradient(v_uv, u_time);
  } else {
    col = renderSoftFlow(v_uv, u_time);
  }

  // Gentle vignette (lighter so it doesn't double-darken with CSS overlay vignette)
  float vig = 1.0 - smoothstep(0.48, 1.38, length((v_uv - 0.5) * vec2(1.15, 1.05)));
  col *= mix(0.86, 1.0, vig);

  // Invisible static ±0.5/255 IGN anti-banding dither (zero flicker, zero visible grain)
  float dither = (ign(gl_FragCoord.xy) - 0.5) / 255.0;
  col = clamp(col + dither, 0.0, 1.0);

  gl_FragColor = vec4(col, 1.0);
}
`;

export interface ShaderRendererHandle {
  setPalette: (base: [number, number, number], orbs: [number, number, number][]) => void;
  setConfig: (cfg: { mode: BgEffectStyle; speed: number; staticMode: boolean; playing: boolean }) => void;
  setCoverUrl: (url?: string) => void;
  destroy: () => void;
}

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    gl.deleteShader(s);
    return null;
  }
  return s;
}

export function createFluidShaderRenderer(canvas: HTMLCanvasElement): ShaderRendererHandle | null {
  const gl = canvas.getContext('webgl', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'low-power',
    preserveDrawingBuffer: false,
  });
  if (!gl) return null;

  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  if (!vs || !fs) return null;

  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW
  );
  const posLoc = gl.getAttribLocation(prog, 'a_pos');
  gl.enableVertexAttribArray(posLoc);
  gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

  const uTime = gl.getUniformLocation(prog, 'u_time');
  const uRes = gl.getUniformLocation(prog, 'u_res');
  const uMode = gl.getUniformLocation(prog, 'u_mode');
  const uBase = gl.getUniformLocation(prog, 'u_base');
  const uC0 = gl.getUniformLocation(prog, 'u_c0');
  const uC1 = gl.getUniformLocation(prog, 'u_c1');
  const uC2 = gl.getUniformLocation(prog, 'u_c2');
  const uC3 = gl.getUniformLocation(prog, 'u_c3');
  const uCover = gl.getUniformLocation(prog, 'u_cover');
  const uHasCover = gl.getUniformLocation(prog, 'u_hasCover');

  const coverTex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, coverTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    1,
    1,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    new Uint8Array([20, 20, 28, 255])
  );
  gl.uniform1i(uCover, 0);

  let hasCover = 0;
  let lastCoverUrl = '';
  let destroyed = false;

  const targetBase: [number, number, number] = [0.07, 0.06, 0.11];
  const curBase: [number, number, number] = [0.07, 0.06, 0.11];
  const targetOrbs: [number, number, number][] = [
    [0.18, 0.32, 0.54],
    [0.48, 0.18, 0.48],
    [0.12, 0.43, 0.51],
    [0.3, 0.17, 0.47],
  ];
  const curOrbs: [number, number, number][] = targetOrbs.map((o) => [...o]);

  const cfg = {
    mode: 'soft' as BgEffectStyle,
    speed: 1.4,
    staticMode: false,
    playing: true,
  };

  const FRAME_INTERVAL_MS = 27; // Cap ~36fps so 144/239Hz monitors don't burn GPU on soft backgrounds

  const syncSize = () => {
    // Crisp backing resolution up to 1280x720 — smooth gradients without low-res stretching
    const scale = Math.min(1.0, window.devicePixelRatio || 1);
    const cw = Math.max(480, Math.min(1280, Math.round((canvas.clientWidth || 1280) * scale)));
    const ch = Math.max(270, Math.min(720, Math.round((canvas.clientHeight || 720) * scale)));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
      gl.viewport(0, 0, cw, ch);
      return true;
    }
    return false;
  };
  syncSize();

  let phase = 0;
  let lastTs = performance.now();
  let lastDrawTs = 0;
  let rafId = 0;
  let running = false;
  let needsStaticFrame = true;

  const isPaletteConverged = () => {
    for (let c = 0; c < 3; c++) {
      if (Math.abs(targetBase[c] - curBase[c]) > 0.002) return false;
      for (let i = 0; i < 4; i++) {
        if (Math.abs(targetOrbs[i][c] - curOrbs[i][c]) > 0.002) return false;
      }
    }
    return true;
  };

  const render = (now: number) => {
    rafId = 0;
    if (destroyed || document.hidden) {
      running = false;
      return;
    }
    if (!needsStaticFrame && lastDrawTs > 0 && now - lastDrawTs < FRAME_INTERVAL_MS) {
      rafId = requestAnimationFrame(render);
      return;
    }

    const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;
    lastDrawTs = now;

    syncSize();

    const lerp = 1 - Math.exp(-dt * 2.8);
    for (let c = 0; c < 3; c++) {
      curBase[c] += (targetBase[c] - curBase[c]) * lerp;
      for (let i = 0; i < 4; i++) {
        curOrbs[i][c] += (targetOrbs[i][c] - curOrbs[i][c]) * lerp;
      }
    }

    const animating = !cfg.staticMode && cfg.playing;
    if (animating) {
      phase += dt * Math.max(0.25, cfg.speed || 1.2);
    }

    gl.uniform1f(uTime, phase);
    gl.uniform2f(uRes, canvas.width, canvas.height);
    gl.uniform1i(uMode, MODE_INDEX[cfg.mode] ?? 0);
    gl.uniform3f(uBase, curBase[0], curBase[1], curBase[2]);
    gl.uniform3f(uC0, curOrbs[0][0], curOrbs[0][1], curOrbs[0][2]);
    gl.uniform3f(uC1, curOrbs[1][0], curOrbs[1][1], curOrbs[1][2]);
    gl.uniform3f(uC2, curOrbs[2][0], curOrbs[2][1], curOrbs[2][2]);
    gl.uniform3f(uC3, curOrbs[3][0], curOrbs[3][1], curOrbs[3][2]);
    gl.uniform1f(uHasCover, hasCover);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
    needsStaticFrame = false;

    if (!animating && isPaletteConverged()) {
      running = false;
      return;
    }
    rafId = requestAnimationFrame(render);
  };

  const wake = () => {
    if (destroyed || document.hidden) return;
    if (!running) {
      running = true;
      lastTs = performance.now();
      lastDrawTs = 0;
      rafId = requestAnimationFrame(render);
    }
  };

  const onResize = () => {
    if (syncSize()) {
      needsStaticFrame = true;
      wake();
    }
  };
  const onVisibility = () => {
    if (document.hidden) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      running = false;
    } else {
      needsStaticFrame = true;
      wake();
    }
  };

  window.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', onVisibility);
  wake();

  return {
    setPalette(base, orbs) {
      for (let c = 0; c < 3; c++) targetBase[c] = (base[c] || 0) / 255;
      for (let i = 0; i < 4; i++) {
        const o = orbs[i] || orbs[0] || [60, 80, 120];
        targetOrbs[i][0] = o[0] / 255;
        targetOrbs[i][1] = o[1] / 255;
        targetOrbs[i][2] = o[2] / 255;
      }
      needsStaticFrame = true;
      wake();
    },
    setConfig(next) {
      cfg.mode = next.mode;
      cfg.speed = next.speed;
      cfg.staticMode = next.staticMode;
      cfg.playing = next.playing;
      needsStaticFrame = true;
      wake();
    },
    setCoverUrl(url?: string) {
      const clean = (url || '').trim();
      if (clean === lastCoverUrl) return;
      lastCoverUrl = clean;
      if (!clean) {
        hasCover = 0;
        needsStaticFrame = true;
        wake();
        return;
      }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (destroyed) return;
        try {
          // Pre-blur downsampled 64x64 cover texture with bleed to avoid dark borders
          const off = document.createElement('canvas');
          off.width = 64;
          off.height = 64;
          const octx = off.getContext('2d');
          if (!octx) return;
          if ('filter' in octx) {
            octx.filter = 'blur(7px)';
          }
          octx.drawImage(img, -8, -8, 80, 80);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, coverTex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, off);
          off.width = 0;
          off.height = 0;
          hasCover = 1;
          needsStaticFrame = true;
          wake();
        } catch {
          hasCover = 0;
          needsStaticFrame = true;
          wake();
        }
      };
      img.onerror = () => {
        hasCover = 0;
        needsStaticFrame = true;
        wake();
      };
      img.src =
        /^https?:\/\//i.test(clean) && !clean.startsWith(SIDECAR_BASE)
          ? withSidecarToken(`${SIDECAR_BASE}/api/cover-proxy?url=${encodeURIComponent(clean)}`)
          : withSidecarToken(clean);
    },
    destroy() {
      destroyed = true;
      running = false;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
      try {
        gl.deleteTexture(coverTex);
        gl.deleteBuffer(buf);
        gl.deleteProgram(prog);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        canvas.width = 1;
        canvas.height = 1;
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      } catch {}
    },
  };
}
