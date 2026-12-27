import { rylowUserAgent } from "@rylow/protocol";
import {
  type CredentialManager,
  defaultCredentialManager,
  PROVIDER_ENV_VARS,
} from "./auth/credentials.js";
import type { ProviderDef } from "./providers/index.js";
import {
  anthropicProvider,
  cerebrasProvider,
  deepseekProvider,
  fireworksProvider,
  googleProvider,
  groqProvider,
  janProvider,
  llamacppProvider,
  lmstudioProvider,
  mistralProvider,
  moonshotProvider,
  ollamaProvider,
  openaiProvider,
  openrouterProvider,
  qwenProvider,
  resolveOllamaBaseUrl,
  togetherProvider,
  vllmProvider,
  xaiProvider,
  zaiProvider,
} from "./providers/index.js";

export interface ResolvedProvider {
  def: ProviderDef;
  apiKey?: string | undefined;
  headers: Record<string, string>;
}

/**
 * Provider Registry managing AI LLM provider definitions, endpoints, and credentials.
 * Normative reference: docs/blueprint/providers/PROVIDER_ADAPTERS.md §2 & §4
 */
export class ProviderRegistry {
  private readonly providers = new Map<string, ProviderDef>();
  private readonly credentialManager: CredentialManager;

  constructor(options?: { credentialManager?: CredentialManager }) {
    this.credentialManager = options?.credentialManager ?? defaultCredentialManager;
    this.register({ ...ollamaProvider, baseUrl: resolveOllamaBaseUrl(process.env) });
    this.register(openaiProvider);
    this.register(anthropicProvider);
    this.register(googleProvider);
    this.register({
      ...googleProvider,
      id: "gemini",
      name: "Google Gemini",
    });
    this.register(deepseekProvider);
    this.register(xaiProvider);
    this.register(mistralProvider);
    this.register(qwenProvider);
    this.register(moonshotProvider);
    this.register(zaiProvider);
    this.register(groqProvider);
    this.register(togetherProvider);
    this.register(fireworksProvider);
    this.register(cerebrasProvider);
    this.register(llamacppProvider);
    this.register(vllmProvider);
    this.register(janProvider);
    this.register(lmstudioProvider);
    this.register(openrouterProvider);
  }

  getCredentialManager(): CredentialManager {
    return this.credentialManager;
  }

  register(provider: ProviderDef): void {
    this.providers.set(provider.id, provider);
  }

  unregister(id: string): boolean {
    return this.providers.delete(id);
  }

  get(id: string): ProviderDef | undefined {
    return this.providers.get(id);
  }

  list(): ProviderDef[] {
    return Array.from(this.providers.values());
  }

  has(id: string): boolean {
    return this.providers.has(id);
  }

  /**
   * Resolve effective API key from explicit config or environment variables (synchronous).
   */
  resolveApiKey(providerId: string, explicitKey?: string, profile = "default"): string | undefined {
    const cred = this.credentialManager.resolveSync(providerId, {
      flagKey: explicitKey,
      profile,
    });
    if (cred) return cred.value;

    const def = this.get(providerId);
    if (!def?.apiKeyEnv) return undefined;

    return process.env[def.apiKeyEnv];
  }

  /**
   * Resolve effective API key following full resolution order:
   * flag -> env -> keychain -> file store.
   */
  async resolveApiKeyAsync(
    providerId: string,
    explicitKey?: string,
    profile = "default",
  ): Promise<string | undefined> {
    const cred = await this.credentialManager.resolve(providerId, {
      flagKey: explicitKey,
      profile,
    });
    if (cred) return cred.value;

    const def = this.get(providerId);
    if (!def?.apiKeyEnv) return undefined;

    return process.env[def.apiKeyEnv];
  }

  /**
   * Resolve provider configuration and build request headers (synchronous).
   */
  resolveProvider(providerId: string, explicitKey?: string): ResolvedProvider | undefined {
    const def = this.get(providerId);
    if (!def) return undefined;

    const apiKey = this.resolveApiKey(providerId, explicitKey);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": rylowUserAgent(),
      ...def.headers,
    };

    if (apiKey) {
      // Local servers (authType "none") send a configured key as Bearer:
      // VLLM_API_KEY for vLLM, OLLAMA_API_KEY for Ollama Cloud.
      if (def.authType === "bearer" || def.authType === "none") {
        headers.Authorization = `Bearer ${apiKey}`;
      } else if (def.authType === "header" && def.authHeader) {
        headers[def.authHeader] = apiKey;
      }
    }

    return {
      def,
      apiKey,
      headers,
    };
  }

  /**
   * Asynchronously resolve provider configuration and build request headers.
   */
  async resolveProviderAsync(
    providerId: string,
    explicitKey?: string,
    profile = "default",
  ): Promise<ResolvedProvider | undefined> {
    const def = this.get(providerId);
    if (!def) return undefined;

    const apiKey = await this.resolveApiKeyAsync(providerId, explicitKey, profile);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": rylowUserAgent(),
      ...def.headers,
    };

    if (apiKey) {
      // Local servers (authType "none") send a configured key as Bearer:
      // VLLM_API_KEY for vLLM, OLLAMA_API_KEY for Ollama Cloud.
      if (def.authType === "bearer" || def.authType === "none") {
        headers.Authorization = `Bearer ${apiKey}`;
      } else if (def.authType === "header" && def.authHeader) {
        headers[def.authHeader] = apiKey;
      }
    }

    return {
      def,
      apiKey,
      headers,
    };
  }
}

export const defaultRegistry = new ProviderRegistry();

/**
 * The environment variable that holds a provider's key: the documented name
 * (PROVIDER_ENV_VARS, e.g. DASHSCOPE_API_KEY for qwen), else the provider definition's own
 * (custom providers), else "<ID>_API_KEY". Never undefined, so messages can always name it.
 */
export function providerEnvVar(
  providerId: string,
  registry: ProviderRegistry = defaultRegistry,
): string {
  return (
    PROVIDER_ENV_VARS[providerId]?.[0] ??
    registry.get(providerId)?.apiKeyEnv ??
    `${providerId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`
  );
}
