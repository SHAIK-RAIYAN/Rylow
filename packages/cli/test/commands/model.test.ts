import { defaultCredentialManager } from "@rylow/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { executeSlashCommand } from "../../src/interactive/commands.js";
import { readUserSettings } from "../../src/runtime/settings-io.js";
import { useHarness } from "./harness.js";

const h = useHarness();

function fakeFetch(status: number): typeof fetch {
  return (async () => new Response("{}", { status })) as unknown as typeof fetch;
}

afterEach(async () => {
  await defaultCredentialManager.delete("openai").catch(() => undefined);
});

describe("/model (P13)", () => {
  it("badges a provider ready from STORED credentials, not just env keys", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    await defaultCredentialManager.store("openai", "sk-stored-key-abcdefghijklmnop");
    const rt = await h.boot();
    const st = h.stateFor(rt, ["__none__"]);
    await executeSlashCommand("/model", st);
    const items = st.opened[0]?.items ?? [];
    const openai = items.find((i) => String(i.id).startsWith("openai/"));
    const anthropic = items.find((i) => String(i.id).startsWith("anthropic/"));
    // Connected providers list under Ready; the others stay under Not connected.
    expect(openai?.group).toBe("Ready");
    expect(anthropic?.group).toBe("Not connected");
    expect(items.some((i) => i.label === "Refresh models…")).toBe(false);
  });

  it("selecting a model persists model.main", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test-abcdefghijklmnopqrstuv");
    const rt = await h.boot();
    const first = "anthropic/claude-sonnet-5-5";
    const st = h.stateFor(rt, [first]);
    await executeSlashCommand("/model", st);
    expect(st.model).toBe(first);
    expect((await readUserSettings(h.home())).model?.main).toBe(first);
  });

  it("an unknown ref gets suggestions and changes nothing", async () => {
    const rt = await h.boot();
    const st = h.stateFor(rt);
    const res = await executeSlashCommand("/model sonnet", st);
    expect(res.message).toContain("Unknown model 'sonnet'");
    expect(st.model).toBe("mock/echo");
  });
});

describe("/platform (P13)", () => {
  it("a provider without a key asks for one; with a key opens a filtered /model", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const rt = await h.boot();
    const noKey = h.stateFor(rt, ["anthropic"], { openTextInput: async () => null });
    const login = await executeSlashCommand("/platform", noKey);
    expect(login.message).toBe("Cancelled. Nothing was saved.");
    expect(noKey.opened).toHaveLength(1);

    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test-abcdefghijklmnopqrstuv");
    // List -> "Use ANTHROPIC_API_KEY?" (one Enter) -> the model list for that provider.
    const withKey = h.stateFor(rt, ["anthropic", "use", "__none__"], { fetchFn: fakeFetch(200) });
    await executeSlashCommand("/platform", withKey);
    expect(withKey.opened[1]?.title).toBe("Use ANTHROPIC_API_KEY for Anthropic?");
    const modelItems = withKey.opened[2]?.items ?? [];
    expect(modelItems.length).toBeGreaterThan(0);
    expect(modelItems.every((i) => String(i.id).startsWith("anthropic/"))).toBe(true);
  });
});

describe("/login validates the key (P13)", () => {
  it("a rejected key is not stored", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const rt = await h.boot();
    const st = h.stateFor(rt, [], { fetchFn: fakeFetch(401) });
    const res = await executeSlashCommand("/login openai sk-bad-key-abcdefghijklmnopqrstu", st);
    expect(res.message).toContain("rejected");
    expect(res.message).toContain("Not saved");
    const status = await defaultCredentialManager.getStatus(["openai"]);
    expect(status[0]?.hasCredential).toBe(false);
  });

  it("an accepted key is stored and never put in process.env", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const rt = await h.boot();
    const st = h.stateFor(rt, [], { fetchFn: fakeFetch(200) });
    const res = await executeSlashCommand("/login openai sk-good-key-abcdefghijklmnopqrstu", st);
    expect(res.message).toContain("OpenAI connected");
    expect((await defaultCredentialManager.getStatus(["openai"]))[0]?.hasCredential).toBe(true);
    expect(process.env.OPENAI_API_KEY).toBe("");
  });

  it("an inconclusive check (provider down) warns and still saves", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const rt = await h.boot();
    const st = h.stateFor(rt, [], { fetchFn: fakeFetch(503) });
    const res = await executeSlashCommand("/login openai sk-good-key-abcdefghijklmnopqrstu", st);
    expect(res.message).toContain("OpenAI connected");
    const text = st.committedLines
      .flat()
      .map((s) => s.text)
      .join(" ");
    expect(text).toContain("Could not test the OpenAI key");
  });

  it("re-prompts after a 401 and saves the second key", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const rt = await h.boot();
    const keys = ["sk-bad-1-abcdefghijklmnopqrstu", "sk-good-2-abcdefghijklmnopqrstu"];
    const seen: string[] = [];
    const fetchFn = (async (_u: unknown, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string>)?.Authorization ?? "";
      seen.push(auth);
      return new Response("{}", { status: auth.includes("bad-1") ? 401 : 200 });
    }) as unknown as typeof fetch;
    const st = h.stateFor(rt, [], { fetchFn, openTextInput: async () => keys.shift() ?? null });
    const res = await executeSlashCommand("/login openai", st);
    expect(res.message).toContain("OpenAI connected");
    expect(seen).toHaveLength(2);
  });
});
