/**
 * Blockwork: Rylow's pixel as a physical block. One WebGL2 program, one instanced draw call.
 * Every block has a `from` and a `to` position; `morph` (0..1) moves each block along an eased
 * arc, staggered by its seed, so building (0 -> 1) and undoing (1 -> 0) are the same motion run
 * either way. The pointer lifts and lights the blocks under it; a few blocks light up and fade on
 * their own. No library: matrices and shaders are here.
 */

export type Vec3 = [number, number, number];

export interface BlockSet {
  count: number;
  /** xyz per block. */
  from: Float32Array;
  to: Float32Array;
  /** Per block: seed in [0, 1) (stagger, blink phase) and kind (0 field, 1 violet, 2 solid ink). */
  meta: Float32Array;
  /** Block edge length in world units (1 = the grid step). */
  size: number;
  /** Height of the arc blocks travel along while moving. */
  lift: number;
  /** 0..1: how much the settled blocks swell like a slow sea. */
  swell: number;
  /** How many blocks light up on their own (0 none, ~0.14 a few). */
  blink: number;
  /** Ink strength of solid (kind 2) blocks: 0 keeps them quiet, ~0.9 prints them in full ink. */
  solid?: number;
  /** How far the pointer lens lifts blocks (default 0.85; lettering wants less). */
  lensLift?: number;
  camera: { eye: Vec3; target: Vec3; fov: number };
}

export interface Palette {
  ink: Vec3;
  bg: Vec3;
  violet: Vec3;
  dark: boolean;
}

export interface Blocks {
  setMorph(v: number): void;
  /** Pointer in normalized device coordinates (-1..1, y up); `on` false fades the lens out. */
  setPointer(x: number, y: number, on: boolean): void;
  /** Small camera orbit in radians around the target (yaw, pitch). */
  setOrbit(yaw: number, pitch: number): void;
  setPalette(p: Palette): void;
  resize(): void;
  frame(timeMs: number): void;
  dispose(): void;
}

const VERT = `#version 300 es
precision highp float;
in vec3 aPos;
in vec3 aNormal;
in vec3 aFrom;
in vec3 aTo;
in vec2 aMeta;
uniform mat4 uVP;
uniform float uMorph;
uniform float uTime;
uniform vec2 uPointer;
uniform float uLens;
uniform float uAspect;
uniform float uSize;
uniform float uLift;
uniform float uSwell;
uniform float uBlink;
uniform float uLensLift;
out vec3 vNormal;
out float vDepth;
out float vHot;
out float vKind;
out float vLit;
out float vSolid;

float hash(float n) { return fract(sin(n) * 43758.5453123); }

void main() {
  float seed = aMeta.x;
  // Each block starts later by its seed, so the build ripples instead of moving as one.
  float t = clamp(uMorph * 1.7 - seed * 0.7, 0.0, 1.0);
  float e = t < 0.5 ? 4.0 * t * t * t : 1.0 - pow(-2.0 * t + 2.0, 3.0) * 0.5;
  vec3 p = mix(aFrom, aTo, e);
  p.y += sin(3.14159265 * e) * uLift * (0.4 + seed);
  // A slow swell over the settled field.
  p.y += uSwell * e * (sin(p.x * 0.32 + uTime * 0.55) * 0.22 + sin(p.z * 0.45 - uTime * 0.4) * 0.16);

  // The pointer lens, measured on screen so it sits exactly under the cursor.
  vec4 c = uVP * vec4(p, 1.0);
  vec2 s = c.xy / c.w;
  vec2 dv = (s - uPointer) * vec2(uAspect, 1.0);
  float k = exp(-dot(dv, dv) / 0.03) * uLens * e;
  p.y += k * uLensLift;

  // Blocks that light up and fade on their own: each has its own slow cycle.
  float ph = hash(seed * 91.7 + 3.1);
  float cyc = uTime * 0.16 + ph * 9.0;
  float on = step(1.0 - uBlink, hash(floor(cyc) * 7.13 + seed * 131.0));
  float f = fract(cyc);
  float lit = on * smoothstep(0.0, 0.12, f) * (1.0 - smoothstep(0.35, 0.7, f)) * e;

  float grow = smoothstep(0.0, 0.25, t);
  // Field blocks keep their gaps; the mark's blocks (kind 1 and 2) are solid, edge to edge.
  float size = aMeta.y > 0.5 ? 0.985 : uSize;
  vec3 wp = p + aPos * size * grow * (1.0 + 0.12 * k);
  gl_Position = uVP * vec4(wp, 1.0);
  vNormal = aNormal;
  vDepth = gl_Position.w;
  vHot = k;
  vKind = aMeta.y;
  vSolid = step(1.5, aMeta.y);
  vLit = lit;
}`;

