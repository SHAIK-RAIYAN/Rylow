# @rylow/voice

Optional voice input for Rylow: speech-to-text only, English only. Words appear while you speak, and nothing is ever submitted for you. Private workspace package, bundled into the CLI and loaded lazily.

```ts
const r = await loadVoice(); // packages/cli/src/runtime/voice-loader.ts, wraps import("@rylow/voice")
if (!r.ok) return showUnavailable(r.reason, r.hint);
const voice = r.voice;
```

Importing the package loads no native code. The CLI starts without it, and works when `sherpa-onnx-node` or `@picovoice/pvrecorder-node` (both optional) are missing: `voiceStatus()` says what is missing and why.

## Quick use

```ts
const status = await voice.voiceStatus({ profile: "standard", credentials });
if (!status.models.allInstalled) {
  await voice.ensureModels("standard", (p) => drawProgress(p));      // resumable, SHA-256 checked
}
const vocabulary = await voice.buildVocabulary(workspaceRoot, { custom, modelIds });
await voice.prepareVoice({ vocabulary });                            // optional pre-warm (about 3 s, off-thread)

const session = voice.createVoiceSession({ vocabulary, credentials });
session.on("partial", (text) => composer.showGray(text));            // replaces the gray text in place
session.on("final", (text, meta) => composer.commit(text, meta));    // replaces the partials, never submits
session.on("level", (v) => meter.set(v));                            // 0..1, about 20 Hz
session.on("state", (s) => ui.setVoiceState(s));
session.on("error", (e) => ui.showVoiceError(e));                    // e.code, e.message, e.hint, e.fatal
await session.start();   // key down
const text = await session.stop(); // key up: final text ("" when no speech)
```

## API

```ts
createVoiceSession(opts?: VoiceSessionOptions): VoiceSession
interface VoiceSession {
  readonly state: "idle" | "starting" | "listening" | "finalizing" | "error";
  start(): Promise<void>;        // rejects with VoiceError on a fatal start problem (also emitted as "error")
  stop(): Promise<string>;       // final transcript, "" for no speech
  cancel(): void;                // drop everything, no final event
  on(event, listener): () => void;   // returns an unsubscribe function
  off(event, listener): void;
}
```

Events:

| event | payload | notes |
|---|---|---|
| `partial` | `text: string` | The whole utterance so far, replace the previous partial. Light correction applied. |
| `final` | `text: string, meta: FinalMeta` | Emitted once per recording, after `state: "idle"`. `meta.raw` is the engine text, `meta.corrections` lists every change so a correction can be reverted. |
| `level` | `0..1` | Two values per 100 ms frame (about 20 Hz). Log scale, 0 is silence. |
| `state` | `VoiceState` | `starting`, `listening`, `finalizing`, `idle`, or `error` (fatal error, `start()` may be called again). |
| `error` | `{ code, message, hint, fatal, retryAfterSec? }` | `fatal: false` is a notice and the session goes on (for example "cloud lost, using local"). |

`stop()` returns the cached text once when the session ended by itself (`TOO_LONG`, `DEVICE_CHANGED`), so always listen to `final` as well.

Error codes: `NO_MIC`, `MIC_PERMISSION`, `MIC_BUSY`, `DEVICE_CHANGED`, `NO_RECORDER` (hint has the install command for this OS), `MODEL_MISSING`, `MODEL_DOWNLOAD_FAILED`, `ENGINE_FAILED`, `NETWORK`, `AUTH`, `RATE_LIMIT` (`retryAfterSec`), `QUOTA`, `TOO_LONG` (non-fatal, the audio is kept and finalized), `SSH_NO_MIC`, `NOT_IMPLEMENTED` (ElevenLabs, Soniox).

`VoiceSessionOptions`: `engine` (`local` default, `deepgram`), `profile` (`light` | `standard` | `quality`), `language` (`en`, `en-IN`, `en-GB`, `en-US`; cloud only), `vocabulary`, `modelsDir`, `credentials` (provider function, never logged), `maxDurationMs` (default 120000), `deviceId`, `recorder` (prefer a back end), `postProcess`, `correctPartials`, `hotwords`, `tailMs` (extra wait for the last audio frame after `stop()`, default 100).

