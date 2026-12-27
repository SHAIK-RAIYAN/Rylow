import fs from "node:fs";
import path from "node:path";
import process from "node:process";

export const ALLOWED_DEPENDENCIES = {
  protocol: [],
  ai: ["@rylow/protocol"],
  sandbox: ["@rylow/protocol"],
  core: ["@rylow/protocol", "@rylow/ai", "@rylow/sandbox"],
  tools: ["@rylow/protocol", "@rylow/sandbox"],
  integrations: ["@rylow/protocol", "@rylow/core"],
  tui: ["@rylow/protocol"],
  // Optional native-dependency package; loaded lazily by the CLI only.
  voice: [],
  testkit: ["@rylow/protocol", "@rylow/ai", "@rylow/core"],
  bench: ["@rylow/ai", "@rylow/testkit", "@rylow/core", "@rylow/tui", "@rylow/protocol"],
  cli: [
    "@rylow/protocol",
    "@rylow/ai",
    "@rylow/sandbox",
    "@rylow/core",
    "@rylow/tools",
    "@rylow/integrations",
    "@rylow/tui",
    "@rylow/bench",
    "@rylow/voice",
  ],
};

export function checkPackageDependencies(packagesDir) {
  const errors = [];
  const entries = fs.readdirSync(packagesDir, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const pkgName = entry.name;
    const allowed = ALLOWED_DEPENDENCIES[pkgName];
    if (!allowed) continue; // unknown package, skipped or flagged

    const pkgJsonPath = path.join(packagesDir, pkgName, "package.json");
    if (!fs.existsSync(pkgJsonPath)) continue;

    const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf-8"));
    const deps = { ...pkgJson.dependencies, ...pkgJson.devDependencies };

    // 1. Check package.json dependencies
    for (const dep of Object.keys(deps)) {
      if (dep.startsWith("@rylow/")) {
        if (!allowed.includes(dep)) {
          errors.push(
            `[Forbidden dependency] ${pkgName}/package.json depends on '${dep}', which violates layer ordering.`,
          );
        }
      }
    }

    // 2. Scan source files in src/
    const srcDir = path.join(packagesDir, pkgName, "src");
    if (fs.existsSync(srcDir)) {
      scanSourceDir(srcDir, pkgName, allowed, errors, deps);
    }
  }

  return errors;
}

// Matches static imports/re-exports (`from "@rylow/x"`) and dynamic or
// type-position imports (`import("@rylow/x")`), including subpaths
// (`@rylow/x/sub`). Capture group 1 is the bare package name.
export const RYLOW_IMPORT_RE = /(?:from\s+|import\s*\(\s*)["'](@rylow\/[a-z-]+)(?:\/[^"']*)?["']/g;

function scanSourceDir(dir, pkgName, allowed, errors, declared) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanSourceDir(fullPath, pkgName, allowed, errors, declared);
    } else if (entry.isFile() && (entry.name.endsWith(".ts") || entry.name.endsWith(".js"))) {
      const content = fs.readFileSync(fullPath, "utf-8");
      // Check for forbidden @rylow/* imports
      const importMatches = content.matchAll(RYLOW_IMPORT_RE);
      for (const match of importMatches) {
        const imported = match[1];
        if (!allowed.includes(imported)) {
          errors.push(
            `[Forbidden import] ${fullPath} imports '${imported}', which violates layer ordering.`,
          );
        } else if (!Object.hasOwn(declared, imported)) {
          errors.push(
            `[Undeclared dependency] ${fullPath} imports '${imported}', but packages/${pkgName}/package.json does not declare it.`,
          );
        }
      }

      // Check for forbidden relative path escaping the package
      const relMatches = content.matchAll(/from\s+["'](\.\.\/[^"']+)["']/g);
      for (const match of relMatches) {
        const relPath = match[1];
        const resolved = path.resolve(dir, relPath);
        // If relative import escapes the package directory
        if (
          relPath.includes("packages/") ||
          (!resolved.startsWith(path.dirname(dir)) && !relPath.startsWith("./"))
        ) {
          if (!resolved.includes(pkgName)) {
            errors.push(
              `[Forbidden cross-package relative import] ${fullPath} imports '${relPath}' directly instead of using @rylow package name.`,
            );
          }
        }
      }
    }
  }
}

// Direct execution CLI entry
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename ?? "");
if (isDirectRun || process.argv.includes("--run")) {
  const rootDir = process.cwd();
  const pkgsDir = path.join(rootDir, "packages");
  const errors = checkPackageDependencies(pkgsDir);

  if (errors.length > 0) {
    console.error("Dependency Layering Violations Detected:");
    for (const err of errors) {
      console.error(` - ${err}`);
    }
    process.exit(1);
  } else {
    const count = fs
      .readdirSync(pkgsDir, { withFileTypes: true })
      .filter(
        (e) => e.isDirectory() && fs.existsSync(path.join(pkgsDir, e.name, "package.json")),
      ).length;
    console.log(
      `✓ Dependency direction check passed: all ${count} packages conform to layer rules.`,
    );
    process.exit(0);
  }
}
