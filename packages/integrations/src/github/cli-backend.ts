import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { currentSignal } from "../abort-context.js";
import { isPassing } from "./rest-backend.js";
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
  GitHubRawCheckItem,
  GitHubRawCheckRun,
  GitHubRawIssueView,
  GitHubRawPrView,
} from "./types.js";

const execFileAsync = promisify(execFile);

export class GhCliBackend implements GitHubBackend {
  readonly name = "gh-cli" as const;
  private readonly ghPath: string;
  private readonly execFn: (
    file: string,
    args: string[],
  ) => Promise<{ stdout: string; stderr: string; exitCode: number }>;

  constructor(options: GitHubOptions = {}) {
    this.ghPath = options.ghPath ?? "gh";
    this.execFn =
      options.execFn ??
      (async (file: string, args: string[]) => {
        try {
          const res = await execFileAsync(file, args, {
            signal: currentSignal(),
            encoding: "utf8",
            timeout: 120_000,
            maxBuffer: 64 * 1024 * 1024,
            windowsHide: true,
          });
          return { stdout: res.stdout, stderr: res.stderr, exitCode: 0 };
        } catch (err: unknown) {
          const e = err as { stdout?: string; stderr?: string; code?: number; message?: string };
          return {
            stdout: e.stdout ?? "",
            stderr: e.stderr ?? e.message ?? String(err),
            exitCode: typeof e.code === "number" ? e.code : 1,
          };
        }
      });
  }

  async isAvailable(): Promise<boolean> {
    try {
      const versionRes = await this.execFn(this.ghPath, ["--version"]);
      if (versionRes.exitCode !== 0) return false;
      const authRes = await this.execFn(this.ghPath, ["auth", "status"]);
      return authRes.exitCode === 0;
    } catch {
      return false;
    }
  }

  async viewPr(input: GhPrViewInput): Promise<Omit<GhPrViewOutput, "content">> {
    const args = [
      "pr",
      "view",
      String(input.number),
      "--json",
      "number,title,body,state,author,headRefName,baseRefName,url",
    ];
    if (input.repo) {
      args.push("--repo", input.repo);
    }

    const res = await this.execFn(this.ghPath, args);
    if (res.exitCode !== 0) {
      throw new Error(`gh pr view failed: ${res.stderr || res.stdout}`);
    }

    const data = JSON.parse(res.stdout) as GitHubRawPrView;
    return {
      number: data.number,
      title: data.title ?? "",
      body: data.body ?? "",
      state: data.state ?? "OPEN",
      author:
        typeof data.author === "string"
          ? data.author
          : (data.author?.login ?? data.user?.login ?? "unknown"),
      headRef: data.headRefName ?? "",
      baseRef: data.baseRefName ?? "",
      url: data.url ?? "",
    };
  }

  async viewIssue(input: GhIssueViewInput): Promise<Omit<GhIssueViewOutput, "content">> {
    const args = [
      "issue",
      "view",
      String(input.number),
      "--json",
      "number,title,body,state,author,labels,url",
    ];
    if (input.repo) {
      args.push("--repo", input.repo);
    }

    const res = await this.execFn(this.ghPath, args);
    if (res.exitCode !== 0) {
      throw new Error(`gh issue view failed: ${res.stderr || res.stdout}`);
    }

    const data = JSON.parse(res.stdout) as GitHubRawIssueView;
    const labels = Array.isArray(data.labels)
      ? data.labels.map((l) => (typeof l === "string" ? l : (l.name ?? "")))
      : [];

    return {
      number: data.number,
      title: data.title ?? "",
      body: data.body ?? "",
      state: data.state ?? "OPEN",
      author:
        typeof data.author === "string"
          ? data.author
          : (data.author?.login ?? data.user?.login ?? "unknown"),
      labels,
      url: data.url ?? "",
    };
  }

