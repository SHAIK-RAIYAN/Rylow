import fs from "node:fs/promises";
import {
  type ComposerState,
  createWave,
  type InputEvent,
  type Line,
  type RenderCtx,
  renderVoiceWave,
  type WaveState,
  waveAdvance,
  waveClose,
  waveDone,
  waveFeed,
  waveFinalize,
  waveRestart,
} from "@rylow/tui";
import { loadVoice, type VoiceLoadResult, type VoiceModule } from "../../runtime/voice-loader.js";
import { type HoldEffect, HoldSpace, type HoldTimers } from "./hold-space.js";
import { describeVoiceError, formatMb, formatSpeed, type VoiceErrorLike } from "./messages.js";
import { installVoiceRuntime } from "./runtime-installer.js";

type Voice = VoiceModule;
type VoiceSession = ReturnType<Voice["createVoiceSession"]>;
type VoiceStatus = Awaited<ReturnType<Voice["voiceStatusAsync"]>>;
type Vocabulary = Awaited<ReturnType<Voice["buildVocabulary"]>>;
type FinalMeta = import("@rylow/voice").FinalMeta;

/** What the person has chosen (settings `voice.*`). */
export interface VoiceSettings {
  enabled: boolean;
  holdToTalk: boolean;
  engine: "local" | "deepgram";
  profile: "light" | "standard" | "quality";
  language: "en" | "en-IN" | "en-GB" | "en-US";
  device: string;
  correction: boolean;
  customTerms: readonly string[];
}

/** What the screen shows; the controller changes it in place, the reducer reads it. */
export interface VoiceUiState {
  phase: "idle" | "starting" | "listening" | "transcribing" | "setup";
  /** hold: Space is down; toggle: Ctrl+Space or /voice. */
  mode: "hold" | "toggle";
  /** The last few loudness samples, newest last. Empty when motion is off. */
  levels: number[];
  /** What was heard so far (gray, at the cursor). */
  partial: string;
  /** Setup progress: one line, plus Esc hint. */
  progress?: { text: string; cancellable: boolean } | undefined;
  error?: { title: string; hint: string } | undefined;
  /** The waveform above the composer (listening, finalizing and its short collapse). */
  wave?: WaveState | undefined;
}

export interface VoiceHost {
  workspaceRoot: string;
  rylowHome: string;
  settings(): VoiceSettings;
  composer(): ComposerState;
  /** Coalesced redraw. */
  render(): void;
  now(): number;
  /** A short message above the status line. */
  notice(text: string, ms: number): void;
  /** Plain and screen-reader output: one line into the transcript. */
  announce(text: string): void;
  plain: boolean;
  /** The meter moves only with full motion. */
  animated(): boolean;
  /** `now` is the animation clock's monotonic time (absent in simple hosts). */
  startTicker(id: string, ms: number, tick: (now?: number) => boolean): void;
  /** Waveform mode: absent means the old level meter. "off" shows only the text row. */
  waveMode?: (() => "full" | "reduced" | "off") | undefined;
  /** The render context the wave is drawn with (width, rows, caps); enables the byte governor. */
  waveCtx?: (() => RenderCtx) | undefined;
  /** The terminal has focus (a blurred window gets no animation frames). Default true. */
  focused?: (() => boolean) | undefined;
  /** The animation clock's time (ms); default `performance.now()`. */
  clockNow?: (() => number) | undefined;
  stopTicker(id: string): void;
  /** Asks once; absent in plain output. */
  confirm?: ((title: string, yes: string, no: string) => Promise<boolean>) | undefined;
  saveSetting(key: string, value: unknown): Promise<void>;
  /** Ask the terminal for press and release reports. False when it has no kitty keyboard support. */
  setKeyReports(on: boolean): boolean;
  credentials(engine: string): Promise<string | undefined>;
  vocabularyExtras(): {
    modelIds: string[];
    projectName?: string | undefined;
    branch?: string | undefined;
    symbols?: string[] | undefined;
  };
  /** The screen allows starting by key: no popup, selector, approval, question or settings view. */
  canArm(): boolean;
  /** The screen allows starting with Ctrl+Space or /voice (no modal view open). */
  canStart(): boolean;
  loadVoice?: (() => Promise<VoiceLoadResult>) | undefined;
  installRuntime?: typeof installVoiceRuntime | undefined;
  timers?: HoldTimers | undefined;
}

export const METER_CELLS = 8;
/** The undo window for a corrected transcript. */
export const UNDO_MS = 5000;
const METER_MS = 50;
/** The waveform redraws at most this often: 30 fps, 10 Hz when reduced. */
const WAVE_MS = 33;
/**
 * Bandwidth governor: a wave frame is drawn only while the bytes it would write (changed rows) fit
 * this budget. A local terminal takes the full 30 fps (about 22 KB/s for a moving arch); slow
 * links (SSH, reduced motion) use the reduced budget. Collapse and finalize frames always draw.
 */
