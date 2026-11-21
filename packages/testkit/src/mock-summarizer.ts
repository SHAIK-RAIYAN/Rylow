import type { CompactionSummary, RylowEvent, TaskLedger } from "@rylow/protocol";
import { generateCompactionId } from "@rylow/protocol";

export interface MockSummarizerInput {
  prompt?: string | undefined;
  span: {
    from: string;
    to: string;
    turns: number;
    tokensBefore: number;
  };
  ledger?: TaskLedger | undefined;
  events?: readonly RylowEvent[] | RylowEvent[] | undefined;
  focus?: string | undefined;
  previousSummaries?: CompactionSummary[] | undefined;
  validationError?: string | undefined;
}

export interface MockSummarizerConfig {
  scriptedResponses?: (string | Partial<CompactionSummary>)[] | undefined;
  failValidationTimes?: number | undefined;
  invalidJsonTimes?: number | undefined;
  omitFiles?: string[] | undefined;
  testStatusMismatch?: { what: string; status: "pass" | "fail" | "error" | "not_run" } | undefined;
  prematureDonePlanItem?: string | undefined;
  danglingRefs?: string[] | undefined;
  contradictionDecision?: { text: string; rationale: string } | undefined;
}

export type SummarizerFn = (input: MockSummarizerInput) => Promise<string>;

export function createMockSummarizer(config: MockSummarizerConfig = {}): SummarizerFn {
  let scriptedIdx = 0;
  let validationFails = config.failValidationTimes ?? 0;
  let invalidJsonFails = config.invalidJsonTimes ?? 0;

  return async (input: MockSummarizerInput): Promise<string> => {
    // 1. Scripted outputs take precedence if present
    if (config.scriptedResponses && scriptedIdx < config.scriptedResponses.length) {
      const resp = config.scriptedResponses[scriptedIdx++];
      if (typeof resp === "string") {
        return resp;
      }
      return JSON.stringify(resp);
    }

    // 2. Simulated invalid JSON syntax
    if (invalidJsonFails > 0) {
      invalidJsonFails--;
      return '{"objective": "incomplete syntax...';
    }

    // 3. Simulated schema validation failure (e.g. missing required currentState or invalid type)
    if (validationFails > 0) {
      validationFails--;
      return JSON.stringify({
        objective: "Invalid summary missing span and id",
        currentState: 12345, // invalid type
      });
    }

    // 4. Default: generate a valid, realistic CompactionSummary based on inputs
    const ledger = input.ledger;
    const fallbackId = generateCompactionId();
    const spanRef = input.span.from;

    const files: { path: string; symbols: string[]; change: string }[] = [];
    if (ledger?.filesChanged) {
      for (const fc of ledger.filesChanged) {
        if (config.omitFiles?.includes(fc.path)) {
          continue;
        }
        files.push({
          path: fc.path,
          symbols: fc.symbols ?? [],
          change: fc.ops.join(", "),
        });
      }
    }

    const commands: { cmd: string; outcome: string; refs: string[] }[] = [];
    if (ledger?.commands) {
      for (const cmd of ledger.commands.slice(-5)) {
        commands.push({
          cmd: cmd.cmd,
          outcome: cmd.exitCode === 0 ? "exit 0 (pass)" : `exit ${cmd.exitCode}`,
          refs: [cmd.event || spanRef],
        });
      }
    }

    const tests: { what: string; status: "pass" | "fail" | "error" | "not_run"; refs: string[] }[] =
      [];
    if (ledger?.checks) {
      for (const chk of ledger.checks) {
        let status = chk.status;
        if (config.testStatusMismatch && config.testStatusMismatch.what === chk.command) {
          status = config.testStatusMismatch.status;
        }
        tests.push({
          what: chk.command,
          status,
          refs: [chk.event || spanRef],
        });
      }
    }

    const completed: { text: string; refs: string[] }[] = [];
    if (ledger?.plan) {
      for (const p of ledger.plan) {
        if (p.status === "done") {
          completed.push({
            text: p.title,
            refs: p.evidence.length > 0 ? p.evidence : [spanRef],
          });
        }
      }
    }
    if (config.prematureDonePlanItem) {
      completed.push({
        text: config.prematureDonePlanItem,
        refs: [spanRef],
      });
    }

    const decisions: { text: string; rationale: string; refs: string[] }[] = [];
    if (ledger?.decisions) {
      for (const d of ledger.decisions) {
        decisions.push({
          text: d.text,
          rationale: d.rationale,
          refs: d.source.length > 0 ? d.source : [spanRef],
        });
      }
    }
    if (config.contradictionDecision) {
      decisions.push({
        text: config.contradictionDecision.text,
        rationale: config.contradictionDecision.rationale,
        refs: [spanRef],
      });
    }

    const constraints =
      ledger?.constraints.map((c) => ({
        text: c.text,
        refs: [spanRef],
      })) ?? [];

    const userPrefs = [
      {
        text: input.focus ? `Focusing on: ${input.focus}` : "Use standard project conventions",
        refs: [spanRef],
      },
    ];

    const uncertain: string[] = [];
    if (config.danglingRefs && config.danglingRefs.length > 0) {
      completed.push({
        text: "Task with dangling ref",
        refs: config.danglingRefs,
      });
    }

    const summary: CompactionSummary = {
      id: fallbackId,
      span: {
        from: input.span.from,
        to: input.span.to,
        turns: input.span.turns,
        tokensBefore: input.span.tokensBefore,
      },
      objective:
        ledger?.objective ||
        (input.focus ? `Focus: ${input.focus}` : "Execute project development"),
      constraints,
      completed: completed.length > 0 ? completed : [{ text: "Initial setup", refs: [spanRef] }],
      currentState: `Progressing steadily with ${files.length} modified files across ${input.span.turns} turns.`,
      decisions:
        decisions.length > 0
          ? decisions
          : [{ text: "Architecture alignment", rationale: "Follow spec", refs: [spanRef] }],
      filesAndSymbols: files,
      commands,
      tests,
      remaining: ledger?.plan.filter((p) => p.status !== "done").map((p) => p.title) ?? [],
      blockers: ledger?.blockers.map((b) => b.text) ?? [],
      assumptions: ledger?.assumptions.map((a) => a.text) ?? [],
      userPreferencesStated: userPrefs,
      errorsSeen: [],
      nextActions: ["Continue next planned task", "Run offline verification tests"],
      uncertain,
      trust: "project",
      model: "mock-summarizer-v1",
      createdAt: new Date().toISOString(),
    };

    return JSON.stringify(summary, null, 2);
  };
}
