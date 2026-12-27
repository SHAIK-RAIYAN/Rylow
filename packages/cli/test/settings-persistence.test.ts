import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { SelectorItem } from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeSlashCommand } from "../src/interactive/commands.js";
import type { InteractiveState } from "../src/interactive/types.js";
import { createRuntime, type Runtime } from "../src/runtime/bootstrap.js";
import { readUserSettings, updateUserSettings } from "../src/runtime/settings-io.js";

const noOllama = (async () => {
  throw new Error("ECONNREFUSED");
}) as unknown as typeof fetch;

describe("persisted theme, mode and effort (P03-T07)", () => {
  let home: string;
  let ws: string;
  const runtimes: Runtime[] = [];

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-persist-home-"));
    ws = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-persist-ws-"));
    vi.stubEnv("RYLOW_HOME", home);
    vi.stubEnv("RYLOW_MODE", "");
    vi.stubEnv("RYLOW_THEME", "");
  });
  afterEach(async () => {
    for (const rt of runtimes.splice(0)) await rt.dispose();
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(ws, { recursive: true, force: true });
  });

  async function boot(flags: Parameters<typeof createRuntime>[0]["flags"] = {}) {
    const rt = await createRuntime({
      cwd: ws,
      flags: { model: "mock/echo", ...flags },
      fetchFn: noOllama,
      managedSettingsPath: path.join(home, "none.json"),
    });
    runtimes.push(rt);
    return rt;
  }

  function stateFor(rt: Runtime, picks: string[] = []): InteractiveState {
    const queue = [...picks];
    return {
      workspaceRoot: rt.workspaceRoot,
      sessionId: rt.session.sessionId,
      session: rt.session,
      model: rt.model,
      mode: rt.mode,
      status: { model: rt.model, mode: rt.mode, effort: rt.effort },
      committedLines: [],
      theme: rt.theme,
      openSelector: picks.length
        ? async <T>(_title: string, items: SelectorItem<T>[]) => {
            const want = queue.shift();
            return items.find((i) => i.id === want) ?? null;
          }
        : undefined,
    } as unknown as InteractiveState;
  }

  it("/theme nord is used by the next runtime; --theme still wins", async () => {
    const rt = await boot();
    const res = await executeSlashCommand("/theme nord", stateFor(rt));
    expect(res.message).not.toContain("Could not save");
    expect((await boot()).theme).toBe("nord");
    expect((await boot({ theme: "mono" })).theme).toBe("mono");
  });

  it("/effort writes model.effort, and /model keeps it", async () => {
    const rt = await boot({ model: "anthropic/claude-opus-5-5" });
    await executeSlashCommand("/effort high", stateFor(rt));
    await executeSlashCommand("/model anthropic/claude-sonnet-5-5", stateFor(rt));
    const saved = await readUserSettings(home);
    expect(saved.model).toEqual({ main: "anthropic/claude-sonnet-5-5", effort: "high" });
    expect((await boot({ model: undefined })).effort).toBe("high");
  });

  it("/mode <m> is per-session; the selector saves it only on 'remember'", async () => {
    const rt = await boot();
    await executeSlashCommand("/mode plan", stateFor(rt));
    expect((await boot()).mode).toBe("ask");

    // One list answers both questions: this chat only, or this chat and my default.
    const s1 = stateFor(rt, ["auto-edit"]);
    await executeSlashCommand("/mode", s1);
    expect(s1.mode).toBe("auto-edit");
    expect((await boot()).mode).toBe("ask");

    const s2 = stateFor(rt, ["save:plan"]);
    const res = await executeSlashCommand("/mode", s2);
    expect(res.message).toContain("saved as default");
    expect((await boot()).mode).toBe("plan");

    const s3 = stateFor(rt);
    const flagged = await executeSlashCommand("/mode auto-edit --save", s3);
    expect(flagged.message).toContain("saved as default");
    expect((await boot()).mode).toBe("auto-edit");
  });

  it("updateUserSettings merges deeply and reports write errors", async () => {
    await fs.writeFile(
      path.join(home, "settings.json"),
      '{ // user notes\n "ui": { "theme": "nord", "maxFps": 20 }, }',
      "utf8",
    );
    const ok = await updateUserSettings({ ui: { theme: "mono" } });
    expect(ok.ok).toBe(true);
    expect(await readUserSettings(home)).toEqual({ ui: { theme: "mono", maxFps: 20 } });

    await fs.writeFile(path.join(home, "settings.json"), "{ not json", "utf8");
    const bad = await updateUserSettings({ ui: { theme: "x" } });
    expect(bad.ok).toBe(false);
    // The unreadable file is left untouched rather than overwritten.
    expect(await fs.readFile(path.join(home, "settings.json"), "utf8")).toBe("{ not json");
  });
});
