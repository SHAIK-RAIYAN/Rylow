import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { CredentialManager, LocalDetector, ModelCatalog } from "@rylow/ai";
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
    // A session may still be flushing after exit (macOS): retry on ENOTEMPTY.
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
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

  const noDetect = () => new LocalDetector({ fetchFn: noOllama });
  const ok = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;

  function ollamaDetector() {
    return new LocalDetector({
      fetchFn: (async (url: string | URL, init?: RequestInit) => {
        const u = String(url);
        if (u.includes(":11434/api/tags")) {
          return new Response(
            JSON.stringify({
              models: [
                { name: "nomic-embed-text" },
                { name: "llama3.2:1b" },
                { name: "qwen3-coder:30b" },
              ],
            }),
          );
        }
        if (u.includes(":11434/api/show")) {
          const name = JSON.parse(String(init?.body)).model as string;
          const caps = name.includes("embed")
            ? ["embedding"]
            : name === "llama3.2:1b"
              ? ["completion"]
              : ["completion", "tools"];
          return new Response(JSON.stringify({ capabilities: caps }));
        }
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
    });
  }

  it("opens on 'Get started' with the logo, the found options first, then the three ways in", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-env-key-abcdefghijklmnop");
    const a = await app();
    const p = runOnboardingWizard(a, credManager(), { detector: ollamaDetector() });
    await waitSelector(a, "Get started");
    const text = scrollback(a);
    expect(text).toContain("██");
    expect(text).not.toContain("I understand");
    const items = a.getState().selector?.items ?? [];
    // Found: the tool-capable local model first, the model without tools last of the local ones,
    // never the embedding model; then the key that is already set.
    expect(items.map((i) => String(i.id))).toEqual([
      "local:ollama/qwen3-coder:30b",
      "local:ollama/llama3.2:1b",
      "key:openai",
      "free",
      "key",
      "local",
      "skip",
    ]);
    expect(items.find((i) => i.id === "local:ollama/llama3.2:1b")?.warn).toBe("no tools");
    expect(items.find((i) => i.id === "key:openai")?.description).toContain("key in env");
    expect(items.filter((i) => i.group === "Found")).toHaveLength(3);
    press(a, "escape");
    await p;
  });

  it("with nothing found it offers exactly three ways in, plus skip", async () => {
    const a = await app();
    const p = runOnboardingWizard(a, credManager(), { detector: noDetect() });
    await waitSelector(a, "Get started");
    expect(offered(a)).toEqual(["free", "key", "local", "skip"]);
    const labels = (a.getState().selector?.items ?? []).map((i) => i.label);
    expect(labels).toEqual([
      "Use a free model",
      "Use my API key",
      "Use a local model",
      "Skip for now",
    ]);
    press(a, "escape");
    await p;
  });

  it("a running local model is one Enter: saved, ready, no key asked", async () => {
    await fs.writeFile(
      path.join(home, "settings.json"),
      JSON.stringify({ model: { effort: "high" } }),
    );
    const a = await app();
    const p = runOnboardingWizard(a, credManager(), { detector: ollamaDetector() });
    await waitSelector(a, "Get started");
    press(a, "enter");
    const res = await p;
    expect(res).toMatchObject({ completed: true, model: "ollama/qwen3-coder:30b" });
    const saved = await readUserSettings(home);
    expect(saved.model).toMatchObject({ main: "ollama/qwen3-coder:30b" });
    // A stale effort from an earlier model is dropped.
    expect((saved.model as { effort?: string }).effort).toBeUndefined();
    expect((saved.onboarding as { completed: boolean }).completed).toBe(true);
    expect(scrollback(a)).toContain(
      "✓ Ready. Using qwen3-coder:30b (Ollama (Local)). /model changes it.",
    );
    expect(a.getState().status.isFree).toBe(true);
  });

  it("a key already in the environment is one Enter and is never copied to disk", async () => {
    vi.stubEnv("GEMINI_API_KEY", "AIzaEnvKeyEnvKeyEnvKey12345");
    const a = await app();
    const cm = credManager();
    const p = runOnboardingWizard(a, cm, { detector: noDetect() });
    await waitSelector(a, "Get started");
    expect(offered(a)[0]).toBe("key:google");
    press(a, "enter");
    const res = await p;
    expect(res.model).toBe(new ModelCatalog().defaultFor("google"));
    expect(scrollback(a)).toContain("GEMINI_API_KEY from your environment");
    // The free-tier note is shown once, through the consent check.
    expect(scrollback(a)).toContain("Free tier:");
    const status = await cm.getStatus(["google"]);
    expect(status[0]?.source).toBe("env");
    await expect(fs.access(path.join(home, "credentials.json"))).rejects.toThrow();
  });

  it("free model path is three screens: Get started, Free models, the key; the model is chosen for you", async () => {
    const a = await app();
    const cm = credManager();
    const p = runOnboardingWizard(a, cm, { fetchFn: ok, detector: noDetect() });
    const screens: string[] = [];
    await waitSelector(a, "Get started");
    screens.push("start");
    choose(a, "free");
    await waitSelector(a, "Free models");
    screens.push("provider");
    expect(offered(a)).toEqual(["openrouter", "google", "groq"]);
    choose(a, "google");
    await waitModal(a, "API key for Google");
    screens.push("key");
    typeText(a, "AIzaSyTestKey1234567890");
    press(a, "enter");
    const res = await p;
    expect(screens).toEqual(["start", "provider", "key"]);
    const want = new ModelCatalog().defaultFor("google");
    expect(res).toMatchObject({ completed: true, model: want, provider: "google" });
    expect((await cm.getStatus(["google"]))[0]?.hasCredential).toBe(true);
    const text = scrollback(a);
    expect(text).toContain("✓ Google key saved in");
    expect(text).toContain("✓ Ready. Using");
    expect(text).toContain("Free tier:");
    expect(a.getState().selector).toBeFalsy();

    const rt = await createRuntime({
      cwd: tmp,
      fetchFn: noOllama,
      managedSettingsPath: path.join(home, "none.json"),
    });
    try {
      expect(rt.model).toBe(want);
    } finally {
      await rt.dispose();
    }
  });

  it("OpenRouter free path picks the biggest free tool-capable model from the live list", async () => {
    const a = await app();
    const body = {
      data: [
        {
          id: "small/model:free",
          context_length: 8192,
          pricing: { prompt: "0", completion: "0" },
          supported_parameters: ["tools"],
        },
        {
          id: "qwen/qwen3-coder:free",
          context_length: 262144,
          pricing: { prompt: "0", completion: "0" },
          supported_parameters: ["tools"],
        },
        {
          id: "big/no-tools:free",
          context_length: 999999,
          pricing: { prompt: "0", completion: "0" },
          supported_parameters: [],
        },
      ],
    };
    const fetchFn = (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;
    const p = runOnboardingWizard(a, credManager(), { fetchFn, detector: noDetect() });
    await waitSelector(a, "Get started");
    choose(a, "free");
    await waitSelector(a, "Free models");
    choose(a, "openrouter");
    await waitModal(a, "API key for OpenRouter");
    typeText(a, "sk-or-v1-testkey-abcdefghijklmnopqrstuv");
    press(a, "enter");
    const res = await p;
    expect(res.model).toBe("openrouter/qwen/qwen3-coder:free");
    expect((await readUserSettings(home)).model).toMatchObject({
      main: "openrouter/qwen/qwen3-coder:free",
    });
    expect(a.getState().status.isFree).toBe(true);
  });

  it("'Use my API key' lists providers (not the free group) and needs only the key", async () => {
    const a = await app();
    const cm = credManager();
    const p = runOnboardingWizard(a, cm, { fetchFn: ok, detector: noDetect() });
    await waitSelector(a, "Get started");
    choose(a, "key");
    await waitSelector(a, "Choose a provider");
    expect(offered(a)[0]).toBe("openai");
    expect(offered(a)).not.toContain("openrouter");
    press(a, "enter");
    await waitModal(a, "API key for OpenAI");
    typeText(a, "sk-test-key-abcdefghijklmnopqrstu");
    press(a, "enter");
    const res = await p;
    expect(res.model).toBe(new ModelCatalog().defaultFor("openai"));
    expect(scrollback(a)).not.toContain("Free tier:");
    expect((await cm.resolve("openai"))?.value).toBe("sk-test-key-abcdefghijklmnopqrstu");
  });

  it("a rejected key is asked for at most three times; nothing is stored; it returns to the start", async () => {
    const a = await app();
    const cm = credManager();
    const rejects = (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
    const p = runOnboardingWizard(a, cm, { fetchFn: rejects, detector: noDetect() });
    await waitSelector(a, "Get started");
    choose(a, "free");
    await waitSelector(a, "Free models");
    choose(a, "google");
    for (let i = 1; i <= 3; i++) {
      await waitModal(a, "API key for Google");
      if (i > 1) expect(a.getState().inputModal?.title).toContain("rejected");
      typeText(a, `AIzaBADKEYBADKEY1234${i}`);
      press(a, "enter");
    }
    // Back on the first screen, not asking a fourth time.
    await waitSelector(a, "Get started");
    expect(scrollback(a)).toContain("rejected the key (401)");
    expect(scrollback(a)).toContain("Gave up after 3 tries");
    press(a, "escape");
    await p;
    expect((await cm.getStatus(["google"]))[0]?.hasCredential).toBe(false);
  });

  it("Esc at the key prompt goes back to the start and keeps nothing", async () => {
    const a = await app();
    const cm = credManager();
    const p = runOnboardingWizard(a, cm, { fetchFn: ok, detector: noDetect() });
    await waitSelector(a, "Get started");
    choose(a, "key");
    await waitSelector(a, "Choose a provider");
    press(a, "enter");
    await waitModal(a, "API key for OpenAI");
    press(a, "escape");
    await waitSelector(a, "Get started");
    press(a, "escape");
    expect((await p).skipped).toBe(true);
    expect((await cm.getStatus(["openai"]))[0]?.hasCredential).toBe(false);
  });

  it("the environment-variable tip uses PowerShell syntax on Windows, export elsewhere", () => {
    expect(envVarHint("GEMINI_API_KEY", "win32")).toBe('$env:GEMINI_API_KEY = "your-key"');
    expect(envVarHint("GEMINI_API_KEY", "linux")).toBe("export GEMINI_API_KEY=your-key");
    expect(envVarHint("GEMINI_API_KEY", "darwin")).not.toContain("$env:");
  });

  it("Skip and Esc are both remembered, so the wizard does not return every launch", async () => {
    for (const how of ["skip", "escape"] as const) {
      await fs.rm(path.join(home, "settings.json"), { force: true });
      const a = await app();
      const p = runOnboardingWizard(a, credManager(), { detector: noDetect() });
      await waitSelector(a, "Get started");
      if (how === "skip") choose(a, "skip");
      else press(a, "escape");
      const res = await p;
      expect(res.skipped).toBe(true);
      expect(scrollback(a)).toContain("No model yet. /connect adds one.");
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
    }
  });

  it("'Use a local model' with Ollama up: lists chat models only, saves the pick", async () => {
    const a = await app();
    const p = runOnboardingWizard(a, credManager(), { detector: ollamaDetector() });
    await waitSelector(a, "Get started");
    choose(a, "local");
    await waitSelector(a, "Local models");
    expect(offered(a)).toEqual(["ollama/qwen3-coder:30b", "ollama/llama3.2:1b"]);
    press(a, "enter");
    expect((await p).model).toBe("ollama/qwen3-coder:30b");
  });

  it("'Use a local model' with nothing running says how to start one and returns", async () => {
    const a = await app();
    const p = runOnboardingWizard(a, credManager(), { detector: noDetect() });
    await waitSelector(a, "Get started");
    choose(a, "local");
    await until(() => scrollback(a).includes("No local model server found"));
    expect(scrollback(a)).toContain("Start Ollama (ollama serve) or LM Studio");
    await waitSelector(a, "Get started");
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
    await waitSelector(a, "Get started");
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
    await waitSelector(a, "Get started");
    choose(a, "free");
    await waitSelector(a, "Free models");
    choose(a, "google");
    await waitModal(a, "API key for Google");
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
    await waitSelector(a, "Get started");
    const text = scrollback(a);
    expect(text).toContain("No model yet · type /connect to add one");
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
