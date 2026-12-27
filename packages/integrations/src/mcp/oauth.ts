import * as crypto from "node:crypto";
import * as http from "node:http";
import { URL, URLSearchParams } from "node:url";

export const CIMD_CLIENT_ID = "https://rylow.dev/oauth/client-metadata.json";

export interface McpOAuthTokens {
  accessToken: string;
  refreshToken?: string | undefined;
  expiresAt?: string | undefined;
  tokenType?: string | undefined;
  scope?: string | undefined;
  issuer?: string | undefined;
}

export interface McpOAuthStorage {
  getTokens(issuer: string, serverUrl: string): Promise<McpOAuthTokens | null>;
  setTokens(issuer: string, serverUrl: string, tokens: McpOAuthTokens): Promise<void>;
  deleteTokens(issuer: string, serverUrl: string): Promise<void>;
}

export class InMemoryMcpOAuthStorage implements McpOAuthStorage {
  private _store = new Map<string, McpOAuthTokens>();

  private _key(issuer: string, serverUrl: string): string {
    return `mcp:${issuer.replace(/\/$/, "")}:${serverUrl.replace(/\/$/, "")}`;
  }

  async getTokens(issuer: string, serverUrl: string): Promise<McpOAuthTokens | null> {
    return this._store.get(this._key(issuer, serverUrl)) ?? null;
  }

  async setTokens(issuer: string, serverUrl: string, tokens: McpOAuthTokens): Promise<void> {
    this._store.set(this._key(issuer, serverUrl), { ...tokens, issuer });
  }

  async deleteTokens(issuer: string, serverUrl: string): Promise<void> {
    this._store.delete(this._key(issuer, serverUrl));
  }
}

export interface McpProtectedResourceMetadata {
  resource: string;
  authorizationServers: string[];
  scopesSupported?: string[] | undefined;
}

export interface McpAuthorizationServerMetadata {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint?: string | undefined;
  registrationEndpoint?: string | undefined;
  codeChallengeMethodsSupported: string[];
  scopesSupported?: string[] | undefined;
}

/**
 * Extracts resource_metadata URL from a WWW-Authenticate header.
 * Example: Bearer realm="mcp", resource_metadata="https://api.example.com/.well-known/oauth-protected-resource"
 */
export function extractResourceMetadataUrl(wwwAuthenticate: string): string | undefined {
  const match = wwwAuthenticate.match(/resource_metadata="([^"]+)"/);
  return match?.[1];
}

/**
 * Discovers Protected Resource Metadata per RFC 9728.
 */
export async function discoverProtectedResourceMetadata(
  serverUrl: string,
  options: {
    resourceMetadataUrl?: string | undefined;
    fetchFn?: typeof fetch | undefined;
  } = {},
): Promise<McpProtectedResourceMetadata> {
  const fetchFn = options.fetchFn ?? fetch;
  const canonicalServer = serverUrl.replace(/\/$/, "");

  const candidates: string[] = [];
  if (options.resourceMetadataUrl) {
    candidates.push(options.resourceMetadataUrl);
  }
  candidates.push(`${canonicalServer}/.well-known/oauth-protected-resource`);
  try {
    const origin = new URL(serverUrl).origin;
    const originUrl = `${origin}/.well-known/oauth-protected-resource`;
    if (!candidates.includes(originUrl)) {
      candidates.push(originUrl);
    }
  } catch {
    // Ignore URL parse error
  }

  let doc: {
    resource?: string;
    authorization_servers?: string[];
    authorization_server?: string;
    scopes_supported?: string[];
  } | null = null;

  for (const url of candidates) {
    try {
      const res = await fetchFn(url, {
        headers: { Accept: "application/json" },
      });
      if (res.ok) {
        doc = (await res.json()) as {
          resource?: string;
          authorization_servers?: string[];
          authorization_server?: string;
          scopes_supported?: string[];
        };
        break;
      }
    } catch {
      // Try next candidate
    }
  }

  const prmDoc: {
    resource?: string;
    authorization_servers?: string[];
    authorization_server?: string;
    scopes_supported?: string[];
  } | null = doc;
  if (!prmDoc) {
    throw new Error(
      `RFC 9728 discovery failed: Could not retrieve Protected Resource Metadata for '${serverUrl}'`,
    );
  }

  const asList =
    prmDoc.authorization_servers ??
    (prmDoc.authorization_server ? [prmDoc.authorization_server] : []);
  if (asList.length === 0) {
    throw new Error(
      `Protected Resource Metadata for '${serverUrl}' does not specify any authorization servers`,
    );
  }

  return {
    resource: prmDoc.resource ?? canonicalServer,
    authorizationServers: asList,
    scopesSupported: prmDoc.scopes_supported,
  };
}

