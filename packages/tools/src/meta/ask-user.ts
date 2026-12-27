import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { z } from "zod";

export const askUserOptionSchema = z.object({
  label: z.string().min(1).max(80).describe("Short choice text, 1-5 words"),
  description: z.string().max(200).optional().describe("One line that explains the choice"),
});

export const askUserInputSchema = z.object({
  question: z.string().min(1).max(500).describe("The question, one or two sentences"),
  options: z
    .array(askUserOptionSchema)
    .min(2)
    .max(4)
    .describe("2-4 mutually useful choices; put the one you recommend first"),
  multiSelect: z.boolean().optional().describe("Let the person pick several options"),
  allowOther: z
    .boolean()
    .default(true)
    .describe("Also offer an 'Other' row where the person types their own answer"),
});
export type AskUserInput = z.infer<typeof askUserInputSchema>;

export const askUserOutputSchema = z.object({
  status: z.enum(["answered", "skipped"]),
  answers: z.array(z.string()),
  note: z.string().optional(),
});
export type AskUserOutput = z.infer<typeof askUserOutputSchema>;

/** What the UI hands back: the picked labels / typed text, or null when the person skipped. */
export type AskUserAnswer = { answers: string[] } | null;
export type AskUserHandler = (input: AskUserInput, signal?: AbortSignal) => Promise<AskUserAnswer>;

export const askUserContract: ToolContract<AskUserInput, AskUserOutput> = defineToolContract({
  name: "ask_user",
  description:
    "Ask the person a multiple-choice question when a decision is theirs to make and you cannot decide safely yourself (ambiguous requirements, a choice between approaches, a missing preference). Give 2-4 options; an 'Other' row for free text is added unless allowOther is false. Do not ask what you can find out by reading the code, and do not use it for yes/no approval of actions (the approval prompt does that). The call waits for the answer. A result of status 'skipped' means the person declined to answer: continue with your best default and say which one you chose.",
  inputSchema: askUserInputSchema,
  outputSchema: askUserOutputSchema,
  risk: "R0",
  // The person answers one question at a time.
  concurrencySafe: false,
});

/**
 * Asks through `ask` (the UI) and reports the answer. Without a UI (headless,
 * no handler) nobody can answer, so the call is "skipped" and says why.
 */
export async function executeAskUser(
  input: AskUserInput,
  deps: { ask?: AskUserHandler | undefined; signal?: AbortSignal | undefined },
): Promise<ToolExecutionResult<AskUserOutput>> {
  if (!deps.ask) {
    return {
      ok: true,
      data: {
        status: "skipped",
        answers: [],
        note: "No one is available to answer here; continue with your best default and say which one you chose.",
      },
    };
  }
  const answer = await deps.ask(input, deps.signal);
  if (!answer || answer.answers.length === 0) {
    return {
      ok: true,
      data: {
        status: "skipped",
        answers: [],
        note: "The person skipped the question; continue with your best default and say which one you chose.",
      },
    };
  }
  return { ok: true, data: { status: "answered", answers: answer.answers } };
}
