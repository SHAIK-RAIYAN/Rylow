import { createHash } from "node:crypto";
import {
  createEmptyTaskLedger,
  type PlanItem,
  type RylowEvent,
  type TaskLedger,
} from "@rylow/protocol";

/** Ledger lists are rendered into every request, so old entries are dropped. */
const MAX_LEDGER_CHECKPOINTS = 20;
const MAX_LEDGER_COMPACTIONS = 10;

export interface FoldLedgerOptions {
  workspaceRoot?: string | undefined;
  initial?: TaskLedger | undefined;
}

/**
 * Normalizes a file path to forward slashes, workspace-relative.
 */
export function normalizeLedgerPath(filePath: string, workspaceRoot?: string): string {
  let normalized = filePath.replace(/\\/g, "/");
  if (workspaceRoot) {
    const rootNorm = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "");
    if (normalized.startsWith(`${rootNorm}/`)) {
      normalized = normalized.slice(rootNorm.length + 1);
    }
  }
  if (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return normalized;
}

/**
 * Creates an abbreviated output digest containing first/last lines and sha256 checksum.
 */
export function createOutputDigest(output: string): string {
  if (!output) return "";
  const lines = output.trim().split(/\r?\n/);
  const hash = createHash("sha256").update(output).digest("hex").slice(0, 8);
  if (lines.length <= 2) {
    return `${lines.join(" ")} [${hash}]`;
  }
  const first = lines[0] ?? "";
  const last = lines[lines.length - 1] ?? "";
  return `${first} ... ${last} [${hash}]`;
}

/**
 * Computes a deterministic version hash over the set of files changed.
 * Used for staleness detection of verification checks (LONG_SESSIONS §2).
 */
export function computeFilesVersion(filesChanged: TaskLedger["filesChanged"]): string {
  if (filesChanged.length === 0) return "v0";
  const sorted = [...filesChanged]
    .map((f) => `${f.path}:${f.ops.join(",")}:${f.lastEvent}`)
    .sort()
    .join(";");
  return createHash("sha256").update(sorted).digest("hex").slice(0, 12);
}

/**
 * Returns whether a check's recorded atFilesVersion is stale compared to current filesChanged version.
 */
export function isCheckStale(
  check: TaskLedger["checks"][number],
  currentFilesVersion: string,
): boolean {
  return check.atFilesVersion !== currentFilesVersion;
}

/**
 * Records or updates a file operation in the deterministic ledger.filesChanged array.
 */
export function recordFileOp(
  ledger: TaskLedger,
  filePath: string,
  op: "create" | "edit" | "patch" | "move" | "delete",
  eventId: string,
  checkpoint: string,
): void {
  const existing = ledger.filesChanged.find((f) => f.path === filePath);
  if (existing) {
    if (!existing.ops.includes(op)) {
      existing.ops.push(op);
    }
    existing.lastEvent = eventId;
  } else {
    ledger.filesChanged.push({
      path: filePath,
      ops: [op],
      lastEvent: eventId,
      checkpoint,
      symbols: [],
    });
  }
}

/**
 * Applies a single event to the ledger in-place.
 */
