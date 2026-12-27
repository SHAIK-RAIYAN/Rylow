import { type ComposerState, createComposerState, type InputEvent } from "@rylow/tui";
import {
  VoiceController,
  type VoiceHost,
  type VoiceSettings,
} from "../../src/interactive/voice/controller.js";
import type { VoiceLoadResult, VoiceModule } from "../../src/runtime/voice-loader.js";

type Listener = (...args: never[]) => void;

/** A voice session the test drives by hand. */
export class FakeSession {
  state = "idle";
  started = false;
  stopped = false;
  cancelled = false;
  startError: Error | undefined;
  private readonly ls = new Map<string, Set<Listener>>();
  constructor(readonly opts: Record<string, unknown>) {}
  on(event: string, fn: Listener): () => void {
    const set = this.ls.get(event) ?? new Set<Listener>();
    this.ls.set(event, set);
    set.add(fn);
    return () => set.delete(fn);
  }
  off(event: string, fn: Listener): void {
    this.ls.get(event)?.delete(fn);
  }
  emit(event: string, ...args: unknown[]): void {
    for (const fn of this.ls.get(event) ?? []) (fn as (...a: unknown[]) => void)(...args);
  }
  async start(): Promise<void> {
    if (this.startError) throw this.startError;
    this.started = true;
  }
  /** What stop() resolves with; the test may set a final to emit first. */
  finalText = "";
  finalMeta: Record<string, unknown> | undefined;
  async stop(): Promise<string> {
    this.stopped = true;
    this.emit("final", this.finalText, this.finalMeta ?? { raw: this.finalText, corrections: [] });
    return this.finalText;
  }
  cancel(): void {
    this.cancelled = true;
  }
}

export interface FakeStatus {
  ready: boolean;
  ssh: boolean;
  runtime: { sherpa: boolean };
  recorder: {
    found: boolean;
    kind?: string;
    hint?: string;
    candidates: Array<{ kind: string; available: boolean }>;
    devices?: Array<{ id: string; name: string }>;
  };
  models: { allInstalled: boolean; missingBytes: number };
  engines: {
    local: { ready: boolean };
    deepgram: { configured: boolean };
  };
  reasons: string[];
}

export function readyStatus(): FakeStatus {
  return {
    ready: true,
    ssh: false,
    runtime: { sherpa: true },
    recorder: {
      found: true,
      kind: "pvrecorder",
      candidates: [{ kind: "pvrecorder", available: true }],
      devices: [{ id: "0", name: "Built-in mic" }],
    },
    models: { allInstalled: true, missingBytes: 0 },
    engines: { local: { ready: true }, deepgram: { configured: false } },
    reasons: [],
  };
}

export function emptyStatus(): FakeStatus {
  return {
    ready: false,
    ssh: false,
    runtime: { sherpa: false },
    recorder: {
      found: false,
      hint: "Install ffmpeg.",
      candidates: [{ kind: "pvrecorder", available: false }],
    },
    models: { allInstalled: false, missingBytes: 452_000_000 },
    engines: { local: { ready: false }, deepgram: { configured: false } },
    reasons: ["The local speech runtime is missing."],
  };
}

export interface FakeVoice {
  module: VoiceModule;
  sessions: FakeSession[];
  status: FakeStatus;
  calls: string[];
  /** Called by ensureModels with the progress callback so a test can feed progress. */
  onEnsure:
    | ((progress: (p: unknown) => void, signal: AbortSignal | undefined) => Promise<void>)
    | undefined;
  onInstalled: (() => void) | undefined;
}

export function fakeVoice(initial: FakeStatus = readyStatus()): FakeVoice {
  const fv: FakeVoice = {
    sessions: [],
    status: initial,
    calls: [],
    onEnsure: undefined,
    onInstalled: undefined,
    module: undefined as never,
  };
  const m = {
    voiceStatusAsync: async () => {
      fv.calls.push("voiceStatus");
      return fv.status;
    },
    createVoiceSession: (opts: Record<string, unknown>) => {
      const s = new FakeSession(opts);
      fv.sessions.push(s);
      return s;
    },
    ensureModels: async (
      _p: string,
      progress: (p: unknown) => void,
      o?: { signal?: AbortSignal },
    ) => {
      fv.calls.push("ensureModels");
      await fv.onEnsure?.(progress, o?.signal);
      fv.status = {
        ...fv.status,
        models: { allInstalled: true, missingBytes: 0 },
        engines: { ...fv.status.engines, local: { ready: fv.status.runtime.sherpa } },
        ready: fv.status.runtime.sherpa && fv.status.recorder.found,
      };
      return { dir: "", dirs: {} };
    },
    prepareVoice: async () => {
      fv.calls.push("prepareVoice");
    },
    buildVocabulary: async (_root: string, extras: unknown) => {
      fv.calls.push("buildVocabulary");
      return { terms: [], files: [], extras };
    },
    shutdownVoice: () => {
      fv.calls.push("shutdownVoice");
    },
    resetProbeCache: () => {
      fv.calls.push("resetProbeCache");
    },
    runtimeDir: () => "C:/fake/voice-runtime",
    modelsDir: () => "C:/fake/models",
    installedModels: () => [],
  };
  fv.module = m as unknown as VoiceModule;
  return fv;
}

