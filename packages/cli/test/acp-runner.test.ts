import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, StreamEvent } from "@rylow/ai";
import { WorkspaceTrustStore } from "@rylow/core";
import { canonicalWorkspaceRoot } from "@rylow/sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAcpTurnRunner } from "../src/commands/acp.js";

const client: ModelClient = {
  async *stream(): AsyncIterable<StreamEvent> {
    yield { type: "start", model: "m" };
    yield { type: "text.delta", text: "Hello from the agent" };
    yield {
      type: "end",
      stopReason: "end_turn",
      message: { role: "assistant", content: [{ type: "text", text: "Hello from the agent" }] },
    };
  },
};

describe("acp turn runner", () => {
  let home: string;
  let ws: string;
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-acp-home-"));
    ws = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-acp-ws-"));
    vi.stubEnv("RYLOW_HOME", home);
    await new WorkspaceTrustStore({ trustFilePath: path.join(home, "trust.json") }).trust(
      canonicalWorkspaceRoot(ws),
    );
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it("runs the real agent loop instead of echoing the prompt", async () => {
    const { runner, dispose } = createAcpTurnRunner(
      { env: { RYLOW_HOME: home } },
      { model: "mock/echo", modelClient: client },
    );
    const updates: string[] = [];
    const result = await runner("say hello please", {
      sessionId: "s1",
      cwd: ws,
      mode: "auto-edit",
      signal: new AbortController().signal,
      emitUpdate: (u) => {
        if (u.delta) updates.push(u.delta.text);
      },
      requestPermission: async () => ({ outcome: "rejected" }),
    });
    await dispose();
    expect(result.stopReason).toBe("end_turn");
    expect(updates.join("")).toContain("Hello from the agent");
    expect(updates.join("")).not.toContain("Processed:");
  });
});
