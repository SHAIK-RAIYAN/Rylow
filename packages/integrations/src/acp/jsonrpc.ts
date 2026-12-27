import type { Readable, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import {
  JSON_RPC_ERRORS,
  type JsonRpcMessage,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from "./types.js";

/** One line larger than this is not a real message; the buffer is dropped instead of growing. */
const MAX_LINE_CHARS = 32 * 1024 * 1024;

export type RequestHandler = (params: unknown) => Promise<unknown> | unknown;
export type NotificationHandler = (params: unknown) => Promise<void> | void;

export class JsonRpcConnection {
  private readonly input: Readable;
  private readonly output: Writable;
  private readonly requestHandlers = new Map<string, RequestHandler>();
  private readonly notificationHandlers = new Map<string, NotificationHandler>();
  private readonly pendingRequests = new Map<
    string | number,
    {
      resolve: (result: unknown) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
      cleanup?: (() => void) | undefined;
    }
  >();
  private nextRequestId = 1;
  private buffer = "";
  // Keeps a multi-byte character that is split between two chunks.
  private readonly decoder = new StringDecoder("utf8");
  private closed = false;

  constructor(input: Readable, output: Writable) {
    this.input = input;
    this.output = output;

    this.input.on("data", (chunk: Buffer | string) => {
      this.handleData(typeof chunk === "string" ? chunk : this.decoder.write(chunk));
    });

    this.input.on("close", () => {
      this.close();
    });
  }

  onRequest(method: string, handler: RequestHandler): void {
    this.requestHandlers.set(method, handler);
  }

  onNotification(method: string, handler: NotificationHandler): void {
    this.notificationHandlers.set(method, handler);
  }

  private handleData(chunk: string): void {
    this.buffer += chunk;
    let newlineIndex = this.buffer.indexOf("\n");

    while (newlineIndex !== -1) {
      const line = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);

      if (line.length > 0) {
        this.processLine(line);
      }

      newlineIndex = this.buffer.indexOf("\n");
    }

    if (this.buffer.length > MAX_LINE_CHARS) {
      this.buffer = "";
      this.sendError(null, JSON_RPC_ERRORS.PARSE_ERROR, "Parse error: message too large");
    }
  }

  private processLine(line: string): void {
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(line);
    } catch {
      this.sendError(null, JSON_RPC_ERRORS.PARSE_ERROR, "Parse error: Invalid JSON");
      return;
    }

    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
      this.sendError(null, JSON_RPC_ERRORS.INVALID_REQUEST, "Invalid Request: missing jsonrpc 2.0");
      return;
    }

    // Response
    if ("result" in msg || "error" in msg) {
      const resp = msg as JsonRpcResponse;
      const pending = resp.id === null ? undefined : this.pendingRequests.get(resp.id);
      if (pending) {
        this.pendingRequests.delete(resp.id as string | number);
        clearTimeout(pending.timer);
        pending.cleanup?.();
        if (resp.error) {
          pending.reject(new Error(`JSON-RPC Error ${resp.error.code}: ${resp.error.message}`));
        } else {
          pending.resolve(resp.result);
        }
      }
      return;
    }

    // Request
    if ("id" in msg && "method" in msg) {
      const req = msg as JsonRpcRequest;
      const handler = this.requestHandlers.get(req.method);
      if (!handler) {
        this.sendError(req.id, JSON_RPC_ERRORS.METHOD_NOT_FOUND, `Method not found: ${req.method}`);
        return;
      }

      Promise.resolve(handler(req.params))
        .then((result) => {
          this.sendResponse(req.id, result ?? {});
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          this.sendError(req.id, JSON_RPC_ERRORS.INTERNAL_ERROR, message);
        });
      return;
    }

    // Notification
    if ("method" in msg) {
      const notif = msg as JsonRpcNotification;
      const handler = this.notificationHandlers.get(notif.method);
      if (handler) {
        Promise.resolve(handler(notif.params)).catch(() => {
          // Notifications do not emit error responses back to peer
        });
      }
    }
  }

  sendResponse(id: string | number | null, result: unknown): void {
    if (this.closed || id === null) return;
    const msg: JsonRpcResponse = {
      jsonrpc: "2.0",
      id,
      result,
    };
    this.writeLine(JSON.stringify(msg));
  }

  sendError(id: string | number | null, code: number, message: string, data?: unknown): void {
    if (this.closed) return;
    const msg: JsonRpcResponse = {
      jsonrpc: "2.0",
      id,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    };
    this.writeLine(JSON.stringify(msg));
  }

  sendNotification(method: string, params?: unknown): void {
    if (this.closed) return;
    const msg: JsonRpcNotification = {
      jsonrpc: "2.0",
      method,
      ...(params !== undefined ? { params } : {}),
    };
    this.writeLine(JSON.stringify(msg));
  }

  /** An aborting signal ends the wait at once (timer freed, a late reply is ignored). */
  sendRequest<T = unknown>(
    method: string,
    params?: unknown,
    timeoutMs = 30000,
    signal?: AbortSignal,
  ): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error("CONNECTION_CLOSED: JsonRpcConnection is closed"));
    }
    if (signal?.aborted) {
      return Promise.reject(new Error("OPERATION_ABORTED: request cancelled"));
    }

    const id = this.nextRequestId++;
    const msg: JsonRpcRequest = {
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        signal?.removeEventListener("abort", onAbort);
        reject(new Error(`REQUEST_TIMEOUT: Method '${method}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      const onAbort = () => {
        if (!this.pendingRequests.delete(id)) return;
        clearTimeout(timer);
        reject(new Error("OPERATION_ABORTED: request cancelled"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      this.pendingRequests.set(id, {
        resolve: (val: unknown) => resolve(val as T),
        reject,
        timer,
        cleanup: () => signal?.removeEventListener("abort", onAbort),
      });
      this.writeLine(JSON.stringify(msg));
    });
  }

  private writeLine(line: string): void {
    if (!this.closed && this.output.writable) {
      this.output.write(`${line}\n`);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const [, req] of this.pendingRequests) {
      clearTimeout(req.timer);
      req.cleanup?.();
      req.reject(new Error("CONNECTION_CLOSED: JsonRpcConnection closed"));
    }
    this.pendingRequests.clear();
  }
}
