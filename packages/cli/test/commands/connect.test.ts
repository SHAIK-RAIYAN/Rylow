import { defaultCredentialManager, LocalDetector } from "@rylow/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { executeSlashCommand } from "../../src/interactive/commands.js";
import { readUserSettings } from "../../src/runtime/settings-io.js";
import { useHarness } from "./harness.js";

const h = useHarness();

afterEach(async () => {
  for (const id of ["openai", "openrouter", "google", "groq"]) {
    await defaultCredentialManager.delete(id).catch(() => undefined);
  }
});

const ok = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
const status = (code: number): typeof fetch =>
  (async () => new Response("{}", { status: code })) as unknown as typeof fetch;
const lines = (st: { committedLines: Array<Array<{ text: string }>> }) =>
  st.committedLines.map((l) => l.map((s) => s.text).join("")).join("\n");

describe("/connect (UX2-P06)", () => {
  it("is also reachable as /login", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const rt = await h.boot();
    const st = h.stateFor(rt, [], { fetchFn: ok });
    const res = await executeSlashCommand("/login openai sk-good-key-abcdefghijklmnopqrstu", st);
    expect(res.message).toContain("OpenAI connected");
  });

  it("key in the environment: one Enter uses it, nothing is copied to disk, then /model for that provider", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "sk-or-v1-env-key-abcdefghijklmnopqrstuvwxyz");
    const rt = await h.boot();
    const seen: string[] = [];
    const fetchFn = (async (url: string | URL | Request) => {
      seen.push(String(url));
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    // list -> "Use OPENROUTER_API_KEY?" (Enter) -> model list (closed with Esc)
    const st = h.stateFor(rt, ["openrouter", "use", "__esc__"], { fetchFn });
    const res = await executeSlashCommand("/connect", st);
    expect(res.handled).toBe(true);
    expect(st.opened.map((o) => o.title)).toEqual([
      "Connect a provider",
      "Use OPENROUTER_API_KEY for OpenRouter?",
      "Model",
    ]);
    expect(lines(st)).toContain(
      "OpenRouter connected. Using OPENROUTER_API_KEY from your environment.",
    );
    // Never written to the keychain or the credentials file.
    const stored = await defaultCredentialManager.getStatus(["openrouter"]);
    expect(stored[0]?.source).toBe("env");
    expect(
      st.opened[2]?.items.every((i) => String(i.id).startsWith("openrouter/") || i.id === "x"),
    ).toBe(true);
    expect(seen.some((u) => u.endsWith("/models"))).toBe(true);
  });

  it("the provider list shows status and puts free options first", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "sk-or-v1-env-key-abcdefghijklmnopqrstuvwxyz");
    vi.stubEnv("OPENAI_API_KEY", "");
    const detector = new LocalDetector({
      fetchFn: (async (url: string | URL | Request) => {
        if (String(url).includes(":1234/api/v0/models")) {
          return new Response(JSON.stringify({ data: [{ id: "qwen", type: "llm" }] }));
        }
        throw new TypeError("refused");
      }) as unknown as typeof fetch,
    });
    const rt = await h.boot();
    const st = h.stateFor(rt, ["__esc__"], { localDetector: detector });
    await executeSlashCommand("/connect", st);
    const items = st.opened[0]?.items ?? [];
    expect(items[0]?.id).toBe("openrouter");
    expect(items[0]?.badge).toBe("key in env");
    expect(items.find((i) => i.id === "lmstudio")).toMatchObject({
      badge: "detected",
      group: "On this machine",
    });
    expect(items.find((i) => i.id === "openai")?.badge).toBeUndefined();
    expect(items.find((i) => i.id === "ollama")).toBeUndefined();
  });

  it("paste a key: it is masked, tested, stored, and the progress row shows while testing", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const rt = await h.boot();
    const noticeDuringTest: string[] = [];
    let st: ReturnType<typeof h.stateFor>;
    const fetchFn = (async () => {
      noticeDuringTest.push(st.notice?.text ?? "");
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const prompts: Array<{ title: string; masked?: boolean }> = [];
    st = h.stateFor(rt, ["openai", "__esc__"], {
      fetchFn,
      openTextInput: async (title, o) => {
        prompts.push({ title, masked: o?.masked });
        return "sk-pasted-key-abcdefghijklmnopqrstuvwx";
      },
    });
    await executeSlashCommand("/connect", st);
    expect(prompts).toEqual([{ title: "API key for OpenAI", masked: true }]);
    expect(noticeDuringTest[0]).toContain("Testing the OpenAI key");
    expect(st.notice).toBeUndefined();
    expect((await defaultCredentialManager.getStatus(["openai"]))[0]?.hasCredential).toBe(true);
    expect(process.env.OPENAI_API_KEY).toBe("");
    expect(lines(st)).toMatch(/OpenAI connected\. Key saved in (keychain|file)/);
    // The key never reaches the screen.
    expect(lines(st)).not.toContain("sk-pasted-key");
  });

  it("a rejected key is asked for at most three times, never saved, and the end says so", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const rt = await h.boot();
    let asked = 0;
    const st = h.stateFor(rt, [], {
      fetchFn: status(401),
      openTextInput: async () => {
        asked++;
        return `sk-bad-key-${asked}-abcdefghijklmnopqrstuvwxyz`;
      },
    });
    const res = await executeSlashCommand("/connect openai", st);
    expect(asked).toBe(3);
    expect(res.message).toBe(
      "OpenAI rejected the key (401). Not saved. Gave up after 3 tries. Run /connect openai to try again.",
    );
    expect((await defaultCredentialManager.getStatus(["openai"]))[0]?.hasCredential).toBe(false);
  });

  it("the key test gives up after 3 seconds and saves with an honest warning", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const rt = await h.boot();
    const hang = ((_u: string | URL | Request, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("The operation timed out")));
      })) as unknown as typeof fetch;
    const st = h.stateFor(rt, [], { fetchFn: hang });
    const t0 = Date.now();
    const res = await executeSlashCommand(
      "/connect openai sk-slow-key-abcdefghijklmnopqrstuvwxyz",
      st,
    );
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(2800);
    expect(took).toBeLessThan(5000);
    expect(lines(st)).toContain("Could not test the OpenAI key");
    expect(lines(st)).toContain("Saved it anyway.");
    expect(res.message).toContain("OpenAI connected");
  });

  it("Esc at the key prompt cancels without saving", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const rt = await h.boot();
    const st = h.stateFor(rt, [], { openTextInput: async () => null, fetchFn: ok });
    const res = await executeSlashCommand("/connect openai", st);
    expect(res.message).toBe("Cancelled. Nothing was saved.");
    expect((await defaultCredentialManager.getStatus(["openai"]))[0]?.hasCredential).toBe(false);
  });

  it("OpenRouter: lists the free tool models after connecting and says how many; the data note shows once", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "");
    const rt = await h.boot();
    const body = {
      data: [
        {
          id: "qwen/qwen3-coder:free",
          context_length: 262144,
          pricing: { prompt: "0", completion: "0" },
          supported_parameters: ["tools"],
        },
        {
          id: "vendor/text-only:free",
          context_length: 8192,
          pricing: { prompt: "0", completion: "0" },
          supported_parameters: [],
        },
      ],
    };
    const fetchFn = (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;
    const key = "sk-or-v1-pasted-abcdefghijklmnopqrstuvwxyz";
    const st = h.stateFor(rt, ["__esc__"], { fetchFn, openTextInput: async () => key });
    await executeSlashCommand("/connect openrouter", st);
    expect(lines(st)).toContain("OpenRouter connected.");
    expect(lines(st)).toContain("1 free models.");
    // The picker offers the free model.
    expect(st.opened[0]?.items.map((i) => i.id)).toContain("openrouter/qwen/qwen3-coder:free");
    expect(lines(st)).toContain("Free tier: Free models on OpenRouter may log prompts");
    const saved = await readUserSettings(h.home());
    expect(saved.privacy).toMatchObject({
      acknowledged: { openrouter: { noteHash: expect.any(String) } },
    });

    // Connecting again does not repeat the note.
    const st2 = h.stateFor(rt, ["__esc__"], { fetchFn, openTextInput: async () => key });
    await executeSlashCommand("/connect openrouter sk-or-v1-again-abcdefghijklmnopqrstuvwxyz", st2);
    expect(lines(st2)).not.toContain("may log prompts");
  });

  it("a local server: opens its models; a stopped one says how to start it", async () => {
    const rt = await h.boot();
    const stopped = h.stateFor(rt, ["__esc__"], {
      localDetector: new LocalDetector({
        fetchFn: (async () => {
          throw new TypeError("refused");
        }) as unknown as typeof fetch,
      }),
    });
    const res = await executeSlashCommand("/connect ollama", stopped);
    expect(res.message).toBe(
      "Ollama is not running. Start it with: ollama serve, then /connect again.",
    );

    const running = h.stateFor(rt, ["__esc__"], {
      localDetector: new LocalDetector({
        fetchFn: (async (u: string | URL | Request) => {
          if (String(u).includes("/api/tags")) {
            return new Response(JSON.stringify({ models: [{ name: "qwen3:8b" }] }));
          }
          if (String(u).includes("/api/show")) {
            return new Response(JSON.stringify({ capabilities: ["completion", "tools"] }));
          }
          throw new TypeError("refused");
        }) as unknown as typeof fetch,
      }),
    });
    await executeSlashCommand("/connect ollama", running);
    expect(running.opened[0]?.title).toBe("Model");
    expect(running.opened[0]?.items.map((i) => i.id)).toEqual(["ollama/qwen3:8b"]);
  });

  it("unknown provider: did-you-mean, no crash", async () => {
    const rt = await h.boot();
    const res = await executeSlashCommand("/connect opnai", h.stateFor(rt));
    expect(res.message).toContain("Unknown provider 'opnai'. Did you mean openai?");
  });

  it("history never keeps a key typed after /connect", async () => {
    const { sanitizeHistoryText } = await import("../../src/interactive/history.js");
    expect(sanitizeHistoryText("/connect openai sk-secret-abcdefghijklmnopqrstuvwxyz")).toBe(
      "/connect openai",
    );
    expect(sanitizeHistoryText("/connect")).toBe("/connect");
  });
});
