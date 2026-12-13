import { GEMINI_FREE_TIER_DATA_POLICY_NOTE } from "../privacy-gate.js";
import type { ProviderDef } from "./ollama.js";

/**
 * Google GenAI provider definition (Gemini; ids in the seed catalog).
 * Normative reference: docs/blueprint/providers/PROVIDER_ADAPTERS.md §4.4 & PROVIDER_MATRIX.md.
 * Auth is strictly API key via x-goog-api-key header.
 */
export const googleProvider: ProviderDef = {
  id: "google",
  name: "Google (Gemini)",
  family: "google-genai",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  authType: "header",
  authHeader: "x-goog-api-key",
  apiKeyEnv: "GEMINI_API_KEY",
  defaultModel: "gemini-3.8-flash",
  tier: "free",
  dataPolicyNote: GEMINI_FREE_TIER_DATA_POLICY_NOTE,
  docUrl: "https://ai.google.dev/gemini-api/terms",
  quirks: {
    streamUsage: true,
  },
};
