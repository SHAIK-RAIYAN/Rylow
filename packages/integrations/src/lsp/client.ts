import * as path from "node:path";
import type { Readable, Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { RYLOW_VERSION } from "@rylow/protocol";
import { LspFramer, type LspMessage } from "./framing.js";
import type { LspDiagnostic, LspDocumentSymbol, LspLocation, LspWorkspaceSymbol } from "./types.js";

export function pathToFileUri(filePath: string): string {
  const resolved = path.resolve(filePath);
  return pathToFileURL(resolved).toString();
}

export function fileUriToPath(uri: string): string {
  try {
    const url = new URL(uri);
    if (url.protocol === "file:") {
      let p = decodeURIComponent(url.pathname);
      // Windows file:///C:/path -> C:/path
      if (/^\/[a-zA-Z]:/.test(p)) {
        p = p.slice(1);
      }
      return path.normalize(p);
    }
  } catch {
    // Fallback if not valid URL
  }
  return uri;
}

export interface LspClientOptions {
  workspaceRoot: string;
  name?: string | undefined;
  requestTimeoutMs?: number | undefined;
  /** Called once when the client shuts down (kills the server process). */
  onShutdown?: (() => void) | undefined;
}

export class LspClient {
  private readonly framer: LspFramer;
  private readonly workspaceRoot: string;
  private readonly name: string;
  private readonly requestTimeoutMs: number;
  private readonly onShutdown: (() => void) | undefined;
  private readonly pendingRequests = new Map<
    string | number,
    {
      resolve: (result: unknown) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private readonly diagnostics = new Map<string, LspDiagnostic[]>();
  private readonly diagnosticListeners = new Map<string, Array<(diags: LspDiagnostic[]) => void>>();
  private readonly documentVersions = new Map<string, number>();
  private readonly documentText = new Map<string, string>();
  private nextId = 1;
  private isInitialized = false;
  private isShuttingDown = false;

  constructor(input: Readable, output: Writable, options: LspClientOptions) {
    this.workspaceRoot = options.workspaceRoot;
    this.name = options.name ?? "lsp";
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10000;
    this.onShutdown = options.onShutdown;

    this.framer = new LspFramer(input, output, (msg) => {
      this.handleMessage(msg);
    });
  }

  private handleMessage(msg: LspMessage): void {
    // Handle responses
    if (msg.id !== undefined && ("result" in msg || "error" in msg)) {
      const pending = this.pendingRequests.get(msg.id);
      if (pending) {
        this.pendingRequests.delete(msg.id);
        clearTimeout(pending.timer);
        if (msg.error) {
          pending.reject(new Error(`LSP error ${msg.error.code}: ${msg.error.message}`));
        } else {
          pending.resolve(msg.result);
        }
      }
      return;
    }

    // Handle notifications from server
    if (msg.method === "textDocument/publishDiagnostics") {
      const params = msg.params as { uri?: string; diagnostics?: LspDiagnostic[] };
      if (params?.uri) {
        const normPath = fileUriToPath(params.uri);
        const list = params.diagnostics ?? [];
        this.diagnostics.set(normPath, list);

        const listeners = this.diagnosticListeners.get(normPath);
        if (listeners) {
          for (const listener of listeners) {
            listener(list);
          }
        }
      }
    }
  }

  sendRequest<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (this.isShuttingDown) {
      return Promise.reject(new Error("LSP client is shutting down"));
    }

    const id = this.nextId++;
    const msg: LspMessage = {
      jsonrpc: "2.0",
      id,
      method,
      params,
    };

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`LSP request '${method}' timed out after ${this.requestTimeoutMs}ms`));
      }, this.requestTimeoutMs);

      this.pendingRequests.set(id, {
        resolve: (val) => resolve(val as T),
        reject,
        timer,
      });

      this.framer.write(msg);
    });
  }

  sendNotification(method: string, params?: unknown): void {
    if (this.isShuttingDown) return;
    this.framer.write({
      jsonrpc: "2.0",
      method,
      params,
    });
  }

  async initialize(): Promise<void> {
    if (this.isInitialized) return;

    const rootUri = pathToFileUri(this.workspaceRoot);
    await this.sendRequest("initialize", {
      processId: null,
      rootUri,
      capabilities: {
        textDocument: {
          publishDiagnostics: { relatedInformation: true },
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          definition: { dynamicRegistration: false },
          references: { dynamicRegistration: false },
        },
        workspace: {
          symbol: { dynamicRegistration: false },
        },
      },
      clientInfo: { name: "rylow", version: RYLOW_VERSION },
    });

    this.sendNotification("initialized", {});
    this.isInitialized = true;
  }

  didOpen(filePath: string, text: string, languageId = "plaintext"): void {
    const uri = pathToFileUri(filePath);
    this.documentVersions.set(filePath, 1);
    this.sendNotification("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId,
        version: 1,
        text,
      },
    });
  }

  /**
   * Makes the language server's view of a file match the given text: didOpen the
   * first time, didChange afterwards (skipped when the text is unchanged).
   */
  syncDocument(filePath: string, text: string, languageId = "plaintext"): void {
    const key = path.resolve(filePath);
    const last = this.documentText.get(key);
    if (last === undefined) {
      this.documentText.set(key, text);
      this.didOpen(key, text, languageId);
    } else if (last !== text) {
      this.documentText.set(key, text);
      this.didChange(key, text);
    }
  }

  didChange(filePath: string, text: string): void {
    const uri = pathToFileUri(filePath);
    const version = (this.documentVersions.get(filePath) ?? 1) + 1;
    this.documentVersions.set(filePath, version);

    this.sendNotification("textDocument/didChange", {
      textDocument: {
        uri,
        version,
      },
      contentChanges: [
        {
          text,
        },
      ],
    });
  }

  didClose(filePath: string): void {
    const uri = pathToFileUri(filePath);
    this.sendNotification("textDocument/didClose", {
      textDocument: { uri },
    });
  }

  /** Forgets stored diagnostics for a file (they are stale after an edit). */
  clearDiagnostics(filePath: string): void {
    this.diagnostics.delete(path.resolve(filePath));
  }

  getDiagnostics(filePath: string): LspDiagnostic[] {
    const norm = path.resolve(filePath);
    return this.diagnostics.get(norm) ?? [];
  }

  async waitForDiagnostics(filePath: string, timeoutMs: number): Promise<LspDiagnostic[]> {
    const norm = path.resolve(filePath);
    const existing = this.diagnostics.get(norm);
    if (existing && existing.length > 0) {
      return existing;
    }

    return new Promise<LspDiagnostic[]>((resolve) => {
      let timer: NodeJS.Timeout | null = null;

      const listener = (diags: LspDiagnostic[]) => {
        if (timer) clearTimeout(timer);
        removeListener();
        resolve(diags);
      };

      const removeListener = () => {
        const list = this.diagnosticListeners.get(norm);
        if (list) {
          const idx = list.indexOf(listener);
          if (idx !== -1) list.splice(idx, 1);
        }
      };

      timer = setTimeout(() => {
        removeListener();
        resolve(this.diagnostics.get(norm) ?? []);
      }, timeoutMs);

      const list = this.diagnosticListeners.get(norm) ?? [];
      list.push(listener);
      this.diagnosticListeners.set(norm, list);
    });
  }

  async documentSymbol(filePath: string): Promise<LspDocumentSymbol[]> {
    const uri = pathToFileUri(filePath);
    const res = await this.sendRequest<LspDocumentSymbol[] | null>("textDocument/documentSymbol", {
      textDocument: { uri },
    });
    return res ?? [];
  }

  async definition(filePath: string, line: number, character: number): Promise<LspLocation[]> {
    const uri = pathToFileUri(filePath);
    const res = await this.sendRequest<LspLocation | LspLocation[] | null>(
      "textDocument/definition",
      {
        textDocument: { uri },
        position: { line: Math.max(0, line - 1), character: Math.max(0, character - 1) },
      },
    );

    if (!res) return [];
    return Array.isArray(res) ? res : [res];
  }

  async references(filePath: string, line: number, character: number): Promise<LspLocation[]> {
    const uri = pathToFileUri(filePath);
    const res = await this.sendRequest<LspLocation[] | null>("textDocument/references", {
      textDocument: { uri },
      position: { line: Math.max(0, line - 1), character: Math.max(0, character - 1) },
      context: { includeDeclaration: true },
    });
    return res ?? [];
  }

  async workspaceSymbol(query: string): Promise<LspWorkspaceSymbol[]> {
    const res = await this.sendRequest<LspWorkspaceSymbol[] | null>("workspace/symbol", {
      query,
    });
    return res ?? [];
  }

  async shutdown(): Promise<void> {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;

    try {
      if (this.isInitialized) {
        await this.sendRequest("shutdown", {});
        this.sendNotification("exit", {});
      }
    } catch {
      // Ignore shutdown errors
    } finally {
      this.framer.close();
      this.onShutdown?.();
      for (const [, req] of this.pendingRequests) {
        clearTimeout(req.timer);
        req.reject(new Error("LSP client was shutdown"));
      }
      this.pendingRequests.clear();
    }
  }
}