const FRAG = `#version 300 es
precision highp float;
in vec3 vNormal;
in float vDepth;
in float vHot;
in float vKind;
in float vLit;
in float vSolid;
uniform vec3 uInk;
uniform vec3 uBg;
uniform vec3 uViolet;
uniform vec2 uFog;
uniform vec2 uStrength;
uniform float uSolid;
out vec4 outColor;

void main() {
  vec3 L = normalize(vec3(-0.5, 0.85, 0.4));
  float diff = max(dot(vNormal, L), 0.0);
  // Tops catch the light, sides fall off: the blocks read as solid at low contrast.
  float shade = 0.28 + 0.72 * diff;
  // Solid blocks are lit from the front as well, so lettering reads in full ink.
  shade = mix(shade, 0.62 + 0.38 * max(diff, vNormal.z), vSolid);
  float amount = mix(uStrength.x, uStrength.y, vLit) * shade;
  // The mark is the subject: a firmer ink than the field.
  amount = mix(amount, mix(max(uStrength.x * 2.6, uSolid), max(uStrength.y, uSolid), vLit) * shade, vSolid);
  vec3 col = mix(uBg, uInk, amount);
  float violet = step(0.5, vKind) * (1.0 - vSolid);
  col = mix(col, uViolet, violet * (0.55 + 0.45 * diff));
  col = mix(col, uViolet, vHot * 0.8 * (0.45 + 0.55 * max(vNormal.y, 0.0)));
  // The mark stands far back but stays legible: it cuts through most of the fog.
  float fog = smoothstep(uFog.x, uFog.y, vDepth) * (1.0 - 0.75 * step(0.5, vKind));
  outColor = vec4(mix(col, uBg, fog), 1.0);
}`;

// A unit cube centred on the origin: 36 vertices, position + normal.
function cube(): Float32Array {
  const faces: [Vec3, Vec3, Vec3][] = [
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    [[-1, 0, 0], [0, 1, 0], [0, 0, -1]],
    [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
    [[0, -1, 0], [0, 0, -1], [1, 0, 0]],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
    [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
  ];
  const out: number[] = [];
  for (const [n, u, v] of faces) {
    const corner = (a: number, b: number) => [
      0.5 * n[0] + a * 0.5 * u[0] + b * 0.5 * v[0],
      0.5 * n[1] + a * 0.5 * u[1] + b * 0.5 * v[1],
      0.5 * n[2] + a * 0.5 * u[2] + b * 0.5 * v[2],
    ];
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) out.push(...corner(a, b), ...n);
  }
  return new Float32Array(out);
}

function perspective(fovDeg: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan((fovDeg * Math.PI) / 360);
  const nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}

function lookAt(eye: Vec3, target: Vec3): Float32Array {
  const z = norm([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
  const x = norm(cross([0, 1, 0], z));
  const y = cross(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1,
  ]);
}

function mul(a: Float32Array, b: Float32Array): Float32Array {
  const o = new Float32Array(16);
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + j] * b[i * 4 + k];
      o[i * 4 + j] = s;
    }
  return o;
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type);
  if (!s) throw new Error("createShader failed");
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader compile failed");
  return s;
}

