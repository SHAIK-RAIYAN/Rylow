import * as fs from "node:fs/promises";
import * as path from "node:path";
import process from "node:process";
import { RYLOW_VERSION } from "../cli.js";
import { rylowHomeDir } from "../runtime/settings-io.js";

export interface UpdateCheckResult {
  updateAvailable: boolean;
  currentVersion: string;
  latestVersion: string;
  changelogUrl: string;
  lastChecked: number;
  /** Set when the registry could not be reached or answered badly; the result is then "unknown", not "up to date". */
  error?: string | undefined;
}

export interface InstallMethod {
  method:
    | "npm-global"
    | "bun-global"
    | "pnpm-global"
    | "yarn-global"
    | "volta"
    | "project-local"
    | "bunx"
    | "npx";
  command: string;
}

export const UPDATE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const CHANGELOG_BASE_URL = "https://github.com/SHAIK-RAIYAN/Rylow/releases";
export const REGISTRY_DIST_TAGS_URL =
  "https://registry.npmjs.org/-/package/@rylow-ai/cli/dist-tags";

const FETCH_TIMEOUT_MS = 2000;
const SEMVER_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** True for a plain semantic version; registry and cache values are checked before they are printed. */
export function isValidVersion(v: unknown): v is string {
  return typeof v === "string" && v.length <= 64 && SEMVER_RE.test(v.trim());
}

/** Compares two prerelease strings identifier by identifier, as SemVer 2.0 describes. */
function comparePrerelease(a: string, b: string): number {
  const pa = a.split(".");
  const pb = b.split(".");
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i];
    const y = pb[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      const d = Number(x) - Number(y);
      if (d !== 0) return d > 0 ? 1 : -1;
    } else if (xn !== yn) {
      return xn ? -1 : 1;
    } else if (x !== y) {
      return x > y ? 1 : -1;
    }
  }
  return 0;
}

/**
 * Parses and compares two SemVer strings (build metadata is ignored, a
 * prerelease tag may contain "-").
 * Returns 1 if a > b, -1 if a < b, 0 if a == b.
 */
