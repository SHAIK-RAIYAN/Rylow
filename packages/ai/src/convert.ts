import type {
  CanonicalMessage,
  ContentBlock,
  ReasoningBlock,
  ToolCallBlock,
  ToolResultBlock,
} from "@rylow/protocol";
import type { ModelCaps, ProtocolFamily } from "./types.js";

export interface ConvertHistoryOptions {
  sourceModel?: string | undefined;
  sourceProvider?: string | undefined;
  sourceFamily?: ProtocolFamily | string | undefined;
  targetModel: string;
  targetProvider?: string | undefined;
  targetFamily?: ProtocolFamily | string | undefined;
  targetCaps?: Partial<ModelCaps> | undefined;
  crossModelReasoningReplay?: boolean | undefined;
  maxToolNameLength?: number | undefined;
}

export interface ConvertHistoryResult {
  messages: CanonicalMessage[];
  droppedBlocks: number;
  droppedReasoningCount: number;
  mappedNames: Record<string, string>;
  notesAdded: string[];
}

/**
 * Validates that every tool_call has a matching tool_result and vice versa.
 * Normative reference: docs/blueprint/providers/PROVIDER_ADAPTERS.md §7
 */
export function validateToolPairIntegrity(messages: CanonicalMessage[]): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  const callsById = new Map<string, { name: string; msgIndex: number; matched: boolean }>();
  const duplicateCallIds = new Set<string>();

  for (let idx = 0; idx < messages.length; idx++) {
    const msg = messages[idx];
    if (!msg) continue;

    for (const block of msg.content) {
      if (block.type === "tool_call") {
        if (callsById.has(block.id)) {
          duplicateCallIds.add(block.id);
          errors.push(
            `Duplicate tool_call id '${block.id}' in message ${idx} (already defined in message ${callsById.get(block.id)?.msgIndex})`,
          );
        } else {
          callsById.set(block.id, {
            name: block.name,
            msgIndex: idx,
            matched: false,
          });
        }
      } else if (block.type === "tool_result") {
        const matching = callsById.get(block.toolCallId);
        if (!matching) {
          errors.push(
            `Orphan tool_result '${block.name}' referencing unknown toolCallId '${block.toolCallId}' in message ${idx}`,
          );
        } else if (matching.matched) {
          errors.push(
            `Duplicate tool_result referencing already matched toolCallId '${block.toolCallId}' in message ${idx}`,
          );
        } else {
          matching.matched = true;
        }
      }
    }
  }

  for (const [id, info] of callsById) {
    if (!info.matched) {
      errors.push(
        `Unpaired tool_call '${info.name}' (id: '${id}') in message ${info.msgIndex} has no matching tool_result`,
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Deterministically creates a valid short identifier for tool names that exceed
 * provider length or character constraints.
 */
function sanitizeToolName(name: string, maxLength: number): string {
  // If valid and within length, keep unchanged
  if (name.length <= maxLength && /^[a-zA-Z0-9_-]+$/.test(name)) {
    return name;
  }

  // Generate deterministic hash
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  const hashHex = hash.toString(16).padStart(8, "0");

  const cleanPrefix = name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, Math.max(8, maxLength - 10));
  return `${cleanPrefix}_${hashHex}`;
}

/**
 * Converts conversation history when switching models mid-session.
 * Preserves tool-call and tool-result pairing integrity, drops foreign opaque
 * reasoning blocks with an informative note, maps tool names to meet target
 * constraints, and degrades tool blocks to text if target model lacks tools.
 *
 * Normative reference: docs/blueprint/providers/PROVIDER_ADAPTERS.md §7
 */
export function convertHistory(
  messages: CanonicalMessage[],
  options: ConvertHistoryOptions,
): ConvertHistoryResult {
  const maxToolNameLength = options.maxToolNameLength ?? 64;
  const mappedNames: Record<string, string> = {};
  const notesAdded: string[] = [];
  let droppedBlocks = 0;
  let droppedReasoningCount = 0;

  // 1. Determine whether reasoning can be safely preserved
  const sameModel =
    options.sourceModel !== undefined && options.sourceModel === options.targetModel;
  const sameProviderAndFamily =
    options.sourceProvider !== undefined &&
    options.targetProvider !== undefined &&
    options.sourceProvider === options.targetProvider &&
    options.sourceFamily === options.targetFamily;
  const canReplayReasoning =
    sameModel || sameProviderAndFamily || Boolean(options.crossModelReasoningReplay);

  // 2. Scan tool calls and results to identify orphans
  const callIdsWithResults = new Set<string>();
  const allCallIds = new Set<string>();
  const callMap = new Map<string, ToolCallBlock>();

  for (const msg of messages) {
    for (const b of msg.content) {
      if (b.type === "tool_call") {
        allCallIds.add(b.id);
        callMap.set(b.id, b);
      } else if (b.type === "tool_result") {
        callIdsWithResults.add(b.toolCallId);
      }
    }
  }

  // 3. Pre-map any invalid or overly long tool names
  for (const call of callMap.values()) {
    const sanitized = sanitizeToolName(call.name, maxToolNameLength);
    if (sanitized !== call.name) {
      mappedNames[call.name] = sanitized;
    }
  }

  const supportsTools = options.targetCaps?.tools !== false;

  // 4. Transform messages
  const convertedMessages: CanonicalMessage[] = [];

  for (let msgIdx = 0; msgIdx < messages.length; msgIdx++) {
    const msg = messages[msgIdx];
    if (!msg) continue;

    if (msg.role === "assistant") {
      const newContent: ContentBlock[] = [];
      const assistantNotes: string[] = [];
      const missingResultCalls: ToolCallBlock[] = [];

      for (const block of msg.content) {
        if (block.type === "reasoning") {
          if (canReplayReasoning) {
            newContent.push(block);
          } else {
            droppedBlocks++;
            droppedReasoningCount++;
            const reasoningBlock = block as ReasoningBlock;
            if (reasoningBlock.text && reasoningBlock.text.trim().length > 0) {
              const note = `[prior reasoning summary: ${reasoningBlock.text.trim()}]`;
              assistantNotes.push(note);
              notesAdded.push(note);
            } else {
              const note = `[earlier reasoning dropped on model switch to ${options.targetModel}]`;
              assistantNotes.push(note);
              notesAdded.push(note);
            }
          }
        } else if (block.type === "tool_call") {
          const callBlock = block as ToolCallBlock;
          const mappedName = mappedNames[callBlock.name] ?? callBlock.name;

          if (!supportsTools) {
            // Target model lacks tools: render as text transcript
            newContent.push({
              type: "text",
              text: `[tool call: ${mappedName}(${JSON.stringify(callBlock.args)})]`,
            });
          } else {
            newContent.push({
              ...callBlock,
              name: mappedName,
            });

            // If this call has no matching result anywhere in history, record it for synthetic pair
            if (!callIdsWithResults.has(callBlock.id)) {
              missingResultCalls.push({
                ...callBlock,
                name: mappedName,
              });
            }
          }
        } else {
          newContent.push(block);
        }
      }

      // If notes were added from dropped reasoning, insert them into message content
      if (assistantNotes.length > 0) {
        const notesText = assistantNotes.join("\n");
        // Prepend to first text block or add as a text block
        // Replace the block with a copy: newContent holds the session's own block
        // objects, and mutating one would rewrite the stored history.
        const firstTextIdx = newContent.findIndex((b) => b.type === "text");
        const firstText = firstTextIdx >= 0 ? newContent[firstTextIdx] : undefined;
        if (firstText && firstText.type === "text") {
          newContent[firstTextIdx] = { ...firstText, text: `${notesText}\n\n${firstText.text}` };
        } else {
          newContent.unshift({
            type: "text",
            text: notesText,
          });
        }
      }

      // If message had only dropped reasoning and no remaining content, ensure at least 1 text block
      if (newContent.length === 0) {
        newContent.push({
          type: "text",
          text: "[earlier response completed]",
        });
      }

      convertedMessages.push({
        ...msg,
        content: newContent,
      });

      // Synthesize missing tool_results immediately to maintain tool pair integrity
      if (supportsTools && missingResultCalls.length > 0) {
        const syntheticResults: ToolResultBlock[] = missingResultCalls.map((c) => ({
          type: "tool_result",
          toolCallId: c.id,
          name: c.name,
          content: "Tool execution was interrupted or missing before model switch",
          ok: false,
          error: "TOOL_INTERRUPTED",
        }));

        convertedMessages.push({
          role: "tool",
          content: syntheticResults,
          ts: new Date().toISOString(),
        });
      }
    } else if (msg.role === "tool") {
      const newContent: ContentBlock[] = [];

      for (const block of msg.content) {
        if (block.type === "tool_result") {
          const resultBlock = block as ToolResultBlock;

          // If orphan tool_result (no preceding tool_call), drop it to avoid 400
          if (!allCallIds.has(resultBlock.toolCallId)) {
            droppedBlocks++;
            continue;
          }

          const mappedName = mappedNames[resultBlock.name] ?? resultBlock.name;

          if (!supportsTools) {
            const contentStr =
              typeof resultBlock.content === "string"
                ? resultBlock.content
                : JSON.stringify(resultBlock.content);
            newContent.push({
              type: "text",
              text: `[tool result: ${mappedName} -> ${contentStr.slice(0, 500)}]`,
            });
          } else {
            newContent.push({
              ...resultBlock,
              name: mappedName,
            });
          }
        } else {
          newContent.push(block);
        }
      }

      if (newContent.length > 0) {
        convertedMessages.push({
          ...msg,
          // If model lacks tools, change tool message role to user or text
          role: supportsTools ? "tool" : "user",
          content: newContent,
        });
      }
    } else {
      // User or system messages
      convertedMessages.push(msg);
    }
  }

  return {
    // Mistral only accepts 9-character alphanumeric tool-call ids.
    messages:
      options.targetProvider === "mistral"
        ? remapToolCallIdsAlnum9(convertedMessages)
        : convertedMessages,
    droppedBlocks,
    droppedReasoningCount,
    mappedNames,
    notesAdded,
  };
}

const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/** Deterministic 9-character [a-zA-Z0-9] id for a tool-call id. */
export function alnum9Id(id: string): string {
  if (/^[a-zA-Z0-9]{9}$/.test(id)) return id;
  // FNV-1a over the id, then two more rounds for 9 base-62 digits.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < id.length; i++) {
    const c = id.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  let out = "";
  let a = h1;
  let b = h2;
  for (let i = 0; i < 9; i++) {
    const v = (a ^ (b >>> (i % 7))) >>> 0;
    out += ALNUM[v % 62];
    a = Math.imul(a ^ (a >>> 13), 0x5bd1e995) >>> 0;
    b = Math.imul(b ^ (b >>> 15), 0x01000193) >>> 0;
  }
  return out;
}

/**
 * Rewrites tool-call ids (and the matching tool-result ids) to exactly 9
 * alphanumeric characters. Mistral rejects other ids ("must be a-z, A-Z, 0-9
 * and 9 characters long"; mistral-finetune README: ids are "randomly
 * generated strings of exactly 9 chars"). Valid ids are kept; the mapping is
 * deterministic so pairs stay matched. The input messages are not mutated.
 */
export function remapToolCallIdsAlnum9(messages: CanonicalMessage[]): CanonicalMessage[] {
  const used = new Map<string, string>();
  const taken = new Set<string>();
  const map = (id: string): string => {
    const existing = used.get(id);
    if (existing) return existing;
    let next = alnum9Id(id);
    let salt = 0;
    while (taken.has(next)) next = alnum9Id(`${id}#${++salt}`);
    used.set(id, next);
    taken.add(next);
    return next;
  };
  return messages.map((msg) => {
    let changed = false;
    const content = msg.content.map((b) => {
      if (b.type === "tool_call") {
        const id = map(b.id);
        if (id === b.id) return b;
        changed = true;
        return { ...b, id };
      }
      if (b.type === "tool_result") {
        const toolCallId = map(b.toolCallId);
        if (toolCallId === b.toolCallId) return b;
        changed = true;
        return { ...b, toolCallId };
      }
      return b;
    });
    return changed ? { ...msg, content } : msg;
  });
}
