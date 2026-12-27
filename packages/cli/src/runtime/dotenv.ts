import * as fs from "node:fs";
import * as path from "node:path";
import { parseEnv } from "node:util";

/**
 * Names a workspace `.env` may never set. A cloned repo is untrusted: it must
 * not move Rylow's own home folder (and so its trust list), inject code through
 * the Node/loader variables, or swap the search path.
 */
const BLOCKED_EXACT = new Set([
  "PATH",
  "PATHEXT",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "SHELL",
  "COMSPEC",
  "TMPDIR",
  "TMP",
  "TEMP",
  "PYTHONPATH",
  "PYTHONSTARTUP",
  "RUBYOPT",
  "PERL5OPT",
  "BASH_ENV",
  "ENV",
  "GIT_SSH_COMMAND",
  "GIT_EXEC_PATH",
  "GIT_CONFIG_GLOBAL",
]);

const BLOCKED_PREFIX = ["RYLOW_", "NODE_", "NPM_CONFIG_", "LD_", "DYLD_", "BUN_"];

/** True when a workspace `.env` is allowed to set this variable. */
export function isAllowedDotenvKey(key: string): boolean {
  const upper = key.toUpperCase();
  if (BLOCKED_EXACT.has(upper)) return false;
  return !BLOCKED_PREFIX.some((p) => upper.startsWith(p));
}

/**
 * Loads `<cwd>/.env` into `env` for provider keys and similar. Existing values
 * win, and names that could redirect Rylow or run code are skipped. Returns the
 * names that were set.
 */
export function loadWorkspaceDotenv(cwd: string, env: NodeJS.ProcessEnv = process.env): string[] {
  let text: string;
  try {
    text = fs.readFileSync(path.join(cwd, ".env"), "utf8");
  } catch {
    return [];
  }
  let parsed: Record<string, string | undefined>;
  try {
    parsed = parseEnv(text) as Record<string, string | undefined>;
  } catch {
    return [];
  }
  const set: string[] = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (value === undefined || env[key] !== undefined || !isAllowedDotenvKey(key)) continue;
    env[key] = value;
    set.push(key);
  }
  return set;
}
