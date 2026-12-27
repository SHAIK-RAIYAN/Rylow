import type { Readable, Writable } from "node:stream";
import { generateSessionId, RYLOW_VERSION } from "@rylow/protocol";
import { JsonRpcConnection } from "./jsonrpc.js";
import {
  ACP_METHODS,
  type AcpInitializeResult,
  type AcpRequestPermissionParams,
  type AcpRequestPermissionResult,
  type AcpSessionCancelParams,
  type AcpSessionLoadParams,
  type AcpSessionLoadResult,
  type AcpSessionNewParams,
  type AcpSessionNewResult,
  type AcpSessionPromptParams,
  type AcpSessionPromptResult,
  type AcpSessionSetModeParams,
  type AcpUpdateNotification,
  acpInitializeParamsSchema,
  acpSessionCancelParamsSchema,
  acpSessionLoadParamsSchema,
  acpSessionNewParamsSchema,
  acpSessionPromptParamsSchema,
  acpSessionSetModeParamsSchema,
} from "./types.js";

export interface AcpTurnContext {
  sessionId: string;
  cwd: string;
  mode: "plan" | "ask" | "auto-edit" | "auto";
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
  mode: "plan" | "ask" | "auto-edit" | "auto";
  mcpServers?: unknown[] | undefined;
  activeController: AbortController | null;
  history: AcpUpdateNotification[];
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

  private registerHandlers(): void {
    // 1. initialize
    this.connection.onRequest(
      ACP_METHODS.INITIALIZE,
      async (raw: unknown): Promise<AcpInitializeResult> => {
        acpInitializeParamsSchema.parse(raw ?? {});
        return {
          protocolVersion: 1,
          agentInfo: {
            name: this.agentName,
            version: this.agentVersion,
          },
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: {
              image: true,
              embeddedContext: true,
            },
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
    this.connection.onRequest(ACP_METHODS.AUTHENTICATE, async () => {
      return {
        success: false,
        message:
          "Provider credentials must be configured via 'rylow auth login <provider>' or environment variables (raw keys are never accepted over ACP)",
      };
    });

    // 3. session/new
    this.connection.onRequest(
      ACP_METHODS.SESSION_NEW,
      async (raw: unknown): Promise<AcpSessionNewResult> => {
        const params: AcpSessionNewParams = acpSessionNewParamsSchema.parse(raw);
        const sessionId = generateSessionId();

        this.sessions.set(sessionId, {
          sessionId,
          cwd: params.cwd,
          mode: "auto-edit",
          mcpServers: params.mcpServers,
          activeController: null,
          history: [],
        });

        return { sessionId };
      },
    );

    // 4. session/set_mode
    this.connection.onRequest(
      ACP_METHODS.SESSION_SET_MODE,
      async (raw: unknown): Promise<{ mode: string }> => {
        const params: AcpSessionSetModeParams = acpSessionSetModeParamsSchema.parse(raw);
        const session = this.sessions.get(params.sessionId);
        if (!session) {
          throw new Error(`SESSION_NOT_FOUND: Session '${params.sessionId}' does not exist`);
        }

        session.mode = params.mode;
        return { mode: session.mode };
      },
    );

    // 5. session/load
    this.connection.onRequest(
      ACP_METHODS.SESSION_LOAD,
      async (raw: unknown): Promise<AcpSessionLoadResult> => {
        const params: AcpSessionLoadParams = acpSessionLoadParamsSchema.parse(raw);
        const session = this.sessions.get(params.sessionId);
        if (!session) {
          throw new Error(`SESSION_NOT_FOUND: Session '${params.sessionId}' does not exist`);
        }

        // Replay history events as session/update notifications
        for (const update of session.history) {
          this.connection.sendNotification(ACP_METHODS.SESSION_UPDATE, update);
        }

        return {
          sessionId: session.sessionId,
          replayed: session.history.length,
        };
      },
    );

    // 6. session/cancel
    this.connection.onNotification(ACP_METHODS.SESSION_CANCEL, async (raw: unknown) => {
      try {
        const params: AcpSessionCancelParams = acpSessionCancelParamsSchema.parse(raw);
        const session = this.sessions.get(params.sessionId);
        if (session?.activeController) {
          session.activeController.abort();
        }
      } catch {
        // Notification errors ignored per JSON-RPC
      }
    });

    // 7. session/prompt
    this.connection.onRequest(
      ACP_METHODS.SESSION_PROMPT,
      async (raw: unknown): Promise<AcpSessionPromptResult> => {
        const params: AcpSessionPromptParams = acpSessionPromptParamsSchema.parse(raw);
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

        const promptText =
          typeof params.prompt === "string"
            ? params.prompt
            : params.prompt.content
                .map((c) => c.text ?? "")
                .filter(Boolean)
                .join(" ");

        const emitUpdate = (update: Omit<AcpUpdateNotification, "sessionId">) => {
          const fullNotification: AcpUpdateNotification = {
            ...update,
            sessionId: session.sessionId,
          };
          session.history.push(fullNotification);
          this.connection.sendNotification(ACP_METHODS.SESSION_UPDATE, fullNotification);
        };

        const requestPermission = async (
          permParams: Omit<AcpRequestPermissionParams, "sessionId">,
        ): Promise<AcpRequestPermissionResult> => {
          const fullParams: AcpRequestPermissionParams = {
            ...permParams,
            sessionId: session.sessionId,
          };
          // The user may take a long time to answer; only a cancel ends the wait.
          const ask = this.connection.sendRequest<AcpRequestPermissionResult>(
            ACP_METHODS.REQUEST_PERMISSION,
            fullParams,
            24 * 60 * 60 * 1000,
          );
          ask.catch(() => {});
          const cancelled = new Promise<never>((_, reject) => {
            const onAbort = () => reject(new Error("OPERATION_ABORTED: turn cancelled"));
            if (controller.signal.aborted) onAbort();
            else controller.signal.addEventListener("abort", onAbort, { once: true });
          });
          cancelled.catch(() => {});
          return Promise.race([ask, cancelled]);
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
          const result = await this.turnRunner(promptText, context);
          return result;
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
