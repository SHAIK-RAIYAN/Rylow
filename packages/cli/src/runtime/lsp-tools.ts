import * as fs from "node:fs";
import * as path from "node:path";
import type { RegisteredTool, ToolRegistry } from "@rylow/core";
import { LspManager, type LspServerConfig } from "@rylow/integrations";
import type { Settings } from "@rylow/protocol";
import { wrapIntegrationTool } from "./integration-tool.js";
import { isOnPath } from "./vcs-tools.js";

export interface LspToolsOptions {
  registry: ToolRegistry;
  settings: Settings;
  workspaceRoot: string;
  /** Environment whose PATH is searched for the language servers (default process.env). */
  env?: NodeJS.ProcessEnv | undefined;
  /** Test seam: scripted language-server transport instead of spawning a process. */
  spawnClientFn?:
    | ((
        serverName: string,
        config: LspServerConfig,
        workspaceRoot: string,
      ) => Promise<import("@rylow/integrations").LspClient | null>)
    | undefined;
}

const MAX_EDIT_FILES = 5;
const MAX_EDIT_DIAGNOSTICS = 10;

/** Files an edit tool call changed (absolute), from its result data. */
function changedFiles(toolName: string, data: unknown, projectRoot: string): string[] {
  if (typeof data !== "object" || data === null) return [];
  const d = data as Record<string, unknown>;
  const rels: string[] = [];
  if (toolName === "apply_patch" && Array.isArray(d.files)) {
    for (const f of d.files as Array<{ path?: unknown; op?: unknown }>) {
      if (typeof f.path === "string" && f.op !== "delete") rels.push(f.path);
    }
  } else if (typeof d.path === "string") {
    rels.push(d.path);
  }
  return rels.map((r) => path.resolve(projectRoot, r));
}

/**
 * Registers the read-only lsp_* tools and hooks the file-edit tools so errors
 * from a running language server are appended to their results. Language
 * servers start lazily (first lsp_* call or first edit of a matching file),
 * never at launch. Returns the manager (for disposal), or undefined when off.
 */
export function registerLspTools(opts: LspToolsOptions): LspManager | undefined {
  const { registry, settings } = opts;
  if (settings.lsp.enabled === false) return undefined;

  const manager = new LspManager({
    workspaceRoot: opts.workspaceRoot,
    settings: settings.lsp,
    ...(opts.spawnClientFn ? { spawnClientFn: opts.spawnClientFn } : {}),
  });
  // No language server installed: the lsp_* tools could only fail, and their schemas would be
  // sent with every request for nothing. They appear once one is on PATH.
  const env = opts.env ?? process.env;
  const available = (command: string) =>
    path.isAbsolute(command) ? fs.existsSync(command) : isOnPath(command, env);
  if (!opts.spawnClientFn && !manager.hasAvailableServer(available)) return undefined;

  const tools = manager.createTools();
  for (const t of [
    tools.lsp_diagnostics,
    tools.lsp_definition,
    tools.lsp_references,
    tools.lsp_symbols,
    tools.lsp_workspace_symbols,
  ]) {
    registry.register(
      wrapIntegrationTool({
        contract: t.contract as never,
        execute: (input: never, signal?: AbortSignal) =>
          t.execute(input as never, signal) as Promise<unknown>,
      }),
    );
  }

  if (settings.lsp.diagnosticsAfterEdit !== false) {
    for (const name of ["edit_file", "write_file", "apply_patch"]) {
      const original = registry.get(name);
      if (!original) continue;
      const wrapped: RegisteredTool = {
        contract: original.contract,
        execute: async (input, ctx) => {
          const res = await original.execute(input, ctx);
          if (!res.ok || typeof res.data !== "object" || res.data === null) return res;
          const files = changedFiles(name, res.data, ctx.projectRoot)
            .filter((f) => manager.hasServerFor(f))
            .slice(0, MAX_EDIT_FILES);
          if (files.length === 0) return res;
          try {
            const report = await manager.formatDiagnosticsAfterEdit(files, undefined, {
              errorsOnly: true,
              maxTotal: MAX_EDIT_DIAGNOSTICS,
              signal: ctx.signal,
            });
            if (report) return { ...res, data: { ...(res.data as object), diagnostics: report } };
          } catch {
            // Diagnostics are a courtesy; never fail an edit because of them.
          }
          return res;
        },
      };
      registry.register(wrapped);
    }
  }

  return manager;
}
