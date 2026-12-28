/**
 * The world: one valley, travelled over one night's work. A raymarched heightfield drawn at a low
 * resolution and finished with ordered dithering and a posterized palette, so it reads as pixel
 * art in the mark's language while keeping real depth (fog, moonlight, a river that mirrors the
 * sky). The page's scroll is the journey: `progress` moves the camera down the valley; `dusk`,
 * `aurora`, `flies` and `dawn` are the chapters (set by the page from the section in view).
 * Dark theme: dusk -> night -> sunrise. Light theme: the day shift, morning -> golden hour.
 */

const VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform float uProg;
uniform float uDay;
uniform vec2 uPtr;
uniform float uAurora;
uniform float uFlies;
uniform float uDawn;
uniform vec3 uViolet;
out vec4 outColor;

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
const mat2 ROT = mat2(1.6, 1.2, -1.2, 1.6);
float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) { v += a * noise(p); p = ROT * p; a *= 0.5; }
  return v;
}
float fbm3(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) { v += a * noise(p); p = ROT * p; a *= 0.5; }
  return v;
}

// The valley winds along -z; the river follows pathX.
float pathX(float z) { return sin(z * 0.035) * 10.0 + sin(z * 0.013 + 1.3) * 16.0; }

float terrainAt(vec2 xz, bool detail) {
  float h = (detail ? fbm(xz * 0.04) : fbm3(xz * 0.04)) * 26.0;
  float rr = 1.0 - abs(noise(xz * 0.07) * 2.0 - 1.0);
  h += rr * rr * 5.0;
  float d = abs(xz.x - pathX(xz.y));
  float valley = smoothstep(3.0, 30.0, d);
  return h * mix(0.12, 1.0, valley) - 3.0;
}

const float WATER = -1.4;

