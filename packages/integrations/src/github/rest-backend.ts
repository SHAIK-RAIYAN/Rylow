import { execFile } from "node:child_process";
import process from "node:process";
import { promisify } from "node:util";
import { rylowUserAgent } from "@rylow/protocol";
import { signalWithTimeout } from "../abort-context.js";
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

const REPO_RE = /^[\w.-]+\/[\w.-]+$/;

const execFileAsync = promisify(execFile);

/** skipped and neutral runs do not fail a build. */
export function isPassing(conclusion: string | null): boolean {
  return conclusion === "success" || conclusion === "skipped" || conclusion === "neutral";
}

async function repoFromGitRemote(): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", ["remote", "get-url", "origin"], {
      timeout: 5000,
      windowsHide: true,
    });
    const m = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\s*$/.exec(String(stdout).trim());
    return m ? `${m[1]}/${m[2]}` : undefined;
  } catch {
    return undefined;
  }
}

export class GhRestBackend implements GitHubBackend {
  readonly name = "rest" as const;
  private readonly token: string | undefined;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly env: NodeJS.ProcessEnv;

  constructor(options: GitHubOptions = {}) {
    const env = options.env ?? process.env;
    this.env = env;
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

  /** owner/repo from the input, GITHUB_REPOSITORY, or the origin remote of the current folder. */
  private async resolveRepo(repo?: string): Promise<string> {
    const found = repo ?? this.env.GITHUB_REPOSITORY ?? (await repoFromGitRemote());
    if (!found) {
      throw new Error(
        "MISSING_REPO: Repository must be specified as 'owner/repo' (no GitHub origin remote found)",
      );
    }
    if (!REPO_RE.test(found)) {
      throw new Error(`INVALID_REPO: '${found}' is not in 'owner/repo' form`);
    }
    return found;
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
      signal: signalWithTimeout(30_000),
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
    const repo = await this.resolveRepo(input.repo);
    const data = await this.request<GitHubRawPrView & { merged?: boolean }>(
      `/repos/${repo}/pulls/${input.number}`,
    );

    return {
      number: data.number,
      title: data.title ?? "",
      body: data.body ?? "",
      // Same words as the gh backend: OPEN, CLOSED, MERGED.
      state: data.merged ? "MERGED" : (data.state ?? "open").toUpperCase(),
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
    const repo = await this.resolveRepo(input.repo);
    const data = await this.request<GitHubRawIssueView>(`/repos/${repo}/issues/${input.number}`);

    const labels = Array.isArray(data.labels)
      ? data.labels.map((l) => (typeof l === "string" ? l : (l.name ?? "")))
      : [];

    return {
      number: data.number,
      title: data.title ?? "",
      body: data.body ?? "",
      state: (data.state ?? "open").toUpperCase(),
      author:
        typeof data.author === "string"
          ? data.author
          : (data.author?.login ?? data.user?.login ?? "unknown"),
      labels,
      url: data.html_url ?? "",
    };
  }

  async getChecks(input: GhChecksInput): Promise<Omit<GhChecksOutput, "content">> {
    const repo = await this.resolveRepo(input.repo);
    // Follow pages so a failing check on page 2 is not missed.
    const runs: GitHubRawCheckRun[] = [];
    let total = 0;
    for (let page = 1; page <= 10; page++) {
      const data = await this.request<{ total_count?: number; check_runs?: GitHubRawCheckRun[] }>(
        `/repos/${repo}/commits/${encodeURIComponent(input.ref)}/check-runs?per_page=100&page=${page}`,
      );
      const batch = Array.isArray(data.check_runs) ? data.check_runs : [];
      runs.push(...batch);
      total = data.total_count ?? runs.length;
      if (batch.length < 100 || runs.length >= total) break;
    }
    const incomplete = runs.length < total;
    const checks: GhCheckItem[] = runs.map((r) => ({
      name: r.name ?? "unknown",
      status: r.status ?? "completed",
      conclusion: r.conclusion ?? null,
      url: r.html_url,
    }));

    const allPassed =
      !incomplete && checks.length > 0 && checks.every((c) => isPassing(c.conclusion));

    return {
      checks,
      total: Math.max(total, checks.length),
      allPassed,
    };
  }

  async createPr(input: GhPrCreateInput): Promise<Omit<GhPrCreateOutput, "content">> {
    const repo = await this.resolveRepo(input.repo);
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
    const repo = await this.resolveRepo(input.repo);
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
