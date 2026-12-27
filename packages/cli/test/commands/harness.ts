import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { SelectorItem } from "@rylow/tui";
import { afterEach, beforeEach, vi } from "vitest";
import type { InteractiveState } from "../../src/interactive/types.js";
import { createRuntime, type Runtime } from "../../src/runtime/bootstrap.js";

const noOllama = (async () => {
  throw new Error("ECONNREFUSED");
}) as unknown as typeof fetch;

export type TestState = InteractiveState & {
  opened: Array<{ title: string; items: SelectorItem<unknown>[] }>;
};

export interface Harness {
  home: () => string;
  ws: () => string;
  boot: (flags?: Parameters<typeof createRuntime>[0]["flags"]) => Promise<Runtime>;
  /** A slash-command state; `picks` answers selectors in order by item id. */
  stateFor: (rt: Runtime, picks?: string[], extra?: Partial<InteractiveState>) => TestState;
}

/** Temp RYLOW_HOME + workspace, a runtime factory and a scripted-selector state. */
export function useHarness(): Harness {
  let home = "";
  let ws = "";
  const runtimes: Runtime[] = [];
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-home-"));
    ws = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cmd-ws-"));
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
  return {
    home: () => home,
    ws: () => ws,
    async boot(flags = {}) {
      const rt = await createRuntime({
        cwd: ws,
        flags: { model: "mock/echo", ...flags },
        fetchFn: noOllama,
        managedSettingsPath: path.join(home, "none.json"),
      });
      runtimes.push(rt);
      return rt;
    },
    stateFor(rt, picks = [], extra = {}) {
      const queue = [...picks];
      const opened: TestState["opened"] = [];
      const st = {
        workspaceRoot: rt.workspaceRoot,
        sessionId: rt.session.sessionId,
        session: rt.session,
        model: rt.model,
        mode: rt.mode,
        status: { model: rt.model, mode: rt.mode, effort: rt.effort },
        committedLines: [],
        activeToolCards: new Map(),
        currentAssistantStreaming: "",
        theme: rt.theme,
        opened,
        openSelector: picks.length
          ? async <T>(title: string, items: SelectorItem<T>[]) => {
              opened.push({ title, items: items as SelectorItem<unknown>[] });
              // "id@tab" answers with a hotkey (this session only in /model).
              const [wantId, via] = String(queue.shift()).split("@");
              const hit = items.find((i) => i.id === wantId);
              return hit ? (via ? { ...hit, via } : hit) : null;
            }
          : undefined,
        ...extra,
      };
      return st as unknown as TestState;
    },
  };
}
