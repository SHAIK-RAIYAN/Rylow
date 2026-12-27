import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  findNpmCli,
  installArgs,
  installVoiceRuntime,
  manualInstallCommand,
  type NpmRunner,
  npmErrorLine,
  RUNTIME_PACKAGES,
} from "../src/interactive/voice/runtime-installer.js";

describe("voice runtime installer", () => {
  let dir: string;
  beforeEach(() => {
    dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rylow-vr-")), "voice-runtime");
  });
  afterEach(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));

  it("pins both packages and installs into the prefix without saving anything", () => {
    expect(RUNTIME_PACKAGES).toEqual([
      "sherpa-onnx-node@2.0.4",
      "@picovoice/pvrecorder-node@1.2.9",
    ]);
    const args = installArgs(dir);
    expect(args.slice(0, 4)).toEqual(["install", "--no-save", "--prefix", dir]);
    expect(args).toContain("sherpa-onnx-node@2.0.4");
    expect(args).toContain("@picovoice/pvrecorder-node@1.2.9");
    expect(args).toContain("--ignore-scripts");
    expect(manualInstallCommand(dir)).toContain("--no-save --prefix");
  });

  it("runs npm through the runner in the prefix and reports success", async () => {
    const calls: Array<{ args: string[]; cwd: string; env: NodeJS.ProcessEnv }> = [];
    const run: NpmRunner = async (args, opts) => {
      calls.push({ args, cwd: opts.cwd, env: opts.env });
      return { code: 0, stdout: "", stderr: "" };
    };
    const res = await installVoiceRuntime({ dir, run });
    expect(res).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual(installArgs(dir));
    expect(calls[0]?.cwd).toBe(dir);
    expect(fs.existsSync(dir)).toBe(true);
    expect(calls[0]?.env.npm_config_update_notifier).toBe("false");
  });

  it("turns an npm failure into one line plus the manual command", async () => {
    const run: NpmRunner = async () => ({
      code: 1,
      stdout: "",
      stderr:
        "npm error code ENOTFOUND\nnpm error network request to https://registry.npmjs.org failed\n",
    });
    const res = await installVoiceRuntime({ dir, run });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toContain("network request");
      expect(res.reason).toContain("npm install --no-save --prefix");
      expect(res.reason.split("\n")).toHaveLength(1);
    }
  });

  it("reports a cancelled install and a runner that throws", async () => {
    const ctl = new AbortController();
    const aborting: NpmRunner = async () => {
      ctl.abort();
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    };
    expect(await installVoiceRuntime({ dir, run: aborting, signal: ctl.signal })).toEqual({
      ok: false,
      reason: "Install cancelled.",
    });
    const boom: NpmRunner = async () => {
      throw new Error("spawn EPERM");
    };
    const res = await installVoiceRuntime({ dir, run: boom });
    expect(res).toEqual({ ok: false, reason: "Install failed: spawn EPERM" });
  });

  it("fails with the manual command when npm's entry does not run", async () => {
    const res = await installVoiceRuntime({ dir, npmCli: path.join(dir, "missing-npm-cli.js") });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain("npm install --no-save --prefix");
    expect(findNpmCli({})).toSatisfy(
      (v: string | undefined) => v === undefined || fs.existsSync(v),
    );
  });

  it("extracts the first meaningful npm error line", () => {
    expect(npmErrorLine("npm error code E404\nnpm error 404 Not Found - GET x\n")).toBe(
      "404 Not Found - GET x",
    );
    expect(npmErrorLine("")).toBe("npm failed");
  });
});
