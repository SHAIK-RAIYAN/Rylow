import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { SubagentSpec } from "@rylow/protocol";
import YAML from "yaml";
import { z } from "zod";

/** Read-only tools a subagent may use (all R0). Anything not listed is never offered. */
export const READER_TOOLS: ReadonlySet<string> = new Set([
  "read_file",
  "read_many",
  "list_dir",
  "glob",
  "grep",
  "repo_map",
  "semantic_search",
  "git_status",
  "git_diff",
  "git_log",
  "recall",
  "read_artifact",
  "todo_write",
  "skill_load",
  "lsp_diagnostics",
  "lsp_symbols",
  "lsp_definition",
  "lsp_references",
  "lsp_workspace_symbols",
]);

/** Tools that need network; offered only when the spec's scope.network is true. */
export const NETWORK_TOOLS: ReadonlySet<string> = new Set(["web_search", "web_fetch"]);

/** Write tools a scoped writer may use (R1). Each is wrapped with a scope check. */
export const WRITER_TOOLS: ReadonlySet<string> = new Set([
  "write_file",
  "edit_file",
  "apply_patch",
  "move_path",
]);

/** The check runner, offered to subagents only when the parent's policy lets it run unasked. */
export const CHECK_TOOL = "run_check";

const KNOWN_TOOLS = new Set<string>([
  ...READER_TOOLS,
  ...NETWORK_TOOLS,
  ...WRITER_TOOLS,
  CHECK_TOOL,
]);

export type AgentSource = "builtin" | "user" | "project";

/** One named agent: tool scoping, default budget and optional extra instructions. */
export interface AgentDefinition {
  name: string;
  description: string;
  /** Tools this agent is limited to (narrows the role's tool sets; undefined = the role's usual set). */
  tools?: string[] | undefined;
  /** Built-in only: the agent edits files (inside its scope.files, in a worktree). */
  write?: boolean | undefined;
  model?: string | undefined;
  effort?: SubagentSpec["effort"] | undefined;
  budget?:
    | {
        maxTokens?: number | undefined;
        maxCostUsd?: number | undefined;
        maxTurns?: number | undefined;
        timeoutSec?: number | undefined;
      }
    | undefined;
  /** Extra instructions appended to the subagent's system prompt (the Markdown body). */
  prompt?: string | undefined;
  source: AgentSource;
  file?: string | undefined;
}

const READ_REVIEW = [
  "read_file",
  "read_many",
  "list_dir",
  "glob",
  "grep",
  "git_status",
  "git_diff",
  "git_log",
  "recall",
  "read_artifact",
  "lsp_diagnostics",
  "lsp_symbols",
  "lsp_definition",
  "lsp_references",
];

export const BUILTIN_AGENTS: readonly AgentDefinition[] = [
  {
    name: "explore",
    description: "Read-only research: find and explain code. Cheap model is fine.",
    budget: { maxTurns: 25, maxTokens: 400_000, timeoutSec: 600 },
    prompt: "Be quick and concrete. Report only what you verified in the code.",
    source: "builtin",
  },
  {
    name: "review",
    description: "Read-only code review of changes: reads files and git diffs.",
    tools: READ_REVIEW,
    budget: { maxTurns: 25, maxTokens: 400_000, timeoutSec: 600 },
    prompt: "Review for bugs, missing tests and risky changes. Cite path:line for each finding.",
    source: "builtin",
  },
  {
    name: "test",
    description: "Runs the project's checks (tests, lint, typecheck) and reports failures.",
    tools: [...READ_REVIEW, CHECK_TOOL],
    budget: { maxTurns: 20, maxTokens: 400_000, timeoutSec: 900 },
    prompt:
      "Run the relevant checks with run_check, read the failures, and report what fails and why. Do not edit files.",
    source: "builtin",
  },
  {
    name: "write",
    description: "Edits the files listed in scope.files, in its own worktree, and runs checks.",
    write: true,
    budget: { maxTurns: 40, maxTokens: 800_000, timeoutSec: 900 },
    prompt:
      "When your edits are done, run the project checks with run_check (if you have it) and fix what you broke before finishing.",
    source: "builtin",
  },
];