  async getChecks(input: GhChecksInput): Promise<Omit<GhChecksOutput, "content">> {
    const args = ["pr", "checks", input.ref, "--json", "name,state,bucket,event,workflow,link"];
    if (input.repo) {
      args.push("--repo", input.repo);
    }

    // A commit SHA is not a pull request: go straight to the check-runs API.
    const isSha = /^[0-9a-f]{7,40}$/i.test(input.ref);
    const res = isSha
      ? { exitCode: 1, stdout: "", stderr: "" }
      : await this.execFn(this.ghPath, args);
    if (res.exitCode === 0) {
      try {
        const raw = JSON.parse(res.stdout);
        if (Array.isArray(raw)) {
          const checks: GhCheckItem[] = (raw as GitHubRawCheckItem[]).map((c) => ({
            name: c.name ?? c.workflow ?? "unknown",
            status: c.state ?? c.bucket ?? "completed",
            conclusion:
              c.bucket === "pass" || c.state === "SUCCESS"
                ? "success"
                : c.bucket === "skipping" || c.state === "SKIPPED"
                  ? "skipped"
                  : c.bucket === "fail" || c.state === "FAILURE"
                    ? "failure"
                    : null,
            url: c.link,
          }));
          const allPassed = checks.length > 0 && checks.every((c) => isPassing(c.conclusion));
          return {
            checks,
            total: checks.length,
            allPassed,
          };
        }
      } catch {
        // Fall back to api check
      }
    }

    // Fallback: try gh api repos/:owner/:repo/commits/:ref/check-runs
    {
      // gh fills {owner}/{repo} from the current folder when no repo is given.
      const apiArgs = [
        "api",
        `repos/${input.repo ?? "{owner}/{repo}"}/commits/${encodeURIComponent(input.ref)}/check-runs?per_page=100`,
      ];
      const apiRes = await this.execFn(this.ghPath, apiArgs);
      if (apiRes.exitCode === 0) {
        const raw = JSON.parse(apiRes.stdout) as { check_runs?: GitHubRawCheckRun[] };
        const runs = Array.isArray(raw.check_runs) ? raw.check_runs : [];
        const checks: GhCheckItem[] = runs.map((r) => ({
          name: r.name ?? "unknown",
          status: r.status ?? "completed",
          conclusion: r.conclusion ?? null,
          url: r.html_url,
        }));
        const allPassed = checks.length > 0 && checks.every((c) => isPassing(c.conclusion));
        return {
          checks,
          total: checks.length,
          allPassed,
        };
      }
    }

    throw new Error(`gh checks failed: ${res.stderr || res.stdout}`);
  }

  async createPr(input: GhPrCreateInput): Promise<Omit<GhPrCreateOutput, "content">> {
    const args = [
      "pr",
      "create",
      "--title",
      input.title,
      "--body",
      input.body,
      "--head",
      input.head,
      "--base",
      input.base,
    ];
    if (input.draft) {
      args.push("--draft");
    }
    if (input.repo) {
      args.push("--repo", input.repo);
    }

    const res = await this.execFn(this.ghPath, args);
    if (res.exitCode !== 0) {
      throw new Error(`gh pr create failed: ${res.stderr || res.stdout}`);
    }

    const outUrl = res.stdout.trim();
    const match = outUrl.match(/\/pull\/(\d+)/);
    const number = match?.[1] ? Number.parseInt(match[1], 10) : 0;

    return {
      number,
      url: outUrl,
      title: input.title,
    };
  }

  async createComment(input: GhIssueCommentInput): Promise<Omit<GhIssueCommentOutput, "content">> {
    const args = ["issue", "comment", String(input.number), "--body", input.body];
    if (input.repo) {
      args.push("--repo", input.repo);
    }

    const res = await this.execFn(this.ghPath, args);
    if (res.exitCode !== 0) {
      throw new Error(`gh issue comment failed: ${res.stderr || res.stdout}`);
    }

    const outUrl = res.stdout.trim();
    const match = outUrl.match(/\/issues\/\d+#issuecomment-(\d+)/);
    const id = match?.[1] ? Number.parseInt(match[1], 10) : Date.now();

    return {
      id,
      url: outUrl,
    };
  }
}