/**
 * Discovers Authorization Server Metadata per RFC 8414 and OIDC Discovery.
 * Strictly verifies PKCE S256 support per MCP specification.
 */
export async function discoverAuthorizationServerMetadata(
  asUrl: string,
  options: { fetchFn?: typeof fetch | undefined } = {},
): Promise<McpAuthorizationServerMetadata> {
  const fetchFn = options.fetchFn ?? fetch;
  const base = asUrl.replace(/\/$/, "");

  const candidates = [
    `${base}/.well-known/oauth-authorization-server`,
    `${base}/.well-known/openid-configuration`,
  ];

  let doc: {
    issuer?: string;
    authorization_endpoint?: string;
    token_endpoint?: string;
    revocation_endpoint?: string;
    registration_endpoint?: string;
    code_challenge_methods_supported?: string[];
    scopes_supported?: string[];
  } | null = null;

  for (const url of candidates) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetchFn(url, {
          headers: { Accept: "application/json" },
        });
        if (res.ok) {
          doc = (await res.json()) as {
            issuer?: string;
            authorization_endpoint?: string;
            token_endpoint?: string;
            revocation_endpoint?: string;
            registration_endpoint?: string;
            code_challenge_methods_supported?: string[];
            scopes_supported?: string[];
          };
          break;
        }
      } catch {
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 25));
        }
      }
    }
    if (doc) break;
  }

  const asDoc: {
    issuer?: string;
    authorization_endpoint?: string;
    token_endpoint?: string;
    revocation_endpoint?: string;
    registration_endpoint?: string;
    code_challenge_methods_supported?: string[];
    scopes_supported?: string[];
  } | null = doc;
  if (!asDoc) {
    throw new Error(`Could not retrieve Authorization Server Metadata for '${asUrl}'`);
  }

  if (!asDoc.issuer || !asDoc.authorization_endpoint || !asDoc.token_endpoint) {
    throw new Error(
      `Incomplete Authorization Server Metadata from '${asUrl}': missing required endpoints`,
    );
  }

  // Normative Security Gate per MCP.md §1 & §7:
  // "PKCE S256, and refuse if code_challenge_methods_supported is absent."
  if (
    !Array.isArray(asDoc.code_challenge_methods_supported) ||
    !asDoc.code_challenge_methods_supported.includes("S256")
  ) {
    throw new Error(
      `InsecureAuthorizationServerError: AS at '${asUrl}' does not support PKCE S256 (code_challenge_methods_supported is absent or missing S256). Refusing authorization per MCP security specification.`,
    );
  }

  return {
    issuer: asDoc.issuer,
    authorizationEndpoint: asDoc.authorization_endpoint,
    tokenEndpoint: asDoc.token_endpoint,
    revocationEndpoint: asDoc.revocation_endpoint,
    registrationEndpoint: asDoc.registration_endpoint,
    codeChallengeMethodsSupported: asDoc.code_challenge_methods_supported,
    scopesSupported: asDoc.scopes_supported,
  };
}

export interface PerformOAuthFlowOptions {
  serverUrl: string;
  asMetadata: McpAuthorizationServerMetadata;
  canonicalResource: string;
  clientId?: string | undefined;
  clientSecret?: string | undefined;
  scope?: string | undefined;
  storage: McpOAuthStorage;
  onAuthorizeUrl?: ((url: string) => void) | undefined;
  timeoutMs?: number | undefined;
  fetchFn?: typeof fetch | undefined;
}

