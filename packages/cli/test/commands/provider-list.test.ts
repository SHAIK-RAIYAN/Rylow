import { describe, expect, it } from "vitest";
import { type CliIO, runCli } from "../../src/cli.js";

function run(fetchFn: typeof fetch, extra: string[] = []) {
  let out = "";
  const io = {
    stdout: {
      write: (s: string) => {
        out += s;
        return true;
      },
    } as unknown as NodeJS.WriteStream,
    stderr: { write: () => true } as unknown as NodeJS.WriteStream,
    fetchFn,
  } as CliIO;
  return runCli(["provider", "list", ...extra], io).then((code) => ({ code, out }));
}

describe("rylow provider list probes local servers (P13)", () => {
  it("shows Not running when the local server does not answer", async () => {
    const down = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const { code, out } = await run(down);
    expect(code).toBe(0);
    const ollama = out.split("\n").find((l) => l.startsWith("ollama"));
    expect(ollama).toContain("Not running");
  });

  it("shows Running when it answers, and reports it in --json", async () => {
    const up = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
    const { out } = await run(up);
    expect(out.split("\n").find((l) => l.startsWith("ollama"))).toContain("Local / Running");
    const json = await run(up, ["--json"]);
    const rows = JSON.parse(json.out) as Array<{ id: string; configured: boolean }>;
    expect(rows.find((r) => r.id === "ollama")?.configured).toBe(true);
  });
});
