import { ToolRegistry } from "@rylow/core";
import {
  applyPatchContract,
  batchContract,
  deletePathContract,
  editFileContract,
  executeApplyPatch,
  executeBatch,
  executeDeletePath,
  executeEditFile,
  executeGitDiff,
  executeGitLog,
  executeGitStatus,
  executeGlob,
  executeGrep,
  executeListDir,
  executeMovePath,
  executeReadFile,
  executeReadMany,
  executeShell,
  executeTodoWrite,
  executeWriteFile,
  gitDiffContract,
  gitLogContract,
  gitStatusContract,
  globContract,
  grepContract,
  listDirContract,
  movePathContract,
  readFileContract,
  readManyContract,
  shellContract,
  todoWriteContract,
  writeFileContract,
} from "@rylow/tools";

/**
 * Creates a standard ToolRegistry populated with Rylow's canonical built-in tools.
 */
export function createDefaultToolRegistry(): ToolRegistry {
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
    contract: shellContract,
    execute: (input, ctx) => executeShell(input, ctx.projectRoot, { signal: ctx.signal }),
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
    contract: todoWriteContract,
    execute: (input) => executeTodoWrite(input),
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

  return registry;
}
