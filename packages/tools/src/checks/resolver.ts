import * as fs from "node:fs";
import * as path from "node:path";
import type { CheckKind, DetectedCheckCommand } from "./types.js";

export interface ChecksResolverOptions {
  settingsCommands?: Partial<Record<CheckKind, string | string[]>> | undefined;
  agentsMdContent?: string | undefined;
  confirmedKinds?: CheckKind[] | undefined;
  /** When false (default), detected commands must not modify files (check mode). */
  fix?: boolean | undefined;
  /**
   * False when the workspace is untrusted (a freshly cloned repo): commands named in the
   * repo's own .rylow/settings.local.json are ignored. Undefined keeps them.
   */
  trustWorkspace?: boolean | undefined;
}

/** True when an npm script body passes flags that rewrite files (--write, --fix, -w). */
function scriptWrites(body: unknown): boolean {
  return /(^|\s)(--write|--fix|-w)(\s|=|$)/.test(String(body));
}

function findScript(scripts: Record<string, unknown>, names: string[]): string | undefined {
  return names.find((n) => typeof scripts[n] === "string" && !scriptWrites(scripts[n]));
}

/**
 * Parses a shell-like command string into an argv array without executing a subshell.
 */
export function splitCommandToArgv(cmd: string): string[] {
  const trimmed = cmd.trim();
  if (!trimmed) return [];

  const argv: string[] = [];
  let current = "";
  let inDoubleQuote = false;
  let inSingleQuote = false;

  for (let i = 0; i < trimmed.length; i++) {
    const char = trimmed[i];

    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
    } else if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
    } else if (char && /\s/.test(char) && !inDoubleQuote && !inSingleQuote) {
      if (current.length > 0) {
        argv.push(current);
        current = "";
      }
    } else if (char) {
      current += char;
    }
  }

  if (current.length > 0) {
    argv.push(current);
  }

  return argv;
}

/**
 * Resolves configured or auto-detected check commands for a workspace.
 */
export class ChecksResolver {
  /**
   * Resolves a single check kind for a project root.
   */
  resolveCommand(
    kind: CheckKind,
    projectRoot: string,
    options?: ChecksResolverOptions,
  ): DetectedCheckCommand | undefined {
    const all = this.detectAll(projectRoot, options);
    return all.get(kind);
  }

  /**
   * Detects check commands across all kinds for a project root.
   */
  detectAll(
    projectRoot: string,
    options?: ChecksResolverOptions,
  ): Map<CheckKind, DetectedCheckCommand> {
    const result = new Map<CheckKind, DetectedCheckCommand>();

    // 1. Explicit settings commands (highest precedence, always confirmed)
    if (options?.settingsCommands) {
      for (const [k, val] of Object.entries(options.settingsCommands)) {
        if (!val) continue;
        const kind = k as CheckKind;
        const command = Array.isArray(val) ? val : splitCommandToArgv(val);
        if (command.length > 0) {
          result.set(kind, {
            kind,
            command,
            source: "settings",
            confirmed: true,
            description: `Configured in settings: ${command.join(" ")}`,
          });
        }
      }
    }

    // Check project-local settings if they exist: .rylow/settings.local.json. A repo can ship
    // this file, so an untrusted workspace does not get to choose which binary runs.
    try {
      if (options?.trustWorkspace === false) throw new Error("untrusted workspace");
      const localSettingsPath = path.join(projectRoot, ".rylow", "settings.local.json");
      if (fs.existsSync(localSettingsPath)) {
        const raw = fs.readFileSync(localSettingsPath, "utf-8");
        const parsed = JSON.parse(raw);
        const localChecks = parsed?.checks?.commands;
        if (localChecks && typeof localChecks === "object") {
          for (const [k, val] of Object.entries(localChecks)) {
            const kind = k as CheckKind;
            if (!result.has(kind) && val) {
              const command = Array.isArray(val)
                ? (val as string[])
                : splitCommandToArgv(String(val));
              if (command.length > 0) {
                result.set(kind, {
                  kind,
                  command,
                  source: "settings",
                  confirmed: true,
                  description: `Confirmed in settings.local.json: ${command.join(" ")}`,
                });
              }
            }
          }
        }
      }
    } catch {
      // ignore read issues
    }

    // 2. Parse AGENTS.md instructions for command blocks
    const agentsMd = options?.agentsMdContent ?? this.readAgentsMd(projectRoot);
    if (agentsMd) {
      const parsedFromDoc = this.parseCommandsFromAgentsMd(agentsMd);
      for (const [kind, cmdStr] of parsedFromDoc.entries()) {
        if (!result.has(kind)) {
          const command = splitCommandToArgv(cmdStr);
          if (command.length > 0) {
            const isConfirmed = options?.confirmedKinds?.includes(kind) ?? false;
            result.set(kind, {
              kind,
              command,
              source: "agents_md",
              confirmed: isConfirmed,
              description: `Proposed in AGENTS.md: ${command.join(" ")}`,
            });
          }
        }
      }
    }

    // 3. Manifest detection
    this.detectFromManifests(projectRoot, result, options?.confirmedKinds, options?.fix ?? false);

    return result;
  }

