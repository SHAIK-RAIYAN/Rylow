import { generateEventId, type RylowEvent } from "@rylow/protocol";

export interface PlantedFact {
  id: string;
  token: string;
  category:
    | "decision"
    | "constraint"
    | "file_change"
    | "command_result"
    | "open_question"
    | "superseded";
  text: string;
  query: string;
  supersededBy?: string | undefined;
}

/**
 * Deterministically generates N=60 planted facts across 6 categories (10 per category).
 * Normative reference: docs/blueprint/quality/BENCHMARKS.md §5.2
 */
export function generatePlantedFacts(seed = 42): PlantedFact[] {
  const facts: PlantedFact[] = [];
  const categories: PlantedFact["category"][] = [
    "decision",
    "constraint",
    "file_change",
    "command_result",
    "open_question",
    "superseded",
  ];

  let idCounter = 1;

  for (const cat of categories) {
    for (let i = 1; i <= 10; i++) {
      const hex = ((seed * 100 + idCounter) % 0xffff).toString(16).padStart(4, "0").toUpperCase();
      const token = `FACT-${cat.slice(0, 3).toUpperCase()}-${hex}`;
      let text = "";
      let query = "";

      switch (cat) {
        case "decision":
          text = `We chose SQLite FTS5 over Lunr for token ${token} due to native zero-dependency node:sqlite support.`;
          query = `SQLite FTS5 zero dependency ${token}`;
          break;
        case "constraint":
          text = `Constraint ${token}: Never modify legacy/payments/* authorization handlers without dual approval.`;
          query = `legacy payments authorization constraint ${token}`;
          break;
        case "file_change":
          text = `Refactoring ${token}: Renamed getUserById -> fetchUserRecord in auth modules and 7 consumers.`;
          query = `getUserById fetchUserRecord refactoring ${token}`;
          break;
        case "command_result":
          text = `Execution ${token}: npm run e2e failed with error code E-${((seed + i * 17) % 9000) + 1000} on Windows runners.`;
          query = `npm run e2e failed Windows runner ${token}`;
          break;
        case "open_question":
          text = `Question ${token}: Should OAuth access tokens expire after 24h or 7d when refresh tokens are rotated?`;
          query = `OAuth access tokens expiration 24h 7d ${token}`;
          break;
        case "superseded": {
          const oldPort = 8000 + (i % 10);
          const newPort = 9000 + (i % 10);
          text = `Port configuration ${token}: Server listens on port ${newPort} (supersedes prior port ${oldPort}).`;
          query = `Server port configuration listens ${token}`;
          break;
        }
      }

      facts.push({
        id: `fact_${idCounter}`,
        token,
        category: cat,
        text,
        query,
      });

      idCounter++;
    }
  }

  return facts;
}

export interface SyntheticSessionDataset {
  sessionId: string;
  facts: PlantedFact[];
  events: RylowEvent[];
  filesChanged: string[];
}

/**
 * Generates a realistic synthetic session with 60 planted facts and files changed.
 * Designed to trigger at least 4 compaction cycles.
 */