const WAVE_BYTES_PER_SEC = 32 * 1024;
const WAVE_REDUCED_BYTES_PER_SEC = 1200;
const WAVE_BURST_SEC = 0.3;
const WAVE_REDUCED_MS = 100;
/** How fast the held peak of the raw level fades between wave frames. */
const WAVE_PEAK_DECAY_MS = 120;
/** Rough size of the native runtime (sherpa-onnx plus the recorder), for the question. */
const RUNTIME_MB = 33;

type KeyEvent = Extract<InputEvent, { type: "key" }>;

interface Undo {
  raw: string;
  text: string;
  start: number;
  expiresAt: number;
}

export class VoiceController {
  readonly ui: VoiceUiState = { phase: "idle", mode: "hold", levels: [], partial: "" };
  private readonly hold: HoldSpace;
  private session: VoiceSession | undefined;
  private epoch = 0;
  private stopAfterStart = false;
  private errorEpoch = -1;
  private level = 0;
  private reports = false;
  private undo: Undo | undefined;
  private vocabulary: Vocabulary | undefined;
  private vocabTimer: ReturnType<typeof setTimeout> | undefined;
  private setupAbort: AbortController | undefined;
  private warming: Promise<void> | undefined;
  private lastStatus: VoiceStatus | undefined;
  private summary = "";
  private disposed = false;
  private voiceMod: Voice | undefined;
  /** Microphones found at the last refresh (settings list). */
  devices: Array<{ id: string; name: string }> = [];
  /** A Deepgram key is available (saved or in the environment). */
  deepgramKey = false;
  private missingBytes = 0;
  private modelsInstalled = false;

  constructor(private readonly host: VoiceHost) {
    this.hold = new HoldSpace({
      canArm: () => this.canHold(),
      onEffect: (e) => this.onHoldEffect(e),
      ...(host.timers ? { timers: host.timers } : {}),
    });
  }

  /** Voice input is switched on in the settings. */
  get enabled(): boolean {
    return this.s.enabled;
  }

  get active(): boolean {
    return this.ui.phase !== "idle";
  }

  get listening(): boolean {
    return this.ui.phase === "listening" || this.ui.phase === "starting";
  }

  private get s(): VoiceSettings {
    return this.host.settings();
  }

  private async load(): Promise<VoiceLoadResult> {
    const r = await (this.host.loadVoice ?? loadVoice)();
    if (r.ok) this.voiceMod = r.voice;
    return r;
  }

  // ------------------------------------------------------------------------------------------
  // Settings and warm-up

  /** Called at start and whenever a voice setting changes. */
  applySettings(): void {
    const s = this.s;
    if (!s.enabled) {
      this.cancel();
      this.hold.reset();
      this.setReports(false);
      this.ui.error = undefined;
      this.voiceMod?.shutdownVoice();
      return;
    }
    this.setReports(s.holdToTalk);
    this.scheduleVocabulary();
  }

  /** The terminal may learn it supports key reports after the probe. */
  retryReports(): void {
    if (this.s.enabled && this.s.holdToTalk) this.setReports(true);
  }

  private setReports(on: boolean): void {
    if (on === this.reports) return;
    if (on) {
      this.reports = this.host.setKeyReports(true);
    } else {
      this.host.setKeyReports(false);
      this.reports = false;
    }
  }

  /** Warms the engine in the background so the first hold is quick. Never throws. */
  warm(): Promise<void> {
    this.warming ??= this.doWarm().finally(() => {
      this.warming = undefined;
    });
    return this.warming;
  }

  private async doWarm(): Promise<void> {
    if (!this.s.enabled || this.s.engine !== "local") return;
    try {
      const r = await this.load();
      if (!r.ok) return;
      const status = await r.voice.voiceStatusAsync({ profile: this.s.profile });
      this.lastStatus = status;
      if (!status.engines.local.ready) return;
      await this.buildVocabularyNow(r.voice);
      await r.voice.prepareVoice({
        profile: this.s.profile,
        ...(this.vocabulary ? { vocabulary: this.vocabulary } : {}),
      });
    } catch {
      // Warming is a convenience; a real problem shows up when voice is used.
    }
  }

  /** Rebuilds the word list shortly after settings or the model change. */
  scheduleVocabulary(): void {
    if (this.vocabTimer) clearTimeout(this.vocabTimer);
    this.vocabTimer = setTimeout(() => {
      this.vocabTimer = undefined;
      void this.warm();
    }, 500);
    this.vocabTimer.unref?.();
  }

