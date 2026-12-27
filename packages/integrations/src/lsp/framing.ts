import type { Readable, Writable } from "node:stream";

export interface LspMessage {
  jsonrpc: "2.0";
  id?: string | number | undefined;
  method?: string | undefined;
  params?: unknown | undefined;
  result?: unknown | undefined;
  error?: { code: number; message: string; data?: unknown } | undefined;
}

export type LspMessageHandler = (message: LspMessage) => void;

/**
 * Handles LSP header-based stream framing:
 * Content-Length: <n>\r\n\r\n<json>
 * Normative reference: docs/blueprint/integrations/ACP_AND_LSP.md Part B
 */
export class LspFramer {
  private readonly input: Readable;
  private readonly output: Writable;
  private readonly handler: LspMessageHandler;
  // Incoming bytes wait in a list and are joined once a whole message can be read.
  private chunks: Buffer[] = [];
  private buffered = 0;
  // Bytes needed before parsing is worth trying (0 = still looking for the header end).
  private needed = 0;
  private closed = false;

  constructor(
    input: Readable,
    output: Writable,
    handler: LspMessageHandler,
    onClose?: (() => void) | undefined,
  ) {
    this.input = input;
    this.output = output;
    this.handler = handler;

    this.input.on("data", (chunk: Buffer) => {
      this.handleChunk(chunk);
    });

    this.input.on("close", () => {
      this.closed = true;
      onClose?.();
    });

    // A dead server closes its stdin; writing to it must not crash the process (EPIPE).
    this.output.on("error", () => {
      this.closed = true;
      onClose?.();
    });
  }

  private handleChunk(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.buffered += chunk.length;
    if (this.buffered < this.needed) return;

    let buffer = Buffer.concat(this.chunks);
    this.chunks = [];

    while (buffer.length > 0) {
      // Find the end of headers (\r\n\r\n)
      const headerEndIndex = buffer.indexOf("\r\n\r\n");
      if (headerEndIndex === -1) {
        this.needed = 0;
        break; // Wait for more data
      }

      const headerText = buffer.subarray(0, headerEndIndex).toString("ascii");
      const match = headerText.match(/Content-Length:\s*(\d+)/i);
      if (!match?.[1]) {
        // Corrupt header; advance past \r\n\r\n and continue
        buffer = buffer.subarray(headerEndIndex + 4);
        continue;
      }

      const totalMessageLength = headerEndIndex + 4 + Number.parseInt(match[1], 10);
      if (buffer.length < totalMessageLength) {
        this.needed = totalMessageLength; // Incomplete body; collect chunks until it is whole
        break;
      }

      const bodyBuffer = buffer.subarray(headerEndIndex + 4, totalMessageLength);
      buffer = buffer.subarray(totalMessageLength);
      this.needed = 0;

      try {
        const parsed = JSON.parse(bodyBuffer.toString("utf8")) as LspMessage;
        this.handler(parsed);
      } catch {
        // Ignore malformed message body
      }
    }

    if (buffer.length > 0) {
      this.chunks.push(buffer);
    }
    this.buffered = buffer.length;
  }

  write(message: LspMessage): void {
    if (this.closed || !this.output.writable) return;

    const json = JSON.stringify(message);
    const bodyBuffer = Buffer.from(json, "utf8");
    const header = `Content-Length: ${bodyBuffer.length}\r\n\r\n`;
    const headerBuffer = Buffer.from(header, "ascii");

    this.output.write(Buffer.concat([headerBuffer, bodyBuffer]));
  }

  close(): void {
    this.closed = true;
  }
}
