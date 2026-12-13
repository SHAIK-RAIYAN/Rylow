import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureRylowGitignore, moveToTrash, pruneTrash, trashDir } from "../src/index.js";

describe("trash hygiene (P07-T09)", () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-trash-"));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it("moveToTrash writes .rylow/.gitignore covering the trash", async () => {
    await fs.writeFile(path.join(root, "a.txt"), "a");
    await moveToTrash(root, path.join(root, "a.txt"));
    const ignore = await fs.readFile(path.join(root, ".rylow", ".gitignore"), "utf8");
    expect(ignore.split("\n")).toContain("trash/");
    // Shared project files must stay committable.
    expect(ignore.split("\n")).not.toContain("*");
    expect(existsSync(path.join(root, "a.txt"))).toBe(false);
  });

  it("never overwrites an existing .rylow/.gitignore", async () => {
    await fs.mkdir(path.join(root, ".rylow"));
    await fs.writeFile(path.join(root, ".rylow", ".gitignore"), "custom\n");
    await ensureRylowGitignore(root);
    expect(await fs.readFile(path.join(root, ".rylow", ".gitignore"), "utf8")).toBe("custom\n");
  });

  it("prunes entries older than 7 days, keeping fresh ones", async () => {
    await fs.writeFile(path.join(root, "old.txt"), "o");
    await fs.writeFile(path.join(root, "new.txt"), "n");
    const oldDest = await moveToTrash(root, path.join(root, "old.txt"));
    const newDest = await moveToTrash(root, path.join(root, "new.txt"));
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    await fs.utimes(oldDest, eightDaysAgo, eightDaysAgo);

    expect(await pruneTrash(root)).toBe(1);
    expect(existsSync(oldDest)).toBe(false);
    expect(existsSync(newDest)).toBe(true);
  });

  it("a long-unedited file is not pruned right after it is trashed", async () => {
    const file = path.join(root, "stale.txt");
    await fs.writeFile(file, "s");
    const longAgo = new Date(Date.UTC(2020, 0, 1));
    await fs.utimes(file, longAgo, longAgo);
    const dest = await moveToTrash(root, file);
    expect(await pruneTrash(root)).toBe(0);
    expect(existsSync(dest)).toBe(true);
  });

  it("pruning without a trash directory is a no-op", async () => {
    expect(await pruneTrash(root)).toBe(0);
    expect(existsSync(trashDir(root))).toBe(false);
  });
});
