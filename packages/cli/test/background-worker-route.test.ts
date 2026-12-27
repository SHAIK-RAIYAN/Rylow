import { describe, expect, it, vi } from "vitest";

const worker = vi.fn(async () => 0);
vi.mock("../src/commands/background.js", async (orig) => ({
  ...(await orig<typeof import("../src/commands/background.js")>()),
  runInternalBackgroundWorker: worker,
}));

describe("background worker routing", () => {
  it("`run --internal-background-worker <id>` starts the worker, not a foreground run", async () => {
    const { runCli } = await import("../src/cli.js");
    const code = await runCli(
      ["run", "--internal-background-worker", "ses_abc", "--prompt=-do it"],
      {
        stdout: { write: () => true },
        stderr: { write: () => true },
        env: {},
      },
    );
    expect(code).toBe(0);
    expect(worker).toHaveBeenCalledTimes(1);
    const call = worker.mock.calls[0] as unknown as [string, { flags: Record<string, unknown> }];
    expect(call[0]).toBe("ses_abc");
    expect(call[1].flags.prompt).toBe("-do it");
  });
});
