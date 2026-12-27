import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ModelClient } from "@rylow/ai";
import { runAgent, SessionStore, type ToolRegistry } from "@rylow/core";
import type { RylowEvent } from "@rylow/protocol";
import {
  createRecordingModelClient,
  createReplayModelClient,
  createScriptedModelClient,
  loadTrace,
  type ScriptedScenario,
} from "@rylow/testkit";
import { isPaidModelRef } from "../guard.js";
import { appendMetrics, type RunMetrics, type SuiteSummary, summarizeRuns } from "./metrics.js";
import { type BenchSuiteId, type BenchTask, tasksOf } from "./tasks.js";

/** What the caller supplies: the real tool set and (for live runs) a real model client. */
export interface SweEnv {
  /** A fresh registry of the real built-in tools (read_file, edit_file, shell, ...). */
  createRegistry: () => ToolRegistry;
  /** Builds the client for a live model such as `ollama/qwen3-coder`. */
  createModelClient?: ((modelRef: string) => ModelClient | Promise<ModelClient>) | undefined;
}

export type SweMode = "replay" | "oracle" | "live";

/** `mock/replay` (default): golden traces. `mock/oracle`: scripted solution. Anything else: live. */
export function modeOfModel(modelRef: string | undefined): SweMode {
  const ref = (modelRef ?? "").trim().toLowerCase();
  if (ref === "" || ref === "mock/replay" || ref === "mock/scripted") return "replay";
  if (ref === "mock/oracle") return "oracle";
  return "live";
}

export interface SweOptions {
  model?: string | undefined;
  /** Only these task ids. */
  only?: string[] | undefined;
  /** Where golden traces live (`<dir>/<suite>/<task>.trace.jsonl`). */
  tracesDir?: string | undefined;
  /** Record each run's stream here (oracle or live). */
  recordDir?: string | undefined;
  /** Write one JSON line per run to `<dir>/bench-<suite>.jsonl`. */
  metricsDir?: string | undefined;
  /** Repeat each task (live models are stochastic). Default 1. */
  runs?: number | undefined;
  maxTurns?: number | undefined;
  /** Per-task wall limit. Default 30 s for replay/oracle, 5 min for live. */
  timeoutMs?: number | undefined;
  /** Replay: also require identical tool output text. */
  strictReplay?: boolean | undefined;
  /** Stop a task once its reported cost passes this. */
  maxCostUsd?: number | undefined;
  /** Success rate the suite needs to pass. Default 1 for replay/oracle, 0 for live. */
  minSuccess?: number | undefined;
}

export interface SweSuiteResult {
  suite: BenchSuiteId;
  model: string;
  mode: SweMode;
  passed: boolean;
  timestamp: string;
  metrics: SuiteSummary;
  tasks: RunMetrics[];
  metricsFile?: string | undefined;
}

/** Default traces folder: next to the bench package, else `packages/bench/traces` of the cwd. */
export function defaultTracesDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../../traces"),
    path.resolve(process.cwd(), "packages/bench/traces"),
  ];
  return candidates.find((c) => fs.existsSync(c)) ?? (candidates[0] as string);
}

export function traceFileFor(dir: string, task: BenchTask): string {
  return path.join(dir, task.suite, `${task.id}.trace.jsonl`);
}

/** The oracle as a scripted scenario with fixed, plausible usage numbers. */
export function oracleScenario(task: BenchTask): ScriptedScenario {
  return {
    id: `oracle-${task.id}`,
    seed: 7,
    turns: task.oracle.map((step, i) => ({
      respond: {
        ...(step.text ? { text: step.text } : {}),
        ...(step.calls
          ? { toolCalls: step.calls.map((c) => ({ name: c.name, args: c.args })) }
          : {}),
        usage: { input: 700 + i * 180, output: step.text ? 24 : 48 },
      },
    })),
  };
}

function materialize(task: BenchTask): string {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), `rylow-bench-${task.id}-`)),
  );
  for (const [rel, content] of Object.entries(task.files)) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, "utf-8");
  }
  return root;
}

