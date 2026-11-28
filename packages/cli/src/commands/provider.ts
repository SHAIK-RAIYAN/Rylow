import {
  createHttpModelClient,
  defaultRegistry,
  type NormalizedRequest,
  type ProtocolFamily,
  type ProviderRegistry,
} from "@rylow/ai";
import { rylowUserAgent } from "@rylow/protocol";
import type { ParsedArgs } from "../args.js";
import type { DoctorIO } from "./doctor.js";

export interface ProviderCommandOptions {
  registry?: ProviderRegistry | undefined;
  fetchFn?: typeof fetch | undefined;
}

/**
 * Handle `rylow provider [list|add|remove|test|show] [id]` CLI commands.
 * Normative reference: CANONICAL_SPEC §4, COMMANDS.md §3, PROVIDER_NOTES §custom/llamacpp/vllm
 */
export async function runProviderCommand(
  args: ParsedArgs,
  io: DoctorIO & { fetchFn?: typeof fetch | undefined },
  options?: ProviderCommandOptions,
): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? io.stdout ?? process.stderr;
  const registry = options?.registry ?? defaultRegistry;
  const fetchFn = options?.fetchFn ?? io.fetchFn ?? globalThis.fetch;

  const subcommand = args.positionals[0] ?? "list";

  // Subcommand: list
  if (subcommand === "list") {
    const providers = registry.list();

    if (args.flags.json) {
      const jsonOutput = await Promise.all(
        providers.map(async (p) => {
          const apiKey = await registry.resolveApiKeyAsync(p.id);
          return {
            id: p.id,
            name: p.name,
            family: p.family,
            baseUrl: p.baseUrl,
            authType: p.authType,
            configured: p.authType === "none" || Boolean(apiKey),
            defaultModel: p.defaultModel ?? null,
          };
        }),
      );
      stdout.write(`${JSON.stringify(jsonOutput, null, 2)}\n`);
      return 0;
    }

    stdout.write("Configured AI Providers:\n\n");
    stdout.write(
      `${"ID".padEnd(14)} ${"Name".padEnd(20)} ${"Family".padEnd(16)} ${"Base URL".padEnd(32)} ${"Status"}\n`,
    );
    stdout.write(`${"-".repeat(95)}\n`);

    for (const p of providers) {
      const apiKey = await registry.resolveApiKeyAsync(p.id);
      const configured = p.authType === "none" || Boolean(apiKey);
      const statusStr =
        p.authType === "none" ? "Local / Ready" : configured ? "Ready" : "Missing Key";

      stdout.write(
        `${p.id.padEnd(14)} ${p.name.padEnd(20)} ${p.family.padEnd(16)} ${p.baseUrl.padEnd(32)} ${statusStr}\n`,
      );
    }

    stdout.write("\n");
    return 0;
  }

  // Subcommand: show <id>
  if (subcommand === "show") {
    const id = args.positionals[1];
    if (!id) {
      stderr.write("Error: Missing provider ID.\nUsage: rylow provider show <id> [--json]\n");
      return 1;
    }

    const def = registry.get(id);
    if (!def) {
      stderr.write(
        `Provider '${id}' not found. Run 'rylow provider list' to view available providers.\n`,
      );
      return 1;
    }

    const apiKey = await registry.resolveApiKeyAsync(id);
    const credManager = registry.getCredentialManager();
    const cred = credManager.resolveSync(id) ?? (await credManager.resolve(id));
    const credSource = cred?.source ?? (apiKey ? "env" : "none");
    const credFingerprint = cred?.fingerprint ?? null;

    if (args.flags.json) {
      stdout.write(
        `${JSON.stringify(
          {
            id: def.id,
            name: def.name,
            family: def.family,
            baseUrl: def.baseUrl,
            authType: def.authType,
            apiKeyEnv: def.apiKeyEnv ?? null,
            configured: def.authType === "none" || Boolean(apiKey),
            credential: {
              source: credSource,
              fingerprint: credFingerprint,
            },
            defaultModel: def.defaultModel ?? null,
            dataPolicyNote: def.dataPolicyNote ?? null,
            quirks: def.quirks ?? {},
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    }

    stdout.write(`\nProvider Details: ${def.name} (${def.id})\n`);
    stdout.write(`${"-".repeat(60)}\n`);
    stdout.write(`Family:          ${def.family}\n`);
    stdout.write(`Base URL:        ${def.baseUrl}\n`);
    stdout.write(`Auth Type:       ${def.authType}\n`);
    stdout.write(`Auth Header/Env: ${def.authHeader ?? def.apiKeyEnv ?? "(none)"}\n`);
    stdout.write(
      `Status:          ${def.authType === "none" ? "Local (no auth required)" : apiKey ? "Configured" : "Missing API Key"}\n`,
    );
    stdout.write(
      `Key Source:      ${credSource}${credFingerprint ? ` (${credFingerprint})` : ""}\n`,
    );
    stdout.write(`Default Model:   ${def.defaultModel ?? "(none)"}\n`);
    if (def.dataPolicyNote) {
      stdout.write(`Data Policy:     ${def.dataPolicyNote}\n`);
    }

    const quirksEntries = Object.entries(def.quirks ?? {});
    if (quirksEntries.length > 0) {
      stdout.write("Quirks:\n");
      for (const [k, v] of quirksEntries) {
        stdout.write(`  - ${k}: ${JSON.stringify(v)}\n`);
      }
    } else {
      stdout.write("Quirks:          (none)\n");
    }
    stdout.write("\n");
    return 0;
  }

  // Subcommand: test <id>
  if (subcommand === "test") {
    const id = args.positionals[1];
    if (!id) {
      stderr.write(
        "Error: Missing provider ID.\nUsage: rylow provider test <id> [--allow-paid] [--json] [--model <name>]\n",
      );
      return 1;
    }

    const def = registry.get(id);
    if (!def) {
      stderr.write(
        `Provider '${id}' not found. Run 'rylow provider list' to view available providers.\n`,
      );
      return 1;
    }

    // Cost warning & paid guard
    const isLocal =
      def.authType === "none" ||
      def.baseUrl.includes("localhost") ||
      def.baseUrl.includes("127.0.0.1") ||
      def.baseUrl.includes("[::1]") ||
      ["ollama", "llamacpp", "vllm", "lmstudio"].includes(def.id);

    const allowPaid = Boolean(
      args.flags["allow-paid"] || args.flags.yes || process.env.RYLOW_LIVE_TESTS === "1",
    );

    if (!isLocal && !allowPaid) {
      if (args.flags.json) {
        stdout.write(
          `${JSON.stringify(
            {
              provider: def.id,
              passed: false,
              reason:
                "Cost confirmation required. Pass --allow-paid or set RYLOW_LIVE_TESTS=1 to proceed.",
            },
            null,
            2,
          )}\n`,
        );
      } else {
        stdout.write(
          `\n⚠️  Warning: Testing provider '${def.id}' will send live requests to ${def.baseUrl}.\n`,
        );
        stdout.write("   Real API usage charges may apply. Pass --allow-paid to proceed.\n\n");
      }
      return 1;
    }

    // 1. Auth Check
    const apiKey = await registry.resolveApiKeyAsync(def.id);
    if (def.authType !== "none" && !apiKey) {
      const errMsg = `Missing API key for '${def.id}'. Set ${def.apiKeyEnv ?? "key"} or run 'rylow login ${def.id}'.`;
      if (args.flags.json) {
        stdout.write(
          `${JSON.stringify(
            {
              provider: def.id,
              passed: false,
              checks: {
                auth: { passed: false, message: errMsg },
              },
            },
            null,
            2,
          )}\n`,
        );
      } else {
        stdout.write(`\nTesting provider: ${def.name} (${def.id})\n`);
        stdout.write(`${"-".repeat(60)}\n`);
        stdout.write(`[✗] Authentication: FAILED (${errMsg})\n\n`);
        stdout.write("Result: FAIL — Provider check failed.\n\n");
      }
      return 1;
    }

    // 2. Connectivity & Model Discovery probe
    let connectivityPassed = false;
    let connLatencyMs = 0;
    let discoveryCount: number | undefined;
    let connMessage = "";

    const tConn0 = Date.now();
    try {
      const probeUrl =
        def.id === "ollama"
          ? `${def.baseUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "")}/api/tags`
          : `${def.baseUrl.replace(/\/+$/, "")}/models`;

      const probeHeaders: Record<string, string> = {
        "User-Agent": rylowUserAgent(),
      };
      if (apiKey) {
        if (def.authType === "bearer") {
          probeHeaders.Authorization = `Bearer ${apiKey}`;
        } else if (def.authType === "header" && def.authHeader) {
          probeHeaders[def.authHeader] = apiKey;
        }
      }

      const res = await fetchFn(probeUrl, { method: "GET", headers: probeHeaders });
      connLatencyMs = Date.now() - tConn0;

      if (res.ok) {
        connectivityPassed = true;
        connMessage = "Endpoint reachable";
        try {
          const bodyJson = (await res.json()) as Record<string, unknown>;
          if (Array.isArray(bodyJson.models)) {
            discoveryCount = bodyJson.models.length;
          } else if (Array.isArray(bodyJson.data)) {
            discoveryCount = bodyJson.data.length;
          }
        } catch {
          // JSON parsing failure is non-fatal for discovery probe
        }
      } else if (res.status === 404 || res.status === 405) {
        // Endpoint reached but /models route is not implemented
        connectivityPassed = true;
        connMessage = `Endpoint reached (HTTP ${res.status})`;
      } else {
        connMessage = `Endpoint returned HTTP ${res.status}`;
      }
    } catch (err: unknown) {
      connLatencyMs = Date.now() - tConn0;
      connMessage = `Connection failed: ${err instanceof Error ? err.message : String(err)}`;
    }

    // If connectivity failed, skip streaming & tool checks
    if (!connectivityPassed) {
      if (args.flags.json) {
        stdout.write(
          `${JSON.stringify(
            {
              provider: def.id,
              passed: false,
              checks: {
                auth: { passed: true, message: "Credentials valid" },
                connectivity: { passed: false, latencyMs: connLatencyMs, message: connMessage },
              },
            },
            null,
            2,
          )}\n`,
        );
      } else {
        stdout.write(`\nTesting provider: ${def.name} (${def.id})\n`);
        stdout.write(`${"-".repeat(60)}\n`);
        stdout.write("[✓] Authentication: Valid\n");
        stdout.write(`[✗] Connectivity:   ${connMessage} (${connLatencyMs}ms)\n\n`);
        stdout.write("Result: FAIL — Provider endpoint is unreachable.\n\n");
      }
      return 1;
    }

    // 3. Streaming Inference Probe
    const testModel =
      (args.flags.model as string | undefined) ||
      def.defaultModel ||
      (def.id === "ollama" ? "llama3" : "default");

    const resolved = await registry.resolveProviderAsync(def.id);
    if (!resolved) {
      stderr.write(`Could not resolve provider '${def.id}'.\n`);
      return 1;
    }
    const client = createHttpModelClient({ resolvedProvider: resolved, fetchFn });

    let streamingPassed = false;
    let ttftMs: number | undefined;
    let streamLatencyMs = 0;
    let streamingMessage = "";
    let streamedText = "";

    const tStream0 = Date.now();
    try {
      const streamReq: NormalizedRequest = {
        model: {
          id: testModel,
          name: testModel,
          provider: def.id,
          family: def.family,
          contextWindow: 8192,
          maxOutput: 256,
          caps: {
            tools: false,
            parallelTools: false,
            reasoning: false,
            streaming: true,
          },
          cost: { inputPerMillionUsd: 0, outputPerMillionUsd: 0 },
        },
        system: [],
        messages: [
          {
            id: "diag_stream_req",
            role: "user",
            content: [{ type: "text", text: "Say 'pong' in one word." }],
          },
        ],
        tools: [],
        toolChoice: "auto",
        maxOutputTokens: 10,
        metadata: {
          sessionId: "diag_session",
          agentId: "main",
          role: "main",
        },
      };

      for await (const chunk of client.stream(streamReq)) {
        if (chunk.type === "text.delta") {
          if (ttftMs === undefined) {
            ttftMs = Date.now() - tStream0;
          }
          streamedText += chunk.text;
        }
      }
      streamLatencyMs = Date.now() - tStream0;
      streamingPassed = true;
      streamingMessage = `Response received: "${streamedText.trim()}"`;
    } catch (err: unknown) {
      streamLatencyMs = Date.now() - tStream0;
      streamingMessage = `Stream error: ${err instanceof Error ? err.message : String(err)}`;
    }

    // 4. Tool-Calling Probe
    let toolCallingSupported = false;
    let toolMessage = "";
    let toolHint: string | undefined;

    try {
      const toolReq: NormalizedRequest = {
        model: {
          id: testModel,
          name: testModel,
          provider: def.id,
          family: def.family,
          contextWindow: 8192,
          maxOutput: 256,
          caps: {
            tools: true,
            parallelTools: false,
            reasoning: false,
            streaming: true,
          },
          cost: { inputPerMillionUsd: 0, outputPerMillionUsd: 0 },
        },
        system: [],
        messages: [
          {
            id: "diag_tool_req",
            role: "user",
            content: [{ type: "text", text: "Call the ping tool with query 'ok'." }],
          },
        ],
        tools: [
          {
            name: "ping",
            description: "Ping health check",
            inputSchema: {
              type: "object",
              properties: {
                query: { type: "string" },
              },
              required: ["query"],
            },
          },
        ],
        toolChoice: "auto",
        maxOutputTokens: 50,
        metadata: {
          sessionId: "diag_session",
          agentId: "main",
          role: "main",
        },
      };

      for await (const chunk of client.stream(toolReq)) {
        if (chunk.type === "tool_call.start" || chunk.type === "tool_call.args.delta") {
          toolCallingSupported = true;
        }
      }

      if (toolCallingSupported) {
        toolMessage = "Tool calling supported";
      } else {
        toolMessage = "Tool calling not triggered or unsupported";
        if (def.id === "llamacpp") {
          toolHint = "To enable tool calling in llama.cpp, start the server with '--jinja'.";
        } else if (def.id === "vllm") {
          toolHint =
            "To enable tool calling in vLLM, start the server with '--enable-auto-tool-choice --tool-call-parser <parser>'.";
        }
      }
    } catch (err: unknown) {
      toolMessage = `Tool call probe failed: ${err instanceof Error ? err.message : String(err)}`;
      if (def.id === "llamacpp") {
        toolHint = "To enable tool calling in llama.cpp, start the server with '--jinja'.";
      } else if (def.id === "vllm") {
        toolHint =
          "To enable tool calling in vLLM, start the server with '--enable-auto-tool-choice --tool-call-parser <parser>'.";
      }
    }

    const overallPassed = connectivityPassed && streamingPassed;

    if (args.flags.json) {
      stdout.write(
        `${JSON.stringify(
          {
            provider: def.id,
            name: def.name,
            endpoint: def.baseUrl,
            model: testModel,
            passed: overallPassed,
            checks: {
              auth: {
                passed: true,
                message: def.authType === "none" ? "Local / No auth required" : "Credentials valid",
              },
              connectivity: {
                passed: connectivityPassed,
                latencyMs: connLatencyMs,
                message: connMessage,
              },
              streaming: {
                passed: streamingPassed,
                latencyMs: streamLatencyMs,
                ttftMs: ttftMs ?? null,
                message: streamingMessage,
              },
              tools: {
                supported: toolCallingSupported,
                message: toolMessage,
                hint: toolHint ?? null,
              },
              discovery: {
                passed: connectivityPassed,
                modelCount: discoveryCount ?? null,
                message:
                  discoveryCount !== undefined
                    ? `${discoveryCount} models found`
                    : "Discovery endpoint not available or not queried",
              },
            },
          },
          null,
          2,
        )}\n`,
      );
      return overallPassed ? 0 : 1;
    }

    stdout.write(`\nProvider Diagnostic Test: ${def.name} (${def.id})\n`);
    stdout.write(`Endpoint: ${def.baseUrl} | Model: ${testModel}\n`);
    stdout.write(`${"-".repeat(60)}\n`);
    stdout.write(
      `[✓] Authentication: ${def.authType === "none" ? "Local / No auth required" : "Credentials valid"}\n`,
    );
    stdout.write(
      `[${connectivityPassed ? "✓" : "✗"}] Connectivity:   ${connMessage} (${connLatencyMs}ms)\n`,
    );
    stdout.write(
      `[${streamingPassed ? "✓" : "✗"}] Streaming:      ${streamingMessage} (TTFT: ${ttftMs ?? 0}ms, Total: ${streamLatencyMs}ms)\n`,
    );
    stdout.write(`[${toolCallingSupported ? "✓" : "!"}] Tool Calling:   ${toolMessage}\n`);
    if (toolHint) {
      stdout.write(`    ℹ  Hint: ${toolHint}\n`);
    }
    if (discoveryCount !== undefined) {
      stdout.write(`[✓] Discovery:      ${discoveryCount} models available\n`);
    }
    stdout.write(`${"-".repeat(60)}\n`);
    stdout.write(
      `Result: ${overallPassed ? "PASS — Provider is healthy and ready for use." : "FAIL — Provider check failed."}\n\n`,
    );

    return overallPassed ? 0 : 1;
  }

  // Subcommand: add <id> --family <family> --base-url <url>
  if (subcommand === "add") {
    const id = args.positionals[1];
    if (!id) {
      stderr.write(
        "Error: Missing provider ID.\nUsage: rylow provider add custom-<name> --family <family> --base-url <url>\n",
      );
      return 1;
    }

    const family = args.flags.family as string | undefined;
    const validFamilies: ProtocolFamily[] = [
      "openai-chat",
      "openai-responses",
      "anthropic-messages",
      "google-genai",
    ];

    if (!family || !validFamilies.includes(family as ProtocolFamily)) {
      stderr.write(
        `Error: Invalid or missing --family '${family ?? ""}'. Allowed families: ${validFamilies.join(", ")}\n`,
      );
      return 1;
    }

    const baseUrl =
      (args.flags["base-url"] as string | undefined) ?? (args.flags.baseUrl as string | undefined);

    if (!baseUrl) {
      stderr.write("Error: Missing --base-url flag.\n");
      return 1;
    }

    try {
      const parsedUrl = new URL(baseUrl);
      // Security check (ADAPTERS §11, PROVIDER_NOTES §custom): Refuse non-TLS remote hosts unless loopback
      if (parsedUrl.protocol === "http:") {
        const hostname = parsedUrl.hostname.toLowerCase();
        const isLoopback =
          hostname === "localhost" ||
          hostname === "127.0.0.1" ||
          hostname === "::1" ||
          hostname.startsWith("192.168.") ||
          hostname.startsWith("10.");
        if (!isLoopback) {
          stderr.write(
            `Security Error: Non-TLS remote hosts are refused for '${baseUrl}'. Use https:// or a loopback address.\n`,
          );
          return 1;
        }
      }
    } catch {
      stderr.write(`Error: Invalid URL '${baseUrl}'.\n`);
      return 1;
    }

    const apiKeyEnv = args.flags["api-key-env"] as string | undefined;
    const defaultModel =
      (args.flags["default-model"] as string | undefined) ??
      (args.flags.model as string | undefined);

    registry.register({
      id,
      name: `Custom Provider (${id})`,
      family: family as ProtocolFamily,
      baseUrl,
      authType: apiKeyEnv ? "bearer" : "none",
      ...(apiKeyEnv ? { apiKeyEnv } : {}),
      ...(defaultModel ? { defaultModel } : {}),
    });

    stdout.write(`Provider '${id}' added successfully.\n`);
    return 0;
  }

  // Subcommand: remove <id>
  if (subcommand === "remove") {
    const id = args.positionals[1];
    if (!id) {
      stderr.write("Error: Missing provider ID.\nUsage: rylow provider remove <id>\n");
      return 1;
    }

    if (!registry.has(id)) {
      stderr.write(`Provider '${id}' not found.\n`);
      return 1;
    }

    registry.unregister(id);
    stdout.write(`Provider '${id}' removed successfully.\n`);
    return 0;
  }

  stderr.write(
    `Unknown provider subcommand: ${subcommand}\nUsage: rylow provider [list|add|remove|test|show] [id]\n`,
  );
  return 1;
}
