import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { createGitHubTools } from "../src/github/adapter.js";
import { GhCliBackend } from "../src/github/cli-backend.js";
import { GhRestBackend } from "../src/github/rest-backend.js";
import { LspClient } from "../src/lsp/client.js";
import { LspFramer } from "../src/lsp/framing.js";
import { LspManager } from "../src/lsp/manager.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true }).catch(() => {});
});

function fakeLspClient(): LspClient {
  const toServer = new PassThrough();
  const toClient = new PassThrough();
  const server = new LspFramer(toServer, toClient, (m) => {
    if (m.method === "initialize")
      server.write({ jsonrpc: "2.0", id: m.id, result: { capabilities: {} } });
    if (m.method === "shutdown") server.write({ jsonrpc: "2.0", id: m.id, result: null });
  });
  return new LspClient(toClient, toServer, { workspaceRoot: process.cwd() });
}

describe("B7: LSP idle shutdown and root markers", () => {
  it("starts one server per project folder and stops idle servers", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "lsp-root-"));
    dirs.push(root);
    await fs.mkdir(path.join(root, "pkg-a", "src"), { recursive: true });
    await fs.writeFile(path.join(root, "pkg-a", "package.json"), "{}");
    await fs.writeFile(path.join(root, "package.json"), "{}");
    const roots: string[] = [];
    const clients: LspClient[] = [];
    const m = new LspManager({
      workspaceRoot: root,
      settings: {
        servers: {
          ts: { command: ["x"], extensions: [".ts"], rootMarkers: ["package.json"] },
        },
        idleShutdownMs: 80,
      },
      spawnClientFn: async (_n, _c, r) => {
        roots.push(r);
        const c = fakeLspClient();
        clients.push(c);
        return c;
      },
    });
    try {
      await m.getClientForFile(path.join(root, "pkg-a", "src", "a.ts"));
      await m.getClientForFile(path.join(root, "top.ts"));
      expect(roots.map((r) => path.relative(root, r))).toEqual(["pkg-a", ""]);
      expect(m.runningServers()).toHaveLength(2);

      await new Promise((r) => setTimeout(r, 400));
      expect(m.runningServers()).toHaveLength(0);
      // The next call starts a fresh server.
      await m.getClientForFile(path.join(root, "top.ts"));
      expect(roots).toHaveLength(3);
    } finally {
      await m.shutdownAll();
    }
  });
});

describe("B7: GitHub backends", () => {
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  it("REST: validates the repo, encodes the ref, follows check pages, uses gh-style states", async () => {
    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(url);
      if (url.includes("/check-runs")) {
        const page = Number(new URL(url).searchParams.get("page"));
        const runs = Array.from({ length: page === 1 ? 100 : 1 }, (_, i) => ({
          name: `c${page}-${i}`,
          status: "completed",
          conclusion: page === 2 ? "failure" : "success",
        }));
        return json({ total_count: 101, check_runs: runs });
      }
      return json({ number: 3, state: "closed", merged: true, title: "t", html_url: "u" });
    }) as typeof fetch;
    const b = new GhRestBackend({ token: "t", fetchFn, env: {} });

    await expect(b.viewPr({ repo: "a/b/../../x", number: 1 })).rejects.toThrow(/INVALID_REPO/);
    const checks = await b.getChecks({ repo: "o/r", ref: "feat/x y" });
    expect(checks.total).toBe(101);
    expect(checks.allPassed).toBe(false);
    expect(urls.some((u) => u.includes("feat%2Fx%20y"))).toBe(true);
    expect((await b.viewPr({ repo: "o/r", number: 3 })).state).toBe("MERGED");
  });

  it("REST: skipped runs do not fail the build; the repo falls back to GITHUB_REPOSITORY", async () => {
    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(url);
      return json({
        total_count: 2,
        check_runs: [
          { name: "a", conclusion: "success" },
          { name: "b", conclusion: "skipped" },
        ],
      });
    }) as typeof fetch;
    const b = new GhRestBackend({ token: "t", fetchFn, env: { GITHUB_REPOSITORY: "env/repo" } });
    expect((await b.getChecks({ ref: "abc1234" })).allPassed).toBe(true);
    expect(urls[0]).toContain("/repos/env/repo/");
  });

  it("CLI: a commit SHA goes straight to the check-runs API", async () => {
    const calls: string[][] = [];
    const execFn = async (_f: string, args: string[]) => {
      calls.push(args);
      return {
        stdout: JSON.stringify({ check_runs: [{ name: "a", conclusion: "success" }] }),
        stderr: "",
        exitCode: 0,
      };
    };
    const b = new GhCliBackend({ execFn });
    const res = await b.getChecks({ ref: "0123abc" });
    expect(res.allPassed).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toBe("api");
  });

  it("passes the caller's abort signal down to the request", async () => {
    let seen: AbortSignal | undefined;
    const fetchFn = (async (_u: string, init: RequestInit) => {
      seen = init.signal ?? undefined;
      return json({ number: 1, state: "open", title: "t", html_url: "u" });
    }) as typeof fetch;
    const backend = new GhRestBackend({ token: "t", fetchFn, env: {} });
    const tools = createGitHubTools(backend);
    const ac = new AbortController();
    await tools.gh_pr_view.execute({ repo: "o/r", number: 1 }, ac.signal);
    expect(seen).toBeDefined();
    ac.abort();
    expect(seen?.aborted).toBe(true);
  });
});
