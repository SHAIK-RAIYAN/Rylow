import { describe, expect, it, vi } from "vitest";
import {
  createGitHubTools,
  GhCliBackend,
  GhRestBackend,
  resolveGitHubBackend,
  wrapGitHubOutput,
} from "../src/github/index.js";

describe("GitHub Backend Resolution", () => {
  it("returns null when gh CLI is unavailable and no GITHUB_TOKEN is present", async () => {
    const mockExec = vi.fn().mockRejectedValue(new Error("Command not found"));
    const backend = await resolveGitHubBackend({
      execFn: mockExec,
      token: "",
      env: {},
    });
    expect(backend).toBeNull();
  });

  it("selects GhCliBackend when gh auth status succeeds", async () => {
    const mockExec = vi.fn().mockImplementation(async (_file: string, args: string[]) => {
      if (args[0] === "--version") return { stdout: "gh version 2.40.0", stderr: "", exitCode: 0 };
      if (args[0] === "auth" && args[1] === "status") {
        return { stdout: "Logged in to github.com account testuser", stderr: "", exitCode: 0 };
      }
      return { stdout: "", stderr: "", exitCode: 0 };
    });

    const backend = await resolveGitHubBackend({
      execFn: mockExec,
      token: "some-token", // Should prefer CLI over token
      env: {},
    });

    expect(backend).not.toBeNull();
    expect(backend?.name).toBe("gh-cli");
  });

  it("falls back to GhRestBackend when gh CLI is not available but GITHUB_TOKEN is set", async () => {
    const mockExec = vi.fn().mockRejectedValue(new Error("gh: command not found"));
    const backend = await resolveGitHubBackend({
      execFn: mockExec,
      token: "ghp_mockSecretToken12345",
      env: {},
    });

    expect(backend).not.toBeNull();
    expect(backend?.name).toBe("rest");
  });
});

describe("GhCliBackend (CLI Adapter)", () => {
  it("executes gh pr view and parses JSON response", async () => {
    const mockExec = vi.fn().mockResolvedValue({
      stdout: JSON.stringify({
        number: 42,
        title: "feat(core): add feature",
        body: "Detailed description of PR",
        state: "OPEN",
        author: { login: "octocat" },
        headRefName: "feature-branch",
        baseRefName: "main",
        url: "https://github.com/owner/repo/pull/42",
      }),
      stderr: "",
      exitCode: 0,
    });

    const backend = new GhCliBackend({ execFn: mockExec });
    const pr = await backend.viewPr({ repo: "owner/repo", number: 42 });

    expect(pr.number).toBe(42);
    expect(pr.title).toBe("feat(core): add feature");
    expect(pr.author).toBe("octocat");
    expect(pr.headRef).toBe("feature-branch");
    expect(pr.baseRef).toBe("main");
  });

  it("executes gh issue view and parses JSON response with labels", async () => {
    const mockExec = vi.fn().mockResolvedValue({
      stdout: JSON.stringify({
        number: 101,
        title: "bug: unexpected timeout",
        body: "Steps to reproduce...",
        state: "OPEN",
        author: { login: "developer" },
        labels: [{ name: "bug" }, { name: "p1" }],
        url: "https://github.com/owner/repo/issues/101",
      }),
      stderr: "",
      exitCode: 0,
    });

    const backend = new GhCliBackend({ execFn: mockExec });
    const issue = await backend.viewIssue({ repo: "owner/repo", number: 101 });

    expect(issue.number).toBe(101);
    expect(issue.labels).toEqual(["bug", "p1"]);
    expect(issue.author).toBe("developer");
  });

  it("executes gh checks and parses structured check items", async () => {
    const mockExec = vi.fn().mockResolvedValue({
      stdout: JSON.stringify([
        {
          name: "build-and-test",
          state: "SUCCESS",
          bucket: "pass",
          event: "pull_request",
          workflow: "CI",
          link: "https://github.com/owner/repo/actions/runs/123",
        },
        {
          name: "lint",
          state: "SUCCESS",
          bucket: "pass",
          event: "pull_request",
          workflow: "CI",
          link: "https://github.com/owner/repo/actions/runs/124",
        },
      ]),
      stderr: "",
      exitCode: 0,
    });

    const backend = new GhCliBackend({ execFn: mockExec });
    const checks = await backend.getChecks({ repo: "owner/repo", ref: "main" });

    expect(checks.total).toBe(2);
    expect(checks.allPassed).toBe(true);
    expect(checks.checks[0]?.name).toBe("build-and-test");
    expect(checks.checks[0]?.conclusion).toBe("success");
  });

  it("executes gh pr create and gh issue comment", async () => {
    const mockExec = vi.fn().mockImplementation(async (_file: string, args: string[]) => {
      if (args[0] === "pr" && args[1] === "create") {
        return {
          stdout: "https://github.com/owner/repo/pull/77\n",
          stderr: "",
          exitCode: 0,
        };
      }
      if (args[0] === "issue" && args[1] === "comment") {
        return {
          stdout: "https://github.com/owner/repo/issues/77#issuecomment-999\n",
          stderr: "",
          exitCode: 0,
        };
      }
      return { stdout: "", stderr: "", exitCode: 0 };
    });

    const backend = new GhCliBackend({ execFn: mockExec });

    const pr = await backend.createPr({
      repo: "owner/repo",
      title: "New feature",
      body: "Description",
      head: "feat",
      base: "main",
    });
    expect(pr.number).toBe(77);
    expect(pr.url).toBe("https://github.com/owner/repo/pull/77");

    const comment = await backend.createComment({
      repo: "owner/repo",
      number: 77,
      body: "LGTM!",
    });
    expect(comment.id).toBe(999);
    expect(comment.url).toContain("issuecomment-999");
  });
});