function runCommand(command: string, cwd: string): Promise<{ ok: boolean; output: string }> {
  const [bin, ...args] = command.split(/\s+/);
  const exe = bin === "node" ? process.execPath : (bin as string);
  return new Promise((resolve) => {
    execFile(exe, args, { cwd, timeout: 20_000, windowsHide: true }, (err, stdout, stderr) => {
      const output = `${stdout}${stderr}`.trim().split(/\r?\n/).slice(0, 3).join(" | ");
      resolve({ ok: !err, output });
    });
  });
}

/** Judges the final repo. */
async function verify(task: BenchTask, root: string): Promise<{ ok: boolean; output: string }> {
  if (task.verify.kind === "command") return runCommand(task.verify.command, root);
  const read = (rel: string) => {
    try {
      return fs.readFileSync(path.join(root, rel), "utf-8");
    } catch {
      return undefined;
    }
  };
  const wrong: string[] = [];
  for (const [rel, expected] of Object.entries(task.verify.expected)) {
    if (read(rel) !== expected) wrong.push(rel);
  }
  for (const [rel, original] of Object.entries(task.files)) {
    if (!(rel in task.verify.expected) && read(rel) !== original)
      wrong.push(`${rel} (should be untouched)`);
  }
  return {
    ok: wrong.length === 0,
    output: wrong.length ? `wrong content: ${wrong.join(", ")}` : "",
  };
}

/** Counts what the loop reports, from its event stream. */
class Collector {
  inputTokens = 0;
  outputTokens = 0;
  cacheReadTokens = 0;
  cost = 0;
  costUnknown = false;
  requests = 0;
  toolCalls = 0;
  toolErrors = 0;
  loopTrips = 0;

  onEvent = (e: RylowEvent) => {
    switch (e.type) {
      case "usage.recorded": {
        this.requests++;
        this.inputTokens += e.data.inputTokens;
        this.outputTokens += e.data.outputTokens;
        this.cacheReadTokens += e.data.cachedInputTokens ?? 0;
        if (e.data.costUsd === undefined || e.data.costSource === "unknown")
          this.costUnknown = true;
        else this.cost += e.data.costUsd;
        break;
      }
      case "tool.proposed":
        this.toolCalls++;
        break;
      case "tool.failed":
        this.toolErrors++;
        break;
      case "tool.completed":
        if (!e.data.ok) this.toolErrors++;
        break;
      case "user.message":
        if (e.data.origin === "loop" && /Repeated identical action/.test(e.data.text)) {
          this.loopTrips++;
        }
        break;
      default:
    }
  };
}

async function clientFor(
  task: BenchTask,
  mode: SweMode,
  model: string,
  root: string,
  env: SweEnv,
  options: SweOptions,
  tracesDir: string,
): Promise<{ client: ModelClient; drift?: () => string[] }> {
  if (mode === "replay") {
    const file = traceFileFor(tracesDir, task);
    if (!fs.existsSync(file)) {
      throw new Error(
        `No golden trace for ${task.suite}/${task.id} at ${file}. Record one with --record.`,
      );
    }
    const replay = createReplayModelClient(loadTrace(file), {
      root,
      strict: options.strictReplay === true,
    });
    return { client: replay, drift: () => replay.drift() };
  }
  let inner: ModelClient;
  if (mode === "oracle") {
    inner = createScriptedModelClient(oracleScenario(task));
  } else {
    if (!env.createModelClient)
      throw new Error("This environment cannot create a live model client.");
    inner = await env.createModelClient(model);
  }
  if (!options.recordDir) return { client: inner };
  return {
    client: createRecordingModelClient(inner, {
      path: traceFileFor(options.recordDir, task),
      roots: [root],
      model,
      note: `${task.suite}/${task.id}, ${mode}`,
    }),
  };
}