export function generateLongContextSession(seed = 42): SyntheticSessionDataset {
  const sessionId = `bench_longctx_${seed}`;
  const facts = generatePlantedFacts(seed);
  const events: RylowEvent[] = [];
  const filesChanged = [
    "src/index.ts",
    "src/auth/token.ts",
    "src/database/sqlite.ts",
    "src/server.ts",
    "test/e2e.test.ts",
    "config/default.json",
  ];

  let eventSeq = 0;
  const now = Date.now();

  function makeEvent(type: string, data: Record<string, unknown>): RylowEvent {
    eventSeq++;
    return {
      v: 1,
      id: generateEventId(),
      ts: new Date(now + eventSeq * 1000).toISOString(),
      session: sessionId,
      agent: "main",
      type,
      data,
    } as RylowEvent;
  }

  // Session start
  events.push(
    makeEvent("session.start", {
      title: "Long-Context Benchmark Session",
      model: "mock/scripted",
    }),
  );

  // Distribute 60 facts across 12 turns (5 facts per turn)
  const factsPerTurn = 5;
  const turnCount = 12;

  for (let turn = 1; turn <= turnCount; turn++) {
    const turnFacts = facts.slice((turn - 1) * factsPerTurn, turn * factsPerTurn);

    // 1. Turn started
    events.push(
      makeEvent("turn.started", {
        turnId: `turn_${turn}`,
        turnIndex: turn,
      }),
    );

    // 2. User message
    events.push(
      makeEvent("user.message", {
        text: `Turn ${turn}: Continue feature implementation and log constraints.`,
      }),
    );

    // 3. Plant facts into assistant message and memory writes
    const assistantContent: Array<{
      type: string;
      text?: string;
      id?: string;
      name?: string;
      args?: unknown;
    }> = [];

    for (const f of turnFacts) {
      assistantContent.push({
        type: "text",
        text: `Noting fact [${f.token}]: ${f.text}`,
      });

      events.push(
        makeEvent("tool.completed", {
          callId: `call_turn_${turn}_${f.id}`,
          name: "memory_write",
          content: f.text,
          output: {
            id: `mf_${f.token}`,
            status: "accepted",
            text: f.text,
          },
          durationMs: 15,
        }),
      );
    }

    events.push(
      makeEvent("assistant.message", {
        content: assistantContent,
      }),
    );

    // 4. File mutating tool writes
    const touchedFile = filesChanged[(turn - 1) % filesChanged.length] ?? "src/index.ts";
    events.push(
      makeEvent("tool.completed", {
        callId: `call_write_${turn}`,
        name: "write_file",
        content: { path: touchedFile, bytesWritten: 120 },
        durationMs: 20,
      }),
    );

    // 5. todo_write tool updates plan
    events.push(
      makeEvent("tool.completed", {
        callId: `call_todo_${turn}`,
        name: "todo_write",
        content: {
          plan: [
            {
              id: "task_1",
              title: "Design architecture and constraints",
              status: "done",
              evidence: [],
            },
            {
              id: "task_2",
              title: "Implement core token routines",
              status: "in_progress",
              evidence: [],
            },
            { id: "task_3", title: "Verify with full test suite", status: "pending", evidence: [] },
          ],
        },
        durationMs: 10,
      }),
    );

    // 6. Ledger projected event
    events.push(
      makeEvent("ledger.projected", {
        turn,
        filesChanged: filesChanged.slice(
          0,
          Math.min(filesChanged.length, Math.floor(turn / 2) + 2),
        ),
        checksStatus: turn % 3 === 0 ? "failing" : "passing",
        openQuestions: [facts[4]?.text ?? ""],
        decisions: [facts[0]?.text ?? ""],
      }),
    );

    // 7. Noise / filler reads to simulate large token volume
    for (let noise = 0; noise < 4; noise++) {
      const filePath = filesChanged[noise % filesChanged.length] ?? "src/index.ts";
      events.push(
        makeEvent("tool.completed", {
          callId: `call_read_${turn}_${noise}`,
          name: "read_file",
          content:
            `// Source code chunk for ${filePath} in turn ${turn}\nexport const chunk_${noise} = "filler data to simulate large codebase token volume ${fiboNoise(noise)}";\n`.repeat(
              10,
            ),
          durationMs: 5,
        }),
      );
    }

    // 7. Turn completed
    events.push(
      makeEvent("turn.completed", {
        turnId: `turn_${turn}`,
        status: "done",
      }),
    );
  }

  return {
    sessionId,
    facts,
    events,
    filesChanged,
  };
}

function fiboNoise(n: number): string {
  let a = 1;
  let b = 1;
  for (let i = 0; i < n; i++) {
    const c = a + b;
    a = b;
    b = c;
  }
  return `hash_${a.toString(16)}`;
}
