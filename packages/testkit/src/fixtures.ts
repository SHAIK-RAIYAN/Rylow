import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export interface FixtureOptions {
  git?: boolean;
  destination?: string;
  sourceDir?: string;
}

export interface FixtureRepo {
  root: string;
  commitSha?: string | undefined;
  cleanup: () => void;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Creates an isolated temp fixture directory, optionally initializing git with deterministic author/date
 */
export function createFixture(name: string, options: FixtureOptions = {}): FixtureRepo {
  const root =
    options.destination ?? fs.mkdtempSync(path.join(os.tmpdir(), `rylow-fixture-${name}-`));

  // Determine source fixture directory if bundled
  const defaultSource = path.resolve(__dirname, "../fixtures/repos", name);
  const source = options.sourceDir ?? defaultSource;

  if (fs.existsSync(source)) {
    fs.cpSync(source, root, { recursive: true });
  }

  let commitSha: string | undefined;

  if (options.git) {
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: "Rylow Testkit",
      GIT_AUTHOR_EMAIL: "test@rylow.dev",
      GIT_AUTHOR_DATE: "2026-11-15T00:00:00Z",
      GIT_COMMITTER_NAME: "Rylow Testkit",
      GIT_COMMITTER_EMAIL: "test@rylow.dev",
      GIT_COMMITTER_DATE: "2026-11-15T00:00:00Z",
    };

    execFileSync("git", ["init"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Rylow Testkit"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@rylow.dev"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["add", "-A"], { cwd: root, stdio: "ignore" });
    execFileSync(
      "git",
      ["commit", "--allow-empty", "-m", `feat: initial commit for ${name}`, "--no-gpg-sign"],
      {
        cwd: root,
        env: gitEnv,
        stdio: "ignore",
      },
    );

    commitSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf-8" }).trim();
  }

  const cleanup = () => {
    try {
      if (fs.existsSync(root)) {
        fs.rmSync(root, { recursive: true, force: true });
      }
    } catch {
      // Ignore cleanup error on Windows file locks
    }
  };

  return { root, commitSha, cleanup };
}
