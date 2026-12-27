import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DeepgramEngine, deepgramUrl } from "../src/engine/cloud/deepgram.js";
import type { VoiceError } from "../src/types.js";
import { vocabularyFromTerms } from "../src/vocab/build.js";
import { startWsServer, type TestServer } from "./helpers/ws-server.js";

const KEY = "dg-test-key-1234567890abcdef";
let srv: TestServer;

beforeEach(async () => {
  srv = await startWsServer();
});
afterEach(async () => {
  await srv.close();
});

function engine(over: Partial<ConstructorParameters<typeof DeepgramEngine>[0]> = {}) {
  const partials: string[] = [];
  const errors: Array<{ e: VoiceError; fatal: boolean }> = [];
  const e = new DeepgramEngine({
    apiKey: KEY,
    endpoint: srv.base,
    language: "en-IN",
    handlers: {
      onPartial: (t) => partials.push(t),
      onError: (err, fatal) => errors.push({ e: err, fatal }),
    },
    finalizeTimeoutMs: 800,
    ...over,
  });
  return { e, partials, errors };
}

const result = (text: string, o: { final?: boolean; fromFinalize?: boolean } = {}) =>
  JSON.stringify({
    type: "Results",
    is_final: o.final ?? false,
    from_finalize: o.fromFinalize ?? false,
    channel: { alternatives: [{ transcript: text }] },
  });

describe("DeepgramEngine", () => {
  it("builds the URL with Nova-3, language, smart_format and keyterms, and never the key", () => {
    const url = deepgramUrl("wss://api.deepgram.com", "en-GB", ["parse config", "Kubernetes"]);
    const q = new URL(url.replace("wss:", "https:")).searchParams;
    expect(q.get("model")).toBe("nova-3");
    expect(q.get("language")).toBe("en-GB");
    expect(q.get("smart_format")).toBe("true");
    expect(q.get("interim_results")).toBe("true");
    expect(q.get("encoding")).toBe("linear16");
    expect(q.get("sample_rate")).toBe("16000");
    expect(q.getAll("keyterm")).toEqual(["parse config", "Kubernetes"]);
    expect(url).not.toMatch(/token|key=/i);
  });

  it("streams audio, reports partials, finalizes and returns joined finals", async () => {
    srv.onConnection = (c) => {
      c.sendText(result("hello"));
      c.sendText(result("hello world", { final: true }));
    };
    const { e, partials } = engine({
      vocabulary: vocabularyFromTerms(["parse config", "Kubernetes"]),
    });
    await e.start();
    const conn = srv.connections[0];
    expect(conn?.protocols).toEqual(["token", KEY]);
    expect(conn?.url).toContain("language=en-IN");
    expect(conn?.url).toContain("keyterm=");
    expect(conn?.url).not.toContain(KEY);
    e.push(new Int16Array(1600).fill(5));
    await new Promise((r) => setTimeout(r, 100));
    srv.connections[0]?.sendText(result("second part", { final: true }));
    // the server answers Finalize
    const origSend = srv.connections[0]?.sendText;
    const poll = setInterval(() => {
      const c = srv.connections[0];
      if (c?.received.some((m) => m.kind === "text" && m.data.toString().includes("Finalize"))) {
        clearInterval(poll);
        origSend?.(result("", { final: true, fromFinalize: true }));
      }
    }, 10);
    const res = await e.finish();
    clearInterval(poll);
    await new Promise((r) => setTimeout(r, 80));
    expect(res.text).toBe("hello world second part");
    expect(res.speech).toBe(true);
    expect(partials[0]).toBe("hello");
    const kinds = srv.connections[0]?.received.map((m) => m.kind);
    expect(kinds?.[0]).toBe("binary");
    expect(
      srv.connections[0]?.received.some((m) => m.data.toString().includes("CloseStream")),
    ).toBe(true);
    expect(srv.connections[0]?.received[0]?.data.length).toBe(3200);
  });

  it("returns speech=false for an empty transcript", async () => {
    const { e } = engine({ finalizeTimeoutMs: 100 });
    await e.start();
    const res = await e.finish();
    expect(res).toMatchObject({ text: "", speech: false });
  });

  it("a dropped connection is a NETWORK error that finish() rethrows", async () => {
    const { e, errors } = engine();
    await e.start();
    srv.connections[0]?.destroy();
    await new Promise((r) => setTimeout(r, 150));
    expect(errors[0]).toMatchObject({ fatal: false });
    expect(errors[0]?.e.code).toBe("NETWORK");
    await expect(e.finish()).rejects.toMatchObject({ code: "NETWORK" });
  });

  it("maps a rejected handshake: 401 to AUTH, with no key in the message", async () => {
    srv.rejectUpgrade = () => 401;
    srv.onHttp = (_req, res) => {
      res.writeHead(401).end();
    };
    const { e } = engine();
    const err = await e.start().catch((x: VoiceError) => x);
    expect(err).toMatchObject({ code: "AUTH" });
    expect(`${(err as VoiceError).message} ${(err as VoiceError).hint}`).not.toContain(KEY);
  });

  it("maps 429 with Retry-After to RATE_LIMIT with the wait time", async () => {
    srv.rejectUpgrade = () => 429;
    srv.onHttp = (_req, res) => {
      res.writeHead(429, { "retry-after": "7" }).end();
    };
    const err = (await engine()
      .e.start()
      .catch((x: VoiceError) => x)) as VoiceError;
    expect(err.code).toBe("RATE_LIMIT");
    expect(err.retryAfterSec).toBe(7);
    expect(err.message).toContain("7 s");
  });

  it("maps 402 to QUOTA and an unreachable host to NETWORK", async () => {
    srv.rejectUpgrade = () => 402;
    srv.onHttp = (_req, res) => {
      res.writeHead(402).end();
    };
    expect(
      await engine()
        .e.start()
        .catch((x: VoiceError) => x.code),
    ).toBe("QUOTA");
    await srv.close();
    const dead = new DeepgramEngine({
      apiKey: KEY,
      endpoint: "ws://127.0.0.1:1",
      handlers: { onPartial: () => {}, onError: () => {} },
    });
    expect(await dead.start().catch((x: VoiceError) => x.code)).toBe("NETWORK");
    srv = await startWsServer(); // for afterEach
  });
});
