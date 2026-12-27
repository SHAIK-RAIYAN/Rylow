import * as path from "node:path";
import type { ModelClient, ModelInfo } from "@rylow/ai";
import type { ApprovalMode, SubagentResult, SubagentSpec } from "@rylow/protocol";
import { subagentResultSchema, subagentSpecSchema } from "@rylow/protocol";
import { z } from "zod";
import { runAgent } from "../loop/agent-runner.js";
import type { RunOutcome } from "../loop/types.js";
import { PolicyEngine } from "../policy/engine.js";
import type { PolicyRule, SandboxContext } from "../policy/types.js";
import { SessionStore } from "../session/store.js";
import { type RegisteredTool, ToolRegistry } from "../tools/registry.js";
import { CHECK_TOOL, NETWORK_TOOLS, READER_TOOLS, WRITER_TOOLS } from "./agent-defs.js";
import { isFileInScope } from "./scope-lock.js";
import type { SubagentNode, SubagentRunnerFn } from "./types.js";
import { validateSubagentResult } from "./verifier.js";

/** What a subagent writes back: the model reports these fields, the runner fills the rest. */
export const subagentReportSchema = subagentResultSchema.pick({
  status: true,
  summary: true,
  findings: true,
  assumptions: true,
  risks: true,
});

export interface SubagentParentPolicy {
  /** Approval mode of the parent agent right now. */
  mode: ApprovalMode;
  /** Rules the parent runs with (settings, session approvals); subagents obey the same ones. */
  rules: PolicyRule[];
  trusted: boolean;
  sandbox?: SandboxContext | undefined;
  allowYolo?: boolean | undefined;
}

export interface LoopSubagentRunnerDeps {
  /** The same client (credentials, retries, fallback) the main agent uses. */
  modelClient: ModelClient;
  /** Model metadata for any ref ("provider/model-id"); undefined when unknown. */
  modelInfoFor: (ref: string) => ModelInfo | undefined;
  /** Registry the filtered subagent registries are built from. */
  baseRegistry: ToolRegistry;
  parentSession: SessionStore;
  /** The parent's current model; used when a spec names none. */
  mainModel: string | (() => string);
  /** The parent's policy at the moment the subagent starts. */
  getParentPolicy: () => SubagentParentPolicy;
  buildSystemPrompt?: ((spec: SubagentSpec) => string) | undefined;
}

/**
 * The approval mode a subagent runs in. Subagents have nobody to ask, so every
 * action the mode would prompt for fails closed. A parent in plan mode keeps its
 * subagents read-only; otherwise writers get auto-edit (scoped edits only, never
 * shell or deletes) and readers get plan. A subagent is never looser than auto-edit
 * and never looser than its parent.
 */
export function subagentMode(parent: ApprovalMode, writer: boolean, checks = false): ApprovalMode {
  if (parent === "plan") return "plan";
  // A checks-only agent has no write tools, so auto-edit lets its run_check (R1 here) through.
  return writer || checks ? "auto-edit" : "plan";
}

/** One check a subagent ran in its own working folder. */
export interface SubagentCheckRun {
  kind: string;
  status: string;
  callId: string;
}

/**
 * run_check for a subagent: the parent's policy already allows it to run unasked (the caller
 * checked), so it is offered at R1, limited to read-only kinds, always in the subagent's
 * own folder, and every run is recorded for the result.
 */
function subagentCheckTool(tool: RegisteredTool, log: SubagentCheckRun[]): RegisteredTool {
  return {
    contract: { ...tool.contract, risk: "R1", riskOf: undefined },
    execute: async (input, ctx) => {
      const args: Record<string, unknown> = { ...(input as Record<string, unknown>), fix: false };
      if (args.kind === "format") {
        return { ok: false, error: "format is not available to subagents", code: "DENIED" };
      }
      const res = await tool.execute(args, ctx);
      const data = res.ok ? (res.data as { status?: string } | undefined) : undefined;
      log.push({
        kind: String(args.kind),
        status: res.ok ? (data?.status ?? "error") : "error",
        callId: ctx.callId,
      });
      return res;
    },
  };
}

function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

/** Workspace-relative POSIX path, or undefined when `p` escapes `root`. */
function relativeInside(root: string, p: string): string | undefined {
  const abs = path.resolve(root, p);
  const rel = path.relative(root, abs);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return undefined;
  return toPosix(rel);
}

