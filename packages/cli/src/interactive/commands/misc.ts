import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { redactSecrets } from "@rylow/core";
import { generateEventId, RYLOW_VERSION, type RylowEvent } from "@rylow/protocol";
import { resolveInJail } from "@rylow/sandbox";
import {
  DEFAULT_SLASH_COMMANDS,
  diffViewComponent,
  type Line,
  type RenderCtx,
  type SubagentMonitorItem,
  type SubagentStatus,
  shortenHome,
} from "@rylow/tui";
import {
  getHelpAll,
  getHelpSummary,
  getHelpTopicItems,
  HELP_TOPICS,
  renderHelpTopic,
} from "../help.js";
import type { InteractiveState } from "../types.js";
import type { CommandContext, SlashCommandResult } from "./shared.js";
import {
  formatCount,
  formatUsd,
  helpWidth,
  lastAssistantText,
  MODE_DESCRIPTIONS,
  shortSessionId,
} from "./shared.js";

const ACTIVE_AGENT: ReadonlySet<string> = new Set(["running", "ready", "pending", "queued"]);

/** The subagents of this session: live ones from the orchestrator, else rebuilt from the event log. */
function collectAgents(state: InteractiveState): SubagentMonitorItem[] {
  const items: SubagentMonitorItem[] = [];
  if (state.orchestrator) {
    for (const s of state.orchestrator.listAgents()) {
      items.push({
        id: s.id,
        specId: s.specId,
        role: s.role,
        model: s.model,
        status: s.status as SubagentStatus,
        turns: s.turns,
        tokensUsed: s.tokensUsed,
        costUsedUsd: s.costUsedUsd,
        budget: s.budget,
        elapsedMs: s.elapsedMs,
        currentTool: s.currentTool,
        task: s.task,
        filesChanged: s.filesChanged,
        error: s.error,
      });
    }
  }
  if (items.length > 0 || !state.session) return items;

  const agentMap = new Map<string, SubagentMonitorItem>();
  for (const ev of state.session.getEvents()) {
    const d = (ev.data as Record<string, unknown>) || {};
    const agtId = (d.agentId as string) || (ev.agent !== "main" ? ev.agent : undefined);
    if (!agtId) continue;
    const item = agentMap.get(agtId);
    if (ev.type === "agent.spawned") {
      agentMap.set(agtId, {
        id: agtId,
        role: (d.role as string) || "subagent",
        model: (d.model as string) || state.model,
        status: "running",
        turns: 0,
        tokensUsed: 0,
        costUsedUsd: 0,
        elapsedMs: 0,
        task: (d.task as string) || undefined,
      });
    } else if (ev.type === "agent.progress" && item) {
      if (d.tool) item.currentTool = String(d.tool);
      if (d.turns) item.turns = Number(d.turns);
      if (d.tokens) item.tokensUsed = Number(d.tokens);
      if (d.cost) item.costUsedUsd = Number(d.cost);
    } else if (ev.type === "agent.completed" && item) {
      item.status = "succeeded";
      const res =
        d.result && typeof d.result === "object" ? (d.result as Record<string, unknown>) : {};
      if (res.usage && typeof res.usage === "object") {
        const u = res.usage as Record<string, unknown>;
        item.turns = Number(u.turns ?? item.turns);
        item.tokensUsed =
          Number(u.inputTokens ?? 0) + Number(u.outputTokens ?? 0) || item.tokensUsed;
        item.costUsedUsd = Number(u.costUsd ?? item.costUsedUsd);
      }
      if (Array.isArray(res.filesChanged)) item.filesChanged = res.filesChanged.length;
    } else if (ev.type === "agent.failed" && item) {
      item.status = "failed";
      if (d.error) item.error = String(d.error);
    } else if (ev.type === "agent.cancelled" && item) {
      item.status = "cancelled";
    }
  }
  return [...agentMap.values()];
}

/** Plain-word status for a subagent. */
function agentStatusWord(status: string): string {
  if (ACTIVE_AGENT.has(status)) return "working";
  if (status === "succeeded" || status === "completed") return "done";
  if (status === "failed") return "failed";
  if (status === "cancelled") return "stopped";
  return status;
}

