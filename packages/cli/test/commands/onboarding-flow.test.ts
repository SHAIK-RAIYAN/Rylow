import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { CredentialManager, ModelCatalog } from "@rylow/ai";
import { createInputModalState, inputModalComponent, lineWidth } from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InteractiveApp } from "../../src/interactive/app.js";
import {
  envVarHint,
  runOnboardingWizard,
  shouldRunOnboarding,
} from "../../src/interactive/onboarding.js";
import { createRuntime } from "../../src/runtime/bootstrap.js";
import { readUserSettings } from "../../src/runtime/settings-io.js";
import { createMockIo, ScriptedClient } from "../helpers/app-harness.js";
import {
  choose,
  ctrlC,
  offered,
  press,
  scrollback,
  typeText,
  until,
  waitModal,
  waitSelector,
} from "../helpers/wizard-driver.js";

const KEY_VARS = [
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "DEEPSEEK_API_KEY",
  "XAI_API_KEY",
  "MISTRAL_API_KEY",
  "OPENROUTER_API_KEY",
  "RYLOW_MODEL",
];

const noOllama = (async () => {
  throw new Error("ECONNREFUSED");
}) as unknown as typeof fetch;

function ollamaUp(): typeof fetch {
  return (async (url: string | URL) => {
    if (String(url).includes("/api/tags")) {
      return new Response(
        JSON.stringify({ models: [{ name: "qwen2.5-coder:7b" }, { name: "llama3.2" }] }),
      );
    }
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
}

describe("onboarding wizard (P13)", () => {
  let tmp: string;
  let home: string;
  const apps: InteractiveApp[] = [];

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-ob-"));
    home = path.join(tmp, "home");
    await fs.mkdir(home, { recursive: true });
    vi.stubEnv("RYLOW_HOME", home);
    for (const k of KEY_VARS) vi.stubEnv(k, "");
  });
  afterEach(async () => {
    for (const a of apps.splice(0)) a.exit(0);
    vi.unstubAllEnvs();
    await fs.rm(tmp, { recursive: true, force: true });
  });

  function credManager() {
    const store = new Map<string, string>();
    return new CredentialManager({
      credentialsPath: path.join(home, "credentials.json"),
      keyring: {
        isAvailable: async () => true,
        getPassword: async (_s, account) => store.get(account) ?? null,
        setPassword: async (_s, account, pw) => {
          store.set(account, pw);
        },
        deletePassword: async (_s, account) => {
          store.delete(account);
          return true;
        },
      },
    });
  }

  async function app(): Promise<InteractiveApp> {
    const { io } = createMockIo(100, 30);
    const a = new InteractiveApp({
      workspaceRoot: tmp,
      io,
      plain: false,
      trusted: true,
      processEvents: new EventEmitter(),
    });
    await a.init();
    apps.push(a);
    return a;
  }

  async function pickProvider(a: InteractiveApp, provider: string) {
    await waitSelector(a, "Choose AI Provider");
    choose(a, provider);
  }

  /** Model screen: take the recommended (first) one. */
  async function pickModel(a: InteractiveApp) {
    await waitSelector(a, "Choose Model");
    press(a, "enter");
  }

  it("opens on the provider list (no safety wall) with the big logo and detected keys", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-env-key-abcdefghijklmnop");
    const a = await app();
    const p = runOnboardingWizard(a, credManager(), { fetchFn: noOllama });
    await waitSelector(a, "Choose AI Provider");
    const text = scrollback(a);
    expect(text).toContain("██");
    expect(text).not.toContain("Rylow can read, edit, and run commands");
    expect(text).not.toContain("I understand");
    const items = a.getState().selector?.items ?? [];
    expect(items.find((i) => i.id === "ollama")?.group).toBe("Local (no key)");
    expect(items.find((i) => i.id === "ollama")?.description).toContain("Ollama not running");
    expect(items.find((i) => i.id === "openai")?.group).toBe("Cloud");
    expect(items.find((i) => i.id === "openai")?.badge).toContain("● key found");
    press(a, "escape");
    await p;
  });

  it("takes three screens (provider, key, model), then saves and says it is ready", async () => {
    const a = await app();
    const cm = credManager();
    const ok = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
    const p = runOnboardingWizard(a, cm, { fetchFn: ok });
    const screens: string[] = [];
    await waitSelector(a, "Choose AI Provider");
    screens.push("provider");
    choose(a, "google");
    await waitModal(a, "Google");
    screens.push("key");
    typeText(a, "AIzaSyTestKey1234567890");
    press(a, "enter");
    await waitSelector(a, "Choose Model");
    screens.push("model");
    // Nothing is stored until the model is chosen.
    expect((await cm.getStatus(["google"]))[0]?.hasCredential).toBe(false);
    press(a, "enter");
    const res = await p;
    expect(screens).toEqual(["provider", "key", "model"]);

    const want = new ModelCatalog().defaultFor("google");
    expect(res.completed).toBe(true);
    expect(res.model).toBe(want);
    const saved = await readUserSettings(home);
    expect((saved.model as { main: string }).main).toBe(want);
    expect((saved.onboarding as { completed: boolean }).completed).toBe(true);
    expect((await cm.getStatus(["google"]))[0]?.hasCredential).toBe(true);
    const text = scrollback(a);
    expect(text).toContain("✓ Key saved to");
    expect(text).toContain("✓ Ready. Ask anything.");
    expect(a.getState().selector).toBeFalsy();

    const rt = await createRuntime({
      cwd: tmp,
      fetchFn: noOllama,
      managedSettingsPath: path.join(home, "none.json"),
    });
    try {
      expect(rt.model).toBe(want);
      expect(
        shouldRunOnboarding(false, {
          modelResolved: Boolean(rt.model),
          skipped: rt.settings.onboarding?.skipped === true,
        }),
      ).toBe(false);
    } finally {
      await rt.dispose();
    }
  });

  it("an existing key skips the key screen: two screens only", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-env-key-abcdefghijklmnop");
    const a = await app();
    const p = runOnboardingWizard(a, credManager(), { fetchFn: noOllama });
    await pickProvider(a, "openai");
    await waitSelector(a, "Choose Model");
    expect(a.getState().inputModal).toBeFalsy();
    press(a, "enter");
    await p;
    expect(scrollback(a)).toContain("✓ Ready. Ask anything.");
  });

  it("a 401 re-prompts with the provider's message and stores only the good key", async () => {
    const a = await app();
    const cm = credManager();
    const fetchFn = (async (_u: unknown, init?: RequestInit) => {
      const h = JSON.stringify(init?.headers ?? {});
      return new Response("{}", { status: h.includes("BADKEYBADKEY12345") ? 401 : 200 });
    }) as unknown as typeof fetch;
    const p = runOnboardingWizard(a, cm, { fetchFn });
    await pickProvider(a, "google");
    await waitModal(a, "Google");
    typeText(a, "AIzaBADKEYBADKEY12345");
    press(a, "enter");
    await until(() => Boolean(a.getState().inputModal?.title.includes("rejected")));
    expect(scrollback(a)).toContain("key rejected by");
    typeText(a, "AIzaGOODKEYGOODKEY12345");
    press(a, "enter");
    await pickModel(a);
    await p;
    const cred = await cm.resolve("google");
    expect(cred?.value).toBe("AIzaGOODKEYGOODKEY12345");
  });

  it("no key entered: says so honestly instead of claiming it is ready", async () => {
    const a = await app();
    const cm = credManager();
    const p = runOnboardingWizard(a, cm, { fetchFn: noOllama });
    await pickProvider(a, "google");
    await waitModal(a, "Google");
    press(a, "escape");
    await pickModel(a);
    const res = await p;
    expect(res.completed).toBe(true);
    const text = scrollback(a);
    expect(text).toContain("no API key yet: run /login google");
    expect(text).not.toContain("✓ Ready");
    expect((await cm.getStatus(["google"]))[0]?.hasCredential).toBe(false);
  });

  it("the environment-variable tip uses PowerShell syntax on Windows, export elsewhere", () => {
    expect(envVarHint("GEMINI_API_KEY", "win32")).toBe('$env:GEMINI_API_KEY = "your-key"');
    expect(envVarHint("GEMINI_API_KEY", "linux")).toBe("export GEMINI_API_KEY=your-key");
    expect(envVarHint("GEMINI_API_KEY", "darwin")).not.toContain("$env:");
  });

  it("Esc at the key or model step keeps nothing: no key, no settings", async () => {
    const a = await app();
    const cm = credManager();
    const ok = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
    const p = runOnboardingWizard(a, cm, { fetchFn: ok });
    await pickProvider(a, "google");
    await waitModal(a, "Google");
    typeText(a, "AIzaSyTestKey1234567890");
    press(a, "enter");
    await waitSelector(a, "Choose Model");
    press(a, "escape");
    expect((await p).skipped).toBe(true);
    expect((await cm.getStatus(["google"]))[0]?.hasCredential).toBe(false);
    await expect(fs.access(path.join(home, "settings.json"))).rejects.toThrow();
  });

  it("'I'll set this up later' is remembered; Esc is not", async () => {
    const a = await app();
    const p = runOnboardingWizard(a, credManager(), { fetchFn: noOllama });
    await waitSelector(a, "Choose AI Provider");
    choose(a, "skip");
    const res = await p;
    expect(res.skipped).toBe(true);
    expect(scrollback(a)).toContain("Type /setup anytime");
    const saved = await readUserSettings(home);
    expect((saved.onboarding as { skipped: boolean }).skipped).toBe(true);
    const rt = await createRuntime({
      cwd: tmp,
      fetchFn: noOllama,
      managedSettingsPath: path.join(home, "none.json"),
    });
    try {
      expect(rt.model).toBe("");
      expect(
        shouldRunOnboarding(false, {
          modelResolved: false,
          skipped: rt.settings.onboarding?.skipped === true,
        }),
      ).toBe(false);
    } finally {
      await rt.dispose();
    }

    // Esc at the provider step saves nothing: the wizard returns next time.
    await fs.rm(path.join(home, "settings.json"));
    const b = await app();
    const p2 = runOnboardingWizard(b, credManager(), { fetchFn: noOllama });
    await waitSelector(b, "Choose AI Provider");
    press(b, "escape");
    expect((await p2).skipped).toBe(true);
    await expect(fs.access(path.join(home, "settings.json"))).rejects.toThrow();
    expect(shouldRunOnboarding(false, { modelResolved: false })).toBe(true);
  });

  it("Ollama running: lists installed models, saves one, and drops a stale effort", async () => {
    await fs.writeFile(
      path.join(home, "settings.json"),
      JSON.stringify({ model: { effort: "high" } }),
    );
    const a = await app();
    const p = runOnboardingWizard(a, credManager(), { fetchFn: ollamaUp() });
    await waitSelector(a, "Choose AI Provider");
    const ollama = a.getState().selector?.items.find((i) => i.id === "ollama");
    expect(ollama?.badge).toContain("running");
    expect(ollama?.description).toContain("2 models installed");
    choose(a, "ollama");
    await waitSelector(a, "Choose Model");
    expect(offered(a)).toEqual(["ollama/qwen2.5-coder:7b", "ollama/llama3.2"]);
    press(a, "enter");
    const res = await p;
    expect(res.model).toBe("ollama/qwen2.5-coder:7b");
    const saved = await readUserSettings(home);
    expect((saved.model as { main: string }).main).toBe("ollama/qwen2.5-coder:7b");
    expect((saved.model as { effort?: string }).effort).toBeUndefined();
    expect(scrollback(a)).toContain("✓ Ready. Ask anything.");
  });

  it("Ollama not running: says so and returns to the provider list", async () => {
    const a = await app();
    const p = runOnboardingWizard(a, credManager(), { fetchFn: noOllama });
    await waitSelector(a, "Choose AI Provider");
    choose(a, "ollama");
    await until(() => scrollback(a).includes("Ollama is not running"));
    await until(() => offered(a).includes("ollama"));
    expect(a.getState().selector?.title).toContain("Choose AI Provider");
    press(a, "escape");
    await p;
  });

  it("Ctrl+C in the wizard closes the modal and exits with 130", async () => {
    const { io } = createMockIo(100, 30);
    const a = new InteractiveApp({
      workspaceRoot: tmp,
      io,
      plain: false,
      trusted: true,
      modelClient: new ScriptedClient([]),
      processEvents: new EventEmitter(),
    });
    apps.push(a);
    const started = a.start();
    await waitSelector(a, "Choose AI Provider");
    ctrlC(a);
    await expect(started).resolves.toBe(130);
    expect(a.getState().selector).toBeFalsy();
  });

  it("Ctrl+C in the API-key input ends the program: no later screen, nothing saved", async () => {
    const { io } = createMockIo(100, 30);
    const a = new InteractiveApp({
      workspaceRoot: tmp,
      io,
      plain: false,
      trusted: true,
      modelClient: new ScriptedClient([]),
      processEvents: new EventEmitter(),
    });
    apps.push(a);
    const started = a.start();
    await waitSelector(a, "Choose AI Provider");
    choose(a, "google");
    await waitModal(a, "Google");
    typeText(a, "AIzaSyTestKey1234567890");
    ctrlC(a);
    await expect(started).resolves.toBe(130);
    expect(a.getState().selector).toBeFalsy();
    expect(a.getState().inputModal).toBeFalsy();
    await expect(fs.access(path.join(home, "settings.json"))).rejects.toThrow();
  });

  it("starts the wizard only when no model resolved", async () => {
    const { io } = createMockIo(100, 30);
    const a = new InteractiveApp({
      workspaceRoot: tmp,
      io,
      plain: false,
      trusted: true,
      model: "mock/echo",
      modelClient: new ScriptedClient([]),
      processEvents: new EventEmitter(),
    });
    apps.push(a);
    void a.start();
    await until(() => Boolean(a.getState()));
    await new Promise((r) => setTimeout(r, 50));
    expect(a.getState().selector).toBeFalsy();
  });

  it("with no model the welcome box says /setup and the wizard opens by itself", async () => {
    const { io } = createMockIo(100, 30);
    const a = new InteractiveApp({
      workspaceRoot: tmp,
      io,
      plain: false,
      trusted: true,
      modelClient: new ScriptedClient([]),
      processEvents: new EventEmitter(),
    });
    apps.push(a);
    void a.start();
    await waitSelector(a, "Choose AI Provider");
    const text = scrollback(a);
    expect(text).toContain("No model yet · type /setup to choose one");
    expect(text).not.toContain('Run "rylow"');
  });
});

describe("wizard layout (P13)", () => {
  it("a very long API key never widens the modal past the terminal", () => {
    const modal = createInputModalState("API key for Google", { masked: true });
    modal.buffer = "k".repeat(400);
    modal.cursor = 400;
    for (const width of [40, 80, 120]) {
      const lines = inputModalComponent.render(modal, { width, rows: 24 } as never);
      for (const line of lines) expect(lineWidth(line)).toBeLessThanOrEqual(width);
    }
  });
});