  private async buildVocabularyNow(voice: Voice): Promise<void> {
    const x = this.host.vocabularyExtras();
    this.vocabulary = await voice.buildVocabulary(this.host.workspaceRoot, {
      custom: [...this.s.customTerms],
      modelIds: x.modelIds,
      ...(x.projectName ? { projectName: x.projectName } : {}),
      ...(x.branch ? { branch: x.branch } : {}),
      ...(x.symbols ? { symbols: x.symbols } : {}),
    });
  }

  // ------------------------------------------------------------------------------------------
  // Keys

  /** Looks at every key before the app does. True: the key is used up. */
  handleKey(ev: KeyEvent): boolean {
    const s = this.s;
    if (ev.kind === "release") {
      if (s.enabled && s.holdToTalk && isPlainSpace(ev)) {
        this.hold.key({ kind: "release", isSpace: true, kitty: ev.kitty === true });
      }
      // A release is never typing.
      return true;
    }
    // First-time setup runs before voice is on; Esc must still cancel its download.
    if (!s.enabled && this.ui.phase !== "setup") return false;

    if (this.ui.error) {
      // Any key clears the last error row (the key itself still works).
      this.ui.error = undefined;
      this.host.render();
    }

    const ctrlOnly = ev.ctrl && !ev.alt && !ev.meta;
    if (ev.key === "char" && ev.text === " " && ctrlOnly) {
      if (ev.kind === "repeat") return true;
      if (this.listening || this.host.canStart()) void this.toggle().catch(() => undefined);
      return true;
    }
    // While setup only asks a question the selector owns Esc and Enter.
    const owns =
      this.active && (this.ui.phase !== "setup" || this.ui.progress?.cancellable === true);
    if (owns) {
      if (ev.key === "escape") {
        this.cancel();
        return true;
      }
      if (ev.key === "char" && ev.ctrl && ev.text === "c") {
        this.cancel();
        return true;
      }
      if (ev.key === "enter" && !ev.shift && !ev.alt && this.listening) {
        void this.stop();
        return true;
      }
    }
    if (ev.key === "char" && ev.ctrl && ev.text === "z" && !ev.alt && this.undoActive()) {
      this.restoreRaw();
      return true;
    }
    if (s.holdToTalk) {
      const used = this.hold.key({
        kind: ev.kind,
        isSpace: isPlainSpace(ev),
        kitty: ev.kitty === true,
      });
      return used.consumed;
    }
    return false;
  }

  private canHold(): boolean {
    if (!this.s.enabled || !this.s.holdToTalk || this.active || this.disposed) return false;
    return this.host.canArm();
  }

  private onHoldEffect(e: HoldEffect): void {
    switch (e.type) {
      case "removeSpaces":
        this.removeSpaces(e.count);
        return;
      case "insertSpaces":
        this.insertSpaces(e.count);
        return;
      case "start":
        void this.start("hold");
        return;
      case "stop":
        void this.stop();
        return;
      case "unreliable":
        this.host.notice(
          "Your terminal does not report key release. Use Ctrl+Space to talk.",
          5000,
        );
        return;
    }
  }

  private removeSpaces(count: number): void {
    const c = this.host.composer();
    const at = Math.min(c.cursor, c.buffer.length);
    let n = 0;
    while (n < count && at - n > 0 && c.buffer[at - n - 1] === " ") n++;
    if (n === 0) return;
    c.buffer = c.buffer.slice(0, at - n) + c.buffer.slice(at);
    c.cursor = at - n;
    this.host.render();
  }

  private insertSpaces(count: number): void {
    if (count <= 0) return;
    const c = this.host.composer();
    const at = Math.min(c.cursor, c.buffer.length);
    c.buffer = c.buffer.slice(0, at) + " ".repeat(count) + c.buffer.slice(at);
    c.cursor = at + count;
    c.historyIndex = -1;
    this.host.render();
  }

  // ------------------------------------------------------------------------------------------
  // Listening

  /** Ctrl+Space: start, or stop and keep the text. */
  async toggle(): Promise<void> {
    if (this.listening) return this.stop();
    if (this.ui.phase !== "idle") return;
    await this.start("toggle");
  }

