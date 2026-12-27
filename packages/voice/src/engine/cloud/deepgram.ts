import { type Vocabulary, VoiceError, type VoiceLanguage } from "../../types.js";
import { deepgramKeyterms } from "../../vocab/limits.js";
import type { EngineHandlers, EngineResult, SttEngine } from "../types.js";

/** The slice of the WebSocket API this engine uses (Node 22's global, or a test double). */
export interface WsLike {
  readyState: number;
  binaryType?: string;
  send(data: string | ArrayBufferView | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: "open" | "message" | "error" | "close",
    fn: (ev: { data?: unknown; code?: number }) => void,
  ): void;
}
export type WsCtor = new (url: string, protocols?: string | string[]) => WsLike;

export interface DeepgramOptions {
  apiKey: string;
  language?: VoiceLanguage;
  vocabulary?: Vocabulary;
  handlers: EngineHandlers;
  /** `wss://api.deepgram.com` by default. Test seam. */
  endpoint?: string;
  WebSocket?: WsCtor;
  /** Wait for the server's last transcript after Finalize. Default 2000 ms. */
  finalizeTimeoutMs?: number;
  connectTimeoutMs?: number;
}

const OPEN = 1;

export function deepgramUrl(
  endpoint: string,
  language: VoiceLanguage,
  keyterms: readonly string[],
): string {
  const q = new URLSearchParams({
    model: "nova-3",
    language,
    encoding: "linear16",
    sample_rate: "16000",
    channels: "1",
    interim_results: "true",
    smart_format: "true",
    punctuate: "true",
    endpointing: "300",
  });
  for (const k of keyterms) q.append("keyterm", k);
  return `${endpoint}/v1/listen?${q.toString()}`;
}

function httpBase(endpoint: string): string {
  return endpoint.replace(/^ws(s?):/, "http$1:");
}

/**
 * The WebSocket client API does not expose the handshake status. When a connection fails
 * before it opens, one small authenticated GET (no audio) tells a rejected key from a
 * rate limit, exhausted credits or a plain network problem.
 */
