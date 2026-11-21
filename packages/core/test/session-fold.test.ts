import { generateEventId, generateSessionId, type RylowEvent } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { fold } from "../src/session/fold.js";

function makeSyntheticEvent<T extends RylowEvent["type"]>(
  session: string,
  type: T,
  data: Extract<RylowEvent, { type: T }>["data"],
  parent?: string,
): RylowEvent {
  return {
    v: 1,
    id: generateEventId(),
    ts: new Date().toISOString(),
    session,
    agent: "main",
    parent,
    type,
    data,
  } as RylowEvent;
}

describe("session fold (pure state projection)", () => {
  it("satisfies LS-1: pure fold is deterministic and deep-equal across repeated invocations", () => {
    const sessionId = generateSessionId();
    const events: RylowEvent[] = [
      makeSyntheticEvent(sessionId, "session.started", {
        projectId: "proj_123",
        cwd: "/workspace/rylow",
        model: "claude-3-5-sonnet",
        mode: "auto-edit",
      }),
      makeSyntheticEvent(sessionId, "user.message", {
        text: "Refactor session store and fold",
      }),
      makeSyntheticEvent(sessionId, "assistant.message", {
        content: [{ type: "text", text: "I will update the session store now." }],
      }),
      makeSyntheticEvent(sessionId, "tool.completed", {
        callId: "call_01",
        name: "write_file",
        content: JSON.stringify({
          path: "packages/core/src/session/store.ts",
          bytes: 1200,
        }),
        ok: true,
      }),
      makeSyntheticEvent(sessionId, "usage.recorded", {
        inputTokens: 1500,
        outputTokens: 250,
        costUsd: 0.0075,
      }),
    ];

    const state1 = fold(events);
    const state2 = fold(events);

    expect(state1).toEqual(state2);
    expect(state1.meta.projectId).toBe("proj_123");
    expect(state1.meta.status).toBe("active");
    expect(state1.ledger.objective).toBe("Refactor session store and fold");
    expect(state1.ledger.filesChanged).toHaveLength(1);
    expect(state1.ledger.filesChanged[0]?.path).toBe("packages/core/src/session/store.ts");
    expect(state1.usage.totalTokens).toBe(1750);
    expect(state1.usage.estimatedCostUsd).toBe(0.0075);
  });

  it("handles tool approval requested and resolved transitions", () => {
    const sessionId = generateSessionId();
    const callId = "call_rm_rf";
    const reqEvent = makeSyntheticEvent(sessionId, "tool.approval.requested", {
      callId,
      name: "shell",
      args: { command: "rm -rf build" },
      risk: "R3",
      promptOptions: ["approve_once", "deny"],
    });

    const stateWaiting = fold([reqEvent]);
    expect(stateWaiting.meta.status).toBe("waiting_approval");
    expect(stateWaiting.pendingApprovals).toHaveLength(1);
    expect(stateWaiting.pendingApprovals[0]?.status).toBe("pending");

    const resolveEvent = makeSyntheticEvent(sessionId, "tool.approval.resolved", {
      callId,
      decision: "approve_once",
      reason: "User approved in TUI",
    });

    const stateResolved = fold([reqEvent, resolveEvent]);
    expect(stateResolved.meta.status).toBe("active");
    expect(stateResolved.pendingApprovals[0]?.status).toBe("approved");
  });

  it("tracks subagent lifecycle accurately", () => {
    const sessionId = generateSessionId();
    const agentId = "agt_sub_01";
    const events: RylowEvent[] = [
      makeSyntheticEvent(sessionId, "session.started", {
        projectId: "proj_1",
        cwd: "/ws",
        model: "gpt-4o",
        mode: "ask",
      }),
      makeSyntheticEvent(sessionId, "agent.spawned", {
        agentId,
        parentAgentId: "main",
        role: "Researcher",
      }),
    ];

    let state = fold(events);
    expect(state.agents[agentId]?.status).toBe("running");
    expect(state.ledger.subagents[0]?.status).toBe("running");

    const completedEvt = makeSyntheticEvent(sessionId, "agent.completed", {
      agentId,
      summary: "Completed research on SQLite FTS5",
      filesChanged: [],
    });

    state = fold([...events, completedEvt]);
    expect(state.agents[agentId]?.status).toBe("completed");
    expect(state.agents[agentId]?.resultEventId).toBe(completedEvt.id);
    expect(state.ledger.subagents[0]?.status).toBe("completed");
  });

  it("tracks model switches and context compactions", () => {
    const sessionId = generateSessionId();
    const events: RylowEvent[] = [
      makeSyntheticEvent(sessionId, "session.started", {
        projectId: "proj_1",
        cwd: "/ws",
        model: "ollama/llama3",
        mode: "ask",
      }),
      makeSyntheticEvent(sessionId, "model.switched", {
        previousModel: "ollama/llama3",
        newModel: "claude-3-5-sonnet",
        role: "main",
      }),
      makeSyntheticEvent(sessionId, "context.compacted", {
        tier: "T1",
        beforeTokens: 15000,
        afterTokens: 3000,
        summaryArtifactId: "Summary of earlier research",
      }),
    ];

    const state = fold(events);
    expect(state.model.main).toBe("claude-3-5-sonnet");
    expect(state.compactions).toHaveLength(1);
    expect(state.compactions[0]?.tier).toBe("T1");
    expect(state.compactions[0]?.summaryText).toBe("Summary of earlier research");
  });

  it("PERF: folds 10,000 events in well under 200 ms budget", () => {
    const sessionId = generateSessionId();
    const events: RylowEvent[] = [
      makeSyntheticEvent(sessionId, "session.started", {
        projectId: "proj_bench",
        cwd: "/workspace",
        model: "mock-model",
        mode: "auto",
      }),
    ];

    for (let i = 0; i < 9999; i++) {
      events.push(
        makeSyntheticEvent(sessionId, "usage.recorded", {
          inputTokens: 10,
          outputTokens: 5,
          costUsd: 0.0001,
        }),
      );
    }

    const t0 = performance.now();
    const state = fold(events);
    const durationMs = performance.now() - t0;

    expect(state.usage.totalTokens).toBe(9999 * 15);
    // Budget is <= 200 ms
    expect(durationMs).toBeLessThan(200);
  });
});
