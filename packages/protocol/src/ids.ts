import { z } from "zod";

const ENCODING = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ENCODING_LEN = ENCODING.length;
const ULID_REGEX = /^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{26}$/i;

/**
 * Generates a standard Crockford Base32 ULID (26 chars).
 * 48 bits timestamp (10 chars) + 80 bits randomness (16 chars).
 */
export function generateUlid(seedTime?: number): string {
  const now = typeof seedTime === "number" ? Math.floor(seedTime) : Date.now();
  let timeStr = "";
  let tempTime = now;

  for (let i = 9; i >= 0; i--) {
    const mod = tempTime % ENCODING_LEN;
    timeStr = ENCODING.charAt(mod) + timeStr;
    tempTime = Math.floor(tempTime / ENCODING_LEN);
  }

  let randStr = "";
  for (let i = 0; i < 16; i++) {
    const rand = Math.floor(Math.random() * ENCODING_LEN);
    randStr += ENCODING.charAt(rand);
  }

  return timeStr + randStr;
}

export function isValidUlid(str: string): boolean {
  return typeof str === "string" && str.length === 26 && ULID_REGEX.test(str);
}

export function generateId(prefix: string, seedTime?: number): string {
  return `${prefix}_${generateUlid(seedTime)}`;
}

export function generateEventId(seedTime?: number): string {
  return generateId("evt", seedTime);
}

export function generateSessionId(seedTime?: number): string {
  return generateId("ses", seedTime);
}

export function generateAgentId(seedTime?: number): string {
  return generateId("agt", seedTime);
}

export function generateArtifactId(seedTime?: number): string {
  return generateId("art", seedTime);
}

export function generateTurnId(seedTime?: number): string {
  return generateId("turn", seedTime);
}

export function generateCheckpointId(seedTime?: number): string {
  return generateId("cp", seedTime);
}

export function generateCompactionId(seedTime?: number): string {
  return generateId("cmp", seedTime);
}

// Zod schemas for IDs
export const ulidSchema = z.string().length(26).regex(ULID_REGEX, "Invalid ULID");

export const eventIdSchema = z
  .string()
  .regex(
    /^evt_[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{26}$/i,
    "Invalid event ID format (must be evt_<ulid>)",
  );

export const sessionIdSchema = z
  .string()
  .regex(
    /^ses_[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{26}$/i,
    "Invalid session ID format (must be ses_<ulid>)",
  );

export const agentIdSchema = z.union([
  z.literal("main"),
  z
    .string()
    .regex(
      /^agt_[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{26}$/i,
      "Invalid subagent ID format (must be agt_<ulid>)",
    ),
]);

export const artifactIdSchema = z
  .string()
  .regex(
    /^art_[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{26}$/i,
    "Invalid artifact ID format (must be art_<ulid>)",
  );

export const turnIdSchema = z
  .string()
  .regex(
    /^turn_[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{26}$/i,
    "Invalid turn ID format (must be turn_<ulid>)",
  );

export const checkpointIdSchema = z
  .string()
  .regex(
    /^cp_[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{26}$/i,
    "Invalid checkpoint ID format (must be cp_<ulid>)",
  );

export const compactionIdSchema = z
  .string()
  .regex(
    /^cmp_[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{26}$/i,
    "Invalid compaction ID format (must be cmp_<ulid>)",
  );

export const toolCallIdSchema = z.string().min(1, "Tool call ID cannot be empty");

export type EventId = z.infer<typeof eventIdSchema>;
export type SessionId = z.infer<typeof sessionIdSchema>;
export type AgentId = z.infer<typeof agentIdSchema>;
export type ArtifactId = z.infer<typeof artifactIdSchema>;
export type TurnId = z.infer<typeof turnIdSchema>;
export type CheckpointId = z.infer<typeof checkpointIdSchema>;
export type CompactionId = z.infer<typeof compactionIdSchema>;
export type ToolCallId = z.infer<typeof toolCallIdSchema>;
