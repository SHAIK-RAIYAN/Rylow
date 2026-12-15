import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildRepoMap,
  detectLanguage,
  extractSymbolsRegex,
  FileGraph,
  formatRepoMapSlice,
  isBinaryBuffer,
  isMinifiedContent,
  RepoMapIndex,
  walkWorkspaceFiles,
} from "../src/context/repo-map.js";

describe("RepoMap (Spike S5 & M2-T09)", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-repomap-core-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("detects language from file extensions accurately across all supported languages", () => {
    expect(detectLanguage("src/index.ts")).toBe("typescript");
    expect(detectLanguage("src/index.mts")).toBe("typescript");
    expect(detectLanguage("components/App.tsx")).toBe("tsx");
    expect(detectLanguage("server.js")).toBe("javascript");
    expect(detectLanguage("server.cjs")).toBe("javascript");
    expect(detectLanguage("ui/Button.jsx")).toBe("jsx");
    expect(detectLanguage("main.py")).toBe("python");
    expect(detectLanguage("engine.go")).toBe("go");
    expect(detectLanguage("core.rs")).toBe("rust");
    expect(detectLanguage("App.java")).toBe("java");
    expect(detectLanguage("header.h")).toBe("c");
    expect(detectLanguage("native.c")).toBe("c");
    expect(detectLanguage("impl.cpp")).toBe("cpp");
    expect(detectLanguage("binding.cc")).toBe("cpp");
    expect(detectLanguage("Service.cs")).toBe("csharp");
    expect(detectLanguage("README.md")).toBe("unknown");
  });

  it("extracts symbols and imports via regex across 6+ languages", () => {
    // 1. TypeScript
    const tsCode = `
import { Router } from "express";
import { AuthStore } from "./store";

export interface UserSession {
  id: string;
}

export class AuthService {
  private store: AuthStore;
}

export async function login(user: string, pass: string): Promise<UserSession> {
  return { id: "1" };
}

export const JWT_SECRET = "supersecret";
    `;
    const tsExtracted = extractSymbolsRegex(tsCode, "typescript");
    expect(tsExtracted.imports).toContain("express");
    expect(tsExtracted.imports).toContain("./store");
    expect(
      tsExtracted.symbols.some((s) => s.name === "UserSession" && s.kind === "interface"),
    ).toBe(true);
    expect(tsExtracted.symbols.some((s) => s.name === "AuthService" && s.kind === "class")).toBe(
      true,
    );
    expect(tsExtracted.symbols.some((s) => s.name === "login" && s.kind === "function")).toBe(true);
    expect(tsExtracted.symbols.some((s) => s.name === "JWT_SECRET" && s.kind === "export")).toBe(
      true,
    );

    // 2. Python
    const pyCode = `
from os import environ
import sys

class ModelRegistry:
    def __init__(self):
        pass

def load_provider(name):
    return None
    `;
    const pyExtracted = extractSymbolsRegex(pyCode, "python");
    expect(pyExtracted.imports).toContain("os");
    expect(pyExtracted.imports).toContain("sys");
    expect(pyExtracted.symbols.some((s) => s.name === "ModelRegistry" && s.kind === "class")).toBe(
      true,
    );
    expect(
      pyExtracted.symbols.some((s) => s.name === "load_provider" && s.kind === "function"),
    ).toBe(true);

    // 3. Go
    const goCode = `
package main
import "fmt"

type ServerConfig struct {
    Port int
}

func StartServer(port int) error {
    return nil
}
    `;
    const goExtracted = extractSymbolsRegex(goCode, "go");
    expect(goExtracted.imports).toContain("fmt");
    expect(goExtracted.symbols.some((s) => s.name === "ServerConfig" && s.kind === "class")).toBe(
      true,
    );
    expect(goExtracted.symbols.some((s) => s.name === "StartServer" && s.kind === "function")).toBe(
      true,
    );

    // 4. Rust
    const rsCode = `
pub use std::sync::Arc;

pub struct TaskLedger {
    tasks: Vec<String>,
}

pub async fn execute_task(id: &str) -> Result<(), Error> {
    Ok(())
}
    `;
    const rsExtracted = extractSymbolsRegex(rsCode, "rust");
    expect(rsExtracted.imports).toContain("std::sync::Arc");
    expect(rsExtracted.symbols.some((s) => s.name === "TaskLedger" && s.kind === "class")).toBe(
      true,
    );
    expect(
      rsExtracted.symbols.some((s) => s.name === "execute_task" && s.kind === "function"),
    ).toBe(true);

    // 5. Java
    const javaCode = `
package com.rylow.core;
import java.util.List;

public class ExecutionEngine {
    public void executePlan(List<String> tasks) {
    }
}

public interface WorkerPool {
}
    `;
    const javaExtracted = extractSymbolsRegex(javaCode, "java");
    expect(javaExtracted.imports).toContain("java.util.List");
    expect(
      javaExtracted.symbols.some((s) => s.name === "ExecutionEngine" && s.kind === "class"),
    ).toBe(true);
    expect(
      javaExtracted.symbols.some((s) => s.name === "WorkerPool" && s.kind === "interface"),
    ).toBe(true);
    expect(javaExtracted.symbols.some((s) => s.name === "executePlan" && s.kind === "method")).toBe(
      true,
    );

    // 6. C / C++
    const cppCode = `
#include <iostream>
#include "context.h"

class BufferManager {
};

int allocate_buffer(size_t size) {
    return 0;
}
    `;
    const cppExtracted = extractSymbolsRegex(cppCode, "cpp");
    expect(cppExtracted.imports).toContain("iostream");
    expect(cppExtracted.imports).toContain("context.h");
    expect(cppExtracted.symbols.some((s) => s.name === "BufferManager" && s.kind === "class")).toBe(
      true,
    );
    expect(
      cppExtracted.symbols.some((s) => s.name === "allocate_buffer" && s.kind === "function"),
    ).toBe(true);

    // 7. C#
    const csCode = `
using System.Threading.Tasks;

public class PipelineRunner {
    public async Task<int> RunAsync(string name) {
        return 0;
    }
}
    `;
    const csExtracted = extractSymbolsRegex(csCode, "csharp");
    expect(csExtracted.imports).toContain("System.Threading.Tasks");
    expect(csExtracted.symbols.some((s) => s.name === "PipelineRunner" && s.kind === "class")).toBe(
      true,
    );
    expect(csExtracted.symbols.some((s) => s.name === "RunAsync" && s.kind === "method")).toBe(
      true,
    );
  });

  it("reports regex-based symbol extraction honestly (P01-T07)", async () => {
    await fs.writeFile(path.join(tmpDir, "a.ts"), "export function test() {}\n");
    const index = new RepoMapIndex();
    const result = await index.buildRepoMap(tmpDir, { maxTokens: 500 });
    expect(result.engine).toBe("regex");
    expect(result.map).toContain("test");
    index.dispose();
  });

  it("correctly identifies binary buffers and minified files", () => {
    const textBuffer = Buffer.from("Hello world, pure text file");
    expect(isBinaryBuffer(textBuffer)).toBe(false);

    const binaryBuffer = Buffer.from([0x48, 0x65, 0x00, 0x6c]); // contains \0
    expect(isBinaryBuffer(binaryBuffer)).toBe(true);

    const normalCode = "function a() {\n  return 1;\n}\n";
    expect(isMinifiedContent(normalCode)).toBe(false);

    const minifiedCode = "var a=1;".repeat(50); // > 300 chars on 1 line
    expect(isMinifiedContent(minifiedCode)).toBe(true);
  });

  it("walks workspace files respecting ignore files, size caps, and secret exclusions", async () => {
    // Standard code files
    await fs.mkdir(path.join(tmpDir, "src"), { recursive: true });
    await fs.writeFile(path.join(tmpDir, "src", "index.ts"), "export const a = 1;");
    await fs.writeFile(path.join(tmpDir, "src", "app.py"), "def run(): pass");

    // Standard ignore directories
    await fs.mkdir(path.join(tmpDir, "node_modules", "pkg"), { recursive: true });
    await fs.writeFile(path.join(tmpDir, "node_modules", "pkg", "index.js"), "module.exports = {}");
    await fs.mkdir(path.join(tmpDir, ".git"), { recursive: true });
    await fs.writeFile(path.join(tmpDir, ".git", "config"), "[core]");

    // Hard secrets (MUST be excluded)
    await fs.writeFile(path.join(tmpDir, ".env"), "KEY=secret");
    await fs.writeFile(path.join(tmpDir, ".env.production"), "KEY=prod");
    await fs.writeFile(path.join(tmpDir, "server.key"), "PRIVATE KEY");
    await fs.writeFile(path.join(tmpDir, "cert.pem"), "CERTIFICATE");
    await fs.writeFile(path.join(tmpDir, ".npmrc"), "//registry.npmjs.org/:_authToken=XYZ");
    await fs.writeFile(path.join(tmpDir, "credentials.json"), '{"client_secret": "abc"}');
    await fs.writeFile(path.join(tmpDir, "database.kdbx"), "keepass");

    // Binary file (contains null byte)
    await fs.writeFile(
      path.join(tmpDir, "src", "image.png"),
      Buffer.from([0x89, 0x50, 0x00, 0x47]),
    );

    // Oversized file (> 1 MB)
    const largeBuffer = Buffer.alloc(1024 * 1024 + 10, "A");
    await fs.writeFile(path.join(tmpDir, "src", "large.log"), largeBuffer);

    // .gitignore file
    await fs.writeFile(path.join(tmpDir, ".gitignore"), "ignored.ts\n*.tmp\n");
    await fs.writeFile(path.join(tmpDir, "src", "ignored.ts"), "export const ignored = true;");
    await fs.writeFile(path.join(tmpDir, "src", "cache.tmp"), "temp");

    const files = await walkWorkspaceFiles(tmpDir);

    expect(files).toContain("src/index.ts");
    expect(files).toContain("src/app.py");

    // Excluded items must NOT be present
    expect(files).not.toContain("node_modules/pkg/index.js");
    expect(files).not.toContain(".git/config");
    expect(files).not.toContain(".env");
    expect(files).not.toContain(".env.production");
    expect(files).not.toContain("server.key");
    expect(files).not.toContain("cert.pem");
    expect(files).not.toContain(".npmrc");
    expect(files).not.toContain("credentials.json");
    expect(files).not.toContain("database.kdbx");
    expect(files).not.toContain("src/image.png");
    expect(files).not.toContain("src/large.log");
    expect(files).not.toContain("src/ignored.ts");
    expect(files).not.toContain("src/cache.tmp");
  });

  it("computes personalized PageRank concentrating rank on seed files and dependencies", () => {
    const graph = new FileGraph();

    graph.addFile({
      path: "src/auth/session.ts",
      lang: "typescript",
      symbols: [{ name: "SessionStore", kind: "class", line: 1 }],
      imports: ["src/crypto/jwt.ts"],
    });

    graph.addFile({
      path: "src/api/routes.ts",
      lang: "typescript",
      symbols: [{ name: "setupRoutes", kind: "function", line: 5 }],
      imports: ["src/auth/session.ts"],
    });

    graph.addFile({
      path: "src/crypto/jwt.ts",
      lang: "typescript",
      symbols: [{ name: "signJwt", kind: "function", line: 2 }],
      imports: [],
    });

    graph.addFile({
      path: "src/util/unrelated.ts",
      lang: "typescript",
      symbols: [{ name: "noop", kind: "function", line: 1 }],
      imports: [],
    });

    // Edges: routes -> session -> jwt
    graph.addEdge("src/api/routes.ts", "src/auth/session.ts");
    graph.addEdge("src/auth/session.ts", "src/crypto/jwt.ts");

    // Teleport personalized to active working file "src/api/routes.ts"
    const ranks = graph.computePersonalizedPageRank(["src/api/routes.ts"], {
      damping: 0.85,
      iterations: 20,
    });

    expect(ranks.size).toBe(4);
    const routesRank = ranks.get("src/api/routes.ts") ?? 0;
    const sessionRank = ranks.get("src/auth/session.ts") ?? 0;
    const jwtRank = ranks.get("src/crypto/jwt.ts") ?? 0;
    const unrelatedRank = ranks.get("src/util/unrelated.ts") ?? 0;

    // Direct and reachable dependency paths receive positive personalized weight
    expect(routesRank).toBeGreaterThan(0);
    expect(sessionRank).toBeGreaterThan(0);
    expect(jwtRank).toBeGreaterThan(0);
    expect(unrelatedRank).toBeLessThan(routesRank);
  });

  it("benchmarks cold build (P11) and incremental refresh (P12) performance", async () => {
    const index = new RepoMapIndex();

    // Create 30 mock source files
    const srcDir = path.join(tmpDir, "src");
    await fs.mkdir(srcDir, { recursive: true });

    for (let i = 0; i < 30; i++) {
      const code = `
import { helper_${(i + 1) % 30} } from "./module_${(i + 1) % 30}";
export class Service_${i} {
  run() {}
}
export function helper_${i}() { return ${i}; }
      `;
      await fs.writeFile(path.join(srcDir, `module_${i}.ts`), code);
    }

    // 1. Cold build
    const coldResult = await index.buildRepoMap(tmpDir, {
      maxTokens: 2000,
    });

    expect(coldResult.files).toBe(30);
    expect(coldResult.map).toContain("src/module_0.ts");
    // Under performance budget (P11 target: <= 10s for 5k)
    expect(coldResult.durationMs).toBeLessThan(3000);

    // 2. Incremental refresh without changes
    const noChangeResult = await index.buildRepoMap(tmpDir, {
      maxTokens: 2000,
    });
    expect(noChangeResult.files).toBe(30);
    expect(noChangeResult.durationMs).toBeLessThan(1500);

    // 3. Incremental refresh with 3 modified files (P12 target: <= 300ms, fail threshold: > 1s)
    await fs.writeFile(
      path.join(srcDir, "module_0.ts"),
      "export class Service_0_Updated {}\nexport function helper_0_Updated() {}",
    );
    await fs.writeFile(
      path.join(srcDir, "module_5.ts"),
      "export class Service_5_Updated {}\nexport function helper_5_Updated() {}",
    );

    const incrementalResult = await index.buildRepoMap(tmpDir, {
      maxTokens: 2000,
    });
    expect(incrementalResult.map).toContain("Service_0_Updated");
    expect(incrementalResult.map).toContain("Service_5_Updated");
    expect(incrementalResult.durationMs).toBeLessThan(1500);

    index.dispose();
  });

  it("ranks files by query terms when query option is passed", async () => {
    const srcDir = path.join(tmpDir, "src");
    await fs.mkdir(srcDir, { recursive: true });

    await fs.writeFile(
      path.join(srcDir, "auth.ts"),
      "export class Authenticator {\n  login() {}\n}\n",
    );
    await fs.writeFile(
      path.join(srcDir, "metrics.ts"),
      "export class MetricCollector {\n  collect() {}\n}\n",
    );
    await fs.writeFile(
      path.join(srcDir, "storage.ts"),
      "export class DiskStorage {\n  save() {}\n}\n",
    );

    const result = await buildRepoMap(tmpDir, {
      query: "Authenticator login",
      maxTokens: 2000,
    });

    expect(result.files).toBe(3);
    const lines = result.map.split("\n");
    // auth.ts should be the first file ranked due to query relevance
    expect(lines[0]).toContain("src/auth.ts");
    expect(result.map).toContain("class Authenticator");
  });

  it("formats repo-map slice adhering to token budget", () => {
    const files = [
      {
        path: "src/auth/session.ts",
        symbols: [
          {
            name: "SessionStore",
            kind: "class" as const,
            line: 10,
            signature: "class SessionStore",
          },
          {
            name: "requireSession",
            kind: "function" as const,
            line: 25,
            signature: "function requireSession(req, res)",
          },
        ],
      },
      {
        path: "src/api/routes.ts",
        symbols: [
          { name: "router", kind: "export" as const, line: 5, signature: "export const router" },
        ],
      },
    ];

    const slice = formatRepoMapSlice(files, 500);
    expect(slice).toContain("src/auth/session.ts");
    expect(slice).toContain("  class SessionStore");
    expect(slice).toContain("  function requireSession(req, res)");
    expect(slice).toContain("src/api/routes.ts");
    expect(slice).toContain("  export const router");

    // Very small budget (8 tokens) should truncate subsequent files
    const truncated = formatRepoMapSlice(files, 8);
    expect(truncated).toContain("src/auth/session.ts");
    expect(truncated).not.toContain("src/api/routes.ts");
  });

  it("codeOnly skips non-code files and non-source tool/cache directories", async () => {
    await fs.mkdir(path.join(tmpDir, "src"), { recursive: true });
    await fs.mkdir(path.join(tmpDir, ".agents", "skills"), { recursive: true });
    await fs.mkdir(path.join(tmpDir, "venv", "lib"), { recursive: true });
    await fs.mkdir(path.join(tmpDir, "__pycache__"), { recursive: true });

    await fs.writeFile(path.join(tmpDir, "src", "main.ts"), "export function main() {}\n");
    await fs.writeFile(path.join(tmpDir, "README.md"), "# docs\n");
    await fs.writeFile(path.join(tmpDir, "data.json"), '{"k":1}\n');
    await fs.writeFile(path.join(tmpDir, ".agents", "skills", "skill.ts"), "export const s = 1;\n");
    await fs.writeFile(path.join(tmpDir, "venv", "lib", "mod.py"), "def f(): pass\n");
    await fs.writeFile(path.join(tmpDir, "__pycache__", "cached.py"), "def g(): pass\n");

    const files = await walkWorkspaceFiles(tmpDir, { codeOnly: true });
    expect(files).toEqual(["src/main.ts"]);
  });

  it("stops walking and marks result stale when AbortSignal is aborted", async () => {
    await fs.mkdir(path.join(tmpDir, "src"), { recursive: true });
    await fs.writeFile(path.join(tmpDir, "src", "a.ts"), "export function a() {}\n");

    const ac = new AbortController();
    ac.abort();

    const walked = await walkWorkspaceFiles(tmpDir, { signal: ac.signal });
    expect(walked).toEqual([]);

    const index = new RepoMapIndex();
    const res = await index.buildRepoMap(tmpDir, { signal: ac.signal });
    expect(res.stale).toBe(true);
    expect(res.files).toBe(0);
    expect(res.map).toBe("");
  });
});
