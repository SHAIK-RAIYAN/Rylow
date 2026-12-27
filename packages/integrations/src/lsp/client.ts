import { createHash } from "node:crypto";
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

/**
 * Key for per-file maps. Windows paths differ in drive-letter case and %3A escapes,
 * and the file system ignores case, so the key is lower case there.
 */
export function pathKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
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

type Pending = {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  cleanup?: (() => void) | undefined;
};

export class LspClient {
  private readonly framer: LspFramer;
  private readonly workspaceRoot: string;
  private readonly name: string;
  private readonly requestTimeoutMs: number;
  private readonly onShutdown: (() => void) | undefined;
  private readonly pendingRequests = new Map<string | number, Pending>();
  private readonly diagnostics = new Map<string, LspDiagnostic[]>();
  private readonly diagnosticListeners = new Map<string, Array<(diags: LspDiagnostic[]) => void>>();
  private readonly documentVersions = new Map<string, number>();
  /** Hash of the text last sent per file (not the text, so big files are not kept in memory). */
  private readonly documentHash = new Map<string, string>();
  private nextId = 1;
  private isInitialized = false;
  private isShuttingDown = false;
  private isDead = false;
  private shutdownPromise: Promise<void> | undefined;
  /** Set by the owner: called once when the server process goes away on its own. */
  onDead?: (() => void) | undefined;

  constructor(input: Readable, output: Writable, options: LspClientOptions) {
    this.workspaceRoot = options.workspaceRoot;
    this.name = options.name ?? "lsp";
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10000;
    this.onShutdown = options.onShutdown;

    this.framer = new LspFramer(
      input,
      output,
      (msg) => {
        this.handleMessage(msg);
      },
      () => this.markDead(),
    );
  }

  get dead(): boolean {
    return this.isDead;
  }

  /** The server went away: fail every waiting request now instead of at its timeout. */
  private markDead(): void {
    if (this.isDead) return;
    this.isDead = true;
    for (const [, req] of this.pendingRequests) {
      clearTimeout(req.timer);
      req.cleanup?.();
      req.reject(new Error(`language server ${this.name} exited`));
    }
    this.pendingRequests.clear();
    if (!this.isShuttingDown) this.onDead?.();
  }

