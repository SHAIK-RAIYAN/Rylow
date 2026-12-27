import { ToolRegistry } from "@rylow/core";
import {
  editFileContract,
  executeEditFile,
  executeListDir,
  executeReadFile,
  executeShell,
  executeWriteFile,
  listDirContract,
  readFileContract,
  shellContract,
  writeFileContract,
} from "@rylow/tools";

/** The real file and shell tools, as the CLI registers them (the CLI passes its full registry). */
export function createTestRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register({
    contract: readFileContract,
    execute: (input, ctx) => executeReadFile(input, ctx.projectRoot, {}),
  });
  registry.register({
    contract: listDirContract,
    execute: (input, ctx) => executeListDir(input, ctx.projectRoot),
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
    contract: shellContract,
    execute: (input, ctx) => executeShell(input, ctx.projectRoot, { signal: ctx.signal }),
  });
  return registry;
}