/** Runs one task through the real agent loop and real tools, then verifies the repo. */
export async function runBenchTask(
  task: BenchTask,
  env: SweEnv,
  options: SweOptions = {},
): Promise<RunMetrics> {
  const model = options.model?.trim() || "mock/replay";
  const mode = modeOfModel(model);
  const tracesDir = options.tracesDir ?? defaultTracesDir();
  const root = materialize(task);
  const sessionBase = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-bench-sessions-"));
  const collector = new Collector();
  let approvals = 0;
  const base: Omit<RunMetrics, "success" | "status" | "turns" | "wallMs" | "detail"> = {
    suite: task.suite,
    task: task.id,
    model,
    mode,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    costUsd: null,
    toolCalls: 0,
    toolErrors: 0,
    approvalPrompts: 0,
    loopTrips: 0,
    timestamp: new Date().toISOString(),
  };
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? (mode === "live" ? 300_000 : 30_000),
  );
  let session: SessionStore | undefined;
  try {
    const { client, drift } = await clientFor(task, mode, model, root, env, options, tracesDir);
    session = await SessionStore.create({ projectRoot: root, baseDir: sessionBase, model });
    const outcome = await runAgent(
      {
        prompt: task.prompt,
        projectRoot: root,
        session,
        model,
        // Edits are auto-approved; running the check asks, and the bench says yes to that
        // but to nothing riskier (network, deletes, secrets).
        mode: "auto-edit",
        maxTurns: options.maxTurns ?? 12,
        maxCostUsd: options.maxCostUsd ?? null,
        signal: controller.signal,
        checks: { verifyOnFinish: false },
        greetingFastPath: false,
        onEvent: collector.onEvent,
        onApprovalRequest: async (prompt) => {
          approvals++;
          const ok = prompt.risk === "R0" || prompt.risk === "R1" || prompt.risk === "R2";
          return ok
            ? { decision: "approve_once" }
            : { decision: "deny", reason: "Not allowed in bench." };
        },
      },
      { modelClient: client, toolRegistry: env.createRegistry() },
    );
    const verdict = await verify(task, root);
    const drifts = drift?.() ?? [];
    const free = !isPaidModelRef(model);
    const detail =
      drifts[0] ?? (verdict.ok ? undefined : verdict.output || `run ended: ${outcome.status}`);
    return {
      ...base,
      success: verdict.ok && drifts.length === 0,
      status: outcome.status,
      turns: outcome.turns,
      wallMs: Math.round(performance.now() - started),
      inputTokens: collector.inputTokens,
      outputTokens: collector.outputTokens,
      cacheReadTokens: collector.cacheReadTokens,
      costUsd: free ? 0 : collector.costUnknown ? null : collector.cost,
      toolCalls: collector.toolCalls,
      toolErrors: collector.toolErrors,
      approvalPrompts: approvals,
      loopTrips: collector.loopTrips + (outcome.status === "blocked_loop" ? 1 : 0),
      detail,
    };
  } catch (err) {
    return {
      ...base,
      success: false,
      status: "error",
      turns: 0,
      wallMs: Math.round(performance.now() - started),
      approvalPrompts: approvals,
      detail: (err as Error).message,
    };
  } finally {
    clearTimeout(timer);
    await session?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(sessionBase, { recursive: true, force: true });
  }
}

/** Runs every task of a suite (sequentially: they share the process and the clock). */
export async function runSweSuite(
  suite: BenchSuiteId,
  env: SweEnv,
  options: SweOptions = {},
): Promise<SweSuiteResult> {
  const model = options.model?.trim() || "mock/replay";
  const mode = modeOfModel(model);
  const tasks = tasksOf(suite).filter((t) => !options.only || options.only.includes(t.id));
  if (tasks.length === 0) throw new Error(`No tasks match for suite '${suite}'.`);
  const runs: RunMetrics[] = [];
  for (const task of tasks) {
    for (let i = 0; i < (options.runs ?? 1); i++) {
      runs.push(await runBenchTask(task, env, options));
    }
  }
  const metrics = summarizeRuns(runs);
  const need = options.minSuccess ?? (mode === "live" ? 0 : 1);
  const metricsFile = options.metricsDir
    ? appendMetrics(options.metricsDir, suite, runs)
    : undefined;
  return {
    suite,
    model,
    mode,
    passed: metrics.successRate >= need,
    timestamp: new Date().toISOString(),
    metrics,
    tasks: runs,
    metricsFile,
  };
}
