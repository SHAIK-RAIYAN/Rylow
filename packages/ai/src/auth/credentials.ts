import * as path from "node:path";
import { CredentialsFileStore } from "./file-store.js";
import { DefaultKeyringAdapter, type KeyringAdapter } from "./keyring.js";
import type {
  ProviderAuthStatus,
  ResolveCredentialOptions,
  ResolvedCredential,
  StoreCredentialOptions,
} from "./types.js";

/**
 * Known environment variable mappings per CANONICAL_SPEC §12
 */
export const PROVIDER_ENV_VARS: Record<string, string[]> = {
  openai: ["OPENAI_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  xai: ["XAI_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  qwen: ["DASHSCOPE_API_KEY"],
  moonshot: ["MOONSHOT_API_KEY", "KIMI_API_KEY"],
  zai: ["ZAI_API_KEY"],
  cohere: ["COHERE_API_KEY"],
  groq: ["GROQ_API_KEY"],
  together: ["TOGETHER_API_KEY"],
  fireworks: ["FIREWORKS_API_KEY"],
  cerebras: ["CEREBRAS_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  ollama: ["OLLAMA_API_KEY"],
  github: ["GITHUB_TOKEN"],
  vercel: ["VERCEL_TOKEN"],
};

type CredentialListener = (providerId: string, value: string) => void;
const credentialListeners = new Set<CredentialListener>();

/**
 * Registers a callback run whenever any CredentialManager resolves a key
 * (flag, env, keychain or file). The CLI uses it to register every resolved
 * key with the secret redactor, so keys loaded from the store are redacted
 * too, not only env keys. Returns an unsubscribe function.
 */
export function onCredentialResolved(listener: CredentialListener): () => void {
  credentialListeners.add(listener);
  return () => credentialListeners.delete(listener);
}

function notifyResolved(
  providerId: string,
  cred: ResolvedCredential | null,
): ResolvedCredential | null {
  if (cred?.value) {
    for (const l of credentialListeners) {
      try {
        l(providerId, cred.value);
      } catch {
        // A listener failure must not break credential resolution.
      }
    }
  }
  return cred;
}

/**
 * Computes a masked fingerprint showing only the last 4 characters, never leaking full keys.
 */
export function formatFingerprint(key: string): string {
  if (!key) return "";
  const trimmed = key.trim();
  if (trimmed.length <= 4) {
    return "...****";
  }
  return `...${trimmed.slice(-4)}`;
}

export interface CredentialManagerOptions {
  rylowHome?: string | undefined;
  credentialsPath?: string | undefined;
  keyring?: KeyringAdapter | undefined;
  onWarning?: ((msg: string) => void) | undefined;
}

/**
 * Manages credentials conforming to CANONICAL_SPEC §12 & AUTH_AND_CREDENTIALS.
 * Resolution Order:
 * 1. CLI flag (--api-key)
 * 2. Environment variable
 * 3. OS Keychain (@napi-rs/keyring)
 * 4. Fallback file (~/.rylow/credentials.json)
 */
export class CredentialManager {
  private readonly keyring: KeyringAdapter;
  private readonly fileStore: CredentialsFileStore;
  private readonly onWarning?: ((msg: string) => void) | undefined;

  constructor(options?: CredentialManagerOptions) {
    this.onWarning = options?.onWarning;
    this.keyring = options?.keyring ?? new DefaultKeyringAdapter({ onWarning: this.onWarning });
    const credentialsPath =
      options?.credentialsPath ??
      (options?.rylowHome ? path.join(options.rylowHome, "credentials.json") : undefined);
    this.fileStore = new CredentialsFileStore(credentialsPath, {
      onWarning: this.onWarning,
    });
  }

  getKeyring(): KeyringAdapter {
    return this.keyring;
  }

  getFileStore(): CredentialsFileStore {
    return this.fileStore;
  }

  /**
   * Builds canonical account identifier: "provider:<id>:<profile>"
   */
  accountFor(providerId: string, profile = "default"): string {
    // "gemini" is an alias of "google": both must share one stored key.
    const id = providerId.toLowerCase() === "gemini" ? "google" : providerId.toLowerCase();
    return `provider:${id}:${profile}`;
  }

  /**
   * Resolves credential following strict precedence:
   * Flag -> Environment Variable -> OS Keychain -> Fallback File
   */
  async resolve(
    providerId: string,
    options?: ResolveCredentialOptions,
  ): Promise<ResolvedCredential | null> {
    return notifyResolved(providerId, await this.resolveInner(providerId, options));
  }

  private async resolveInner(
    providerId: string,
    options?: ResolveCredentialOptions,
  ): Promise<ResolvedCredential | null> {
    const profile = options?.profile ?? "default";
    const normProvider = providerId.toLowerCase();

    // 1. CLI flag (highest priority, never persisted or logged)
    if (options?.flagKey) {
      return {
        source: "flag",
        sourceDetail: "flag:--api-key",
        value: options.flagKey,
        fingerprint: formatFingerprint(options.flagKey),
        profile,
        type: "api_key",
      };
    }

    // 2. Environment variable
    const envCandidate = this.resolveFromEnv(normProvider, options?.envKey);
    if (envCandidate) {
      return {
        source: "env",
        sourceDetail: `env:${envCandidate.varName}`,
        value: envCandidate.value,
        fingerprint: formatFingerprint(envCandidate.value),
        profile,
        type: "api_key",
      };
    }

    // 3. OS Keychain
    const account = this.accountFor(normProvider, profile);
    try {
      if (await this.keyring.isAvailable()) {
        const pass = await this.keyring.getPassword("rylow", account);
        if (pass) {
          return {
            source: "keychain",
            sourceDetail: "keychain",
            value: pass,
            fingerprint: formatFingerprint(pass),
            profile,
            type: "api_key",
          };
        }
      }
    } catch {
      // Keyring error: continue to file fallback
    }

    // 4. Fallback File (~/.rylow/credentials.json)
    try {
      const entry = await this.fileStore.getEntry(account);
      if (entry) {
        return {
          source: "file",
          sourceDetail: "file",
          value: entry.value,
          fingerprint: formatFingerprint(entry.value),
          profile,
          type: entry.type,
          expiresAt: entry.expiresAt,
        };
      }
    } catch (err: unknown) {
      // If insecure file, surface warning
      this.onWarning?.((err as Error).message);
    }

    return null;
  }

  /**
   * Fast synchronous resolution for flag and environment variables.
   */
  resolveSync(providerId: string, options?: ResolveCredentialOptions): ResolvedCredential | null {
    return notifyResolved(providerId, this.resolveSyncInner(providerId, options));
  }

  private resolveSyncInner(
    providerId: string,
    options?: ResolveCredentialOptions,
  ): ResolvedCredential | null {
    const profile = options?.profile ?? "default";
    const normProvider = providerId.toLowerCase();

    if (options?.flagKey) {
      return {
        source: "flag",
        sourceDetail: "flag:--api-key",
        value: options.flagKey,
        fingerprint: formatFingerprint(options.flagKey),
        profile,
        type: "api_key",
      };
    }

    const envCandidate = this.resolveFromEnv(normProvider, options?.envKey);
    if (envCandidate) {
      return {
        source: "env",
        sourceDetail: `env:${envCandidate.varName}`,
        value: envCandidate.value,
        fingerprint: formatFingerprint(envCandidate.value),
        profile,
        type: "api_key",
      };
    }

    return null;
  }

  private resolveFromEnv(
    providerId: string,
    customEnvKey?: string,
  ): { varName: string; value: string } | null {
    if (customEnvKey) {
      const customVal = process.env[customEnvKey];
      if (customVal && customVal.trim().length > 0) {
        return { varName: customEnvKey, value: customVal.trim() };
      }
    }

    const candidates = PROVIDER_ENV_VARS[providerId] ?? [];
    for (const varName of candidates) {
      const val = process.env[varName];
      if (val && val.trim().length > 0) {
        return { varName, value: val.trim() };
      }
    }

    return null;
  }

  /**
   * Checks if an environment variable is currently providing a credential for the provider.
   */
  hasEnvCredential(providerId: string): string | null {
    const candidate = this.resolveFromEnv(providerId.toLowerCase());
    return candidate ? candidate.varName : null;
  }

  /**
   * Stores credential into OS Keychain or fallback file.
   */
  async store(
    providerId: string,
    apiKey: string,
    options?: StoreCredentialOptions,
  ): Promise<{ source: "keychain" | "file"; fingerprint: string }> {
    const trimmed = apiKey.trim();
    if (!trimmed) {
      throw new Error("Credential value cannot be empty");
    }

    const profile = options?.profile ?? "default";
    const account = this.accountFor(providerId, profile);

    // Try OS keychain first unless preferFile is set
    if (!options?.preferFile) {
      try {
        if (await this.keyring.isAvailable()) {
          await this.keyring.setPassword("rylow", account, trimmed);
          // A stale file copy would come back whenever the keychain is unavailable.
          await this.fileStore.deleteEntry(account).catch(() => false);
          return {
            source: "keychain",
            fingerprint: formatFingerprint(trimmed),
          };
        }
      } catch (err: unknown) {
        this.onWarning?.(
          `Keychain storage failed: ${(err as Error).message}. Storing in credentials file.`,
        );
      }
    }

    // Fallback file storage
    await this.fileStore.setEntry(account, {
      type: "api_key",
      value: trimmed,
      createdAt: new Date().toISOString(),
      profile,
    });
    // The keychain is checked before the file: an older key there would keep winning.
    try {
      await this.keyring.deletePassword("rylow", account);
    } catch {
      // Keychain unavailable or locked: nothing stale to remove.
    }

    return {
      source: "file",
      fingerprint: formatFingerprint(trimmed),
    };
  }

  /**
   * Removes credential from keychain and fallback file.
   */
  async delete(
    providerId: string,
    profile = "default",
  ): Promise<{ deletedFromKeychain: boolean; deletedFromFile: boolean }> {
    const account = this.accountFor(providerId, profile);
    let deletedFromKeychain = false;

    try {
      deletedFromKeychain = await this.keyring.deletePassword("rylow", account);
    } catch {
      // Keyring error ignored
    }

    const deletedFromFile = await this.fileStore.deleteEntry(account);

    return {
      deletedFromKeychain,
      deletedFromFile,
    };
  }

  /**
   * Deletes every stored credential: all Rylow keychain entries and the
   * fallback file. Environment variables are never touched.
   */
  async deleteAll(): Promise<{ count: number; keychain: number; file: number }> {
    const file = await this.fileStore.read();
    const fileAccounts = Object.keys(file.entries);
    await this.fileStore.clear();

    let keychain = 0;
    try {
      if (await this.keyring.isAvailable()) {
        // Accounts the keychain lists for "rylow", plus every known provider's
        // default account and the file's accounts (keychains that cannot list).
        const accounts = new Set<string>([
          ...((await this.keyring.listAccounts?.("rylow")) ?? []),
          ...Object.keys(PROVIDER_ENV_VARS).map((p) => this.accountFor(p)),
          ...fileAccounts,
        ]);
        for (const account of accounts) {
          if (await this.keyring.deletePassword("rylow", account)) keychain++;
        }
      }
    } catch (err) {
      this.onWarning?.(`Could not clear keychain entries: ${(err as Error).message}`);
    }
    return { count: fileAccounts.length + keychain, keychain, file: fileAccounts.length };
  }

  /** Whether the OS keychain is usable; when not, credentials go to the file. */
  async keychainStatus(): Promise<{ available: boolean; reason?: string | undefined }> {
    const available = await this.keyring.isAvailable().catch(() => false);
    const reason = (this.keyring as { unavailableReason?: string }).unavailableReason;
    return available ? { available } : { available, reason };
  }

  /**
   * Retrieves auth status overview across providers.
   */
  async getStatus(providerIds?: string[]): Promise<ProviderAuthStatus[]> {
    const targets =
      providerIds && providerIds.length > 0 ? providerIds : Object.keys(PROVIDER_ENV_VARS);

    const results: ProviderAuthStatus[] = [];

    for (const pid of targets) {
      const resolved = await this.resolve(pid);
      if (resolved) {
        results.push({
          providerId: pid,
          hasCredential: true,
          source: resolved.source,
          sourceDetail: resolved.sourceDetail,
          fingerprint: resolved.fingerprint,
          profile: resolved.profile,
          expiresAt: resolved.expiresAt,
        });
      } else {
        results.push({
          providerId: pid,
          hasCredential: false,
          source: "none",
          profile: "default",
        });
      }
    }

    return results;
  }
}

export const defaultCredentialManager = new CredentialManager();
