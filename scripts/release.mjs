#!/usr/bin/env node
/**
 * Works out the next release from Conventional Commits since the last tag.
 *
 *   node scripts/release.mjs            # prints JSON: { release, version, tag, notes }
 *   node scripts/release.mjs --write    # also sets packages/cli/package.json "version"
 *
 * Rules (semver; while the major version is 0 a breaking change bumps the minor):
 *   feat!: / BREAKING CHANGE  -> major (minor while 0.x)
 *   feat:                     -> minor
 *   fix: / perf: / revert:    -> patch
 *   anything else             -> no release
 * The base is the newest stable tag vX.Y.Z (0.0.0 when there is none). Commits are
 * read since the newest tag of any kind, so earlier prerelease tags are honoured.
 * The version lives only in git tags: CI writes it into package.json before the
 * build and never commits it back.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const HEADER = /^(\w+)(?:\(([^)]*)\))?(!)?:\s*(.+)$/;
const RANK = { none: 0, patch: 1, minor: 2, major: 3 };

/** Parses "1.2.3" / "v1.2.3-alpha.1"; null when it is not semver. */
export function parseVersion(text) {
  const m = SEMVER.exec(text.trim());
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ?? null };
}

/** The bump one commit asks for. `message` is the full commit message. */
export function bumpOf(message) {
  const [header = "", ...rest] = message.split("\n");
  const m = HEADER.exec(header.trim());
  if (!m) return "none";
  const [, type, , bang] = m;
  if (bang || rest.some((l) => /^BREAKING[ -]CHANGE:/.test(l))) return "major";
  if (type === "feat") return "minor";
  if (type === "fix" || type === "perf" || type === "revert") return "patch";
  return "none";
}

/** The largest bump among the commits. */
export function highestBump(messages) {
  let best = "none";
  for (const msg of messages) {
    const b = bumpOf(msg);
    if (RANK[b] > RANK[best]) best = b;
  }
  return best;
}

/** The next version after `base` for `bump`; 0.x maps a breaking change to a minor. */
export function nextVersion(base, bump) {
  const v = parseVersion(base);
  if (!v) throw new Error(`Not a semver base version: ${base}`);
  if (bump === "none") return null;
  const level = v.major === 0 && bump === "major" ? "minor" : bump;
  if (level === "major") return `${v.major + 1}.0.0`;
  if (level === "minor") return `${v.major}.${v.minor + 1}.0`;
  return `${v.major}.${v.minor}.${v.patch + 1}`;
}

/** Release notes grouped by kind, from commit headers. */
export function releaseNotes(messages) {
  const groups = { Breaking: [], Features: [], Fixes: [] };
  for (const msg of messages) {
    const header = msg.split("\n")[0].trim();
    const m = HEADER.exec(header);
    if (!m) continue;
    const [, type, scope, , subject] = m;
    const line = `- ${scope ? `**${scope}:** ` : ""}${subject}`;
    const bump = bumpOf(msg);
    if (bump === "major") groups.Breaking.push(line);
    else if (type === "feat") groups.Features.push(line);
    else if (bump === "patch") groups.Fixes.push(line);
  }
  return Object.entries(groups)
    .filter(([, lines]) => lines.length > 0)
    .map(([title, lines]) => `### ${title}\n\n${lines.join("\n")}`)
    .join("\n\n");
}

/** Newest stable tag and newest tag of any kind, by semver. */
export function pickTags(tags) {
  const parsed = tags
    .map((t) => ({ tag: t, v: parseVersion(t) }))
    .filter((x) => x.v && x.tag.startsWith("v"));
  const cmp = (a, b) =>
    a.v.major - b.v.major ||
    a.v.minor - b.v.minor ||
    a.v.patch - b.v.patch ||
    (a.v.pre === null ? 1 : 0) - (b.v.pre === null ? 1 : 0) ||
    String(a.v.pre ?? "").localeCompare(String(b.v.pre ?? ""), "en", { numeric: true });
  parsed.sort(cmp);
  const stable = parsed.filter((x) => x.v.pre === null);
  return {
    latestAny: parsed.at(-1)?.tag ?? null,
    latestStable: stable.at(-1)?.tag ?? null,
  };
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function main() {
  const tags = git(["tag", "--list", "v*"]).split("\n").filter(Boolean);
  const { latestAny, latestStable } = pickTags(tags);
  const range = latestAny ? [`${latestAny}..HEAD`] : ["HEAD"];
  const raw = git(["log", ...range, "--format=%B%x1e"]);
  const messages = raw
    .split("\x1e")
    .map((m) => m.trim())
    .filter(Boolean);
  const base = latestStable ? latestStable.slice(1) : "0.0.0";
  const version = nextVersion(base, highestBump(messages));
  const out = {
    release: version !== null,
    version,
    tag: version ? `v${version}` : null,
    notes: version ? releaseNotes(messages) : "",
    commits: messages.length,
  };
  if (version && process.argv.includes("--write")) {
    const file = new URL("../packages/cli/package.json", import.meta.url);
    const pkg = JSON.parse(readFileSync(file, "utf8"));
    pkg.version = version;
    writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
  }
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
