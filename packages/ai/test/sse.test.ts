import { describe, expect, it } from "vitest";
import { parseSSEStream, SSEParser } from "../src/sse.js";

describe("SSEParser (M1-T01)", () => {
  it("parses standard single-line and multi-line data events", () => {
    const parser = new SSEParser();

    const input = [
      "event: message\n",
      "id: evt_1\n",
      "retry: 2500\n",
      'data: {"text":"hello world"}\n\n',
    ].join("");

    const messages = parser.feed(input);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toEqual({
      event: "message",
      id: "evt_1",
      retry: 2500,
      data: '{"text":"hello world"}',
    });
  });

  it("handles multi-line data joined with newline", () => {
    const parser = new SSEParser();
    const input = "data: first line\ndata: second line\ndata: third line\n\n";

    const messages = parser.feed(input);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.data).toBe("first line\nsecond line\nthird line");
  });

  it("handles CRLF, LF, and CR line separators interchangeably", () => {
    const parser = new SSEParser();

    const crlfInput = "data: item1\r\n\r\n";
    const lfInput = "data: item2\n\n";
    const crInput = "data: item3\r\r";

    expect(parser.feed(crlfInput)[0]?.data).toBe("item1");
    expect(parser.feed(lfInput)[0]?.data).toBe("item2");
    expect(parser.feed(crInput)[0]?.data).toBe("item3");
  });

  it("handles split CRLF across chunk boundaries", () => {
    const parser = new SSEParser();

    // Chunk 1 ends with \r, Chunk 2 starts with \n
    const m1 = parser.feed("data: split");
    const m2 = parser.feed("\r");
    const m3 = parser.feed("\n\r\n");

    expect(m1).toHaveLength(0);
    expect(m2).toHaveLength(0);
    expect(m3).toHaveLength(1);
    expect(m3[0]?.data).toBe("split");
  });

  it("ignores comment lines starting with colon", () => {
    const parser = new SSEParser();
    const input = ": this is a comment\n:keep-alive ping\ndata: test\n: trailing comment\n\n";

    const messages = parser.feed(input);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.data).toBe("test");
  });

  it("handles [DONE] token commonly sent by OpenAI and compatible APIs", () => {
    const parser = new SSEParser();
    const input = "data: [DONE]\n\n";

    const messages = parser.feed(input);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.data).toBe("[DONE]");
  });

  it("parses lines with no colon as field with empty value and ignores unknown fields", () => {
    const parser = new SSEParser();
    const input = "customfield\nunknown: 123\ndata: valid\n\n";

    const messages = parser.feed(input);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.data).toBe("valid");
  });

  it("ignores id containing NUL byte and non-digit retry", () => {
    const parser = new SSEParser();
    const input = "id: bad\0id\nretry: notanumber\ndata: test\n\n";

    const messages = parser.feed(input);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.id).toBeUndefined();
    expect(messages[0]?.retry).toBeUndefined();
    expect(messages[0]?.data).toBe("test");
  });

  it("handles data without space after colon", () => {
    const parser = new SSEParser();
    const input = "data:no-space\n\n";

    const messages = parser.feed(input);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.data).toBe("no-space");
  });

  it("flushes remaining buffer on stream termination", () => {
    const parser = new SSEParser();
    parser.feed("data: unclosed");

    const flushed = parser.flush();
    expect(flushed).toHaveLength(1);
    expect(flushed[0]?.data).toBe("unclosed");
  });

  it("resets state completely on reset()", () => {
    const parser = new SSEParser();
    parser.feed("data: partial");
    parser.reset();

    const flushed = parser.flush();
    expect(flushed).toHaveLength(0);
  });

  it("survives chunk-split fuzzing over every byte offset", () => {
    const fullPayload = [
      ": comment ping\n",
      "event: update\n",
      "id: 42\n",
      "retry: 1000\n",
      'data: {"chunk": 1}\n',
      'data: {"chunk": 2}\n\n',
      "data: [DONE]\n\n",
    ].join("");

    const encoder = new TextEncoder();
    const rawBytes = encoder.encode(fullPayload);

    // Test every split point from 1 to rawBytes.length - 1
    for (let split = 1; split < rawBytes.length; split++) {
      const parser = new SSEParser();

      const chunk1 = rawBytes.subarray(0, split);
      const chunk2 = rawBytes.subarray(split);

      const msgs1 = parser.feed(chunk1);
      const msgs2 = parser.feed(chunk2);
      const flushed = parser.flush();

      const all = [...msgs1, ...msgs2, ...flushed];
      expect(all).toHaveLength(2);
      expect(all[0]?.event).toBe("update");
      expect(all[0]?.id).toBe("42");
      expect(all[0]?.retry).toBe(1000);
      expect(all[0]?.data).toBe('{"chunk": 1}\n{"chunk": 2}');
      expect(all[1]?.data).toBe("[DONE]");
    }
  });

  it("streams asynchronously with parseSSEStream", async () => {
    async function* source() {
      yield "data: first\n\n";
      yield "data: sec";
      yield "ond\n\n";
      yield "data: [DONE]";
    }

    const collected: string[] = [];
    for await (const msg of parseSSEStream(source())) {
      collected.push(msg.data);
    }

    expect(collected).toEqual(["first", "second", "[DONE]"]);
  });
});
