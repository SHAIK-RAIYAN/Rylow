import { describe, expect, it } from "vitest";
import { type CliIO, runCli } from "../src/cli.js";

function createMockIo(fetchFn?: typeof fetch): {
  io: CliIO;
  getOutput: () => string;
  getErrorOutput: () => string;
} {
  let output = "";
  let errOutput = "";
  return {
    io: {
      stdout: {
        write: (str: string | Uint8Array) => {
          output += typeof str === "string" ? str : Buffer.from(str).toString();
          return true;
        },
      } as unknown as NodeJS.WriteStream,
      stderr: {
        write: (str: string | Uint8Array) => {
          errOutput += typeof str === "string" ? str : Buffer.from(str).toString();
          return true;
        },
      } as unknown as NodeJS.WriteStream,
      fetchFn,
    },
    getOutput: () => output,
    getErrorOutput: () => errOutput,
  };
}

function createSseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe("CLI provider command (M1-T03 & M3-T14)", () => {
  it("outputs formatted provider list table for 'rylow provider list'", async () => {
    const { io, getOutput } = createMockIo();

    const code = await runCli(["provider", "list"], io);
    expect(code).toBe(0);

    const output = getOutput();
    expect(output).toContain("Configured AI Providers:");
    expect(output).toContain("ollama");
    expect(output).toContain("openai");
    expect(output).toContain("openrouter");
  });

  it("outputs valid JSON provider list for 'rylow provider list --json'", async () => {
    const { io, getOutput } = createMockIo();

    const code = await runCli(["provider", "list", "--json"], io);
    expect(code).toBe(0);

    const parsed = JSON.parse(getOutput()) as Array<{ id: string }>;
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed.some((p) => p.id === "ollama")).toBe(true);
    expect(parsed.some((p) => p.id === "openai")).toBe(true);
  });

  it("handles invalid subcommands gracefully", async () => {
    const { io, getErrorOutput } = createMockIo();

    const code = await runCli(["provider", "unknown"], io);
    expect(code).toBe(1);
    expect(getErrorOutput()).toContain("Unknown provider subcommand");
  });

  it("shows provider details for 'rylow provider show <id>'", async () => {
    const { io, getOutput } = createMockIo();

    const code = await runCli(["provider", "show", "openai"], io);
    expect(code).toBe(0);

    const output = getOutput();
    expect(output).toContain("Provider Details: OpenAI (openai)");
    expect(output).toContain("Family:          openai-responses");
    expect(output).toContain("Base URL:        https://api.openai.com/v1");
  });

  it("shows provider details in JSON format for 'rylow provider show <id> --json'", async () => {
    const { io, getOutput } = createMockIo();

    const code = await runCli(["provider", "show", "google", "--json"], io);
    expect(code).toBe(0);

    const parsed = JSON.parse(getOutput()) as {
      id: string;
      family: string;
      dataPolicyNote?: string;
    };
    expect(parsed.id).toBe("google");
    expect(parsed.family).toBe("google-genai");
    expect(parsed.dataPolicyNote).toBeDefined();
  });

  it("blocks unconfirmed paid provider test without --allow-paid", async () => {
    const { io, getOutput } = createMockIo();

    // Ensure RYLOW_LIVE_TESTS is not set
    const origEnv = process.env.RYLOW_LIVE_TESTS;
    delete process.env.RYLOW_LIVE_TESTS;

    try {
      const code = await runCli(["provider", "test", "openai"], io);
      expect(code).toBe(1);

      const output = getOutput();
      expect(output).toContain("Warning: Testing provider 'openai'");
      expect(output).toContain("Pass --allow-paid to proceed");
    } finally {
      if (origEnv !== undefined) process.env.RYLOW_LIVE_TESTS = origEnv;
    }
  });

  it("fails test when API key is missing for an authenticated provider with --allow-paid", async () => {
    const { io, getOutput } = createMockIo();

    const origKey = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;

    try {
      const code = await runCli(["provider", "test", "openai", "--allow-paid"], io);
      expect(code).toBe(1);

      const output = getOutput();
      expect(output).toContain("[✗] Authentication: FAILED");
      expect(output).toContain("Missing API key for 'openai'");
      expect(output).toContain("rylow auth login openai");
    } finally {
      if (origKey !== undefined) process.env.OPENAI_API_KEY = origKey;
    }
  });

  it("successfully tests local provider (ollama) offline with mock fetch", async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);

      // Discovery endpoint: /api/tags
      if (url.includes("/api/tags")) {
        return new Response(
          JSON.stringify({
            models: [{ name: "llama3:latest" }, { name: "qwen2.5-coder:latest" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      // Chat stream endpoint (Ollama native /api/chat streams NDJSON)
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const hasTools = Boolean(body.tools && body.tools.length > 0);
      if (url.endsWith("/api/chat")) {
        expect(body.options?.num_ctx).toBe(32768);
        const line = hasTools
          ? '{"message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"ping","arguments":{"query":"ok"}}}]},"done":false}'
          : '{"message":{"role":"assistant","content":"pong"},"done":false}';
        return new Response(`${line}\n{"done":true,"done_reason":"stop"}\n`, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const { io, getOutput } = createMockIo(mockFetch);

    const code = await runCli(["provider", "test", "ollama"], io);
    expect(code).toBe(0);

    const output = getOutput();
    expect(output).toContain("Provider Diagnostic Test: Ollama (Local) (ollama)");
    expect(output).toContain("[✓] Authentication: Local / No auth required");
    expect(output).toContain("[✓] Connectivity:   Endpoint reachable");
    expect(output).toContain('[✓] Streaming:      Response received: "pong"');
    expect(output).toContain("[✓] Tool Calling:   Tool calling supported");
    expect(output).toContain("[✓] Discovery:      2 models available");
    expect(output).toContain("PASS — Provider is healthy and ready for use");
  });

  it("outputs structured JSON diagnostic test with --json", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/api/tags")) {
        return new Response(JSON.stringify({ models: [{ name: "llama3:latest" }] }), {
          status: 200,
        });
      }
      if (url.endsWith("/api/chat")) {
        return new Response(
          '{"message":{"content":"pong"},"done":false}\n{"done":true,"done_reason":"stop"}\n',
          { status: 200 },
        );
      }
      const chunks = [
        'data: {"id":"1","choices":[{"delta":{"content":"pong"}}]}\n\n',
        "data: [DONE]\n\n",
      ];
      return new Response(createSseStream(chunks), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    };

    const { io, getOutput } = createMockIo(mockFetch);

    const code = await runCli(["provider", "test", "ollama", "--json"], io);
    expect(code).toBe(0);

    const parsed = JSON.parse(getOutput()) as {
      provider: string;
      passed: boolean;
      checks: {
        auth: { passed: boolean };
        connectivity: { passed: boolean };
        streaming: { passed: boolean };
      };
    };
    expect(parsed.provider).toBe("ollama");
    expect(parsed.passed).toBe(true);
    expect(parsed.checks.auth.passed).toBe(true);
    expect(parsed.checks.streaming.passed).toBe(true);
  });

  it("detects unsupported tool calling and provides hints for llama.cpp", async () => {
    const mockFetch: typeof fetch = async (input, _init) => {
      const url = String(input);
      if (url.includes("/models")) {
        // llama.cpp has no default model id: the first served model is tested.
        return new Response(JSON.stringify({ data: [{ id: "local-gguf" }] }), { status: 200 });
      }

      // Stream text without tool call
      const chunks = [
        'data: {"id":"1","choices":[{"delta":{"content":"pong"}}]}\n\n',
        "data: [DONE]\n\n",
      ];
      return new Response(createSseStream(chunks), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    };

    const { io, getOutput } = createMockIo(mockFetch);

    const code = await runCli(["provider", "test", "llamacpp"], io);
    expect(code).toBe(0);

    const output = getOutput();
    expect(output).toContain("[!] Tool Calling:   Tool calling not triggered or unsupported");
    expect(output).toContain(
      "Hint: To enable tool calling in llama.cpp, start the server with '--jinja'",
    );
  });

  it("adds and removes custom provider configurations with security checks", async () => {
    const { io: ioAddFail, getErrorOutput: getAddFailErr } = createMockIo();

    // Refuses non-TLS remote URL
    const failCode = await runCli(
      [
        "provider",
        "add",
        "custom-test",
        "--family",
        "openai-chat",
        "--base-url",
        "http://insecure-remote.example.com/v1",
      ],
      ioAddFail,
    );
    expect(failCode).toBe(1);
    expect(getAddFailErr()).toContain("Security Error: Non-TLS remote host refused");

    // Allows localhost HTTP URL
    const { io: ioAddSuccess, getOutput: getAddSuccessOut } = createMockIo();
    const successCode = await runCli(
      [
        "provider",
        "add",
        "custom-local",
        "--family",
        "openai-chat",
        "--base-url",
        "http://localhost:9000/v1",
      ],
      ioAddSuccess,
    );
    expect(successCode).toBe(0);
    expect(getAddSuccessOut()).toContain("Provider 'custom-local' added and saved");

    // Show custom provider
    const { io: ioShow, getOutput: getShowOut } = createMockIo();
    const showCode = await runCli(["provider", "show", "custom-local"], ioShow);
    expect(showCode).toBe(0);
    expect(getShowOut()).toContain("custom-local");
    expect(getShowOut()).toContain("http://localhost:9000/v1");

    // Remove custom provider
    const { io: ioRemove, getOutput: getRemoveOut } = createMockIo();
    const removeCode = await runCli(["provider", "remove", "custom-local"], ioRemove);
    expect(removeCode).toBe(0);
    expect(getRemoveOut()).toContain("Provider 'custom-local' removed successfully");
  });
});
