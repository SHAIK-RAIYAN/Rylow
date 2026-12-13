import { describe, expect, it } from "vitest";
import { parseGeminiStream } from "../../src/codecs/google-genai.js";
import type { StreamEvent } from "../../src/types.js";

// P06-T07: Gemini tool call ids, thought tokens in output, and blocked /
// malformed finish reasons surfaced as clear errors.

async function* chunks(...parts: unknown[]): AsyncIterable<string> {
  for (const p of parts) yield `data: ${JSON.stringify(p)}\n\n`;
}
async function drain(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const e of stream) events.push(e);
  return events;
}
const call = (name: string, id?: string) => ({
  candidates: [
    {
      content: { parts: [{ functionCall: { ...(id ? { id } : {}), name, args: {} } }] },
      finishReason: "STOP",
    },
  ],
});

describe("gemini stream (P06-T07)", () => {
  it("uses functionCall.id when present and unique ids otherwise", async () => {
    const withId = await drain(
      parseGeminiStream(chunks(call("read_file", "fc-1")), { model: "g" }),
    );
    const start = withId.find((e) => e.type === "tool_call.start") as { id: string } | undefined;
    expect(start?.id).toBe("fc-1");

    const ids = new Set<string>();
    for (let i = 0; i < 2; i++) {
      const events = await drain(parseGeminiStream(chunks(call("read_file")), { model: "g" }));
      ids.add((events.find((e) => e.type === "tool_call.start") as { id: string }).id);
    }
    expect(ids.size).toBe(2);
  });

  it("counts thought tokens as output", async () => {
    const events = await drain(
      parseGeminiStream(
        chunks({
          candidates: [{ content: { parts: [{ text: "hi" }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3, thoughtsTokenCount: 7 },
        }),
        { model: "g" },
      ),
    );
    const usage = events.find(
      (e): e is Extract<StreamEvent, { type: "usage" }> => e.type === "usage",
    );
    expect(usage?.usage.outputTokens).toBe(10);
    expect(usage?.usage.reasoningTokens).toBe(7);
  });

  it.each(["SAFETY", "PROHIBITED_CONTENT"])(
    "finishReason %s is a refusal error",
    async (reason) => {
      await expect(
        drain(
          parseGeminiStream(
            chunks({ candidates: [{ content: { parts: [] }, finishReason: reason }] }),
            {
              model: "g",
            },
          ),
        ),
      ).rejects.toMatchObject({ code: "PROVIDER_REFUSAL", retryable: false });
    },
  );

  it("promptFeedback.blockReason is a refusal error", async () => {
    await expect(
      drain(
        parseGeminiStream(chunks({ promptFeedback: { blockReason: "SAFETY" } }), { model: "g" }),
      ),
    ).rejects.toMatchObject({ code: "PROVIDER_REFUSAL" });
  });

  it("MALFORMED_FUNCTION_CALL is a clear retryable error", async () => {
    await expect(
      drain(
        parseGeminiStream(
          chunks({
            candidates: [{ content: { parts: [] }, finishReason: "MALFORMED_FUNCTION_CALL" }],
          }),
          { model: "g" },
        ),
      ),
    ).rejects.toMatchObject({ code: "PROVIDER_STREAM_PARSE", retryable: true });
  });
});
