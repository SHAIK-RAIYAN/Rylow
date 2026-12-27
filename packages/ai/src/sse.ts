export interface SSEMessage {
  id?: string | undefined;
  event?: string | undefined;
  data: string;
  retry?: number | undefined;
}

/**
 * Spec-compliant Server-Sent Events (SSE) line parser.
 * Normative reference: W3C / WHATWG SSE specification & docs/blueprint/providers/PROVIDER_ADAPTERS.md
 *
 * Handles arbitrary byte chunking, multi-byte UTF-8 boundaries,
 * CRLF/LF/CR line endings, comments (:), multi-line data, and [DONE] tokens.
 */
export class SSEParser {
  private buffer = "";
  private dataBuffer: string[] = [];
  private eventType: string | undefined = undefined;
  private lastId: string | undefined = undefined;
  private retryMs: number | undefined = undefined;
  private pendingCr = false;
  private readonly decoder = new TextDecoder("utf-8");

  /**
   * Feed raw binary chunk or text string into the parser and return completed messages.
   */
  feed(chunk: Uint8Array | string): SSEMessage[] {
    const text = typeof chunk === "string" ? chunk : this.decoder.decode(chunk, { stream: true });
    if (!text && !this.pendingCr) {
      return [];
    }

    const messages: SSEMessage[] = [];
    let combined = this.buffer + text;
    // The buffered partial line holds no line break: resume after it instead of rescanning
    // it on every chunk (a whole file in one data line would otherwise cost O(n^2)).
    let idx = this.buffer.length;

    // Handle split CRLF where \r was at the end of the previous chunk
    if (this.pendingCr) {
      this.pendingCr = false;
      if (combined.startsWith("\n")) {
        // Discard the \n part of the split \r\n
        combined = combined.slice(1);
      }
    }

    // `lineStart` indexes the start of the current line; the buffer is sliced
    // once per chunk (not once per line) to keep large chunks linear.
    let lineStart = 0;
    while (idx < combined.length) {
      const char = combined[idx];

      if (char === "\r" || char === "\n") {
        const lineEnd = idx;
        let nextStart = idx + 1;

        if (char === "\r") {
          if (idx + 1 < combined.length) {
            if (combined[idx + 1] === "\n") {
              nextStart = idx + 2;
            }
          } else {
            // \r at the very end of chunk; wait to see if \n arrives in next chunk
            this.pendingCr = true;
          }
        }

        const msg = this.processLine(combined.slice(lineStart, lineEnd));
        if (msg) {
          messages.push(msg);
        }
        lineStart = nextStart;
        idx = nextStart;
        continue;
      }

      idx++;
    }

    this.buffer = lineStart === 0 ? combined : combined.slice(lineStart);
    return messages;
  }

  /**
   * Flush any remaining buffered input at end-of-stream.
   */
  flush(): SSEMessage[] {
    const messages: SSEMessage[] = [];
    if (this.buffer.length > 0) {
      const msg = this.processLine(this.buffer);
      if (msg) {
        messages.push(msg);
      }
      this.buffer = "";
    }

    // If there is pending data that was not followed by a final empty line
    if (this.dataBuffer.length > 0) {
      const msg = this.dispatch();
      if (msg) {
        messages.push(msg);
      }
    }

    this.pendingCr = false;
    return messages;
  }

  reset(): void {
    this.buffer = "";
    this.dataBuffer = [];
    this.eventType = undefined;
    this.lastId = undefined;
    this.retryMs = undefined;
    this.pendingCr = false;
  }

  private processLine(line: string): SSEMessage | null {
    // Empty line indicates event boundary
    if (line.length === 0) {
      return this.dispatch();
    }

    // Comment line
    if (line.startsWith(":")) {
      return null;
    }

    let field: string;
    let value: string;

    const colonIndex = line.indexOf(":");
    if (colonIndex === -1) {
      field = line;
      value = "";
    } else {
      field = line.slice(0, colonIndex);
      value = line.slice(colonIndex + 1);
      if (value.startsWith(" ")) {
        value = value.slice(1);
      }
    }

    switch (field) {
      case "data":
        this.dataBuffer.push(value);
        break;
      case "event":
        this.eventType = value;
        break;
      case "id":
        if (!value.includes("\0")) {
          this.lastId = value;
        }
        break;
      case "retry":
        if (/^\d+$/.test(value)) {
          this.retryMs = parseInt(value, 10);
        }
        break;
      default:
        // Other fields ignored per specification
        break;
    }

    return null;
  }

  private dispatch(): SSEMessage | null {
    if (this.dataBuffer.length === 0) {
      this.eventType = undefined;
      return null;
    }

    const message: SSEMessage = {
      data: this.dataBuffer.join("\n"),
    };

    if (this.eventType !== undefined) {
      message.event = this.eventType;
    }
    if (this.lastId !== undefined) {
      message.id = this.lastId;
    }
    if (this.retryMs !== undefined) {
      message.retry = this.retryMs;
    }

    // Reset dispatch state
    this.dataBuffer = [];
    this.eventType = undefined;

    return message;
  }
}

/**
 * Async generator that consumes an async stream of bytes or strings and yields SSE messages.
 */
export async function* parseSSEStream(
  stream: AsyncIterable<Uint8Array | string>,
): AsyncGenerator<SSEMessage, void, unknown> {
  const parser = new SSEParser();

  for await (const chunk of stream) {
    const messages = parser.feed(chunk);
    for (const msg of messages) {
      yield msg;
    }
  }

  const flushed = parser.flush();
  for (const msg of flushed) {
    yield msg;
  }
}
