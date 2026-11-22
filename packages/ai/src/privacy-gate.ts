import { createHash } from "node:crypto";
import { createRylowError, ErrorCode, generateEventId, type RylowError } from "@rylow/protocol";
import type { ProviderDef } from "./providers/ollama.js";

export const GEMINI_FREE_TIER_DATA_POLICY_NOTE =
  "Free-tier prompts and responses are used to improve Google products and may be human-reviewed. See https://ai.google.dev/gemini-api/terms";

/**
 * Computes deterministic prefix hash of a policy note to detect changes.
 */
export function computeNoteHash(note: string): string {
  return createHash("sha256").update(note.trim()).digest("hex").slice(0, 16);
}

export interface DataPolicyGateCheckParams {
  provider: ProviderDef;
  projectId: string;
  tier?: "free" | "paid" | undefined;
  userSettings?: Record<string, unknown> | undefined;
  acceptFreeTierTerms?: boolean | undefined;
}

export interface DataPolicyGateResult {
  allowed: boolean;
  requiresAcknowledgement?: boolean | undefined;
  note?: string | undefined;
  noteHash?: string | undefined;
  settingsKey?: string | undefined;
  error?: RylowError | undefined;
}

/**
 * Checks whether the user has acknowledged the provider's free-tier data policy.
 * Normative reference: docs/blueprint/providers/AUTH_AND_CREDENTIALS.md §6 & PROVIDER_ADAPTERS.md §4.4.
 *
 * Persisted in settings under `privacy.acknowledged.<provider>.<projectId>`.
 * Re-prompts if the provider's note hash changes.
 */
export function checkDataPolicyConsent(params: DataPolicyGateCheckParams): DataPolicyGateResult {
  const { provider, projectId, userSettings, acceptFreeTierTerms } = params;

  // 1. If explicit CLI acceptance flag was passed (--accept-free-tier-terms), allow immediately
  if (acceptFreeTierTerms) {
    return { allowed: true };
  }

  // 2. Check if the provider or active configuration is on a paid tier
  const activeTier = params.tier ?? provider.tier;
  if (activeTier === "paid") {
    return { allowed: true };
  }

  // 3. If no data policy note is required by this provider, allow immediately
  const note = provider.dataPolicyNote;
  if (!note) {
    return { allowed: true };
  }

  const expectedHash = computeNoteHash(note);
  const settingsKey = `privacy.acknowledged.${provider.id}.${projectId}`;
  const fallbackKey = `privacy.acknowledged.${provider.id}`;

  const recorded = userSettings?.[settingsKey] ?? userSettings?.[fallbackKey];

  if (recorded) {
    // If recorded as structured object { at, noteHash }
    if (typeof recorded === "object" && recorded !== null && "noteHash" in recorded) {
      const recordedHash = (recorded as { noteHash: string }).noteHash;
      if (recordedHash === expectedHash) {
        return { allowed: true };
      }
    } else if (typeof recorded === "string") {
      // Recorded as ISO date timestamp
      return { allowed: true };
    }
  }

  // Blocked until acknowledged
  const error = createRylowError({
    code: ErrorCode.PROVIDER_POLICY_UNACKNOWLEDGED,
    class: "privacy",
    userMessage: `Provider '${provider.name}' free tier requires data-use policy acknowledgement before first use in project '${projectId}'. Notice: "${note}". To acknowledge, set '${settingsKey}' or pass '--accept-free-tier-terms'.`,
    retryable: false,
    eventId: generateEventId(),
  });

  return {
    allowed: false,
    requiresAcknowledgement: true,
    note,
    noteHash: expectedHash,
    settingsKey,
    error,
  };
}

/**
 * Records user acknowledgement of a provider's data policy note in settings.
 */
export function recordDataPolicyConsent(
  userSettings: Record<string, unknown>,
  providerId: string,
  projectId: string,
  note?: string,
): Record<string, unknown> {
  const settingsKey = `privacy.acknowledged.${providerId}.${projectId}`;
  return {
    ...userSettings,
    [settingsKey]: {
      at: new Date().toISOString(),
      ...(note ? { noteHash: computeNoteHash(note) } : {}),
    },
  };
}
