// Engine child process: sherpa-onnx streaming recognizer, Silero VAD, online punctuation
// and an offline final decoder, all on ONE ONNX thread. Runs under plain `node` (type
// stripping) from source, or as the bundled `voice-engine-worker.mjs`.
//
// stdin  : framed messages from the parent (see framing.js)
// fd 3   : framed messages to the parent (stdout is left alone: native code may print there)
// stderr : diagnostics only, never audio or credentials
//
// Keep this file free of TypeScript-only runtime syntax (enums, parameter properties).

import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { loadNative } from "../native.js";
import { groupSegments, SAMPLE_RATE } from "./audio-utils.js";
import { encodeJson, FRAME_AUDIO, FRAME_JSON, FrameDecoder, payloadToInt16 } from "./framing.js";
import type { FromWorker, ToWorker, WorkerInit } from "./protocol.js";

// biome-ignore lint/suspicious/noExplicitAny: sherpa-onnx-node ships no types
type Any = any;

const out = new net.Socket({ fd: 3, readable: false, writable: true });
out.on("error", () => process.exit(1));

function send(msg: FromWorker): void {
  out.write(encodeJson(msg));
}

const now = () => Number(process.hrtime.bigint()) / 1e6;
const rssMb = () => Math.round(process.memoryUsage().rss / 1048576);

let sherpa: Any;
function loadSherpa(): Any {
  if (sherpa) return sherpa;
  sherpa = loadNative("sherpa-onnx-node");
  return sherpa;
}

interface Components {
  vad?: Any;
  vadModel?: string;
  online?: Any;
  onlineKey?: string;
  punct?: Any;
  punctKey?: string;
  offline?: Any;
  offlineKey?: string;
  finalKind?: "moonshine" | "parakeet";
}
const comp: Components = {};

function init(m: WorkerInit): Record<string, number> {
  const s = loadSherpa();
  const loadMs: Record<string, number> = {};
  const threads = Math.max(1, m.threads | 0);

  if (m.models.vad) {
    if (comp.vadModel !== m.models.vad.model) {
      const t = now();
      comp.vad = new s.Vad(
        {
          sileroVad: {
            model: m.models.vad.model,
            threshold: 0.5,
            minSilenceDuration: 0.5,
            minSpeechDuration: 0.15,
            maxSpeechDuration: 25,
            windowSize: 512,
          },
          sampleRate: SAMPLE_RATE,
          numThreads: 1,
          debug: false,
        },
        140,
      );
      comp.vadModel = m.models.vad.model;
      loadMs.vad = now() - t;
    }
  }

  if (m.models.stream) {
    const hot = m.hotwords?.length ? `${m.hotwords.join("\n")}\n` : "";
    const key = `${m.models.stream.dir}|${hot}`;
    if (comp.onlineKey !== key) {
      const t = now();
      const st = m.models.stream;
      const cfg: Any = {
        featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
        modelConfig: {
          transducer: { encoder: st.encoder, decoder: st.decoder, joiner: st.joiner },
          tokens: st.tokens,
          numThreads: threads,
          provider: "cpu",
        },
        decodingMethod: "greedy_search",
        enableEndpoint: true,
        rule1MinTrailingSilence: 2.4,
        rule2MinTrailingSilence: 1.0,
        rule3MinUtteranceLength: 20,
      };
      if (hot && st.bpeVocab) {
        fs.mkdirSync(m.scratchDir, { recursive: true });
        const hf = path.join(m.scratchDir, `hotwords-${process.pid}.txt`);
        fs.writeFileSync(hf, hot);
        process.once("exit", () => fs.rmSync(hf, { force: true }));
        cfg.decodingMethod = "modified_beam_search";
        cfg.maxActivePaths = 4;
        cfg.hotwordsFile = hf;
        cfg.hotwordsScore = 1.5;
        cfg.modelConfig.modelingUnit = "bpe";
        cfg.modelConfig.bpeVocab = st.bpeVocab;
      }
      comp.online = new s.OnlineRecognizer(cfg);
      comp.onlineKey = key;
      loadMs.stream = now() - t;
    }
  }

  if (m.models.punct) {
    if (comp.punctKey !== m.models.punct.model) {
      const t = now();
      comp.punct = new s.OnlinePunctuation({
        model: {
          cnnBilstm: m.models.punct.model,
          bpeVocab: m.models.punct.bpeVocab,
          numThreads: 1,
          provider: "cpu",
        },
      });
      comp.punctKey = m.models.punct.model;
      loadMs.punct = now() - t;
    }
  }

  if (m.models.final) {
    const f = m.models.final;
    const key = `${f.kind}|${f.dir}`;
    if (comp.offlineKey !== key) {
      const t = now();
      if (f.kind === "moonshine") {
        comp.offline = new s.OfflineRecognizer({
          featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
          modelConfig: {
            moonshine: { encoder: f.files.encoder, mergedDecoder: f.files.mergedDecoder },
            tokens: f.files.tokens,
            numThreads: threads,
            provider: "cpu",
          },
        });
      } else {
        comp.offline = new s.OfflineRecognizer({
          featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
          modelConfig: {
            transducer: {
              encoder: f.files.encoder,
              decoder: f.files.decoder,
              joiner: f.files.joiner,
            },
            tokens: f.files.tokens,
            numThreads: threads,
            provider: "cpu",
            modelType: "nemo_transducer",
          },
        });
      }
      comp.offlineKey = key;
      comp.finalKind = f.kind;
      loadMs.final = now() - t;
    }
  }
  return loadMs;
}

