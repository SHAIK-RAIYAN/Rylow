import { afterEach, describe, expect, it } from "vitest";
import {
  detectLanguage,
  extractSymbolsRegex,
  FileGraph,
  formatRepoMapSlice,
  TreeSitterGrammarLoader,
} from "../src/context/repo-map.js";

describe("RepoMap & Tree-sitter (Spike S5)", () => {
  let loader: TreeSitterGrammarLoader | null = null;

  afterEach(() => {
    if (loader) {
      loader.dispose();
      loader = null;
    }
  });

  it("detects language from file extensions accurately", () => {
    expect(detectLanguage("src/index.ts")).toBe("typescript");
    expect(detectLanguage("components/App.tsx")).toBe("tsx");
    expect(detectLanguage("server.js")).toBe("javascript");
    expect(detectLanguage("main.py")).toBe("python");
    expect(detectLanguage("engine.go")).toBe("go");
    expect(detectLanguage("core.rs")).toBe("rust");
    expect(detectLanguage("App.java")).toBe("java");
    expect(detectLanguage("README.md")).toBe("unknown");
  });

  it("extracts symbols and imports via regex across multiple languages", () => {
    const tsCode = `
import { Router } from "express";
import { AuthStore } from "./store";

export interface UserSession {
  id: string;
  user: string;
}

export class AuthService {
  private store: AuthStore;
}

export async function login(user: string, pass: string): Promise<UserSession> {
  return { id: "1", user };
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

    const goCode = `
package main

type ServerConfig struct {
    Port int
}

func StartServer(port int) error {
    return nil
}
    `;

    const goExtracted = extractSymbolsRegex(goCode, "go");
    expect(goExtracted.symbols.some((s) => s.name === "ServerConfig" && s.kind === "class")).toBe(
      true,
    );
    expect(goExtracted.symbols.some((s) => s.name === "StartServer" && s.kind === "function")).toBe(
      true,
    );

    const rsCode = `
pub struct TaskLedger {
    tasks: Vec<String>,
}

pub async fn execute_task(id: &str) -> Result<(), Error> {
    Ok(())
}
    `;

    const rsExtracted = extractSymbolsRegex(rsCode, "rust");
    expect(rsExtracted.symbols.some((s) => s.name === "TaskLedger" && s.kind === "class")).toBe(
      true,
    );
    expect(
      rsExtracted.symbols.some((s) => s.name === "execute_task" && s.kind === "function"),
    ).toBe(true);
  });

  it("measures tree-sitter WASM lazy-load timing within startup budget (<50ms)", async () => {
    loader = new TreeSitterGrammarLoader();
    expect(loader.isReady()).toBe(false);

    const durationMs = await loader.init();
    expect(loader.isReady()).toBe(true);
    expect(durationMs).toBeLessThan(50); // Measured ~7ms locally
    expect(loader.getInitDurationMs()).toBe(durationMs);

    // Symbols extraction degrades gracefully to regex
    const result = await loader.extractSymbols("export function test() {}", "typescript");
    expect(result.symbols.length).toBe(1);
    expect(result.symbols[0]?.name).toBe("test");
    expect(result.source).toBe("regex");
  });

  it("computes personalized PageRank concentrating rank on seed files", () => {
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
    // Unconnected node gets negligible / 0 rank
    expect(unrelatedRank).toBeLessThan(routesRank);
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
});
