import type { Readable, Writable } from "node:stream";
import { generateSessionId, RYLOW_VERSION } from "@rylow/protocol";
import { JsonRpcConnection } from "./jsonrpc.js";
import {
  ACP_METHODS,
  ACP_MODES,
  ACP_PROTOCOL_VERSION,
  type AcpContentBlock,
  type AcpInitializeResult,
  type AcpRequestPermissionParams,
  type AcpRequestPermissionResult,
  type AcpSessionNewResult,
  type AcpSessionPromptResult,
  type AcpUpdateNotification,
  type AcpWireRequestPermissionParams,
  type AcpWireUpdate,
  type AcpWireUpdateNotification,
  acpAuthenticateParamsSchema,
  acpInitializeParamsSchema,
  acpSessionCancelParamsSchema,
  acpSessionLoadParamsSchema,
  acpSessionNewParamsSchema,
  acpSessionPromptParamsSchema,
  acpSessionSetModeParamsSchema,
  acpWireRequestPermissionResultSchema,
} from "./types.js";

type Mode = (typeof ACP_MODES)[number];

export interface AcpTurnContext {
  sessionId: string;
  cwd: string;
  mode: Mode;
  signal: AbortSignal;
  emitUpdate: (update: Omit<AcpUpdateNotification, "sessionId">) => void;
  requestPermission: (
    params: Omit<AcpRequestPermissionParams, "sessionId">,
  ) => Promise<AcpRequestPermissionResult>;
}

export type AcpTurnRunner = (
  prompt: string,
  context: AcpTurnContext,
) => Promise<AcpSessionPromptResult>;

export interface AcpServerOptions {
  agentName?: string | undefined;
  agentVersion?: string | undefined;
  turnRunner?: AcpTurnRunner | undefined;
}

interface ActiveSession {
  sessionId: string;
  cwd: string;
  mode: Mode;
  mcpServers?: unknown[] | undefined;
  activeController: AbortController | null;
  history: AcpWireUpdate[];
}

const MAX_HISTORY = 2000;

const MODE_INFO: Record<Mode, { name: string; description: string }> = {
  plan: { name: "Plan", description: "Read only: look and plan, change nothing" },
  ask: { name: "Ask", description: "Ask before every change" },
  "auto-edit": { name: "Auto edit", description: "Edit files freely, ask for the rest" },
  auto: { name: "Auto", description: "Run without asking, within the rules" },
};

function modeState(current: Mode): AcpSessionNewResult["modes"] {
  return {
    currentModeId: current,
    availableModes: ACP_MODES.map((id) => ({ id, ...MODE_INFO[id] })),
  };
}

/** ToolKind for the editor's icon: read, edit, delete, move, search, execute, think, fetch, other. */
function toolKind(name: string): string {
  if (/^(read|list|glob|view)/.test(name)) return "read";
  if (/(grep|search)/.test(name)) return name.startsWith("web_") ? "fetch" : "search";
  if (/(edit|write|patch|create)/.test(name)) return "edit";
  if (/(delete|remove)/.test(name)) return "delete";
  if (/(shell|run|exec|bash|test)/.test(name)) return "execute";
  if (/fetch/.test(name)) return "fetch";
  return "other";
}

function textOf(output: unknown): string {
  if (typeof output === "string") return output;
  try {
    return JSON.stringify(output) ?? "";
  } catch {
    return String(output);
  }
}

/** Maps what a turn runner emits to an ACP v1 session/update payload. */
function toWireUpdate(u: Omit<AcpUpdateNotification, "sessionId">): AcpWireUpdate | undefined {
  switch (u.updateType) {
    case "agent_message_delta":
      return {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: u.delta?.text ?? "" },
      };
    case "reasoning_delta":
      return {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: u.delta?.text ?? "" },
      };
    case "tool_call_started":
      return {
        sessionUpdate: "tool_call",
        toolCallId: u.toolCall?.id ?? "",
        title: u.toolCall?.name ?? "tool",
        kind: u.toolCall?.kind ?? toolKind(u.toolCall?.name ?? ""),
        status: "in_progress",
        ...(u.toolCall?.input !== undefined ? { rawInput: u.toolCall.input } : {}),
      };
    case "tool_call_completed":
    case "tool_call_failed": {
      const failed = u.updateType === "tool_call_failed";
      const text = failed ? (u.toolCall?.error ?? "Failed") : u.toolCall?.output;
      return {
        sessionUpdate: "tool_call_update",
        toolCallId: u.toolCall?.id ?? "",
        status: failed ? "failed" : "completed",
        ...(text !== undefined
          ? { content: [{ type: "content", content: { type: "text", text: textOf(text) } }] }
          : {}),
        ...(u.toolCall?.output !== undefined ? { rawOutput: u.toolCall.output } : {}),
      };
    }
    case "plan_updated": {
      const raw = Array.isArray(u.plan) ? u.plan : [];
      return {
        sessionUpdate: "plan",
        entries: raw.map((e) => {
          const o = (typeof e === "object" && e !== null ? e : { content: String(e) }) as Record<
            string,
            unknown
          >;
          return {
            content: String(o.content ?? o.title ?? ""),
            priority: "medium" as const,
            status: String(o.status ?? "pending"),
          };
        }),
      };
    }
    default:
      return undefined;
  }
}