```ts
voiceStatus(opts?): Promise<VoiceStatus>
// { platform, wsl, ssh,
//   recorder: { found, kind?, candidates: [{kind, available, detail}], devices?, hint? },
//   runtime: { sherpa: boolean, hint? },
//   models: { profile, dir, installed: [{id, installed, dir}], allInstalled, missingBytes, license: [...] },
//   engines: { local|deepgram|elevenlabs|soniox: { implemented, ready, configured?, reasons } },
//   warm: boolean, ready: boolean, reasons: string[] }

ensureModels(profile, onProgress?, opts?: { dir?, signal? }): Promise<{ dir, dirs }>
// onProgress({ modelId, label, phase: "skip"|"download"|"verify"|"extract"|"done",
//              receivedBytes, totalBytes, overallReceivedBytes, overallTotalBytes, bytesPerSec })
// Resumes with HTTP Range, verifies SHA-256, extracts to a temp dir and renames it into place.
// Cancel with an AbortSignal (rejects with an AbortError; the partial file is kept for the next run).

prepareVoice(opts?): Promise<void>   // load the models into the warm engine ahead of the first key press
shutdownVoice(): void                // stop the warm engine process (it also dies with the app)
listInputDevices(), probeRecorders() // microphones and the capture back ends found
buildVocabulary(root, extras?), postCorrect(text, vocabulary, opts?)
```

Models are cached in `%LOCALAPPDATA%\rylow\models`, `~/Library/Caches/rylow/models` or `$XDG_CACHE_HOME/rylow/models` (override: `RYLOW_VOICE_MODELS_DIR`).

## How it works

Capture, a fallback ladder, 16 kHz mono s16le in 100 ms frames:
`@picovoice/pvrecorder-node` (Apache-2.0, no AccessKey needed, runs in a worker thread because its read call blocks) then `ffmpeg` (dshow, avfoundation, pulse) then `sox rec` then `arecord`. A back end that cannot run falls to the next one. A permission, busy or no-microphone error stops the ladder because the next back end would meet the same wall. A microphone that returns only zeros for 1.5 s is reported as `MIC_PERMISSION`. SSH sessions report `SSH_NO_MIC` unless audio is forwarded (`PULSE_SERVER`).

Local engine (default, free, offline), one child process, one ONNX thread:
- live partials: sherpa-onnx streaming zipformer en 2023-06-26 int8 plus the online punctuation model (hotwords from the vocabulary when available);
- on stop: Silero VAD finds the speech, then Moonshine base (profile `standard`), Moonshine tiny (`light`) or Parakeet TDT 0.6B v2 int8 (`quality`) re-decodes the whole clip and its text replaces the partials. No speech returns "" without an error;
- the child stays alive after first use (idle CPU about 0) and dies with the app. IPC is length-prefixed frames over stdin and fd 3 (`engine/framing.js`).

Cloud (bring your own key, off unless selected): Deepgram Nova-3 over the built-in `WebSocket` (keyterms, `smart_format`, `en` / `en-IN` / `en-GB` / `en-US`). Audio goes to the network only when a cloud engine is selected. The key travels only in the WebSocket subprotocol, never in a URL, log or error. A handshake failure is explained with one small authenticated GET (no audio): 401 `AUTH`, 429 `RATE_LIMIT` with `Retry-After`, 402 `QUOTA`, else `NETWORK`. Any of these, at start or mid-session, falls back to a local decode of the captured audio when the local models exist (non-fatal error plus `meta.fellBackToLocal`). ElevenLabs Scribe and Soniox return `NOT_IMPLEMENTED` (see KNOWN_ISSUES.md).

Vocabulary and post-correction (pure TypeScript, used by every engine): `buildVocabulary` collects dependency names (package.json, pyproject, requirements, go.mod, Cargo.toml), file and folder names, exported identifiers, the git branch, model ids, a curated list and the user's terms, ranked and capped per engine (`deepgramKeyterms`, `sherpaHotwords`, `sonioxContext`, `elevenLabsKeyterms`, `promptTerms`). `postCorrect` removes fillers, normalizes spoken forms ("src slash config dot ts" becomes `src/config.ts` and is checked against real files; "camel case parse config" becomes `parseConfig`; "open paren", ports and versions, spelled acronyms), then matches 1 to 6 word windows against the vocabulary with Double Metaphone, Jaro-Winkler and edit distance. Plain English words are never turned into terms, and identifiers made of ordinary words need a cue ("rename ...", "... function").

## Licenses

| component | license |
|---|---|
| sherpa-onnx-node 2.0.4 | Apache-2.0 |
| @picovoice/pvrecorder-node 1.2.9 | Apache-2.0 (no AccessKey) |
| streaming zipformer en 2023-06-26, online punctuation en | Apache-2.0 |
| Moonshine base and tiny en | MIT |
| Silero VAD | MIT |
| Parakeet TDT 0.6B v2 | CC-BY-4.0, attribution: "NVIDIA Parakeet TDT 0.6B v2, CC-BY-4.0" |
| Kroko EN | recorded in the manifest, disabled until its license is confirmed |

Models are downloaded on first use and never bundled.

## Tests

`npx vitest run packages/voice`. Offline by default: local HTTP and WebSocket servers, fake recorders and engines. The real-model tests run only when `RYLOW_VOICE_BENCH_DIR` points at the benchmark folder (`downloads/`, `audio/`); models are linked, not copied. `RYLOW_VOICE_MEASURE=1` adds the latency, CPU and RAM measurement (`test/measure.test.ts`).