/**
 * Executes a full OAuth 2.0 PKCE flow with an ephemeral loopback listener.
 * Validates RFC 9207 iss, passes RFC 8707 resource, and stores tokens by issuer.
 */
export async function performOAuthFlow(options: PerformOAuthFlowOptions): Promise<McpOAuthTokens> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 300000; // 5 min timeout
  const clientId = options.clientId ?? CIMD_CLIENT_ID;

  // 1. Generate PKCE verifier & challenge
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  const state = crypto.randomBytes(16).toString("base64url");

  // 2. Start ephemeral loopback server on 127.0.0.1:<random-port>
  let callbackCode: string | undefined;
  let callbackError: string | undefined;
  let resolveCallback: () => void;
  let rejectCallback: (err: Error) => void;

  const callbackPromise = new Promise<void>((resolve, reject) => {
    resolveCallback = resolve;
    rejectCallback = reject;
  });

  const loopback = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (reqUrl.pathname !== "/callback") {
      res.writeHead(404).end("Not found");
      return;
    }

    const qCode = reqUrl.searchParams.get("code");
    const qState = reqUrl.searchParams.get("state");
    const qIss = reqUrl.searchParams.get("iss");
    const qError = reqUrl.searchParams.get("error");
    const qErrorDesc = reqUrl.searchParams.get("error_description");

    if (qError) {
      callbackError = qErrorDesc ?? qError;
      res.writeHead(400, { "Content-Type": "text/html" });
      res.end(
        `<html><body><h1>Authorization Failed</h1><p>${escapeHtml(callbackError)}</p></body></html>`,
      );
      rejectCallback(new Error(`OAuth callback error: ${callbackError}`));
      return;
    }

    if (qState !== state) {
      res.writeHead(400, { "Content-Type": "text/html" });
      res.end("<html><body><h1>Invalid state parameter</h1></body></html>");
      rejectCallback(
        new Error("StateMismatchError: State parameter does not match expected state"),
      );
      return;
    }

    // RFC 9207 iss parameter validation
    if (qIss && qIss !== options.asMetadata.issuer) {
      res.writeHead(400, { "Content-Type": "text/html" });
      res.end("<html><body><h1>Issuer mismatch</h1></body></html>");
      rejectCallback(
        new Error(
          `IssuerMismatchError: Callback iss '${qIss}' does not match expected AS issuer '${options.asMetadata.issuer}' per RFC 9207`,
        ),
      );
      return;
    }

    callbackCode = qCode ?? undefined;

    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(
      "<html><body style='font-family:sans-serif;padding:2rem;text-align:center'><h1>Authentication Successful</h1><p>You can close this tab and return to Rylow.</p></body></html>",
    );
    resolveCallback();
  });

  await new Promise<void>((resolve, reject) => {
    loopback.once("error", reject);
    loopback.listen(0, "127.0.0.1", () => {
      loopback.off("error", reject);
      resolve();
    });
  });

  // Everything after listen() is inside try/finally so the port is always released.
  let timeoutTimer: NodeJS.Timeout | undefined;
  let redirectUri = "";
  try {
    const port = (loopback.address() as { port: number }).port;
    redirectUri = `http://127.0.0.1:${port}/callback`;

    // 3. Build authorization URL
    const authUrl = new URL(options.asMetadata.authorizationEndpoint);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("resource", options.canonicalResource); // RFC 8707 parameter
    if (options.scope) {
      authUrl.searchParams.set("scope", options.scope);
    }

    if (options.onAuthorizeUrl) {
      options.onAuthorizeUrl(authUrl.toString());
    }

    // 4. Wait for loopback callback or timeout
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutTimer = setTimeout(
        () => reject(new Error(`OAuth authorization timed out after ${timeoutMs}ms`)),
        timeoutMs,
      );
    });
    await Promise.race([callbackPromise, timeoutPromise]);
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    loopback.close();
    // Browsers keep the callback connection alive; drop it so the port is freed now.
    loopback.closeAllConnections();
  }

  if (!callbackCode) {
    throw new Error("No authorization code received from callback");
  }

  // 5. Exchange code for tokens at token endpoint (RFC 8707 resource included)
  const tokenParams = new URLSearchParams({
    grant_type: "authorization_code",
    code: callbackCode,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: codeVerifier,
    resource: options.canonicalResource,
  });

  if (options.clientSecret) {
    tokenParams.set("client_secret", options.clientSecret);
  }

  const tokenRes = await fetchFn(options.asMetadata.tokenEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: tokenParams.toString(),
  });

  if (!tokenRes.ok) {
    const errorBody = await tokenRes.text().catch(() => "");
    throw new Error(`Token exchange failed with HTTP ${tokenRes.status}: ${errorBody}`);
  }

  const tokenData = (await tokenRes.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
    token_type?: string;
    scope?: string;
  };

  const tokens: McpOAuthTokens = {
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token,
    expiresAt: tokenData.expires_in
      ? new Date(Date.now() + tokenData.expires_in * 1000).toISOString()
      : undefined,
    tokenType: tokenData.token_type ?? "Bearer",
    scope: tokenData.scope ?? options.scope,
    issuer: options.asMetadata.issuer,
  };

  // 6. Store tokens keyed by issuer + server URL per MCP.md §7
  await options.storage.setTokens(options.asMetadata.issuer, options.canonicalResource, tokens);

  return tokens;
}