/** Paths named by an apply_patch patch (envelope or unified diff), old and new. */
export function patchTargets(patch: string): string[] {
  const paths = new Set<string>();
  for (const raw of patch.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    const env = line.match(/^\*\*\* (?:Add File|Update File|Delete File|Move to):\s*(.+)$/);
    if (env?.[1]) {
      paths.add(env[1].trim());
      continue;
    }
    const diff = line.match(/^(?:---|\+\+\+)\s+(?:[ab]\/)?(\S.*?)(?:\t.*)?$/);
    if (diff?.[1] && diff[1] !== "/dev/null") paths.add(diff[1]);
  }
  return [...paths];
}

/** Every workspace path a write tool call would touch; undefined when it cannot be determined. */
function writeTargets(name: string, input: unknown): string[] | undefined {
  const i = (input ?? {}) as Record<string, unknown>;
  switch (name) {
    case "write_file":
    case "edit_file":
      return typeof i.path === "string" ? [i.path] : undefined;
    case "move_path":
      return typeof i.from === "string" && typeof i.to === "string" ? [i.from, i.to] : undefined;
    case "apply_patch": {
      if (typeof i.patch !== "string") return undefined;
      const targets = patchTargets(i.patch);
      return targets.length > 0 ? targets : undefined;
    }
    default:
      return undefined;
  }
}

/** Wraps a write tool so it refuses any path outside the subagent's assigned files. */
function scopedWriteTool(tool: RegisteredTool, patterns: string[]): RegisteredTool {
  return {
    contract: tool.contract,
    execute: async (input, ctx) => {
      const targets = writeTargets(tool.contract.name, input);
      if (!targets) {
        return {
          ok: false,
          error: `OUT_OF_SCOPE: could not determine which files ${tool.contract.name} would change`,
          code: "OUT_OF_SCOPE",
        };
      }
      for (const target of targets) {
        const rel = relativeInside(ctx.projectRoot, target);
        if (rel === undefined || !isFileInScope(patterns, rel)) {
          return {
            ok: false,
            error: `OUT_OF_SCOPE: ${target} is outside your assigned files`,
            code: "OUT_OF_SCOPE",
          };
        }
      }
      return tool.execute(input, ctx);
    },
  };
}

/**
 * The registry one subagent sees. Readers get the read-only tools; writers also get
 * the scoped write tools. Nobody gets delegate/agent_* (depth 1), batch (it would
 * reach the unfiltered registry), shell, run_check, deletes, MCP or any R2+ tool.
 */
export function buildSubagentRegistry(
  base: ToolRegistry,
  spec: SubagentSpec,
  checks?: { allowed: boolean; log: SubagentCheckRun[] },
): ToolRegistry {
  const writer = spec.scope.write;
  const allowedByScope = spec.scope.tools ? new Set(spec.scope.tools) : undefined;
  const registry = new ToolRegistry();
  for (const tool of base.list()) {
    const name = tool.contract.name;
    if (allowedByScope && !allowedByScope.has(name)) continue;
    if (READER_TOOLS.has(name) && tool.contract.risk === "R0") {
      registry.register(tool);
    } else if (NETWORK_TOOLS.has(name) && spec.scope.network && tool.contract.risk === "R0") {
      registry.register(tool);
    } else if (writer && WRITER_TOOLS.has(name)) {
      registry.register(scopedWriteTool(tool, spec.scope.files));
    } else if (
      name === CHECK_TOOL &&
      checks?.allowed &&
      // Writers get checks by default; anyone else must list run_check explicitly.
      (allowedByScope ? true : writer)
    ) {
      registry.register(subagentCheckTool(tool, checks.log));
    }
  }
  return registry;
}

function resultSchemaText(): string {
  const { $schema: _drop, ...schema } = z.toJSONSchema(subagentReportSchema, {
    io: "input",
    unrepresentable: "any",
  }) as Record<string, unknown>;
  return JSON.stringify(schema, null, 2);
}

/** The system prompt a subagent runs under. */
export function subagentSystemPrompt(
  spec: SubagentSpec,
  cwd: string,
  instructions?: string | undefined,
): string {
  const writer = spec.scope.write;
  const files = spec.scope.files.length > 0 ? spec.scope.files.join(", ") : "(the whole workspace)";
  return [
    `You are a Rylow subagent working for a lead agent. Your role: ${spec.role} (${writer ? "writer" : "reader"}).`,
    `Working directory: ${cwd}`,
    "",
    "Your task:",
    spec.task,
    "",
    writer
      ? `You may create or edit ONLY these files: ${files}. Any edit outside them is rejected with OUT_OF_SCOPE. You cannot run shell commands, delete files, or delegate.`
      : "You are read-only: inspect the code with the tools you have. You cannot edit files, run shell commands, or delegate.",
    `Success criteria: ${spec.successCriteria}`,
    "",
    "Work efficiently and verify what you claim by reading the code. Cite evidence for every finding as path:line (for example src/a.ts:42).",
    'If you cannot finish, say so honestly: use status "partial" or "failed" and explain in the summary.',
    "",
    "When finished, output ONLY a JSON object (no prose, no code fences) matching this JSON Schema:",
    resultSchemaText(),
    ...(instructions ? ["", "Extra instructions for your role:", instructions] : []),
  ].join("\n");
}