const frontmatterSchema = z
  .object({
    name: z
      .string()
      .regex(/^[a-z][a-z0-9-]{0,31}$/, "must be lowercase letters, digits and dashes (max 32)")
      .optional(),
    description: z.string().min(1).max(200),
    tools: z.array(z.string()).optional(),
    model: z.string().min(1).optional(),
    effort: z.enum(["minimal", "low", "medium", "high", "max"]).optional(),
    maxTurns: z.number().int().min(1).max(200).optional(),
    budget: z
      .object({
        maxTokens: z.number().int().positive().optional(),
        maxCostUsd: z.number().positive().optional(),
        timeoutSec: z.number().int().positive().max(7200).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type ParsedAgentFile = { def: AgentDefinition } | { error: string };

/**
 * Parses one `.rylow/agents/<name>.md` file: YAML frontmatter (name, description, tools,
 * model, effort, maxTurns, budget) and a Markdown body used as extra instructions.
 * A definition can only narrow tools; it cannot grant write access.
 */
export function parseAgentDefinition(
  text: string,
  file: string,
  source: AgentSource,
): ParsedAgentFile {
  const label = path.basename(file);
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(text.trimStart());
  if (!m) return { error: `${label}: needs a YAML header between --- lines at the top.` };
  let raw: unknown;
  try {
    raw = YAML.parse(m[1] ?? "");
  } catch (err) {
    return { error: `${label}: the YAML header is not valid (${(err as Error).message}).` };
  }
  const parsed = frontmatterSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.join(".") || "header";
    return { error: `${label}: ${where}: ${issue?.message ?? "invalid"}.` };
  }
  const fm = parsed.data;
  const name = fm.name ?? path.basename(file, path.extname(file)).toLowerCase();
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(name)) {
    return { error: `${label}: the name '${name}' must be lowercase letters, digits and dashes.` };
  }
  if (fm.tools) {
    const unknown = fm.tools.filter((t) => !KNOWN_TOOLS.has(t));
    if (unknown.length > 0) {
      return {
        error: `${label}: tools: unknown tool ${unknown.map((t) => `'${t}'`).join(", ")}. Allowed: ${[
          ...KNOWN_TOOLS,
        ].join(", ")}.`,
      };
    }
  }
  const body = (m[2] ?? "").trim();
  if (body.length > 4000) return { error: `${label}: the instructions are over 4000 characters.` };
  const budget = {
    ...fm.budget,
    ...(fm.maxTurns !== undefined ? { maxTurns: fm.maxTurns } : {}),
  };
  return {
    def: {
      name,
      description: fm.description,
      tools: fm.tools,
      model: fm.model,
      effort: fm.effort,
      budget: Object.keys(budget).length > 0 ? budget : undefined,
      prompt: body || undefined,
      source,
      file,
    },
  };
}

/** Built-in agents plus user (~/.rylow/agents) and project (.rylow/agents) definitions; later ones win. */
export class AgentRegistry {
  private readonly defs = new Map<string, AgentDefinition>();

  constructor(builtins: readonly AgentDefinition[] = BUILTIN_AGENTS) {
    for (const d of builtins) this.defs.set(d.name, d);
  }

  /** Loads every `*.md` in the folders, in order. Returns one message per file that was skipped. */
  async load(dirs: ReadonlyArray<{ dir: string; source: AgentSource }>): Promise<string[]> {
    const errors: string[] = [];
    for (const { dir, source } of dirs) {
      let names: string[];
      try {
        names = (await fs.readdir(dir)).filter((n) => n.toLowerCase().endsWith(".md")).sort();
      } catch {
        continue; // no such folder
      }
      for (const n of names) {
        const file = path.join(dir, n);
        let text: string;
        try {
          text = await fs.readFile(file, "utf8");
        } catch (err) {
          errors.push(`${n}: could not be read (${(err as Error).message}).`);
          continue;
        }
        const res = parseAgentDefinition(text, file, source);
        if ("error" in res) errors.push(res.error);
        else this.defs.set(res.def.name, res.def);
      }
    }
    return errors;
  }

  get(name: string): AgentDefinition | undefined {
    return this.defs.get(name);
  }

  list(): AgentDefinition[] {
    return [...this.defs.values()];
  }

  names(): string[] {
    return [...this.defs.keys()];
  }
}

/** Applies a definition to a spec: explicit fields in the spec win over the definition's defaults. */
export function applyAgentDefinition(spec: SubagentSpec, def: AgentDefinition): SubagentSpec {
  const scope = { ...spec.scope };
  if (def.tools && !scope.tools) scope.tools = def.tools;
  if (def.write) {
    scope.write = true;
    scope.worktree = true;
  }
  return {
    ...spec,
    role: spec.role || def.name,
    scope,
    model: spec.model ?? def.model,
    effort: spec.effort ?? def.effort,
    budget: { ...def.budget, ...spec.budget },
  };
}
