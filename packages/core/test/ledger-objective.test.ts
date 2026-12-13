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
