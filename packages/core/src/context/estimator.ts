import type { CanonicalMessage } from "@rylow/protocol";

/**
 * Fast character-class heuristic token estimator (L3 per CONTEXT_ENGINEERING §2).
 * Formulated without heavy external tokenizer dependencies to meet P16 (<= 10 ms per 100k chars).
 *
 * Formula:
 *   tokens ≈ Math.ceil(ascii / 3.6 + nonAscii / 1.6 + jsonPunct / 2.5) * calibration
 */
export function estimateTokens(text: string, calibration = 1.0): number {
  if (!text) return 0;

  let ascii = 0;
  let nonAscii = 0;
  let jsonPunct = 0;
  const len = text.length;

  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code > 127) {
      nonAscii++;
    } else if (
      code === 123 || // {
      code === 125 || // }
      code === 91 || // [
      code === 93 || // ]
      code === 34 || // "
      code === 58 || // :
      code === 44 // ,
    ) {
      jsonPunct++;
    } else {
      ascii++;
    }
  }

  const raw = ascii / 3.6 + nonAscii / 1.6 + jsonPunct / 2.5;
  const clampedCal = Math.min(Math.max(calibration, 0.6), 2.0);
  return Math.max(1, Math.ceil(raw * clampedCal));
}

/**
 * Estimates token count for a canonical message. Each block is estimated from
 * its own text, so CJK text and JSON-heavy tool results keep their weights and
 * no throwaway string as long as the history is built.
 */
export function estimateMessageTokens(message: CanonicalMessage, calibration = 1.0): number {
  let raw = 3; // role tag and boundaries
  const add = (text: string) => {
    if (text) raw += estimateTokens(text, 1);
  };
  if (Array.isArray(message.content)) {
    for (const block of message.content) {
      if (block.type === "text") {
        add(block.text);
      } else if (block.type === "tool_call") {
        add(block.name);
        if (block.args) add(JSON.stringify(block.args));
      } else if (block.type === "tool_result") {
        add(block.name);
        if (typeof block.content === "string") {
          add(block.content);
        } else if (Array.isArray(block.content)) {
          for (const b of block.content) {
            if (b.type === "text") add(b.text);
          }
        }
      } else if (block.type === "reasoning") {
        add(block.text ?? "");
      }
    }
  }
  const clampedCal = Math.min(Math.max(calibration, 0.6), 2.0);
  return Math.max(1, Math.ceil(raw * clampedCal));
}

/**
 * Estimates token count for an array of canonical messages.
 */
export function estimateMessagesTokens(messages: CanonicalMessage[], calibration = 1.0): number {
  let total = 0;
  for (const m of messages) {
    total += estimateMessageTokens(m, calibration);
  }
  return total;
}

/**
 * Updates calibration factor k_model via exponential moving average (EMA)
 * comparing provider L1 actual tokens against L3 estimate (CONTEXT_ENGINEERING §2.1).
 *
 * ratio = actualInputTokens / estimatedInputTokens
 * k_model = clamp(0.6, 2.0, 0.8 * k_model + 0.2 * ratio)
 */
export function updateCalibration(
  currentCalibration: number,
  actualInputTokens: number,
  estimatedInputTokens: number,
): number {
  if (estimatedInputTokens <= 0 || actualInputTokens <= 0) {
    return currentCalibration;
  }
  const ratio = actualInputTokens / estimatedInputTokens;
  const updated = 0.8 * currentCalibration + 0.2 * ratio;
  return Math.min(Math.max(updated, 0.6), 2.0);
}
