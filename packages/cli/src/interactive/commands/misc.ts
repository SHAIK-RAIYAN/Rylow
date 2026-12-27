import * as fs from "node:fs/promises";
import * as path from "node:path";
import { generateEventId } from "@rylow/protocol";
import {
  DEFAULT_SLASH_COMMANDS,
  formatAgentsMonitorText,
  type SubagentMonitorItem,
  type SubagentStatus,
} from "@rylow/tui";
import {
  getHelpAll,
  getHelpSummary,
  getHelpTopicItems,
  HELP_TOPICS,
  renderHelpTopic,
} from "../help.js";
import type { CommandContext, SlashCommandResult } from "./shared.js";
import { helpWidth } from "./shared.js";

/** Slash commands of the "misc" group. Returns undefined when the command is not in this group. */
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
          return { handled: true, message: renderHelpTopic(found, helpWidth(state)) };
        }
        if (topicArg === "all") {
          return { handled: true, message: getHelpAll(helpWidth(state)) };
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
        const picked = await state.openSelector("Rylow Documentation & Help Topics", topicItems);
        if (picked?.id) {
          if (picked.id === "all") {
            return { handled: true, message: getHelpAll(helpWidth(state)) };
          }
          const topic = HELP_TOPICS[picked.id];
          if (topic) {
            return { handled: true, message: renderHelpTopic(topic, helpWidth(state)) };
          }
        }
        return { handled: true };
      }

      return { handled: true, message: getHelpSummary(helpWidth(state)) };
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
    case "/todo": {
      const stateState = state.session.getState();
      const ledger = stateState.ledger;
      if (!ledger.plan || ledger.plan.length === 0) {
        return {
          handled: true,
          message: ledger.objective
            ? `Objective: ${ledger.objective}\nNo plan items registered yet. Use todo_write to update the plan.`
            : "No tasks or objective in session ledger yet.",
        };
      }
      const taskLines = ledger.plan.map((item) => {
        const glyph =
          item.status === "done"
            ? "[✓]"
            : item.status === "in_progress"
              ? "[◐]"
              : item.status === "blocked"
                ? "[!]"
                : item.status === "dropped"
                  ? "[⊘]"
                  : "[ ]";
        let s = `  ${glyph} ${item.id}: ${item.title}`;
        if (item.acceptance) s += ` (acceptance: ${item.acceptance})`;
        if (item.evidence && item.evidence.length > 0)
          s += ` [evidence: ${item.evidence.join(", ")}]`;
        return s;
      });
      const filesCount = ledger.filesChanged.length;
      const filesInfo =
        filesCount > 0
          ? `\nFiles changed (${filesCount}): ${ledger.filesChanged.map((f) => f.path).join(", ")}`
          : "";
      return {
        handled: true,
        message: `Task Ledger (v${ledger.version}):\nObjective: ${ledger.objective || "(none)"}\n\nPlan:\n${taskLines.join("\n")}${filesInfo}`,
      };
    }

    case "/agents": {
      const subcmd = args[0]?.toLowerCase();
      const targetId = args[1];

      // Handle /agents cancel <id>
      if (subcmd === "cancel") {
        if (!targetId) {
          return {
            handled: true,
            message: "Usage: /agents cancel <agent-id>",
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

        if (state.session) {
          const events = state.session.getEvents();
          const exists = events.some(
            (e) =>
              (e.type === "agent.spawned" &&
                (e.data as Record<string, unknown>)?.agentId === targetId) ||
              e.agent === targetId,
          );

          // The orchestrator records its own cancellation; this covers agents it does not know.
          if (exists && cancelledCount === 0) {
            await state.session.append({
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: state.sessionId,
              agent: targetId,
              type: "agent.cancelled",
              data: {
                agentId: targetId,
                reason: "Cancelled by user via /agents cancel",
              },
            });
            cancelledCount = Math.max(1, cancelledCount);
          }
        }

        if (cancelledCount > 0) {
          return {
            handled: true,
            message: `Subagent '${targetId}' cancelled.`,
          };
        }

        return {
          handled: true,
          message: `No active or recognized subagent found with ID '${targetId}'.`,
        };
      }

      // Collect subagent items from orchestrator and/or session events
      const monitorItems: SubagentMonitorItem[] = [];

      if (state.orchestrator) {
        const summaries = state.orchestrator.listAgents();
        for (const s of summaries) {
          monitorItems.push({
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
            task: s.task.length > 80 ? `${s.task.slice(0, 79)}…` : s.task,
            filesChanged: s.filesChanged,
            error: s.error,
          });
        }
      }

      // Reconstruct from session store events if monitorItems is empty and session is present
      if (monitorItems.length === 0 && state.session) {
        const events = state.session.getEvents();
        const agentMap = new Map<string, SubagentMonitorItem>();

        for (const ev of events) {
          const d = (ev.data as Record<string, unknown>) || {};
          const agtId = (d.agentId as string) || (ev.agent !== "main" ? ev.agent : undefined);
          if (!agtId) continue;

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
          } else if (ev.type === "agent.progress") {
            const item = agentMap.get(agtId);
            if (item) {
              if (d.tool) item.currentTool = String(d.tool);
              if (d.turns) item.turns = Number(d.turns);
              if (d.tokens) item.tokensUsed = Number(d.tokens);
              if (d.cost) item.costUsedUsd = Number(d.cost);
            }
          } else if (ev.type === "agent.completed") {
            const item = agentMap.get(agtId);
            if (item) {
              item.status = "succeeded";
              if (d.result && typeof d.result === "object") {
                const res = d.result as Record<string, unknown>;
                if (res.usage && typeof res.usage === "object") {
                  const u = res.usage as Record<string, unknown>;
                  item.turns = Number(u.turns ?? item.turns);
                  item.tokensUsed =
                    Number(u.inputTokens ?? 0) + Number(u.outputTokens ?? 0) || item.tokensUsed;
                  item.costUsedUsd = Number(u.costUsd ?? item.costUsedUsd);
                }
                if (Array.isArray(res.filesChanged)) {
                  item.filesChanged = res.filesChanged.length;
                }
              }
            }
          } else if (ev.type === "agent.failed") {
            const item = agentMap.get(agtId);
            if (item) {
              item.status = "failed";
              if (d.error) item.error = String(d.error);
            }
          } else if (ev.type === "agent.cancelled") {
            const item = agentMap.get(agtId);
            if (item) {
              item.status = "cancelled";
            }
          }
        }

        monitorItems.push(...agentMap.values());
      }

      // Update statusline active subagent count
      const activeCount = monitorItems.filter(
        (a) =>
          a.status === "running" ||
          a.status === "ready" ||
          a.status === "pending" ||
          a.status === "queued",
      ).length;
      state.status.subagents = activeCount;

      const outputText = formatAgentsMonitorText({ agents: monitorItems });
      return { handled: true, message: outputText };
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
          },
          state.review?.catalog,
        );

        return {
          handled: true,
          message: formatReviewReport(reviewResult),
        };
      } catch (err) {
        return {
          handled: true,
          message: `Review error: ${(err as Error).message}`,
        };
      }
    }

    case "/init": {
      const agentsPath = path.join(state.workspaceRoot, "AGENTS.md");
      // Never overwrite an existing AGENTS.md without an explicit yes.
      const exists = await fs.access(agentsPath).then(
        () => true,
        () => false,
      );
      if (exists && !args.includes("--force")) {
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
      let projectName = path.basename(state.workspaceRoot);
      let detectedStack = "TypeScript / Node.js";
      let testCmd = "npm test";
      let buildCmd = "npm run build";
      let lintCmd = "npm run lint";

      // Detect stack from workspace files
      try {
        const pkgJson = JSON.parse(
          await fs.readFile(path.join(state.workspaceRoot, "package.json"), "utf-8"),
        );
        if (pkgJson.name) projectName = pkgJson.name;
        if (pkgJson.scripts?.test) testCmd = "npm test";
        if (pkgJson.scripts?.build) buildCmd = "npm run build";
        if (pkgJson.scripts?.lint) lintCmd = "npm run lint";
      } catch {
        // try python / cargo
        try {
          await fs.access(path.join(state.workspaceRoot, "Cargo.toml"));
          detectedStack = "Rust";
          testCmd = "cargo test";
          buildCmd = "cargo build";
          lintCmd = "cargo clippy";
        } catch {
          try {
            await fs.access(path.join(state.workspaceRoot, "pyproject.toml"));
            detectedStack = "Python";
            testCmd = "pytest";
            buildCmd = "python -m build";
            lintCmd = "ruff check .";
          } catch {
            // default
          }
        }
      }

      const generated = [
        `# AGENTS.md — ${projectName} implementation rules`,
        "",
        "## Project Overview",
        `- Stack: ${detectedStack}`,
        "",
        "## Always",
        "- Follow existing code conventions and formatting.",
        "- Verify changes before completing tasks.",
        "- Keep changes focused and scoped to one task.",
        "",
        "## Never",
        "- Bypass security boundaries, approvals, or path jails.",
        "- Commit unverified or unformatted changes.",
        "",
        "## Commands",
        `- Test: ${testCmd}`,
        `- Build: ${buildCmd}`,
        `- Lint: ${lintCmd}`,
        "",
      ].join("\n");

      await fs.writeFile(agentsPath, generated, "utf-8");

      return {
        handled: true,
        message: `Generated AGENTS.md for ${projectName} (${detectedStack}):\n\n${generated}`,
      };
    }

    default:
      return undefined;
  }
}