  async start(mode: "hold" | "toggle"): Promise<void> {
    if (this.ui.phase !== "idle" || this.disposed) return;
    const s = this.s;
    if (!s.enabled) return;
    const epoch = ++this.epoch;
    this.ui.error = undefined;
    this.ui.mode = mode;
    this.ui.partial = "";
    this.stopAfterStart = false;
    this.ui.phase = "starting";
    if (mode === "toggle") this.hold.setBusy(true);
    this.host.render();

    const r = await this.load();
    if (epoch !== this.epoch) return;
    if (!r.ok) {
      this.fail(epoch, { code: "ENGINE_FAILED", message: r.reason, hint: r.hint, fatal: true });
      return;
    }
    const voice = r.voice;
    // First use, or something went missing since: set up instead of failing at the mic.
    if (s.engine === "local") {
      const status = await voice.voiceStatusAsync({ profile: s.profile });
      if (epoch !== this.epoch) return;
      this.lastStatus = status;
      if (!status.engines.local.ready && !status.ssh) {
        this.resetIdle();
        this.hold.end();
        await this.setup({ enable: false, notify: true });
        return;
      }
    } else if (!(await this.host.credentials(s.engine))) {
      this.fail(epoch, {
        code: "AUTH",
        message: "No Deepgram key",
        hint: "Add your key in /settings, Voice, Deepgram key.",
        fatal: true,
      });
      return;
    }

    const session = voice.createVoiceSession({
      engine: s.engine,
      profile: s.profile,
      language: s.language,
      credentials: (e) => this.host.credentials(e),
      postProcess: s.correction,
      ...(this.vocabulary ? { vocabulary: this.vocabulary } : {}),
      ...(s.device ? { deviceId: s.device } : {}),
    });
    this.session = session;
    this.wire(session, epoch);
    try {
      await session.start();
    } catch (e) {
      if (epoch !== this.epoch) return;
      const info = toInfo(e);
      this.fail(epoch, info);
      return;
    }
    if (epoch !== this.epoch) return;
    this.ui.phase = "listening";
    this.beginMeter();
    this.host.announce("Listening");
    this.host.render();
    if (this.stopAfterStart) await this.stop();
  }

  private wire(session: VoiceSession, epoch: number): void {
    const live = () => epoch === this.epoch;
    session.on("partial", (text) => {
      if (!live()) return;
      this.ui.partial = text;
      this.setGhost(text);
      this.host.render();
    });
    session.on("level", (v) => {
      if (live()) this.level = Math.max(this.level, v);
    });
    session.on("final", (text, meta) => {
      if (!live()) return;
      this.finish(epoch, text, meta as FinalMeta);
    });
    session.on("error", (e) => {
      if (!live()) return;
      if (e.fatal) this.fail(epoch, e);
      else this.host.notice(describeText(e), 5000);
    });
  }

  /** Release or Ctrl+Space again: finish and put the text in the prompt. Never submits. */
  async stop(): Promise<void> {
    if (this.ui.phase === "starting") {
      this.stopAfterStart = true;
      return;
    }
    if (this.ui.phase !== "listening") return;
    const epoch = this.epoch;
    const session = this.session;
    if (!session) return;
    this.ui.phase = "transcribing";
    if (this.ui.wave) waveFinalize(this.ui.wave, this.clockNow());
    else this.stopMeter();
    this.host.render();
    try {
      const text = await session.stop();
      if (epoch === this.epoch && this.ui.phase === "transcribing") {
        // The final event normally got here first; this covers a session that skipped it.
        this.finish(epoch, text, undefined);
      }
    } catch (e) {
      if (epoch === this.epoch) this.fail(epoch, toInfo(e));
    }
  }

  /** Esc: drop everything that was heard. */
  cancel(): void {
    if (this.ui.phase === "setup") {
      this.setupAbort?.abort();
      return;
    }
    if (this.ui.phase === "idle") return;
    this.epoch++;
    try {
      this.session?.cancel();
    } catch {
      // already closed
    }
    this.session = undefined;
    this.resetIdle(true);
    this.hold.end();
    this.host.announce("Voice cancelled");
    this.host.render();
  }

  private finish(epoch: number, text: string, meta: FinalMeta | undefined): void {
    if (epoch !== this.epoch || this.ui.phase === "idle") return;
    this.session = undefined;
    const inserted = this.insertFinal(text, meta);
    this.resetIdle();
    this.hold.end();
    if (inserted) this.host.announce(`Done. Inserted: ${text.trim()}`);
    else {
      this.host.notice("No speech heard", 2500);
      this.host.announce("No speech heard");
    }
    this.host.render();
  }

  private fail(epoch: number, e: VoiceErrorLike): void {
    if (epoch !== this.epoch || this.errorEpoch === epoch) return;
    this.errorEpoch = epoch;
    this.epoch++;
    try {
      this.session?.cancel();
    } catch {
      // already closed
    }
    this.session = undefined;
    this.resetIdle(true);
    this.hold.end();
    this.ui.error = describeVoiceError(e);
    this.host.announce(`Voice problem: ${describeText(e)}`);
    this.host.render();
  }

