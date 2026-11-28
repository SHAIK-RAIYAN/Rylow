import * as path from "node:path";
import {
  executeSkillLoad,
  ProjectMemoryManager,
  RepoMapIndex,
  skillLoadContract,
  ToolRegistry,
} from "@rylow/core";
import type { Settings } from "@rylow/protocol";
import {
  applyPatchContract,
  batchContract,
  buildShellContract,
  deletePathContract,
  editFileContract,
  executeApplyPatch,
  executeBatch,
  executeDeletePath,
  executeEditFile,
  executeGitDiff,
  executeGitLog,
  executeGitStatus,
  executeGitWorktree,
  executeGlob,
  executeGrep,
  executeListDir,
  executeMemoryWrite,
  executeMovePath,
  executeReadFile,
  executeReadMany,
  executeRecall,
  executeRepoMap,
  executeRunCheck,
  executeShell,
  executeTodoWrite,
  executeWriteFile,
  gitDiffContract,
  gitLogContract,
  gitStatusContract,
  gitWorktreeContract,
  globContract,
  grepContract,
  listDirContract,
  memoryWriteContract,
  movePathContract,
  readFileContract,
  readManyContract,
  recallContract,
  repoMapContract,
  runCheckContract,
  todoWriteContract,
  writeFileContract,
} from "@rylow/tools";

export interface DefaultToolRegistryOptions {
  settings?: Settings | undefined;
  workspaceRoot?: string | undefined;
}

/**
 * Creates a standard ToolRegistry populated with Rylow's canonical built-in tools.
 */
export function createDefaultToolRegistry(_options: DefaultToolRegistryOptions = {}): ToolRegistry {
  const registry = new ToolRegistry();

  registry.register({
    contract: readFileContract,
    execute: (input, ctx) => executeReadFile(input, ctx.projectRoot),
  });

  registry.register({
    contract: readManyContract,
    execute: (input, ctx) => executeReadMany(input, ctx.projectRoot),
  });

  registry.register({
    contract: listDirContract,
    execute: (input, ctx) => executeListDir(input, ctx.projectRoot),
  });

  registry.register({
    contract: globContract,
    execute: (input, ctx) => executeGlob(input, ctx.projectRoot),
  });

  registry.register({
    contract: grepContract,
    execute: (input, ctx) => executeGrep(input, ctx.projectRoot),
  });

  registry.register({
    contract: writeFileContract,
    execute: (input, ctx) => executeWriteFile(input, ctx.projectRoot),
  });

  registry.register({
    contract: editFileContract,
    execute: (input, ctx) => executeEditFile(input, ctx.projectRoot),
  });

  registry.register({
    contract: applyPatchContract,
    execute: (input, ctx) => executeApplyPatch(input, ctx.projectRoot),
  });

  registry.register({
    contract: movePathContract,
    execute: (input, ctx) => executeMovePath(input, ctx.projectRoot),
  });

  registry.register({
    contract: deletePathContract,
    execute: (input, ctx) => executeDeletePath(input, ctx.projectRoot),
  });

  registry.register({
    contract: buildShellContract(),
    execute: (input, ctx) =>
      executeShell(input, ctx.projectRoot, { signal: ctx.signal, onOutput: ctx.onOutput }),
  });

  registry.register({
    contract: gitStatusContract,
    execute: (input, ctx) => executeGitStatus(input, ctx.projectRoot),
  });

  registry.register({
    contract: gitDiffContract,
    execute: (input, ctx) => executeGitDiff(input, ctx.projectRoot),
  });

  registry.register({
    contract: gitLogContract,
    execute: (input, ctx) => executeGitLog(input, ctx.projectRoot),
  });

  registry.register({
    contract: gitWorktreeContract,
    execute: (input, ctx) => executeGitWorktree(input, ctx.projectRoot),
  });

  registry.register({
    contract: skillLoadContract,
    execute: (input, ctx) =>
      executeSkillLoad(input, {
        workspaceRoot: ctx.projectRoot,
      }),
  });

  registry.register({
    contract: todoWriteContract,
    execute: (input) => executeTodoWrite(input),
  });

  registry.register({
    contract: memoryWriteContract,
    execute: (input, ctx) =>
      executeMemoryWrite(input, {
        proposeFact: async (inp) => {
          const res = await ProjectMemoryManager.proposeFact(ctx.projectRoot, {
            kind: inp.kind,
            text: inp.text,
            rationale: inp.rationale,
            anchors: inp.sources.map((s) => ({ path: s })),
            source: { session: ctx.session.sessionId, by: "model" },
            supersedes: inp.supersedes,
          });
          return {
            id: res.fact.id,
            status: res.fact.status as "proposed" | "accepted",
            message: res.reason,
          };
        },
      }),
  });

  registry.register({
    contract: batchContract,
    execute: (input, ctx) =>
      executeBatch(input, {
        executeTool: async (name, toolInput) => {
          const tool = registry.get(name);
          if (!tool) {
            return { ok: false, error: `Tool '${name}' not found` };
          }
          return tool.execute(toolInput, ctx);
        },
        getToolRisk: (name) => {
          const tool = registry.get(name);
          if (!tool) return undefined;
          return {
            risk: tool.contract.risk,
            concurrencySafe: tool.contract.concurrencySafe ?? false,
          };
        },
      }),
  });

  registry.register({
    contract: recallContract,
    execute: (input, ctx) => {
      const recallCtx = ctx.sessionIndex
        ? {
            searchRecall: (opts: {
              query: string;
              kinds?: string[] | undefined;
              limit?: number | undefined;
              around?: string | undefined;
            }) => {
              const res = ctx.sessionIndex?.searchRecall({
                ...opts,
                sessionId: ctx.session.sessionId,
                resolveBody: (id) => {
                  const ev = ctx.session.getEvents().find((e) => e.id === id);
                  return ev ? JSON.stringify(ev.data) : undefined;
                },
              });
              return res ?? { hits: [] };
            },
          }
        : undefined;
      return executeRecall(input, recallCtx);
    },
  });

  registry.register({
    contract: runCheckContract,
    execute: (input, ctx) =>
      executeRunCheck(input, ctx.projectRoot, {
        signal: ctx.signal,
      }),
  });

  const repoMapIndex = new RepoMapIndex();

  registry.register({
    contract: repoMapContract,
    execute: (input, ctx) =>
      executeRepoMap(input, ctx.projectRoot, {
        buildRepoMap: async (opts) => {
          const relPath = path.relative(ctx.projectRoot, opts.targetPath);
          return repoMapIndex.buildRepoMap(ctx.projectRoot, {
            path: relPath === "" ? "." : relPath,
            query: opts.query,
            maxTokens: opts.maxTokens,
          });
        },
      }),
  });

  return registry;
}
