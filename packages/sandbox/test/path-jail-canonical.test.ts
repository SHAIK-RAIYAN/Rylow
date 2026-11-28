import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalWorkspaceRoot, isWithin, resolveInJail } from "../src/path-jail.js";

describe("Path Jail Canonical Workspace Root (P00-T02)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors on Windows
      }
    }
    tempDirs.length = 0;
  });

  it("allows files when workspaceRoot is a symlink or junction", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-jail-canon-"));
    tempDirs.push(base);

    const realDir = path.join(base, "real-workspace");
    const linkDir = path.join(base, "link-workspace");
    fs.mkdirSync(realDir, { recursive: true });
    fs.writeFileSync(path.join(realDir, "a.txt"), "hello", "utf8");

    const linkType = process.platform === "win32" ? "junction" : "dir";
    fs.symlinkSync(realDir, linkDir, linkType);

    const res = resolveInJail("a.txt", { workspaceRoot: linkDir });
    expect(res.valid).toBe(true);
    expect(res.inJail).toBe(true);
    expect(res.resolvedPath).toBe(path.join(canonicalWorkspaceRoot(linkDir), "a.txt"));
  });

  it("allows a file literally named ..foo inside the workspace", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-jail-dotdot-"));
    tempDirs.push(root);

    fs.writeFileSync(path.join(root, "..foo"), "ok", "utf8");

    expect(isWithin(root, path.join(root, "..foo"))).toBe(true);
    const res = resolveInJail("..foo", { workspaceRoot: root });
    expect(res.valid).toBe(true);
    expect(res.inJail).toBe(true);
  });

  it("still rejects ../outside.txt traversal outside the workspace", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-jail-escape-"));
    tempDirs.push(base);

    const root = path.join(base, "ws");
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(base, "outside.txt"), "secret", "utf8");

    expect(isWithin(root, path.join(base, "outside.txt"))).toBe(false);
    const res = resolveInJail("../outside.txt", { workspaceRoot: root });
    expect(res.valid).toBe(false);
    expect(res.inJail).toBe(false);
  });
});
