import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyPatchContract, executeApplyPatch } from "../src/fs/apply-patch.js";
import { executeDeletePath } from "../src/fs/delete-path.js";
import { executeMovePath, movePathContract } from "../src/fs/move-path.js";
import { executeReadFile } from "../src/fs/read-file.js";
import { ReadTracker } from "../src/fs/read-tracker.js";

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-fs-hard-"));
  root = await fs.realpath(root);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function write(rel: string, content: string): Promise<void> {
  const abs = path.join(root, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, "utf8");
}

async function symlinkOrSkip(target: string, link: string): Promise<boolean> {
  try {
    await fs.symlink(target, link, "file");
    return true;
  } catch {
    return false; // no symlink privilege (Windows without developer mode)
  }
}

describe("move_path hardening", () => {
  it("cannot move a directory onto .rylow (TOOLS-MOVE-01)", async () => {
    await write(".rylow/settings.json", '{"safe":true}');
    await write("evil/settings.json", '{"evil":true}');
    const res = await executeMovePath({ from: "evil", to: ".rylow", overwrite: true }, root, {
      readTracker: new ReadTracker(),
    });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("PROTECTED_PATH");
    expect(await fs.readFile(path.join(root, ".rylow", "settings.json"), "utf8")).toBe(
      '{"safe":true}',
    );
  });

  it("overwrite is R3 and trashes the old destination (TOOLS-MOVE-02)", async () => {
    expect(movePathContract.riskOf?.({ from: "a", to: "b", overwrite: true })).toBe("R3");
    expect(movePathContract.riskOf?.({ from: "a", to: "b", overwrite: false })).toBe("R1");
    await write("a.txt", "new");
    await write("b.txt", "old");
    const tracker = new ReadTracker();
    // an unread destination is refused
    const unread = await executeMovePath({ from: "a.txt", to: "b.txt", overwrite: true }, root, {
      readTracker: tracker,
    });
    expect(unread.ok).toBe(false);
    expect(unread.code).toBe("NOT_READ");
    await executeReadFile({ path: "b.txt" }, root, { readTracker: tracker });
    // a destination that changed after the read is refused
    await fs.writeFile(path.join(root, "b.txt"), "changed");
    const stale = await executeMovePath({ from: "a.txt", to: "b.txt", overwrite: true }, root, {
      readTracker: tracker,
    });
    expect(stale.code).toBe("STALE_READ");
    await fs.writeFile(path.join(root, "b.txt"), "old");
    await executeReadFile({ path: "b.txt" }, root, { readTracker: tracker });
    const res = await executeMovePath({ from: "a.txt", to: "b.txt", overwrite: true }, root, {
      readTracker: tracker,
    });
    expect(res.ok).toBe(true);
    expect(res.data?.replacedTrashedTo).toBeDefined();
    expect(await fs.readFile(path.join(root, "b.txt"), "utf8")).toBe("new");
    const trashed = await fs.readFile(path.join(root, res.data?.replacedTrashedTo ?? ""), "utf8");
    expect(trashed).toBe("old");
  });

  it("refuses to move a directory into itself", async () => {
    await write("d/f.txt", "x");
    const res = await executeMovePath({ from: "d", to: "d/sub", overwrite: false }, root, {
      readTracker: new ReadTracker(),
    });
    expect(res.ok).toBe(false);
    expect(await fs.readFile(path.join(root, "d", "f.txt"), "utf8")).toBe("x");
  });

  it("does not copy on a non-EXDEV failure (TOOLS-FS-03)", async () => {
    await write("d/f.txt", "x");
    const res = await executeMovePath({ from: "d", to: "d/sub/inner", overwrite: false }, root, {
      readTracker: new ReadTracker(),
    });
    expect(res.ok).toBe(false);
    await expect(fs.access(path.join(root, "d", "sub", "inner", "f.txt"))).rejects.toThrow();
  });

  it("applies a case-only rename with the requested casing (TOOLS-FS-02)", async () => {
    await write("foo.ts", "x");
    const res = await executeMovePath({ from: "foo.ts", to: "Foo.ts", overwrite: false }, root, {
      readTracker: new ReadTracker(),
    });
    expect(res.ok).toBe(true);
    const names = await fs.readdir(root);
    expect(names).toContain("Foo.ts");
    expect(names).not.toContain("foo.ts");
  });

  it("moves a symlink as a link, not its target (TOOLS-FS-01)", async () => {
    await write("prod.json", "{}");
    if (!(await symlinkOrSkip("prod.json", path.join(root, "current.json")))) return;
    const res = await executeMovePath(
      { from: "current.json", to: "moved.json", overwrite: false },
      root,
      { readTracker: new ReadTracker() },
    );
    expect(res.ok).toBe(true);
    expect(await fs.readFile(path.join(root, "prod.json"), "utf8")).toBe("{}");
    expect((await fs.lstat(path.join(root, "moved.json"))).isSymbolicLink()).toBe(true);
  });
});

