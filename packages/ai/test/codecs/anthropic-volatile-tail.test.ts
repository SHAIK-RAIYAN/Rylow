import { describe, expect, it } from "vitest";
import { buildAnthropicRequest } from "../../src/codecs/anthropic-messages.js";
import type { ModelInfo, NormalizedRequest } from "../../src/types.js";
import { VOLATILE_CONTEXT_CLOSE, VOLATILE_CONTEXT_OPEN } from "../../src/volatile-context.js";

const model = {
  id: "claude-test",
  provider: "anthropic",
  family: "claude",
  contextWindow: 200000,
  caps: { tools: true },
} as unknown as ModelInfo;

describe("anthropic cache breakpoint with a volatile tail (UX3-B2)", () => {
  it("puts the breakpoint on the last stable block, not on the per-turn context block", () => {
    const req = {
      model,
      system: [{ text: "static prompt", cacheHint: true }],
      messages: [
        { role: "user", content: [{ type: "text", text: "do the thing" }] },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `${VOLATILE_CONTEXT_OPEN}\nledger\n${VOLATILE_CONTEXT_CLOSE}`,
            },
          ],
        },
      ],
      tools: [],
      toolChoice: "none",
      maxOutputTokens: 1000,
    } as unknown as NormalizedRequest;
    const payload = buildAnthropicRequest(req);
    const blocks = payload.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []));
    const withCache = blocks.filter((b) => "cache_control" in b && b.cache_control);
    expect(withCache).toHaveLength(1);
    expect(withCache[0]).toMatchObject({ type: "text", text: "do the thing" });
  });
});
