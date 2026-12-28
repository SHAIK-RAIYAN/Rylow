/**
 * The hero landscape: one fragment shader on one triangle, drawn at a quarter of the screen's
 * resolution and scaled up with hard pixel edges, so it reads as pixel art in the mark's language.
 * Night (dark theme): stars that come and go, a crescent moon, ridgelines rim-lit on the side that
 * faces it, mist, pines, and a cabin whose window glows (someone is working late). Morning (light
 * theme): the same valley at sunrise. `day` eases between them so the theme toggle is a sunrise.
 * The light (moon or sun) leans toward the pointer, and the ridges shift in parallax.
 */

const VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform float uDay;
uniform vec2 uLight;
uniform vec2 uPar;
uniform vec3 uViolet;
out vec4 outColor;

float h1(float n) { return fract(sin(n) * 43758.5453123); }
float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
float noise(float x) {
  float i = floor(x);
  float f = fract(x);
  return mix(h1(i), h1(i + 1.0), f * f * (3.0 - 2.0 * f));
}
float fbm(float x) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) { v += a * noise(x); x *= 2.03; a *= 0.5; }
  return v;
}
float ridge(float x, float seed, float base, float amp, float freq) {
  return base + amp * (fbm(x * freq + seed) - 0.5) * 2.0;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  float asp = uRes.x / uRes.y;
  vec2 p = vec2(uv.x * asp, uv.y);
  float day = uDay;

  // Sky: deep violet-blue night, pale blue morning warming toward the horizon.
  vec3 top = mix(vec3(0.030, 0.030, 0.062), vec3(0.60, 0.76, 0.94), day);
  vec3 hor = mix(vec3(0.115, 0.095, 0.235), vec3(0.99, 0.86, 0.73), day);
  vec3 col = mix(hor, top, smoothstep(0.38, 1.0, uv.y));

  // The light: a crescent moon at night, the sun in the morning, with a soft halo.
  vec2 L = vec2(uLight.x * asp, uLight.y);
  vec3 lightCol = mix(vec3(0.92, 0.91, 1.0), vec3(1.0, 0.92, 0.72), day);
  float d = length(p - L);
  col += lightCol * exp(-d * 6.0) * mix(0.14, 0.32, day);
  float disc = smoothstep(0.034, 0.030, d);
  float bite = smoothstep(0.034, 0.030, length(p - L - vec2(0.014, 0.007)));
  col = mix(col, lightCol, disc * (1.0 - bite * (1.0 - day)));

  // Stars: pixels that come and go, only high in the night sky.
  vec2 g = floor(p * 150.0);
  float s = h2(g);
  float tw = 0.5 + 0.5 * sin(uTime * (0.6 + s * 2.4) + s * 60.0);
  col += vec3(step(0.986, s) * tw * smoothstep(0.55, 0.85, uv.y) * (1.0 - day) * 0.85);

  // Ridges, far to near: aerial perspective, rim light on slopes that face the light, mist between.
  float frontY = 0.0;
  float frontX = 0.0;
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float base = 0.60 - fi * 0.055;
    float amp = 0.075 - fi * 0.008;
    float freq = 1.3 + fi * 0.8;
    float x = p.x + uPar.x * (fi + 1.0) * 0.012;
    float y = ridge(x, fi * 17.3, base, amp, freq);
    float depth = fi / 3.0;
    vec3 night = mix(vec3(0.165, 0.145, 0.32), vec3(0.040, 0.038, 0.078), depth);
    vec3 morning = mix(vec3(0.86, 0.88, 0.95), vec3(0.64, 0.69, 0.79), depth);
    vec3 c = mix(night, morning, day);
    if (uv.y < y) {
      float slope = ridge(x + 0.003, fi * 17.3, base, amp, freq) - y;
      float facing = clamp(sign(L.x - p.x) * slope * 220.0, 0.0, 1.0);
      float rim = smoothstep(0.010, 0.0, y - uv.y) * facing;
      col = c + lightCol * rim * mix(0.22, 0.38, day) * (1.0 - depth * 0.5);
    }
    // Mist sits in each valley.
    col = mix(col, hor, smoothstep(0.035, 0.0, abs(uv.y - (base - 0.05))) * 0.10 * (1.0 - fi * 0.18));
    if (i == 3) { frontY = y; frontX = x; }
  }

  // Pines along the nearest ridge, and a cabin with its window lit.
  float tx = frontX * 46.0;
  float tid = floor(tx);
  float has = step(0.55, h1(tid * 3.7));
  float th = (0.022 + 0.02 * h1(tid * 1.3)) * has;
  float tree = frontY + th * (1.0 - abs(fract(tx) - 0.5) * 2.0);
  vec3 front = mix(vec3(0.040, 0.038, 0.078), vec3(0.56, 0.62, 0.73), day) * 0.92;
  if (uv.y < tree && uv.y >= frontY) col = front;
  float cabinX = 0.86 * asp;
  float cx = p.x - cabinX;
  float cabinBase = ridge(cabinX + uPar.x * 0.048, 51.9, 0.435, 0.051, 3.7);
  if (abs(cx) < 0.018 && uv.y > cabinBase - 0.01 && uv.y < cabinBase + 0.018 - abs(cx) * 0.4) col = front * 0.9;
  float win = step(abs(cx - 0.004), 0.0035) * step(abs(uv.y - cabinBase - 0.004), 0.0035);
  float flick = 0.85 + 0.15 * sin(uTime * 3.1) * sin(uTime * 1.7);
  col = mix(col, mix(vec3(1.0, 0.78, 0.42), uViolet, 0.25) * flick, win * (1.0 - day * 0.8));

  outColor = vec4(col, 1.0);
}`;

export interface Landscape {
  /** Pointer in 0..1 (y up), or null when it leaves. */
  setPointer(x: number | null, y?: number): void;
  setDark(dark: boolean, instant?: boolean): void;
  setViolet(rgb: [number, number, number]): void;
  resize(): void;
  frame(timeMs: number): void;
  dispose(): void;
}

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const s = gl.createShader(type);
  if (!s) throw new Error("createShader failed");
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "compile failed");
  return s;
}

/** Null when WebGL2 or the shader is unavailable: the caller keeps its fallback. */
export function createLandscape(canvas: HTMLCanvasElement, pixel: number): Landscape | null {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "low-power" });
  if (!gl) return null;
  let prog: WebGLProgram;
  try {
    prog = gl.createProgram() as WebGLProgram;
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? "link failed");
  } catch (err) {
    console.warn("landscape: shader failed, keeping the fallback", err);
    return null;
  }
  gl.useProgram(prog);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  // One triangle that covers the screen.
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "aPos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = {
    res: gl.getUniformLocation(prog, "uRes"),
    time: gl.getUniformLocation(prog, "uTime"),
    day: gl.getUniformLocation(prog, "uDay"),
    light: gl.getUniformLocation(prog, "uLight"),
    par: gl.getUniformLocation(prog, "uPar"),
    violet: gl.getUniformLocation(prog, "uViolet"),
  };
  const home = { x: 0.8, y: 0.84 };
  const st = { day: 0, dayTo: 0, lx: home.x, ly: home.y, tx: home.x, ty: home.y, px: 0, ptx: 0 };
  gl.uniform3f(U.violet, 0.6, 0.48, 1);

  const resize = () => {
    const w = Math.max(1, Math.round(canvas.clientWidth / pixel));
    const h = Math.max(1, Math.round(canvas.clientHeight / pixel));
    canvas.width = w;
    canvas.height = h;
    gl.viewport(0, 0, w, h);
    gl.uniform2f(U.res, w, h);
  };
  resize();
  let lastT = -1;
  return {
    setPointer(x, y) {
      if (x === null) {
        st.tx = home.x;
        st.ty = home.y;
        st.ptx = 0;
        return;
      }
      // The light leans toward the pointer, staying in the sky.
      st.tx = home.x + (x - home.x) * 0.35;
      st.ty = Math.max(0.74, home.y + ((y ?? home.y) - home.y) * 0.25);
      st.ptx = x - 0.5;
    },
    setDark(dark, instant) {
      st.dayTo = dark ? 0 : 1;
      if (instant) st.day = st.dayTo;
    },
    setViolet(rgb) {
      gl.uniform3f(U.violet, rgb[0] / 255, rgb[1] / 255, rgb[2] / 255);
    },
    resize,
    frame(t) {
      const dt = lastT < 0 ? 0.016 : Math.min(0.1, (t - lastT) / 1000);
      lastT = t;
      // Sunrise and nightfall take about a second, in step with the theme toggle.
      const k = 1 - Math.exp(-dt * 4.5);
      st.day += (st.dayTo - st.day) * k;
      const m = 1 - Math.exp(-dt * 3);
      st.lx += (st.tx - st.lx) * m;
      st.ly += (st.ty - st.ly) * m;
      st.px += (st.ptx - st.px) * m;
      gl.uniform1f(U.time, t / 1000);
      gl.uniform1f(U.day, st.day);
      gl.uniform2f(U.light, st.lx, st.ly);
      gl.uniform2f(U.par, st.px, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      gl.deleteBuffer(buf);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(prog);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