export const keyEv = (
  text: string | undefined,
  mods: Partial<Extract<InputEvent, { type: "key" }>> = {},
): Extract<InputEvent, { type: "key" }> => ({
  type: "key",
  key: "char",
  text,
  ctrl: false,
  alt: false,
  shift: false,
  meta: false,
  kind: "press",
  ...mods,
});

export const named = (key: string, mods: Partial<Extract<InputEvent, { type: "key" }>> = {}) =>
  keyEv(undefined, { key: key as never, ...mods });

export interface Rig {
  controller: VoiceController;
  host: VoiceHost;
  composer: ComposerState;
  settings: VoiceSettings;
  fv: FakeVoice;
  notices: string[];
  announced: string[];
  saved: Array<[string, unknown]>;
  clock: { t: number };
  reports: boolean[];
  tickers: Map<string, (now?: number) => boolean>;
  /** Terminal focus the host reports (default true). */
  focus: { value: boolean };
  allow: { arm: boolean; start: boolean };
  /** What the app does with a key: voice first, then the composer types a plain space. */
  press(ev: Extract<InputEvent, { type: "key" }>): boolean;
  confirms: string[];
  confirmAnswer: { value: boolean };
  installs: Array<{ dir: string }>;
  installResult: { value: { ok: true } | { ok: false; reason: string } };
}

export function makeRig(
  over: Partial<VoiceSettings> = {},
  status: FakeStatus = readyStatus(),
  extra: {
    plain?: boolean;
    animated?: boolean;
    noConfirm?: boolean;
    wave?: "full" | "reduced" | "off";
  } = {},
): Rig {
  const fv = fakeVoice(status);
  const composer = createComposerState();
  const settings: VoiceSettings = {
    enabled: true,
    holdToTalk: true,
    engine: "local",
    profile: "standard",
    language: "en",
    device: "",
    correction: true,
    customTerms: [],
    ...over,
  };
  const notices: string[] = [];
  const announced: string[] = [];
  const saved: Array<[string, unknown]> = [];
  const reports: boolean[] = [];
  const tickers = new Map<string, (now?: number) => boolean>();
  const focus = { value: true };
  const allow = { arm: true, start: true };
  const confirms: string[] = [];
  const confirmAnswer = { value: true };
  const installs: Array<{ dir: string }> = [];
  const installResult: Rig["installResult"] = { value: { ok: true } };
  const clock = { t: 1_000_000 };
  const host: VoiceHost = {
    workspaceRoot: "/work",
    rylowHome: "/home/.rylow",
    settings: () => settings,
    composer: () => composer,
    render: () => undefined,
    now: () => clock.t,
    notice: (t) => void notices.push(t),
    announce: (t) => void announced.push(t),
    plain: extra.plain === true,
    animated: () => extra.animated !== false,
    ...(extra.wave ? { waveMode: () => extra.wave as "full" | "reduced" | "off" } : {}),
    clockNow: () => clock.t,
    focused: () => focus.value,
    startTicker: (id, _ms, tick) => void tickers.set(id, tick),
    stopTicker: (id) => void tickers.delete(id),
    confirm: extra.noConfirm
      ? undefined
      : async (title) => {
          confirms.push(title);
          return confirmAnswer.value;
        },
    saveSetting: async (key, value) => {
      saved.push([key, value]);
      if (key === "voice.enabled") settings.enabled = value === true;
    },
    setKeyReports: (on) => {
      reports.push(on);
      return on;
    },
    credentials: async (engine) => (engine === "deepgram" ? "SECRET-KEY-123" : undefined),
    vocabularyExtras: () => ({ modelIds: ["claude-sonnet-5-5"], projectName: "proj" }),
    canArm: () => allow.arm,
    canStart: () => allow.start,
    loadVoice: async (): Promise<VoiceLoadResult> => ({ ok: true, voice: fv.module }),
    installRuntime: async (o) => {
      installs.push({ dir: o.dir });
      if (installResult.value.ok) {
        fv.status = {
          ...fv.status,
          runtime: { sherpa: true },
          recorder: {
            found: true,
            kind: "pvrecorder",
            candidates: [{ kind: "pvrecorder", available: true }],
          },
        };
      }
      return installResult.value;
    },
  };
  const controller = new VoiceController(host);
  const rig: Rig = {
    controller,
    host,
    composer,
    settings,
    fv,
    notices,
    announced,
    saved,
    clock,
    reports,
    tickers,
    focus,
    allow,
    confirms,
    confirmAnswer,
    installs,
    installResult,
    press(ev) {
      const used = controller.handleKey(ev);
      if (!used && ev.kind !== "release" && ev.key === "char" && ev.text === " ") {
        composer.buffer = `${composer.buffer.slice(0, composer.cursor)} ${composer.buffer.slice(composer.cursor)}`;
        composer.cursor += 1;
      }
      return used;
    },
  };
  return rig;
}