describe("GhRestBackend (REST Adapter)", () => {
  it("fetches PR and issue details via REST", async () => {
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/pulls/42")) {
        return new Response(
          JSON.stringify({
            number: 42,
            title: "REST PR",
            body: "PR body via REST",
            state: "open",
            user: { login: "restuser" },
            head: { ref: "rest-head" },
            base: { ref: "main" },
            html_url: "https://github.com/owner/repo/pull/42",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/issues/55")) {
        return new Response(
          JSON.stringify({
            number: 55,
            title: "REST Issue",
            body: "Issue body via REST",
            state: "open",
            user: { login: "restuser" },
            labels: [{ name: "triage" }],
            html_url: "https://github.com/owner/repo/issues/55",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not found", { status: 404 });
    });

    const backend = new GhRestBackend({
      token: "dummy-token",
      fetchFn: mockFetch,
    });

    const pr = await backend.viewPr({ repo: "owner/repo", number: 42 });
    expect(pr.number).toBe(42);
    expect(pr.title).toBe("REST PR");
    expect(pr.author).toBe("restuser");

    const issue = await backend.viewIssue({ repo: "owner/repo", number: 55 });
    expect(issue.number).toBe(55);
    expect(issue.labels).toEqual(["triage"]);
  });

  it("handles GitHub rate limit 403 with x-ratelimit-reset", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
        status: 403,
        headers: {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "1732279200",
        },
      }),
    );

    const backend = new GhRestBackend({
      token: "dummy-token",
      fetchFn: mockFetch,
    });

    await expect(backend.viewPr({ repo: "owner/repo", number: 1 })).rejects.toThrow(
      "GITHUB_RATE_LIMITED",
    );
  });
});

describe("GitHub Tool Contracts & Output Wrapping", () => {
  it("wraps outputs in <untrusted> boundary and redacts secrets", () => {
    const secretPr = {
      title: "Fix bug",
      body: "My secret token is sk-ant-api03-abcdef123456789012345678901234567890",
    };

    const wrapped = wrapGitHubOutput("pr_view", secretPr);
    expect(wrapped).toContain('<untrusted source="github:pr_view">');
    expect(wrapped).not.toContain("sk-ant-api03");
    expect(wrapped).toContain("[REDACTED:ANTHROPIC_KEY]");
  });

  it("creates tool map with normative risk classifications", () => {
    const dummyBackend = new GhCliBackend({
      execFn: vi.fn(),
    });

    const tools = createGitHubTools(dummyBackend);

    expect(tools.gh_pr_view.contract.risk).toBe("R2");
    expect(tools.gh_pr_view.contract.concurrencySafe).toBe(true);

    expect(tools.gh_issue_view.contract.risk).toBe("R2");
    expect(tools.gh_issue_view.contract.concurrencySafe).toBe(true);

    expect(tools.gh_checks.contract.risk).toBe("R0");
    expect(tools.gh_checks.contract.concurrencySafe).toBe(true);

    expect(tools.gh_pr_create.contract.risk).toBe("R3");
    expect(tools.gh_pr_create.contract.concurrencySafe).toBe(false);

    expect(tools.gh_issue_comment.contract.risk).toBe("R3");
    expect(tools.gh_issue_comment.contract.concurrencySafe).toBe(false);
  });
});
