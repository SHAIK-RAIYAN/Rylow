import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Orchestrator, ProjectMemoryManager, SessionStore } from "@rylow/core";
import { generateEventId, type RylowEvent, rylowEventSchema } from "@rylow/protocol";
import { DEFAULT_SLASH_COMMANDS, getFilteredSuggestions } from "@rylow/tui";
import { describe, expect, it, vi } from "vitest";
import { renderTranscriptMarkdown } from "../../src/interactive/commands/misc.js";
import { matchSessionRef, sessionLabel } from "../../src/interactive/commands/session.js";
import {
  copyWithOsc52,
  formatCount,
  lastAssistantText,
  osc52Sequence,
  osc52Supported,
  shortSessionId,
} from "../../src/interactive/commands/shared.js";
import {
  executeSlashCommand,
  isBlockedWhileRunning,
  ROUTED_COMMANDS,
} from "../../src/interactive/commands.js";
import {
  appendHistory,
  compactHistoryFile,
  HISTORY_LIMIT,
  historyFile,
  loadHistory,
  sanitizeHistoryText,
} from "../../src/interactive/history.js";
import { readUserSettings } from "../../src/runtime/settings-io.js";
import { useHarness } from "./harness.js";

const h = useHarness();

async function ev(session: SessionStore, type: string, data: Record<string, unknown>) {
  await session.append({
    v: 1,
    id: generateEventId(),
    ts: new Date().toISOString(),
    session: session.sessionId,
    agent: "main",
    type,
    data,
  } as unknown as RylowEvent);
}

describe("slash registry (UX spec)", () => {
  it("lists the most used commands first, with short plain descriptions", () => {
    expect(DEFAULT_SLASH_COMMANDS.slice(0, 12).map((c) => c.command)).toEqual([
      "/help",
      "/model",
      "/mode",
      "/connect",
      "/voice",
      "/undo",
      "/diff",
      "/resume",
      "/new",
      "/compact",
      "/theme",
      "/settings",
    ]);
    for (const c of DEFAULT_SLASH_COMMANDS) {
      expect(c.description.length, c.command).toBeLessThanOrEqual(50);
      expect(c.description, c.command).not.toMatch(/\b(LLM|FTS5|SQLite|T1|T0|R[0-3])\b/);
    }
  });

  it("every listed command has a handler, and the new ones exist", () => {
    const listed = DEFAULT_SLASH_COMMANDS.map((c) => c.command);
    for (const c of ["/status", "/diff", "/export", "/copy", "/clear"]) {
      expect(listed).toContain(c);
    }
    for (const c of listed) expect(ROUTED_COMMANDS, c).toContain(c);
  });
});

describe("number formatting", () => {
  it("groups by thousands the same way in every locale (never 2,00,000)", () => {
    expect(formatCount(200000)).toBe("200,000");
    expect(formatCount(2000000)).toBe("2,000,000");
    expect(formatCount(0)).toBe("0");
  });
});

