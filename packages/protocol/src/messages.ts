import { z } from "zod";

// Base content block schemas

export const textBlockSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
  /** OpenAI Responses assistant message phase ("commentary" | "final_answer"), replayed as sent. */
  phase: z.string().optional(),
});
export type TextBlock = z.infer<typeof textBlockSchema>;

export const imageBlockSchema = z.object({
  type: z.literal("image"),
  mimeType: z.string().min(1),
  data: z.string().min(1), // Base64 encoded image data
  alt: z.string().optional(),
});
export type ImageBlock = z.infer<typeof imageBlockSchema>;

export const toolCallBlockSchema = z.object({
  type: z.literal("tool_call"),
  id: z.string().min(1),
  name: z.string().min(1),
  args: z.record(z.string(), z.unknown()),
  /** Gemini thought signature carried by this call's part; replayed with the call, unaltered. */
  signature: z.string().optional(),
});
export type ToolCallBlock = z.infer<typeof toolCallBlockSchema>;

export const reasoningBlockSchema = z.object({
  type: z.literal("reasoning"),
  text: z.string().optional(),
  opaque: z.string().optional(),
  signature: z.string().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
});
export type ReasoningBlock = z.infer<typeof reasoningBlockSchema>;

// Forward declaration for tool_result content which can be a string or nested text/image blocks
export const toolResultContentBlockSchema = z.discriminatedUnion("type", [
  textBlockSchema,
  imageBlockSchema,
]);
export type ToolResultContentBlock = z.infer<typeof toolResultContentBlockSchema>;

export const toolResultBlockSchema = z.object({
  type: z.literal("tool_result"),
  toolCallId: z.string().min(1),
  name: z.string().min(1),
  content: z.union([z.string(), z.array(toolResultContentBlockSchema)]),
  ok: z.boolean(),
  error: z.string().optional(),
  artifactId: z.string().optional(),
});
export type ToolResultBlock = z.infer<typeof toolResultBlockSchema>;

// Discriminated union of all canonical content blocks
export const contentBlockSchema = z.discriminatedUnion("type", [
  textBlockSchema,
  imageBlockSchema,
  toolCallBlockSchema,
  toolResultBlockSchema,
  reasoningBlockSchema,
]);
export type ContentBlock = z.infer<typeof contentBlockSchema>;

export const messageRoleSchema = z.enum(["user", "assistant", "system", "tool"]);
export type MessageRole = z.infer<typeof messageRoleSchema>;

export const canonicalMessageSchema = z.object({
  id: z.string().optional(),
  role: messageRoleSchema,
  content: z.array(contentBlockSchema).min(1, "Message content must not be empty"),
  ts: z.string().datetime().optional(),
});
export type CanonicalMessage = z.infer<typeof canonicalMessageSchema>;
export type Message = CanonicalMessage;
export const messageSchema = canonicalMessageSchema;

// Helper functions to construct canonical messages
export function createTextMessage(role: MessageRole, text: string, id?: string): CanonicalMessage {
  return {
    id,
    role,
    content: [{ type: "text", text }],
    ts: new Date().toISOString(),
  };
}

export function createAssistantMessage(content: ContentBlock[], id?: string): CanonicalMessage {
  return {
    id,
    role: "assistant",
    content,
    ts: new Date().toISOString(),
  };
}

export function createToolResultMessage(
  toolCallId: string,
  name: string,
  content: string | ToolResultContentBlock[],
  ok: boolean,
  error?: string,
  artifactId?: string,
): CanonicalMessage {
  return {
    role: "tool",
    content: [
      {
        type: "tool_result",
        toolCallId,
        name,
        content,
        ok,
        error,
        artifactId,
      },
    ],
    ts: new Date().toISOString(),
  };
}
