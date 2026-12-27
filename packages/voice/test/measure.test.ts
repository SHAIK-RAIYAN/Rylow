// Real-model latency / CPU / RAM measurement. Skipped unless RYLOW_VOICE_MEASURE=1 and
// RYLOW_VOICE_BENCH_DIR points at the voice-bench folder (models are linked, not copied).
//   RYLOW_VOICE_MEASURE=1 RYLOW_VOICE_BENCH_DIR=... npx vitest run packages/voice/test/measure.test.ts
// Optional: RYLOW_VOICE_PROFILE=light|standard|quality, RYLOW_VOICE_CLIPS=c01,c02, RYLOW_VOICE_HOTWORDS=1
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readWavFile, toMono16k } from "../src/capture/wav.js";
import { LocalEngine, WorkerClient } from "../src/engine/local.js";
import { MODELS } from "../src/manifest.js";
import { vocabularyFromTerms } from "../src/vocab/build.js";
import { benchDir, linkBenchModels } from "./helpers/bench-models.js";

const enabled = process.env.RYLOW_VOICE_MEASURE === "1" && !!benchDir();
const sha = (id: string) => MODELS.find((m) => m.id === id)?.sha256 ?? "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => Number(process.hrtime.bigint()) / 1e6;

afterAll(() => WorkerClient.shutdown());

describe.skipIf(!enabled)("measure local hybrid engine", () => {
  it("measures", async () => {
    const profile = (process.env.RYLOW_VOICE_PROFILE ?? "standard") as
      | "light"
      | "standard"
      | "quality";
    const linked = await linkBenchModels(sha);
    if (!linked) throw new Error("bench models missing");
    const refs = JSON.parse(fs.readFileSync(path.join(linked.audio, "refs.json"), "utf8"));
    const only = (process.env.RYLOW_VOICE_CLIPS ?? "").split(",").filter(Boolean);
    const ids = Object.keys(refs).filter((k) => only.length === 0 || only.includes(k));
    const log: string[] = [];
    const out = (s: string) => log.push(s);

    let firstPartial: number | null = null;
    let t0 = 0;
    const vocabulary = process.env.RYLOW_VOICE_HOTWORDS
      ? vocabularyFromTerms([
          "parse config",
          "get user by id|get user by id",
          "fetch user record",
          "backoff",
          "timeout",
          "useEffect",
        ])
      : undefined;
    const engine = new LocalEngine({
      profile,
      modelsDir: linked.root,
      ...(vocabulary ? { vocabulary } : {}),
      handlers: {
        onPartial: () => {
          if (firstPartial === null) firstPartial = now() - t0;
        },
        onError: (e) => out(`engine error ${e.message}`),
      },
    });
    const tl = now();
    await engine.prepare();
    out(
      `profile ${profile} hotwords ${vocabulary ? "on" : "off"}: load+init ${(now() - tl).toFixed(0)} ms`,
    );
    const client = WorkerClient.get();

    const rows: Array<{
      id: string;
      dur: number;
      ttfp: number | null;
      finalMs: number;
      cpu: number;
      rss: number;
      text: string;
    }> = [];
    for (const id of ids) {
      const wav = toMono16k(readWavFile(path.join(linked.audio, `${id}.wav`)));
      firstPartial = null;
      await engine.start();
      const s0 = await client.stats();
      const w0 = now();
      t0 = now();
      for (let o = 0; o < wav.length; o += 1600) {
        const wait = t0 + ((o + 1600) / 16000) * 1000 - now();
        if (wait > 1) await sleep(wait);
        engine.push(wav.subarray(o, Math.min(o + 1600, wav.length)));
      }
      const tStop = now();
      const res = await engine.finish();
      const finalMs = now() - tStop;
      const s1 = await client.stats();
      rows.push({
        id,
        dur: +(wav.length / 16000).toFixed(1),
        ttfp: firstPartial === null ? null : Math.round(firstPartial - 300),
        finalMs: Math.round(finalMs),
        cpu: Math.round(((s1.cpuMs - s0.cpuMs) / (now() - w0)) * 100),
        rss: s1.rssMb,
        text: res.text,
      });
      out(JSON.stringify(rows.at(-1)));
    }
    const med = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1];
    const short = rows.filter((r) => r.dur < 10);
    out(
      JSON.stringify({
        medianFinalMs: med(short.map((r) => r.finalMs)),
        medianTtfpAfterOnsetMs: med(
          short.map((r) => r.ttfp).filter((v): v is number => v !== null),
        ),
        medianCpuPct: med(rows.map((r) => r.cpu)),
        maxRssMb: Math.max(...rows.map((r) => r.rss)),
      }),
    );
    const i0 = await client.stats();
    const w0 = now();
    await sleep(5000);
    const i1 = await client.stats();
    out(
      `idle CPU ${(((i1.cpuMs - i0.cpuMs) / (now() - w0)) * 100).toFixed(2)} % of one core, rss ${i1.rss ?? i1.rssMb} MB`,
    );
    fs.writeFileSync(
      path.join(process.env.TEMP ?? ".", `voice-measure-${profile}.txt`),
      log.join("\n"),
    );
    expect(rows.length).toBeGreaterThan(0);
  }, 600_000);
});