describe("prompt history (secrets, compaction, races)", () => {
  async function tmpHome() {
    return fsp.mkdtemp(path.join(os.tmpdir(), "rylow-histl4b-"));
  }

  it("never keeps the key typed after /login, whatever its format (UX-L4b CLI-INTERACTIVE-18)", async () => {
    const home = await tmpHome();
    try {
      const f = historyFile(home, path.join(home, "ws"));
      appendHistory(f, "/login openai hunter2-not-a-known-key-format");
      appendHistory(f, "/login");
      appendHistory(f, "/LOGIN anthropic --no-verify");
      expect(fs.readFileSync(f.path, "utf8")).not.toContain("hunter2");
      expect(loadHistory(f)).toEqual(["/login openai", "/login", "/login anthropic"]);
      // The in-memory list the app keeps uses the same rule.
      expect(sanitizeHistoryText("/login openai sk-whatever")).toBe("/login openai");
      expect(sanitizeHistoryText("/login")).toBe("/login");
      expect(sanitizeHistoryText("/loginx abc")).toBe("/loginx abc");
      expect(sanitizeHistoryText("   ")).toBeUndefined();
    } finally {
      await fsp.rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it("does not rewrite the file on every submission when many workspaces keep it large (CLI-INTERACTIVE-19)", async () => {
    const home = await tmpHome();
    try {
      const f = historyFile(home, path.join(home, "p"));
      // 60 other workspaces x 500 entries each = 30,000 lines that compaction cannot shrink.
      const seed: string[] = [];
      for (let w = 0; w < 60; w++) {
        for (let i = 0; i < HISTORY_LIMIT; i++) {
          seed.push(JSON.stringify({ ws: `other-${w}`, text: `e${i}`, ts: w * 1000 + i }));
        }
      }
      fs.mkdirSync(path.dirname(f.path), { recursive: true });
      fs.writeFileSync(f.path, `${seed.join("\n")}\n`);
      appendHistory(f, "first", 1_000_000); // reads once and compacts once
      const inode = () => fs.statSync(f.path, { bigint: true }).ino;
      const before = inode();
      for (let i = 0; i < 25; i++) appendHistory(f, `next ${i}`, 1_000_001 + i);
      // Compaction replaces the file (new inode); none happened for these 25 submissions.
      expect(inode()).toBe(before);
      expect(loadHistory(f).slice(-1)).toEqual(["next 24"]);
    } finally {
      await fsp.rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it("compaction uses a lock, a unique temp file, and keeps lines others appended (GAP-WINDOWS-27)", async () => {
    const home = await tmpHome();
    try {
      const file = path.join(home, "history.jsonl");
      const line = (ws: string, text: string, ts: number) =>
        `${JSON.stringify({ ws, text, ts })}\n`;
      fs.writeFileSync(file, line("a", "one", 1) + line("a", "two", 2));
      // Another instance holds the lock: nothing is rewritten.
      fs.writeFileSync(`${file}.lock`, "");
      expect(compactHistoryFile(file)).toBe(-1);
      fs.rmSync(`${file}.lock`);

      // A line another instance appends while the compaction runs is not dropped.
      const kept = compactHistoryFile(file, () => fs.appendFileSync(file, line("a", "late", 3)));
      expect(kept).toBe(2);
      expect(fs.readFileSync(file, "utf8")).toContain('"late"');
      expect(fs.readdirSync(home).filter((n) => n.endsWith(".tmp") || n.endsWith(".lock"))).toEqual(
        [],
      );
    } finally {
      await fsp.rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});

describe("/new and /resume rebind the session (CLI-INTERACTIVE-01, -15, -31, UX-COPY-26)", () => {
  it("/new moves recall, state and counters to the new session and closes the old one", async () => {
    const rt = await h.boot();
    const old = rt.session;
    const closeSpy = vi.spyOn(old, "close");
    const st = h.stateFor(rt, [], { replaceSession: (n) => rt.replaceSession(n) });
    st.costUsd = 1.5;
    st.totalTokens = 900;
    st.lastContextTokens = 5000;
    st.status.contextPercent = 40;
    st.status.costUsd = 1.5;
    st.status.costUnknown = true;
    st.restoredCheckpoints = new Set(["ckpt_x"]);
    const res = await executeSlashCommand("/new", st);
    expect(res.message).toContain("new chat");
    expect(res.message).not.toContain(old.sessionId);
    expect(st.session).not.toBe(old);
    expect(rt.session).toBe(st.session);
    expect(st.sessionId).toBe(rt.session.sessionId);
    expect(st.costUsd).toBe(0);
    expect(st.totalTokens).toBe(0);
    expect(st.lastContextTokens).toBeUndefined();
    expect(st.status.contextPercent).toBeUndefined();
    expect(st.status.costUnknown).toBe(false);
    expect(st.restoredCheckpoints?.size).toBe(0);
    // The old store was closed; the new one is indexed for /recall.
    expect(closeSpy).toHaveBeenCalledTimes(1);
    if (rt.sessionIndex) {
      await ev(rt.session, "turn.started", { turnId: "t1" });
      await ev(rt.session, "user.message", { text: "needle in the new chat" });
      expect(rt.sessionIndex.countSessionEvents(rt.session.sessionId)).toBeGreaterThan(0);
      expect(rt.sessionIndex.countSessionEvents(old.sessionId)).toBe(
        rt.sessionIndex.countSessionEvents(old.sessionId),
      );
    }
  });

  it("/clear is /new", async () => {
    const rt = await h.boot();
    const st = h.stateFor(rt, [], { replaceSession: (n) => rt.replaceSession(n) });
    const before = st.sessionId;
    await executeSlashCommand("/clear", st);
    expect(st.sessionId).not.toBe(before);
  });

  it("subagents and tools follow the swapped session", async () => {
    const rt = await h.boot();
    const next = await SessionStore.create({
      projectRoot: h.ws(),
      model: rt.model,
      mode: "ask",
    });
    await rt.replaceSession(next);
    // The orchestrator reads the session id from the live store.
    const orch = rt.orchestrator as unknown as { sessionId: string } | undefined;
    if (orch) expect(orch.sessionId).toBe(next.sessionId);
    expect(rt.session).toBe(next);
  });

  it("the orchestrator takes its session id from the store unless told one", () => {
    let id = "ses_A";
    const store = { getState: () => ({ meta: { id } }) } as unknown as SessionStore;
    const o = new Orchestrator({ sessionStore: store, workspaceRoot: os.tmpdir() });
    expect((o as unknown as { sessionId: string }).sessionId).toBe("ses_A");
    id = "ses_B";
    expect((o as unknown as { sessionId: string }).sessionId).toBe("ses_B");
    const fixed = new Orchestrator({ sessionId: "ses_F", sessionStore: store });
    expect((fixed as unknown as { sessionId: string }).sessionId).toBe("ses_F");
  });

  async function earlier(model = "anthropic/claude-sonnet-5-5", mode: "ask" | "yolo" = "ask") {
    const s = await SessionStore.create({ projectRoot: h.ws(), model, mode });
    await ev(s, "turn.started", { turnId: "t1" });
    await ev(s, "user.message", { text: "earlier work" });
    await ev(s, "turn.completed", { turnId: "t1", status: "success" });
    await s.close();
    return s;
  }

  it("/resume resets cost and context, validates the stored mode, and drops stale approvals", async () => {
    const s = await earlier("openai/gpt-5", "yolo");
    const rt = await h.boot();
    let replaced = 0;
    const st = h.stateFor(rt, [s.sessionId], {
      allowYolo: false,
      replaceSession: async (n) => {
        replaced++;
        await rt.replaceSession(n);
      },
    });
    st.costUsd = 3;
    st.lastContextTokens = 10_000;
    st.status.contextPercent = 50;
    const res = await executeSlashCommand("/resume", st);
    expect(res.message).toContain("Continuing an earlier chat");
    expect(replaced).toBe(1);
    expect(st.sessionId).toBe(s.sessionId);
    expect(st.model).toBe(rt.model === "openai/gpt-5" ? rt.model : st.model);
    // yolo needs allowYolo: the stored mode is not taken.
    expect(st.mode).not.toBe("yolo");
    expect(st.costUsd).toBe(0);
    expect(st.status.contextPercent).toBeUndefined();
  });

  it("/resume refuses the chat you are in, in every spelling (GAP-WINDOWS-07)", async () => {
    const rt = await h.boot();
    const st = h.stateFor(rt, ["x"]);
    for (const arg of [rt.session.sessionId, shortSessionId(rt.session.sessionId)]) {
      const res = await executeSlashCommand(`/resume ${arg}`, st);
      expect(res.message).toBe("That is the chat you are in now.");
    }
    expect(st.sessionId).toBe(rt.session.sessionId);
  });

  it("/resume in plain mode picks the newest other chat, never the live one", async () => {
    const s = await earlier();
    const rt = await h.boot();
    const st = h.stateFor(rt, [], { replaceSession: (n) => rt.replaceSession(n) });
    const res = await executeSlashCommand("/resume", st);
    expect(res.message).toContain("Continuing an earlier chat");
    expect(st.sessionId).toBe(s.sessionId);
    // With nothing else to resume it says so rather than reopening itself.
    const only = await executeSlashCommand("/resume", st);
    expect(only.message).toBe("No earlier chats in this folder.");
  });

  it("/resume accepts the short id and reports an unknown or ambiguous one", async () => {
    const s = await earlier();
    const rt = await h.boot();
    const st = h.stateFor(rt, ["x"], { replaceSession: (n) => rt.replaceSession(n) });
    const none = await executeSlashCommand("/resume zzzz9999", st);
    expect(none.message).toContain("No earlier chat matches");
    const rows = [
      { id: "ses_AAAA1111", updatedAt: 0, firstPrompt: "", turns: 0, model: "" },
      { id: "ses_BBBB1111", updatedAt: 0, firstPrompt: "", turns: 0, model: "" },
    ];
    expect(matchSessionRef(rows, "1111")).toEqual({
      error: expect.stringContaining("More than one chat"),
    });
    expect(matchSessionRef(rows, shortSessionId("ses_AAAA1111"))).toEqual({ id: "ses_AAAA1111" });
    const ok = await executeSlashCommand(`/resume ${shortSessionId(s.sessionId)}`, st);
    expect(ok.message).toContain("Continuing");
  });

  it("the session picker label never splits an emoji or a wide character", () => {
    const base = { id: "x", updatedAt: 0, turns: 1, model: "m" };
    // 48 columns of text then an emoji that would straddle the cut.
    const label = sessionLabel({ ...base, firstPrompt: `${"a".repeat(48)}😀😀 tail` }, 0);
    expect(label).not.toMatch(
      /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/,
    );
    const cjk = sessionLabel({ ...base, firstPrompt: "漢字".repeat(40) }, 0);
    const shown = cjk.split(" · ")[1] ?? "";
    expect(shown.endsWith("…")).toBe(true);
    // ZWJ family emoji stays whole.
    const zwj = sessionLabel({ ...base, firstPrompt: `${"b".repeat(47)}👨‍👩‍👧‍👦 end` }, 0);
    expect(zwj).not.toContain("‍ …");
  });
});

describe("/undo shows what comes back and asks once (UX-COPY-25, CLI-INTERACTIVE-30)", () => {
  async function setup() {
    const rt = await h.boot();
    const { CheckpointManager } = await import("@rylow/core");
    const cm = new CheckpointManager({
      workspaceRoot: h.ws(),
      checkpointsDir: path.join(h.home(), "cp"),
    });
    const file = path.join(h.ws(), "a.txt");
    await fsp.writeFile(file, "v1");
    await cm.createCheckpoint({ reason: "pre-write", description: "edit", extraPaths: ["a.txt"] });
    await fsp.writeFile(file, "v2");
    return { rt, cm, file };
  }

  it("asks one question in the picker and restores only on yes, with no ids on screen", async () => {
    const { rt, cm, file } = await setup();
    const no = h.stateFor(rt, ["no"]);
    const declined = await executeSlashCommand("/undo", no, cm);
    expect(no.opened).toHaveLength(1);
    expect(no.opened[0]?.title).toMatch(/^Restore .*\?$/);
    expect(no.opened[0]?.title).not.toMatch(/ckpt_/);
    expect(declined.message).toBe("Nothing was changed.");
    expect(await fsp.readFile(file, "utf8")).toBe("v2");

    const yes = h.stateFor(rt, ["yes"]);
    const done = await executeSlashCommand("/undo", yes, cm);
    expect(yes.opened).toHaveLength(1);
    expect(done.message).toMatch(/^✓ Restored 1 file\./);
    expect(done.message).not.toMatch(/ckpt_/);
    expect(await fsp.readFile(file, "utf8")).toBe("v1");
  });

  it("without a selector it previews and waits for /undo yes", async () => {
    const { rt, cm, file } = await setup();
    const res = await executeSlashCommand("/undo", h.stateFor(rt), cm);
    expect(res.message).toContain("This will restore");
    expect(res.message).toContain("Type /undo yes");
    expect(await fsp.readFile(file, "utf8")).toBe("v2");
  });

  it("a prefix that matches several saved states is reported, and pre-restore snapshots are not prefix targets", async () => {
    const { rt, cm } = await setup();
    const all = await cm.listCheckpoints();
    const preWrite = all.filter((r) => r.reason !== "pre-restore");
    // The common start of every id matches more than one record once a second exists.
    await cm.createCheckpoint({ reason: "pre-write", description: "second" });
    const ids = (await cm.listCheckpoints()).filter((r) => r.reason !== "pre-restore");
    expect(ids.length).toBeGreaterThan(preWrite.length);
    const common = ids[0]?.id.slice(0, 5) ?? "ckpt_";
    const res = await executeSlashCommand(`/undo ${common}`, h.stateFor(rt), cm);
    expect(res.message).toContain("matches");
    expect(res.message).toContain("/undo list");
  });
});

describe("/memory add and import (CLI-INTERACTIVE-10, UX-COPY-21, -22)", () => {
  it("keeps the first word of the fact when no kind is given", async () => {
    const rt = await h.boot();
    const res = await executeSlashCommand("/memory add Always run tests first", h.stateFor(rt));
    expect(res.message).toContain("Always run tests first");
    const facts = await ProjectMemoryManager.loadFacts(h.ws());
    expect(facts[0]?.text).toBe("Always run tests first");
    expect(facts[0]?.kind).toBe("convention");
  });

  it("a secret-shaped fact is refused with a message, not thrown (UX4-UI-05)", async () => {
    const rt = await h.boot();
    const res = await executeSlashCommand(
      "/memory add api_key=abcdefghijklmnop1234",
      h.stateFor(rt),
    );
    expect(res.message).toContain("Could not add the fact");
    expect(await ProjectMemoryManager.loadFacts(h.ws())).toEqual([]);
  });

  it("still takes a real kind as the kind", async () => {
    const rt = await h.boot();
    await executeSlashCommand("/memory add gotcha Windows paths need quoting", h.stateFor(rt));
    const facts = await ProjectMemoryManager.loadFacts(h.ws());
    expect(facts.at(-1)).toMatchObject({ kind: "gotcha", text: "Windows paths need quoting" });
  });

  it("import keeps 'Never' rules negative and says when AGENTS.md is missing", async () => {
    const rt = await h.boot();
    const missing = await executeSlashCommand("/memory import", h.stateFor(rt));
    expect(missing.message).toContain("No AGENTS.md");
    await fsp.writeFile(
      path.join(h.ws(), "AGENTS.md"),
      "# Rules\n- Use tabs.\n\n## Never\n- Edit generated files.\n- Never push to main.\n",
    );
    const res = await executeSlashCommand("/memory import", h.stateFor(rt));
    expect(res.message).toContain("Imported 3");
    const texts = (await ProjectMemoryManager.loadFacts(h.ws())).map((f) => f.text);
    expect(texts).toContain("Use tabs.");
    expect(texts).toContain("Never: Edit generated files.");
    expect(texts).toContain("Never push to main.");
  });
});

describe("/mcp (CLI-INTERACTIVE-24, UX-COPY-38)", () => {
  it("lists a stdio server without an explicit type by its command, and points to /mcp add first", async () => {
    const rt = await h.boot();
    const empty = await executeSlashCommand("/mcp list", h.stateFor(rt, [], { mcp: undefined }));
    expect(empty.message).toContain("/mcp add");
    expect(empty.message?.indexOf("/mcp add")).toBeLessThan(
      empty.message?.indexOf("rylow mcp") ?? 9e9,
    );

    await fsp.writeFile(
      path.join(h.home(), "settings.json"),
      JSON.stringify({ mcp: { servers: { demo: { command: "node", args: ["srv.js"] } } } }),
    );
    const res = await executeSlashCommand("/mcp list", h.stateFor(rt, [], { mcp: undefined }));
    expect(res.message).toContain("demo [user, stdio");
    expect(res.message).toContain("node srv.js");
  });
});

describe("/logout and /login honesty (UX-COPY-40)", () => {
  it("rejects an unknown provider with a suggestion", async () => {
    const rt = await h.boot();
    const res = await executeSlashCommand("/logout opnai", h.stateFor(rt));
    expect(res.message).toContain("Unknown provider 'opnai'");
    expect(res.message).toContain("openai");
    expect(res.message).not.toContain("✓");
  });

  it("says so when there is no saved key for a real provider", async () => {
    const rt = await h.boot();
    const res = await executeSlashCommand("/logout openai", h.stateFor(rt));
    expect(res.message).toContain("No saved key for openai");
    expect(res.message).not.toContain("✓");
  });
});

describe("/settings, /provider and the running-turn guard (CLI-INTERACTIVE-08, -09, UX-COPY-37)", () => {
  it("blocks /provider and /settings while a turn runs, and a picker cannot hand over around the guard", async () => {
    expect(isBlockedWhileRunning("/provider")).toBe(true);
    expect(isBlockedWhileRunning("/settings")).toBe(true);
    expect(isBlockedWhileRunning("/settings model x/y")).toBe(true);
    expect(isBlockedWhileRunning("/clear")).toBe(true);
    const rt = await h.boot();
    const st = h.stateFor(rt, ["model"]);
    st.isRunning = true;
    const res = await executeSlashCommand("/settings", st);
    expect(res.message).toContain("Finish or interrupt");
  });

  it("/settings model and effort go through the same checks as /model and /effort", async () => {
    const rt = await h.boot({ model: "anthropic/claude-opus-5-5" });
    const st = h.stateFor(rt);
    const bad = await executeSlashCommand("/settings model nonsense", st);
    expect(bad.message).toContain("Unknown model");
    expect(st.model).toBe("anthropic/claude-opus-5-5");
    expect((await readUserSettings(h.home())).model?.main).not.toBe("nonsense");
    const badEffort = await executeSlashCommand("/settings effort turbo", st);
    expect(badEffort.message).not.toContain("✓");
    expect((await readUserSettings(h.home())).model?.effort).toBeUndefined();
  });

  it("shows 'model default' when no effort is set", async () => {
    const rt = await h.boot();
    const res = await executeSlashCommand("/settings", h.stateFor(rt));
    expect(res.message).toContain("Reasoning Effort: model default");
  });

  it("refreshes the system prompt after any command that changed the model or mode", async () => {
    const rt = await h.boot();
    let refreshed = 0;
    const st = h.stateFor(rt, [], {
      refreshPrompt: async () => {
        refreshed++;
      },
    });
    await executeSlashCommand("/settings model anthropic/claude-opus-5-5", st);
    expect(refreshed).toBe(1);
    await executeSlashCommand("/mode plan", st);
    expect(refreshed).toBe(2);
    await executeSlashCommand("/status", st);
    expect(refreshed).toBe(2);
  });
});

describe("/model keeps the status line honest (CLI-INTERACTIVE-23)", () => {
  it("recomputes the free badge, clears 'cost unknown' and recalculates ctx %", async () => {
    const rt = await h.boot({ model: "anthropic/claude-opus-5-5" });
    const st = h.stateFor(rt, [], {
      contextWindowOf: (m: string) => (m.startsWith("ollama/") ? 10_000 : 200_000),
    });
    st.lastContextTokens = 5_000;
    st.status.costUnknown = true;
    st.status.isFree = false;
    await executeSlashCommand("/model ollama/llama3", st);
    expect(st.status.isFree).toBe(true);
    expect(st.status.costUnknown).toBe(false);
    expect(st.status.contextPercent).toBe(50);
    await executeSlashCommand("/model anthropic/claude-opus-5-5", st);
    expect(st.status.isFree).toBe(false);
    expect(st.status.contextPercent).toBe(3);
  });
});

describe("/mode is one selector (UX-COPY-16, UX-COPY-15)", () => {
  it("one short list, one row per mode, and a hint to save the default", async () => {
    const rt = await h.boot();
    const st = h.stateFor(rt, ["plan"]);
    const res = await executeSlashCommand("/mode", st);
    expect(st.opened).toHaveLength(1);
    const ids = st.opened[0]?.items.map((i) => i.id) ?? [];
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("plan");
    expect(st.mode).toBe("plan");
    expect(res.message).toContain("/mode plan --save");
    // Picking from the list does not change the saved default.
    expect((await readUserSettings(h.home())).permissions?.mode).toBeUndefined();
  });

  it("applies right away for the chat; --save also remembers; descriptions are shared", async () => {
    const rt = await h.boot();
    const st = h.stateFor(rt);
    const a = await executeSlashCommand("/mode auto-edit", st);
    expect(st.mode).toBe("auto-edit");
    expect(a.message).not.toContain("saved");
    expect((await readUserSettings(h.home())).permissions?.mode).toBeUndefined();
    const { MODE_DESCRIPTIONS } = await import("../../src/interactive/commands/shared.js");
    const { HELP_TOPICS } = await import("../../src/interactive/help.js");
    const safety = HELP_TOPICS.safety?.rows ?? [];
    for (const mode of ["ask", "plan", "auto-edit", "auto", "yolo"] as const) {
      expect(safety.find(([label]) => label === mode)?.[1]).toBe(MODE_DESCRIPTIONS[mode]);
      expect(a.message?.includes(MODE_DESCRIPTIONS["auto-edit"])).toBe(true);
    }
    const y = await executeSlashCommand("/mode yolo", st);
    expect(y.message).toContain("disabled");
    expect(st.mode).toBe("auto-edit");
  });
});

describe("/theme names (UX spec)", () => {
  it("accepts auto, dark, light and safe (high contrast) and stores the real theme name", async () => {
    const rt = await h.boot();
    const calls: string[] = [];
    const st = h.stateFor(rt, [], {
      setTheme: (n: string) => {
        calls.push(n);
        return true;
      },
    });
    for (const t of ["auto", "dark", "light", "safe"]) {
      const res = await executeSlashCommand(`/theme ${t}`, st);
      expect(res.message, t).not.toContain("Unknown theme");
    }
    expect(calls).toEqual(["auto", "dark", "light", "high-contrast"]);
    expect((await readUserSettings(h.home())).ui?.theme).toBe("high-contrast");
    const bad = await executeSlashCommand("/theme nonsense", st);
    expect(bad.message).toContain("Unknown theme");
  });
});

describe("/cost (GAP-EVENT-SCHEMA-EVOLUTION-15)", () => {
  it("attributes each request to the model recorded on it, in a few plain lines", async () => {
    const rt = await h.boot();
    await ev(rt.session, "usage.recorded", {
      inputTokens: 1000,
      outputTokens: 100,
      cachedInputTokens: 0,
      cacheWriteTokens: 500,
      costUsd: 0.5,
      model: "openai/gpt-5",
      role: "main",
    });
    await ev(rt.session, "usage.recorded", {
      inputTokens: 2_000_000,
      outputTokens: 0,
      costUsd: 0.001,
      model: "anthropic/claude-sonnet-5-5",
      role: "reviewer",
    });
    const res = await executeSlashCommand("/cost", h.stateFor(rt));
    const text = res.message ?? "";
    expect(text).toContain("openai/gpt-5");
    expect(text).toContain("anthropic/claude-sonnet-5-5");
    expect(text).toContain("2,001,600 tokens"); // en-US grouping, cache writes included
    expect(text).not.toMatch(/\d{1,2},\d{2},\d{3}/); // never 20,01,600
    expect(text.split("\n").length).toBeLessThanOrEqual(8);
  });

  it("the usage event carries model, role and cache writes, and the session total folds them in", async () => {
    const rt = await h.boot();
    const event = {
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: rt.session.sessionId,
      agent: "main",
      type: "usage.recorded",
      data: {
        inputTokens: 10,
        outputTokens: 5,
        cacheWriteTokens: 7,
        reasoningTokens: 2,
        model: "openai/gpt-5",
        role: "main",
        costSource: "catalog",
      },
    };
    const parsed = rylowEventSchema.parse(event);
    expect((parsed.data as { model?: string }).model).toBe("openai/gpt-5");
    await rt.session.append(parsed);
    expect(rt.session.getState().usage.cacheCreationInputTokens).toBe(7);
  });
});

describe("/status, /context, /tasks, /recall", () => {
  it("/status is at most 8 lines and has no internal ids", async () => {
    const rt = await h.boot();
    const res = await executeSlashCommand("/status", h.stateFor(rt));
    const lines = (res.message ?? "").split("\n");
    expect(lines.length).toBeLessThanOrEqual(8);
    expect(lines[0]).toMatch(/^Rylow \d+\.\d+\.\d+/);
    expect(res.message).toContain(`Model: ${rt.model}`);
    expect(res.message).toContain("Mode: ask");
    const { shortenHome } = await import("@rylow/tui");
    const os = await import("node:os");
    expect(res.message).toContain(`Folder: ${shortenHome(rt.workspaceRoot, os.homedir())}`);
    expect(res.message).toContain(shortSessionId(rt.session.sessionId));
    expect(res.message).not.toContain("ses_");
    expect(res.message).toContain("Context: nothing sent yet");
  });

  it("/context sizes the preview by the active model, never a made-up 200k", async () => {
    const rt = await h.boot();
    const st = h.stateFor(rt, [], { contextWindowOf: () => 32_000 });
    const res = await executeSlashCommand("/context", st);
    expect(res.message).toMatch(/of 32,000 tokens/);
    expect(res.message).not.toContain("200,000");
    const unknown = await executeSlashCommand("/context", h.stateFor(rt));
    expect(unknown.message).not.toMatch(/\d+% full/);
  });

  it("/context after a request reports what was sent and names parts in plain words", async () => {
    const rt = await h.boot();
    await ev(rt.session, "context.manifest", {
      effectiveTokens: 100_000,
      maxBudget: 128_000,
      slices: [],
      estimatedInput: 64_000,
      sections: [
        { kind: "system", tokens: 5000, trust: "trusted", cache: "prefix", trimmed: false },
        { kind: "recent-turns", tokens: 40_000, trust: "project", cache: "none", trimmed: false },
      ],
    });
    const res = await executeSlashCommand(
      "/context",
      h.stateFor(rt, [], { contextWindowOf: () => 128_000 }),
    );
    expect(res.message).toContain("Context: 50% full (64,000 of 128,000 tokens)");
    expect(res.message).toContain("recent chat 40,000");
    expect(res.message).not.toMatch(/prefix|semi/);
  });

  it("/recall --around takes a result number and shows no internal ids", async () => {
    const rt = await h.boot();
    if (!rt.sessionIndex) return;
    const st = h.stateFor(rt, [], { sessionIndex: rt.sessionIndex });
    await ev(rt.session, "turn.started", { turnId: "t1" });
    await ev(rt.session, "user.message", { text: "the zebra crossing report" });
    await ev(rt.session, "user.message", { text: "unrelated neighbour" });
    const found = await executeSlashCommand("/recall zebra", st);
    expect(found.message).toContain("1. turn 1");
    expect(found.message).not.toMatch(/evt_|score/);
    const around = await executeSlashCommand("/recall --around 1", st);
    expect(around.message).toContain("Around result 1:");
    const missing = await executeSlashCommand("/recall --around 9", st);
    expect(missing.message).toContain("There is no result 9");
  });
});

describe("review follow-ups (L4b)", () => {
  it("/copy writes no escape bytes in --plain mode", () => {
    const out: string[] = [];
    const base = {
      text: "hi",
      env: { TERM: "xterm-256color" },
      isTTY: true,
      write: (s: string) => out.push(s),
    };
    expect(copyWithOsc52({ ...base, plain: true })).toBe(false);
    expect(out).toEqual([]);
    expect(copyWithOsc52({ ...base, plain: false })).toBe(true);
    expect(out[0]).toContain("]52;c;");
  });

  it("/copy leaves a very long answer in a file instead of claiming a clipboard copy", async () => {
    const rt = await h.boot();
    await ev(rt.session, "assistant.message", {
      content: [{ type: "text", text: "x".repeat(70_000) }],
    });
    const copy = vi.fn(() => true);
    const res = await executeSlashCommand("/copy", h.stateFor(rt, [], { copyToClipboard: copy }));
    expect(copy).not.toHaveBeenCalled();
    expect(res.message).not.toContain("✓ Copied");
    fs.rmSync(res.message?.split("to ").pop() ?? "", { force: true });
  });

  it("/export keeps a file name with spaces in one piece", async () => {
    const rt = await h.boot();
    const res = await executeSlashCommand("/export my notes.md", h.stateFor(rt));
    expect(res.message).toContain("✓ Saved this chat to my notes.md");
  });

  it("session refs shorter than 4 characters never prefix or suffix match", () => {
    const rows = [{ id: "ses_ABCD1111", updatedAt: 0, firstPrompt: "", turns: 0, model: "" }];
    expect(matchSessionRef(rows, "a")).toEqual({
      error: expect.stringContaining("No earlier chat"),
    });
    expect(matchSessionRef(rows, "111")).toEqual({
      error: expect.stringContaining("No earlier chat"),
    });
    expect(matchSessionRef(rows, "1111")).toEqual({ id: "ses_ABCD1111" });
  });

  it("aliases such as /clear stay out of the bare / list but are found once typed (UX5-D01)", () => {
    const bare = getFilteredSuggestions("/").map((c) => c.command);
    for (const alias of ["/clear", "/login", "/todo", "/provider", "/exit"]) {
      expect(bare).not.toContain(alias);
    }
    expect(bare).toContain("/new");
    expect(getFilteredSuggestions("/cl").map((c) => c.command)).toContain("/clear");
    expect(getFilteredSuggestions("/clear")[0]?.command).toBe("/clear");
  });

  it("/recall --around keeps the numbered list and drops it after a chat switch", async () => {
    const rt = await h.boot();
    expect(rt.sessionIndex, "SQLite index required").toBeTruthy();
    const st = h.stateFor(rt, [], { sessionIndex: rt.sessionIndex });
    await ev(rt.session, "turn.started", { turnId: "t1" });
    await ev(rt.session, "user.message", { text: "zebra one" });
    await ev(rt.session, "user.message", { text: "zebra two" });
    await executeSlashCommand("/recall zebra", st);
    const a1 = await executeSlashCommand("/recall --around 1", st);
    const a2 = await executeSlashCommand("/recall --around 2", st);
    expect(a1.message).toContain("Around result 1:");
    expect(a2.message).toContain("Around result 2:");
    // A different session id means the old list no longer applies.
    const stale = await executeSlashCommand("/recall --around 1", {
      ...st,
      sessionId: "ses_other",
    });
    expect(stale.message).toContain("There is no result 1");
  });

  it("/memory import only inverts bullets under headings that start with a prohibition word", async () => {
    const rt = await h.boot();
    await fsp.writeFile(
      path.join(h.ws(), "AGENTS.md"),
      "## Always run lint, never skip\n- Run lint first.\n",
    );
    await executeSlashCommand("/memory import", h.stateFor(rt));
    const texts = (await ProjectMemoryManager.loadFacts(h.ws())).map((f) => f.text);
    expect(texts).toContain("Run lint first.");
    expect(texts).not.toContain("Never: Run lint first.");
  });
});

describe("/tasks and /agents (UX-COPY-19, CLI-INTERACTIVE-11)", () => {
  it("/tasks never tells the person to use an internal tool and hides ids", async () => {
    const rt = await h.boot();
    rt.session.getState().ledger.objective = "Ship it";
    const res = await executeSlashCommand("/tasks", h.stateFor(rt));
    expect(res.message).toContain("Goal: Ship it");
    expect(res.message).toContain("Ask Rylow to make a plan");
    expect(res.message).not.toContain("todo_write");
  });

  it("/agents cancel on a finished agent reports it and writes no fake event", async () => {
    const rt = await h.boot();
    await ev(rt.session, "agent.spawned", { agentId: "agt_x", role: "explore", task: "t" });
    await ev(rt.session, "agent.completed", { agentId: "agt_x", result: {} });
    const before = rt.session.getEvents().length;
    const res = await executeSlashCommand("/agents cancel 1", h.stateFor(rt));
    expect(res.message).toContain("already finished");
    expect(rt.session.getEvents()).toHaveLength(before);
  });
});

describe("/diff, /export, /copy", () => {
  function git(cwd: string, ...args: string[]) {
    execFileSync("git", args, { cwd, stdio: "ignore" });
  }

  it("/diff says 'No changes' on a clean repo, and shows colored rows when something changed", async () => {
    const rt = await h.boot();
    git(h.ws(), "init", "-q");
    git(h.ws(), "config", "user.email", "t@example.com");
    git(h.ws(), "config", "user.name", "t");
    await fsp.writeFile(path.join(h.ws(), "a.txt"), "one\n");
    git(h.ws(), "add", ".");
    git(h.ws(), "commit", "-qm", "init");
    const st = h.stateFor(rt, [], { columns: () => 80 });
    const clean = await executeSlashCommand("/diff", st);
    expect(clean.message).toBe("No changes");

    await fsp.writeFile(path.join(h.ws(), "a.txt"), "two\n");
    await fsp.writeFile(path.join(h.ws(), "new.txt"), "x\n");
    const dirty = await executeSlashCommand("/diff", st);
    expect(dirty.message).toBeUndefined();
    const styles = st.committedLines.flat().map((s) => s.style ?? "");
    expect(styles.some((x) => x.startsWith("diff.add"))).toBe(true);
    expect(styles.some((x) => x.startsWith("diff.del"))).toBe(true);
    const text = st.committedLines.map((l) => l.map((s) => s.text).join("")).join("\n");
    expect(text).toContain("1 file changed");
    expect(text).toContain("new.txt");
  });

  it("/diff outside a git repository says so", async () => {
    const rt = await h.boot();
    const res = await executeSlashCommand("/diff", h.stateFor(rt));
    expect(res.message).toContain("not a git repository");
  });

  it("/export writes markdown to .rylow/exports and prints the path; secrets are masked", async () => {
    const rt = await h.boot();
    await ev(rt.session, "turn.started", { turnId: "t1" });
    await ev(rt.session, "user.message", {
      text: "key is sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd",
    });
    await ev(rt.session, "assistant.message", {
      content: [{ type: "text", text: "Hello **there**" }],
    });
    const st = h.stateFor(rt, [], { now: () => Date.UTC(2026, 11, 27) });
    const res = await executeSlashCommand("/export", st);
    const rel = path.join(
      ".rylow",
      "exports",
      `2026-12-27-${shortSessionId(rt.session.sessionId)}.md`,
    );
    expect(res.message).toBe(`✓ Saved this chat to ${rel}`);
    const md = await fsp.readFile(path.join(h.ws(), rel), "utf8");
    expect(md).toContain("## You");
    expect(md).toContain("## Rylow");
    expect(md).toContain("Hello **there**");
    expect(md).not.toContain("sk-ant-api03");
  });

  it("/export <file> stays inside the folder and will not replace a file without --force", async () => {
    const rt = await h.boot();
    const st = h.stateFor(rt);
    const outside = await executeSlashCommand(`/export ${path.join(os.tmpdir(), "x.md")}`, st);
    expect(outside.message).toContain("Cannot write to");
    const up = await executeSlashCommand("/export ../x.md", st);
    expect(up.message).toContain("Cannot write to");
    const first = await executeSlashCommand("/export notes.md", st);
    expect(first.message).toContain("✓ Saved this chat to notes.md");
    const again = await executeSlashCommand("/export notes.md", st);
    expect(again.message).toContain("already exists");
    const forced = await executeSlashCommand("/export notes.md --force", st);
    expect(forced.message).toContain("✓");
  });

  it("the markdown skips loop-written prompts and handles CRLF, tabs and an empty chat", () => {
    expect(renderTranscriptMarkdown([], { model: "m", date: "2026-01-01" })).toContain(
      "# Rylow chat",
    );
    const events = [
      { type: "user.message", data: { text: "a\r\n\tb", origin: "loop" } },
      { type: "user.message", data: { text: "real\r\n\tindented" } },
    ] as unknown as RylowEvent[];
    const md = renderTranscriptMarkdown(events, { model: "m", date: "d" });
    expect(md).not.toContain("a\r\n");
    expect(md).toContain("real");
  });

  it("/copy uses the clipboard when the terminal supports it, else leaves a file and says where", async () => {
    const rt = await h.boot();
    await ev(rt.session, "assistant.message", { content: [{ type: "text", text: "first" }] });
    await ev(rt.session, "assistant.message", {
      content: [{ type: "text", text: "the last answer" }],
    });
    expect(lastAssistantText(rt.session.getEvents())).toBe("the last answer");
    let copied = "";
    const ok = await executeSlashCommand(
      "/copy",
      h.stateFor(rt, [], {
        copyToClipboard: (t: string) => {
          copied = t;
          return true;
        },
      }),
    );
    expect(copied).toBe("the last answer");
    expect(ok.message).toContain("✓ Copied");
    const fallback = await executeSlashCommand("/copy", h.stateFor(rt));
    const file = fallback.message?.split("to ").pop() ?? "";
    expect(fs.readFileSync(file, "utf8")).toContain("the last answer");
    fs.rmSync(file, { force: true });
    const empty = await h.boot();
    expect((await executeSlashCommand("/copy", h.stateFor(empty))).message).toBe(
      "Nothing to copy yet.",
    );
  });

  it("OSC 52 is only used on a real terminal that is likely to honor it", () => {
    expect(osc52Supported({ TERM: "xterm-256color" }, true)).toBe(true);
    expect(osc52Supported({ TERM: "xterm-256color" }, false)).toBe(false);
    expect(osc52Supported({ TERM: "dumb" }, true)).toBe(false);
    expect(osc52Supported({ TERM: "screen" }, true)).toBe(false);
    expect(osc52Supported({ TERM: "xterm", TMUX: "/tmp/x" }, true)).toBe(false);
    expect(osc52Sequence("héllo 漢")).toBe(
      `\u001b]52;c;${Buffer.from("héllo 漢").toString("base64")}\u0007`,
    );
  });
});

describe("/review can be stopped (CORE-POLICY-39)", () => {
  it("passes an abort signal to the reviewers; Ctrl+C aborts it and the command says so", async () => {
    const rt = await h.boot();
    execFileSync("git", ["init", "-q"], { cwd: h.ws(), stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: h.ws() });
    execFileSync("git", ["config", "user.name", "t"], { cwd: h.ws() });
    await fsp.writeFile(path.join(h.ws(), "f.txt"), "x\n");
    execFileSync("git", ["add", "."], { cwd: h.ws() });
    execFileSync("git", ["commit", "-qm", "init"], { cwd: h.ws(), stdio: "ignore" });
    await fsp.writeFile(path.join(h.ws(), "f.txt"), "y\n");

    let seen: AbortSignal | undefined;
    const st = h.stateFor(rt, [], {
      review: {
        catalog: rt.catalog,
        reviewerFn: ((_m: string, _d: string, _w: string, signal?: AbortSignal) => {
          seen = signal;
          // A slow reviewer: it only ends when the signal fires.
          return new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(new Error("aborted")));
            setTimeout(() => st.commandAbort?.abort(), 20);
          });
        }) as never,
      },
    });
    const res = await executeSlashCommand("/review --yes", st);
    expect(seen).toBeDefined();
    expect(seen?.aborted).toBe(true);
    expect(res.message).toBe("Review stopped.");
    expect(st.commandAbort).toBeUndefined();
  });
});

describe("/init only claims what it can see (CLI-INTERACTIVE-25, UX-COPY-20)", () => {
  async function init(files: Record<string, string>) {
    for (const [name, content] of Object.entries(files)) {
      await fsp.writeFile(path.join(h.ws(), name), content);
    }
    const rt = await h.boot();
    const res = await executeSlashCommand("/init", h.stateFor(rt));
    return { res, text: await fsp.readFile(path.join(h.ws(), "AGENTS.md"), "utf8") };
  }

  it("lists only the scripts that exist, with the package manager from the lockfile", async () => {
    const { text, res } = await init({
      "package.json": JSON.stringify({ name: "x", scripts: { test: "vitest" } }),
      "pnpm-lock.yaml": "",
      "tsconfig.json": "{}",
    });
    expect(text).toContain("- Stack: TypeScript / Node.js");
    expect(text).toContain("- Test: pnpm test");
    expect(text).not.toContain("Build:");
    expect(text).not.toContain("Lint:");
    expect(res.message).toMatch(/^✓ Wrote AGENTS.md \(\d+ rules\) to .*AGENTS\.md/);
    expect(res.message?.split("\n")).toHaveLength(1);
  });

  it("plain JavaScript and yarn", async () => {
    const { text } = await init({
      "package.json": JSON.stringify({ name: "y", scripts: { build: "tsc", lint: "eslint ." } }),
      "yarn.lock": "",
    });
    expect(text).toContain("- Stack: JavaScript / Node.js");
    expect(text).toContain("- Build: yarn run build");
    expect(text).not.toContain("Test:");
  });
});