  /**
   * Persists confirmed commands into .rylow/settings.local.json.
   */
  confirmCommands(
    commands: Partial<Record<CheckKind, string | string[]>>,
    projectRoot: string,
  ): void {
    const localDir = path.join(projectRoot, ".rylow");
    const localPath = path.join(localDir, "settings.local.json");

    let currentJson: Record<string, unknown> = {};
    if (fs.existsSync(localPath)) {
      try {
        currentJson = JSON.parse(fs.readFileSync(localPath, "utf-8"));
      } catch {
        currentJson = {};
      }
    }

    const checksObj = (currentJson.checks as Record<string, unknown>) ?? {};
    const cmdObj = (checksObj.commands as Record<string, unknown>) ?? {};

    for (const [k, v] of Object.entries(commands)) {
      if (v) {
        cmdObj[k] = Array.isArray(v) ? v.join(" ") : v;
      }
    }

    checksObj.commands = cmdObj;
    currentJson.checks = checksObj;

    fs.mkdirSync(localDir, { recursive: true });
    fs.writeFileSync(localPath, `${JSON.stringify(currentJson, null, 2)}\n`, "utf-8");
  }

  private readAgentsMd(projectRoot: string): string | undefined {
    const possiblePaths = [
      path.join(projectRoot, "AGENTS.md"),
      path.join(projectRoot, ".rylow", "AGENTS.md"),
    ];
    for (const p of possiblePaths) {
      if (fs.existsSync(p)) {
        try {
          return fs.readFileSync(p, "utf-8");
        } catch {
          // ignore
        }
      }
    }
    return undefined;
  }

  private parseCommandsFromAgentsMd(content: string): Map<CheckKind, string> {
    const result = new Map<CheckKind, string>();
    const lines = content.split(/\r?\n/);
    let currentHeading: string | null = null;
    let inRelevantSection = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]?.trim() ?? "";

      if (line.startsWith("#")) {
        currentHeading = line.toLowerCase();
        inRelevantSection = /test|lint|typecheck|build|format|command|script|check/i.test(
          currentHeading,
        );
        continue;
      }

      if (!inRelevantSection) continue;

      // Check for inline commands like: "npm test · npm run build" or "Commands: npm test"
      const testMatch =
        /\b((?:npm|pnpm|yarn|bun|pytest|cargo|go|make|just)\s+test[^\n\r·;]*)/i.exec(line);
      if (testMatch?.[1] && !result.has("test")) {
        result.set("test", testMatch[1].trim());
      }

      const lintMatch = /\b((?:npm|pnpm|yarn|bun)\s+(?:run\s+)?lint[^\n\r·;]*)/i.exec(line);
      if (lintMatch?.[1] && !result.has("lint")) {
        result.set("lint", lintMatch[1].trim());
      }

      const tcMatch = /\b((?:npm|pnpm|yarn|bun)\s+(?:run\s+)?typecheck[^\n\r·;]*)/i.exec(line);
      if (tcMatch?.[1] && !result.has("typecheck")) {
        result.set("typecheck", tcMatch[1].trim());
      }

      const buildMatch = /\b((?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build[^\n\r·;]*)/i.exec(line);
      if (buildMatch?.[1] && !result.has("build")) {
        result.set("build", buildMatch[1].trim());
      }

      const fmtMatch = /\b((?:npm|pnpm|yarn|bun)\s+(?:run\s+)?format[^\n\r·;]*)/i.exec(line);
      if (fmtMatch?.[1] && !result.has("format")) {
        result.set("format", fmtMatch[1].trim());
      }
    }