  private handleMessage(msg: LspMessage): void {
    // Requests from the server: answer them, or it may wait for us forever.
    if (msg.id !== undefined && msg.method !== undefined) {
      this.answerServerRequest(msg);
      return;
    }

    // Handle responses
    if (msg.id !== undefined && ("result" in msg || "error" in msg)) {
      const pending = this.pendingRequests.get(msg.id);
      if (pending) {
        this.pendingRequests.delete(msg.id);
        clearTimeout(pending.timer);
        pending.cleanup?.();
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
        const normPath = pathKey(fileUriToPath(params.uri));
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

  private answerServerRequest(msg: LspMessage): void {
    const id = msg.id as string | number;
    switch (msg.method) {
      case "workspace/configuration": {
        const items = (msg.params as { items?: unknown[] } | undefined)?.items ?? [];
        this.framer.write({ jsonrpc: "2.0", id, result: items.map(() => null) });
        return;
      }
      case "client/registerCapability":
      case "client/unregisterCapability":
      case "window/workDoneProgress/create":
      case "window/showMessageRequest":
      case "workspace/workspaceFolders":
        this.framer.write({ jsonrpc: "2.0", id, result: null });
        return;
      default:
        this.framer.write({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${msg.method}` },
        });
    }
  }

  sendRequest<T = unknown>(
    method: string,
    params?: unknown,
    options: {
      signal?: AbortSignal | undefined;
      force?: boolean | undefined;
      timeoutMs?: number | undefined;
    } = {},
  ): Promise<T> {
    if (this.isDead) {
      return Promise.reject(new Error(`language server ${this.name} exited`));
    }
    if (this.isShuttingDown && !options.force) {
      return Promise.reject(new Error("LSP client is shutting down"));
    }
    const { signal } = options;
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;
    if (signal?.aborted) {
      return Promise.reject(new Error("OPERATION_ABORTED: request cancelled"));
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
        this.pendingRequests.get(id)?.cleanup?.();
        this.pendingRequests.delete(id);
        reject(new Error(`LSP request '${method}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      const onAbort = () => {
        if (!this.pendingRequests.delete(id)) return;
        clearTimeout(timer);
        this.framer.write({ jsonrpc: "2.0", method: "$/cancelRequest", params: { id } });
        reject(new Error("OPERATION_ABORTED: request cancelled"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      this.pendingRequests.set(id, {
        resolve: (val) => resolve(val as T),
        reject,
        timer,
        cleanup: () => signal?.removeEventListener("abort", onAbort),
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
      processId: process.pid,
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
    this.documentVersions.set(pathKey(filePath), 1);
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
  syncDocument(filePath: string, text: string, languageId = "plaintext"): boolean {
    const key = pathKey(filePath);
    const abs = path.resolve(filePath);
    const hash = createHash("sha1").update(text).digest("hex");
    const last = this.documentHash.get(key);
    if (last === hash) return false;
    this.documentHash.set(key, hash);
    // Diagnostics from before this version are stale; fresh ones will be published.
    this.diagnostics.delete(key);
    if (last === undefined) this.didOpen(abs, text, languageId);
    else this.didChange(abs, text);
    return true;
  }

  didChange(filePath: string, text: string): void {
    const uri = pathToFileUri(filePath);
    const key = pathKey(filePath);
    const version = (this.documentVersions.get(key) ?? 1) + 1;
    this.documentVersions.set(key, version);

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
    const key = pathKey(filePath);
    // Forget the file, so a later syncDocument opens it again.
    this.documentHash.delete(key);
    this.documentVersions.delete(key);
    this.diagnostics.delete(key);
    this.sendNotification("textDocument/didClose", {
      textDocument: { uri },
    });
  }

  /** Forgets stored diagnostics for a file (they are stale after an edit). */
  clearDiagnostics(filePath: string): void {
    this.diagnostics.delete(pathKey(filePath));
  }

  getDiagnostics(filePath: string): LspDiagnostic[] {
    return this.diagnostics.get(pathKey(filePath)) ?? [];
  }

  async waitForDiagnostics(
    filePath: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<LspDiagnostic[]> {
    const norm = pathKey(filePath);
    // A stored answer is current: syncDocument drops it whenever the text changes.
    const existing = this.diagnostics.get(norm);
    if (existing) {
      return existing;
    }
    if (this.isDead || signal?.aborted) return [];

    return new Promise<LspDiagnostic[]>((resolve) => {
      let timer: NodeJS.Timeout | null = null;

      const listener = (diags: LspDiagnostic[]) => {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        removeListener();
        resolve(diags);
      };

      const onAbort = () => {
        if (timer) clearTimeout(timer);
        removeListener();
        resolve([]);
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      const removeListener = () => {
        const list = this.diagnosticListeners.get(norm);
        if (list) {
          const idx = list.indexOf(listener);
          if (idx !== -1) list.splice(idx, 1);
        }
      };

      timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        removeListener();
        resolve(this.diagnostics.get(norm) ?? []);
      }, timeoutMs);

      const list = this.diagnosticListeners.get(norm) ?? [];
      list.push(listener);
      this.diagnosticListeners.set(norm, list);
    });
  }

  async documentSymbol(filePath: string, signal?: AbortSignal): Promise<LspDocumentSymbol[]> {
    const uri = pathToFileUri(filePath);
    const res = await this.sendRequest<LspDocumentSymbol[] | null>(
      "textDocument/documentSymbol",
      { textDocument: { uri } },
      { signal },
    );
    return res ?? [];
  }

  async definition(
    filePath: string,
    line: number,
    character: number,
    signal?: AbortSignal,
  ): Promise<LspLocation[]> {
    const uri = pathToFileUri(filePath);
    const res = await this.sendRequest<LspLocation | LspLocation[] | null>(
      "textDocument/definition",
      {
        textDocument: { uri },
        position: { line: Math.max(0, line - 1), character: Math.max(0, character - 1) },
      },
      { signal },
    );

    if (!res) return [];
    return Array.isArray(res) ? res : [res];
  }

  async references(
    filePath: string,
    line: number,
    character: number,
    signal?: AbortSignal,
  ): Promise<LspLocation[]> {
    const uri = pathToFileUri(filePath);
    const res = await this.sendRequest<LspLocation[] | null>(
      "textDocument/references",
      {
        textDocument: { uri },
        position: { line: Math.max(0, line - 1), character: Math.max(0, character - 1) },
        context: { includeDeclaration: true },
      },
      { signal },
    );
    return res ?? [];
  }

  async workspaceSymbol(query: string, signal?: AbortSignal): Promise<LspWorkspaceSymbol[]> {
    const res = await this.sendRequest<LspWorkspaceSymbol[] | null>(
      "workspace/symbol",
      { query },
      { signal },
    );
    return res ?? [];
  }

  /** Asks the server to stop (shutdown, then exit), then drops the process. */
  shutdown(): Promise<void> {
    this.shutdownPromise ??= this.doShutdown();
    return this.shutdownPromise;
  }

  private async doShutdown(): Promise<void> {
    try {
      if (this.isInitialized && !this.isDead) {
        // These two messages go out before the client refuses new requests.
        await this.sendRequest("shutdown", undefined, { force: true, timeoutMs: 2000 });
        this.framer.write({ jsonrpc: "2.0", method: "exit" });
      }
    } catch {
      // Ignore shutdown errors
    } finally {
      this.isShuttingDown = true;
      this.framer.close();
      this.onShutdown?.();
      for (const [, req] of this.pendingRequests) {
        clearTimeout(req.timer);
        req.cleanup?.();
        req.reject(new Error("LSP client was shutdown"));
      }
      this.pendingRequests.clear();
    }
  }
}
