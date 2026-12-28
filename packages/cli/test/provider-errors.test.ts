import { defaultRegistry, providerEnvVar } from "@rylow/ai";
import { describe, expect, it } from "vitest";
import { classifyInteractiveError, formatActionableError } from "../src/interactive/errors.js";

const rl = (code: string, cls: string, cause: object, userMessage = "x") => ({
  code,
  class: cls,
  retryable: true,
  audience: "user",
  userMessage,
  cause: { message: userMessage, ...cause },
});
const text = (lines: ReturnType<typeof formatActionableError>) =>
  lines.map((l) => l.map((s) => s.text).join("")).join("\n");

describe("one line + one next step per failure (UX2-P04)", () => {
  it("regression: the env var in the auth hint is right for every provider in the registry", () => {
    for (const def of defaultRegistry.list()) {
      if (def.authType === "none" || def.id === "gemini") continue;
      const expected = providerEnvVar(def.id);
      expect(expected).toMatch(/^[A-Z0-9_]+$/);
      const info = classifyInteractiveError(rl("PROVIDER_AUTH", "auth", { status: 401 }), {
        provider: def.id,
      });
      expect(info.next.join(" ")).toContain(expected);
    }
    // Not the guessed <ID>_API_KEY the old map produced for these.
    expect(providerEnvVar("qwen")).toBe("DASHSCOPE_API_KEY");
    expect(providerEnvVar("google")).toBe("GEMINI_API_KEY");
    expect(providerEnvVar("moonshot")).toBe("MOONSHOT_API_KEY");
    expect(providerEnvVar("custom-thing")).toBe("CUSTOM_THING_API_KEY");
  });

  it("401: invalid key -> /connect", () => {
    const out = text(
      formatActionableError(rl("PROVIDER_AUTH", "auth", { status: 401 }), {
        provider: "openrouter",
      }),
    );
    expect(out).toBe(
      "✗ Invalid API key for OpenRouter (401).\n  ⎿ Run /connect openrouter to enter a key",
    );
  });

  it("429: wait Ns from Retry-After; offers /model only above 20 s", () => {
    const short = classifyInteractiveError(
      rl("PROVIDER_RETRYABLE", "provider", { status: 429, retryAfterSec: 12 }),
      { provider: "groq" },
    );
    expect(short.message).toBe("Rate limited by Groq.");
    expect(short.next[0]).toBe("Wait 12s, then send it again");
    const long = classifyInteractiveError(
      rl("PROVIDER_RETRYABLE", "provider", { status: 429, retryAfterSec: 45 }),
      { provider: "groq" },
    );
    expect(long.next[0]).toBe("Wait 45s, or /model to switch");
    const unknown = classifyInteractiveError(
      rl("PROVIDER_RETRYABLE", "provider", { status: 429 }),
      { provider: "groq" },
    );
    expect(unknown.next[0]).toContain("/model");
  });

  it("402: out of credits", () => {
    const info = classifyInteractiveError(rl("PROVIDER_QUOTA", "budget", { status: 402 }), {
      provider: "mistral",
    });
    expect(info.message).toBe("Out of credits on Mistral AI (402).");
    expect(info.next[0]).toContain("/model");
  });

  it("daily free quota is said as such", () => {
    const info = classifyInteractiveError(
      rl(
        "PROVIDER_RETRYABLE",
        "provider",
        { status: 429 },
        "Rate limit exceeded: free-models-per-day",
      ),
      { provider: "openrouter" },
    );
    expect(info.message).toBe("OpenRouter free quota is used up for today.");
  });

  it("model not found: local Ollama says how to pull it", () => {
    const info = classifyInteractiveError(
      rl("PROVIDER_MODEL_NOT_FOUND", "provider", { status: 404 }),
      { model: "ollama/qwen3:8b" },
    );
    expect(info.message).toBe("Model 'qwen3:8b' was not found on Ollama.");
    expect(info.next[0]).toBe("Run: ollama pull qwen3:8b");
  });

  it("no tool calling: names the model and points to /model", () => {
    const info = classifyInteractiveError(
      rl("PROVIDER_REQUEST", "provider", { code: "NO_TOOLS", status: 400 }),
      { model: "ollama/llama3.2:1b" },
    );
    expect(info.message).toContain("llama3.2:1b cannot call tools");
    expect(info.next[0]).toContain("/model");
  });

  it("context full -> /compact", () => {
    const info = classifyInteractiveError(rl("CONTEXT_OVERFLOW", "context", {}), {
      model: "openai/gpt-6.2-sol",
    });
    expect(info.message).toBe("Context is full for gpt-6.2-sol.");
    expect(info.next[0]).toContain("/compact");
  });

  it("local server down: each server says how to start it", () => {
    const starts: Record<string, string> = {
      ollama: "ollama serve",
      lmstudio: "LM Studio",
      llamacpp: "llama-server",
      vllm: "vllm serve",
      jan: "Jan",
    };
    for (const [provider, needle] of Object.entries(starts)) {
      const info = classifyInteractiveError(new Error("connect ECONNREFUSED 127.0.0.1:1234"), {
        provider,
      });
      expect(info.title).toBe("Local server down");
      expect(info.next[0]).toContain(needle);
    }
  });

  it("offline cloud provider: one line, one step", () => {
    const out = text(
      formatActionableError(new Error("fetch failed: ENOTFOUND api.openai.com"), {
        provider: "openai",
      }),
    );
    expect(out).toBe(
      "✗ Cannot reach OpenAI. Retried a few times.\n  ⎿ Check your connection, then send it again",
    );
  });

  it("a timeout says the provider was slow, not unreachable (CLI-R01)", () => {
    const headers = rl(
      "PROVIDER_RETRYABLE",
      "provider",
      { message: "connect timeout waiting for response headers" },
      "google did not start answering within 120s.",
    );
    const firstChunk = rl("PROVIDER_STREAM_IDLE", "provider", {}, "No response data");
    for (const err of [headers, firstChunk]) {
      const out = text(formatActionableError(err, { provider: "google" }));
      expect(out).toContain("Google did not answer in time");
      expect(out).not.toContain("Cannot reach");
    }
    // An offline host is still "cannot reach".
    const offline = text(
      formatActionableError(new Error("fetch failed: ENOTFOUND x"), { provider: "google" }),
    );
    expect(offline).toContain("Cannot reach Google");
  });

  it("5xx: provider trouble", () => {
    const info = classifyInteractiveError(rl("PROVIDER_RETRYABLE", "provider", { status: 503 }), {
      provider: "google",
    });
    expect(info.message).toBe("Google is having trouble (HTTP 503).");
  });

  it("never prints more than two lines for any known failure", () => {
    for (const e of [
      rl("PROVIDER_AUTH", "auth", { status: 401 }),
      rl("PROVIDER_RETRYABLE", "provider", { status: 429, retryAfterSec: 3 }),
      rl("PROVIDER_QUOTA", "budget", { status: 402 }),
      rl("CONTEXT_OVERFLOW", "context", {}),
    ]) {
      expect(formatActionableError(e, { provider: "groq", model: "groq/x" })).toHaveLength(2);
    }
  });
});
