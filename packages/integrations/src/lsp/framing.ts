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
  private buffer: Buffer = Buffer.alloc(0);
  private closed = false;

  constructor(input: Readable, output: Writable, handler: LspMessageHandler) {
    this.input = input;
    this.output = output;
    this.handler = handler;

    this.input.on("data", (chunk: Buffer) => {
      this.handleChunk(chunk);
    });

    this.input.on("close", () => {
      this.closed = true;
    });
  }

  private handleChunk(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length > 0) {
      // Find the end of headers (\r\n\r\n)
      const headerEndIndex = this.buffer.indexOf("\r\n\r\n");
      if (headerEndIndex === -1) {
        break; // Wait for more data
      }

      const headerText = this.buffer.slice(0, headerEndIndex).toString("ascii");
      const match = headerText.match(/Content-Length:\s*(\d+)/i);
      if (!match?.[1]) {
        // Corrupt header; advance past \r\n\r\n and continue
        this.buffer = this.buffer.slice(headerEndIndex + 4);
        continue;
      }

      const contentLength = Number.parseInt(match[1], 10);
      const totalMessageLength = headerEndIndex + 4 + contentLength;

      if (this.buffer.length < totalMessageLength) {
        break; // Incomplete body; wait for more data
      }

      const bodyBuffer = this.buffer.slice(headerEndIndex + 4, totalMessageLength);
      this.buffer = this.buffer.slice(totalMessageLength);

      try {
        const parsed = JSON.parse(bodyBuffer.toString("utf8")) as LspMessage;
        this.handler(parsed);
      } catch {
        // Ignore malformed message body
      }
    }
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