function renderTask(spec: SubagentSpec): string {
  const parts = [spec.task];
  if (spec.inputs.files.length > 0)
    parts.push(`Files to start from: ${spec.inputs.files.join(", ")}`);
  if (spec.inputs.context) parts.push(`Context from the lead agent:\n${spec.inputs.context}`);
  parts.push(`Expected output: ${spec.output}. Finish with the JSON result object.`);
  return parts.join("\n\n");
}

/** The last top-level JSON object in `text` that parses, or undefined. */
export function extractLastJsonObject(text: string): unknown {
  const spans: Array<[number, number]> = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"' && depth > 0) inString = true;
    else if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}" && depth > 0) {
      depth--;
      if (depth === 0) spans.push([start, i + 1]);
    }
  }
  for (const [s, e] of spans.reverse()) {
    try {
      const parsed: unknown = JSON.parse(text.slice(s, e));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      // not JSON; try the previous object
    }
  }
  return undefined;
}

function emptyResult(
  node: SubagentNode,
  status: SubagentResult["status"],
  summary: string,
  transcript: string,
  usage: SubagentResult["usage"],
): SubagentResult {
  return {
    id: node.id,
    role: node.spec.role,
    status,
    summary: summary.slice(0, 6000),
    findings: [],
    artifacts: [],
    filesChanged: [],
    checks: [],
    assumptions: [],
    risks: [],
    usage,
    transcript,
  };
}

/** Builds the SubagentResult for a finished child run. */
function toResult(
  node: SubagentNode,
  outcome: RunOutcome,
  usage: SubagentResult["usage"],
  transcript: string,
  checkRuns: SubagentCheckRun[] = [],
): SubagentResult {
  const result = toBaseResult(node, outcome, usage, transcript);
  if (checkRuns.length > 0) {
    // Checks the subagent ran in its own folder are facts the runner saw, not model claims.
    result.checks = checkRuns.map((c) => ({
      command: `run_check ${c.kind} (in the subagent's folder)`,
      status: c.status === "passed" ? "pass" : c.status === "failed" ? "fail" : "error",
      event: `check:${c.callId}`,
    }));
    const line = `Checks in its folder: ${checkRuns.map((c) => `${c.kind} ${c.status}`).join(", ")}.`;
    result.summary = `${result.summary}\n\n${line}`.slice(0, 6000);
  }
  return result;
}

function toBaseResult(
  node: SubagentNode,
  outcome: RunOutcome,
  usage: SubagentResult["usage"],
  transcript: string,
): SubagentResult {
  const text = outcome.finalAnswer ?? "";
  if (outcome.status === "cancelled") {
    return emptyResult(node, "cancelled", "Subagent was cancelled", transcript, usage);
  }
  if (outcome.status === "budget_exceeded") {
    return emptyResult(
      node,
      "budget_exceeded",
      text || "Subagent exceeded its budget",
      transcript,
      usage,
    );
  }
  if (outcome.status === "error" || outcome.status === "policy_denied") {
    return emptyResult(
      node,
      "failed",
      `Subagent run ended with status ${outcome.status}. ${text}`.trim(),
      transcript,
      usage,
    );
  }

  const json = extractLastJsonObject(text);
  if (json === undefined) {
    // No structured answer: keep the raw text so the lead agent still sees what was said.
    const status = outcome.status === "done" ? "failed" : "partial";
    return emptyResult(
      node,
      status,
      `Subagent did not return the required JSON result (run status ${outcome.status}). Raw output: ${text}`,
      transcript,
      usage,
    );
  }
  // Only the fields a subagent is allowed to report are taken from its JSON. Changed
  // files, checks and artifacts come from the orchestrator (worktree diff, merge), never from the model.
  const reported = subagentReportSchema.partial().safeParse(json);
  const result = validateSubagentResult(
    {
      ...(reported.success ? reported.data : {}),
      id: node.id,
      role: node.spec.role,
      usage,
      transcript,
    },
    node.id,
  );
  // The runner owns identity, usage and the transcript path; the model cannot forge them.
  result.id = node.id;
  result.role = node.spec.role;
  result.usage = usage;
  result.transcript = transcript;
  // A run that stopped early (turn limit, loop guard) is never "completed".
  if (outcome.status !== "done" && result.status === "completed") result.status = "partial";
  return result;
}

