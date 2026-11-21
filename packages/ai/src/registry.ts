import type { ProviderDef } from "./providers/index.js";
import { ollamaProvider, openaiProvider, openrouterProvider } from "./providers/index.js";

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

  constructor() {
    this.register(ollamaProvider);
    this.register(openaiProvider);
    this.register(openrouterProvider);
  }

  register(provider: ProviderDef): void {
    this.providers.set(provider.id, provider);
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
   * Resolve effective API key from explicit config or environment variables.
   */
  resolveApiKey(providerId: string, explicitKey?: string): string | undefined {
    if (explicitKey) return explicitKey;

    const def = this.get(providerId);
    if (!def?.apiKeyEnv) return undefined;

    return process.env[def.apiKeyEnv];
  }

  /**
   * Resolve provider configuration and build request headers.
   */
  resolveProvider(providerId: string, explicitKey?: string): ResolvedProvider | undefined {
    const def = this.get(providerId);
    if (!def) return undefined;

    const apiKey = this.resolveApiKey(providerId, explicitKey);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": `rylow/0.0.0 (${process.platform}; node/${process.version})`,
    };

    if (apiKey) {
      if (def.authType === "bearer") {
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
