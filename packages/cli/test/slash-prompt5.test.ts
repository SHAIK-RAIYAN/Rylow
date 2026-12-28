import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { getFilteredSuggestions } from "@rylow/tui";
import { describe, expect, it, vi } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import { executeSlashCommand } from "../src/interactive/commands.js";
import { getHelpSummary, getHelpTopicItems, HELP_TOPICS } from "../src/interactive/help.js";

function createMockIo() {
  let stdoutData = "";
  const stdinEmitter = new EventEmitter();
  const io = {
    stdin: stdinEmitter as unknown as NodeJS.ReadableStream,
    stdout: {
      write: (data: string) => {
        stdoutData += data;
        return true;
      },
      columns: 80,
      rows: 24,
    },
    env: {
      RYLOW_TEST_TTY: "1",
      NO_COLOR: "1",
    },
  };

  return {
    io,
    getOutput: () => stdoutData,
    clearOutput: () => {
      stdoutData = "";
    },
  };
}

describe("Prompt 5 — Slash Commands, Selectors, and Help", () => {
  describe("Autocomplete Component", () => {
    it("suggests commands when line starts with /", () => {
      const suggestions = getFilteredSuggestions("/");
      expect(suggestions.length).toBeGreaterThan(10);
      const commands = suggestions.map((s) => s.command);
      expect(commands).toContain("/help");
      expect(commands).toContain("/model");
      expect(commands).toContain("/effort");
      expect(commands).toContain("/theme");
    });

    it("filters suggestions based on query", () => {
      const suggestions = getFilteredSuggestions("/mo");
      const commands = suggestions.map((s) => s.command);
      expect(commands).toContain("/model");
      expect(commands).toContain("/mode");
      expect(commands).not.toContain("/help");
    });

    it("hides autocomplete popup when arguments have been entered (after space)", () => {
      const suggestions = getFilteredSuggestions("/model ");
      expect(suggestions).toEqual([]);
      const suggestions2 = getFilteredSuggestions("/help keys ");
      expect(suggestions2).toEqual([]);
    });

    it("returns empty when input does not start with /", () => {
      expect(getFilteredSuggestions("hello /model")).toEqual([]);
      expect(getFilteredSuggestions("")).toEqual([]);
    });
  });

  describe("Help Topic System", () => {
    it("defines all required help topics", () => {
      const items = getHelpTopicItems();
      const topicIds = items.map((i) => i.id);
      expect(topicIds).toContain("quickstart");
      expect(topicIds).toContain("usage");
      expect(topicIds).toContain("keys");
      expect(topicIds).toContain("models");
      expect(topicIds).toContain("tools");
      expect(topicIds).toContain("safety");
      expect(topicIds).toContain("recovery");
      expect(topicIds).toContain("config");
      expect(topicIds).toContain("troubleshooting");
      expect(topicIds).toContain("all");
    });

    it("getHelpSummary returns clean overview and cheat-sheet", () => {
      const summary = getHelpSummary();
      expect(summary).toContain("Rylow help");
      expect(summary).toContain("Most used");
      expect(summary).toContain("Shift+Tab");
      expect(summary).toContain("/help quickstart");
      expect(summary).not.toMatch(/\bR[0-3]\b/);
      expect(summary.split("\n").length).toBeLessThanOrEqual(30);
    });

    it("each topic has non-empty title and description", () => {
      for (const [, topic] of Object.entries(HELP_TOPICS)) {
        expect(topic.title.length).toBeGreaterThan(0);
        expect(topic.summary.length).toBeGreaterThan(0);
        expect(topic.content.length).toBeGreaterThan(10);
      }
    });
  });

  describe("Interactive Slash Commands Execution", () => {
    it("/help without args opens topic selector in rich mode and displays summary in plain mode", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-help-"));
      try {
        const { io } = createMockIo();
        // Rich mode
        const appRich = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: false });
        await appRich.init();
        const helpPromise = executeSlashCommand("/help", appRich.getState());
        expect(appRich.getState().selector).toBeDefined();
        expect(appRich.getState().selector?.title).toBe("Help");

        // Dismiss with escape
        appRich.handleInput({
          type: "key",
          key: "escape",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });
        const resRich = await helpPromise;
        expect(resRich.handled).toBe(true);

        // Plain mode
        const appPlain = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await appPlain.init();
        const resPlain = await executeSlashCommand("/help", appPlain.getState());
        expect(resPlain.handled).toBe(true);
        expect(resPlain.message).toContain("Rylow help");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/help <topic> directly returns the requested topic content", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-help-topic-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        const resKeys = await executeSlashCommand("/help keys", app.getState());
        expect(resKeys.handled).toBe(true);
        expect(resKeys.message).toContain("Keyboard Shortcuts");
        expect(resKeys.message).toContain("Ctrl+C");

        const resTrouble = await executeSlashCommand("/help troubleshooting", app.getState());
        expect(resTrouble.handled).toBe(true);
        expect(resTrouble.message).toContain("Troubleshooting");

        const resUnknown = await executeSlashCommand("/help foobar", app.getState());
        expect(resUnknown.handled).toBe(true);
        expect(resUnknown.message).toContain("Unknown help topic 'foobar'");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/model without args opens model selector in rich mode", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-model-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: false });
        await app.init();

        const modelPromise = executeSlashCommand("/model", app.getState());
        // The picker opens after the async credential lookup that drives its ready badges.
        await vi.waitFor(() => expect(app.getState().selector).toBeDefined());
        const selector = app.getState().selector;
        expect(selector).toBeDefined();
        expect(selector?.title).toBe("Model");

        // The current model is marked, and the cursor starts on it.
        const items = selector?.items ?? [];
        const at = items.findIndex((i) => i.id === app.getState().status.model);
        if (at >= 0) {
          expect(items[at]?.current).toBe(true);
          expect(selector?.selectedIndex).toBe(at);
        }

        // Close with escape
        app.handleInput({
          type: "key",
          key: "escape",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });
        const res = await modelPromise;
        expect(res.handled).toBe(true);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/model <id> switches model directly", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-model-switch-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        const res = await executeSlashCommand("/model google/gemini-2.5-flash", app.getState());
        expect(res.handled).toBe(true);
        expect(res.message).toContain("Using gemini-2.5-flash (saved as default)");
        expect(app.getState().status.model).toBe("google/gemini-2.5-flash");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/effort validates model support before changing effort", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-effort-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: false });
        await app.init();

        // 1. Model without reasoning effort support (e.g. gpt-4o default)
        app.getState().status.model = "openai/gpt-4o";
        const resUnsupported = await executeSlashCommand("/effort high", app.getState());
        expect(resUnsupported.handled).toBe(true);
        expect(resUnsupported.message).toContain("Reasoning effort is not supported");

        // 2. Model with reasoning effort support (e.g. deepseek/deepseek-v4-pro)
        app.getState().model = "deepseek/deepseek-v4-pro";
        app.getState().status.model = "deepseek/deepseek-v4-pro";
        const resSupported = await executeSlashCommand("/effort high", app.getState());
        expect(resSupported.handled).toBe(true);
        expect(resSupported.message).toContain("Reasoning effort updated to: high");

        // 3. /effort without args on supported model opens selector
        const effortPromise = executeSlashCommand("/effort", app.getState());
        expect(app.getState().selector).toBeDefined();
        expect(app.getState().selector?.title).toContain("Reasoning Effort");

        app.handleInput({
          type: "key",
          key: "escape",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });
        const resEffort = await effortPromise;
        expect(resEffort.handled).toBe(true);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/theme opens theme selector in rich mode and supports switching", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-theme-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: false });
        await app.init();

        const themePromise = executeSlashCommand("/theme", app.getState());
        expect(app.getState().selector).toBeDefined();
        expect(app.getState().selector?.title).toBe("Select Terminal Theme");

        app.handleInput({
          type: "key",
          key: "escape",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        });
        const resTheme = await themePromise;
        expect(resTheme.handled).toBe(true);

        // Direct switch
        const resDirect = await executeSlashCommand("/theme tokyo-night", app.getState());
        expect(resDirect.handled).toBe(true);
        expect(resDirect.message).toContain("Active theme switched to: tokyo-night");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("/settings displays current preferences and allows updates", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-settings-"));
      try {
        const { io } = createMockIo();
        const app = new InteractiveApp({ workspaceRoot: tmpDir, io, plain: true });
        await app.init();

        const resView = await executeSlashCommand("/settings", app.getState());
        expect(resView.handled).toBe(true);
        expect(resView.message).toContain("Rylow User Settings");

        const resUpdate = await executeSlashCommand(
          "/settings model google/gemini-2.5-pro",
          app.getState(),
        );
        expect(resUpdate.handled).toBe(true);
        // The same path as /model: validated, switched and saved.
        expect(resUpdate.message).toContain("Using gemini-2.5-pro (saved as default)");
        const bad = await executeSlashCommand("/settings model nonsense", app.getState());
        expect(bad.message).toContain("Unknown model 'nonsense'");
        expect(app.getState().model).toBe("google/gemini-2.5-pro");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