export function compareSemver(a: string, b: string): number {
  const split = (v: string): { core: number[]; pre: string | undefined } => {
    const noBuild = (v.replace(/^v/, "").trim().split("+")[0] ?? "").trim();
    const dash = noBuild.indexOf("-");
    const core = dash === -1 ? noBuild : noBuild.slice(0, dash);
    const pre = dash === -1 ? undefined : noBuild.slice(dash + 1);
    return { core: core.split(".").map(Number), pre: pre || undefined };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) {
    const na = x.core[i] ?? 0;
    const nb = y.core[i] ?? 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  // Same core version: non-prerelease > prerelease
  if (!x.pre && y.pre) return 1;
  if (x.pre && !y.pre) return -1;
  if (x.pre && y.pre) return comparePrerelease(x.pre, y.pre);
  return 0;
}

export interface DistTags {
  latest?: string | undefined;
  next?: string | undefined;
}

/**
 * Picks the registry dist-tag version to compare against. Prerelease builds
 * (any version containing "-") track the newer of `next` and `latest`;
 * stable builds only ever track `latest`. Values that are not versions are ignored.
 */
export function selectTargetVersion(currentVersion: string, tags: DistTags): string | undefined {
  const pick = (v: unknown): string | undefined => (isValidVersion(v) ? v.trim() : undefined);
  const latest = pick(tags.latest);
  const next = pick(tags.next);
  if (currentVersion.includes("-")) {
    if (next && latest) {
      return compareSemver(latest, next) > 0 ? latest : next;
    }
    return next ?? latest;
  }
  return latest;
}

/**
 * Detects how Rylow CLI was launched and returns the matching upgrade command.
 * `channel` is the dist-tag to install ("next" for prerelease users).
 * Normative reference: docs/blueprint/product/INSTALLATION_AND_RELEASE.md §5
 */
export function detectInstallMethod(
  execPath?: string,
  channel: "latest" | "next" = "latest",
): InstallMethod {
  const target = (execPath ?? process.argv[1] ?? "").toLowerCase().replace(/\\/g, "/");
  const pkg = `@rylow-ai/cli@${channel}`;

  // 0. bunx ephemeral execution (bun's temp cache dirs are named bunx-<uid>-<pkg>)
  if (/bunx-/.test(target)) {
    return { method: "bunx", command: `bunx ${pkg}` };
  }

  // 1. npx or npm-cache execution
  if (target.includes("/_npx/") || target.includes("npm-cache")) {
    return { method: "npx", command: `npx ${pkg}` };
  }

  // 2. Bun global install (~/.bun/install/global or ~/.bun/bin): path segments, not substrings
  if (/\/\.bun\//.test(target) || /\/bun\/bin\//.test(target)) {
    return { method: "bun-global", command: `bun add -g ${pkg}` };
  }

  // 3. Other package managers
  if (/\/\.volta\//.test(target)) return { method: "volta", command: `volta install ${pkg}` };
  if (/\/pnpm\//.test(target) || /\/\.pnpm\//.test(target)) {
    return { method: "pnpm-global", command: `pnpm add -g ${pkg}` };
  }
  if (/\/\.?yarn\//.test(target)) {
    return { method: "yarn-global", command: `yarn global add ${pkg}` };
  }

  // 4. A node_modules folder inside a project (not a global lib folder)
  if (
    target.includes("/node_modules/@rylow-ai/cli/") &&
    !/\/(lib|npm)\/node_modules\//.test(target)
  ) {
    return { method: "project-local", command: `npm install @rylow-ai/cli@${channel}` };
  }

  // 5. Default: npm global
  return { method: "npm-global", command: `npm install -g ${pkg}` };
}

export interface CheckUpdateOptions {
  currentVersion?: string | undefined;
  cacheDir?: string | undefined;
  force?: boolean | undefined;
  fetchFn?: typeof fetch | undefined;
  /** Skip the network. Defaults to true when RYLOW_OFFLINE is 1 or true. */
  offline?: boolean | undefined;
  now?: number | undefined;
}

function isOfflineEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = (env.RYLOW_OFFLINE ?? "").toLowerCase();
  return v === "1" || v === "true";
}

/**
 * Checks npm registry for updates with daily cache in ~/.rylow/cache/update.json.
 * A failed check is reported through `error` and is never cached as "up to date".
 */
export async function checkForUpdate(options: CheckUpdateOptions = {}): Promise<UpdateCheckResult> {
  const currentVersion = options.currentVersion ?? RYLOW_VERSION;
  const now = options.now ?? Date.now();
  const cacheDir = options.cacheDir ?? path.join(rylowHomeDir(), "cache");
  const cacheFile = path.join(cacheDir, "update.json");
  const offline = options.offline ?? isOfflineEnv();

  const resultFor = (latestVersion: string, lastChecked: number, error?: string) => ({
    updateAvailable: compareSemver(latestVersion, currentVersion) > 0,
    currentVersion,
    latestVersion,
    changelogUrl: `${CHANGELOG_BASE_URL}/tag/v${latestVersion}`,
    lastChecked,
    ...(error ? { error } : {}),
  });

  // 1. Check existing cache unless force=true
  if (!options.force) {
    try {
      const raw = await fs.readFile(cacheFile, "utf-8");
      const cached = JSON.parse(raw);
      if (
        cached &&
        typeof cached.lastChecked === "number" &&
        // A timestamp in the future (clock change) must not keep the cache alive.
        cached.lastChecked <= now &&
        now - cached.lastChecked < UPDATE_CACHE_TTL_MS &&
        isValidVersion(cached.latestVersion) &&
        // The target depends on the running version (channel), so a cache from another one is stale.
        cached.currentVersion === currentVersion
      ) {
        return resultFor(cached.latestVersion.trim(), cached.lastChecked);
      }
    } catch {
      // cache miss or invalid, proceed to fetch
    }
  }

  // 2. If offline, return current
  if (offline) {
    return resultFor(currentVersion, now, "offline");
  }

  // 3. Fetch from npm registry (the timeout covers the body too)
  const fetchImpl = options.fetchFn ?? globalThis.fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let latestVersion: string | undefined;
  let error: string | undefined;
  try {
    const response = await fetchImpl(REGISTRY_DIST_TAGS_URL, {
      signal: controller.signal,
      headers: {
        "User-Agent": `rylow/${currentVersion}`,
        Accept: "application/json",
      },
    });
    if (response.ok) {
      const data = (await response.json()) as DistTags;
      latestVersion = selectTargetVersion(currentVersion, data);
      if (latestVersion === undefined) error = "The registry returned no usable version.";
    } else {
      error = `The registry answered HTTP ${response.status}.`;
    }
  } catch {
    error = "Could not reach the npm registry.";
  } finally {
    clearTimeout(timeout);
  }

  if (latestVersion === undefined) {
    return resultFor(currentVersion, now, error ?? "Update check failed.");
  }
  const result = resultFor(latestVersion, now);

  // 4. Save to cache (atomically: two processes may write at once)
  const tmp = `${cacheFile}.${process.pid}.${now}.tmp`;
  try {
    await fs.mkdir(cacheDir, { recursive: true });
    await fs.writeFile(
      tmp,
      JSON.stringify(
        {
          lastChecked: result.lastChecked,
          latestVersion: result.latestVersion,
          currentVersion: result.currentVersion,
        },
        null,
        2,
      ),
      "utf-8",
    );
    await fs.rename(tmp, cacheFile);
  } catch {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
  }

  return result;
}
