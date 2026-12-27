import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const rootDir = process.cwd();
const cliPkgDir = path.join(rootDir, "packages/cli");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-pack-smoke-"));
const cliPkg = JSON.parse(fs.readFileSync(path.join(cliPkgDir, "package.json"), "utf-8"));

/**
 * Resolves npm's own JS entry point (npm-cli.js / npx-cli.js) so we can run it
 * with `process.execPath` and no shell. Spawning `npm`/`npx` directly needs
 * `shell: true` on Windows (they are .cmd shims), which triggers DEP0190 and
 * concatenates unescaped arguments.
 */
function resolveNpmScript(name) {
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    process.env.npm_execpath ? path.join(path.dirname(process.env.npm_execpath), name) : null,
    path.join(nodeDir, "node_modules", "npm", "bin", name), // Windows layout
    path.join(nodeDir, "..", "lib", "node_modules", "npm", "bin", name), // POSIX layout
  ].filter(Boolean);
  const found = candidates.find((c) => fs.existsSync(c));
  if (!found) {
    throw new Error(`Cannot locate npm's ${name}; looked in:\n  ${candidates.join("\n  ")}`);
  }
  return found;
}

const NPM_CLI = resolveNpmScript("npm-cli.js");
const NPX_CLI = resolveNpmScript("npx-cli.js");

// Isolated user dirs: the smoke run must never read or write the real ~/.rylow.
const homeDir = path.join(tempDir, "home");
const workspaceDir = path.join(tempDir, "workspace");
fs.mkdirSync(homeDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });
const isolatedEnv = {
  ...process.env,
  HOME: homeDir,
  USERPROFILE: homeDir,
  RYLOW_HOME: path.join(homeDir, ".rylow"),
  npm_config_cache: path.join(tempDir, "npm-cache"),
  npm_config_update_notifier: "false",
};

/** Runs `node <script> ...args` without a shell; returns { status, stdout, stderr }. */
function runNode(args, options = {}) {
  const res = spawnSync(process.execPath, args, {
    encoding: "utf-8",
    cwd: options.cwd ?? rootDir,
    env: options.env ?? process.env,
    stdio: options.inherit ? "inherit" : "pipe",
  });
  if (res.error) throw res.error;
  return {
    status: res.status,
    stdout: (res.stdout ?? "").trim(),
    stderr: (res.stderr ?? "").trim(),
  };
}

