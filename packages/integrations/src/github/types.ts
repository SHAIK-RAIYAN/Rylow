import { z } from "zod";

export const ghPrViewInputSchema = z.object({
  repo: z
    .string()
    .optional()
    .describe("GitHub repository in 'owner/repo' format (defaults to current repository)"),
  number: z.number().int().positive().describe("Pull request number"),
});
export type GhPrViewInput = z.infer<typeof ghPrViewInputSchema>;

export const ghPrViewOutputSchema = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string(),
  state: z.string(),
  author: z.string(),
  headRef: z.string(),
  baseRef: z.string(),
  url: z.string(),
  content: z.string(),
});
export type GhPrViewOutput = z.infer<typeof ghPrViewOutputSchema>;

export const ghIssueViewInputSchema = z.object({
  repo: z
    .string()
    .optional()
    .describe("GitHub repository in 'owner/repo' format (defaults to current repository)"),
  number: z.number().int().positive().describe("Issue number"),
});
export type GhIssueViewInput = z.infer<typeof ghIssueViewInputSchema>;

export const ghIssueViewOutputSchema = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string(),
  state: z.string(),
  author: z.string(),
  labels: z.array(z.string()),
  url: z.string(),
  content: z.string(),
});
export type GhIssueViewOutput = z.infer<typeof ghIssueViewOutputSchema>;

export const ghChecksInputSchema = z.object({
  repo: z
    .string()
    .optional()
    .describe("GitHub repository in 'owner/repo' format (defaults to current repository)"),
  ref: z.string().describe("Git commit SHA, branch name, or PR reference"),
});
export type GhChecksInput = z.infer<typeof ghChecksInputSchema>;

export const ghCheckItemSchema = z.object({
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  url: z.string().optional(),
});
export type GhCheckItem = z.infer<typeof ghCheckItemSchema>;

export const ghChecksOutputSchema = z.object({
  checks: z.array(ghCheckItemSchema),
  total: z.number(),
  allPassed: z.boolean(),
  content: z.string(),
});
export type GhChecksOutput = z.infer<typeof ghChecksOutputSchema>;

export const ghPrCreateInputSchema = z.object({
  repo: z
    .string()
    .optional()
    .describe("GitHub repository in 'owner/repo' format (defaults to current repository)"),
  title: z.string().min(1, "Title cannot be empty"),
  body: z.string().describe("Pull request description and context"),
  head: z.string().describe("Branch name containing the proposed changes"),
  base: z.string().describe("Target branch to merge into (e.g., main)"),
  draft: z.boolean().optional().default(false),
});
export type GhPrCreateInput = z.infer<typeof ghPrCreateInputSchema>;

export const ghPrCreateOutputSchema = z.object({
  number: z.number(),
  url: z.string(),
  title: z.string(),
  content: z.string(),
});
export type GhPrCreateOutput = z.infer<typeof ghPrCreateOutputSchema>;

export const ghIssueCommentInputSchema = z.object({
  repo: z
    .string()
    .optional()
    .describe("GitHub repository in 'owner/repo' format (defaults to current repository)"),
  number: z.number().int().positive().describe("Issue or Pull Request number"),
  body: z.string().min(1, "Comment body cannot be empty"),
});
export type GhIssueCommentInput = z.infer<typeof ghIssueCommentInputSchema>;

export const ghIssueCommentOutputSchema = z.object({
  id: z.number(),
  url: z.string(),
  content: z.string(),
});
export type GhIssueCommentOutput = z.infer<typeof ghIssueCommentOutputSchema>;

export interface GitHubRawCheckRun {
  name?: string;
  status?: string;
  conclusion?: string | null;
  html_url?: string;
}

export interface GitHubRawPrView {
  number: number;
  title?: string;
  body?: string;
  state?: string;
  author?: { login?: string } | string;
  user?: { login?: string };
  headRefName?: string;
  baseRefName?: string;
  head?: { ref?: string };
  base?: { ref?: string };
  url?: string;
  html_url?: string;
}

export interface GitHubRawIssueView {
  number: number;
  title?: string;
  body?: string;
  state?: string;
  author?: { login?: string } | string;
  user?: { login?: string };
  labels?: Array<{ name?: string } | string>;
  url?: string;
  html_url?: string;
}

export interface GitHubRawCheckItem {
  name?: string;
  workflow?: string;
  state?: string;
  bucket?: string;
  event?: string;
  link?: string;
}

export interface GitHubBackend {
  readonly name: "gh-cli" | "rest";
  isAvailable(): Promise<boolean>;
  viewPr(input: GhPrViewInput): Promise<Omit<GhPrViewOutput, "content">>;
  viewIssue(input: GhIssueViewInput): Promise<Omit<GhIssueViewOutput, "content">>;
  getChecks(input: GhChecksInput): Promise<Omit<GhChecksOutput, "content">>;
  createPr(input: GhPrCreateInput): Promise<Omit<GhPrCreateOutput, "content">>;
  createComment(input: GhIssueCommentInput): Promise<Omit<GhIssueCommentOutput, "content">>;
}

export interface GitHubOptions {
  token?: string | undefined;
  baseUrl?: string | undefined;
  ghPath?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  fetchFn?: typeof fetch | undefined;
  execFn?: (
    file: string,
    args: string[],
  ) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
}
