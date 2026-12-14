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
}

export interface InstallMethod {
  method: "npm-global" | "bun-global" | "bunx" | "npx";
  command: string;
}

export const UPDATE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const CHANGELOG_BASE_URL = "https://github.com/SHAIK-RAIYAN/Rylow/releases";
export const REGISTRY_DIST_TAGS_URL =
  "https://registry.npmjs.org/-/package/@rylow-ai/cli/dist-tags";

/**
 * Parses and compares two SemVer strings.
 * Returns 1 if a > b, -1 if a < b, 0 if a == b.
 */
export function compareSemver(a: string, b: string): number {
  const cleanA = a.replace(/^v/, "").trim();
  const cleanB = b.replace(/^v/, "").trim();

  const [coreA, preA] = cleanA.split("-") as [string, string | undefined];
  const [coreB, preB] = cleanB.split("-") as [string, string | undefined];

  const partsA = (coreA ?? "").split(".").map(Number);
  const partsB = (coreB ?? "").split(".").map(Number);

  for (let i = 0; i < 3; i++) {
    const numA = partsA[i] ?? 0;
    const numB = partsB[i] ?? 0;
    if (numA > numB) return 1;
    if (numA < numB) return -1;
  }

  // Same core version: non-prerelease > prerelease
  if (!preA && preB) return 1;
  if (preA && !preB) return -1;
  if (preA && preB) {
    return preA.localeCompare(preB, undefined, { numeric: true });
  }

  return 0;
}

export interface DistTags {
  latest?: string | undefined;
  next?: string | undefined;
}

/**
 * Picks the registry dist-tag version to compare against. Prerelease builds
 * (any version containing "-") track the newer of `next` and `latest`;
 * stable builds only ever track `latest`.
 */
export function selectTargetVersion(currentVersion: string, tags: DistTags): string | undefined {
  const pick = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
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
 * Normative reference: docs/blueprint/product/INSTALLATION_AND_RELEASE.md §5
 */
export function detectInstallMethod(execPath?: string): InstallMethod {
  const target = (execPath ?? process.argv[1] ?? "").toLowerCase();

  // 0. bunx ephemeral execution (bun's temp cache dirs are named bunx-<uid>-<pkg>)
  if (/bunx-/.test(target)) {
    return {
      method: "bunx",
      command: "bunx @rylow-ai/cli@latest",
    };
  }

  // 1. Bun global install (~/.bun/install/global or bun bin)
  if (target.includes(".bun") || target.includes("bun/bin") || target.includes("bun\\bin")) {
    return {
      method: "bun-global",
      command: "bun add -g @rylow-ai/cli@latest",
    };
  }

  // 2. npx or npm-cache execution
  if (target.includes("_npx") || target.includes("npm-cache") || target.includes(".npm/_npx")) {
    return {
      method: "npx",
      command: "npx @rylow-ai/cli@latest",
    };
  }

  // 3. Default: npm global
  return {
    method: "npm-global",
    command: "npm install -g @rylow-ai/cli@latest",
  };
}

export interface CheckUpdateOptions {
  currentVersion?: string | undefined;
  cacheDir?: string | undefined;
  force?: boolean | undefined;
  fetchFn?: typeof fetch | undefined;
  offline?: boolean | undefined;
  now?: number | undefined;
}

/**
 * Checks npm registry for updates with daily cache in ~/.rylow/cache/update.json.
 */
export async function checkForUpdate(options: CheckUpdateOptions = {}): Promise<UpdateCheckResult> {
  const currentVersion = options.currentVersion ?? RYLOW_VERSION;
  const now = options.now ?? Date.now();
  const cacheDir = options.cacheDir ?? path.join(rylowHomeDir(), "cache");
  const cacheFile = path.join(cacheDir, "update.json");

  // 1. Check existing cache unless force=true
  if (!options.force) {
    try {
      const raw = await fs.readFile(cacheFile, "utf-8");
      const cached = JSON.parse(raw);
      if (
        cached &&
        typeof cached.lastChecked === "number" &&
        now - cached.lastChecked < UPDATE_CACHE_TTL_MS &&
        typeof cached.latestVersion === "string"
      ) {
        return {
          updateAvailable: compareSemver(cached.latestVersion, currentVersion) > 0,
          currentVersion,
          latestVersion: cached.latestVersion,
          changelogUrl: `${CHANGELOG_BASE_URL}/tag/v${cached.latestVersion}`,
          lastChecked: cached.lastChecked,
        };
      }
    } catch {
      // cache miss or invalid, proceed to fetch
    }
  }

  // 2. If offline, return current
  if (options.offline) {
    return {
      updateAvailable: false,
      currentVersion,
      latestVersion: currentVersion,
      changelogUrl: `${CHANGELOG_BASE_URL}/tag/v${currentVersion}`,
      lastChecked: now,
    };
  }

  // 3. Fetch from npm registry
  const fetchImpl = options.fetchFn ?? globalThis.fetch;
  let latestVersion = currentVersion;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);

    const response = await fetchImpl(REGISTRY_DIST_TAGS_URL, {
      signal: controller.signal,
      headers: {
        "User-Agent": `rylow/${currentVersion}`,
        Accept: "application/json",
      },
    });
    clearTimeout(timeout);

    if (response.ok) {
      const data = (await response.json()) as DistTags;
      const target = selectTargetVersion(currentVersion, data);
      if (target !== undefined) {
        latestVersion = target;
      }
    }
  } catch {
    // network timeout or offline, keep currentVersion
  }

  const result: UpdateCheckResult = {
    updateAvailable: compareSemver(latestVersion, currentVersion) > 0,
    currentVersion,
    latestVersion,
    changelogUrl: `${CHANGELOG_BASE_URL}/tag/v${latestVersion}`,
    lastChecked: now,
  };

  // 4. Save to cache
  try {
    await fs.mkdir(cacheDir, { recursive: true });
    await fs.writeFile(
      cacheFile,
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
  } catch {
    // ignore cache write failures
  }

  return result;
}
