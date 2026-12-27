import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";

/**
 * A model client that never calls a model: its first answer is one `shell` tool
 * call for the command the person typed after "!", its second is an empty
 * finish. The call then runs through the normal loop (classifier, approval
 * mode, checkpoints, sandbox), exactly like a command the model proposed.
 */
export function createShellOnceClient(command: string): ModelClient {
  let calls = 0;
  return {
    async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
      calls += 1;
      yield { type: "start", model: req.model.id };
      if (calls === 1) {
        yield {
          type: "end",
          stopReason: "tool_use",
          message: {
            role: "assistant",
            content: [
              {
                type: "tool_call",
                id: "bang_1",
                name: "shell",
                args: { command, description: command.replace(/\s+/g, " ").slice(0, 200) },
              },
            ],
          },
        };
        return;
      }
      yield { type: "end", stopReason: "end_turn", message: { role: "assistant", content: [] } };
    },
  };
}
