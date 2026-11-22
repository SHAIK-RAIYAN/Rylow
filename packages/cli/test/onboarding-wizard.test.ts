import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import { CredentialManager } from "@rylow/ai";
import { createInputModalState, inputModalComponent, rylowDarkTheme } from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import {
  persistUserSettings,
  runOnboardingWizard,
  shouldRunOnboarding,
  validateKeyFormat,
} from "../src/interactive/onboarding.js";

function createMockIo() {
  let output = "";
  return {
    io: {
      stdout: {
        write: (chunk: string | Uint8Array) => {
          output += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
          return true;
        },
        columns: 100,
        rows: 30,
        isTTY: true,
      } as unknown as NodeJS.WritableStream,
      stdin: {
        on: () => {},
        once: () => {},
        emit: () => false,
        read: () => null,
        setRawMode: () => {},
        resume: () => {},
        pause: () => {},
      } as unknown as NodeJS.ReadableStream,
      env: { ...process.env, RYLOW_TEST_TTY: "1", TERM: "xterm-256color" },
    },
    getOutput: () => output,
  };
}

describe("First-Run Onboarding Wizard & Welcome Experience (Prompt 4)", () => {
  describe("shouldRunOnboarding conditions", () => {
    it("returns true on a fresh installation with empty home directory", async () => {
      const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-fresh-home-"));
      try {
        const savedEnv = { ...process.env };
        delete process.env.GEMINI_API_KEY;
        delete process.env.GOOGLE_API_KEY;
        delete process.env.OPENAI_API_KEY;
        delete process.env.ANTHROPIC_API_KEY;
        delete process.env.DEEPSEEK_API_KEY;
        delete process.env.XAI_API_KEY;
        delete process.env.MISTRAL_API_KEY;
        delete process.env.RYLOW_SKIP_ONBOARDING;

        const needed = shouldRunOnboarding(false, { homeDir: tmpHome });
        expect(needed).toBe(true);

        process.env = savedEnv;
      } finally {
        await fs.rm(tmpHome, { recursive: true, force: true });
      }
    });

    it("returns false if settings.json marks onboarding as completed", async () => {
      const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cfg-home-"));
      try {
        const rylowDir = path.join(tmpHome, ".rylow");
        await fs.mkdir(rylowDir, { recursive: true });
        await fs.writeFile(
          path.join(rylowDir, "settings.json"),
          JSON.stringify({ onboarding: { completed: true } }),
          "utf-8",
        );

        const needed = shouldRunOnboarding(false, { homeDir: tmpHome });
        expect(needed).toBe(false);
      } finally {
        await fs.rm(tmpHome, { recursive: true, force: true });
      }
    });

    it("returns false if settings.json already has a main model configured", async () => {
      const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-model-home-"));
      try {
        const rylowDir = path.join(tmpHome, ".rylow");
        await fs.mkdir(rylowDir, { recursive: true });
        await fs.writeFile(
          path.join(rylowDir, "settings.json"),
          JSON.stringify({ model: { main: "google/gemini-2.5-flash" } }),
          "utf-8",
        );

        const needed = shouldRunOnboarding(false, { homeDir: tmpHome });
        expect(needed).toBe(false);
      } finally {
        await fs.rm(tmpHome, { recursive: true, force: true });
      }
    });

    it("returns false if plain mode is requested or RYLOW_SKIP_ONBOARDING is set", async () => {
      expect(shouldRunOnboarding(true)).toBe(false);
      expect(shouldRunOnboarding(false, { isPlain: true })).toBe(false);

      const oldSkip = process.env.RYLOW_SKIP_ONBOARDING;
      process.env.RYLOW_SKIP_ONBOARDING = "1";
      expect(shouldRunOnboarding(false)).toBe(false);
      if (oldSkip !== undefined) {
        process.env.RYLOW_SKIP_ONBOARDING = oldSkip;
      } else {
        delete process.env.RYLOW_SKIP_ONBOARDING;
      }
    });

    it("returns false if explicit --model flag was passed", () => {
      expect(shouldRunOnboarding(false, { hasExplicitModel: true })).toBe(false);
    });

    it("returns false if an API key is present in environment variables", () => {
      const oldKey = process.env.OPENAI_API_KEY;
      try {
        process.env.OPENAI_API_KEY = "sk-test-env-key-for-onboarding";
        expect(shouldRunOnboarding(false)).toBe(false);
      } finally {
        if (oldKey !== undefined) {
          process.env.OPENAI_API_KEY = oldKey;
        } else {
          delete process.env.OPENAI_API_KEY;
        }
      }
    });

    it("returns false if credentials.json contains existing credentials", async () => {
      const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cred-home-"));
      try {
        const savedEnv = { ...process.env };
        delete process.env.GEMINI_API_KEY;
        delete process.env.OPENAI_API_KEY;
        delete process.env.ANTHROPIC_API_KEY;

        const rylowDir = path.join(tmpHome, ".rylow");
        await fs.mkdir(rylowDir, { recursive: true });
        await fs.writeFile(
          path.join(rylowDir, "credentials.json"),
          JSON.stringify({
            version: 1,
            credentials: {
              google: { type: "api_key", value: "AIzaTestExistingKey" },
            },
          }),
          "utf-8",
        );

        const needed = shouldRunOnboarding(false, { homeDir: tmpHome });
        expect(needed).toBe(false);

        process.env = savedEnv;
      } finally {
        await fs.rm(tmpHome, { recursive: true, force: true });
      }
    });
  });

  describe("API key format validation", () => {
    it("validates Anthropic keys (requires sk-ant- and length >= 10)", () => {
      expect(validateKeyFormat("anthropic", "short").valid).toBe(false);
      expect(validateKeyFormat("anthropic", "sk-other-key-123456").valid).toBe(false);
      expect(validateKeyFormat("anthropic", "sk-ant-api03-abcdef123456").valid).toBe(true);
    });

    it("validates OpenAI keys (requires sk- and length >= 10)", () => {
      expect(validateKeyFormat("openai", "invalid-key").valid).toBe(false);
      expect(validateKeyFormat("openai", "sk-proj-1234567890abcdef").valid).toBe(true);
    });

    it("validates DeepSeek keys (requires sk- and length >= 10)", () => {
      expect(validateKeyFormat("deepseek", "invalid-key").valid).toBe(false);
      expect(validateKeyFormat("deepseek", "sk-1234567890abcdef").valid).toBe(true);
    });

    it("validates xAI keys (requires xai- and length >= 10)", () => {
      expect(validateKeyFormat("xai", "invalid-key").valid).toBe(false);
      expect(validateKeyFormat("xai", "xai-1234567890abcdef").valid).toBe(true);
    });

    it("validates Google keys (requires AIza or length >= 20)", () => {
      expect(validateKeyFormat("google", "short").valid).toBe(false);
      expect(validateKeyFormat("google", "AIzaSyD-1234567890abcdef").valid).toBe(true);
      expect(validateKeyFormat("google", "custom-long-gemini-token-1234567890").valid).toBe(true);
    });
  });

  describe("persistUserSettings", () => {
    it("persists chosen model, effort, and completion status to settings.json atomically", async () => {
      const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-settings-test-"));
      try {
        persistUserSettings(
          {
            model: "anthropic/claude-3-7-sonnet",
            effort: "high",
            completed: true,
          },
          tmpHome,
        );

        const settingsPath = path.join(tmpHome, ".rylow", "settings.json");
        const raw = await fs.readFile(settingsPath, "utf-8");
        const data = JSON.parse(raw);

        expect(data.model?.main).toBe("anthropic/claude-3-7-sonnet");
        expect(data.model?.effort).toBe("high");
        expect(data.onboarding?.completed).toBe(true);
        expect(typeof data.onboarding?.completedAt).toBe("string");
      } finally {
        await fs.rm(tmpHome, { recursive: true, force: true });
      }
    });
  });

  describe("InputModalComponent masking & interaction", () => {
    it("masks entered characters with bullet glyphs when masked option is true", () => {
      const modal = createInputModalState("Enter API Key", { masked: true });
      modal.buffer = "secret123";

      const lines = inputModalComponent.render(modal, {
        width: 80,
        caps: { colorDepth: 24, unicode: true },
        theme: rylowDarkTheme,
      });

      const joined = lines.map((l) => l.map((s) => s.text).join("")).join("\n");
      expect(joined).toContain("Enter API Key");
      // The secret plaintext must NEVER appear in the rendered lines
      expect(joined).not.toContain("secret123");
      // Bullet mask must appear
      expect(joined).toContain("•••••••••");
    });

    it("handles typing, backspace, and Enter submission in input modal", () => {
      const modal = createInputModalState("Test Modal");

      inputModalComponent.handleInput?.(
        {
          type: "key",
          key: "char",
          text: "h",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        modal,
      );
      inputModalComponent.handleInput?.(
        {
          type: "key",
          key: "char",
          text: "i",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        modal,
      );
      expect(modal.buffer).toBe("hi");

      // Backspace
      inputModalComponent.handleInput?.(
        {
          type: "key",
          key: "backspace",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        modal,
      );
      expect(modal.buffer).toBe("h");

      // Enter submits
      const res = inputModalComponent.handleInput?.(
        {
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        modal,
      );
      expect(res).toBe("h");
    });

    it("handles Escape to cancel input modal", () => {
      const modal = createInputModalState("Test Modal");
      const res = inputModalComponent.handleInput?.(
        {
          type: "key",
          key: "escape",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        modal,
      );
      expect(res).toBe("cancel");
    });
  });

  describe("runOnboardingWizard flows", () => {
    let savedEnv: NodeJS.ProcessEnv;

    beforeEach(() => {
      savedEnv = { ...process.env };
      delete process.env.GEMINI_API_KEY;
      delete process.env.GOOGLE_API_KEY;
      delete process.env.OPENAI_API_KEY;
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.DEEPSEEK_API_KEY;
      delete process.env.XAI_API_KEY;
      delete process.env.MISTRAL_API_KEY;
    });

    afterEach(() => {
      process.env = savedEnv;
    });

    const createTestCredentialManager = (tmpDir: string) => {
      const store = new Map<string, string>();
      return new CredentialManager({
        rylowHome: tmpDir,
        credentialsPath: path.join(tmpDir, "credentials.json"),
        keyring: {
          isAvailable: () => true,
          getPassword: async (_service, account) => store.get(account) ?? null,
          setPassword: async (_service, account, password) => {
            store.set(account, password);
          },
          deletePassword: async (_service, account) => {
            store.delete(account);
          },
        },
      });
    };

    const waitForSelector = async (app: InteractiveApp, expected: string) => {
      for (let i = 0; i < 150; i++) {
        if (app.getState().selector?.title?.includes(expected)) return;
        await new Promise((r) => setTimeout(r, 10));
      }
    };

    const waitForInputModal = async (app: InteractiveApp, expected: string) => {
      for (let i = 0; i < 150; i++) {
        if (app.getState().inputModal?.title?.includes(expected)) return;
        await new Promise((r) => setTimeout(r, 10));
      }
    };

    it("runs local provider setup (Ollama) without prompting for API key", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-ollama-wizard-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: false });
        await app.init();

        const credManager = createTestCredentialManager(tmpDir);
        const wizardPromise = runOnboardingWizard(app, credManager);

        // Step 1: Provider selection - Navigate down to Ollama (index 6)
        await waitForSelector(app, "Step 1/4");
        expect(app.getState().selector?.title).toContain("Step 1/4: Choose AI Provider");
        for (let i = 0; i < 6; i++) {
          app.handleInput({
            type: "key",
            key: "down",
            ctrl: false,
            alt: false,
            shift: false,
            meta: false,
            kind: "press",
          });
        }
        app.handleInput({
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        // Step 2: Model selection (e.g. qwen2.5-coder:7b)
        await waitForSelector(app, "Step 2/4");
        expect(app.getState().selector?.title).toContain("Step 2/4: Choose Model");
        app.handleInput({
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        // Step 3: Effort selection
        await waitForSelector(app, "Step 3/4");
        expect(app.getState().selector?.title).toContain("Step 3/4: Reasoning Effort");
        app.handleInput({
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        // Wizard should finish without Step 4 (since Ollama is local, no auth step needed)
        const res = await wizardPromise;
        expect(res.completed).toBe(true);
        expect(res.provider).toBe("ollama");
        expect(res.model).toBe("ollama/qwen2.5-coder:7b");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("allows user to skip onboarding at Step 1", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-skip-wizard-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: false });
        await app.init();

        const credManager = createTestCredentialManager(tmpDir);
        const wizardPromise = runOnboardingWizard(app, credManager);

        // Navigate to "I'll configure this later" (last option, index 7)
        await waitForSelector(app, "Step 1/4");
        expect(app.getState().selector?.title).toContain("Step 1/4: Choose AI Provider");
        for (let i = 0; i < 7; i++) {
          app.handleInput({
            type: "key",
            key: "down",
            ctrl: false,
            alt: false,
            shift: false,
            meta: false,
            kind: "press",
          });
        }
        app.handleInput({
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        const res = await wizardPromise;
        expect(res.completed).toBe(false);
        expect(res.skipped).toBe(true);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("handles user interrupting onboarding with Escape at Step 1", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-escape-wizard-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: false });
        await app.init();

        const credManager = createTestCredentialManager(tmpDir);
        const wizardPromise = runOnboardingWizard(app, credManager);

        await waitForSelector(app, "Step 1/4");
        expect(app.getState().selector?.title).toContain("Step 1/4: Choose AI Provider");
        app.handleInput({
          type: "key",
          key: "escape",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        const res = await wizardPromise;
        expect(res.completed).toBe(false);
        expect(res.skipped).toBe(true);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("handles user interrupting onboarding with Escape at Step 2 (Model selection)", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-esc-step2-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: false });
        await app.init();

        const credManager = createTestCredentialManager(tmpDir);
        const wizardPromise = runOnboardingWizard(app, credManager);

        // Step 1: Select Google Gemini
        await waitForSelector(app, "Step 1/4");
        app.handleInput({
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        // Step 2: Press Escape
        await waitForSelector(app, "Step 2/4");
        expect(app.getState().selector?.title).toContain("Step 2/4: Choose Model");
        app.handleInput({
          type: "key",
          key: "escape",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        const res = await wizardPromise;
        expect(res.completed).toBe(false);
        expect(res.skipped).toBe(true);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("allows entering API key via masked modal, handles key format warning, and saves key", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-key-entry-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: false });
        await app.init();

        const credManager = createTestCredentialManager(tmpDir);
        const wizardPromise = runOnboardingWizard(app, credManager);

        // Step 1: Choose Google Gemini
        await waitForSelector(app, "Step 1/4");
        app.handleInput({
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        // Step 2: Choose Model
        await waitForSelector(app, "Step 2/4");
        app.handleInput({
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        // Step 3: Choose Effort
        await waitForSelector(app, "Step 3/4");
        app.handleInput({
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        // Step 4: Auth - Choose "Enter API key now" (first option)
        await waitForSelector(app, "Step 4/4");
        expect(app.getState().selector?.title).toContain(
          "Step 4/4: Configure Google Gemini Authentication",
        );
        app.handleInput({
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        // Input Modal should now be open
        await waitForInputModal(app, "Google Gemini");
        expect(app.getState().inputModal).not.toBeNull();
        expect(app.getState().inputModal?.title).toContain("Google Gemini");

        // Type a valid Google Gemini key: AIzaSyTestKey1234567890
        const testKey = "AIzaSyTestKey1234567890";
        for (const char of testKey) {
          app.handleInput({
            type: "key",
            key: "char",
            text: char,
            ctrl: false,
            alt: false,
            shift: false,
            meta: false,
            kind: "press",
          });
        }
        // Press Enter to submit the modal
        app.handleInput({
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });

        const res = await wizardPromise;
        expect(res.completed).toBe(true);
        expect(res.provider).toBe("google");
        expect(res.model).toBe("google/gemini-2.5-flash");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