/* ------------------------------------------------------------------ one utterance */

interface Utterance {
  streaming: boolean;
  stream?: Any;
  chunks: Float32Array[];
  total: number;
  committed: string[];
  lastRaw: string;
  lastPartial: string;
  lastPartialAt: number;
  vadCarry: Float32Array;
  segments: Array<[number, number]>;
}
let utt: Utterance | undefined;

function drainVad(u: Utterance): void {
  const vad = comp.vad;
  if (!vad) return;
  while (!vad.isEmpty()) {
    const seg = vad.front(false);
    u.segments.push([seg.start, seg.start + seg.samples.length]);
    vad.pop();
  }
}

function feedVad(u: Utterance, x: Float32Array): void {
  const vad = comp.vad;
  if (!vad) return;
  let data = x;
  if (u.vadCarry.length) {
    data = new Float32Array(u.vadCarry.length + x.length);
    data.set(u.vadCarry, 0);
    data.set(x, u.vadCarry.length);
  }
  let o = 0;
  for (; o + 512 <= data.length; o += 512) vad.acceptWaveform(data.subarray(o, o + 512));
  u.vadCarry = data.slice(o);
  drainVad(u);
}

function streamText(u: Utterance): string {
  const rec = comp.online;
  let cur = "";
  if (u.stream) {
    const r = rec.getResult(u.stream);
    cur = (r.text ?? "").trim();
  }
  return [...u.committed, cur].filter(Boolean).join(" ").trim();
}

function punctuate(text: string): string {
  if (!text) return text;
  const p = comp.punct;
  if (!p) return text.toLowerCase();
  try {
    return p.addPunct(text.toLowerCase());
  } catch {
    return text.toLowerCase();
  }
}

function onAudio(pcm: Int16Array): void {
  const u = utt;
  if (!u) return;
  const x = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) x[i] = (pcm[i] as number) / 32768;
  u.chunks.push(x);
  u.total += x.length;
  feedVad(u, x);
  if (!u.streaming || !comp.online || !u.stream) return;
  const rec = comp.online;
  const t0 = now();
  u.stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: x });
  while (rec.isReady(u.stream)) rec.decode(u.stream);
  if (rec.isEndpoint(u.stream)) {
    const r = rec.getResult(u.stream);
    const text = (r.text ?? "").trim();
    if (text) u.committed.push(text);
    rec.reset(u.stream);
  }
  const raw = streamText(u);
  if (raw !== u.lastRaw && now() - u.lastPartialAt >= 100) {
    u.lastRaw = raw;
    u.lastPartialAt = now();
    const text = punctuate(raw);
    if (text !== u.lastPartial) {
      u.lastPartial = text;
      send({ t: "partial", text, ms: now() - t0 });
    }
  }
}

function concat(chunks: Float32Array[], total: number): Float32Array {
  const all = new Float32Array(total);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.length;
  }
  return all;
}

function decodeOffline(samples: Float32Array): string {
  const rec = comp.offline;
  const s = rec.createStream();
  s.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
  rec.decode(s);
  return (rec.getResult(s).text ?? "").trim();
}

