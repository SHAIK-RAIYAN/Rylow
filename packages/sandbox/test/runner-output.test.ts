import * as os from "node:os";
import { describe, expect, it } from "vitest";
import { BoundedOutput, runProcess } from "../src/runner.js";

const workspaceRoot = os.tmpdir();
const CAP = 30 * 1024;

describe("runProcess output handling (P02-T04)", () => {
  it("bounds huge output to head + tail and marks it truncated", async () => {
    const res = await runProcess({
      command: ["node", "-e", "for(let i=0;i<200;i++)process.stdout.write('x'.repeat(1e5))"],
      workspaceRoot,
    });
    expect(res.exitCode).toBe(0);
    expect(res.truncated).toBe(true);
    expect(res.stdout.length).toBeLessThanOrEqual(CAP + 200);
    expect(res.stdout).toMatch(/…\[\d+ bytes omitted\]…/);
  });

  it("decodes a multi-byte character split across chunks", async () => {
    const res = await runProcess({
      command: [
        "node",
        "-e",
        "process.stdout.write(Buffer.from([0xe2]));setTimeout(()=>process.stdout.write(Buffer.from([0x9c,0x93])),50)",
      ],
      workspaceRoot,
    });
    expect(res.stdout).toBe("✓");
  });

  it("keeps partial output on timeout and reports exitCode null", async () => {
    const res = await runProcess({
      command: ["node", "-e", "process.stdout.write('started\\n'); setTimeout(() => {}, 10000);"],
      workspaceRoot,
      timeoutMs: 1000,
    });
    expect(res.timedOut).toBe(true);
    expect(res.exitCode).toBeNull();
    expect(res.code).toBe("COMMAND_TIMEOUT");
    expect(res.error).toContain("Command timed out after 1s");
    expect(res.stdout).toContain("started");
    expect(res.durationMs).toBeLessThan(8000);
  });

  it("kills the whole shell process tree on timeout", async () => {
    const command =
      process.platform === "win32"
        ? "Write-Output started; node -e 'setTimeout(() => {}, 10000)'"
        : "echo started; node -e 'setTimeout(() => {}, 10000)'";
    const res = await runProcess({ command, workspaceRoot, timeoutMs: 1500 });
    expect(res.timedOut).toBe(true);
    expect(res.stdout).toContain("started");
    expect(res.durationMs).toBeLessThan(8000);
  });

  it("returns a cancelled result without spawning when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const res = await runProcess({
      command: ["node", "-e", "require('fs').writeFileSync('should-not-exist','x')"],
      workspaceRoot,
      signal: controller.signal,
    });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("CANCELLED");
    expect(res.durationMs).toBeLessThan(1000);
  });

  it("streams decoded, redacted chunks to onOutput", async () => {
    const seen: Array<[string, string]> = [];
    const res = await runProcess({
      command: [
        "node",
        "-e",
        "console.log('out-line'); console.error('key=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789')",
      ],
      workspaceRoot,
      onOutput: (stream, text) => seen.push([stream, text]),
    });
    expect(res.exitCode).toBe(0);
    const out = seen
      .filter(([s]) => s === "stdout")
      .map(([, t]) => t)
      .join("");
    const err = seen
      .filter(([s]) => s === "stderr")
      .map(([, t]) => t)
      .join("");
    expect(out).toContain("out-line");
    expect(err).not.toContain("sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789");
  });
});

describe("BoundedOutput", () => {
  it("keeps everything under the cap", () => {
    const b = new BoundedOutput(100);
    b.push("hello ");
    b.push("world");
    expect(b.finish()).toEqual({ text: "hello world", truncated: false });
  });

  it("keeps the first 30% and last 70% and counts the rest", () => {
    const b = new BoundedOutput(10);
    b.push("HHH");
    b.push("MMMMMMMMMM");
    b.push("TTTTTTT");
    const { text, truncated } = b.finish();
    expect(truncated).toBe(true);
    expect(text).toBe("HHH\n…[10 bytes omitted]…\nTTTTTTT");
  });

  it("never emits a broken multi-byte character at the cut points", () => {
    const b = new BoundedOutput(10);
    b.push("✓✓✓✓✓✓✓✓✓✓");
    const { text } = b.finish();
    expect(text).not.toContain("�");
  });
});
