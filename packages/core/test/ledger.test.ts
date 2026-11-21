import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  applyEventToLedger,
  computeFilesVersion,
  foldLedger,
  getFilesChangedList,
  isCheckStale,
  renderLedgerMarkdown,
} from "@rylow/core";
import {
  createEmptyTaskLedger,
  generateEventId,
  generateSessionId,
  type PlanItem,
  type RylowEvent,
} from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("Task Ledger Projections & todo_write (M2-T01)", () => {
  let tmpDir: string;
  const sessionId = generateSessionId();

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-ledger-test-"));
  });

  afterEach(async () => {
    try {
      await fs.rm(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup locks
    }
  });

  function makeEvent<T extends RylowEvent["type"]>(
    type: T,
    data: unknown,
    ts = new Date().toISOString(),
  ): RylowEvent {
    return {
      id: generateEventId(),
      type,
      session: sessionId,
      ts,
      data,
    } as unknown as RylowEvent;
  }

  it("projects user objective and updates plan on todo_write", () => {
    const events: RylowEvent[] = [
      makeEvent("session.started", {
        sessionId,
        projectId: "proj_1",
        cwd: tmpDir,
        model: "test-model",
      }),
      makeEvent("user.message", {
        text: "Refactor database authentication and add integration tests",
      }),
      makeEvent("tool.completed", {
        callId: "call_1",
        name: "todo_write",
        ok: true,
        content: {
          updatedCount: 3,
          plan: [
            {
              id: "t1",
              title: "Audit existing credentials storage",
              status: "done",
              acceptance: "Keyring and file fallback verified",
              evidence: ["evt_01"],
            },
            {
              id: "t2",
              title: "Implement token refresh loop",
              status: "in_progress",
              acceptance: "OAuth tokens refresh before expiry",
            },
            {
              id: "t3",
              title: "Add offline integration tests",
              status: "pending",
              acceptance: "100% test pass rate",
            },
          ] satisfies PlanItem[],
        },
      }),
    ];

    const ledger = foldLedger(events, { workspaceRoot: tmpDir });

    expect(ledger.objective).toBe("Refactor database authentication and add integration tests");
    expect(ledger.plan).toHaveLength(3);
    expect(ledger.plan[0]).toEqual({
      id: "t1",
      title: "Audit existing credentials storage",
      status: "done",
      acceptance: "Keyring and file fallback verified",
      evidence: ["evt_01"],
    });
    expect(ledger.plan[1]?.status).toBe("in_progress");
    expect(ledger.plan[2]?.status).toBe("pending");
    expect(ledger.version).toBe(2);
  });

  it("tracks deterministic filesChanged operations and checkpoints", () => {
    const events: RylowEvent[] = [
      makeEvent("checkpoint.created", {
        checkpointId: "cp_1",
        gitCommitSha: "abc1234",
        description: "Initial baseline checkpoint",
      }),
      makeEvent("tool.completed", {
        callId: "call_1",
        name: "write_file",
        ok: true,
        content: {
          path: path.join(tmpDir, "src/auth.ts"),
          created: true,
          bytes: 120,
        },
      }),
      makeEvent("tool.completed", {
        callId: "call_2",
        name: "edit_file",
        ok: true,
        content: {
          path: "src/auth.ts",
          applied: 1,
        },
      }),
      makeEvent("tool.completed", {
        callId: "call_3",
        name: "apply_patch",
        ok: true,
        content: {
          path: "src/config.ts",
          applied: 1,
        },
      }),
      makeEvent("tool.completed", {
        callId: "call_4",
        name: "move_path",
        ok: true,
        content: {
          from: "src/config.ts",
          to: "src/settings.ts",
        },
      }),
      makeEvent("tool.completed", {
        callId: "call_5",
        name: "delete_path",
        ok: true,
        content: {
          path: "src/legacy.ts",
          files: 1,
        },
      }),
    ];

    const ledger = foldLedger(events, { workspaceRoot: tmpDir });

    const changedPaths = getFilesChangedList(ledger);
    expect(changedPaths).toContain("src/auth.ts");
    expect(changedPaths).toContain("src/config.ts");
    expect(changedPaths).toContain("src/settings.ts");
    expect(changedPaths).toContain("src/legacy.ts");

    const authFile = ledger.filesChanged.find((f) => f.path === "src/auth.ts");
    expect(authFile?.ops).toEqual(["create", "edit"]);
    expect(authFile?.checkpoint).toBe("cp_1");

    const legacyFile = ledger.filesChanged.find((f) => f.path === "src/legacy.ts");
    expect(legacyFile?.ops).toContain("delete");
  });

  it("records command digests, checks, and detects staleness on file change", () => {
    const events: RylowEvent[] = [
      makeEvent("tool.completed", {
        callId: "call_shell",
        name: "shell",
        ok: true,
        content: {
          command: "npm test",
          exitCode: 0,
          durationMs: 420,
          stdout: "PASS test/auth.test.ts\n5 passed\nAll suites passed cleanly.",
        },
      }),
      makeEvent("tool.completed", {
        callId: "call_file_1",
        name: "write_file",
        ok: true,
        content: { path: "src/index.ts", created: true },
      }),
      makeEvent("tool.completed", {
        callId: "call_check",
        name: "run_check",
        ok: true,
        content: {
          kind: "test",
          command: "vitest run",
          status: "pass",
          failing: [],
        },
      }),
    ];

    const ledger = foldLedger(events, { workspaceRoot: tmpDir });

    // Verify commands
    expect(ledger.commands).toHaveLength(1);
    expect(ledger.commands[0]?.cmd).toBe("npm test");
    expect(ledger.commands[0]?.durationMs).toBe(420);
    expect(ledger.commands[0]?.outputDigest).toContain("PASS test/auth.test.ts");

    // Verify checks
    expect(ledger.checks).toHaveLength(1);
    const check = ledger.checks[0];
    expect(check).toBeDefined();
    if (!check) throw new Error("Check not found");
    expect(check.status).toBe("pass");
    const initialFilesVer = computeFilesVersion(ledger.filesChanged);
    expect(check.atFilesVersion).toBe(initialFilesVer);
    expect(isCheckStale(check, initialFilesVer)).toBe(false);

    // Modify another file and verify that the check is flagged stale
    applyEventToLedger(
      ledger,
      makeEvent("tool.completed", {
        callId: "call_file_2",
        name: "edit_file",
        ok: true,
        content: { path: "src/utils.ts", applied: 1 },
      }),
      tmpDir,
    );

    const newFilesVer = computeFilesVersion(ledger.filesChanged);
    expect(newFilesVer).not.toBe(initialFilesVer);
    expect(isCheckStale(check, newFilesVer)).toBe(true);
  });

  it("renders ledger accurately into compact Markdown", () => {
    const ledger = createEmptyTaskLedger("Build beautiful CLI");
    ledger.plan = [
      {
        id: "t1",
        title: "Setup TUI renderer",
        status: "done",
        acceptance: "ANSI modes pass",
        evidence: ["evt_01"],
      },
      {
        id: "t2",
        title: "Add approval dialogs",
        status: "in_progress",
      },
      {
        id: "t3",
        title: "Fix path jail traversal",
        status: "blocked",
      },
    ];
    ledger.filesChanged = [
      {
        path: "src/tui.ts",
        ops: ["create", "edit"],
        lastEvent: "evt_10",
        checkpoint: "cp_0",
        symbols: [],
      },
    ];
    ledger.checks = [
      {
        kind: "test",
        command: "npm test",
        status: "pass",
        failing: [],
        event: "evt_11",
        atFilesVersion: computeFilesVersion(ledger.filesChanged),
      },
    ];
    ledger.decisions = [
      {
        id: "DEC-1",
        text: "Use pure event fold",
        rationale: "Deterministic state reconstruction",
        source: ["evt_12"],
      },
    ];

    const markdown = renderLedgerMarkdown(ledger);

    expect(markdown).toContain("# Task Ledger");
    expect(markdown).toContain("**Objective:** Build beautiful CLI");
    expect(markdown).toContain("- [x] **t1**: Setup TUI renderer");
    expect(markdown).toContain("- [>] **t2**: Add approval dialogs");
    expect(markdown).toContain("- [!] **t3**: Fix path jail traversal");
    expect(markdown).toContain("## Files Changed (1)");
    expect(markdown).toContain("`src/tui.ts` (create, edit)");
    expect(markdown).toContain("## Checks (1)");
    expect(markdown).toContain("test: `npm test` -> **pass**");
    expect(markdown).toContain("## Decisions");
    expect(markdown).toContain("**DEC-1**: Use pure event fold");
  });

  it("aligns ledger file list exactly with git diff --name-only", async () => {
    // 1. Initialize git repo in tmpDir
    execFileSync("git", ["init", "-b", "main"], { cwd: tmpDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Rylow Test"], { cwd: tmpDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@rylow.local"], {
      cwd: tmpDir,
      stdio: "ignore",
    });

    // 2. Commit initial files
    await fs.mkdir(path.join(tmpDir, "src"), { recursive: true });
    await fs.writeFile(path.join(tmpDir, "src/app.ts"), "const a = 1;\n");
    await fs.writeFile(path.join(tmpDir, "README.md"), "# Initial\n");
    execFileSync("git", ["add", "."], { cwd: tmpDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "initial commit", "--allow-empty"], {
      cwd: tmpDir,
      stdio: "ignore",
    });

    // 3. Make real changes in workspace (edit app.ts, add utils.ts, delete README.md)
    await fs.appendFile(path.join(tmpDir, "src/app.ts"), "const b = 2;\n");
    await fs.writeFile(path.join(tmpDir, "src/utils.ts"), "export const c = 3;\n");
    await fs.rm(path.join(tmpDir, "README.md"));

    // 4. Run git diff --name-only against HEAD
    execFileSync("git", ["add", "src/utils.ts", "src/app.ts", "README.md"], {
      cwd: tmpDir,
      stdio: "ignore",
    });
    const gitDiffOutput = execFileSync("git", ["diff", "--name-only", "--cached", "HEAD"], {
      cwd: tmpDir,
      encoding: "utf-8",
    })
      .trim()
      .split(/\r?\n/)
      .map((p) => p.replace(/\\/g, "/"))
      .sort();

    // 5. Build corresponding event stream for foldLedger
    const events: RylowEvent[] = [
      makeEvent("tool.completed", {
        callId: "call_edit",
        name: "edit_file",
        ok: true,
        content: { path: "src/app.ts", applied: 1 },
      }),
      makeEvent("tool.completed", {
        callId: "call_write",
        name: "write_file",
        ok: true,
        content: { path: "src/utils.ts", created: true },
      }),
      makeEvent("tool.completed", {
        callId: "call_del",
        name: "delete_path",
        ok: true,
        content: { path: "README.md", files: 1 },
      }),
    ];

    const ledger = foldLedger(events, { workspaceRoot: tmpDir });
    const ledgerFiles = getFilesChangedList(ledger);

    // 6. Assert exact equivalence between ledger files and git diff --name-only
    expect(ledgerFiles).toEqual(gitDiffOutput);
  });
});
