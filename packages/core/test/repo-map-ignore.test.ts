import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RepoMapIndex, walkWorkspaceFiles } from "../src/context/repo-map.js";

describe("repo map honors per-directory .gitignore (P10-T07)", () => {
  let dir: string;
  const write = async (rel: string, body = "export const x = 1;\n") => {
    const full = path.join(dir, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, body);
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-rmi-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("applies nested .gitignore files, negation and secret exclusion", async () => {
    await write(".gitignore", "*.log\n");
    await write("src/keep.ts");
    await write("src/debug.log", "log");
    await write("pkg/.gitignore", "*.ts\n!keep-me.ts\n");
    await write("pkg/generated.ts");
    await write("pkg/keep-me.ts");
    await write("pkg/other.ts");
    await write(".env", "SECRET=1");
    const files = (await walkWorkspaceFiles(dir)).sort();
    expect(files).toContain("src/keep.ts");
    expect(files).toContain("pkg/keep-me.ts");
    expect(files).not.toContain("src/debug.log");
    expect(files).not.toContain("pkg/generated.ts");
    expect(files).not.toContain("pkg/other.ts");
    expect(files).not.toContain(".env");
  });

  it("a subdirectory map still obeys the ignore files above it", async () => {
    await write(".gitignore", "secret-notes.ts\n");
    await write("src/a.ts", "export function alpha() {}\n");
    await write("src/secret-notes.ts", "export function hidden() {}\n");
    const result = await new RepoMapIndex().buildRepoMap(dir, { path: "src", maxTokens: 1000 });
    expect(result.map).toContain("alpha");
    expect(result.map).not.toContain("hidden");
  });
});