/** Returns null when WebGL2 is unavailable or the program fails: callers show their fallback. */
export function createBlocks(canvas: HTMLCanvasElement, set: BlockSet, palette: Palette, maxDpr = 1.5): Blocks | null {
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: "low-power" });
  if (!gl) return null;
  let prog: WebGLProgram;
  try {
    prog = gl.createProgram() as WebGLProgram;
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? "link failed");
  } catch (err) {
    console.warn("blocks: WebGL program failed, using the fallback", err);
    return null;
  }
  gl.useProgram(prog);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);

  const buffer = (data: Float32Array, attrs: [string, number, number, number][], divisor: number) => {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    for (const [name, size, stride, offset] of attrs) {
      const loc = gl.getAttribLocation(prog, name);
      if (loc < 0) continue;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(loc, divisor);
    }
    return b;
  };
  const buffers = [
    buffer(cube(), [["aPos", 3, 24, 0], ["aNormal", 3, 24, 12]], 0),
    buffer(set.from, [["aFrom", 3, 12, 0]], 1),
    buffer(set.to, [["aTo", 3, 12, 0]], 1),
    buffer(set.meta, [["aMeta", 2, 8, 0]], 1),
  ];

  const u = (n: string) => gl.getUniformLocation(prog, n);
  const U = {
    vp: u("uVP"), morph: u("uMorph"), time: u("uTime"), pointer: u("uPointer"), lens: u("uLens"),
    aspect: u("uAspect"), size: u("uSize"), lift: u("uLift"), swell: u("uSwell"), blink: u("uBlink"),
    ink: u("uInk"), bg: u("uBg"), violet: u("uViolet"), fog: u("uFog"), strength: u("uStrength"),
    solid: u("uSolid"), lensLift: u("uLensLift"),
  };
  gl.uniform1f(U.solid, set.solid ?? 0);
  gl.uniform1f(U.lensLift, set.lensLift ?? 0.85);
  gl.uniform1f(U.size, set.size);
  gl.uniform1f(U.lift, set.lift);
  gl.uniform1f(U.swell, set.swell);
  gl.uniform1f(U.blink, set.blink);
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);

  let morph = 0;
  const pointer = { x: 0, y: 0, on: false, lx: 0, ly: 0, lens: 0 };
  // Orbit targets and their eased values: the camera glides, never jumps.
  const orbit = { yaw: 0, pitch: 0, y: 0, p: 0 };
  let aspect = 1;

  const applyPalette = (p: Palette) => {
    gl.uniform3fv(U.ink, p.ink.map((v) => v / 255));
    gl.uniform3fv(U.bg, p.bg.map((v) => v / 255));
    gl.uniform3fv(U.violet, p.violet.map((v) => v / 255));
    // Blocks stay quiet: a little ink in dark mode, a little more on white.
    gl.uniform2f(U.strength, p.dark ? 0.1 : 0.075, p.dark ? 0.5 : 0.38);
  };
  applyPalette(palette);

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    gl.viewport(0, 0, canvas.width, canvas.height);
    aspect = w / Math.max(1, h);
  };
  resize();

  const cam = set.camera;
  return {
    setMorph(v) {
      morph = v;
    },
    setPointer(x, y, on) {
      pointer.x = x;
      pointer.y = y;
      pointer.on = on;
    },
    setOrbit(a, b) {
      orbit.yaw = a;
      orbit.pitch = b;
    },
    setPalette: applyPalette,
    resize,
    frame(timeMs) {
      // The lens trails the pointer and fades in and out instead of snapping.
      pointer.lx += (pointer.x - pointer.lx) * 0.16;
      pointer.ly += (pointer.y - pointer.ly) * 0.16;
      pointer.lens += ((pointer.on ? 1 : 0) - pointer.lens) * 0.08;
      const rel: Vec3 = [cam.eye[0] - cam.target[0], cam.eye[1] - cam.target[1], cam.eye[2] - cam.target[2]];
      const r = Math.hypot(rel[0], rel[1], rel[2]);
      orbit.y += (orbit.yaw - orbit.y) * 0.05;
      orbit.p += (orbit.pitch - orbit.p) * 0.05;
      const a0 = Math.atan2(rel[0], rel[2]) + orbit.y;
      const b0 = Math.asin(rel[1] / r) + orbit.p;
      const eye: Vec3 = [
        cam.target[0] + r * Math.cos(b0) * Math.sin(a0),
        cam.target[1] + r * Math.sin(b0),
        cam.target[2] + r * Math.cos(b0) * Math.cos(a0),
      ];
      const vp = mul(perspective(cam.fov, aspect, 0.5, 200), lookAt(eye, cam.target));
      gl.uniformMatrix4fv(U.vp, false, vp);
      gl.uniform1f(U.morph, morph);
      gl.uniform1f(U.time, timeMs / 1000);
      gl.uniform2f(U.pointer, pointer.lx, pointer.ly);
      gl.uniform1f(U.lens, pointer.lens);
      gl.uniform1f(U.aspect, aspect);
      gl.uniform2f(U.fog, r * 0.9, r * 2.6);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, set.count);
    },
    dispose() {
      for (const b of buffers) gl.deleteBuffer(b);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(prog);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
