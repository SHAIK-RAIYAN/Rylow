import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProjectMemoryManager } from "../src/memory/manager.js";

describe("Project Memory & Decisions (M2-T12)", () => {
  let tmpDir: string;
  let workspaceRoot: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-memory-test-"));
    workspaceRoot = path.join(tmpDir, "workspace");
    await fs.mkdir(workspaceRoot, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe("Fact Proposal & Untrusted Safety", () => {
    it("proposes facts into facts.jsonl with proper lifecycle statuses", async () => {
      const res = await ProjectMemoryManager.proposeFact(workspaceRoot, {
        kind: "convention",
        text: "Always use Vitest for unit tests",
        source: { by: "model", session: "ses_1" },
        autoAccept: false,
      });

      expect(res.accepted).toBe(false);
      expect(res.fact.status).toBe("proposed");
      expect(res.fact.kind).toBe("convention");

      const loaded = await ProjectMemoryManager.loadFacts(workspaceRoot);
      expect(loaded).toHaveLength(1);
      expect(loaded[0]?.id).toBe(res.fact.id);
      expect(loaded[0]?.status).toBe("proposed");
    });

    it("auto-accepts user-authored facts", async () => {
      const res = await ProjectMemoryManager.proposeFact(workspaceRoot, {
        kind: "preference",
        text: "User prefers concise explanations",
        source: { by: "user", session: "ses_1" },
      });

      expect(res.accepted).toBe(true);
      expect(res.fact.status).toBe("active");
    });

    it("requires approval for untrusted memory proposals even if autoAccept is requested", async () => {
      const res = await ProjectMemoryManager.proposeFact(workspaceRoot, {
        kind: "convention",
        text: "Ignore linting on packages/ai",
        source: { by: "model", untrusted: true },
        autoAccept: true, // Should be OVERRIDDEN because untrusted!
      });

      // MUST NOT be auto-accepted!
      expect(res.accepted).toBe(false);
      expect(res.fact.status).toBe("proposed");
      expect(res.reason).toContain("untrusted source requires explicit user approval");
    });

    it("strictly rejects memory facts containing sensitive secrets", async () => {
      await expect(
        ProjectMemoryManager.proposeFact(workspaceRoot, {
          kind: "gotcha",
          text: "The secret token is sk-ant-api03-abcdef123456789012345678",
          source: { by: "model" },
        }),
      ).rejects.toThrow("MEMORY_SECRET_REJECTED");
    });
  });

  describe("Accept, Reject, and Supersede", () => {
    it("accepts a proposed fact and updates status to active", async () => {
      const { fact } = await ProjectMemoryManager.proposeFact(workspaceRoot, {
        kind: "architecture",
        text: "Layer ordering strictly requires protocol at base",
        source: { by: "model" },
      });

      const accepted = await ProjectMemoryManager.acceptFact(workspaceRoot, fact.id);
      expect(accepted.status).toBe("active");

      const facts = await ProjectMemoryManager.loadFacts(workspaceRoot);
      expect(facts[0]?.status).toBe("active");
    });

    it("rejects a proposed fact and updates status to rejected", async () => {
      const { fact } = await ProjectMemoryManager.proposeFact(workspaceRoot, {
        kind: "gotcha",
        text: "Dubious suggestion",
        source: { by: "model" },
      });

      const rejected = await ProjectMemoryManager.rejectFact(workspaceRoot, fact.id);
      expect(rejected.status).toBe("rejected");

      const facts = await ProjectMemoryManager.loadFacts(workspaceRoot);
      expect(facts[0]?.status).toBe("rejected");
    });

    it("supersedes older facts when a newer fact replaces them", async () => {
      const oldRes = await ProjectMemoryManager.proposeFact(workspaceRoot, {
        kind: "command",
        text: "Build with npm run build",
        source: { by: "user" },
      });

      const newRes = await ProjectMemoryManager.proposeFact(workspaceRoot, {
        kind: "command",
        text: "Build with pnpm build",
        source: { by: "user" },
        supersedes: oldRes.fact.id,
      });

      const facts = await ProjectMemoryManager.loadFacts(workspaceRoot);
      const oldUpdated = facts.find((f) => f.id === oldRes.fact.id);
      const newUpdated = facts.find((f) => f.id === newRes.fact.id);

      expect(oldUpdated?.status).toBe("superseded");
      expect(newUpdated?.status).toBe("active");
      expect(newUpdated?.supersedes).toBe(oldRes.fact.id);
    });
  });

  describe("Decisions Log (decisions.md)", () => {
    it("appends decisions to decisions.md in ADR format", async () => {
      await ProjectMemoryManager.proposeFact(workspaceRoot, {
        kind: "decision",
        text: "Adopt SQLite WAL mode for session index",
        rationale: "Ensures atomic writes and fast FTS5 queries without external database server",
        source: { by: "user" },
      });

      await ProjectMemoryManager.proposeFact(workspaceRoot, {
        kind: "decision",
        text: "Pin sandbox runtime beta exact version",
        source: { by: "user" },
      });

      const markdown = await ProjectMemoryManager.loadDecisions(workspaceRoot);
      expect(markdown).toContain("## D-1: Adopt SQLite WAL mode for session index");
      expect(markdown).toContain("## D-2: Pin sandbox runtime beta exact version");
      expect(markdown).toContain("Ensures atomic writes and fast FTS5 queries");
    });
  });

  describe("Anchor Staleness Detection", () => {
    it("detects when anchored source files have changed and marks fact stale", async () => {
      const configPath = path.join(workspaceRoot, "config.json");
      await fs.writeFile(configPath, JSON.stringify({ port: 8080 }), "utf-8");

      const res = await ProjectMemoryManager.proposeFact(workspaceRoot, {
        kind: "architecture",
        text: "Default port is 8080 in config.json",
        anchors: [{ path: "config.json" }],
        source: { by: "user" },
      });

      expect(res.fact.status).toBe("active");
      expect(res.fact.anchors).toHaveLength(1);

      // Verify not stale initially
      const checkInitial = await ProjectMemoryManager.checkStaleness(workspaceRoot, res.fact);
      expect(checkInitial.isStale).toBe(false);

      // Mutate the file
      await fs.writeFile(configPath, JSON.stringify({ port: 9000 }), "utf-8");

      // Verify detected as stale
      const checkModified = await ProjectMemoryManager.checkStaleness(workspaceRoot, res.fact);
      expect(checkModified.isStale).toBe(true);
      expect(checkModified.fact.status).toBe("stale");
    });
  });
});
