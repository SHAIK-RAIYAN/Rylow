import process from "node:process";
import { rylowUserAgent } from "@rylow/protocol";
import type {
  GhCheckItem,
  GhChecksInput,
  GhChecksOutput,
  GhIssueCommentInput,
  GhIssueCommentOutput,
  GhIssueViewInput,
  GhIssueViewOutput,
  GhPrCreateInput,
  GhPrCreateOutput,
  GhPrViewInput,
  GhPrViewOutput,
  GitHubBackend,
  GitHubOptions,
  GitHubRawCheckRun,
  GitHubRawIssueView,
  GitHubRawPrView,
} from "./types.js";

export class GhRestBackend implements GitHubBackend {
  readonly name = "rest" as const;
  private readonly token: string | undefined;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: GitHubOptions = {}) {
    const env = options.env ?? process.env;
    this.token = options.token || env.GITHUB_TOKEN || env.GH_TOKEN;
    this.baseUrl = (options.baseUrl || env.GITHUB_API_URL || "https://api.github.com").replace(
      /\/$/,
      "",
    );
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async isAvailable(): Promise<boolean> {
    return Boolean(this.token && this.token.trim().length > 0);
  }

  private resolveRepo(repo?: string): string {
    if (repo) return repo;
    const envRepo = process.env.GITHUB_REPOSITORY;
    if (envRepo) return envRepo;
    throw new Error(
      "MISSING_REPO: Repository must be specified as 'owner/repo' when using GitHub REST fallback",
    );
  }

  private async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    if (!this.token) {
      throw new Error("AUTH_REQUIRED: GITHUB_TOKEN is required for GitHub REST API calls");
    }

    const url = `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
    const headers = new Headers(options.headers);
    headers.set("Authorization", `Bearer ${this.token}`);
    headers.set("Accept", "application/vnd.github+json");
    headers.set("X-GitHub-Api-Version", "2022-11-28");
    headers.set("User-Agent", rylowUserAgent());

    const res = await this.fetchFn(url, {
      ...options,
      headers,
    });

    if (res.status === 403 || res.status === 429) {
      const reset = res.headers.get("x-ratelimit-reset");
      const remaining = res.headers.get("x-ratelimit-remaining");
      if (remaining === "0" && reset) {
        const resetDate = new Date(Number.parseInt(reset, 10) * 1000).toISOString();
        throw new Error(`GITHUB_RATE_LIMITED: Rate limit exceeded. Resets at ${resetDate}`);
      }
    }

    if (!res.ok) {
      const errorText = await res.text();
      throw new Error(`GitHub API error ${res.status}: ${errorText}`);
    }

    return (await res.json()) as T;
  }

  async viewPr(input: GhPrViewInput): Promise<Omit<GhPrViewOutput, "content">> {
    const repo = this.resolveRepo(input.repo);
    const data = await this.request<GitHubRawPrView>(`/repos/${repo}/pulls/${input.number}`);

    return {
      number: data.number,
      title: data.title ?? "",
      body: data.body ?? "",
      state: data.state ?? "open",
      author:
        typeof data.author === "string"
          ? data.author
          : (data.author?.login ?? data.user?.login ?? "unknown"),
      headRef: data.head?.ref ?? "",
      baseRef: data.base?.ref ?? "",
      url: data.html_url ?? "",
    };
  }

  async viewIssue(input: GhIssueViewInput): Promise<Omit<GhIssueViewOutput, "content">> {
    const repo = this.resolveRepo(input.repo);
    const data = await this.request<GitHubRawIssueView>(`/repos/${repo}/issues/${input.number}`);

    const labels = Array.isArray(data.labels)
      ? data.labels.map((l) => (typeof l === "string" ? l : (l.name ?? "")))
      : [];

    return {
      number: data.number,
      title: data.title ?? "",
      body: data.body ?? "",
      state: data.state ?? "open",
      author:
        typeof data.author === "string"
          ? data.author
          : (data.author?.login ?? data.user?.login ?? "unknown"),
      labels,
      url: data.html_url ?? "",
    };
  }

  async getChecks(input: GhChecksInput): Promise<Omit<GhChecksOutput, "content">> {
    const repo = this.resolveRepo(input.repo);
    const data = await this.request<{ check_runs?: GitHubRawCheckRun[] }>(
      `/repos/${repo}/commits/${input.ref}/check-runs`,
    );

    const runs = Array.isArray(data.check_runs) ? data.check_runs : [];
    const checks: GhCheckItem[] = runs.map((r) => ({
      name: r.name ?? "unknown",
      status: r.status ?? "completed",
      conclusion: r.conclusion ?? null,
      url: r.html_url,
    }));

    const allPassed = checks.length > 0 && checks.every((c) => c.conclusion === "success");

    return {
      checks,
      total: checks.length,
      allPassed,
    };
  }

  async createPr(input: GhPrCreateInput): Promise<Omit<GhPrCreateOutput, "content">> {
    const repo = this.resolveRepo(input.repo);
    const body = {
      title: input.title,
      body: input.body,
      head: input.head,
      base: input.base,
      draft: input.draft ?? false,
    };

    const data = await this.request<{ number: number; html_url: string; title: string }>(
      `/repos/${repo}/pulls`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );

    return {
      number: data.number,
      url: data.html_url,
      title: data.title,
    };
  }

  async createComment(input: GhIssueCommentInput): Promise<Omit<GhIssueCommentOutput, "content">> {
    const repo = this.resolveRepo(input.repo);
    const body = { body: input.body };

    const data = await this.request<{ id: number; html_url: string }>(
      `/repos/${repo}/issues/${input.number}/comments`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );

    return {
      id: data.id,
      url: data.html_url,
    };
  }
}
