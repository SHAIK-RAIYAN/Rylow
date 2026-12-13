import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { canonicalWorkspaceRoot, isWithin, openInJail, resolveInJail } from "../src/path-jail.js";

describe("Path jail canonical workspace root (P00-T02)", () => {
  let baseDir: string;
  let realWs: string;
  let linkWs: string;

  beforeEach(() => {
    // Intentionally use the raw (possibly 8.3 short / symlinked) tmpdir path.
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-jail-canon-"));
    realWs = path.join(baseDir, "real-ws");
    fs.mkdirSync(realWs);
    fs.writeFileSync(path.join(realWs, "a.txt"), "hello");
    fs.writeFileSync(path.join(realWs, "..foo"), "dotdot-prefixed name");
    fs.writeFileSync(path.join(baseDir, "outside.txt"), "secret");
    linkWs = path.join(baseDir, "link-ws");
    fs.symlinkSync(realWs, linkWs, process.platform === "win32" ? "junction" : "dir");
  });

  afterEach(() => {
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  it("accepts files when workspaceRoot is a symlink/junction to the real dir", () => {
    const res = resolveInJail("a.txt", { workspaceRoot: linkWs });
    expect(res.error).toBeUndefined();
    expect(res.valid).toBe(true);
    expect(res.inJail).toBe(true);
    expect(res.resolvedPath).toBe(path.join(canonicalWorkspaceRoot(realWs), "a.txt"));
  });

  it("accepts files when workspaceRoot is the raw os.tmpdir() path (8.3 / /var symlink)", () => {
    const res = resolveInJail("a.txt", { workspaceRoot: realWs });
    expect(res.valid).toBe(true);
    expect(res.inJail).toBe(true);
  });

  it("accepts non-existent targets under a linked workspace", () => {
    const res = resolveInJail("new/dir/file.ts", { workspaceRoot: linkWs });
    expect(res.valid).toBe(true);
    expect(res.inJail).toBe(true);
  });

  it("canonicalizes a not-yet-existing workspace root via its nearest existing ancestor", () => {
    const missingWs = path.join(linkWs, "not-created-yet");
    const res = resolveInJail("inside.txt", { workspaceRoot: missingWs });
    expect(res.valid).toBe(true);
    expect(res.inJail).toBe(true);
    expect(resolveInJail("../../outside.txt", { workspaceRoot: missingWs }).valid).toBe(false);
  });

  it("treats a child literally named '..foo' as inside the jail", () => {
    const res = resolveInJail("..foo", { workspaceRoot: linkWs });
    expect(res.valid).toBe(true);
    expect(res.inJail).toBe(true);
    expect(isWithin(realWs, path.join(realWs, "..foo"))).toBe(true);
  });

  it("still rejects ../ traversal (security regression)", () => {
    for (const ws of [linkWs, realWs]) {
      const res = resolveInJail("../outside.txt", { workspaceRoot: ws });
      expect(res.valid).toBe(false);
      expect(res.inJail).toBe(false);
      expect(res.error).toMatch(/escapes the workspace jail/);
    }
    expect(isWithin(realWs, path.join(realWs, ".."))).toBe(false);
    expect(isWithin(realWs, path.join(baseDir, "outside.txt"))).toBe(false);
  });

  it("still rejects absolute paths outside the jail", () => {
    const res = resolveInJail(path.join(baseDir, "outside.txt"), { workspaceRoot: linkWs });
    expect(res.valid).toBe(false);
  });

  it("canonicalizes additionalDirectories", () => {
    const extraReal = path.join(baseDir, "extra-real");
    fs.mkdirSync(extraReal);
    fs.writeFileSync(path.join(extraReal, "x.txt"), "x");
    const extraLink = path.join(baseDir, "extra-link");
    fs.symlinkSync(extraReal, extraLink, process.platform === "win32" ? "junction" : "dir");
    const res = resolveInJail(path.join(extraLink, "x.txt"), {
      workspaceRoot: linkWs,
      additionalDirectories: [extraLink],
    });
    expect(res.valid).toBe(true);
    expect(res.inJail).toBe(true);
  });

  it("openInJail works through a linked workspace root", async () => {
    const handle = await openInJail("a.txt", "r", { workspaceRoot: linkWs });
    try {
      const buf = await handle.readFile({ encoding: "utf8" });
      expect(buf).toBe("hello");
    } finally {
      await handle.close();
    }
  });
});