export async function explainDeepgramFailure(
  endpoint: string,
  apiKey: string,
  doFetch: typeof fetch = fetch,
): Promise<VoiceError> {
  try {
    const res = await doFetch(`${httpBase(endpoint)}/v1/projects`, {
      headers: { Authorization: `Token ${apiKey}` },
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 401) {
      return new VoiceError(
        "AUTH",
        "Deepgram rejected the API key",
        "Check the Deepgram key in /settings > Keys (voice) and test it again.",
      );
    }
    if (res.status === 429) {
      const wait = Number(res.headers.get("retry-after"));
      const sec = Number.isFinite(wait) && wait > 0 ? Math.ceil(wait) : undefined;
      return new VoiceError(
        "RATE_LIMIT",
        `Deepgram is rate limiting requests${sec ? `; wait ${sec} s` : ""}`,
        sec
          ? `Try again in ${sec} seconds, or switch to local voice.`
          : "Try again shortly, or switch to local voice.",
        sec,
      );
    }
    if (res.status === 402) {
      return new VoiceError(
        "QUOTA",
        "Deepgram credits are used up",
        "Add credits in the Deepgram console, or switch to local voice.",
      );
    }
  } catch {
    /* fall through: the network itself failed */
  }
  return new VoiceError(
    "NETWORK",
    "Could not reach Deepgram",
    "Check the internet connection. Local voice is used when its models are installed.",
  );
}

/**
 * Deepgram Nova-3 streaming over the WebSocket API: PCM frames out, interim and final
 * transcripts back. The key travels only in the `Sec-WebSocket-Protocol` subprotocol (the
 * documented way for clients that cannot set headers) and is never put in a URL, a log or
 * an error message.
 */
export class DeepgramEngine implements SttEngine {
  readonly id = "deepgram" as const;
  private ws: WsLike | undefined;
  private finals: string[] = [];
  private interim = "";
  private failure: VoiceError | undefined;
  private closing = false;
  private finalizeWaiter: (() => void) | undefined;
  private readonly endpoint: string;

  constructor(private readonly opts: DeepgramOptions) {
    this.endpoint = (opts.endpoint ?? "wss://api.deepgram.com").replace(/\/$/, "");
  }

  async start(): Promise<void> {
    const Ctor = this.opts.WebSocket ?? (globalThis as { WebSocket?: WsCtor }).WebSocket;
    if (!Ctor) {
      throw new VoiceError(
        "ENGINE_FAILED",
        "This Node.js has no built-in WebSocket",
        "Use Node 22 or newer.",
      );
    }
    const keyterms = this.opts.vocabulary ? deepgramKeyterms(this.opts.vocabulary) : [];
    const url = deepgramUrl(this.endpoint, this.opts.language ?? "en", keyterms);
    const ws = new Ctor(url, ["token", this.opts.apiKey]);
    this.ws = ws;
    ws.binaryType = "arraybuffer";
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        reject(
          new VoiceError(
            "NETWORK",
            "Timed out connecting to Deepgram",
            "Check the internet connection.",
          ),
        );
      }, this.opts.connectTimeoutMs ?? 8000);
      timer.unref();
      ws.addEventListener("open", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener("error", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void explainDeepgramFailure(this.endpoint, this.opts.apiKey).then(reject);
      });
      ws.addEventListener("close", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void explainDeepgramFailure(this.endpoint, this.opts.apiKey).then(reject);
      });
    });
    ws.addEventListener("message", (ev) => this.onMessage(ev.data));
    ws.addEventListener("close", (ev) => this.onClose(ev?.code));
    ws.addEventListener("error", () => this.onClose(1006));
  }

  private onMessage(data: unknown): void {
    if (typeof data !== "string") return;
    let msg: {
      type?: string;
      is_final?: boolean;
      speech_final?: boolean;
      from_finalize?: boolean;
      channel?: { alternatives?: Array<{ transcript?: string }> };
    };
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (msg.type !== "Results") return;
    const text = (msg.channel?.alternatives?.[0]?.transcript ?? "").trim();
    if (msg.is_final) {
      if (text) this.finals.push(text);
      this.interim = "";
      if (msg.from_finalize) this.finalizeWaiter?.();
    } else {
      this.interim = text;
    }
    const joined = [...this.finals, this.interim].filter(Boolean).join(" ");
    if (joined) this.opts.handlers.onPartial(joined);
  }

  private onClose(code?: number): void {
    if (this.closing) return;
    this.closing = true;
    this.failure = new VoiceError(
      "NETWORK",
      `The Deepgram connection closed unexpectedly${code ? ` (${code})` : ""}`,
      "Connection lost. Local voice is used for the final text when its models are installed.",
    );
    this.opts.handlers.onError(this.failure, false);
    this.finalizeWaiter?.();
  }

  push(pcm: Int16Array): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== OPEN || this.failure) return;
    try {
      ws.send(new Uint8Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength)));
    } catch {
      this.onClose(1006);
    }
  }

  async finish(): Promise<EngineResult> {
    const ws = this.ws;
    if (!ws) throw new VoiceError("ENGINE_FAILED", "engine was not started");
    if (this.failure) throw this.failure;
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, this.opts.finalizeTimeoutMs ?? 2000);
      t.unref();
      this.finalizeWaiter = () => {
        clearTimeout(t);
        resolve();
      };
      try {
        ws.send(JSON.stringify({ type: "Finalize" }));
      } catch {
        clearTimeout(t);
        resolve();
      }
    });
    this.closing = true;
    try {
      ws.send(JSON.stringify({ type: "CloseStream" }));
      ws.close(1000);
    } catch {
      /* already closed */
    }
    if (this.failure) throw this.failure;
    const text = [...this.finals, this.interim].filter(Boolean).join(" ").trim();
    return { text, speech: text.length > 0 };
  }

  cancel(): void {
    this.closing = true;
    try {
      this.ws?.close(1000);
    } catch {
      /* ignore */
    }
  }
}
