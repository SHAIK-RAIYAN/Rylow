import { type CredentialManager, defaultCredentialManager } from "@rylow/ai";

/**
 * The Deepgram key is its own credential, never the key of an LLM provider. It lives in the same
 * store as provider keys (OS keychain, else the 0600 credentials file) under a voice-specific
 * id. The value is only ever handed to the voice session; it is never logged or shown.
 */
export const DEEPGRAM_CREDENTIAL_ID = "voice-deepgram";
const DEEPGRAM_ENV = "DEEPGRAM_API_KEY";

export type VoiceKeyState = "connected" | "env" | "not set";

export function voiceCredentialProvider(
  mgr: CredentialManager = defaultCredentialManager,
): (engine: string) => Promise<string | undefined> {
  return async (engine) => {
    if (engine !== "deepgram") return undefined;
    const r = await mgr.resolve(DEEPGRAM_CREDENTIAL_ID, { envKey: DEEPGRAM_ENV });
    return r?.value;
  };
}

export async function deepgramKeyState(
  mgr: CredentialManager = defaultCredentialManager,
): Promise<VoiceKeyState> {
  try {
    const r = await mgr.resolve(DEEPGRAM_CREDENTIAL_ID, { envKey: DEEPGRAM_ENV });
    if (!r) return "not set";
    return r.source === "env" ? "env" : "connected";
  } catch {
    return "not set";
  }
}

export async function saveDeepgramKey(
  key: string,
  mgr: CredentialManager = defaultCredentialManager,
): Promise<void> {
  await mgr.store(DEEPGRAM_CREDENTIAL_ID, key);
}

export async function removeDeepgramKey(
  mgr: CredentialManager = defaultCredentialManager,
): Promise<void> {
  await mgr.delete(DEEPGRAM_CREDENTIAL_ID);
}