/**
 * Creates the runner the Orchestrator uses: every subagent is a real runAgent loop
 * with its own child session, a filtered tool registry, the parent's policy, and
 * the same model client. Nothing here returns canned data.
 */
export function createLoopSubagentRunner(deps: LoopSubagentRunnerDeps): SubagentRunnerFn {
  return async (node, ctx) => {
    // Direct delegate() callers may pass a partial spec: apply the schema defaults.
    const spec = subagentSpecSchema.parse(node.spec);
    const writer = spec.scope.write;
    const mainModel = typeof deps.mainModel === "function" ? deps.mainModel() : deps.mainModel;
    const modelRef = spec.model ?? mainModel;
    // /agents shows the model that actually runs, not "default".
    node.spec = { ...node.spec, model: modelRef };
    const modelInfo = deps.modelInfoFor(modelRef);
    if (!modelInfo) {
      throw new Error(
        `MODEL_UNRESOLVED: subagent model '${modelRef}' is not known; use provider/model-id`,
      );
    }
    const policy = deps.getParentPolicy();
    // run_check is offered only where the parent's own policy lets it run without asking.
    const checkDecision = new PolicyEngine().evaluate({
      tool: CHECK_TOOL,
      args: { kind: "test" },
      risk: "R2",
      mode: policy.mode,
      workspace: { root: ctx.cwd, trusted: policy.trusted },
      sandbox: policy.sandbox,
      allowYolo: policy.allowYolo,
      rules: policy.rules,
    });
    const checksAllowed = checkDecision.effect === "allow" && deps.baseRegistry.has(CHECK_TOOL);
    const checkRuns: SubagentCheckRun[] = [];
    const wantsChecks = checksAllowed && (spec.scope.tools?.includes(CHECK_TOOL) ?? writer);
    const mode = subagentMode(policy.mode, writer, wantsChecks);

    const child = await SessionStore.create({
      projectRoot: ctx.cwd,
      projectId: "",
      baseDir: path.join(deps.parentSession.sessionDir, "agents"),
      // The folder is the agent id; the session id stays a valid ses_ id so every event validates.
      dirName: node.id,
      model: modelRef,
      mode,
    });
    const transcript = path
      .relative(path.dirname(deps.parentSession.sessionDir), child.eventsPath)
      .replace(/\\/g, "/");

    try {
      const registry = buildSubagentRegistry(deps.baseRegistry, spec, {
        allowed: checksAllowed,
        log: checkRuns,
      });
      const systemPrompt = deps.buildSystemPrompt
        ? [deps.buildSystemPrompt(spec), node.instructions].filter(Boolean).join("\n\n")
        : subagentSystemPrompt(spec, ctx.cwd, node.instructions);
      const outcome = await runAgent(
        {
          prompt: renderTask(spec),
          projectRoot: ctx.cwd,
          session: child,
          model: modelRef,
          modelInfo,
          effort: spec.effort,
          mode,
          // Parent policy, read once: deny rules, trust, sandbox and the yolo cap all apply.
          rules: policy.rules,
          isTrusted: policy.trusted,
          sandbox: policy.sandbox,
          allowYolo: policy.allowYolo,
          maxTurns: spec.budget.maxTurns ?? ctx.defaultMaxTurns ?? 40,
          maxCostUsd: node.costReservedUsd,
          systemPrompt,
          role: spec.role,
          signal: ctx.signal,
          checks: { verifyOnFinish: false },
          onEvent: (event) => {
            if (event.type === "tool.proposed") {
              node.currentTool = event.data.name;
              ctx.onProgress?.(`${event.data.name}`);
            } else if (event.type === "turn.completed") {
              node.turnsUsed += 1;
            } else if (event.type === "usage.recorded") {
              // Live numbers for /agents, and the orchestrator aborts the run when the
              // token budget is passed (a free model costs $0, so tokens are the real limit).
              ctx.onUsage?.(
                event.data.inputTokens + event.data.outputTokens,
                event.data.costUsd ?? 0,
              );
            }
          },
          // No approval handler: anything the mode would ask about fails closed.
          onApprovalRequest: undefined,
        },
        { modelClient: deps.modelClient, toolRegistry: registry, sessionStore: child },
      );
      await child.fsync();
      const used = child.getState().usage;
      const usage: SubagentResult["usage"] = {
        inputTokens: used.inputTokens,
        outputTokens: used.outputTokens,
        costUsd: used.estimatedCostUsd,
        turns: outcome.turns,
      };
      return toResult(node, outcome, usage, transcript, checkRuns);
    } finally {
      node.currentTool = undefined;
      await child.close().catch(() => {});
    }
  };
}
