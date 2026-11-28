import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { computeProjectId } from "@rylow/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runHeadless } from "../src/headless/runner.js";
import { InteractiveApp } from "../src/interactive/app.js";
import { executeSlashCommand } from "../src/interactive/commands.js";
import { createRuntime } from "../src/runtime/bootstrap.js";
import { updateUserSettings } from "../src/runtime/settings-io.js";

describe("Runtime Bootstrap (P03-T01)", () => {
  let tmpWorkspace: string;
  let tmpHome: string;

  beforeEach(async () => {
    tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-bootstrap-ws-"));
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-bootstrap-home-"));
  });

  afterEach(async () => {
    await fs.rm(tmpWorkspace, { recursive: true, force: true });
    await fs.rm(tmpHome, { recursive: true, force: true });
  });

  function cleanEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return {
      RYLOW_HOME: tmpHome,
      PATH: process.env.PATH,
      ...extra,
    };
  }

  it("reads model.main from settings.json in RYLOW_HOME", async () => {
    await fs.writeFile(
      path.join(tmpHome, "settings.json"),
      JSON.stringify({ model: { main: "google/gemini-2.5-flash" } }),
      "utf8",
    );

    const runtime = await createRuntime({
      cwd: tmpWorkspace,
      env: cleanEnv(),
    });
    try {
      expect(runtime.model).toBe("google/gemini-2.5-flash");
      expect(runtime.modelInfo.family).toBe("google-genai");
    } finally {
      await runtime.dispose();
    }
  });

  it("prefers flags.model over RYLOW_MODEL env and settings.model.main", async () => {
    await fs.writeFile(
      path.join(tmpHome, "settings.json"),
      JSON.stringify({ model: { main: "google/gemini-2.5-flash" } }),
      "utf8",
    );

    const runtime = await createRuntime({
      cwd: tmpWorkspace,
      env: cleanEnv({ RYLOW_MODEL: "anthropic/claude-sonnet-5-5" }),
      flags: { model: "openai/gpt-5.3-codex" },
    });
    try {
      expect(runtime.model).toBe("openai/gpt-5.3-codex");
    } finally {
      await runtime.dispose();
    }
  });

  it("prefers RYLOW_MODEL env over settings.model.main when flag is absent", async () => {
    await fs.writeFile(
      path.join(tmpHome, "settings.json"),
      JSON.stringify({ model: { main: "google/gemini-2.5-flash" } }),
      "utf8",
    );

    const runtime = await createRuntime({
      cwd: tmpWorkspace,
      env: cleanEnv({ RYLOW_MODEL: "deepseek/deepseek-v4-pro" }),
    });
    try {
      expect(runtime.model).toBe("deepseek/deepseek-v4-pro");
    } finally {
      await runtime.dispose();
    }
  });

  it("rejects invalid approval mode with an error listing valid modes", async () => {
    await expect(
      createRuntime({
        cwd: tmpWorkspace,
        env: cleanEnv(),
        flags: { mode: "bogus-mode" },
      }),
    ).rejects.toThrow(/plan.*ask.*auto-edit.*auto.*yolo/);
  });

  it("exits headless mode with code 2 when no model and no credentials exist", async () => {
    let stdoutData = "";
    let stderrData = "";
    const result = await runHeadless({
      prompt: "Explain this codebase",
      workspaceRoot: tmpWorkspace,
      io: {
        stdout: { write: (s) => (stdoutData += s) },
        stderr: { write: (s) => (stderrData += s) },
        env: cleanEnv(),
      },
    });

    expect(result.exitCode).toBe(2);
    expect(result.status).toBe("error");
    expect(stderrData).toContain(
      'No model configured. Run "rylow" to set up, or pass --model provider/model.',
    );
    expect(stdoutData).toBe("");
  });

  it("normalizes projectId casing consistently on Windows", () => {
    const idLower = computeProjectId(tmpWorkspace.toLowerCase());
    const idUpper = computeProjectId(tmpWorkspace.toUpperCase());
    if (process.platform === "win32") {
      expect(idLower).toBe(idUpper);
    } else {
      expect(idLower).toHaveLength(16);
    }
  });

  it("persists /theme nord atomically and reloads ui.theme in a new runtime", async () => {
    const app = new InteractiveApp({
      workspaceRoot: tmpWorkspace,
      plain: true,
      io: {
        stdout: { write: () => {} },
        stderr: { write: () => {} },
        env: cleanEnv(),
      },
    });
    await app.init();

    const res = await executeSlashCommand("/theme nord", app.getState());
    expect(res.handled).toBe(true);
    expect(res.message).toContain("nord");

    const reloaded = await createRuntime({
      cwd: tmpWorkspace,
      env: cleanEnv(),
    });
    try {
      expect(reloaded.theme).toBe("nord");
      expect(reloaded.settings.ui.theme).toBe("nord");
    } finally {
      await reloaded.dispose();
    }
  });

  it("persists /effort and keeps --theme override precedence over persisted ui.theme", async () => {
    const writeRes = updateUserSettings(
      { ui: { theme: "nord" }, model: { effort: "max" }, effort: "max" },
      { settingsDir: tmpHome },
    );
    expect(writeRes.ok).toBe(true);

    const runtime = await createRuntime({
      cwd: tmpWorkspace,
      env: cleanEnv(),
      flags: { theme: "tokyo-night" },
    });
    try {
      expect(runtime.theme).toBe("tokyo-night");
      expect(runtime.effort).toBe("max");
    } finally {
      await runtime.dispose();
    }
  });
});
