import type { CredentialManager } from "@rylow/ai";
import type { McpOAuthStorage, McpOAuthTokens } from "@rylow/integrations";

const SERVICE = "rylow";

/**
 * Keeps MCP OAuth tokens in the OS keychain when there is one, otherwise in the
 * credentials file (mode 0600), the same places provider keys live.
 */
export class CredentialMcpOAuthStorage implements McpOAuthStorage {
  constructor(private readonly credentials: CredentialManager) {}

  private account(issuer: string, serverUrl: string): string {
    return `mcp:${issuer.replace(/\/$/, "")}:${serverUrl.replace(/\/$/, "")}`;
  }

  async getTokens(issuer: string, serverUrl: string): Promise<McpOAuthTokens | null> {
    const account = this.account(issuer, serverUrl);
    let raw: string | null = null;
    try {
      const ring = this.credentials.getKeyring();
      if (await ring.isAvailable()) raw = await ring.getPassword(SERVICE, account);
    } catch {
      // fall back to the file
    }
    if (!raw)
      raw =
        (
          await this.credentials
            .getFileStore()
            .getEntry(account)
            .catch(() => null)
        )?.value ?? null;
    if (!raw) return null;
    try {
      return JSON.parse(raw) as McpOAuthTokens;
    } catch {
      return null;
    }
  }

  async setTokens(issuer: string, serverUrl: string, tokens: McpOAuthTokens): Promise<void> {
    const account = this.account(issuer, serverUrl);
    const value = JSON.stringify(tokens);
    try {
      const ring = this.credentials.getKeyring();
      if (await ring.isAvailable()) {
        await ring.setPassword(SERVICE, account, value);
        return;
      }
    } catch {
      // fall back to the file
    }
    await this.credentials.getFileStore().setEntry(account, {
      type: "oauth_token",
      value,
      createdAt: new Date().toISOString(),
    });
  }

  async deleteTokens(issuer: string, serverUrl: string): Promise<void> {
    const account = this.account(issuer, serverUrl);
    await this.credentials
      .getKeyring()
      .deletePassword(SERVICE, account)
      .catch(() => false);
    await this.credentials
      .getFileStore()
      .deleteEntry(account)
      .catch(() => false);
  }
}
