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
  // Real path: on Windows os.tmpdir() can be the 8.3 short form, which the path jail resolves differently.
  const root =
    options.destination ??
    fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `rylow-fixture-${name}-`)));

  // Determine source fixture directory if bundled
  const defaultSource = path.resolve(__dirname, "../fixtures/repos", name);
  const source = options.sourceDir ?? defaultSource;

  if (fs.existsSync(source)) {
    fs.cpSync(source, root, { recursive: true });
  }

  let commitSha: string | undefined;

  if (options.git) {
    // Ambient GIT_DIR / GIT_INDEX_FILE (set inside hooks) would point git at another repo.
    const baseEnv: NodeJS.ProcessEnv = { ...process.env };
    for (const key of Object.keys(baseEnv)) {
      if (key.startsWith("GIT_") && !key.startsWith("GIT_SSL")) delete baseEnv[key];
    }
    const gitEnv = {
      ...baseEnv,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Rylow Testkit",
      GIT_AUTHOR_EMAIL: "test@rylow.dev",
      GIT_AUTHOR_DATE: "2026-11-15T00:00:00Z",
      GIT_COMMITTER_NAME: "Rylow Testkit",
      GIT_COMMITTER_EMAIL: "test@rylow.dev",
      GIT_COMMITTER_DATE: "2026-11-15T00:00:00Z",
    };

    const git = (args: string[], encoding?: "utf-8") =>
      execFileSync("git", args, {
        cwd: root,
        env: gitEnv,
        timeout: 30_000,
        ...(encoding ? { encoding } : { stdio: "ignore" as const }),
      });
    git(["init"]);
    git(["config", "core.autocrlf", "false"]);
    git(["config", "user.name", "Rylow Testkit"]);
    git(["config", "user.email", "test@rylow.dev"]);
    git(["add", "-A"]);
    git([
      "commit",
      "--allow-empty",
      "--no-verify",
      "-m",
      `feat: initial commit for ${name}`,
      "--no-gpg-sign",
    ]);

    commitSha = String(git(["rev-parse", "HEAD"], "utf-8")).trim();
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
