import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const rootDir = process.cwd();
const cliPkgDir = path.join(rootDir, "packages/cli");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-pack-smoke-"));
const isolatedHome = path.join(tempDir, "home");
const isolatedWorkDir = path.join(tempDir, "work");
fs.mkdirSync(isolatedHome, { recursive: true });
fs.mkdirSync(isolatedWorkDir, { recursive: true });

const isolatedEnv = {
  ...process.env,
  HOME: isolatedHome,
  USERPROFILE: isolatedHome,
  RYLOW_HOME: path.join(isolatedHome, ".rylow"),
};

function runPackagedCli(tarballPath, args) {
  return spawnSync("npx", ["--yes", "--package", tarballPath, "rylow", ...args], {
    cwd: isolatedWorkDir,
    env: isolatedEnv,
    encoding: "utf-8",
    shell: true,
  });
}

try {
  console.log("1. Building @rylow-ai/cli...");
  execFileSync("npm", ["run", "build", "-w", "@rylow-ai/cli"], {
    cwd: rootDir,
    stdio: "inherit",
    shell: true,
  });

  console.log("2. Packing @rylow-ai/cli into tarball...");
  execFileSync("npm", ["pack", "--pack-destination", tempDir], {
    cwd: cliPkgDir,
    stdio: "inherit",
    shell: true,
  });

  const files = fs.readdirSync(tempDir);
  const tarballName = files.find((f) => f.endsWith(".tgz"));
  if (!tarballName) {
    throw new Error(`No tarball generated in ${tempDir}`);
  }
  const tarballPath = path.join(tempDir, tarballName);
  console.log(`Generated tarball: ${tarballPath}`);

  console.log("3. Testing tarball execution with --version...");
  const versionRes = runPackagedCli(tarballPath, ["--version"]);
  if (versionRes.status !== 0) {
    throw new Error(`--version failed (${versionRes.status}): ${versionRes.stderr}`);
  }
  const versionOutput = (versionRes.stdout ?? "").trim();

  console.log(`Version output: ${versionOutput}`);
  const cliPkg = JSON.parse(fs.readFileSync(path.join(cliPkgDir, "package.json"), "utf-8"));
  if (!versionOutput.includes(`rylow ${cliPkg.version}`)) {
    throw new Error(
      `Unexpected version output: ${versionOutput} (expected rylow ${cliPkg.version})`,
    );
  }

  console.log("4. Testing tarball execution with --help and run --help...");
  const helpRes = runPackagedCli(tarballPath, ["--help"]);
  if (helpRes.status !== 0 || !(helpRes.stdout ?? "").includes("Usage:")) {
    throw new Error(`--help failed (${helpRes.status}): ${helpRes.stderr || helpRes.stdout}`);
  }

  const runHelpRes = runPackagedCli(tarballPath, ["run", "--help"]);
  if (runHelpRes.status !== 0 || !(runHelpRes.stdout ?? "").includes("Usage:")) {
    throw new Error(
      `run --help failed (${runHelpRes.status}): ${runHelpRes.stderr || runHelpRes.stdout}`,
    );
  }

  console.log("5. Testing tarball execution with doctor --json...");
  const doctorRes = runPackagedCli(tarballPath, ["doctor", "--json"]);
  if (doctorRes.status !== 0) {
    throw new Error(`doctor --json failed (${doctorRes.status}): ${doctorRes.stderr}`);
  }
  const doctorOutput = (doctorRes.stdout ?? "").trim();

  const doctorJson = JSON.parse(doctorOutput);
  if (doctorJson.colorDepth === undefined || doctorJson.isTTY === undefined) {
    throw new Error("Invalid doctor JSON output: missing colorDepth or isTTY");
  }
  console.log("Doctor report verified:", {
    colorDepth: doctorJson.colorDepth,
    isTTY: doctorJson.isTTY,
    unicode: doctorJson.unicode,
  });

  console.log("6. Testing tarball execution with resume --json (isolated SQLite/session path)...");
  const resumeRes = runPackagedCli(tarballPath, ["resume", "--json"]);
  const resumeStderr = resumeRes.stderr ?? "";
  if (
    resumeRes.status !== 1 ||
    !resumeStderr.includes("No previous sessions found") ||
    resumeStderr.includes("ERR_MODULE_NOT_FOUND")
  ) {
    throw new Error(
      `Unexpected resume --json behavior (status=${resumeRes.status}): ${resumeStderr || resumeRes.stdout}`,
    );
  }

  console.log("✓ Pack and smoke test passed cleanly!");
} finally {
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows file locks cleanup
  }
}
