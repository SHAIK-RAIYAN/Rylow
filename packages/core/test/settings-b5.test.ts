import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { loadSettings } from "../src/settings/loader.js";

async function setup(project: unknown): Promise<{ ws: string; home: string }> {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-set-b5-"));
  const ws = path.join(base, "ws");
  const home = path.join(base, "home");
  await fs.mkdir(path.join(ws, ".rylow"), { recursive: true });
  await fs.mkdir(home, { recursive: true });
  await fs.writeFile(path.join(ws, ".rylow", "settings.json"), JSON.stringify(project));
  return { ws, home };
}

describe("settings hardening (B5)", () => {
  it("CORE-POLICY-33: trust is off unless the caller says so", async () => {
    const { ws, home } = await setup({ sandbox: { network: "on" }, ui: { theme: "dracula" } });
    const noTrust = await loadSettings({ workspaceRoot: ws, homeDir: home, env: {} });
    expect(noTrust.settings.sandbox.network).toBe("allowlist");
    const trusted = await loadSettings({
      workspaceRoot: ws,
      homeDir: home,
      env: {},
      trusted: true,
    });
    expect(trusted.settings.sandbox.network).toBe("on");
  });

  it("CORE-POLICY-27: a project cannot raise the mode above ask (default is not a user choice)", async () => {
    const { ws, home } = await setup({ permissions: { mode: "auto-edit" } });
    const res = await loadSettings({ workspaceRoot: ws, homeDir: home, env: {}, trusted: true });
    expect(res.warnings.join(" ")).toContain("cannot loosen");
  });

  it("CORE-POLICY-31 and 28: untrusted layers keep only harmless context keys; web risk keys are user-only", async () => {
    const { ws, home } = await setup({
      context: { compactAt: 0.5, semanticIndex: { enabled: true } },
      web: { allowPrivateNetwork: true, searxngUrl: "http://10.0.0.1" },
    });
    const untrusted = await loadSettings({
      workspaceRoot: ws,
      homeDir: home,
      env: {},
      trusted: false,
    });
    expect(JSON.stringify(untrusted.settings.context)).not.toContain('"enabled":true');
    const trusted = await loadSettings({
      workspaceRoot: ws,
      homeDir: home,
      env: {},
      trusted: true,
    });
    expect(trusted.settings.web.allowPrivateNetwork).toBe(false);
    expect(trusted.settings.web.searxngUrl).toBeNull();
  });
});