function agentGlyph(status: string): string {
  if (ACTIVE_AGENT.has(status)) return "●";
  if (status === "succeeded" || status === "completed") return "✓";
  if (status === "failed") return "✗";
  return "–";
}

/** Subagent summary: at most three helpers, two lines each, numbered for /agents cancel. */
function formatAgents(items: readonly SubagentMonitorItem[]): string {
  if (items.length === 0) return "No helper agents in this chat.";
  const active = items.filter((a) => ACTIVE_AGENT.has(a.status)).length;
  const lines = [`Helper agents: ${active} working, ${items.length - active} finished`];
  items.slice(0, 3).forEach((a, i) => {
    const tool = a.currentTool && ACTIVE_AGENT.has(a.status) ? ` (using ${a.currentTool})` : "";
    const facts = [
      `${a.turns} turn${a.turns === 1 ? "" : "s"}`,
      `${formatCount(a.tokensUsed)} tokens`,
      ...(a.costUsedUsd > 0 ? [formatUsd(a.costUsedUsd)] : []),
      `${Math.round(a.elapsedMs / 1000)}s`,
    ];
    lines.push(
      `  ${i + 1}. ${agentGlyph(a.status)} ${a.role} · ${agentStatusWord(a.status)}${tool} · ${facts.join(" · ")}`,
    );
    const task = (a.task ?? "").replace(/\s+/g, " ").trim();
    if (a.error) lines.push(`     ${a.error.replace(/\s+/g, " ").slice(0, 70)}`);
    else if (task) lines.push(`     ${task.length > 50 ? `${task.slice(0, 49)}…` : task}`);
  });
  if (items.length > 3) lines.push(`  …and ${items.length - 3} more`);
  if (active > 0) lines.push("Stop one with /agents cancel <number>.");
  return lines.join("\n");
}

/** Plan lines for /tasks: what is done, what is next, no internal ids. */
function formatTasks(state: InteractiveState): string {
  const ledger = state.session.getState().ledger;
  const plan = ledger.plan ?? [];
  if (plan.length === 0) {
    return ledger.objective
      ? `Goal: ${ledger.objective}\nNo plan yet. Ask Rylow to make a plan.`
      : "No plan yet. Ask Rylow to make a plan.";
  }
  const glyph = (s: string): string =>
    s === "done"
      ? "✓"
      : s === "in_progress"
        ? "●"
        : s === "blocked"
          ? "⏸"
          : s === "dropped"
            ? "–"
            : "○";
  const lines: string[] = [];
  if (ledger.objective) lines.push(`Goal: ${ledger.objective}`);
  for (const item of plan.slice(0, 6)) lines.push(`  ${glyph(item.status)} ${item.title}`);
  if (plan.length > 6) lines.push(`  …and ${plan.length - 6} more`);
  const files = ledger.filesChanged.length;
  if (files > 0) lines.push(`${files} file${files === 1 ? "" : "s"} changed so far.`);
  return lines.join("\n");
}

/** What /init writes: only commands that exist in this project. */
export interface InitFacts {
  projectName: string;
  stack: string;
  commands: { label: string; cmd: string }[];
}

async function exists(p: string): Promise<boolean> {
  return fs.access(p).then(
    () => true,
    () => false,
  );
}

