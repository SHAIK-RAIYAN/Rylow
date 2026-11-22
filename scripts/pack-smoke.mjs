import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const rootDir = process.cwd();
const cliPkgDir = path.join(rootDir, "packages/cli");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-pack-smoke-"));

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
  const versionOutput = execFileSync(
    "npx",
    ["--yes", "--package", tarballPath, "rylow", "--version"],
    {
      encoding: "utf-8",
      shell: true,
    },
  ).trim();

  console.log(`Version output: ${versionOutput}`);
  const cliPkg = JSON.parse(fs.readFileSync(path.join(cliPkgDir, "package.json"), "utf-8"));
  if (!versionOutput.includes(`rylow ${cliPkg.version}`)) {
    throw new Error(
      `Unexpected version output: ${versionOutput} (expected rylow ${cliPkg.version})`,
    );
  }

  console.log("4. Testing tarball execution with doctor --json...");
  const doctorOutput = execFileSync(
    "npx",
    ["--yes", "--package", tarballPath, "rylow", "doctor", "--json"],
    {
      encoding: "utf-8",
      shell: true,
    },
  ).trim();

  const doctorJson = JSON.parse(doctorOutput);
  if (doctorJson.colorDepth === undefined || doctorJson.isTTY === undefined) {
    throw new Error("Invalid doctor JSON output: missing colorDepth or isTTY");
  }
  console.log("Doctor report verified:", {
    colorDepth: doctorJson.colorDepth,
    isTTY: doctorJson.isTTY,
    unicode: doctorJson.unicode,
  });

  console.log("✓ Pack and smoke test passed cleanly!");
} finally {
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows file locks cleanup
  }
}