function expectExit(label, res, expected = 0) {
  if (res.status !== expected) {
    throw new Error(
      `${label}: expected exit ${expected}, got ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
    );
  }
}

function assertNoCrash(label, res) {
  const out = `${res.stdout}\n${res.stderr}`;
  if (/^\s+at .+\(.+:\d+:\d+\)$/m.test(out) || /Uncaught|ERR_[A-Z_]+/.test(out)) {
    throw new Error(`${label}: output looks like a crash:\n${out}`);
  }
}

try {
  console.log("1. Building @rylow-ai/cli...");
  expectExit("build", runNode([NPM_CLI, "run", "build", "-w", "@rylow-ai/cli"], { inherit: true }));

  console.log("2. Packing @rylow-ai/cli into tarball...");
  expectExit(
    "pack",
    runNode([NPM_CLI, "pack", "--pack-destination", tempDir], { cwd: cliPkgDir, inherit: true }),
  );

  const tarballName = fs.readdirSync(tempDir).find((f) => f.endsWith(".tgz"));
  if (!tarballName) {
    throw new Error(`No tarball generated in ${tempDir}`);
  }
  const tarballPath = path.join(tempDir, tarballName);
  console.log(`Generated tarball: ${tarballPath}`);

  // Size budget (P19): the packed tarball must stay small to install fast.
  const MAX_TARBALL_MB = 10;
  const tarballMb = fs.statSync(tarballPath).size / (1024 * 1024);
  console.log(`Tarball size: ${tarballMb.toFixed(2)} MB (budget ${MAX_TARBALL_MB} MB)`);
  if (tarballMb > MAX_TARBALL_MB) {
    throw new Error(`Tarball is ${tarballMb.toFixed(2)} MB, over the ${MAX_TARBALL_MB} MB budget`);
  }

  const npx = (...args) =>
    runNode([NPX_CLI, "--yes", "--package", tarballPath, "rylow", ...args], {
      cwd: workspaceDir,
      env: isolatedEnv,
    });

  console.log("3. Testing tarball execution with --version (npx)...");
  const versionRes = npx("--version");
  expectExit("rylow --version", versionRes);
  console.log(`Version output: ${versionRes.stdout}`);
  if (!versionRes.stdout.includes(`rylow ${cliPkg.version}`)) {
    throw new Error(
      `Unexpected version output: ${versionRes.stdout} (expected rylow ${cliPkg.version})`,
    );
  }

  console.log("4. Testing tarball execution with doctor --json (npx)...");
  const doctorRes = npx("doctor", "--json");
  expectExit("rylow doctor --json", doctorRes);
  const doctorJson = JSON.parse(doctorRes.stdout);
  if (doctorJson.colorDepth === undefined || doctorJson.isTTY === undefined) {
    throw new Error("Invalid doctor JSON output: missing colorDepth or isTTY");
  }
  console.log("Doctor report verified:", {
    colorDepth: doctorJson.colorDepth,
    isTTY: doctorJson.isTTY,
    unicode: doctorJson.unicode,
  });

  console.log("5. Installing tarball into an isolated prefix...");
  const prefix = path.join(tempDir, "install");
  expectExit(
    "npm install tarball",
    runNode(
      [
        NPM_CLI,
        "install",
        "--prefix",
        prefix,
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        tarballPath,
      ],
      { env: isolatedEnv },
    ),
  );
  const installedDir = path.join(prefix, "node_modules", "@rylow-ai", "cli");
  const installedPkg = JSON.parse(
    fs.readFileSync(path.join(installedDir, "package.json"), "utf-8"),
  );
  const binPath = path.join(installedDir, installedPkg.bin.rylow);
  const rylow = (...args) => runNode([binPath, ...args], { cwd: workspaceDir, env: isolatedEnv });

  console.log("6. Testing rylow --help and rylow run --help...");
  // Global help has a "Usage:" block; command help starts with its usage line.
  for (const [args, expected] of [
    [["--help"], "Usage"],
    [["run", "--help"], "rylow run [prompt]"],
  ]) {
    const res = rylow(...args);
    expectExit(`rylow ${args.join(" ")}`, res);
    if (!res.stdout.includes(expected)) {
      throw new Error(`rylow ${args.join(" ")}: help text missing '${expected}':\n${res.stdout}`);
    }
  }

  console.log("7. Testing rylow resume --json in an empty HOME...");
  const resumeRes = rylow("resume", "--json");
  assertNoCrash("rylow resume --json", resumeRes);
  // With no sessions the command must fail cleanly with a clear message, not crash.
  expectExit("rylow resume --json", resumeRes, 1);
  if (!resumeRes.stderr.includes("No previous sessions found")) {
    throw new Error(`rylow resume --json: unexpected output:\n${resumeRes.stderr}`);
  }

  console.log("8. Loading bundled node:sqlite chunk(s) from the installed package...");
  // No non-interactive command opens SQLite today, so import every bundled chunk
  // that references node:sqlite and open an in-memory database through it.
  const distDir = path.dirname(binPath);
  const sqliteChunks = fs
    .readdirSync(distDir)
    .filter((f) => f.endsWith(".mjs") && f !== path.basename(binPath))
    .filter((f) => fs.readFileSync(path.join(distDir, f), "utf-8").includes("node:sqlite"));
  if (sqliteChunks.length === 0) {
    throw new Error("No bundled chunk references node:sqlite; SQLite recall is missing from dist");
  }
  const probe = [
    ...sqliteChunks.map(
      (f) => `await import(${JSON.stringify(pathToFileURL(path.join(distDir, f)).href)});`,
    ),
    `const { DatabaseSync } = await import("node:sqlite");`,
    `const db = new DatabaseSync(":memory:");`,
    `db.exec("CREATE VIRTUAL TABLE t USING fts5(body)");`,
    `db.close();`,
    `console.log("sqlite ok");`,
  ].join("\n");
  const sqliteRes = runNode(["--input-type=module", "-e", probe], {
    cwd: workspaceDir,
    env: isolatedEnv,
  });
  expectExit("sqlite chunk probe", sqliteRes);
  if (!sqliteRes.stdout.includes("sqlite ok")) {
    throw new Error(`sqlite chunk probe failed:\n${sqliteRes.stdout}\n${sqliteRes.stderr}`);
  }
  console.log(`Loaded ${sqliteChunks.length} sqlite chunk(s) and opened an FTS5 database.`);

  console.log("✓ Pack and smoke test passed cleanly!");
} finally {
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows file locks cleanup
  }
}