/** Reads the project files and returns the stack and the commands that really exist. */
export async function detectInitFacts(root: string): Promise<InitFacts> {
  const facts: InitFacts = { projectName: path.basename(root), stack: "Unknown", commands: [] };
  const pkgPath = path.join(root, "package.json");
  if (await exists(pkgPath)) {
    let pkg: {
      name?: string;
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    } = {};
    try {
      pkg = JSON.parse(await fs.readFile(pkgPath, "utf-8"));
    } catch {
      // An unreadable package.json is treated as having no scripts.
    }
    if (pkg.name) facts.projectName = pkg.name;
    const ts =
      (await exists(path.join(root, "tsconfig.json"))) ||
      Boolean(pkg.devDependencies?.typescript ?? pkg.dependencies?.typescript);
    facts.stack = ts ? "TypeScript / Node.js" : "JavaScript / Node.js";
    const pm = (await exists(path.join(root, "pnpm-lock.yaml")))
      ? "pnpm"
      : (await exists(path.join(root, "yarn.lock")))
        ? "yarn"
        : (await exists(path.join(root, "bun.lockb"))) ||
            (await exists(path.join(root, "bun.lock")))
          ? "bun"
          : "npm";
    const run = (name: string): string =>
      name === "test" && pm !== "bun" ? `${pm} test` : `${pm} run ${name}`;
    for (const [label, name] of [
      ["Test", "test"],
      ["Build", "build"],
      ["Lint", "lint"],
      ["Typecheck", "typecheck"],
    ] as const) {
      if (pkg.scripts?.[name]) facts.commands.push({ label, cmd: run(name) });
    }
    return facts;
  }
  if (await exists(path.join(root, "Cargo.toml"))) {
    facts.stack = "Rust";
    facts.commands.push(
      { label: "Test", cmd: "cargo test" },
      { label: "Build", cmd: "cargo build" },
    );
  } else if (await exists(path.join(root, "pyproject.toml"))) {
    facts.stack = "Python";
    const text = await fs.readFile(path.join(root, "pyproject.toml"), "utf-8").catch(() => "");
    if (/pytest/i.test(text) || (await exists(path.join(root, "tests"))))
      facts.commands.push({ label: "Test", cmd: "pytest" });
    if (/ruff/i.test(text)) facts.commands.push({ label: "Lint", cmd: "ruff check ." });
  } else if (await exists(path.join(root, "go.mod"))) {
    facts.stack = "Go";
    facts.commands.push(
      { label: "Test", cmd: "go test ./..." },
      { label: "Build", cmd: "go build ./..." },
    );
  }
  return facts;
}

/** AGENTS.md text for the detected facts. */
export function renderAgentsMd(facts: InitFacts): string {
  const lines = [
    `# AGENTS.md — ${facts.projectName}`,
    "",
    "## Project",
    `- Stack: ${facts.stack}`,
    "",
    "## Always",
    "- Follow the existing code style and conventions.",
    "- Run the checks below before finishing a task.",
    "- Keep each change small and focused.",
    "",
    "## Never",
    "- Bypass approvals, permissions or the workspace path limits.",
    "- Commit changes that fail the checks.",
  ];
  if (facts.commands.length > 0) {
    lines.push("", "## Commands", ...facts.commands.map((c) => `- ${c.label}: ${c.cmd}`));
  }
  return `${lines.join("\n")}\n`;
}

/** One error line plus one next step for a failed git call. */
function gitProblem(message: string): string {
  return /ENOENT/.test(message)
    ? "✗ git was not found. Install git and make sure it is on your PATH."
    : `✗ Could not read changes: ${message}`;
}

/** Colored diff lines for the scrollback, using the same view as edit approvals. */
function diffLines(diff: string, width: number): Line[] {
  const ctx = { width, rows: 24, tick: 0, reducedMotion: true } as unknown as RenderCtx;
  return diffViewComponent.render({ diff, maxLines: 400, width: Math.max(20, width - 1) }, ctx);
}

