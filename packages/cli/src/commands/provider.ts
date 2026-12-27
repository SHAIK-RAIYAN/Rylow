import {
  applyProviderSettings,
  builtinProviderDefs,
  checkBaseUrl,
  createHttpModelClient,
  defaultRegistry,
  firstServedModel,
  ModelCatalog,
  type NormalizedRequest,
  PROVIDER_ENV_VARS,
  type ProtocolFamily,
  type ProviderRegistry,
  probeLocalServer,
} from "@rylow/ai";
import { rylowUserAgent, type Settings } from "@rylow/protocol";
import type { ParsedArgs } from "../args.js";
import {
  applyUserProviderSettings,
  deleteUserSetting,
  updateUserSettings,
} from "../runtime/settings-io.js";
import type { DoctorIO } from "./doctor.js";

type ProviderSettingsEntry = Settings["providers"][string];

/** A base URL with any user:password and query string removed, safe to print. */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    return u.toString().replace(/\/$/, "");
  } catch {
    return url.replace(/\/\/[^/@]*@/, "//").replace(/[?#].*$/, "");
  }
}

/** True only when the URL's host is this machine (never judged by id or substring). */
export function isLoopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return host === "localhost" || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host);
  } catch {
    return false;
  }
}

const PROBE_TIMEOUT_MS = 15_000;
const STREAM_TIMEOUT_MS = 60_000;

