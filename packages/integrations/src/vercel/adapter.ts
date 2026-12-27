import { redactSecrets } from "@rylow/core";
import type { ToolContract } from "@rylow/protocol";
import { withSignal } from "../abort-context.js";
import { contentOnly, withIds, wrapUntrusted } from "../untrusted.js";
import { VercelCliBackend } from "./cli-backend.js";
import { VercelRestBackend } from "./rest-backend.js";
import {
  type VercelBackend,
  type VercelDeployInput,
  type VercelDeploymentsInput,
  type VercelDeploymentsOutput,
  type VercelDeployOutput,
  type VercelOptions,
  type VercelProjectsInput,
  type VercelProjectsOutput,
  vercelDeployInputSchema,
  vercelDeploymentsInputSchema,
  vercelDeploymentsOutputSchema,
  vercelDeployOutputSchema,
  vercelProjectsInputSchema,
  vercelProjectsOutputSchema,
} from "./types.js";

/**
 * Resolves the active Vercel backend in priority order:
 * 1. `vercel` CLI (if installed)
 * 2. REST API with VERCEL_TOKEN
 * 3. null (tools not registered)
 * Normative reference: docs/blueprint/integrations/GITHUB_VERCEL_WEB.md §2
 */
export async function resolveVercelBackend(
  options: VercelOptions = {},
): Promise<VercelBackend | null> {
  const cli = new VercelCliBackend(options);
  if (await cli.isAvailable()) {
    return cli;
  }

  const rest = new VercelRestBackend(options);
  if (await rest.isAvailable()) {
    return rest;
  }

  return null;
}

/**
 * Wraps Vercel output in an untrusted boundary with secret redaction.
 */
export function wrapVercelOutput(operation: string, data: unknown): string {
  const serialized = JSON.stringify(data, null, 2);
  const redacted = redactSecrets(serialized);
  return wrapUntrusted(`vercel:${operation}`, redacted);
}

export interface VercelToolsMap {
  vercel_projects: {
    contract: ToolContract<VercelProjectsInput, VercelProjectsOutput>;
    execute: (input: VercelProjectsInput, signal?: AbortSignal) => Promise<VercelProjectsOutput>;
    project: (data: { content: string }) => unknown;
  };
  vercel_deployments: {
    contract: ToolContract<VercelDeploymentsInput, VercelDeploymentsOutput>;
    execute: (
      input: VercelDeploymentsInput,
      signal?: AbortSignal,
    ) => Promise<VercelDeploymentsOutput>;
    project: (data: { content: string }) => unknown;
  };
  vercel_deploy: {
    contract: ToolContract<VercelDeployInput, VercelDeployOutput>;
    execute: (input: VercelDeployInput, signal?: AbortSignal) => Promise<VercelDeployOutput>;
    project: (data: { content: string }) => unknown;
  };
}

/**
 * Creates canonical Vercel tool registrations:
 * - vercel_projects (R2, concurrencySafe: true)
 * - vercel_deployments (R2, concurrencySafe: true)
 * - vercel_deploy (R3, concurrencySafe: false — outward-facing deploy)
 */
export function createVercelTools(backend: VercelBackend): VercelToolsMap {
  return {
    vercel_projects: {
      contract: {
        name: "vercel_projects",
        description: "List projects in the authenticated Vercel account or team.",
        risk: "R2",
        concurrencySafe: true,
        inputSchema: vercelProjectsInputSchema,
        outputSchema: vercelProjectsOutputSchema,
      },
      project: contentOnly,
      execute: async (
        input: VercelProjectsInput,
        signal?: AbortSignal,
      ): Promise<VercelProjectsOutput> => {
        const raw = await withSignal(signal, () => backend.listProjects(input));
        const content = wrapVercelOutput("projects", raw);
        return {
          ...raw,
          content,
        };
      },
    },

    vercel_deployments: {
      contract: {
        name: "vercel_deployments",
        description: "List recent deployments for a project or the account.",
        risk: "R2",
        concurrencySafe: true,
        inputSchema: vercelDeploymentsInputSchema,
        outputSchema: vercelDeploymentsOutputSchema,
      },
      project: contentOnly,
      execute: async (
        input: VercelDeploymentsInput,
        signal?: AbortSignal,
      ): Promise<VercelDeploymentsOutput> => {
        const raw = await withSignal(signal, () => backend.listDeployments(input));
        const content = wrapVercelOutput("deployments", raw);
        return {
          ...raw,
          content,
        };
      },
    },

    vercel_deploy: {
      contract: {
        name: "vercel_deploy",
        description:
          "Deploy project to Vercel (preview or production). Outward-facing operation requiring explicit approval.",
        risk: "R3",
        concurrencySafe: false,
        inputSchema: vercelDeployInputSchema,
        outputSchema: vercelDeployOutputSchema,
      },
      project: withIds,
      execute: async (
        input: VercelDeployInput,
        signal?: AbortSignal,
      ): Promise<VercelDeployOutput> => {
        const raw = await withSignal(signal, () => backend.deploy(input));
        const content = wrapVercelOutput("deploy", raw);
        return {
          ...raw,
          content,
        };
      },
    },
  };
}