function promptToText(prompt: string | AcpContentBlock[]): string {
  if (typeof prompt === "string") return prompt;
  const parts: string[] = [];
  for (const block of prompt) {
    if (block.type === "text") parts.push(block.text);
    else if (block.type === "resource_link") parts.push(`[file: ${block.uri}]`);
    else if (block.type === "resource" && block.resource.text !== undefined) {
      parts.push(`<file uri="${block.resource.uri}">\n${block.resource.text}\n</file>`);
    }
  }
  return parts.join("\n");
}

export class AcpAgentServer {
  private readonly connection: JsonRpcConnection;
  private readonly agentName: string;
  private readonly agentVersion: string;
  private readonly turnRunner: AcpTurnRunner;
  private readonly sessions = new Map<string, ActiveSession>();

  constructor(input: Readable, output: Writable, options: AcpServerOptions = {}) {
    this.connection = new JsonRpcConnection(input, output);
    this.agentName = options.agentName ?? "rylow";
    this.agentVersion = options.agentVersion ?? RYLOW_VERSION;
    // No stand-in runner: a server without a real agent must say so, not echo the prompt.
    this.turnRunner =
      options.turnRunner ??
      (async () => {
        throw new Error("AGENT_NOT_CONNECTED: this ACP server has no agent attached");
      });

    this.registerHandlers();
  }

  private sendUpdate(session: ActiveSession, update: AcpWireUpdate): void {
    // Neighbouring text chunks of one kind are stored as one, so history stays small.
    const last = session.history[session.history.length - 1];
    if (
      last &&
      (last.sessionUpdate === "agent_message_chunk" ||
        last.sessionUpdate === "agent_thought_chunk") &&
      (update.sessionUpdate === "agent_message_chunk" ||
        update.sessionUpdate === "agent_thought_chunk") &&
      update.sessionUpdate === last.sessionUpdate
    ) {
      last.content = { type: "text", text: last.content.text + update.content.text };
    } else {
      session.history.push(update);
      if (session.history.length > MAX_HISTORY) session.history.shift();
    }
    const note: AcpWireUpdateNotification = { sessionId: session.sessionId, update };
    this.connection.sendNotification(ACP_METHODS.SESSION_UPDATE, note);
  }