/** fetch that gives up after `ms` unless the caller passed its own signal. */
function withTimeout(fetchFn: typeof fetch, ms: number): typeof fetch {
  return ((input, init) =>
    fetchFn(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(ms) })) as typeof fetch;
}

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

  // Saved custom providers and base-URL overrides (user settings only).
  for (const w of await applyUserProviderSettings(registry)) stderr.write(`Warning: ${w}\n`);

  // Subcommand: list
  if (subcommand === "list") {
    const providers = registry.list().filter((p) => p.id !== "gemini");

    // Keys come from env, keychain or file (the sync lookup only sees env).
    const keys = new Map(
      await Promise.all(
        providers.map(async (p) => [p.id, await registry.resolveApiKeyAsync(p.id)] as const),
      ),
    );
    // Keyless local servers are probed (1 s) instead of being assumed ready.
    const local = providers.filter((p) => p.authType === "none");
    const probes = new Map(
      await Promise.all(
        local.map(async (p) => [p.id, await probeLocalServer(p, fetchFn)] as const),
      ),
    );

    if (args.flags.json) {
      const jsonOutput = providers.map((p) => {
        const apiKey = keys.get(p.id);
        return {
          id: p.id,
          name: p.name,
          family: p.family,
          baseUrl: redactUrl(p.baseUrl),
          authType: p.authType,
          configured:
            p.authType === "none" ? (probes.get(p.id)?.running ?? false) : Boolean(apiKey),
          defaultModel: p.defaultModel ?? null,
        };
      });
      stdout.write(`${JSON.stringify(jsonOutput, null, 2)}\n`);
      return 0;
    }

    stdout.write("Configured AI Providers:\n\n");
    stdout.write(
      `${"ID".padEnd(14)} ${"Name".padEnd(20)} ${"Family".padEnd(16)} ${"Base URL".padEnd(32)} ${"Status"}\n`,
    );
    stdout.write(`${"-".repeat(95)}\n`);

    for (const p of providers) {
      const apiKey = keys.get(p.id);
      const statusStr =
        p.authType === "none"
          ? probes.get(p.id)?.running
            ? "Local / Running"
            : "Local / Not running"
          : apiKey
            ? "Ready"
            : "Missing Key";

      stdout.write(
        `${p.id.padEnd(14)} ${p.name.padEnd(20)} ${p.family.padEnd(16)} ${redactUrl(p.baseUrl).padEnd(32)} ${statusStr}\n`,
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
    const isLocal = isLoopbackUrl(def.baseUrl);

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
          `\n⚠️  Warning: Testing provider '${def.id}' will send live requests to ${redactUrl(def.baseUrl)}.\n`,
        );
        stdout.write("   Real API usage charges may apply. Pass --allow-paid to proceed.\n\n");
      }
      return 1;
    }

    // 1. Auth Check
    const apiKey = await registry.resolveApiKeyAsync(def.id);
    if (def.authType !== "none" && !apiKey) {
      const errMsg = `Missing API key for '${def.id}'. Set ${def.apiKeyEnv ?? "key"} or run 'rylow auth login ${def.id}'.`;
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
    let authRejected = false;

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
        if (def.authType === "bearer" || def.authType === "none") {
          probeHeaders.Authorization = `Bearer ${apiKey}`;
        } else if (def.authType === "header" && def.authHeader) {
          probeHeaders[def.authHeader] = apiKey;
        }
      }
      // Anthropic's GET /v1/models requires the anthropic-version header.
      if (def.family === "anthropic-messages") probeHeaders["anthropic-version"] = "2023-06-01";

      const res = await withTimeout(fetchFn, PROBE_TIMEOUT_MS)(probeUrl, {
        method: "GET",
        headers: probeHeaders,
      });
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
      } else if (res.status === 401 || res.status === 403) {
        authRejected = true;
        connMessage = `The endpoint rejected the key (HTTP ${res.status})`;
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
                auth: authRejected
                  ? { passed: false, message: connMessage }
                  : { passed: true, message: "Credentials valid" },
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
        stdout.write(
          authRejected
            ? `[✗] Authentication: FAILED (${connMessage})\n\n`
            : `[✓] Authentication: Valid\n[✗] Connectivity:   ${connMessage} (${connLatencyMs}ms)\n\n`,
        );
        stdout.write(
          authRejected
            ? "Result: FAIL — The key was rejected.\n\n"
            : "Result: FAIL — Provider endpoint is unreachable.\n\n",
        );
      }
      return 1;
    }

    // 3. Streaming Inference Probe
    // Model: --model, else the catalog's recommended model, else (local
    // servers) the first model the server reports.
    const catalogDefault = new ModelCatalog({ registry }).defaultFor(def.id);
    let testModel =
      (args.flags.model as string | undefined) ||
      (catalogDefault ? catalogDefault.slice(def.id.length + 1) : undefined) ||
      "";
    if (!testModel) {
      const probeAuth = await registry.resolveProviderAsync(def.id);
      testModel =
        (await firstServedModel(def, fetchFn, probeAuth?.headers ?? {}).catch(() => undefined)) ??
        "";
    }
    if (!testModel) {
      const msg = `No model to test for '${def.id}'. Load a model on the server or pass --model <id>.`;
      if (args.flags.json) {
        stdout.write(
          `${JSON.stringify({ provider: def.id, passed: false, reason: msg }, null, 2)}\n`,
        );
      } else {
        stderr.write(`${msg}\n`);
      }
      return 1;
    }

    const resolved = await registry.resolveProviderAsync(def.id);
    if (!resolved) {
      const msg = `Could not resolve provider '${def.id}'.`;
      if (args.flags.json) {
        stdout.write(
          `${JSON.stringify({ provider: def.id, passed: false, reason: msg }, null, 2)}\n`,
        );
      } else {
        stderr.write(`${msg}\n`);
      }
      return 1;
    }
    const client = createHttpModelClient({
      resolvedProvider: resolved,
      fetchFn: withTimeout(fetchFn, STREAM_TIMEOUT_MS),
    });

    let streamingPassed = false;
    let ttftMs: number | undefined;
    let streamLatencyMs = 0;
    let streamingMessage = "";
    let streamedText = "";
    let sawReasoning = false;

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
        maxOutputTokens: 64, // Responses requires >= 16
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
        } else if (chunk.type === "reasoning.delta") {
          sawReasoning = true;
        }
      }
      streamLatencyMs = Date.now() - tStream0;
      // An empty reply is a failure unless the model only reasoned (it ran out of tokens thinking).
      streamingPassed = streamedText.trim().length > 0 || sawReasoning;
      streamingMessage = streamedText.trim()
        ? `Response received: "${streamedText.trim()}"`
        : sawReasoning
          ? "Model answered with reasoning only"
          : "The model returned an empty response";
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
        maxOutputTokens: 64,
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
            endpoint: redactUrl(def.baseUrl),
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
    stdout.write(`Endpoint: ${redactUrl(def.baseUrl)} | Model: ${testModel}\n`);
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

  // Subcommand: add <id> [--family <family>] --base-url <url> [--api-key-env NAME] [--default-model X]
  // Persists to settings.providers[id]. A built-in id overrides its base URL /
  // default model (e.g. Qwen China, a remote Ollama); any other id is a custom
  // provider and needs --family and --base-url.
  if (subcommand === "add") {
    const id = args.positionals[1];
    if (!id) {
      stderr.write(
        "Error: Missing provider ID.\nUsage: rylow provider add <id> --family <family> --base-url <url> [--api-key-env NAME] [--default-model X]\n",
      );
      return 1;
    }
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(id) || id === "gemini") {
      stderr.write(
        `Error: Invalid provider id '${id}'. Use lowercase letters, digits, '-' and '_'.\n`,
      );
      return 1;
    }

    const builtin = builtinProviderDefs().get(id);
    if (!builtin && id in PROVIDER_ENV_VARS) {
      stderr.write(
        `Error: '${id}' is reserved: its environment variable (${PROVIDER_ENV_VARS[id]?.join(", ")}) would be sent to your URL. Choose another id.\n`,
      );
      return 1;
    }
    for (const name of ["family", "base-url", "api-key-env", "default-model", "num-ctx", "model"]) {
      if (args.flags[name] === true) {
        stderr.write(`Error: --${name} needs a value.\n`);
        return 1;
      }
    }
    const family = args.flags.family as string | undefined;
    const validFamilies: ProtocolFamily[] = [
      "openai-chat",
      "openai-responses",
      "anthropic-messages",
      "google-genai",
    ];
    if ((!builtin || family) && (!family || !validFamilies.includes(family as ProtocolFamily))) {
      stderr.write(
        `Error: Invalid or missing --family '${family ?? ""}'. Allowed families: ${validFamilies.join(", ")}\n`,
      );
      return 1;
    }
    if (builtin && family && family !== builtin.family) {
      stderr.write(
        `Error: '${id}' is a built-in ${builtin.family} provider; its family cannot be changed. Add a custom id instead.\n`,
      );
      return 1;
    }

    const baseUrl =
      (args.flags["base-url"] as string | undefined) ?? (args.flags.baseUrl as string | undefined);
    const apiKeyEnv = args.flags["api-key-env"] as string | undefined;
    const defaultModel =
      (args.flags["default-model"] as string | undefined) ??
      (args.flags.model as string | undefined);
    const numCtxFlag = args.flags["num-ctx"];
    const numCtx = numCtxFlag !== undefined ? Number(numCtxFlag) : undefined;

    if (!baseUrl && !builtin) {
      stderr.write("Error: Missing --base-url flag.\n");
      return 1;
    }
    if (!baseUrl && !defaultModel && numCtx === undefined && !apiKeyEnv) {
      stderr.write(
        `Error: Nothing to change for built-in '${id}'. Pass --base-url, --default-model or --num-ctx.\n`,
      );
      return 1;
    }
    if (numCtx !== undefined && (!Number.isInteger(numCtx) || numCtx <= 0)) {
      stderr.write(`Error: --num-ctx must be a positive integer.\n`);
      return 1;
    }
    if (apiKeyEnv && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv)) {
      stderr.write(`Error: Invalid --api-key-env '${apiKeyEnv}'.\n`);
      return 1;
    }

    const allowInsecure = Boolean(args.flags["allow-insecure"]);
    if (baseUrl) {
      const check = checkBaseUrl(baseUrl, allowInsecure);
      if (!check.ok) {
        stderr.write(`Security Error: ${check.error}\n`);
        return 1;
      }
      if (check.warning) stderr.write(`Warning: ${check.warning}\n`);
    }

    if (numCtx !== undefined && id !== "ollama") {
      stderr.write("Note: --num-ctx is only used by Ollama; other providers ignore it.\n");
    }
    if (builtin && baseUrl && baseUrl !== builtin.baseUrl) {
      stderr.write(
        `Note: the saved key for '${id}' will now be sent to ${new URL(baseUrl).host}.\n`,
      );
    }
    // A remote custom provider with no key variable still takes a key from 'rylow auth login'.
    const needsKey = !builtin && !apiKeyEnv && baseUrl && !isLoopbackUrl(baseUrl);
    if (needsKey) {
      stderr.write(
        `Note: no --api-key-env given. Save a key with 'rylow auth login ${id}', or re-run with --api-key-env NAME.\n`,
      );
    }
    const entry: Record<string, unknown> = {
      ...(needsKey ? { authType: "bearer" } : {}),
      ...(family && !builtin ? { family } : {}),
      ...(baseUrl ? { baseUrl } : {}),
      ...(apiKeyEnv ? { apiKeyEnv } : {}),
      ...(defaultModel ? { defaultModel } : {}),
      ...(numCtx !== undefined ? { numCtx } : {}),
      ...(allowInsecure ? { allowInsecure: true } : {}),
    };
    // Re-running add replaces the entry, so an omitted flag really clears that field.
    await deleteUserSetting(["providers", id]);
    const saved = await updateUserSettings({ providers: { [id]: entry } });
    if (!saved.ok) {
      stderr.write(`Failed to save provider '${id}' to ${saved.path}: ${saved.error}\n`);
      return 1;
    }
    for (const w of applyProviderSettings(registry, {
      providers: { [id]: entry as ProviderSettingsEntry },
    })) {
      stderr.write(`Warning: ${w}\n`);
    }

    stdout.write(
      builtin
        ? `Provider '${id}' override saved to ${saved.path}.\n`
        : `Provider '${id}' added and saved to ${saved.path}.\n`,
    );
    return 0;
  }

  // Subcommand: remove <id> — deletes settings.providers[id]. A built-in
  // provider goes back to its shipped definition; a custom one is unregistered.
  if (subcommand === "remove") {
    const id = args.positionals[1];
    if (!id) {
      stderr.write("Error: Missing provider ID.\nUsage: rylow provider remove <id>\n");
      return 1;
    }

    const removed = await deleteUserSetting(["providers", id]);
    if (!removed.ok) {
      stderr.write(`Failed to update ${removed.path}: ${removed.error}\n`);
      return 1;
    }
    const builtin = builtinProviderDefs().get(id);
    if (builtin) {
      registry.register(builtin);
      stdout.write(
        removed.existed
          ? `Override for built-in provider '${id}' removed.\n`
          : `Built-in provider '${id}' has no saved override.\n`,
      );
      return 0;
    }
    if (!removed.existed && !registry.has(id)) {
      stderr.write(`Provider '${id}' not found.\n`);
      return 1;
    }
    registry.unregister(id);
    // A later provider added under the same id must not inherit the old key.
    await registry
      .getCredentialManager()
      .delete(id)
      .catch(() => undefined);
    stdout.write(`Provider '${id}' removed successfully.\n`);
    return 0;
  }

  stderr.write(
    `Unknown provider subcommand: ${subcommand}\nUsage: rylow provider [list|add|remove|test|show] [id]\n`,
  );
  return 1;
}
