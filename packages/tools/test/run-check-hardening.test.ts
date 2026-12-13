import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChecksResolver, executeRunCheck } from "../src/checks/index.js";

describe("run_check hardening (P08-T04)", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-check-hard-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const node = (code: string) => [process.execPath, "-e", code];

  it.each([
    "a & echo pwned",
    "a | b",
    "a > b",
    "a < b",
    "a ^ b",
    "%PATH%",
    'a"b',
    "a`b",
    "a\nb",
    "a\rb",
    "--config=evil.js",
    "-x",
  ])("rejects target %j with INVALID_TARGET and runs nothing", async (target) => {
    const marker = path.join(dir, "ran.txt");
    const res = await executeRunCheck({ kind: "test", target, fix: false }, dir, {
      settingsCommands: {
        test: node(`require("fs").writeFileSync(${JSON.stringify(marker)}, "x")`),
      },
    });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("INVALID_TARGET");
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("passes a safe target as one argv element", async () => {
    const res = await executeRunCheck(
      { kind: "test", target: "src/a b.test.ts", fix: false },
      dir,
      {
        settingsCommands: { test: node("process.exit(0)") },
      },
    );
    expect(res.ok).toBe(true);
    expect(res.data?.command.at(-1)).toBe("src/a b.test.ts");
  });

  describe("check mode never writes", () => {
    it("biome format detection has no --write; fix adds it", async () => {
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "x" }));
      fs.writeFileSync(path.join(dir, "biome.json"), "{}");
      const resolver = new ChecksResolver();
      expect(resolver.resolveCommand("format", dir)?.command).toEqual([
        "npx",
        "@biomejs/biome",
        "format",
        ".",
      ]);
      expect(resolver.resolveCommand("format", dir)?.command).not.toContain("--write");
    });

    it("a format script that writes is replaced by a check script or biome in check mode", () => {
      fs.writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({
          scripts: { format: "prettier --write .", "format:check": "prettier --check ." },
        }),
      );
      const r = new ChecksResolver();
      expect(r.resolveCommand("format", dir)?.command.join(" ")).toBe("npm run format:check");
      expect(r.resolveCommand("format", dir, { fix: true })?.command.join(" ")).toBe(
        "npm run format",
      );
    });

    it("a writing format script with no read-only alternative is not auto-detected", () => {
      fs.writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({ scripts: { format: "biome format --write ." } }),
      );
      expect(new ChecksResolver().resolveCommand("format", dir)).toBeUndefined();
    });

    it("a lint script with --fix falls back to read-only biome check", () => {
      fs.writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({ scripts: { lint: "eslint --fix ." } }),
      );
      fs.writeFileSync(path.join(dir, "biome.json"), "{}");
      const r = new ChecksResolver();
      expect(r.resolveCommand("lint", dir)?.command).toEqual([
        "npx",
        "@biomejs/biome",
        "check",
        ".",
      ]);
      expect(r.resolveCommand("lint", dir, { fix: true })?.command.join(" ")).toBe("npm run lint");
    });

    it("make fmt is only used when fixing", () => {
      fs.writeFileSync(path.join(dir, "Makefile"), "fmt:\n\tgofmt -w .\n");
      const r = new ChecksResolver();
      expect(r.resolveCommand("format", dir)).toBeUndefined();
      expect(r.resolveCommand("format", dir, { fix: true })?.command).toEqual(["make", "fmt"]);
    });

    it("run_check appends --write to biome format only when fix is true", async () => {
      // Not executed for real: use a resolver whose command is a harmless node program.
      const run = async (fix: boolean) => {
        const res = await executeRunCheck({ kind: "format", fix }, dir, {
          resolver: {
            resolveCommand: () => ({
              kind: "format",
              command: [process.execPath, "-e", "process.exit(0)", "--", "biome"],
              source: "settings",
              confirmed: true,
            }),
          } as unknown as ChecksResolver,
        });
        return res.data?.command ?? [];
      };
      expect(await run(false)).not.toContain("--write");
      expect(await run(true)).toContain("--write");
    });
  });
});