function endUtterance(id: number): void {
  const u = utt;
  if (!u) {
    send({ t: "error", id, code: "ENGINE_FAILED", message: "no utterance in progress" });
    return;
  }
  utt = undefined;
  const t0 = now();
  let flushMs = 0;
  let streamTextFinal = "";
  if (u.streaming && comp.online && u.stream) {
    const rec = comp.online;
    u.stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: new Float32Array(6400) });
    u.stream.inputFinished();
    while (rec.isReady(u.stream)) rec.decode(u.stream);
    streamTextFinal = streamText(u);
  }
  flushMs = now() - t0;

  const tv = now();
  if (comp.vad) {
    if (u.vadCarry.length) {
      const pad = new Float32Array(512);
      pad.set(u.vadCarry);
      comp.vad.acceptWaveform(pad);
    }
    comp.vad.flush();
    drainVad(u);
    comp.vad.reset();
  }
  const vadMs = now() - tv;

  const audioSec = u.total / SAMPLE_RATE;
  const noSpeechByVad = !!comp.vad && u.segments.length === 0;
  let text = "";
  let speech = true;
  let finalKind: "moonshine" | "parakeet" | "stream" = "stream";
  const td = now();
  if (noSpeechByVad && !streamTextFinal) {
    speech = false;
  } else if (comp.offline && comp.finalKind) {
    finalKind = comp.finalKind;
    const all = concat(u.chunks, u.total);
    const ranges: Array<[number, number]> =
      u.segments.length > 0 ? groupSegments(u.segments, u.total) : [[0, u.total]];
    const parts: string[] = [];
    for (const [s, e] of ranges) {
      const piece = decodeOffline(all.subarray(s, e));
      if (piece) parts.push(piece);
    }
    text = parts.join(" ").trim();
    if (!text) speech = false;
  } else {
    text = punctuate(streamTextFinal);
    if (!text) speech = false;
  }
  const decodeMs = now() - td;
  send({
    t: "final",
    id,
    text,
    streamText: streamTextFinal,
    speech,
    audioSec,
    finalKind,
    timings: { flushMs, vadMs, decodeMs, totalMs: now() - t0 },
  });
}

function beginUtterance(streaming: boolean): void {
  if (comp.vad) comp.vad.reset();
  utt = {
    streaming,
    chunks: [],
    total: 0,
    committed: [],
    lastRaw: "",
    lastPartial: "",
    lastPartialAt: 0,
    vadCarry: new Float32Array(0),
    segments: [],
  };
  if (streaming && comp.online) utt.stream = comp.online.createStream();
}

/* ------------------------------------------------------------------ dispatch */

function handle(m: ToWorker): void {
  try {
    switch (m.t) {
      case "init": {
        const loadMs = init(m);
        send({ t: "ready", id: m.id, loadMs, rssMb: rssMb() });
        break;
      }
      case "begin":
        beginUtterance(m.streaming);
        send({ t: "began", id: m.id });
        break;
      case "end":
        endUtterance(m.id);
        break;
      case "cancel":
        utt = undefined;
        if (comp.vad) comp.vad.reset();
        break;
      case "stats": {
        const c = process.cpuUsage();
        send({ t: "stats", id: m.id, rssMb: rssMb(), cpuMs: (c.user + c.system) / 1000 });
        break;
      }
      case "shutdown":
        process.exit(0);
    }
  } catch (e) {
    const err = e as Error;
    const missing = /ENOENT|no such file|Please check your config|not exist/i.test(err.message);
    const id = (m as { id?: number }).id;
    const code = missing ? "MODEL_MISSING" : "ENGINE_FAILED";
    const message = err.message.slice(0, 400);
    send(id === undefined ? { t: "error", code, message } : { t: "error", id, code, message });
  }
}

const decoder = new FrameDecoder();
process.stdin.on("data", (chunk: Buffer) => {
  let frames: Array<{ type: number; payload: Buffer }>;
  try {
    frames = decoder.push(chunk);
  } catch (e) {
    process.stderr.write(`framing error: ${(e as Error).message}\n`);
    process.exit(2);
  }
  for (const f of frames) {
    if (f.type === FRAME_AUDIO) {
      try {
        onAudio(payloadToInt16(f.payload));
      } catch (e) {
        send({ t: "error", code: "ENGINE_FAILED", message: (e as Error).message.slice(0, 400) });
      }
    } else if (f.type === FRAME_JSON) {
      handle(JSON.parse(f.payload.toString("utf8")) as ToWorker);
    }
  }
});
process.stdin.on("end", () => process.exit(0));
process.stdin.on("close", () => process.exit(0));
