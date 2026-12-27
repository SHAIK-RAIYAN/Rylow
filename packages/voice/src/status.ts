import { installHint, isSshSession, isWsl, type Os, osOf } from "./capture/errors.js";
import {
  listInputDevices,
  listInputDevicesAsync,
  probeRecorders,
  probeRecordersAsync,
  type RecorderProbe,
} from "./capture/probe.js";
import type { AudioDevice, RecorderKind } from "./capture/types.js";
import { type InstalledModel, installedModels } from "./download.js";
import { IMPLEMENTED_CLOUD } from "./engine/cloud/index.js";
import { LocalEngine, sherpaInstallHint, sherpaResolvable, WorkerClient } from "./engine/local.js";
import { getModel, MODELS, type ModelEntry, PROFILES } from "./manifest.js";
import { modelsDir } from "./paths.js";
import type { Vocabulary, VoiceCredentialProvider, VoiceEngineId, VoiceProfile } from "./types.js";

export interface VoiceStatusOptions {
  profile?: VoiceProfile;
  modelsDir?: string;
  credentials?: VoiceCredentialProvider;
  env?: NodeJS.ProcessEnv;
  /** Enumerate input devices too (spawns ffmpeg on some systems; a few hundred ms). Default false. */
  devices?: boolean;
  /** Test seam: replace the model table. */
  manifest?: readonly ModelEntry[];
}

export interface VoiceStatus {
  platform: Os;
  wsl: boolean;
  ssh: boolean;
  recorder: {
    found: boolean;
    /** The back end that would be used. */
    kind?: RecorderKind;
    candidates: RecorderProbe[];
    devices?: AudioDevice[];
    /** Install hint when none was found. */
    hint?: string;
  };
  /** The native speech runtime (sherpa-onnx-node) that the local engine needs. */
  runtime: { sherpa: boolean; hint?: string };
  models: {
    profile: VoiceProfile;
    dir: string;
    installed: InstalledModel[];
    allInstalled: boolean;
    /** Bytes still to download for the profile. */
    missingBytes: number;
    license: Array<{ id: string; label: string; license: string }>;
  };
  engines: Record<
    VoiceEngineId,
    { implemented: boolean; ready: boolean; configured?: boolean; reasons: string[] }
  >;
  /** The warm engine process, when running. */
  warm: boolean;
  /** Local dictation can start right now. */
  ready: boolean;
  /** Plain reasons it cannot, one line each. Empty when ready. */
  reasons: string[];
}

/**
 * Availability report for /settings and doctor. Makes no network call and opens no microphone.
 * Probes block the event loop.
 * @deprecated Use voiceStatusAsync wherever the UI is running.
 */
export async function voiceStatus(opts: VoiceStatusOptions = {}): Promise<VoiceStatus> {
  const os = osOf();
  const probes = probeRecorders({ os });
  const devices =
    opts.devices && probes.some((p) => p.available) ? listInputDevices({ os }) : undefined;
  return assembleStatus(opts, os, probes, devices?.devices);
}

/** Same report as voiceStatus, probing without blocking the event loop. */
export async function voiceStatusAsync(opts: VoiceStatusOptions = {}): Promise<VoiceStatus> {
  const os = osOf();
  const probes = await probeRecordersAsync({ os });
  const devices =
    opts.devices && probes.some((p) => p.available)
      ? await listInputDevicesAsync({ os })
      : undefined;
  return assembleStatus(opts, os, probes, devices?.devices);
}

async function assembleStatus(
  opts: VoiceStatusOptions,
  os: Os,
  probes: RecorderProbe[],
  devices: AudioDevice[] | undefined,
): Promise<VoiceStatus> {
  const wsl = isWsl(opts.env);
  const ssh = isSshSession(opts.env ?? process.env);
  const profile = opts.profile ?? "standard";
  const dir = opts.modelsDir ?? modelsDir();
  const manifest = opts.manifest ?? MODELS;

  const first = probes.find((p) => p.available);
  const recorder: VoiceStatus["recorder"] = {
    found: !!first,
    candidates: probes,
    ...(first ? { kind: first.kind } : { hint: installHint(os, wsl) }),
  };
  if (devices) recorder.devices = devices;

  const sherpa = sherpaResolvable();
  const installed = installedModels(profile, { dir, manifest });
  const missing = installed.filter((m) => !m.installed);
  const missingBytes = missing.reduce((a, m) => a + getModel(m.id, manifest).sizeBytes, 0);

  const reasons: string[] = [];
  if (ssh) reasons.push("This is an SSH session: there is no microphone to open.");
  if (!recorder.found) reasons.push(`No audio recorder found. ${recorder.hint}`);
  if (!sherpa) reasons.push(`The local speech runtime is missing. ${sherpaInstallHint()}`);
  if (missing.length > 0) {
    reasons.push(
      `Speech models not downloaded: ${missing.map((m) => getModel(m.id, manifest).label).join(", ")} (${(missingBytes / 1e6).toFixed(0)} MB).`,
    );
  }
  const localReasons = reasons.filter((r) => !r.startsWith("This is an SSH"));
  const ready = reasons.length === 0;

  const engines = {} as VoiceStatus["engines"];
  engines.local = {
    implemented: true,
    ready: localReasons.length === 0 && !ssh,
    reasons: localReasons,
  };
  for (const id of ["deepgram", "elevenlabs", "soniox"] as const) {
    const implemented = (IMPLEMENTED_CLOUD as readonly string[]).includes(id);
    let configured = false;
    try {
      configured = !!(await opts.credentials?.(id));
    } catch {
      configured = false;
    }
    const r: string[] = [];
    if (!implemented) r.push("Not implemented yet.");
    else if (!configured) r.push("No API key set.");
    if (!recorder.found) r.push("No audio recorder found.");
    engines[id] = {
      implemented,
      configured,
      ready: implemented && configured && recorder.found && !ssh,
      reasons: r,
    };
  }

  return {
    platform: os,
    wsl,
    ssh,
    recorder,
    runtime: { sherpa, ...(sherpa ? {} : { hint: sherpaInstallHint() }) },
    models: {
      profile,
      dir,
      installed,
      allInstalled: missing.length === 0,
      missingBytes,
      license: PROFILES[profile].models.map((id) => {
        const m = getModel(id, manifest);
        return { id, label: m.label, license: m.license };
      }),
    },
    engines,
    warm: WorkerClient.isRunning(),
    ready,
    reasons,
  };
}

export interface PrepareOptions {
  profile?: VoiceProfile;
  modelsDir?: string;
  vocabulary?: Vocabulary;
  hotwords?: boolean;
}

/**
 * Loads the local models into the warm engine process ahead of the first key press
 * (about 3 s on a laptop, off the UI thread). Safe to call again after the vocabulary
 * changes: hotwords rebuild the streaming recognizer only when they differ.
 */
export async function prepareVoice(opts: PrepareOptions = {}): Promise<void> {
  const engine = new LocalEngine({
    profile: opts.profile ?? "standard",
    ...(opts.modelsDir ? { modelsDir: opts.modelsDir } : {}),
    ...(opts.vocabulary ? { vocabulary: opts.vocabulary } : {}),
    ...(opts.hotwords !== undefined ? { hotwords: opts.hotwords } : {}),
  });
  await engine.prepare();
}

/** Stops the warm engine process (voice turned off, or app exit; it also dies with the app). */
export function shutdownVoice(): void {
  WorkerClient.shutdown();
}
