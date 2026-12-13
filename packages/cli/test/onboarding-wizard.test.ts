import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import { createInputModalState, inputModalComponent, rylowDarkTheme } from "@rylow/tui";
import { describe, expect, it } from "vitest";
import { shouldRunOnboarding, validateKeyFormat } from "../src/interactive/onboarding.js";
import { updateUserSettings } from "../src/runtime/settings-io.js";

function _createMockIo() {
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

  describe("updateUserSettings (replaces persistUserSettings, P03-T07)", () => {
    it("persists chosen model, effort, and completion status to settings.json atomically", async () => {
      const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-settings-test-"));
      try {
        const saved = await updateUserSettings(
          {
            model: { main: "anthropic/claude-3-7-sonnet", effort: "high" },
            onboarding: { completed: true, completedAt: new Date().toISOString() },
          },
          path.join(tmpHome, ".rylow"),
        );
        expect(saved.ok).toBe(true);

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
});