/**
 * Refreshes an expired access token using the stored refresh token.
 */
export async function refreshOAuthTokens(options: {
  asMetadata: McpAuthorizationServerMetadata;
  canonicalResource: string;
  refreshToken: string;
  clientId?: string | undefined;
  clientSecret?: string | undefined;
  storage: McpOAuthStorage;
  fetchFn?: typeof fetch | undefined;
}): Promise<McpOAuthTokens> {
  const fetchFn = options.fetchFn ?? fetch;
  const clientId = options.clientId ?? CIMD_CLIENT_ID;

  const params = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: options.refreshToken,
    client_id: clientId,
    resource: options.canonicalResource,
  });

  if (options.clientSecret) {
    params.set("client_secret", options.clientSecret);
  }

  const res = await fetchFn(options.asMetadata.tokenEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: params.toString(),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Token refresh failed with HTTP ${res.status}: ${errText}`);
  }

  const data = (await res.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
    token_type?: string;
    scope?: string;
  };

  const tokens: McpOAuthTokens = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? options.refreshToken, // Preserve or rotate
    expiresAt: data.expires_in
      ? new Date(Date.now() + data.expires_in * 1000).toISOString()
      : undefined,
    tokenType: data.token_type ?? "Bearer",
    scope: data.scope,
    issuer: options.asMetadata.issuer,
  };

  await options.storage.setTokens(options.asMetadata.issuer, options.canonicalResource, tokens);

  return tokens;
}

/**
 * Revokes tokens and removes them from storage on logout per MCP.md §7.
 */
export async function logoutMcpOAuth(options: {
  asMetadata?: McpAuthorizationServerMetadata | undefined;
  canonicalResource: string;
  issuer: string;
  storage: McpOAuthStorage;
  clientId?: string | undefined;
  clientSecret?: string | undefined;
  fetchFn?: typeof fetch | undefined;
}): Promise<void> {
  const fetchFn = options.fetchFn ?? fetch;
  const tokens = await options.storage.getTokens(options.issuer, options.canonicalResource);

  if (tokens && options.asMetadata?.revocationEndpoint) {
    const tokensToRevoke = [tokens.accessToken, tokens.refreshToken].filter(Boolean) as string[];

    for (const token of tokensToRevoke) {
      try {
        const body = new URLSearchParams({ token });
        if (options.clientId) body.set("client_id", options.clientId);
        if (options.clientSecret) body.set("client_secret", options.clientSecret);

        await fetchFn(options.asMetadata.revocationEndpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: body.toString(),
        });
      } catch {
        // Ignore revocation network errors during logout
      }
    }
  }

  await options.storage.deleteTokens(options.issuer, options.canonicalResource);
}

/** The error text comes from the query string, so it must never reach the page as markup. */
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