  private registerHandlers(): void {
    // 1. initialize: advertise only what is implemented.
    this.connection.onRequest(
      ACP_METHODS.INITIALIZE,
      async (raw: unknown): Promise<AcpInitializeResult> => {
        acpInitializeParamsSchema.parse(raw ?? {});
        return {
          protocolVersion: ACP_PROTOCOL_VERSION,
          agentInfo: { name: this.agentName, title: "Rylow", version: this.agentVersion },
          agentCapabilities: {
            // Sessions live in memory only, so they cannot be loaded after a restart.
            loadSession: false,
            promptCapabilities: { image: false, audio: false, embeddedContext: true },
            mcpCapabilities: { http: false, sse: false },
          },
          authMethods: [
            {
              id: "cli",
              name: "Rylow CLI Auth",
              description:
                "Run 'rylow auth login <provider>' in a terminal or configure environment variables",
            },
          ],
        };
      },
    );

    // 2. authenticate
    this.connection.onRequest(ACP_METHODS.AUTHENTICATE, async (raw: unknown) => {
      acpAuthenticateParamsSchema.parse(raw ?? {});
      throw new Error(
        "AUTH_REQUIRED: Provider credentials must be configured via 'rylow auth login <provider>' or environment variables (raw keys are never accepted over ACP)",
      );
    });

    // 3. session/new
    this.connection.onRequest(
      ACP_METHODS.SESSION_NEW,
      async (raw: unknown): Promise<AcpSessionNewResult> => {
        const params = acpSessionNewParamsSchema.parse(raw);
        const sessionId = generateSessionId();
        this.sessions.set(sessionId, {
          sessionId,
          cwd: params.cwd,
          mode: "auto-edit",
          mcpServers: params.mcpServers,
          activeController: null,
          history: [],
        });
        return { sessionId, modes: modeState("auto-edit") };
      },
    );

    // 4. session/set_mode
    this.connection.onRequest(ACP_METHODS.SESSION_SET_MODE, async (raw: unknown) => {
      const params = acpSessionSetModeParamsSchema.parse(raw);
      const session = this.sessions.get(params.sessionId);
      if (!session) {
        throw new Error(`SESSION_NOT_FOUND: Session '${params.sessionId}' does not exist`);
      }
      session.mode = (params.modeId ?? params.mode) as Mode;
      this.connection.sendNotification(ACP_METHODS.SESSION_UPDATE, {
        sessionId: session.sessionId,
        update: { sessionUpdate: "current_mode_update", currentModeId: session.mode },
      });
      return {};
    });

    // 5. session/load: only for sessions this process still holds (not advertised).
    this.connection.onRequest(ACP_METHODS.SESSION_LOAD, async (raw: unknown) => {
      const params = acpSessionLoadParamsSchema.parse(raw);
      const session = this.sessions.get(params.sessionId);
      if (!session) {
        throw new Error(`SESSION_NOT_FOUND: Session '${params.sessionId}' does not exist`);
      }
      for (const update of session.history) {
        this.connection.sendNotification(ACP_METHODS.SESSION_UPDATE, {
          sessionId: session.sessionId,
          update,
        });
      }
      return {};
    });

    // 6. session/cancel
    this.connection.onNotification(ACP_METHODS.SESSION_CANCEL, async (raw: unknown) => {
      try {
        const params = acpSessionCancelParamsSchema.parse(raw);
        this.sessions.get(params.sessionId)?.activeController?.abort();
      } catch {
        // Notification errors ignored per JSON-RPC
      }
    });

    // 7. session/prompt
    this.connection.onRequest(
      ACP_METHODS.SESSION_PROMPT,
      async (raw: unknown): Promise<AcpSessionPromptResult> => {
        const params = acpSessionPromptParamsSchema.parse(raw);
        const session = this.sessions.get(params.sessionId);
        if (!session) {
          throw new Error(`SESSION_NOT_FOUND: Session '${params.sessionId}' does not exist`);
        }
        // One turn per session at a time: a second prompt would take over cancel.
        if (session.activeController) {
          throw new Error(
            `SESSION_BUSY: Session '${session.sessionId}' is already running a prompt`,
          );
        }
        const controller = new AbortController();
        session.activeController = controller;

        const emitUpdate = (update: Omit<AcpUpdateNotification, "sessionId">) => {
          const wire = toWireUpdate(update);
          if (wire) this.sendUpdate(session, wire);
        };

        const requestPermission = async (
          p: Omit<AcpRequestPermissionParams, "sessionId">,
        ): Promise<AcpRequestPermissionResult> => {
          const wireParams: AcpWireRequestPermissionParams = {
            sessionId: session.sessionId,
            toolCall: {
              toolCallId: p.toolCall.id,
              title: p.toolCall.name,
              kind: toolKind(p.toolCall.name),
              status: "pending",
              rawInput: p.toolCall.input,
            },
            options: [
              ...(p.options.includes("approve_once")
                ? [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" as const }]
                : []),
              ...(p.options.includes("approve_session")
                ? [
                    {
                      optionId: "allow_always",
                      name: "Allow for this session",
                      kind: "allow_always" as const,
                    },
                  ]
                : []),
              { optionId: "reject_once", name: "Reject", kind: "reject_once" as const },
            ],
          };
          // The user may take a long time to answer; only a cancel ends the wait.
          const ask = this.connection.sendRequest<unknown>(
            ACP_METHODS.REQUEST_PERMISSION,
            wireParams,
            24 * 60 * 60 * 1000,
          );
          ask.catch(() => {});
          const cancelled = new Promise<never>((_, reject) => {
            const onAbort = () => reject(new Error("OPERATION_ABORTED: turn cancelled"));
            if (controller.signal.aborted) onAbort();
            else controller.signal.addEventListener("abort", onAbort, { once: true });
          });
          cancelled.catch(() => {});
          const answer = acpWireRequestPermissionResultSchema.parse(
            await Promise.race([ask, cancelled]),
          );
          if (answer.outcome.outcome !== "selected") return { outcome: "rejected" };
          const id = answer.outcome.optionId;
          if (id === "allow_once") return { outcome: "approved", grantScope: "once" };
          if (id === "allow_always") return { outcome: "approved", grantScope: "session" };
          return { outcome: "rejected" };
        };

        const context: AcpTurnContext = {
          sessionId: session.sessionId,
          cwd: session.cwd,
          mode: session.mode,
          signal: controller.signal,
          emitUpdate,
          requestPermission,
        };

        try {
          return await this.turnRunner(promptToText(params.prompt), context);
        } catch (err: unknown) {
          if (controller.signal.aborted) {
            return { stopReason: "cancelled" };
          }
          throw err;
        } finally {
          if (session.activeController === controller) session.activeController = null;
        }
      },
    );
  }

  close(): void {
    for (const s of this.sessions.values()) s.activeController?.abort();
    this.connection.close();
    this.sessions.clear();
  }
}