export function applyEventToLedger(
  ledger: TaskLedger,
  event: RylowEvent,
  workspaceRoot?: string,
  /** Arguments of tool calls awaiting their result (callId -> args), owned by the caller. */
  callArgs: Record<string, unknown> = {},
): void {
  switch (event.type) {
    case "user.message": {
      // Prompts the loop writes itself (verification feedback, continuations,
      // doom-loop notices) are not what the user asked for.
      if (event.data.origin === "loop") break;
      const text =
        typeof event.data.text === "string"
          ? event.data.text
          : typeof (event.data as Record<string, unknown>).message === "string"
            ? ((event.data as Record<string, unknown>).message as string)
            : "";
      const objective = text.slice(0, 2000);
      if (!objective.trim() || objective === ledger.objective) break;
      if (ledger.objective) {
        ledger.objectiveHistory = [...(ledger.objectiveHistory ?? []), ledger.objective].slice(-3);
      }
      ledger.objective = objective;
      break;
    }

    case "tool.proposed": {
      callArgs[event.data.callId] = event.data.args;
      break;
    }

    case "tool.failed":
    case "tool.cancelled": {
      delete callArgs[event.data.callId];
      break;
    }

    case "checkpoint.created": {
      ledger.checkpoints.push({
        id: event.data.checkpointId,
        event: event.id,
        label: event.data.description ?? event.data.gitCommitSha ?? "checkpoint",
      });
      if (ledger.checkpoints.length > MAX_LEDGER_CHECKPOINTS) {
        ledger.checkpoints = ledger.checkpoints.slice(-MAX_LEDGER_CHECKPOINTS);
      }
      break;
    }

    case "plan.updated": {
      ledger.version = event.data.version;
      break;
    }

    case "task.updated": {
      const existing = ledger.plan.find((p) => p.id === event.data.taskId);
      if (existing) {
        existing.title = event.data.title;
        existing.status = event.data.status;
        existing.evidence = event.data.evidence ?? [];
      } else {
        ledger.plan.push({
          id: event.data.taskId,
          title: event.data.title,
          status: event.data.status,
          evidence: event.data.evidence ?? [],
        });
      }
      ledger.version += 1;
      break;
    }

    case "tool.completed": {
      const proposedArgs = callArgs[event.data.callId];
      delete callArgs[event.data.callId];
      const toolName = event.data.name;
      const content = event.data.content;
      const lastCheckpoint = ledger.checkpoints.at(-1)?.id ?? "cp_0";

      // 1. todo_write tool updates plan
      if (toolName === "todo_write") {
        let planData: PlanItem[] | null = null;
        if (
          content &&
          typeof content === "object" &&
          "plan" in content &&
          Array.isArray((content as { plan: unknown }).plan)
        ) {
          planData = (content as { plan: PlanItem[] }).plan;
        } else if (typeof content === "string") {
          try {
            const parsed = JSON.parse(content);
            if (parsed && typeof parsed === "object" && Array.isArray(parsed.plan)) {
              planData = parsed.plan;
            }
          } catch {
            // fallback
          }
        }
        if (planData) {
          ledger.plan = planData;
          ledger.version += 1;
        }
        break;
      }

      // 2. File mutating tools
      if (
        toolName === "write_file" ||
        toolName === "edit_file" ||
        toolName === "apply_patch" ||
        toolName === "delete_path" ||
        toolName === "move_path"
      ) {
        let parsed: Record<string, unknown> | null = null;
        if (typeof content === "object" && content !== null && !Array.isArray(content)) {
          parsed = content as unknown as Record<string, unknown>;
        } else if (typeof content === "string") {
          try {
            const res = JSON.parse(content);
            if (typeof res === "object" && res !== null && !Array.isArray(res)) {
              parsed = res as Record<string, unknown>;
            }
          } catch {
            // fallback
          }
        }

        if (toolName === "move_path" && parsed) {
          const from = normalizeLedgerPath(String(parsed.from ?? ""), workspaceRoot);
          const to = normalizeLedgerPath(String(parsed.to ?? ""), workspaceRoot);
          recordFileOp(ledger, from, "move", event.id, lastCheckpoint);
          recordFileOp(ledger, to, "create", event.id, lastCheckpoint);
        } else if (toolName === "delete_path" && parsed) {
          const target = normalizeLedgerPath(String(parsed.path ?? ""), workspaceRoot);
          recordFileOp(ledger, target, "delete", event.id, lastCheckpoint);
        } else {
          const argPath = (proposedArgs as { path?: unknown } | undefined)?.path;
          const targetPath =
            typeof parsed?.path === "string"
              ? parsed.path
              : typeof argPath === "string"
                ? argPath
                : undefined;
          if (targetPath) {
            const normPath = normalizeLedgerPath(targetPath, workspaceRoot);
            const op =
              toolName === "write_file"
                ? parsed?.created
                  ? "create"
                  : "edit"
                : toolName === "apply_patch"
                  ? "patch"
                  : "edit";
            recordFileOp(ledger, normPath, op, event.id, lastCheckpoint);
          }
        }
        break;
      }

      // 3. Command execution (shell)
      if (toolName === "shell") {
        const shellArgs = (proposedArgs ?? {}) as { command?: unknown };
        let cmd =
          typeof shellArgs.command === "string" && shellArgs.command ? shellArgs.command : "shell";
        let exitCode: number | null = 0;
        let durationMs = 0;
        let digest = "";

        let shellRes: Record<string, unknown> | null = null;
        if (typeof content === "object" && content !== null && !Array.isArray(content)) {
          shellRes = content as unknown as Record<string, unknown>;
        } else if (typeof content === "string") {
          try {
            const res = JSON.parse(content);
            if (typeof res === "object" && res !== null && !Array.isArray(res)) {
              shellRes = res as Record<string, unknown>;
            }
          } catch {
            // Plain text (for example capped output): keep the defaults.
          }
        }
        if (shellRes) {
          if (typeof shellRes.command === "string" || typeof shellRes.cmd === "string") {
            cmd = String(shellRes.command ?? shellRes.cmd);
          }
          // A timed-out or killed command has no exit code: never report it as 0.
          if (typeof shellRes.exitCode === "number") exitCode = shellRes.exitCode;
          else if (shellRes.exitCode === null || shellRes.timedOut === true) exitCode = null;
          else if (event.data.ok === false) exitCode = null;
          durationMs = typeof shellRes.durationMs === "number" ? shellRes.durationMs : 0;
          digest = createOutputDigest(String(shellRes.stdout ?? shellRes.output ?? ""));
        } else if (typeof content === "string") {
          digest = createOutputDigest(content);
          if (event.data.ok === false) exitCode = null;
        }

        ledger.commands.push({
          cmd,
          exitCode,
          durationMs,
          event: event.id,
          outputDigest: digest,
        });
        if (ledger.commands.length > 50) {
          ledger.commands = ledger.commands.slice(-50);
        }
        break;
      }

      // 4. Verification checks (run_check)
      if (toolName === "run_check") {
        let parsed: Record<string, unknown> | null = null;
        if (typeof content === "object" && content !== null && !Array.isArray(content)) {
          parsed = content as unknown as Record<string, unknown>;
        } else if (typeof content === "string") {
          try {
            const res = JSON.parse(content);
            if (typeof res === "object" && res !== null && !Array.isArray(res)) {
              parsed = res as Record<string, unknown>;
            }
          } catch {
            // fallback
          }
        }

        // Large results are capped to non-JSON text before they are recorded, so
        // fall back to the call's own arguments for the kind.
        const callKind = (proposedArgs as { kind?: unknown } | undefined)?.kind;
        const kind =
          typeof parsed?.kind === "string"
            ? (parsed.kind as TaskLedger["checks"][number]["kind"])
            : typeof callKind === "string"
              ? (callKind as TaskLedger["checks"][number]["kind"])
              : "test";
        const command = String(parsed?.command ?? "run_check");
        const status =
          typeof parsed?.status === "string"
            ? (parsed.status as TaskLedger["checks"][number]["status"])
            : event.data.ok
              ? "pass"
              : "fail";
        const failing = Array.isArray(parsed?.failing) ? (parsed.failing as string[]) : [];
        const filesVer = computeFilesVersion(ledger.filesChanged);

        // Keep only the latest result per (kind, command): older ones are stale and
        // would otherwise grow the always-sent ledger block without bound.
        ledger.checks = ledger.checks.filter((c) => !(c.kind === kind && c.command === command));
        ledger.checks.push({
          kind,
          command,
          status,
          failing,
          event: event.id,
          atFilesVersion: filesVer,
        });
        break;
      }

      break;
    }

    case "agent.spawned": {
      ledger.subagents.push({
        id: event.data.agentId,
        role: event.data.role,
        status: "running",
      });
      break;
    }

    case "agent.completed": {
      const sub = ledger.subagents.find((s) => s.id === event.data.agentId);
      if (sub) {
        sub.status = "completed";
        sub.resultEvent = event.id;
      }
      break;
    }

    case "agent.failed": {
      const sub = ledger.subagents.find((s) => s.id === event.data.agentId);
      if (sub) sub.status = "failed";
      break;
    }

    case "agent.cancelled": {
      const sub = ledger.subagents.find((s) => s.id === event.data.agentId);
      if (sub) sub.status = "cancelled";
      break;
    }

    case "context.compacted": {
      if (event.data.tier === "T0" || event.data.tier === "T1") {
        ledger.compactions.push({
          id: event.id,
          span: [event.data.spanFromEventId ?? event.id, event.data.spanToEventId ?? event.id],
          tier: event.data.tier,
        });
        if (ledger.compactions.length > MAX_LEDGER_COMPACTIONS) {
          ledger.compactions = ledger.compactions.slice(-MAX_LEDGER_COMPACTIONS);
        }
      }
      break;
    }

    default:
      break;
  }
}