/** The chat as Markdown, secrets masked. */
export function renderTranscriptMarkdown(
  events: readonly RylowEvent[],
  info: { model: string; date: string },
): string {
  const out: string[] = ["# Rylow chat", "", `Model: ${info.model}  `, `Date: ${info.date}`, ""];
  for (const ev of events) {
    if (ev.type === "user.message") {
      if (ev.data.origin === "loop") continue;
      out.push("## You", "", ev.data.text.trim(), "");
    } else if (ev.type === "assistant.message") {
      const text = ev.data.content
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => b.text)
        .join("")
        .trim();
      if (text) out.push("## Rylow", "", text, "");
    } else if (ev.type === "tool.started") {
      const arg = Object.values(ev.data.args).find((v) => typeof v === "string") as
        | string
        | undefined;
      out.push(
        `- Used \`${ev.data.name}\`${arg ? ` on \`${arg.replace(/\s+/g, " ").slice(0, 80)}\`` : ""}`,
      );
    } else if (ev.type === "tool.failed") {
      out.push(`  - failed: ${ev.data.error.split("\n")[0]?.slice(0, 120) ?? ""}`);
    }
  }
  return redactSecrets(
    `${out
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trimEnd()}\n`,
  );
}

function describeMode(state: InteractiveState): string {
  return `${state.mode} · ${MODE_DESCRIPTIONS[state.mode]}`;
}

/** Slash commands of the "misc" group. Returns undefined when the command is not in this group. */
/** Voice keys are listed in help only while voice is on. */
function voiceOn(state: CommandContext["state"]): boolean {
  return state.voiceController?.enabled === true;
}

export async function handleMiscCommand(
  ctx: CommandContext,
): Promise<SlashCommandResult | undefined> {
  const { command, args, state } = ctx;
  switch (command) {
    case "/help": {
      const topicArg = args[0]?.toLowerCase();
      if (topicArg) {
        const found = HELP_TOPICS[topicArg];
        if (found) {
          return {
            handled: true,
            message: renderHelpTopic(found, helpWidth(state), { voice: voiceOn(state) }),
          };
        }
        if (topicArg === "all") {
          return {
            handled: true,
            message: getHelpAll(helpWidth(state), { voice: voiceOn(state) }),
          };
        }
        // /help <command>: details of one slash command (with or without the slash).
        const wanted = topicArg.startsWith("/") ? topicArg : `/${topicArg}`;
        const entry = DEFAULT_SLASH_COMMANDS.find((c) => c.command === wanted);
        if (entry) {
          return {
            handled: true,
            message: [
              `${entry.command}${entry.args ? ` ${entry.args}` : ""}`,
              `  ${entry.description}`,
            ].join("\n"),
          };
        }
        return {
          handled: true,
          message: `Unknown help topic '${topicArg}'.\nAvailable topics: ${Object.keys(HELP_TOPICS).join(", ")}, all, or a command such as /help model`,
        };
      }

      if (state.openSelector) {
        const topicItems = getHelpTopicItems();
        const picked = await state.openSelector("Help", topicItems);
        if (picked?.id) {
          if (picked.id === "all") {
            return {
              handled: true,
              message: getHelpAll(helpWidth(state), { voice: voiceOn(state) }),
            };
          }
          const topic = HELP_TOPICS[picked.id];
          if (topic) {
            return {
              handled: true,
              message: renderHelpTopic(topic, helpWidth(state), { voice: voiceOn(state) }),
            };
          }
        }
        return { handled: true };
      }

      return {
        handled: true,
        message: getHelpSummary(helpWidth(state), { voice: voiceOn(state) }),
      };
    }

    case "/setup": {
      if (state.openSelector && state.app) {
        const { runOnboardingWizard } = await import("../onboarding.js");
        await runOnboardingWizard(state.app as import("../app.js").InteractiveApp);
        return { handled: true };
      }
      return { handled: true, message: "Setup wizard is available in interactive mode." };
    }

    case "/tasks":
    case "/todo":
      return { handled: true, message: formatTasks(state) };

    case "/agents": {
      const subcmd = args[0]?.toLowerCase();
      const target = args[1];
      const items = collectAgents(state);

      if (subcmd === "cancel") {
        if (!target) return { handled: true, message: "Usage: /agents cancel <number>" };
        // A list number, an agent id or a role name.
        const n = Number(target);
        const found =
          Number.isInteger(n) && n >= 1
            ? items[n - 1]
            : items.find((a) => a.id === target || a.specId === target || a.role === target);
        const targetId = found?.id ?? target;

        // A finished agent cannot be cancelled: say so instead of recording a fake event.
        if (found && !ACTIVE_AGENT.has(found.status)) {
          return {
            handled: true,
            message: `That helper already finished (${agentStatusWord(found.status)}).`,
          };
        }
        let cancelledCount = 0;
        if (state.orchestrator) {
          const res = await state.orchestrator.agentCancel({
            ids: [targetId],
            reason: "Cancelled by user via /agents cancel",
          });
          cancelledCount = res.length;
        }
        if (cancelledCount === 0 && state.session) {
          const events = state.session.getEvents();
          const mine = events.filter(
            (e) =>
              (e.data as Record<string, unknown> | undefined)?.agentId === targetId ||
              e.agent === targetId,
          );
          const terminal = mine.some((e) =>
            ["agent.completed", "agent.failed", "agent.cancelled"].includes(e.type),
          );
          if (mine.length > 0 && terminal) {
            return { handled: true, message: "That helper already finished." };
          }
          // The orchestrator records its own cancellation; this covers agents it does not know.
          if (mine.some((e) => e.type === "agent.spawned")) {
            await state.session.append({
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: state.sessionId,
              agent: targetId,
              type: "agent.cancelled",
              data: { agentId: targetId, reason: "Cancelled by user via /agents cancel" },
            });
            cancelledCount = 1;
          }
        }
        return {
          handled: true,
          message:
            cancelledCount > 0
              ? `✓ Stopped ${found?.role ?? "the helper"}.`
              : `No running helper matches '${target}'. Type /agents to see the list.`,
        };
      }

      state.status.subagents = items.filter((a) => ACTIVE_AGENT.has(a.status)).length;
      return { handled: true, message: formatAgents(items) };
    }

    case "/git": {
      try {
        const { executeGitStatus, executeGitLog } = await import("@rylow/tools");
        const statusRes = await executeGitStatus({}, state.workspaceRoot);
        if (!statusRes.ok || !statusRes.data?.isGitRepo) {
          return { handled: true, message: "Workspace is not a git repository." };
        }
        const status = statusRes.data;

        const lines = [
          "Git Status:",
          `  Branch:   ${status.branch ?? "(detached)"}`,
          `  Upstream: ${status.upstream ? `${status.upstream} (ahead ${status.ahead}, behind ${status.behind})` : "(none)"}`,
        ];

        if (status.staged.length > 0) {
          lines.push(`  Staged changes (${status.staged.length}):`);
          for (const s of status.staged) {
            lines.push(`    + [${s.status}] ${s.path}`);
          }
        } else {
          lines.push("  Staged changes: (none)");
        }

        if (status.unstaged.length > 0) {
          lines.push(`  Unstaged changes (${status.unstaged.length}):`);
          for (const u of status.unstaged) {
            lines.push(`    * [${u.status}] ${u.path}`);
          }
        }

        if (status.untracked.length > 0) {
          lines.push(`  Untracked files (${status.untracked.length}):`);
          for (const ut of status.untracked.slice(0, 10)) {
            lines.push(`    ? ${ut}`);
          }
          if (status.untracked.length > 10) {
            lines.push(`    ... and ${status.untracked.length - 10} more`);
          }
        }

        if (status.conflicted.length > 0) {
          lines.push(`  Conflicted files (${status.conflicted.length}):`);
          for (const c of status.conflicted) {
            lines.push(`    ! ${c}`);
          }
        }

        const logRes = await executeGitLog({ maxCount: 3 }, state.workspaceRoot);
        const commits = logRes.ok && logRes.data ? logRes.data.commits : [];
        if (commits.length > 0) {
          lines.push("  Recent commits:");
          for (const commit of commits) {
            lines.push(`    ${commit.sha.slice(0, 7)} - ${commit.subject} (${commit.author})`);
          }
        }

        return { handled: true, message: lines.join("\n") };
      } catch (err) {
        return { handled: true, message: `Git error: ${(err as Error).message}` };
      }
    }

    case "/review": {
      // Ctrl+C / Esc abort this controller (the app aborts state.commandAbort).
      const controller = new AbortController();
      state.commandAbort = controller;
      try {
        let specifiedModels: string[] | undefined;
        let specifiedBase: string | undefined;
        let confirmed = false;

        for (let i = 0; i < args.length; i++) {
          const arg = args[i];
          if (arg === "--yes" || arg === "-y") {
            confirmed = true;
          } else if (arg === "--models" || arg === "-m") {
            const next = args[i + 1];
            if (next && !next.startsWith("-")) {
              specifiedModels = next
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean);
              i++;
            }
          } else if (arg?.startsWith("--models=")) {
            specifiedModels = arg
              .slice("--models=".length)
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
          } else if (arg === "--base" || arg === "-b") {
            const next = args[i + 1];
            if (next && !next.startsWith("-")) {
              specifiedBase = next.trim();
              i++;
            }
          } else if (arg?.startsWith("--base=")) {
            specifiedBase = arg.slice("--base=".length).trim();
          }
        }

        const modelsToRun =
          specifiedModels && specifiedModels.length > 0 ? specifiedModels : [state.model];

        const { runMultiModelReview, formatReviewReport } = await import("@rylow/core");
        // Real model reviews of the working-tree diff (tracked and untracked changes).
        const reviewResult = await runMultiModelReview(
          {
            workspaceRoot: state.workspaceRoot,
            models: modelsToRun,
            baseRef: specifiedBase ?? "HEAD",
            reviewerFn: state.review?.reviewerFn,
            confirmed,
            signal: controller.signal,
          },
          state.review?.catalog,
        );
        if (controller.signal.aborted) return { handled: true, message: "Review stopped." };

        return {
          handled: true,
          message: formatReviewReport(reviewResult),
        };
      } catch (err) {
        if (controller.signal.aborted) return { handled: true, message: "Review stopped." };
        return {
          handled: true,
          message: `✗ Review failed: ${(err as Error).message}`,
        };
      } finally {
        if (state.commandAbort === controller) state.commandAbort = undefined;
      }
    }

    case "/init": {
      const agentsPath = path.join(state.workspaceRoot, "AGENTS.md");
      // Never overwrite an existing AGENTS.md without an explicit yes.
      const already = await exists(agentsPath);
      if (already && !args.includes("--force")) {
        if (!state.openSelector) {
          return {
            handled: true,
            message:
              "AGENTS.md already exists; nothing was changed. Run /init --force to overwrite it.",
          };
        }
        const answer = await state.openSelector("AGENTS.md already exists. Overwrite it?", [
          { id: "no", label: "No, keep my AGENTS.md", description: "Default" },
          { id: "yes", label: "Yes, overwrite with a fresh draft" },
        ]);
        if (answer?.id !== "yes") {
          return { handled: true, message: "AGENTS.md left unchanged." };
        }
      }
      const facts = await detectInitFacts(state.workspaceRoot);
      const generated = renderAgentsMd(facts);
      try {
        await fs.writeFile(agentsPath, generated, "utf-8");
      } catch (err) {
        return { handled: true, message: `✗ Could not write AGENTS.md: ${(err as Error).message}` };
      }
      const rules = generated.split("\n").filter((l) => l.startsWith("- ")).length;
      return {
        handled: true,
        message: `✓ Wrote AGENTS.md (${rules} rules) to ${agentsPath}. Edit it to fit your project.`,
      };
    }

    case "/status": {
      const provider = state.model.includes("/") ? state.model.split("/")[0] : undefined;
      const turns = state.session.getEvents().filter((e) => e.type === "turn.started").length;
      const pct = state.status.contextPercent;
      const lines = [
        `Rylow ${RYLOW_VERSION}`,
        state.model
          ? `Model: ${state.model}${provider ? ` (${provider})` : ""}`
          : "Model: none yet. Type /setup to choose one.",
        `Mode: ${describeMode(state)}`,
        `Folder: ${shortenHome(state.workspaceRoot, os.homedir())}`,
        `Chat: ${shortSessionId(state.sessionId)} · ${turns} turn${turns === 1 ? "" : "s"}`,
        `Context: ${pct === undefined ? "nothing sent yet" : `${pct}% full`}`,
      ];
      return { handled: true, message: lines.join("\n") };
    }

    case "/diff": {
      try {
        const { executeGitDiff, executeGitStatus } = await import("@rylow/tools");
        const status = await executeGitStatus({}, state.workspaceRoot);
        if (!status.ok || !status.data?.isGitRepo) {
          return { handled: true, message: "This folder is not a git repository." };
        }
        const res = await executeGitDiff(
          { base: "HEAD", stat: false, maxBytes: 200_000 },
          state.workspaceRoot,
        );
        if (!res.ok || !res.data) {
          return {
            handled: true,
            message: gitProblem(res.error ?? "unknown error"),
          };
        }
        const data = res.data;
        const untracked = status.data.untracked;
        if (!data.diff.trim() && untracked.length === 0) {
          return { handled: true, message: "No changes" };
        }
        const added = data.files.reduce((n, f) => n + f.added, 0);
        const removed = data.files.reduce((n, f) => n + f.removed, 0);
        const files = data.files.length;
        state.committedLines.push([
          {
            text: `${files} file${files === 1 ? "" : "s"} changed, +${formatCount(added)} −${formatCount(removed)}`,
            style: "text.subtle",
          },
        ]);
        if (data.diff.trim()) {
          state.committedLines.push(...diffLines(data.diff, helpWidth(state)));
        }
        if (data.truncated) {
          state.committedLines.push([
            { text: "…diff cut short. Use git diff for the rest.", style: "text.subtle" },
          ]);
        }
        if (untracked.length > 0) {
          const shown = untracked.slice(0, 5).join(", ");
          state.committedLines.push([
            {
              text: `New files not yet tracked (${untracked.length}): ${shown}${untracked.length > 5 ? ", …" : ""}`,
              style: "text.subtle",
            },
          ]);
        }
        return { handled: true };
      } catch (err) {
        return { handled: true, message: gitProblem((err as Error).message) };
      }
    }

    case "/export": {
      const events = state.session.getEvents();
      const date = new Date(state.now?.() ?? Date.now()).toISOString().slice(0, 10);
      const force = args.includes("--force");
      const fileArg = args.filter((a) => !a.startsWith("--")).join(" ") || undefined;
      const rel =
        fileArg ?? path.join(".rylow", "exports", `${date}-${shortSessionId(state.sessionId)}.md`);
      // The export goes inside the workspace, never to a path outside it.
      const jail = resolveInJail(rel, { workspaceRoot: state.workspaceRoot });
      if (!jail.valid || !jail.inJail || jail.isProtected || jail.isSecret) {
        return {
          handled: true,
          message: `✗ Cannot write to '${rel}'. Choose a file inside this folder.`,
        };
      }
      if (fileArg && !force && (await exists(jail.resolvedPath))) {
        return {
          handled: true,
          message: `✗ ${rel} already exists. Add --force to replace it, or pick another name.`,
        };
      }
      const md = renderTranscriptMarkdown(events, { model: state.model, date });
      try {
        await fs.mkdir(path.dirname(jail.resolvedPath), { recursive: true });
        await fs.writeFile(jail.resolvedPath, md, "utf-8");
      } catch (err) {
        return { handled: true, message: `✗ Could not save the chat: ${(err as Error).message}` };
      }
      return {
        handled: true,
        message: `✓ Saved this chat to ${path.relative(state.workspaceRoot, jail.resolvedPath) || rel}`,
      };
    }

    case "/copy": {
      const text = lastAssistantText(state.session.getEvents());
      if (!text) return { handled: true, message: "Nothing to copy yet." };
      // Terminals silently drop large OSC 52 payloads, so big answers go to a file.
      if (text.length <= 60_000 && state.copyToClipboard?.(text)) {
        return { handled: true, message: "✓ Copied the last answer." };
      }
      // No clipboard access (no TTY or a terminal without OSC 52): leave it in a file.
      const file = path.join(os.tmpdir(), `rylow-answer-${shortSessionId(state.sessionId)}.md`);
      try {
        await fs.writeFile(file, `${text}\n`, { encoding: "utf-8", mode: 0o600 });
      } catch (err) {
        return {
          handled: true,
          message: `✗ Could not copy or save the answer: ${(err as Error).message}`,
        };
      }
      return {
        handled: true,
        message: `Not copied (too long or no clipboard here). Saved the last answer to ${file}`,
      };
    }

    default:
      return undefined;
  }
}
