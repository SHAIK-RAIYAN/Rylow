import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const rootDir = process.cwd();
const cliPkgDir = path.join(rootDir, "packages/cli");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-bun-smoke-"));
const cliPkg = JSON.parse(fs.readFileSync(path.join(cliPkgDir, "package.json"), "utf-8"));

function resolveNpmScript(name) {
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    process.env.npm_execpath ? path.join(path.dirname(process.env.npm_execpath), name) : null,
    path.join(nodeDir, "node_modules", "npm", "bin", name),
    path.join(nodeDir, "..", "lib", "node_modules", "npm", "bin", name),
  ].filter(Boolean);
  const found = candidates.find((c) => fs.existsSync(c));
  if (!found) {
    throw new Error(`Cannot locate npm's ${name}; looked in:\n  ${candidates.join("\n  ")}`);
  }
  return found;
}

const NPM_CLI = resolveNpmScript("npm-cli.js");
const NPX_CLI = resolveNpmScript("npx-cli.js");

const homeDir = path.join(tempDir, "home");
const workspaceDir = path.join(tempDir, "workspace");
const bunProjDir = path.join(tempDir, "bun-proj");
const globalPrefix = path.join(tempDir, "global-prefix");
fs.mkdirSync(homeDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });
fs.mkdirSync(bunProjDir, { recursive: true });
fs.mkdirSync(globalPrefix, { recursive: true });

const isolatedEnv = {
  ...process.env,
  HOME: homeDir,
  USERPROFILE: homeDir,
  RYLOW_HOME: path.join(homeDir, ".rylow"),
  BUN_INSTALL: path.join(tempDir, "bun-install"),
  npm_config_cache: path.join(tempDir, "npm-cache"),
  npm_config_update_notifier: "false",
};

function runCmd(file, args, options = {}) {
  const res = spawnSync(file, args, {
    encoding: "utf-8",
    cwd: options.cwd ?? rootDir,
    env: options.env ?? isolatedEnv,
    stdio: options.inherit ? "inherit" : "pipe",
    shell: options.shell ?? false,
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

function expectVersion(label, res) {
  expectExit(label, res);
  if (!res.stdout.includes(`rylow ${cliPkg.version}`)) {
    throw new Error(`${label}: unexpected version output: ${res.stdout}`);
  }
}

try {
  console.log("1. Building @rylow-ai/cli...");
  expectExit(
    "build",
    runCmd(process.execPath, [NPM_CLI, "run", "build", "-w", "@rylow-ai/cli"], {
      env: process.env,
      inherit: true,
    }),
  );

  console.log("2. Packing @rylow-ai/cli into isolated temp directory...");
  expectExit(
    "pack",
    runCmd(process.execPath, [NPM_CLI, "pack", "--pack-destination", tempDir], {
      cwd: cliPkgDir,
      env: process.env,
      inherit: true,
    }),
  );

  const tarballName = fs.readdirSync(tempDir).find((f) => f.endsWith(".tgz"));
  if (!tarballName) {
    throw new Error(`No tarball generated in ${tempDir}`);
  }
  const tarballPath = path.join(tempDir, tarballName);
  console.log(`Generated tarball: ${tarballPath}`);

  console.log("3. Testing npx --package <absTarball> rylow --version...");
  expectVersion(
    "npx --version",
    runCmd(process.execPath, [NPX_CLI, "--yes", "--package", tarballPath, "rylow", "--version"], {
      cwd: workspaceDir,
    }),
  );

  console.log("4. Testing bunx --package <absTarball> rylow --version...");
  expectVersion(
    "bunx --package --version",
    runCmd("bunx", ["--package", tarballPath, "rylow", "--version"], { cwd: workspaceDir }),
  );

  console.log("5. Testing bun add <absTarball> + bunx rylow...");
  fs.writeFileSync(
    path.join(bunProjDir, "package.json"),
    `${JSON.stringify({ name: "bun-smoke", private: true }, null, 2)}\n`,
  );
  expectExit("bun add", runCmd("bun", ["add", tarballPath], { cwd: bunProjDir }));
  expectVersion(
    "bunx rylow --version",
    runCmd("bunx", ["rylow", "--version"], { cwd: bunProjDir }),
  );
  expectVersion(
    "bunx --bun rylow --version",
    runCmd("bunx", ["--bun", "rylow", "--version"], { cwd: bunProjDir }),
  );
  const bunDoctorRes = runCmd("bunx", ["rylow", "doctor", "--json"], { cwd: bunProjDir });
  expectExit("bunx rylow doctor --json", bunDoctorRes);
  const bunDoctorJson = JSON.parse(bunDoctorRes.stdout);
  if (bunDoctorJson.colorDepth === undefined || bunDoctorJson.isTTY === undefined) {
    throw new Error("Invalid bunx doctor JSON output: missing colorDepth or isTTY");
  }

  console.log(
    "6. Testing npm install -g (isolated prefix) --ignore-scripts + rylow doctor --json...",
  );
  const globalEnv = {
    ...isolatedEnv,
    npm_config_prefix: globalPrefix,
  };
  expectExit(
    "npm i -g tarball",
    runCmd(
      process.execPath,
      [NPM_CLI, "install", "-g", tarballPath, "--ignore-scripts", "--no-audit", "--no-fund"],
      { cwd: workspaceDir, env: globalEnv },
    ),
  );
  const installedBin =
    process.platform === "win32"
      ? path.join(globalPrefix, "rylow.cmd")
      : path.join(globalPrefix, "bin", "rylow");
  if (!fs.existsSync(installedBin)) {
    throw new Error(`Expected global rylow shim at ${installedBin}`);
  }
  const globalDoctorRes =
    process.platform === "win32"
      ? runCmd("cmd.exe", ["/d", "/c", installedBin, "doctor", "--json"], {
          cwd: workspaceDir,
          env: globalEnv,
        })
      : runCmd(installedBin, ["doctor", "--json"], {
          cwd: workspaceDir,
          env: globalEnv,
        });
  expectExit("global rylow doctor --json", globalDoctorRes);
  const globalDoctorJson = JSON.parse(globalDoctorRes.stdout);
  if (globalDoctorJson.colorDepth === undefined || globalDoctorJson.isTTY === undefined) {
    throw new Error("Invalid global rylow doctor JSON output: missing colorDepth or isTTY");
  }

  console.log("✓ Bun and cross-installer smoke test passed cleanly!");
} finally {
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows file locks cleanup
  }
}
