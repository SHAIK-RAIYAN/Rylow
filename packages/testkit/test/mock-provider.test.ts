import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NormalizedRequest } from "@rylow/ai";
import { ErrorCode, RylowError } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import {
  createScriptedModelClient,
  loadScenario,
  parseScenario,
} from "../src/mock-provider/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function createDummyRequest(overrides: Partial<NormalizedRequest> = {}): NormalizedRequest {
  return {
    model: {
      id: "mock-model",
      name: "Mock Model",
      provider: "mock",
      family: "openai-chat",
      contextWindow: 32000,
      maxOutput: 4096,
      caps: { tools: true, parallelTools: true, reasoning: null },
    },
    system: [{ text: "You are Rylow." }],
    messages: [
      {
        id: "evt_1",
        role: "user",
        content: [{ type: "text", text: "Please fix the add function in math.ts" }],
      },
    ],
    tools: [
      { name: "read_file", description: "Read file", inputSchema: {} },
      { name: "edit_file", description: "Edit file", inputSchema: {} },
      { name: "run_check", description: "Run check", inputSchema: {} },
    ],
    toolChoice: "auto",
    maxOutputTokens: 2048,
    metadata: {
      sessionId: "ses_1",
      agentId: "agt_1",
      role: "main",
    },
    ...overrides,
  };
}

