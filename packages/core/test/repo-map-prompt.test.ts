import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/loop/agent-runner.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { ScriptedClient } from "./helpers/loop-harness.js";

describe("repo map in the system prompt (P10-T07)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-rmp-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function firstRequestSystem(repoMap?: () => Promise<string | undefined>) {
    const client = new ScriptedClient([{ text: "done" }]);
    const session = await SessionStore.create({ projectRoot: dir, baseDir: dir });
    await runAgent(
      { prompt: "hello", projectRoot: dir, session, model: "mock/model" },
      { modelClient: client, toolRegistry: new ToolRegistry(), repoMap },
    );
    await session.close();
    const req = client.requests[0];
    // The map is in the per-turn block (last text of the request), never in the cached system prefix.
    const tail = (req?.messages.at(-1)?.content ?? [])
      .map((b) => (b.type === "text" ? b.text : ""))
      .join("\n");
    expect(req?.system.map((b) => b.text).join("\n") ?? "").not.toContain("Repository map");
    return tail;
  }

  it("adds the map to the per-turn block when a provider returns one", async () => {
    const system = await firstRequestSystem(async () => "src/auth.ts\n  function login()");
    expect(system).toContain("Repository map");
    expect(system).toContain("function login()");
  });

  it("adds nothing for small repos or when the setting is off (no provider)", async () => {
    expect(await firstRequestSystem(async () => undefined)).not.toContain("Repository map");
    expect(await firstRequestSystem(undefined)).not.toContain("Repository map");
  });
});
