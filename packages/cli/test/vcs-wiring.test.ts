import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { SessionStore } from "@rylow/core";
import { DEFAULT_SETTINGS, type Settings } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createToolRegistry } from "../src/runtime/tools.js";
import { isOnPath } from "../src/runtime/vcs-tools.js";

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-vcs-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const session = {} as SessionStore;
const ctx = () =>
  ({ session, signal: new AbortController().signal, callId: "c", projectRoot: dir }) as never;

async function names(env: NodeJS.ProcessEnv, extra = {}) {
  const built = await createToolRegistry({
    workspaceRoot: dir,
    settings: DEFAULT_SETTINGS as Settings,
    session,
    env,
    onWarning: () => {},
    ...extra,
  });
  return { built, names: built.registry.list().map((t) => t.contract.name) };
}

async function fakeBin(name: string): Promise<string> {
  const bin = path.join(dir, "bin");
  await fs.mkdir(bin, { recursive: true });
  await fs.writeFile(path.join(bin, process.platform === "win32" ? `${name}.exe` : name), "");
  return bin;
}

describe("GitHub and Vercel wiring (P09-T05)", () => {
  it("registers nothing when no CLI is on PATH and no token is set", async () => {
    const r = await names({ PATH: path.join(dir, "empty") });
    expect(r.names.filter((n) => n.startsWith("gh_") || n.startsWith("vercel_"))).toEqual([]);
    await r.built.dispose();
  });

  it("isOnPath scans PATH without spawning anything", async () => {
    const bin = await fakeBin("gh");
    expect(isOnPath("gh", { PATH: bin })).toBe(true);
    expect(isOnPath("vercel", { PATH: bin })).toBe(false);
  });

  it("registers gh_* tools with the library risks when gh is on PATH", async () => {
    const bin = await fakeBin("gh");
    const r = await names({ PATH: bin });
    const risk = (n: string) => r.built.registry.get(n)?.contract.risk;
    expect(risk("gh_pr_view")).toBe("R2");
    expect(risk("gh_issue_view")).toBe("R2");
    expect(risk("gh_checks")).toBe("R0");
    expect(risk("gh_pr_create")).toBe("R3");
    expect(risk("gh_issue_comment")).toBe("R3");
    expect(r.names.some((n) => n.startsWith("vercel_"))).toBe(false);
    await r.built.dispose();
  });

  it("GITHUB_TOKEN alone registers gh_* and calls go through the REST backend (fake fetch)", async () => {
    const calls: string[] = [];
    const fetchFn = (async (url: string) => {
      calls.push(url);
      return new Response(
        JSON.stringify({
          number: 7,
          title: "Add things",
          body: "body",
          state: "open",
          user: { login: "octo" },
          head: { ref: "feat" },
          base: { ref: "main" },
          html_url: "https://github.com/o/r/pull/7",
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const r = await names(
      { PATH: path.join(dir, "empty"), GITHUB_TOKEN: "tok" },
      {
        github: {
          fetchFn,
          // gh CLI is "unavailable": forces the REST fallback.
          execFn: async () => ({ stdout: "", stderr: "not found", exitCode: 1 }),
        },
      },
    );
    const res = await r.built.registry
      .get("gh_pr_view")
      ?.execute({ repo: "o/r", number: 7 }, ctx());
    expect(res?.ok).toBe(true);
    expect(calls[0]).toBe("https://api.github.com/repos/o/r/pulls/7");
    expect((res?.data as { content: string } | undefined)?.content).toContain(
      '<untrusted source="github:pr_view">',
    );
    await r.built.dispose();
  });

  it("an unusable backend fails loudly at call time, not at startup", async () => {
    const bin = await fakeBin("gh");
    const r = await names(
      { PATH: bin },
      { github: { execFn: async () => ({ stdout: "", stderr: "x", exitCode: 1 }) } },
    );
    const res = await r.built.registry
      .get("gh_pr_view")
      ?.execute({ repo: "o/r", number: 1 }, ctx());
    expect(res?.ok).toBe(false);
    expect(res?.error).toContain("GitHub is unavailable");
    await r.built.dispose();
  });

  it("VERCEL_TOKEN registers the vercel tools; vercel_deploy is R3", async () => {
    const r = await names({ PATH: path.join(dir, "empty"), VERCEL_TOKEN: "t" });
    expect(r.built.registry.get("vercel_projects")?.contract.risk).toBe("R2");
    expect(r.built.registry.get("vercel_deploy")?.contract.risk).toBe("R3");
    await r.built.dispose();
  });
});