describe("delete_path hardening", () => {
  it("trashes a symlink, not its target (TOOLS-FS-01)", async () => {
    await write("prod.json", "{}");
    if (!(await symlinkOrSkip("prod.json", path.join(root, "current.json")))) return;
    const res = await executeDeletePath({ path: "current.json", recursive: false }, root, {
      readTracker: new ReadTracker(),
    });
    expect(res.ok).toBe(true);
    expect(await fs.readFile(path.join(root, "prod.json"), "utf8")).toBe("{}");
    await expect(fs.lstat(path.join(root, "current.json"))).rejects.toThrow();
  });

  it("refuses .rylow itself", async () => {
    await write(".rylow/settings.json", "{}");
    const res = await executeDeletePath({ path: ".rylow", recursive: true }, root, {
      readTracker: new ReadTracker(),
    });
    expect(res.ok).toBe(false);
  });

  it("stops counting past the 200 file limit (TOOLS-DEL-01)", async () => {
    for (let i = 0; i < 210; i++) await write(`big/f${i}.txt`, "x");
    const res = await executeDeletePath({ path: "big", recursive: true }, root, {
      readTracker: new ReadTracker(),
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("exceeds safety limit");
  });
});

describe("apply_patch hardening", () => {
  async function readAll(tracker: ReadTracker, ...files: string[]): Promise<void> {
    for (const f of files) await executeReadFile({ path: f }, root, { readTracker: tracker });
  }

  it("fails when a counted hunk header understates its body (TOOLS-PATCH-01)", async () => {
    const tracker = new ReadTracker();
    await write("a.txt", "1\n2\n3\n4\n5\n");
    await readAll(tracker, "a.txt");
    const patch = [
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1,3 +1,3 @@",
      " 1",
      "-2",
      "+two",
      " 3",
      "-4",
      "+four",
    ].join("\n");
    const res = await executeApplyPatch({ patch }, root, { readTracker: tracker });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("INVALID_PATCH");
    expect(await fs.readFile(path.join(root, "a.txt"), "utf8")).toBe("1\n2\n3\n4\n5\n");
  });

  it("delete needs a prior read and is R3 (TOOLS-PATCH-02)", async () => {
    const tracker = new ReadTracker();
    await write("gone.txt", "x\n");
    const patch = "*** Begin Patch\n*** Delete File: gone.txt\n*** End Patch";
    expect(applyPatchContract.riskOf?.({ patch, dryRun: false })).toBe("R3");
    const res = await executeApplyPatch({ patch }, root, { readTracker: tracker });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("NOT_READ");
    await fs.access(path.join(root, "gone.txt"));
  });

  it("accepts a heredoc wrapper", async () => {
    const tracker = new ReadTracker();
    await write("h.txt", "old\n");
    await readAll(tracker, "h.txt");
    const patch = [
      "apply_patch <<'EOF'",
      "*** Begin Patch",
      "*** Update File: h.txt",
      "@@",
      "-old",
      "+new",
      "*** End Patch",
      "EOF",
    ].join("\n");
    const res = await executeApplyPatch({ patch }, root, { readTracker: tracker });
    expect(res.ok).toBe(true);
    expect(await fs.readFile(path.join(root, "h.txt"), "utf8")).toBe("new\n");
  });

  it("matches curly quotes and re-indents added lines", async () => {
    const tracker = new ReadTracker();
    await write("q.py", "def f():\n    print(\u201Chi\u201D)\n    return 1\n");
    await readAll(tracker, "q.py");
    const patch = [
      "*** Begin Patch",
      "*** Update File: q.py",
      "@@",
      '-print("hi")',
      '+print("hello")',
      "+print(2)",
      "*** End Patch",
    ].join("\n");
    const res = await executeApplyPatch({ patch }, root, { readTracker: tracker });
    expect(res.ok).toBe(true);
    expect(await fs.readFile(path.join(root, "q.py"), "utf8")).toBe(
      'def f():\n    print("hello")\n    print(2)\n    return 1\n',
    );
  });
});
