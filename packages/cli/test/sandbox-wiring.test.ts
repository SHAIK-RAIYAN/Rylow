import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { CredentialManager, MockKeyringAdapter, ProviderRegistry } from "@rylow/ai";
import type { SandboxProvider } from "@rylow/sandbox";
import { type ResolvedSandbox, resolveSandbox } from "@rylow/sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseArgs } from "../src/args.js";
import { runDoctor } from "../src/commands/doctor.js";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";
import { createRuntime, type Runtime } from "../src/runtime/bootstrap.js";

function isolatedRegistry(home: string): ProviderRegistry {
  return new ProviderRegistry({
    credentialManager: new CredentialManager({
      credentialsPath: path.join(home, "credentials.json"),
      keyring: Object.assign(new MockKeyringAdapter(), { isMockAvailable: false }),
    }),
  });
}

const noOllama = (async () => {
  throw new Error("offline");
}) as unknown as typeof fetch;

describe("sandbox.enabled wiring (P08-T07)", () => {
  let home: string;
  let workspace: string;
  const runtimes: Runtime[] = [];

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-sbw-home-"));
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-sbw-ws-"));
  });
  afterEach(async () => {
    for (const rt of runtimes.splice(0)) await rt.dispose();
    await fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    await fs.rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function boot(settings?: unknown): Promise<Runtime> {
    if (settings) {
      await fs.writeFile(path.join(home, "settings.json"), JSON.stringify(settings), "utf8");
    }
    const rt = await createRuntime({
      cwd: workspace,
      flags: { model: "mock/echo" },
      rylowHome: home,
      managedSettingsPath: path.join(home, "no-managed.json"),
      registry: isolatedRegistry(home),
      fetchFn: noOllama,
    });
    runtimes.push(rt);
    return rt;
  }

  it("defaults to auto and reports whether the sandbox is in use", async () => {
    const rt = await boot();
    expect(rt.sandbox.setting).toBe("auto");
    expect(rt.settings.sandbox.enabled).toBe("auto");
    expect(rt.sandboxContext.active).toBe(rt.sandbox.active);
    if (process.platform === "win32") {
      expect(rt.sandbox.active).toBe(false);
    }
  });

  it('"off" never activates the sandbox', async () => {
    const rt = await boot({ sandbox: { enabled: "off" } });
    expect(rt.sandbox.setting).toBe("off");
    expect(rt.sandbox.active).toBe(false);
    expect(rt.sandboxContext.failClosed).toBe(false);
  });

  it('"on" without a usable sandbox is fail-closed in the policy context', async () => {
    const rt = await boot({ sandbox: { enabled: "on" } });
    expect(rt.sandboxContext.failClosed).toBe(true);
    if (!rt.sandbox.active) {
      expect(rt.settingsWarnings.join("\n")).toMatch(/sandbox/i);
    }
  });

  it("shell refuses to run when sandbox.enabled is on and the sandbox cannot start", async () => {
    const unavailable: SandboxProvider = {
      kind: "none",
      probe: async () => ({ available: false, reason: "test: no sandbox" }),
      wrap: async (c) => ({ file: c.file, argv: c.argv, env: {}, cleanup: async () => {} }),
      dispose: async () => {},
    };
    const sandbox: ResolvedSandbox = await resolveSandbox({
      setting: "on",
      platform: "linux",
      createProvider: () => unavailable,
    });
    const registry = createDefaultToolRegistry({ sandbox });
    const marker = path.join(workspace, "ran.txt");
    const node = process.execPath;
    const shell = registry.get("shell");
    const res = await shell?.execute(
      {
        command: `"${node}" -e "require('fs').writeFileSync('ran.txt','x')"`,
        description: "should not run",
      } as never,
      { projectRoot: workspace, signal: new AbortController().signal } as never,
    );
    expect(res?.ok).toBe(false);
    expect((res as { code?: string }).code).toBe("SANDBOX_UNAVAILABLE");
    await expect(fs.access(marker)).rejects.toThrow();

    const check = registry.get("run_check");
    const checkRes = await check?.execute(
      { kind: "test", fix: false } as never,
      { projectRoot: workspace, signal: new AbortController().signal } as never,
    );
    // No test command is configured in the empty workspace, so nothing runs either way.
    expect(checkRes?.ok).toBe(true);
  });

  it("rylow doctor shows the sandbox setting and whether it is in use", async () => {
    let out = "";
    const io = {
      stdout: {
        write: (s: string) => {
          out += s;
        },
      },
      env: { TERM: "xterm-256color", RYLOW_HOME: home },
      cwd: workspace,
      rylowHome: home,
    };
    await fs.writeFile(
      path.join(home, "settings.json"),
      JSON.stringify({ sandbox: { enabled: "off" } }),
      "utf8",
    );
    expect(await runDoctor(parseArgs(["doctor"]), io)).toBe(0);
    expect(out).toContain("sandbox.enabled = off");
    expect(out).toContain("In use:");

    out = "";
    expect(await runDoctor(parseArgs(["doctor", "--json"]), io)).toBe(0);
    const parsed = JSON.parse(out);
    expect(parsed.sandbox.enabled).toBe("off");
    expect(parsed.sandbox.active).toBe(false);
  });
});
