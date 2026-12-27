import { defaultCredentialManager, LocalDetector } from "@rylow/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { executeSlashCommand } from "../../src/interactive/commands.js";
import { readUserSettings } from "../../src/runtime/settings-io.js";
import { useHarness } from "./harness.js";

const h = useHarness();
const ok = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
const lines = (st: { committedLines: Array<Array<{ text: string }>> }) =>
  st.committedLines.map((l) => l.map((s) => s.text).join("")).join("\n");

afterEach(async () => {
  for (const id of ["openai", "google", "anthropic"]) {
    await defaultCredentialManager.delete(id).catch(() => undefined);
  }
});

describe("/model switching (UX2-P05)", () => {
  it("Enter uses the model and saves it as the default; it is also remembered as recent", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test-abcdefghijklmnopqrstuv");
    const rt = await h.boot();
    const st = h.stateFor(rt, ["anthropic/claude-sonnet-5-5"]);
    const res = await executeSlashCommand("/model", st);
    expect(res.message).toBe("✓ Using claude-sonnet-5-5 (saved as default)");
    const saved = await readUserSettings(h.home());
    expect(saved.model).toMatchObject({
      main: "anthropic/claude-sonnet-5-5",
      recent: ["anthropic/claude-sonnet-5-5"],
    });
  });

  it("Tab uses it for this session only: the saved default is untouched", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test-abcdefghijklmnopqrstuv");
    const rt = await h.boot();
    await executeSlashCommand(
      "/model anthropic/claude-opus-5-5",
      h.stateFor(rt, [], { fetchFn: ok }),
    );
    const st = h.stateFor(rt, ["anthropic/claude-sonnet-5-5@tab"]);
    const res = await executeSlashCommand("/model", st);
    expect(res.message).toBe("✓ Using claude-sonnet-5-5 (this session only)");
    expect(st.model).toBe("anthropic/claude-sonnet-5-5");
    const saved = await readUserSettings(h.home());
    expect(saved.model).toMatchObject({
      main: "anthropic/claude-opus-5-5",
      recent: ["anthropic/claude-sonnet-5-5", "anthropic/claude-opus-5-5"],
    });
  });

  it("the picker offers the two keys in its footer and ranks fuzzily", async () => {
    const rt = await h.boot();
    let options: { footer?: string; hotkeys?: string[]; fuzzy?: boolean } | undefined;
    const st = h.stateFor(rt, ["__esc__"]);
    const open = st.openSelector;
    st.openSelector = (async (title: string, items: never[], o?: typeof options) => {
      options = o;
      return open?.(title, items);
    }) as never;
    await executeSlashCommand("/model", st);
    expect(options?.fuzzy).toBe(true);
    expect(options?.hotkeys).toContain("tab");
    expect(options?.footer).toContain("Enter Use + save");
    expect(options?.footer).toContain("Tab This session");
  });

  it("a model whose provider is not connected offers /connect, then switches on success", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const rt = await h.boot();
    const st = h.stateFor(rt, ["openai/gpt-6.2-sol"], {
      fetchFn: ok,
      openTextInput: async () => "sk-fresh-key-abcdefghijklmnopqrstuvwx",
    });
    const res = await executeSlashCommand("/model", st);
    expect(lines(st)).toContain("OpenAI is not connected.");
    expect(lines(st)).toContain("OpenAI connected.");
    expect(res.message).toBe("✓ Using gpt-6.2-sol (saved as default)");
    expect(st.model).toBe("openai/gpt-6.2-sol");
  });

  it("cancelling the connect step leaves the model alone", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const rt = await h.boot();
    const st = h.stateFor(rt, ["openai/gpt-6.2-sol"], { openTextInput: async () => null });
    await executeSlashCommand("/model", st);
    expect(st.model).toBe("mock/echo");
    expect((await readUserSettings(h.home())).model?.main).toBeUndefined();
  });

  it("typed in plain output: switches and says what is missing", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const rt = await h.boot();
    const st = h.stateFor(rt);
    const res = await executeSlashCommand("/model openai/gpt-6.2-sol", st);
    expect(st.model).toBe("openai/gpt-6.2-sol");
    expect(res.message).toContain("⚠ OpenAI is not connected. Run /connect openai before asking.");
  });

  it("warns when the chat no longer fits the new window", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test-abcdefghijklmnopqrstuv");
    const rt = await h.boot();
    const st = h.stateFor(rt, [], { contextWindowOf: () => 200_000 });
    st.lastContextTokens = 5_000_000;
    const res = await executeSlashCommand("/model anthropic/claude-sonnet-5-5", st);
    expect(res.message).toMatch(
      /⚠ This chat uses [\d.]+[kM] tokens; claude-sonnet-5-5 holds [\d.]+[kM]\. Run \/compact first\./,
    );
    // Still switched: the warning informs, it does not block.
    expect(st.model).toBe("anthropic/claude-sonnet-5-5");
  });

  it("resets an effort level the new model cannot take, and keeps one it can", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test-abcdefghijklmnopqrstuv");
    vi.stubEnv("OPENAI_API_KEY", "sk-test-abcdefghijklmnopqrstuvwxyz");
    const rt = await h.boot();
    const st = h.stateFor(rt, [], { fetchFn: ok });
    st.status.effort = "high";
    await executeSlashCommand("/effort high", st);
    const kept = await executeSlashCommand("/model anthropic/claude-opus-5-5", st);
    expect(st.status.effort).toBe("high");
    expect(kept.message).not.toContain("Effort reset");
    const reset = await executeSlashCommand("/model openai/gpt-6.2-sol", st);
    expect(st.status.effort).toBeUndefined();
    expect(reset.message).toContain("Effort reset: this model does not take that level.");
    expect((await readUserSettings(h.home())).model?.effort).toBeUndefined();
  });

  it("a free tier that may log prompts is said once, then never again", async () => {
    vi.stubEnv("GEMINI_API_KEY", "AIza-test-key-abcdefghijklmnopqrstuvwxyz");
    const rt = await h.boot();
    const first = h.stateFor(rt);
    await executeSlashCommand("/model google/gemini-3.8-flash", first);
    expect(lines(first)).toContain(
      "Free tier: Free-tier prompts and responses are used to improve Google products",
    );
    const second = h.stateFor(rt);
    await executeSlashCommand("/model google/gemini-3.8-flash", second);
    expect(lines(second)).not.toContain("Free tier:");
  });

  it("a paid model on a provider with a free tier note says nothing", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test-abcdefghijklmnopqrstuvwxyz");
    const rt = await h.boot();
    const st = h.stateFor(rt);
    await executeSlashCommand("/model openai/gpt-6.2-sol", st);
    expect(lines(st)).not.toContain("Free tier:");
  });

  it("local models: no catalog warning, free badge on, window from the server", async () => {
    const rt = await h.boot();
    const detector = new LocalDetector({
      fetchFn: (async (u: string | URL | Request) => {
        if (String(u).includes("/api/tags")) {
          return new Response(JSON.stringify({ models: [{ name: "qwen3-coder:30b" }] }));
        }
        if (String(u).includes("/api/show")) {
          return new Response(JSON.stringify({ capabilities: ["completion", "tools"] }));
        }
        throw new TypeError("refused");
      }) as unknown as typeof fetch,
    });
    await detector.refresh();
    const st = h.stateFor(rt, ["ollama/qwen3-coder:30b"], { localDetector: detector });
    const res = await executeSlashCommand("/model", st);
    expect(res.message).toBe("✓ Using qwen3-coder:30b (saved as default)");
    expect(st.status.isFree).toBe(true);
  });

  it("/model refresh asks providers for their lists without opening a picker", async () => {
    const rt = await h.boot();
    const st = h.stateFor(rt);
    const res = await executeSlashCommand("/model refresh", st);
    expect(res.message).toContain("Refreshed:");
    expect(st.opened).toHaveLength(0);
  });
});