  /** Back to idle: no ghost text, no meter, hold-to-talk free again. */
  /** A modal view (approval, question, selector, settings) opens: no wave over it, at once. */
  dropForModal(): void {
    if (this.ui.phase === "listening") void this.stop().catch(() => undefined);
    if (this.ui.wave) {
      this.ui.wave = undefined;
      this.host.stopTicker("voice");
    }
  }

  private resetIdle(cancelled = false): void {
    this.ui.phase = "idle";
    this.ui.partial = "";
    this.ui.progress = undefined;
    this.ui.levels = [];
    const wave = this.ui.wave;
    if (wave && !this.disposed && wave.mode === "full" && (this.host.focused?.() ?? true)) {
      // The wave collapses over ~120 ms; its ticker stops itself when it is gone.
      waveClose(wave, this.clockNow(), cancelled);
    } else {
      this.stopMeter();
    }
    this.setGhost("");
    this.hold.setBusy(false);
  }

  private setGhost(text: string): void {
    if (this.host.plain) return;
    const c = this.host.composer();
    if (!text) {
      c.ghost = undefined;
      return;
    }
    c.ghost = `${this.leadingSpace(text) ? " " : ""}${text}`;
  }

  private leadingSpace(text: string): boolean {
    const c = this.host.composer();
    const before = c.buffer.slice(0, Math.min(c.cursor, c.buffer.length));
    return before.length > 0 && !/\s$/.test(before) && !/^[.,;:!?)\]}]/.test(text);
  }

  /** Puts the final text at the cursor. Returns false for "no speech". */
  private insertFinal(text: string, meta: FinalMeta | undefined): boolean {
    const t = text.trim();
    if (!t) return false;
    const c = this.host.composer();
    const at = Math.min(c.cursor, c.buffer.length);
    const space = this.leadingSpace(t) ? " " : "";
    const start = at + space.length;
    c.buffer = c.buffer.slice(0, at) + space + t + c.buffer.slice(at);
    c.cursor = start + t.length;
    c.historyIndex = -1;
    const raw = meta?.raw?.trim();
    this.undo =
      raw && raw !== t && this.s.correction
        ? { raw, text: t, start, expiresAt: this.host.now() + UNDO_MS }
        : undefined;
    if (this.undo) this.host.notice("Ctrl+Z puts back what you said, word for word", UNDO_MS);
    return true;
  }

  private undoActive(): boolean {
    const u = this.undo;
    if (!u) return false;
    if (this.host.now() > u.expiresAt) {
      this.undo = undefined;
      return false;
    }
    return true;
  }

  /** Ctrl+Z within 5 s, or /voice raw: the corrected text goes back to what the engine heard. */
  restoreRaw(): boolean {
    const u = this.undo;
    if (!u || this.host.now() > u.expiresAt) {
      this.undo = undefined;
      return false;
    }
    const c = this.host.composer();
    if (c.buffer.slice(u.start, u.start + u.text.length) !== u.text) {
      this.undo = undefined;
      return false;
    }
    c.buffer = c.buffer.slice(0, u.start) + u.raw + c.buffer.slice(u.start + u.text.length);
    c.cursor = u.start + u.raw.length;
    this.undo = undefined;
    this.host.notice("Back to what you said", 2000);
    this.host.render();
    return true;
  }

  // ------------------------------------------------------------------------------------------
  // Meter

  private clockNow(): number {
    return this.host.clockNow ? this.host.clockNow() : performance.now();
  }

  private beginWave(mode: "full" | "reduced"): void {
    const now = this.clockNow();
    const prev = this.ui.wave;
    let wave: WaveState;
    if (prev && prev.mode === mode && mode === "full") {
      // Starting again during the exit: the appear continues from what is on screen.
      wave = prev;
      waveRestart(wave, now);
    } else wave = createWave(now, mode);
    this.ui.wave = wave;
    this.ui.levels = [];
    this.level = 0;
    let last = wave.t;
    const rate = mode === "full" ? WAVE_BYTES_PER_SEC : WAVE_REDUCED_BYTES_PER_SEC;
    let bucket = rate * WAVE_BURST_SEC;
    let drawn: Line[] = [];
    this.host.startTicker("voice", mode === "full" ? WAVE_MS : WAVE_REDUCED_MS, (at) => {
      if (this.ui.wave !== wave) return false;
      const now = at ?? this.clockNow();
      const dt = Math.max(0, now - last);
      last = now;
      const before = wave.level;
      if (wave.stage === "live") {
        waveFeed(wave, this.level, now);
        this.level *= Math.exp(-dt / WAVE_PEAK_DECAY_MS);
      } else waveAdvance(wave, now);
      if (waveDone(wave)) {
        this.ui.wave = undefined;
        this.host.stopTicker("voice");
        return true;
      }
      if (wave.mode === "reduced" && !(wave.stage === "live" && wave.level !== before))
        return false;
      const ctx = this.host.waveCtx?.();
      if (!ctx) return true;
      bucket = Math.min(rate * WAVE_BURST_SEC, bucket + (rate * dt) / 1000);
      const next = renderVoiceWave(wave, ctx);
      const cost = bytesChanged(drawn, next);
      if (cost === 0) return false;
      if (wave.stage === "live" && bucket <= 0) return false;
      bucket -= cost;
      drawn = next;
      return true;
    });
  }

  private beginMeter(): void {
    const mode = this.host.plain ? "off" : this.host.waveMode?.();
    if (mode === "full" || mode === "reduced") {
      this.beginWave(mode);
      return;
    }
    if (this.host.plain || mode === "off" || !this.host.animated()) {
      this.ui.levels = [];
      return;
    }
    this.ui.levels = new Array<number>(METER_CELLS).fill(0);
    this.level = 0;
    // The one animation clock; at most 20 Hz.
    this.host.startTicker("voice", METER_MS, () => {
      if (this.ui.phase !== "listening") return false;
      this.ui.levels = [...this.ui.levels.slice(1), this.level];
      this.level *= 0.55;
      return true;
    });
  }

  private stopMeter(): void {
    this.ui.wave = undefined;
    this.host.stopTicker("voice");
    this.level = 0;
  }

  // ------------------------------------------------------------------------------------------
  // Setup

  /** `/voice setup`, or the first hold when something is missing. */
  async setup(opts: { enable: boolean; yes?: boolean; notify?: boolean }): Promise<string> {
    if (this.ui.phase === "setup") return "Setup is already running.";
    const s = this.s;
    const r = await this.load();
    if (!r.ok) {
      this.ui.error = { title: "Voice is not available", hint: r.reason };
      this.host.render();
      return r.reason;
    }
    const voice = r.voice;
    const abort = new AbortController();
    this.setupAbort = abort;
    this.ui.phase = "setup";
    this.ui.error = undefined;
    this.ui.progress = { text: "Checking voice", cancellable: false };
    this.host.render();
    const done = (message: string, error?: { title: string; hint: string }): string => {
      this.setupAbort = undefined;
      this.ui.phase = "idle";
      this.ui.progress = undefined;
      this.ui.error = error;
      if (opts.notify) this.host.notice(error ? `${error.title}. ${error.hint}` : message, 6000);
      this.host.render();
      return message;
    };

    try {
      let status = await voice.voiceStatusAsync({
        profile: s.profile,
        credentials: (e) => this.host.credentials(e),
      });
      this.lastStatus = status;
      if (status.ssh) {
        const e = { code: "SSH_NO_MIC", message: "SSH", hint: sshHint(status), fatal: true };
        return done(describeText(e), describeVoiceError(e));
      }
      const pv = status.recorder.candidates.find((c) => c.kind === "pvrecorder");
      const needRuntime = s.engine === "local" ? !status.runtime.sherpa : false;
      const needRecorder = !status.recorder.found && !(pv?.available ?? false);
      const installRuntimeNow = needRuntime || needRecorder;
      const needModels = s.engine === "local" && !status.models.allInstalled;

      if (installRuntimeNow || needModels) {
        const parts: string[] = [];
        if (installRuntimeNow) parts.push(`speech runtime about ${RUNTIME_MB} MB`);
        if (needModels) parts.push(`voice model about ${formatMb(status.models.missingBytes)}`);
        const question = `Voice needs a one-time download: ${parts.join(" and ")}.`;
        if (!opts.yes) {
          if (!this.host.confirm) {
            return done(`${question} Run /voice setup yes to continue.`);
          }
          this.ui.progress = undefined;
          this.host.render();
          const ok = await this.host.confirm(question, "Download", "Not now");
          if (!ok) return done("Voice setup cancelled. Run /voice setup any time.");
        }
      }

      if (installRuntimeNow) {
        this.ui.progress = { text: "Installing speech runtime", cancellable: true };
        this.host.render();
        const started = this.host.now();
        const tick = setInterval(() => {
          const sec = Math.round((this.host.now() - started) / 1000);
          this.ui.progress = { text: `Installing speech runtime · ${sec} s`, cancellable: true };
          this.host.render();
        }, 1000);
        tick.unref?.();
        const res = await (this.host.installRuntime ?? installVoiceRuntime)({
          dir: voice.runtimeDir(),
          signal: abort.signal,
        }).finally(() => clearInterval(tick));
        if (!res.ok) {
          return done(res.reason, { title: "Install failed", hint: res.reason });
        }
        voice.resetProbeCache();
        status = await voice.voiceStatusAsync({ profile: s.profile });
        this.lastStatus = status;
      }

      if (s.engine === "local" && !status.models.allInstalled) {
        this.ui.progress = { text: "Downloading voice model", cancellable: true };
        this.host.render();
        let lastDraw = 0;
        await voice.ensureModels(
          s.profile,
          (p) => {
            const now = this.host.now();
            if (now - lastDraw < 100 && p.phase === "download") return;
            lastDraw = now;
            if (p.phase === "verify" || p.phase === "extract") {
              this.ui.progress = { text: "Checking voice model", cancellable: true };
            } else {
              const pct =
                p.overallTotalBytes > 0
                  ? Math.floor((p.overallReceivedBytes / p.overallTotalBytes) * 100)
                  : 0;
              const speed = formatSpeed(p.bytesPerSec);
              this.ui.progress = {
                text: `Downloading voice model · ${pct}%${speed ? ` · ${speed}` : ""}`,
                cancellable: true,
              };
            }
            this.host.render();
          },
          { signal: abort.signal },
        );
        status = await voice.voiceStatusAsync({ profile: s.profile });
        this.lastStatus = status;
      }

      // The recorder must exist now (the install brings one on every supported platform).
      if (!status.recorder.found) {
        const e = {
          code: "NO_RECORDER",
          message: "No recorder",
          hint: status.recorder.hint ?? "",
          fatal: true,
        };
        return done(describeText(e), describeVoiceError(e));
      }

      if (s.engine === "local") {
        this.ui.progress = { text: "Warming up voice", cancellable: false };
        this.host.render();
        await this.buildVocabularyNow(voice).catch(() => undefined);
        await voice.prepareVoice({
          profile: s.profile,
          ...(this.vocabulary ? { vocabulary: this.vocabulary } : {}),
        });
      }
      this.summary = summarize(status, s);
      if (opts.enable || !s.enabled) await this.host.saveSetting("voice.enabled", true);
      this.applySettings();
      return done(
        s.holdToTalk
          ? "Voice is ready. Hold Space to talk."
          : "Voice is ready. Press Ctrl+Space to talk.",
      );
    } catch (e) {
      if (abort.signal.aborted || (e as Error).name === "AbortError") {
        return done("Cancelled. Run /voice setup to go on where it stopped.");
      }
      const err = toInfo(e);
      return done(describeText(err), describeVoiceError(err));
    }
  }

  // ------------------------------------------------------------------------------------------
  // Status

  /** `/voice`, `/voice on`, `/voice off`: switch voice input on or off (on needs it set up). */
  async setEnabled(want: boolean): Promise<string> {
    if (!want) {
      this.cancel();
      await this.host.saveSetting("voice.enabled", false);
      this.applySettings();
      return "Voice is off.";
    }
    if (this.enabled) return "Voice is already on.";
    await this.refreshStatus();
    if (this.summary !== "ready") {
      if (this.summary.startsWith("no microphone")) return `Voice cannot start: ${this.summary}.`;
      return this.setup({ enable: true });
    }
    await this.host.saveSetting("voice.enabled", true);
    this.applySettings();
    void this.warm();
    return this.s.holdToTalk
      ? "Voice is on. Hold Space to talk."
      : "Voice is on. Press Ctrl+Space to talk.";
  }

  /** Refreshes the status the settings rows read; never opens the microphone. */
  async refreshStatus(): Promise<void> {
    try {
      const r = await this.load();
      if (!r.ok) {
        this.summary = "unavailable";
        return;
      }
      const s = this.s;
      this.lastStatus = await r.voice.voiceStatusAsync({
        profile: s.profile,
        credentials: (e) => this.host.credentials(e),
        devices: true,
      });
      this.summary = summarize(this.lastStatus, s);
      this.deepgramKey = this.lastStatus.engines.deepgram.configured === true;
      this.missingBytes = this.lastStatus.models.missingBytes;
      this.modelsInstalled = this.lastStatus.models.allInstalled;
      this.devices = (this.lastStatus.recorder.devices ?? []).map((d) => ({
        id: d.id,
        name: d.name,
      }));
    } catch {
      this.summary = "unknown";
    }
  }

  /** What the models row shows. */
  modelsSummary(): string {
    if (!this.lastStatus) return "checking";
    return this.modelsInstalled ? "downloaded" : `${formatMb(this.missingBytes)} to download`;
  }

  /** Settings: download the models (and the runtime) now. */
  downloadModels(): Promise<string> {
    return this.setup({ enable: false, yes: true });
  }

  /** Settings: delete the downloaded models of every quality level. */
  async removeModels(): Promise<string> {
    const r = await this.load();
    if (!r.ok) return r.reason;
    this.cancel();
    r.voice.shutdownVoice();
    const dir = r.voice.modelsDir();
    const dirs = new Set<string>();
    for (const profile of ["light", "standard", "quality"] as const) {
      for (const m of r.voice.installedModels(profile, { dir })) {
        if (m.installed) dirs.add(m.dir);
      }
    }
    for (const d of dirs) await fs.rm(d, { recursive: true, force: true });
    const n = dirs.size;
    await this.refreshStatus();
    return n === 0
      ? "No models were downloaded."
      : `Removed ${n} model folder${n === 1 ? "" : "s"}.`;
  }

  /** One short word for the settings row. */
  statusSummary(): string {
    return this.summary || "checking";
  }

  statusLines(): string[] {
    const st = this.lastStatus;
    const s = this.s;
    if (!st) return ["Not checked yet. Run /voice status again in a moment."];
    const lines = [
      `Voice is ${s.enabled ? "on" : "off"}. Engine: ${s.engine === "local" ? "local (free, on this machine)" : "Deepgram (your key; audio leaves this machine)"}.`,
      `Quality: ${s.profile}. Hold Space: ${s.holdToTalk ? "on" : "off"}. Fix spoken code: ${s.correction ? "on" : "off"}.`,
      st.ready
        ? "Ready: runtime, models and a recorder are in place."
        : `Not ready: ${st.reasons.join(" ") || "setup has not run."}`,
    ];
    lines.push(
      `Runtime: ${st.runtime.sherpa ? "installed" : "missing"}. Recorder: ${st.recorder.found ? (st.recorder.kind ?? "found") : "none"}. Models: ${st.models.allInstalled ? "downloaded" : `${formatMb(st.models.missingBytes)} to download`}.`,
    );
    if (s.engine === "deepgram") {
      lines.push(`Deepgram: ${st.engines.deepgram.configured ? "key set" : "no key"}.`);
    }
    lines.push(
      this.reports
        ? "Keys: your terminal reports key release."
        : "Keys: your terminal does not report key release; holding Space uses key repeat.",
    );
    return lines;
  }

  dispose(): void {
    this.disposed = true;
    this.epoch++;
    if (this.vocabTimer) clearTimeout(this.vocabTimer);
    // A running runtime install or model download must not outlive the app.
    this.setupAbort?.abort();
    try {
      this.session?.cancel();
    } catch {
      // closed
    }
    this.stopMeter();
    this.hold.reset();
    if (this.reports) this.host.setKeyReports(false);
    this.reports = false;
  }
}

