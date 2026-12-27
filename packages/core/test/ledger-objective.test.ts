import { generateEventId, type RylowEvent } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { foldLedger, renderLedgerMarkdown } from "../src/context/ledger.js";

const SES = "ses_01HZZZZZZZZZZZZZZZZZZZZZZZ";

function ev<T extends RylowEvent["type"]>(
  type: T,
  data: Extract<RylowEvent, { type: T }>["data"],
): RylowEvent {
  return {
    v: 1,
    id: generateEventId(),
    ts: new Date().toISOString(),
    session: SES,
    agent: "main",
    type,
    data,
  } as RylowEvent;
}

describe("ledger objective tracking (P10-T03)", () => {
  it("each user prompt sets the objective; the last three earlier ones are kept", () => {
    const ledger = foldLedger(
      ["one", "two", "three", "four", "five"].map((text) => ev("user.message", { text })),
    );
    expect(ledger.objective).toBe("five");
    expect(ledger.objectiveHistory).toEqual(["two", "three", "four"]);
    expect(renderLedgerMarkdown(ledger)).toContain("**Objective:** five");
  });

  it("loop-generated messages never become the objective", () => {
    const ledger = foldLedger([
      ev("user.message", { text: "build the thing" }),
      ev("user.message", { text: "Verification failed (attempt 1/3).", origin: "loop" }),
      ev("user.message", { text: "Continue exactly where you stopped.", origin: "loop" }),
    ]);
    expect(ledger.objective).toBe("build the thing");
    expect(ledger.objectiveHistory).toEqual([]);
  });

  it("records the edited file from the call arguments when the tool returns plain text", () => {
    const proposed = ev("tool.proposed", {
      callId: "c1",
      name: "write_file",
      args: { path: "src/auth.ts", content: "x" },
      risk: "R1",
    });
    const done = ev("tool.completed", {
      callId: "c1",
      name: "write_file",
      content: "Wrote 120 bytes to the file successfully, nothing else to report here",
      ok: true,
    });
    const ledger = foldLedger([ev("user.message", { text: "go" }), proposed, done]);
    expect(ledger.filesChanged.map((f) => f.path)).toEqual(["src/auth.ts"]);
  });
});

describe("ledger shell and check records (UX3-B2)", () => {
  const shellRun = (args: unknown, content: string, ok = true) => [
    ev("tool.proposed", { callId: "s1", name: "shell", args, risk: "R2" } as never),
    ev("tool.completed", { callId: "s1", name: "shell", content, ok }),
  ];

  it("takes the shell command from the call and the exit code from JSON string content", () => {
    const ledger = foldLedger(
      shellRun({ command: "npm test" }, JSON.stringify({ exitCode: 2, stdout: "boom" })),
    );
    expect(ledger.commands[0]?.cmd).toBe("npm test");
    expect(ledger.commands[0]?.exitCode).toBe(2);
  });

  it("keeps a null exit code when the command timed out", () => {
    const ledger = foldLedger(
      shellRun({ command: "sleep 99" }, JSON.stringify({ exitCode: null, timedOut: true }), false),
    );
    expect(ledger.commands[0]?.exitCode).toBeNull();
  });

  it("records run_check kind from the call when the capped result is not JSON", () => {
    const ledger = foldLedger([
      ev("tool.proposed", {
        callId: "c",
        name: "run_check",
        args: { kind: "lint" },
        risk: "R1",
      } as never),
      ev("tool.completed", {
        callId: "c",
        name: "run_check",
        content: "head…[9000 bytes total; middle omitted]…tail",
        ok: false,
      }),
    ]);
    expect(ledger.checks[0]?.kind).toBe("lint");
    expect(ledger.checks[0]?.status).toBe("fail");
  });

  it("keeps only the latest check per kind and command", () => {
    const run = (id: string, status: string) => [
      ev("tool.proposed", {
        callId: id,
        name: "run_check",
        args: { kind: "test" },
        risk: "R1",
      } as never),
      ev("tool.completed", {
        callId: id,
        name: "run_check",
        content: JSON.stringify({ kind: "test", command: "npm test", status }),
        ok: true,
      }),
    ];
    const ledger = foldLedger([...run("a", "fail"), ...run("b", "pass"), ...run("c", "pass")]);
    expect(ledger.checks).toHaveLength(1);
    expect(ledger.checks[0]?.status).toBe("pass");
  });
});
