import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { CredentialManager, MockKeyringAdapter, ProviderRegistry } from "@rylow/ai";
import type { SessionStore } from "@rylow/core";
import { DEFAULT_SETTINGS, type Settings, settingsSchema } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEmbedFn } from "../src/runtime/embeddings.js";
import { createToolRegistry } from "../src/runtime/tools.js";

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-sem-"));
  await fs.writeFile(
    path.join(dir, "alpha.ts"),
    "export function frobnicateWidget() {\n  return 1;\n}\n",
  );
  await fs.writeFile(path.join(dir, "beta.ts"), "export const unrelated = 2;\n");
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const session = {} as SessionStore;
const ctx = () =>
  ({ session, signal: new AbortController().signal, callId: "c", projectRoot: dir }) as never;

function settings(enabled: boolean): Settings {
  return settingsSchema.parse({
    ...DEFAULT_SETTINGS,
    context: {
      ...DEFAULT_SETTINGS.context,
      semanticIndex: { enabled, provider: null, model: "nomic-embed-text" },
    },
  });
}

async function build(s: Settings, embedFn?: (t: string) => Promise<number[]>) {
  return createToolRegistry({
    workspaceRoot: dir,
    settings: s,
    session,
    env: {},
    onWarning: () => {},
    embedFn,
  });
}

type Out = { engine: string; hits: Array<{ path: string }>; note?: string };

describe("semantic_search wiring (P09-T06)", () => {
  it("is not registered unless context.semanticIndex.enabled is true", async () => {
    const built = await build(settings(false));
    expect(built.registry.has("semantic_search")).toBe(false);
    expect(built.semantic).toBeUndefined();
    await built.dispose();
  });

  it("without an embeddings provider it answers with BM25 and says so", async () => {
    const built = await build(settings(true));
    await built.semantic?.ready;
    const res = await built.registry
      .get("semantic_search")
      ?.execute({ query: "frobnicateWidget", k: 5 }, ctx());
    const data = res?.data as Out;
    expect(res?.ok).toBe(true);
    expect(data.engine).toBe("bm25");
    expect(data.hits[0]?.path).toBe("alpha.ts");
    expect(data.note).toContain("No embeddings provider");
    await built.dispose();
  });

  it("returns BM25-only results with a note until the index is ready, then vector results", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const embed = async (text: string) => {
      await gate;
      return [text.includes("frobnicate") ? 1 : 0, text.includes("unrelated") ? 1 : 0, 0.1];
    };
    const built = await build(settings(true), embed);
    const early = await built.registry
      .get("semantic_search")
      ?.execute({ query: "frobnicateWidget", k: 5 }, ctx());
    expect((early?.data as Out | undefined)?.engine).toBe("bm25");
    expect((early?.data as Out | undefined)?.note).toContain("still building");

    release();
    await built.semantic?.ready;
    const late = await built.registry
      .get("semantic_search")
      ?.execute({ query: "frobnicate", k: 5 }, ctx());
    expect((late?.data as Out | undefined)?.engine).toBe("vector");
    expect((late?.data as Out | undefined)?.hits[0]?.path).toBe("alpha.ts");
    await built.dispose();
  });

  it("a failing embeddings provider degrades to BM25 with the error in the note", async () => {
    const embed = async () => {
      throw new Error("connection refused");
    };
    const built = await build(settings(true), embed);
    await built.semantic?.ready;
    const res = await built.registry
      .get("semantic_search")
      ?.execute({ query: "frobnicateWidget", k: 5 }, ctx());
    const data = res?.data as Out;
    expect(data.engine).toBe("bm25");
    expect(data.note).toContain("connection refused");
    expect(data.hits[0]?.path).toBe("alpha.ts");
    await built.dispose();
  });

  it("rejects paths outside the workspace", async () => {
    const built = await build(settings(true));
    const res = await built.registry
      .get("semantic_search")
      ?.execute({ query: "x", path: "../outside", k: 5 }, ctx());
    expect(res?.ok).toBe(false);
    await built.dispose();
  });
});

describe("createEmbedFn (P09-T06)", () => {
  function registryFor(home: string): ProviderRegistry {
    return new ProviderRegistry({
      credentialManager: new CredentialManager({
        credentialsPath: path.join(home, "credentials.json"),
        keyring: Object.assign(new MockKeyringAdapter(), { isMockAvailable: false }),
      }),
    });
  }

  it("calls Ollama /api/embed with the configured model", async () => {
    let url = "";
    let body: { model?: string; input?: string } = {};
    const fetchFn = (async (u: string, init: RequestInit) => {
      url = u;
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ embeddings: [[0.1, 0.2]] }), { status: 200 });
    }) as unknown as typeof fetch;
    const embed = createEmbedFn({
      registry: registryFor(dir),
      provider: "ollama",
      model: "nomic-embed-text",
      fetchFn,
    });
    expect(await embed("hello")).toEqual([0.1, 0.2]);
    expect(url).toMatch(/\/api\/embed$/);
    expect(body).toEqual({ model: "nomic-embed-text", input: "hello" });
  });

  it("fails loudly for an unknown provider and for one without embeddings", async () => {
    const reg = registryFor(dir);
    await expect(
      createEmbedFn({ registry: reg, provider: "nope", model: "m" })("x"),
    ).rejects.toThrow(/Unknown embeddings provider/);
    await expect(
      createEmbedFn({ registry: reg, provider: "anthropic", model: "m" })("x"),
    ).rejects.toThrow(/no embeddings endpoint/);
  });
});
