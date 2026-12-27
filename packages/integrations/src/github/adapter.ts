import { redactSecrets } from "@rylow/core";
import type { ToolContract } from "@rylow/protocol";
import { withSignal } from "../abort-context.js";
import { contentOnly, withIds, wrapUntrusted } from "../untrusted.js";
import { GhCliBackend } from "./cli-backend.js";
import { GhRestBackend } from "./rest-backend.js";
import {
  type GhChecksInput,
  type GhChecksOutput,
  type GhIssueCommentInput,
  type GhIssueCommentOutput,
  type GhIssueViewInput,
  type GhIssueViewOutput,
  type GhPrCreateInput,
  type GhPrCreateOutput,
  type GhPrViewInput,
  type GhPrViewOutput,
  type GitHubBackend,
  type GitHubOptions,
  ghChecksInputSchema,
  ghChecksOutputSchema,
  ghIssueCommentInputSchema,
  ghIssueCommentOutputSchema,
  ghIssueViewInputSchema,
  ghIssueViewOutputSchema,
  ghPrCreateInputSchema,
  ghPrCreateOutputSchema,
  ghPrViewInputSchema,
  ghPrViewOutputSchema,
} from "./types.js";

/**
 * Resolves the active GitHub backend in priority order:
 * 1. `gh` CLI (if installed and authenticated)
 * 2. REST API with GITHUB_TOKEN
 * 3. null (tools not registered)
 * Normative reference: docs/blueprint/integrations/GITHUB_VERCEL_WEB.md §1.2
 */
export async function resolveGitHubBackend(
  options: GitHubOptions = {},
): Promise<GitHubBackend | null> {
  const cli = new GhCliBackend(options);
  if (await cli.isAvailable()) {
    return cli;
  }

  const rest = new GhRestBackend(options);
  if (await rest.isAvailable()) {
    return rest;
  }

  return null;
}

/**
 * Wraps GitHub response data in an untrusted boundary with secret redaction.
 */
export function wrapGitHubOutput(operation: string, data: unknown): string {
  const serialized = JSON.stringify(data, null, 2);
  const redacted = redactSecrets(serialized);
  return wrapUntrusted(`github:${operation}`, redacted);
}

export interface GitHubToolsMap {
  gh_pr_view: {
    contract: ToolContract<GhPrViewInput, GhPrViewOutput>;
    execute: (input: GhPrViewInput, signal?: AbortSignal) => Promise<GhPrViewOutput>;
    project: (data: { content: string }) => unknown;
  };
  gh_issue_view: {
    contract: ToolContract<GhIssueViewInput, GhIssueViewOutput>;
    execute: (input: GhIssueViewInput, signal?: AbortSignal) => Promise<GhIssueViewOutput>;
    project: (data: { content: string }) => unknown;
  };
  gh_checks: {
    contract: ToolContract<GhChecksInput, GhChecksOutput>;
    execute: (input: GhChecksInput, signal?: AbortSignal) => Promise<GhChecksOutput>;
    project: (data: { content: string }) => unknown;
  };
  gh_pr_create: {
    contract: ToolContract<GhPrCreateInput, GhPrCreateOutput>;
    execute: (input: GhPrCreateInput, signal?: AbortSignal) => Promise<GhPrCreateOutput>;
    project: (data: { content: string }) => unknown;
  };
  gh_issue_comment: {
    contract: ToolContract<GhIssueCommentInput, GhIssueCommentOutput>;
    execute: (input: GhIssueCommentInput, signal?: AbortSignal) => Promise<GhIssueCommentOutput>;
    project: (data: { content: string }) => unknown;
  };
}

/**
 * Creates the 5 canonical GitHub tool registrations:
 * - gh_pr_view (R2)
 * - gh_issue_view (R2)
 * - gh_checks (R0)
 * - gh_pr_create (R3)
 * - gh_issue_comment (R3)
 */
export function createGitHubTools(backend: GitHubBackend): GitHubToolsMap {
  return {
    gh_pr_view: {
      contract: {
        name: "gh_pr_view",
        description:
          "View details of a GitHub pull request including title, body, status, and branches.",
        risk: "R2",
        concurrencySafe: true,
        inputSchema: ghPrViewInputSchema,
        outputSchema: ghPrViewOutputSchema,
      },
      project: contentOnly,
      execute: async (input: GhPrViewInput, signal?: AbortSignal): Promise<GhPrViewOutput> => {
        const raw = await withSignal(signal, () => backend.viewPr(input));
        const content = wrapGitHubOutput("pr_view", raw);
        return {
          ...raw,
          content,
        };
      },
    },

    gh_issue_view: {
      contract: {
        name: "gh_issue_view",
        description:
          "View details of a GitHub issue including title, body, author, labels, and state.",
        risk: "R2",
        concurrencySafe: true,
        inputSchema: ghIssueViewInputSchema,
        outputSchema: ghIssueViewOutputSchema,
      },
      project: contentOnly,
      execute: async (
        input: GhIssueViewInput,
        signal?: AbortSignal,
      ): Promise<GhIssueViewOutput> => {
        const raw = await withSignal(signal, () => backend.viewIssue(input));
        const content = wrapGitHubOutput("issue_view", raw);
        return {
          ...raw,
          content,
        };
      },
    },

    gh_checks: {
      contract: {
        name: "gh_checks",
        description:
          "Check the status of continuous integration (CI) check runs for a ref or pull request.",
        risk: "R0",
        concurrencySafe: true,
        inputSchema: ghChecksInputSchema,
        outputSchema: ghChecksOutputSchema,
      },
      project: contentOnly,
      execute: async (input: GhChecksInput, signal?: AbortSignal): Promise<GhChecksOutput> => {
        const raw = await withSignal(signal, () => backend.getChecks(input));
        const content = wrapGitHubOutput("checks", raw);
        return {
          ...raw,
          content,
        };
      },
    },

    gh_pr_create: {
      contract: {
        name: "gh_pr_create",
        description:
          "Create a new GitHub pull request. Outward-facing operation requiring explicit approval.",
        risk: "R3",
        concurrencySafe: false,
        inputSchema: ghPrCreateInputSchema,
        outputSchema: ghPrCreateOutputSchema,
      },
      project: withIds,
      execute: async (input: GhPrCreateInput, signal?: AbortSignal): Promise<GhPrCreateOutput> => {
        const raw = await withSignal(signal, () => backend.createPr(input));
        const content = wrapGitHubOutput("pr_create", raw);
        return {
          ...raw,
          content,
        };
      },
    },

    gh_issue_comment: {
      contract: {
        name: "gh_issue_comment",
        description:
          "Add a comment to an issue or pull request. Outward-facing operation requiring explicit approval.",
        risk: "R3",
        concurrencySafe: false,
        inputSchema: ghIssueCommentInputSchema,
        outputSchema: ghIssueCommentOutputSchema,
      },
      project: withIds,
      execute: async (
        input: GhIssueCommentInput,
        signal?: AbortSignal,
      ): Promise<GhIssueCommentOutput> => {
        const raw = await withSignal(signal, () => backend.createComment(input));
        const content = wrapGitHubOutput("issue_comment", raw);
        return {
          ...raw,
          content,
        };
      },
    },
  };
}
