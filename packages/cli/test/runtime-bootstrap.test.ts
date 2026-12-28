import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  CredentialManager,
  MockKeyringAdapter,
  PROVIDER_ENV_VARS,
  ProviderRegistry,
} from "@rylow/ai";
import { computeProjectId, WorkspaceTrustStore } from "@rylow/core";
import { canonicalWorkspaceRoot } from "@rylow/sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runHeadless } from "../src/headless/runner.js";
import {
  createRuntime,
  NO_MODEL_MESSAGE,
  NO_MODEL_TUI_MESSAGE,
  type Runtime,
} from "../src/runtime/bootstrap.js";

/** Registry whose credential lookup sees only a temp file store and no keychain. */
function isolatedRegistry(home: string): ProviderRegistry {
  return new ProviderRegistry({
    credentialManager: new CredentialManager({
      credentialsPath: path.join(home, "credentials.json"),
      keyring: Object.assign(new MockKeyringAdapter(), { isMockAvailable: false }),
    }),
  });
}

/** fetch that behaves like an unreachable Ollama server. */
const noOllama = (async () => {
  throw new Error("ECONNREFUSED");
}) as unknown as typeof fetch;

describe("createRuntime (P03-T01)", () => {
  let home: string;
  let workspace: string;
  const runtimes: Runtime[] = [];

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-boot-home-"));
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-boot-ws-"));
    vi.stubEnv("RYLOW_HOME", home);
    vi.stubEnv("RYLOW_MODEL", "");
    vi.stubEnv("RYLOW_MODE", "");
    for (const vars of Object.values(PROVIDER_ENV_VARS)) {
      for (const v of vars) vi.stubEnv(v, "");
    }
  });

  afterEach(async () => {
    for (const rt of runtimes.splice(0)) await rt.dispose();
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(workspace, { recursive: true, force: true });
  });

  async function boot(
    flags: Parameters<typeof createRuntime>[0]["flags"] = {},
    extra: Partial<Parameters<typeof createRuntime>[0]> = {},
  ): Promise<Runtime> {
    const rt = await createRuntime({
      cwd: workspace,
      flags,
      rylowHome: home,
      managedSettingsPath: path.join(home, "no-managed.json"),
      registry: isolatedRegistry(home),
      fetchFn: noOllama,
      ...extra,
    });
    runtimes.push(rt);
    return rt;
  }

  async function writeUserSettings(value: unknown): Promise<void> {
    await fs.writeFile(path.join(home, "settings.json"), JSON.stringify(value), "utf8");
  }

  it("reads model.main from the user's settings.json", async () => {
    await writeUserSettings({ model: { main: "google/gemini-2.5-flash" } });
    const rt = await boot();
    expect(rt.model).toBe("google/gemini-2.5-flash");
    expect(rt.modelInfo?.family).toBe("google-genai");
    expect(rt.modelInfo?.provider).toBe("google");
  });

  it("--model overrides settings", async () => {
    await writeUserSettings({ model: { main: "google/gemini-2.5-flash" } });
    const rt = await boot({ model: "anthropic/claude-sonnet-5-5" });
    expect(rt.model).toBe("anthropic/claude-sonnet-5-5");
  });

  it("RYLOW_MODEL overrides settings but not --model", async () => {
    await writeUserSettings({ model: { main: "google/gemini-2.5-flash" } });
    vi.stubEnv("RYLOW_MODEL", "xai/grok-4.7");
    expect((await boot()).model).toBe("xai/grok-4.7");
    expect((await boot({ model: "openai/gpt-5.3-codex" })).model).toBe("openai/gpt-5.3-codex");
  });

  it("falls back to the default model of a provider with stored credentials", async () => {
    const registry = isolatedRegistry(home);
    await registry
      .getCredentialManager()
      .store("anthropic", "sk-ant-test-0000000000", { preferFile: true });
    const rt = await boot({}, { registry });
    expect(rt.model.startsWith("anthropic/")).toBe(true);
  });

  it("falls back to the first local Ollama model", async () => {
    const fetchFn = (async (url: string) => {
      expect(String(url)).toBe("http://localhost:11434/api/tags");
      return new Response(JSON.stringify({ models: [{ name: "qwen2.5-coder:7b" }] }));
    }) as unknown as typeof fetch;
    const rt = await boot({}, { fetchFn });
    expect(rt.model).toBe("ollama/qwen2.5-coder:7b");
  });

  it("reads an Ollama model's real context from /api/show, capped at num_ctx (P06-T11)", async () => {
    const shows: string[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/api/show")) {
        shows.push(String(init?.body));
        return new Response(JSON.stringify({ model_info: { "qwen2.context_length": 32768 } }));
      }
      return new Response(JSON.stringify({ models: [{ name: "qwen2.5-coder:7b" }] }));
    }) as unknown as typeof fetch;
    const rt = await boot({}, { fetchFn });
    expect(rt.model).toBe("ollama/qwen2.5-coder:7b");
    expect(rt.modelInfo?.contextWindow).toBe(32768);
    expect(shows).toEqual([JSON.stringify({ model: "qwen2.5-coder:7b" })]);

    // A 128k model is capped at the 32768 num_ctx Rylow sends.
    const big = (async (url: string) =>
      String(url).endsWith("/api/show")
        ? new Response(JSON.stringify({ model_info: { "llama.context_length": 131072 } }))
        : new Response(
            JSON.stringify({ models: [{ name: "llama3.3" }] }),
          )) as unknown as typeof fetch;
    const rt2 = await boot({}, { fetchFn: big });
    expect(rt2.modelInfo?.contextWindow).toBe(32768);
  });

  it("returns an empty model when nothing is configured", async () => {
    const rt = await boot();
    expect(rt.model).toBe("");
    expect(rt.modelInfo).toBeUndefined();
  });

  it("mode: flag, then settings, then 'ask' (never the schema default)", async () => {
    expect((await boot({ model: "mock/echo" })).mode).toBe("ask");
    await writeUserSettings({ permissions: { mode: "plan" } });
    expect((await boot({ model: "mock/echo" })).mode).toBe("plan");
    expect((await boot({ model: "mock/echo", mode: "auto" })).mode).toBe("auto");
  });

  it("permissions.allowYolo gates yolo (P08-T03)", async () => {
    await expect(boot({ model: "mock/echo", mode: "yolo" })).rejects.toThrow(/allowYolo/);
    // A saved yolo falls back to ask with a visible warning instead of bricking startup.
    await writeUserSettings({ permissions: { mode: "yolo" } });
    const rt = await boot({ model: "mock/echo" });
    expect(rt.mode).toBe("ask");
    expect(rt.settingsWarnings.join(" ")).toMatch(/allowYolo/);
    await writeUserSettings({ permissions: { mode: "yolo", allowYolo: true } });
    expect((await boot({ model: "mock/echo" })).mode).toBe("yolo");
    expect((await boot({ model: "mock/echo", mode: "yolo" })).mode).toBe("yolo");
  });

  it("rejects an invalid mode with the list of valid modes", async () => {
    await expect(boot({ model: "mock/echo", mode: "turbo" })).rejects.toThrow(
      /Invalid approval mode 'turbo'.*plan, ask, auto-edit, auto, yolo/,
    );
  });

  it("effort: flag, then settings model.effort", async () => {
    await writeUserSettings({ model: { main: "mock/echo", effort: "low" } });
    expect((await boot()).effort).toBe("low");
    expect((await boot({ effort: "high" })).effort).toBe("high");
  });

  it("creates checkpoints under the project's own id", async () => {
    const rt = await boot({ model: "mock/echo" });
    expect(path.basename(rt.checkpoints.shadowGitDir)).toBe(`${computeProjectId(workspace)}.git`);
  });

  it("P04-T04: a new folder is untrusted and undecided; the answer persists", async () => {
    await fs.mkdir(path.join(workspace, ".rylow"), { recursive: true });
    await fs.writeFile(
      path.join(workspace, ".rylow", "settings.json"),
      JSON.stringify({ permissions: { rules: [{ effect: "allow", tool: "shell" }] } }),
      "utf8",
    );

    const first = await boot({ model: "mock/echo" });
    expect(first.trusted).toBe(false);
    expect(first.trustDecided).toBe(false);
    // The repository's own allow rule is held back while untrusted.
    expect(first.settings.permissions.rules).toEqual([]);

    await first.setTrusted(true);
    expect(first.trusted).toBe(true);
    expect(first.settings.permissions.rules).toEqual([
      { effect: "allow", tool: "shell", scope: "project" },
    ]);

    const second = await boot({ model: "mock/echo" });
    expect(second.trusted).toBe(true);
    expect(second.trustDecided).toBe(true);
  });

  it("P04-T04: a declined folder stays untrusted and is not asked again", async () => {
    const first = await boot({ model: "mock/echo" });
    await first.setTrusted(false);
    const second = await boot({ model: "mock/echo" });
    expect(second.trusted).toBe(false);
    expect(second.trustDecided).toBe(true);
  });
});