/**
 * Pure function: foldLedger(events) -> TaskLedger.
 * Folds a sequence of session events into a TaskLedger projection.
 */
export function foldLedger(events: Iterable<RylowEvent>, options?: FoldLedgerOptions): TaskLedger {
  const ledger: TaskLedger = options?.initial
    ? JSON.parse(JSON.stringify(options.initial))
    : createEmptyTaskLedger();

  const workspaceRoot = options?.workspaceRoot;
  const callArgs: Record<string, unknown> = {};

  for (const event of events) {
    applyEventToLedger(ledger, event, workspaceRoot, callArgs);
  }

  return ledger;
}

/**
 * Returns a sorted unique list of all workspace-relative file paths recorded in the ledger.
 */
export function getFilesChangedList(ledger: TaskLedger): string[] {
  const paths = new Set<string>();
  for (const f of ledger.filesChanged) {
    paths.add(f.path);
  }
  return [...paths].sort();
}

/**
 * Renders the task ledger into clean, compact Markdown for model context or inspection.
 */
export function renderLedgerMarkdown(ledger: TaskLedger): string {
  const lines: string[] = [];
  lines.push("# Task Ledger");
  if (ledger.objective) {
    lines.push(`\n**Objective:** ${ledger.objective}`);
  }
  if (ledger.objectiveHistory && ledger.objectiveHistory.length > 0) {
    lines.push("\n**Earlier requests (oldest first):**");
    for (const o of ledger.objectiveHistory) lines.push(`- ${o.slice(0, 200)}`);
  }
  if (ledger.constraints.length > 0) {
    lines.push("\n## Constraints");
    for (const c of ledger.constraints) lines.push(`- ${c.text}`);
  }

  if (ledger.plan.length > 0) {
    lines.push("\n## Plan");
    for (const item of ledger.plan) {
      const glyph =
        item.status === "done"
          ? "[x]"
          : item.status === "in_progress"
            ? "[>]"
            : item.status === "blocked"
              ? "[!]"
              : item.status === "dropped"
                ? "[-]"
                : "[ ]";
      let line = `- ${glyph} **${item.id}**: ${item.title}`;
      if (item.acceptance) {
        line += ` *(acceptance: ${item.acceptance})*`;
      }
      if (item.evidence && item.evidence.length > 0) {
        line += ` [evidence: ${item.evidence.join(", ")}]`;
      }
      lines.push(line);
    }
  }

  if (ledger.filesChanged.length > 0) {
    lines.push(`\n## Files Changed (${ledger.filesChanged.length})`);
    for (const f of ledger.filesChanged) {
      lines.push(`- \`${f.path}\` (${f.ops.join(", ")})`);
    }
  }

  if (ledger.checks.length > 0) {
    const curVer = computeFilesVersion(ledger.filesChanged);
    lines.push(`\n## Checks (${ledger.checks.length})`);
    for (const c of ledger.checks) {
      const stale = isCheckStale(c, curVer) ? " (stale)" : "";
      lines.push(`- ${c.kind}: \`${c.command}\` -> **${c.status}${stale}**`);
    }
  }

  if (ledger.decisions.length > 0) {
    lines.push("\n## Decisions");
    for (const d of ledger.decisions) {
      lines.push(`- **${d.id}**: ${d.text} *(rationale: ${d.rationale})*`);
    }
  }

  if (ledger.blockers.length > 0) {
    lines.push("\n## Blockers");
    for (const b of ledger.blockers) {
      lines.push(`- ⚠️ ${b.text} (since ${b.since})`);
    }
  }

  return lines.join("\n");
}