vec3 skyColor(vec3 rd, vec3 L, float night, float dawn) {
  float up = clamp(rd.y, 0.0, 1.0);
  // Night: violet-black; day: pale blue; dawn/golden hour warms the horizon.
  vec3 zenith = mix(vec3(0.62, 0.77, 0.95), vec3(0.020, 0.020, 0.050), night);
  vec3 horizon = mix(vec3(0.93, 0.90, 0.86), vec3(0.11, 0.09, 0.22), night);
  vec3 warm = mix(vec3(1.0, 0.70, 0.45), vec3(0.98, 0.55, 0.42), night);
  horizon = mix(horizon, warm, dawn * (1.0 - up));
  vec3 c = mix(horizon, zenith, pow(up, 0.55));
  float s = max(dot(rd, L), 0.0);
  vec3 lc = mix(vec3(1.0, 0.92, 0.75), vec3(0.85, 0.85, 1.0), night * (1.0 - dawn));
  c += lc * pow(s, 18.0) * 0.35 + lc * pow(s, 900.0) * 2.0;
  return c;
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  float night = 1.0 - uDay;
  float dawn = uDawn;

  // The camera travels down the valley with the scroll, high at the start, low through the
  // night, rising again at dawn; the pointer turns the head a little.
  float z = -uProg * 300.0;
  float alt = mix(20.0, 7.0, smoothstep(0.0, 0.35, uProg)) + smoothstep(0.75, 1.0, uProg) * 10.0;
  vec3 ro = vec3(pathX(z) + uPtr.x * 2.0, 0.0, z);
  ro.y = max(terrainAt(ro.xz, false), WATER) + alt;
  vec3 ta = vec3(pathX(z - 40.0), ro.y - alt * 0.45 + uPtr.y * 2.0, z - 40.0);
  vec3 fw = normalize(ta - ro);
  vec3 rt = normalize(cross(fw, vec3(0.0, 1.0, 0.0)));
  vec3 up = cross(rt, fw);
  vec3 rd = normalize(uv.x * rt + uv.y * up + 1.6 * fw);

  // The light: the moon at night, the sun by day, low and warm at dawn / golden hour.
  vec3 L = normalize(mix(vec3(-0.35, 0.42, -1.0), vec3(0.25, 0.12 + 0.08 * (1.0 - dawn), -1.0), dawn));

  // March the heightfield.
  float t = 0.5;
  bool hit = false;
  for (int i = 0; i < 96; i++) {
    vec3 p = ro + rd * t;
    float h = p.y - terrainAt(p.xz, t < 60.0);
    if (h < 0.002 * t) { hit = true; break; }
    t += max(0.38 * h, 0.012 * t);
    if (t > 240.0) break;
  }

  vec3 col;
  vec3 sky = skyColor(rd, L, night, dawn);
  // The river: a mirror below the waterline.
  float tw = rd.y < 0.0 ? (WATER - ro.y) / rd.y : -1.0;
  bool water = tw > 0.0 && (!hit || tw < t);
  if (water) {
    vec3 p = ro + rd * tw;
    vec3 rr = reflect(rd, vec3(0.0, 1.0, 0.0));
    float ripple = noise(p.xz * vec2(0.6, 2.2) + vec2(0.0, uTime * 0.6));
    // Water mirrors the sky, darker by day so it never blows out.
    col = skyColor(rr, L, night, dawn) * mix(0.42, 0.55, night);
    // A glitter path toward the light, fading with distance (no zebra on small far patches).
    col += mix(vec3(1.0, 0.9, 0.7), vec3(0.85, 0.85, 1.0), night) * pow(max(dot(rr, L), 0.0), 60.0) * (0.6 + ripple) * 0.8 * exp(-tw * 0.012) * mix(0.5, 1.0, night) * (1.0 - dawn * 0.75);
    t = tw;
  } else if (hit) {
    vec3 p = ro + rd * t;
    vec2 e = vec2(0.15, 0.0);
    vec3 n = normalize(vec3(terrainAt(p.xz - e.xy, true) - terrainAt(p.xz + e.xy, true), 2.0 * e.x, terrainAt(p.xz - e.yx, true) - terrainAt(p.xz + e.yx, true)));
    float dif = clamp(dot(n, L), 0.0, 1.0);
    float sky_ = clamp(0.5 + 0.5 * n.y, 0.0, 1.0);
    // Grass in the valley, rock on steep slopes, a little snow on the tops by day.
    vec3 grass = mix(vec3(0.34, 0.45, 0.30), vec3(0.05, 0.06, 0.10), night);
    vec3 rock = mix(vec3(0.46, 0.44, 0.48), vec3(0.08, 0.075, 0.13), night);
    vec3 alb = mix(rock, grass, smoothstep(0.55, 0.8, n.y));
    alb = mix(alb, mix(vec3(0.92), vec3(0.32, 0.32, 0.42), night), smoothstep(16.0, 20.0, p.y) * smoothstep(0.6, 0.9, n.y));
    // Forest: dark speckle on the lower slopes.
    float forest = step(0.55, noise(p.xz * 1.7)) * smoothstep(9.0, 2.0, p.y) * smoothstep(0.7, 0.85, n.y);
    alb = mix(alb, alb * 0.45, forest);
    vec3 lc = mix(vec3(1.0, 0.86, 0.66), vec3(0.55, 0.55, 0.85), night * (1.0 - dawn * 0.6));
    col = alb * (lc * dif * mix(1.1, 0.75, night) + sky * sky_ * 0.35);
  } else {
    col = sky;
  }

  // Atmosphere: distance fog toward the horizon colour, plus a low valley mist.
  // Day haze is thicker than night fog: the valley falls away into pale air behind the copy.
  float fog = 1.0 - exp(-t * mix(0.013, 0.009, night));
  vec3 fogCol = skyColor(normalize(vec3(rd.x, 0.02, rd.z)), L, night, dawn);
  col = mix(col, fogCol, (hit || water) ? fog : 0.0);
  float mist = exp(-max(0.0, (ro + rd * min(t, 200.0)).y - WATER) * 0.35) * smoothstep(20.0, 80.0, t);
  col = mix(col, fogCol * 1.05, mist * 0.35);

  // Sky details only where no ground is in front.
  if (!hit && !water) {
    // Stars come and go at night.
    vec2 sp = floor(vec2(atan(rd.x, -rd.z), rd.y) * 260.0);
    float s = hash(sp);
    float tw2 = 0.5 + 0.5 * sin(uTime * (0.6 + s * 2.0) + s * 60.0);
    col += vec3(step(0.985, s) * tw2 * smoothstep(0.02, 0.18, rd.y) * night * (1.0 - dawn) * 0.9);
    // Aurora for the voice chapter: soft violet-green curtains that ripple like a waveform.
    if (uAurora > 0.001 && rd.y > 0.0) {
      float band = 0.0;
      for (int k = 0; k < 3; k++) {
        float fk = float(k);
        float y = 0.05 + fk * 0.045 + 0.03 * sin(rd.x * 6.0 + uTime * 0.5 + fk) + 0.025 * fbm3(vec2(rd.x * 3.0 + uTime * 0.1, fk));
        // Curtains: bright at the lower edge, fading upward.
        float dy = rd.y - y;
        band += smoothstep(-0.01, 0.0, dy) * exp(-max(dy, 0.0) * 22.0) * (0.55 + 0.45 * sin(rd.x * 40.0 + uTime * 2.0 + fk * 3.0));
      }
      col += mix(vec3(0.35, 0.95, 0.70), uViolet, 0.55 + 0.45 * sin(rd.x * 2.0)) * band * 0.6 * uAurora * night;
    }
  }

  // Lights in the valley: the places where work is happening (a window, a lamp by the water).
  for (int k = 0; k < 7; k++) {
    float fk = float(k);
    float lz = -30.0 - fk * 42.0;
    vec3 lp = vec3(pathX(lz) + (mod(fk, 2.0) * 2.0 - 1.0) * 6.5, 0.0, lz);
    lp.y = max(terrainAt(lp.xz, false), WATER) + 0.9;
    vec3 v = lp - ro;
    float along = dot(v, rd);
    if (along > 0.0 && along < t + 1.0) {
      float d = length(v - rd * along);
      float flick = 0.85 + 0.15 * sin(uTime * 3.0 + fk);
      col += mix(vec3(1.0, 0.72, 0.40), uViolet, mod(fk, 3.0) == 0.0 ? 0.7 : 0.15) * exp(-d * d * 14.0 / (0.02 * along + 0.3)) * flick * mix(0.25, 1.2, night);
    }
  }

  // Fireflies for the sub-agents chapter: lights that drift apart and come back together.
  if (uFlies > 0.001) {
    for (int k = 0; k < 18; k++) {
      float fk = float(k);
      float a = fk * 2.39996 + uTime * 0.25;
      float spread = (0.5 + 0.5 * sin(uTime * 0.4)) * 7.0 + 1.0;
      vec3 fp = ro + fw * (14.0 + mod(fk * 3.7, 10.0)) + rt * cos(a) * spread + up * (sin(a * 1.3) * spread * 0.45 - 2.0);
      vec3 v = fp - ro;
      float along = dot(v, rd);
      float d = length(v - rd * along);
      col += mix(vec3(0.95, 0.85, 0.45), uViolet, step(0.66, fract(fk * 0.37))) * exp(-d * d * 120.0) * uFlies * (0.6 + 0.4 * sin(uTime * 4.0 + fk));
    }
  }

  // Pixel-art finish: ordered (Bayer 4x4) dithering into a posterized palette.
  int bx = int(mod(gl_FragCoord.x, 4.0));
  int by = int(mod(gl_FragCoord.y, 4.0));
  int idx = bx + by * 4;
  float bayer[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
  float levels = 12.0;
  col = pow(clamp(col, 0.0, 1.0), vec3(1.0 / 1.1));
  col = floor(col * levels + bayer[idx] / 16.0) / levels;
  outColor = vec4(col, 1.0);
}`;

export interface WorldState {
  progress: number;
  aurora: number;
  flies: number;
  dawn: number;
}

export interface World {
  /** CSS pixels per world pixel; larger is cheaper. */
  setPixel(px: number): void;
  set(s: Partial<WorldState>): void;
  setPointer(x: number, y: number): void;
  setDay(day: boolean, instant?: boolean): void;
  setViolet(rgb: [number, number, number]): void;
  resize(): void;
  frame(timeMs: number): void;
  dispose(): void;
}

/**
 * Null when WebGL2 is unavailable, the GPU is emulated in software (SwiftShader, llvmpipe: the
 * raymarch would run on the CPU and block the page), or the shader fails. The caller then keeps
 * the page's own illustrated landscapes. The shader compiles in parallel where the browser
 * supports it (KHR_parallel_shader_compile), so the page is never blocked waiting for it.
 * `pixel` is the CSS size of one world pixel.
 */
export async function createWorld(canvas: HTMLCanvasElement, pixel: number): Promise<World | null> {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "low-power" });
  if (!gl) return null;
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const renderer = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  if (/swiftshader|llvmpipe|software|basic render/i.test(renderer)) {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return null;
  }
  let prog: WebGLProgram;
  try {
    prog = gl.createProgram() as WebGLProgram;
    const vs = gl.createShader(gl.VERTEX_SHADER) as WebGLShader;
    const fs = gl.createShader(gl.FRAGMENT_SHADER) as WebGLShader;
    gl.shaderSource(vs, VERT);
    gl.shaderSource(fs, FRAG);
    gl.compileShader(vs);
    gl.compileShader(fs);
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    const par = gl.getExtension("KHR_parallel_shader_compile");
    if (par) {
      // Poll without blocking until the driver has finished (capped: a stuck driver falls
      // through to the blocking status check below instead of waiting forever).
      const until = performance.now() + 5000;
      while (!gl.getProgramParameter(prog, par.COMPLETION_STATUS_KHR) && performance.now() < until) {
        await new Promise((r) => setTimeout(r, 16));
      }
    }
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getShaderInfoLog(fs) || gl.getProgramInfoLog(prog) || "link failed");
    }
  } catch (err) {
    console.warn("world: shader failed, keeping the page's own landscapes", err);
    return null;
  }
  gl.useProgram(prog);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "aPos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const u = (n: string) => gl.getUniformLocation(prog, n);
  const U = {
    res: u("uRes"), time: u("uTime"), prog: u("uProg"), day: u("uDay"), ptr: u("uPtr"),
    aurora: u("uAurora"), flies: u("uFlies"), dawn: u("uDawn"), violet: u("uViolet"),
  };
  gl.uniform3f(U.violet, 0.6, 0.48, 1);
  // Targets and eased values: chapters blend, the camera glides.
  const to: WorldState = { progress: 0, aurora: 0, flies: 0, dawn: 0 };
  const cur: WorldState = { ...to };
  const ptr = { x: 0, y: 0, cx: 0, cy: 0 };
  const day = { to: 0, cur: 0 };

  let px = pixel;
  const resize = () => {
    gl.useProgram(prog);
    const w = Math.max(1, Math.round(canvas.clientWidth / px));
    const h = Math.max(1, Math.round(canvas.clientHeight / px));
    canvas.width = w;
    canvas.height = h;
    gl.viewport(0, 0, w, h);
    gl.uniform2f(U.res, w, h);
  };
  resize();
  let last = -1;
  return {
    setPixel(n) {
      px = n;
      resize();
    },
    set(s) {
      Object.assign(to, s);
    },
    setPointer(x, y) {
      ptr.x = x;
      ptr.y = y;
    },
    setDay(d, instant) {
      day.to = d ? 1 : 0;
      if (instant) day.cur = day.to;
    },
    setViolet(rgb) {
      gl.uniform3f(U.violet, rgb[0] / 255, rgb[1] / 255, rgb[2] / 255);
    },
    resize,
    frame(t) {
      if (gl.isContextLost()) return;
      // Own the GL state every frame: nothing else bound to this context can hijack the draw.
      gl.useProgram(prog);
      gl.bindVertexArray(vao);
      // A canvas created before layout settled (1 x 1) is sized as soon as it has a box.
      if (canvas.width <= 1 && canvas.clientWidth > 1) resize();
      // Time can step backwards (the first still is drawn at 30 s, the animation then starts
      // from the real clock). A negative step would make the easing explode to Infinity and
      // the uniforms NaN, which draws a black world, so the step never goes below zero.
      const dt = last < 0 ? 0.016 : Math.max(0, Math.min(0.1, (t - last) / 1000));
      last = t;
      const k = (rate: number) => 1 - Math.exp(-dt * rate);
      cur.progress += (to.progress - cur.progress) * k(6);
      cur.aurora += (to.aurora - cur.aurora) * k(1.5);
      cur.flies += (to.flies - cur.flies) * k(1.5);
      cur.dawn += (to.dawn - cur.dawn) * k(1.2);
      day.cur += (day.to - day.cur) * k(4.5);
      ptr.cx += (ptr.x - ptr.cx) * k(2.5);
      ptr.cy += (ptr.y - ptr.cy) * k(2.5);
      // A value that is not a number never survives a frame: it snaps to its target.
      for (const key of ["progress", "aurora", "flies", "dawn"] as const) {
        if (!Number.isFinite(cur[key])) cur[key] = to[key];
      }
      if (!Number.isFinite(ptr.cx) || !Number.isFinite(ptr.cy)) {
        ptr.cx = ptr.x;
        ptr.cy = ptr.y;
      }
      gl.uniform1f(U.time, t / 1000);
      gl.uniform1f(U.prog, cur.progress);
      gl.uniform1f(U.aurora, cur.aurora);
      gl.uniform1f(U.flies, cur.flies);
      gl.uniform1f(U.dawn, cur.dawn);
      gl.uniform1f(U.day, day.cur);
      gl.uniform2f(U.ptr, ptr.cx, ptr.cy);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      // Free what this world made, but keep the context alive: the same canvas element may be
      // reused by the next world (a remount keeps the DOM node), and a lost context would stay dead.
      gl.deleteBuffer(buf);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(prog);
    },
  };
}