describe("computeProjectId (P03-T01)", () => {
  it("is stable across spelling differences of the same directory", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-pid-"));
    try {
      const real = await fs.realpath(dir);
      expect(computeProjectId(dir)).toBe(computeProjectId(real));
      if (process.platform === "win32") {
        expect(computeProjectId(real.toUpperCase())).toBe(computeProjectId(real.toLowerCase()));
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("rylow run without a model (P03-T01)", () => {
  beforeEach(() => {
    vi.stubEnv("RYLOW_MODEL", "");
    for (const vars of Object.values(PROVIDER_ENV_VARS)) {
      for (const v of vars) vi.stubEnv(v, "");
    }
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("exits 2 with setup guidance", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-boot-nomodel-"));
    vi.stubEnv("RYLOW_HOME", home);
    // No Ollama in tests: the global fetch guard only lets loopback through, and
    // nothing listens on the Ollama port in CI. Force it unreachable regardless.
    const realFetch = globalThis.fetch;
    globalThis.fetch = noOllama;
    let stderr = "";
    try {
      const result = await runHeadless({
        prompt: "hello",
        workspaceRoot: home,
        io: { stdout: { write: () => true }, stderr: { write: (s: string) => (stderr += s) } },
      });
      expect(result.exitCode).toBe(2);
      expect(stderr).toContain(NO_MODEL_MESSAGE);
      // No session is created for a run that cannot start.
      await expect(fs.access(path.join(home, "sessions"))).rejects.toThrow();
    } finally {
      globalThis.fetch = realFetch;
      await fs.rm(home, { recursive: true, force: true });
    }
  });
});

describe("rylow run with a model but no API key (P03-T02)", () => {
  beforeEach(() => {
    vi.stubEnv("OPENAI_API_KEY", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("fails with PROVIDER_AUTH_MISSING and a non-zero exit code", async () => {
    const ws = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-auth-missing-"));
    let stdout = "";
    let stderr = "";
    try {
      const io = {
        stdout: { write: (s: string) => (stdout += s) },
        stderr: { write: (s: string) => (stderr += s) },
      };
      const json = await runHeadless({
        prompt: "Inspect workspace status.",
        model: "openai/gpt-5.3-codex",
        workspaceRoot: ws,
        json: true,
        io,
      });
      expect(json.exitCode).toBe(1);
      const errorEvents = stdout
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { type: string; data: { error?: { code: string } } })
        .filter((e) => e.type === "error.raised");
      expect(errorEvents.map((e) => e.data.error?.code)).toContain("PROVIDER_AUTH_MISSING");

      stdout = "";
      const plain = await runHeadless({
        prompt: "Inspect workspace status.",
        model: "openai/gpt-5.3-codex",
        workspaceRoot: ws,
        io,
      });
      expect(plain.exitCode).toBe(1);
      expect(stdout).toBe("");
      expect(stderr).toContain("No API key for openai");
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
    }
  });
});

describe("TUI card for missing credentials (P03-T02)", () => {
  it("renders an auth error with the /connect hint", async () => {
    const { formatActionableError } = await import("../src/interactive/errors.js");
    const lines = formatActionableError(
      {
        code: "PROVIDER_AUTH_MISSING",
        class: "auth",
        retryable: false,
        audience: "user",
        userMessage: 'No API key for openai. Run "rylow auth login openai" or set OPENAI_API_KEY.',
      },
      { model: "openai/gpt-5.3-codex" },
    );
    const text = lines.map((l) => l.map((s) => s.text).join("")).join("\n");
    expect(text).toContain("No API key for OpenAI.");
    expect(text).toContain("/connect openai");
  });
});

describe("rylow run with a bare model id (P03-T03)", () => {
  it("exits 2 with MODEL_UNRESOLVED guidance instead of guessing a provider", async () => {
    const ws = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-bare-model-"));
    let stderr = "";
    try {
      const result = await runHeadless({
        prompt: "hello",
        model: "gpt-something",
        workspaceRoot: ws,
        io: { stdout: { write: () => true }, stderr: { write: (s: string) => (stderr += s) } },
      });
      expect(result.exitCode).toBe(2);
      expect(stderr).toContain("Cannot determine the provider of model 'gpt-something'");
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
    }
  });
});

describe("system prompt reaches the model (P03-T04)", () => {
  it("headless sends the real prompt with OS, shell and AGENTS.md", async () => {
    const ws = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-prompt-e2e-"));
    const trustHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-prompt-e2e-home-"));
    vi.stubEnv("RYLOW_HOME", trustHome);
    try {
      // Repository instructions load only for a folder the user trusts.
      const trustStore = new WorkspaceTrustStore({
        trustFilePath: path.join(trustHome, "trust.json"),
      });
      await trustStore.load();
      await trustStore.trust(canonicalWorkspaceRoot(ws));
      await fs.writeFile(path.join(ws, "AGENTS.md"), "PROMPT_E2E_MARKER\n", "utf8");
      const systems: string[] = [];
      const modelClient = {
        async *stream(req: { system: Array<{ text: string }> }) {
          systems.push(req.system.map((s) => s.text).join("\n"));
          yield { type: "start" as const };
          yield {
            type: "end" as const,
            stopReason: "end_turn" as const,
            message: {
              role: "assistant" as const,
              content: [{ type: "text" as const, text: "ok" }],
            },
          };
        },
      };
      const result = await runHeadless({
        prompt: "which OS?",
        model: "mock/echo",
        workspaceRoot: ws,
        modelClient: modelClient as never,
        io: { stdout: { write: () => true }, stderr: { write: () => true } },
      });
      expect(result.exitCode).toBe(0);
      const sent = systems[0] ?? "";
      const { getShellInfo } = await import("@rylow/sandbox");
      const platform = { win32: "Windows", darwin: "macOS", linux: "Linux" }[
        process.platform as "win32"
      ];
      expect(sent).toContain(`- Platform: ${platform ?? process.platform}`);
      const shell = getShellInfo().name;
      expect(sent).toContain(
        shell === "pwsh"
          ? "pwsh (PowerShell 7)"
          : shell === "powershell"
            ? "Windows PowerShell 5.1"
            : shell,
      );
      expect(sent).toContain("PROMPT_E2E_MARKER");
      expect(sent).toContain("# Approval mode: ask");
    } finally {
      vi.unstubAllEnvs();
      await fs.rm(trustHome, { recursive: true, force: true });
      await fs.rm(ws, { recursive: true, force: true });
    }
  });

  it("RYLOW_DEBUG_PROMPT=1 prints the prompt to stderr and exits 0", async () => {
    const ws = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-debug-prompt-"));
    vi.stubEnv("RYLOW_DEBUG_PROMPT", "1");
    let stderr = "";
    try {
      const result = await runHeadless({
        prompt: "x",
        workspaceRoot: ws,
        io: { stdout: { write: () => true }, stderr: { write: (s: string) => (stderr += s) } },
      });
      expect(result.exitCode).toBe(0);
      expect(stderr).toContain("You are Rylow, a terminal-based AI coding agent.");
      expect(stderr).toContain("# Environment");
    } finally {
      vi.unstubAllEnvs();
      await fs.rm(ws, { recursive: true, force: true });
    }
  });
});

describe("system prompt refresh in the TUI (P03-T04)", () => {
  it("rebuilds the prompt after /mode", async () => {
    const ws = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-prompt-refresh-"));
    try {
      const systems: string[] = [];
      const modelClient = {
        async *stream(req: { system: Array<{ text: string }> }) {
          systems.push(req.system.map((s) => s.text).join("\n"));
          yield { type: "start" as const };
          yield {
            type: "end" as const,
            stopReason: "end_turn" as const,
            message: {
              role: "assistant" as const,
              content: [{ type: "text" as const, text: "ok" }],
            },
          };
        },
      };
      const { InteractiveApp } = await import("../src/interactive/app.js");
      const app = new InteractiveApp({
        workspaceRoot: ws,
        model: "mock/echo",
        modelClient: modelClient as never,
        plain: true,
        io: { stdout: { write: () => true }, env: { NO_COLOR: "1" } },
      });
      await app.init();
      await app.runTurn("one");
      await (app as unknown as { handleSubmission(t: string): Promise<void> }).handleSubmission(
        "/mode plan",
      );
      await app.runTurn("two");
      expect(systems[0]).toContain("# Approval mode: ask");
      expect(systems[1]).toContain("PLAN mode");
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
    }
  });
});

describe("settings warnings are visible (P03-T06)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("TUI shows them under the banner and headless prints them to stderr", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-warn-home-"));
    const ws = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-warn-ws-"));
    vi.stubEnv("RYLOW_HOME", home);
    try {
      await fs.writeFile(path.join(home, "settings.json"), "{ broken", "utf8");
      const { InteractiveApp } = await import("../src/interactive/app.js");
      const app = new InteractiveApp({
        workspaceRoot: ws,
        model: "mock/echo",
        plain: true,
        io: { stdout: { write: () => true }, env: { NO_COLOR: "1" } },
      });
      await app.init();
      const text = app
        .getState()
        .committedLines.map((l) => l.map((s) => s.text).join(""))
        .join("\n");
      expect(text).toMatch(/settings\.json is invalid JSON/);
      // The recall index keeps index.db open; release it before the temp dir is removed.
      await app.dispose();

      vi.stubEnv("RYLOW_DEBUG_PROMPT", "1");
      let stderr = "";
      await runHeadless({
        prompt: "x",
        workspaceRoot: ws,
        io: { stdout: { write: () => true }, stderr: { write: (s: string) => (stderr += s) } },
      });
      expect(stderr).toMatch(/Warning: settings: .*settings\.json is invalid JSON/);
    } finally {
      await fs.rm(home, { recursive: true, force: true });
      await fs.rm(ws, { recursive: true, force: true });
    }
  });

  it("skips automatic repo-map walking when launched in the user home directory", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-homemap-"));
    vi.stubEnv("RYLOW_HOME", home);
    try {
      const rt = await createRuntime({
        cwd: os.homedir(),
        model: "mock/echo",
        trusted: false,
      });
      const t0 = performance.now();
      const map = await rt.contextDeps().repoMap?.();
      expect(map).toBeUndefined();
      expect(performance.now() - t0).toBeLessThan(100);
      await rt.dispose();
    } finally {
      await fs.rm(home, { recursive: true, force: true });
    }
  });

  it("prewarmRepoMap indexes in the background so the first turn finds the map ready (UX5-P01)", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-prewarm-home-"));
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-prewarm-ws-"));
    vi.stubEnv("RYLOW_HOME", home);
    try {
      await fs.mkdir(path.join(workspace, "src"), { recursive: true });
      for (let i = 0; i < 30; i++) {
        const next = (i + 1) % 30;
        await fs.writeFile(
          path.join(workspace, "src", `m${i}.ts`),
          `import { f${next} } from "./m${next}";\nexport function f${i}() {}\n`,
        );
      }
      const rt = await createRuntime({ cwd: workspace, model: "mock/echo", trusted: false });
      rt.prewarmRepoMap();
      // The first turn's call joins the build already running instead of starting another.
      const map = await rt.contextDeps().repoMap?.();
      expect(map).toContain("src/m");
      const t0 = performance.now();
      await rt.contextDeps().repoMap?.();
      expect(performance.now() - t0).toBeLessThan(200);
      await rt.dispose();
    } finally {
      vi.unstubAllEnvs();
      await fs.rm(home, { recursive: true, force: true });
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });
});

describe("no-model messages (UX-COPY-10)", () => {
  it("the in-app message points at /connect; only the command-line one says to run rylow", () => {
    expect(NO_MODEL_TUI_MESSAGE).toContain("/connect");
    expect(NO_MODEL_TUI_MESSAGE).not.toMatch(/run "?rylow"?/i);
    expect(NO_MODEL_MESSAGE).toContain("rylow");
  });
});