describe("Scripted Mock Provider (M0-T09)", () => {
  describe("Scenario Loading & Parsing", () => {
    it("loads and parses YAML scenario file", () => {
      const scenarioPath = path.resolve(__dirname, "../scenarios/edit-and-verify-basic.yaml");
      const scenario = loadScenario(scenarioPath);
      expect(scenario.id).toBe("edit-and-verify-basic");
      expect(scenario.turns).toBeDefined();
      expect(scenario.turns?.length).toBe(4);
    });

    it("throws on invalid scenario string", () => {
      expect(() => parseScenario("")).toThrow("Invalid scenario: root must be an object");
    });
  });

  describe("Scenario Playback (Strict Mode)", () => {
    it("replays multi-turn scenario in sequence", async () => {
      const scenarioPath = path.resolve(__dirname, "../scenarios/edit-and-verify-basic.yaml");
      const scenario = loadScenario(scenarioPath);
      const client = createScriptedModelClient(scenario);

      // Turn 1
      const req1 = createDummyRequest();
      const events1 = [];
      for await (const evt of client.stream(req1)) {
        events1.push(evt);
      }

      expect(events1[0]?.type).toBe("start");
      expect(
        events1.some((e) => e.type === "text.delta" && e.text.includes("look at the file")),
      ).toBe(true);
      const toolCallEnd = events1.find((e) => e.type === "tool_call.end");
      expect(toolCallEnd).toBeDefined();
      const end1 = events1.find((e) => e.type === "end");
      expect(end1?.type).toBe("end");
      if (end1?.type === "end") {
        expect(end1.stopReason).toBe("tool_use");
        expect(end1.message.content.some((b) => b.type === "tool_call")).toBe(true);
      }

      // Turn 2 with tool_result
      const req2 = createDummyRequest({
        messages: [
          ...req1.messages,
          {
            id: "evt_2",
            role: "assistant",
            content: [{ type: "tool_call", id: "call_1", name: "read_file", args: {} }],
          },
          {
            id: "evt_3",
            role: "tool",
            content: [
              {
                type: "tool_result",
                callId: "call_1",
                ok: true,
                untrusted: true,
                content: [{ type: "text", text: "export function add(a, b) { return a - b; }" }],
              },
            ],
          },
        ],
      });

      const events2 = [];
      for await (const evt of client.stream(req2)) {
        events2.push(evt);
      }
      const end2 = events2.find((e) => e.type === "end");
      expect(end2?.type).toBe("end");
      if (end2?.type === "end") {
        expect(end2.stopReason).toBe("tool_use");
      }

      // Turn 3
      const req3 = createDummyRequest();
      const events3 = [];
      for await (const evt of client.stream(req3)) {
        events3.push(evt);
      }

      // Turn 4
      const req4 = createDummyRequest({
        messages: [
          {
            id: "evt_tool",
            role: "tool",
            content: [
              {
                type: "tool_result",
                callId: "call_check",
                ok: true,
                untrusted: true,
                content: [{ type: "text", text: "all tests passed" }],
              },
            ],
          },
        ],
      });
      const events4 = [];
      for await (const evt of client.stream(req4)) {
        events4.push(evt);
      }
      const end4 = events4.find((e) => e.type === "end");
      if (end4?.type === "end") {
        expect(end4.stopReason).toBe("end_turn");
      }

      // Turn 5: script exhausted
      const req5 = createDummyRequest();
      const events5 = [];
      for await (const evt of client.stream(req5)) {
        events5.push(evt);
      }
      const text5 = events5.find((e) => e.type === "text.delta");
      if (text5?.type === "text.delta") {
        expect(text5.text).toBe("[mock: script exhausted]");
      }
    });
  });

  describe("Expectation Verification & Diffs", () => {
    it("fails when lastUserMessageContains expectation is not met", async () => {
      const scenario = parseScenario(`
turns:
  - expect:
      lastUserMessageContains: "specific instruction"
    respond:
      text: "ok"
`);
      const client = createScriptedModelClient(scenario);
      const req = createDummyRequest({
        messages: [
          {
            id: "evt_1",
            role: "user",
            content: [{ type: "text", text: "different instruction" }],
          },
        ],
      });

      await expect(async () => {
        for await (const _ of client.stream(req)) {
          // stream
        }
      }).rejects.toThrow(/Scenario expectation failed at turn 1.*specific instruction/);
    });

    it("fails when toolsOffered expectation is not met", async () => {
      const scenario = parseScenario(`
turns:
  - expect:
      toolsOffered: [required_tool_xyz]
    respond:
      text: "ok"
`);
      const client = createScriptedModelClient(scenario);
      const req = createDummyRequest({
        tools: [{ name: "read_file", description: "", inputSchema: {} }],
      });

      await expect(async () => {
        for await (const _ of client.stream(req)) {
          // stream
        }
      }).rejects.toThrow(/missing offered tools \[required_tool_xyz\]/);
    });

    it("fails when lastToolResult expectation is not met", async () => {
      const scenario = parseScenario(`
turns:
  - expect:
      lastToolResult:
        ok: true
        contains: "SUCCESS_TOKEN"
    respond:
      text: "ok"
`);
      const client = createScriptedModelClient(scenario);
      const req = createDummyRequest({
        messages: [
          {
            id: "evt_1",
            role: "tool",
            content: [
              {
                type: "tool_result",
                callId: "call_1",
                ok: false,
                untrusted: true,
                content: [{ type: "text", text: "FAILURE_TOKEN" }],
              },
            ],
          },
        ],
      });

      await expect(async () => {
        for await (const _ of client.stream(req)) {
          // stream
        }
      }).rejects.toThrow(/expected lastToolResult.ok = true, got false/);
    });
  });

  describe("Fault Injection", () => {
    it("injects http429 rate limit with retryAfterMs", async () => {
      const scenario = parseScenario(`
turns:
  - respond: { text: "ok" }
faults:
  - atTurn: 1
    kind: http429
    retryAfterMs: 2500
`);
      const client = createScriptedModelClient(scenario);
      const req = createDummyRequest();

      try {
        for await (const _ of client.stream(req)) {
          // consume
        }
        expect.unreachable("Should have thrown 429 error");
      } catch (err) {
        expect(err).toBeInstanceOf(RylowError);
        const rylowErr = err as RylowError;
        expect(rylowErr.code).toBe(ErrorCode.PROVIDER_RETRYABLE);
        expect(rylowErr.cause?.status).toBe(429);
        expect(rylowErr.detail).toContain("2500");
      }
    });

    it("injects disconnectMidStream fault", async () => {
      const scenario = parseScenario(`
turns:
  - respond: { text: "ok" }
faults:
  - atTurn: 1
    kind: disconnectMidStream
    afterEvents: 2
`);
      const client = createScriptedModelClient(scenario);
      const req = createDummyRequest();

      const yielded: string[] = [];
      try {
        for await (const evt of client.stream(req)) {
          yielded.push(evt.type);
        }
        expect.unreachable("Should have thrown disconnect error");
      } catch (err) {
        expect(yielded).toContain("start");
        expect(yielded).toContain("text.delta");
        expect(err).toBeInstanceOf(RylowError);
        expect((err as RylowError).code).toBe(ErrorCode.PROVIDER_STREAM_PARSE);
      }
    });

    it("injects malformedToolArgs fault", async () => {
      const scenario = parseScenario(`
turns:
  - respond: { text: "ok" }
faults:
  - atTurn: 1
    kind: malformedToolArgs
`);
      const client = createScriptedModelClient(scenario);
      const req = createDummyRequest();

      const events = [];
      for await (const evt of client.stream(req)) {
        events.push(evt);
      }

      const toolEnd = events.find((e) => e.type === "tool_call.end");
      expect(toolEnd).toBeDefined();
      if (toolEnd?.type === "tool_call.end") {
        expect(toolEnd.valid).toBe(false);
        expect(toolEnd.argsRaw).toContain("invalid_json");
      }
    });

    it("injects emptyResponse fault", async () => {
      const scenario = parseScenario(`
turns:
  - respond: { text: "ok" }
faults:
  - atTurn: 1
    kind: emptyResponse
`);
      const client = createScriptedModelClient(scenario);
      const req = createDummyRequest();

      const events = [];
      for await (const evt of client.stream(req)) {
        events.push(evt);
      }

      expect(events.length).toBe(2);
      expect(events[0]?.type).toBe("start");
      const end = events[1];
      expect(end?.type).toBe("end");
      if (end?.type === "end") {
        expect(end.message.content.length).toBe(0);
      }
    });
  });

  describe("Token Counting", () => {
    it("estimates token count", async () => {
      const scenario = parseScenario("turns: []");
      const client = createScriptedModelClient(scenario);
      const req = createDummyRequest();

      if (client.countTokens) {
        const count = await client.countTokens(req);
        expect(count).toBeGreaterThan(0);
      }
    });
  });
});