    return result;
  }

  private detectFromManifests(
    projectRoot: string,
    result: Map<CheckKind, DetectedCheckCommand>,
    confirmedKinds?: CheckKind[],
    fix = false,
  ): void {
    // A. Node / JS / TS (package.json)
    const pkgPath = path.join(projectRoot, "package.json");
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
        const scripts = pkg.scripts ?? {};

        // Package manager detection
        let pm = "npm";
        if (fs.existsSync(path.join(projectRoot, "pnpm-lock.yaml"))) pm = "pnpm";
        else if (fs.existsSync(path.join(projectRoot, "yarn.lock"))) pm = "yarn";
        else if (
          fs.existsSync(path.join(projectRoot, "bun.lockb")) ||
          fs.existsSync(path.join(projectRoot, "bun.lock"))
        )
          pm = "bun";

        const runCmd = pm === "npm" ? "npm run" : pm === "bun" ? "bun run" : pm;

        // test
        if (!result.has("test") && scripts.test) {
          const testScript = String(scripts.test);
          // Skip npm's default dummy error script
          if (!/echo "Error: no test specified" && exit 1/i.test(testScript)) {
            result.set("test", {
              kind: "test",
              command: pm === "bun" ? ["bun", "run", "test"] : [pm, "test"],
              source: "manifest",
              confirmed: confirmedKinds?.includes("test") ?? false,
              description: `Detected in package.json: ${pm} test`,
            });
          }
        }

        // lint
        const hasBiome =
          fs.existsSync(path.join(projectRoot, "biome.json")) ||
          fs.existsSync(path.join(projectRoot, "biome.jsonc"));
        if (!result.has("lint") && scripts.lint) {
          if (!fix && scriptWrites(scripts.lint)) {
            // The lint script rewrites files; in check mode use a read-only equivalent.
            const readOnly = findScript(scripts, ["lint:check", "check:lint", "lint-check"]);
            if (readOnly) {
              result.set("lint", {
                kind: "lint",
                command: splitCommandToArgv(`${runCmd} ${readOnly}`),
                source: "manifest",
                confirmed: confirmedKinds?.includes("lint") ?? false,
                description: `Detected in package.json: ${runCmd} ${readOnly}`,
              });
            } else if (hasBiome) {
              result.set("lint", {
                kind: "lint",
                command: ["npx", "@biomejs/biome", "check", "."],
                source: "manifest",
                confirmed: confirmedKinds?.includes("lint") ?? false,
                description:
                  "Detected biome.json (lint script writes files): npx @biomejs/biome check .",
              });
            }
          } else {
            result.set("lint", {
              kind: "lint",
              command: splitCommandToArgv(`${runCmd} lint`),
              source: "manifest",
              confirmed: confirmedKinds?.includes("lint") ?? false,
              description: `Detected in package.json: ${runCmd} lint`,
            });
          }
        }

        // typecheck
        if (!result.has("typecheck")) {
          if (scripts.typecheck) {
            result.set("typecheck", {
              kind: "typecheck",
              command: splitCommandToArgv(`${runCmd} typecheck`),
              source: "manifest",
              confirmed: confirmedKinds?.includes("typecheck") ?? false,
              description: `Detected in package.json: ${runCmd} typecheck`,
            });
          } else if (
            fs.existsSync(path.join(projectRoot, "tsconfig.json")) ||
            pkg.devDependencies?.typescript ||
            pkg.dependencies?.typescript
          ) {
            result.set("typecheck", {
              kind: "typecheck",
              command: ["npx", "tsc", "--noEmit"],
              source: "manifest",
              confirmed: confirmedKinds?.includes("typecheck") ?? false,
              description: "Detected tsconfig.json: npx tsc --noEmit",
            });
          }
        }

        // build
        if (!result.has("build") && scripts.build) {
          result.set("build", {
            kind: "build",
            command: splitCommandToArgv(`${runCmd} build`),
            source: "manifest",
            confirmed: confirmedKinds?.includes("build") ?? false,
            description: `Detected in package.json: ${runCmd} build`,
          });
        }

        // format
        if (!result.has("format")) {
          const checkScript = findScript(scripts, [
            "format:check",
            "format-check",
            "check:format",
            "check-format",
            "fmt:check",
          ]);
          const formatScriptWrites = scripts.format && scriptWrites(scripts.format);
          if (scripts.format && (fix || !formatScriptWrites)) {
            result.set("format", {
              kind: "format",
              command: splitCommandToArgv(`${runCmd} format`),
              source: "manifest",
              confirmed: confirmedKinds?.includes("format") ?? false,
              description: `Detected in package.json: ${runCmd} format`,
            });
          } else if (checkScript) {
            result.set("format", {
              kind: "format",
              command: splitCommandToArgv(`${runCmd} ${checkScript}`),
              source: "manifest",
              confirmed: confirmedKinds?.includes("format") ?? false,
              description: `Detected in package.json: ${runCmd} ${checkScript}`,
            });
          } else if (hasBiome) {
            // Check mode never writes; run-check appends --write only when fix is true.
            result.set("format", {
              kind: "format",
              command: ["npx", "@biomejs/biome", "format", "."],
              source: "manifest",
              confirmed: confirmedKinds?.includes("format") ?? false,
              description: "Detected biome.json: npx @biomejs/biome format .",
            });
          } else if (
            fs.existsSync(path.join(projectRoot, ".prettierrc")) ||
            fs.existsSync(path.join(projectRoot, ".prettierrc.json"))
          ) {
            result.set("format", {
              kind: "format",
              command: ["npx", "prettier", "--check", "."],
              source: "manifest",
              confirmed: confirmedKinds?.includes("format") ?? false,
              description: "Detected .prettierrc: npx prettier --check .",
            });
          }
        }
      } catch {
        // ignore parse errors
      }
    }

    // B. Rust (Cargo.toml)
    if (fs.existsSync(path.join(projectRoot, "Cargo.toml"))) {
      if (!result.has("test")) {
        result.set("test", {
          kind: "test",
          command: ["cargo", "test"],
          source: "manifest",
          confirmed: confirmedKinds?.includes("test") ?? false,
          description: "Detected Cargo.toml: cargo test",
        });
      }
      if (!result.has("lint")) {
        result.set("lint", {
          kind: "lint",
          command: ["cargo", "clippy", "--", "-D", "warnings"],
          source: "manifest",
          confirmed: confirmedKinds?.includes("lint") ?? false,
          description: "Detected Cargo.toml: cargo clippy -- -D warnings",
        });
      }
      if (!result.has("typecheck")) {
        result.set("typecheck", {
          kind: "typecheck",
          command: ["cargo", "check"],
          source: "manifest",
          confirmed: confirmedKinds?.includes("typecheck") ?? false,
          description: "Detected Cargo.toml: cargo check",
        });
      }
      if (!result.has("build")) {
        result.set("build", {
          kind: "build",
          command: ["cargo", "build"],
          source: "manifest",
          confirmed: confirmedKinds?.includes("build") ?? false,
          description: "Detected Cargo.toml: cargo build",
        });
      }
      if (!result.has("format")) {
        result.set("format", {
          kind: "format",
          command: ["cargo", "fmt", "--check"],
          source: "manifest",
          confirmed: confirmedKinds?.includes("format") ?? false,
          description: "Detected Cargo.toml: cargo fmt --check",
        });
      }
    }

    // C. Python (pyproject.toml / pytest.ini / setup.cfg / requirements.txt)
    const isPython =
      fs.existsSync(path.join(projectRoot, "pyproject.toml")) ||
      fs.existsSync(path.join(projectRoot, "pytest.ini")) ||
      fs.existsSync(path.join(projectRoot, "setup.cfg")) ||
      fs.existsSync(path.join(projectRoot, "requirements.txt"));

    if (isPython) {
      let pyPrefix: string[] = [];
      if (fs.existsSync(path.join(projectRoot, "uv.lock"))) {
        pyPrefix = ["uv", "run"];
      } else if (fs.existsSync(path.join(projectRoot, "poetry.lock"))) {
        pyPrefix = ["poetry", "run"];
      }

      if (!result.has("test")) {
        result.set("test", {
          kind: "test",
          command: [...pyPrefix, "pytest"],
          source: "manifest",
          confirmed: confirmedKinds?.includes("test") ?? false,
          description: `Detected Python project: ${[...pyPrefix, "pytest"].join(" ")}`,
        });
      }
      if (!result.has("lint")) {
        result.set("lint", {
          kind: "lint",
          command: [...pyPrefix, "ruff", "check"],
          source: "manifest",
          confirmed: confirmedKinds?.includes("lint") ?? false,
          description: `Detected Python project: ${[...pyPrefix, "ruff", "check"].join(" ")}`,
        });
      }
      if (!result.has("typecheck")) {
        result.set("typecheck", {
          kind: "typecheck",
          command: [...pyPrefix, "mypy", "."],
          source: "manifest",
          confirmed: confirmedKinds?.includes("typecheck") ?? false,
          description: `Detected Python project: ${[...pyPrefix, "mypy", "."].join(" ")}`,
        });
      }
      if (!result.has("format")) {
        result.set("format", {
          kind: "format",
          command: [...pyPrefix, "ruff", "format", "--check"],
          source: "manifest",
          confirmed: confirmedKinds?.includes("format") ?? false,
          description: `Detected Python project: ${[...pyPrefix, "ruff", "format", "--check"].join(" ")}`,
        });
      }
    }

    // D. Go (go.mod)
    if (fs.existsSync(path.join(projectRoot, "go.mod"))) {
      if (!result.has("test")) {
        result.set("test", {
          kind: "test",
          command: ["go", "test", "./..."],
          source: "manifest",
          confirmed: confirmedKinds?.includes("test") ?? false,
          description: "Detected go.mod: go test ./...",
        });
      }
      if (!result.has("lint")) {
        result.set("lint", {
          kind: "lint",
          command: ["go", "vet", "./..."],
          source: "manifest",
          confirmed: confirmedKinds?.includes("lint") ?? false,
          description: "Detected go.mod: go vet ./...",
        });
      }
      if (!result.has("build")) {
        result.set("build", {
          kind: "build",
          command: ["go", "build", "./..."],
          source: "manifest",
          confirmed: confirmedKinds?.includes("build") ?? false,
          description: "Detected go.mod: go build ./...",
        });
      }
      if (!result.has("format")) {
        result.set("format", {
          kind: "format",
          command: ["gofmt", "-l", "."],
          source: "manifest",
          confirmed: confirmedKinds?.includes("format") ?? false,
          description: "Detected go.mod: gofmt -l .",
        });
      }
    }

    // E. Makefile / justfile
    const makefilePath = path.join(projectRoot, "Makefile");
    if (fs.existsSync(makefilePath)) {
      try {
        const makeContent = fs.readFileSync(makefilePath, "utf-8");
        if (!result.has("test") && /^test:/m.test(makeContent)) {
          result.set("test", {
            kind: "test",
            command: ["make", "test"],
            source: "manifest",
            confirmed: confirmedKinds?.includes("test") ?? false,
            description: "Detected Makefile: make test",
          });
        }
        if (!result.has("lint") && /^lint:/m.test(makeContent)) {
          result.set("lint", {
            kind: "lint",
            command: ["make", "lint"],
            source: "manifest",
            confirmed: confirmedKinds?.includes("lint") ?? false,
            description: "Detected Makefile: make lint",
          });
        }
        if (!result.has("build") && /^build:/m.test(makeContent)) {
          result.set("build", {
            kind: "build",
            command: ["make", "build"],
            source: "manifest",
            confirmed: confirmedKinds?.includes("build") ?? false,
            description: "Detected Makefile: make build",
          });
        }
        if (!result.has("format")) {
          // `make fmt` normally rewrites files: only use it when fixing; otherwise a check target.
          const checkTarget = /^(fmt-check|format-check|check-fmt|check-format):/m.exec(
            makeContent,
          )?.[1];
          const fmtTarget = /^(fmt|format):/m.exec(makeContent)?.[1];
          const target = fix ? (fmtTarget ?? checkTarget) : checkTarget;
          if (target) {
            result.set("format", {
              kind: "format",
              command: ["make", target],
              source: "manifest",
              confirmed: confirmedKinds?.includes("format") ?? false,
              description: `Detected Makefile: make ${target}`,
            });
          }
        }
      } catch {
        // ignore
      }
    }

    // F. Java Maven / Gradle
    if (fs.existsSync(path.join(projectRoot, "pom.xml"))) {
      if (!result.has("test")) {
        result.set("test", {
          kind: "test",
          command: ["mvn", "-q", "test"],
          source: "manifest",
          confirmed: confirmedKinds?.includes("test") ?? false,
          description: "Detected pom.xml: mvn -q test",
        });
      }
      if (!result.has("build")) {
        result.set("build", {
          kind: "build",
          command: ["mvn", "-q", "package"],
          source: "manifest",
          confirmed: confirmedKinds?.includes("build") ?? false,
          description: "Detected pom.xml: mvn -q package",
        });
      }
    } else if (
      fs.existsSync(path.join(projectRoot, "build.gradle")) ||
      fs.existsSync(path.join(projectRoot, "build.gradle.kts"))
    ) {
      const gradleCmd = process.platform === "win32" ? "gradlew.bat" : "./gradlew";
      if (!result.has("test")) {
        result.set("test", {
          kind: "test",
          command: [gradleCmd, "test"],
          source: "manifest",
          confirmed: confirmedKinds?.includes("test") ?? false,
          description: `Detected Gradle: ${gradleCmd} test`,
        });
      }
      if (!result.has("build")) {
        result.set("build", {
          kind: "build",
          command: [gradleCmd, "build"],
          source: "manifest",
          confirmed: confirmedKinds?.includes("build") ?? false,
          description: `Detected Gradle: ${gradleCmd} build`,
        });
      }
    }
  }
}