/** Bytes a repaint would write: every row of `next` that differs from `prev`. */
function bytesChanged(prev: Line[], next: Line[]): number {
  let bytes = 0;
  for (let i = 0; i < Math.max(prev.length, next.length); i++) {
    const a = prev[i];
    const b = next[i];
    const same =
      a !== undefined &&
      b !== undefined &&
      a.length === b.length &&
      a.every((s, k) => s.text === b[k]?.text && s.style === b[k]?.style);
    if (!same)
      bytes +=
        40 + (b ? b.reduce((n, s) => n + Buffer.byteLength(s.text) + (s.style ? 24 : 0), 0) : 0);
  }
  return bytes;
}

function isPlainSpace(ev: KeyEvent): boolean {
  return ev.key === "char" && ev.text === " " && !ev.ctrl && !ev.alt && !ev.meta;
}

function describeText(e: VoiceErrorLike): string {
  const d = describeVoiceError(e);
  return d.hint ? `${d.title}. ${d.hint}` : d.title;
}

function toInfo(e: unknown): VoiceErrorLike {
  const err = e as { code?: string; message?: string; hint?: string; retryAfterSec?: number };
  return {
    code: typeof err.code === "string" ? err.code : "ENGINE_FAILED",
    message: err.message ?? "Voice failed",
    hint: typeof err.hint === "string" ? err.hint : "",
    fatal: true,
    ...(err.retryAfterSec !== undefined ? { retryAfterSec: err.retryAfterSec } : {}),
  };
}

function sshHint(st: VoiceStatus): string {
  return st.recorder.hint ?? "Use Rylow on the machine that has the microphone, or forward audio.";
}

function summarize(st: VoiceStatus, s: VoiceSettings): string {
  if (st.ssh) return "no microphone (SSH)";
  if (s.engine === "deepgram") {
    if (!st.engines.deepgram.configured) return "needs a Deepgram key";
    return st.recorder.found ? "ready" : "needs a recorder";
  }
  if (!st.runtime.sherpa) return "needs setup";
  if (!st.models.allInstalled) return "needs the model";
  if (!st.recorder.found) return "needs a recorder";
  return "ready";
}
