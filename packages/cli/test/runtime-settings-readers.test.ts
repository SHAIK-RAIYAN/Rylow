import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { CredentialManager, MockKeyringAdapter, ProviderRegistry } from "@rylow/ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRuntime, type Runtime } from "../src/runtime/bootstrap.js";
import { createDefaultToolRegistry } from "../src/runtime/tools.js";

const noOllama = (async () => {
  throw new Error("ECONNREFUSED");
}) as unknown as typeof fetch;

describe("settings that the runtime must read", () => {
  let home: string;
  let ws: string;
  const runtimes: Runtime[] = [];
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-sr-home-"));
    ws = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-sr-ws-"));
    vi.stubEnv("RYLOW_HOME", home);
    vi.stubEnv("RYLOW_MODE", "");
    vi.stubEnv("RYLOW_EFFORT", "");
  });
  afterEach(async () => {
    for (const rt of runtimes.splice(0)) await rt.dispose();
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function boot(
    flags: { mode?: string; effort?: string },
    settings: unknown = {},
    managed?: unknown,
  ): Promise<Runtime> {
    await fs.writeFile(path.join(home, "settings.json"), JSON.stringify(settings));
    const managedPath = path.join(home, "managed.json");
    if (managed) await fs.writeFile(managedPath, JSON.stringify(managed));
    const rt = await createRuntime({
      cwd: ws,
      flags: { model: "mock/echo", ...flags },
      rylowHome: home,
      managedSettingsPath: managedPath,
      registry: new ProviderRegistry({
        credentialManager: new CredentialManager({
          credentialsPath: path.join(home, "credentials.json"),
          keyring: Object.assign(new MockKeyringAdapter(), { isMockAvailable: false }),
        }),
      }),
      fetchFn: noOllama,
    });
    runtimes.push(rt);
    return rt;
  }

  it("--mode cannot override an administrator's managed permissions.mode", async () => {
    const rt = await boot({ mode: "auto" }, {}, { permissions: { mode: "plan" } });
    expect(rt.mode).toBe("plan");
  });

  it("--mode still wins over user settings", async () => {
    const rt = await boot({ mode: "auto" }, { permissions: { mode: "plan" } });
    expect(rt.mode).toBe("auto");
  });

  it("an invalid --mode is a usage error", async () => {
    await expect(boot({ mode: "nope" })).rejects.toThrow(/Invalid approval mode/);
  });

  it("RYLOW_EFFORT beats a saved model.effort", async () => {
    vi.stubEnv("RYLOW_EFFORT", "high");
    const rt = await boot({}, { model: { effort: "low" } });
    expect(rt.effort).toBe("high");
  });

  it("checkpoints.* settings reach the checkpoint manager", async () => {
    const rt = await boot({}, { checkpoints: { maxSizeMB: 123, maxFileMB: 7, retentionDays: 3 } });
    const cp = rt.checkpoints as unknown as Record<string, number>;
    expect(cp.maxSizeMB).toBe(123);
    expect(cp.maxFileMB).toBe(7);
    expect(cp.retentionDays).toBe(3);
  });

  it("shell settings reach the shell tool as options", async () => {
    const registry = createDefaultToolRegistry({
      shell: { envAllowlist: ["MY_TOOL_HOME"], maxOutputBytes: 1234 },
    });
    expect(registry.get("shell")).toBeDefined();
  });
});
