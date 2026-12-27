import * as crypto from "node:crypto";
import * as http from "node:http";
import { URL, URLSearchParams } from "node:url";

export interface FakeOAuthServerOptions {
  supportPkceS256?: boolean | undefined;
  tamperIss?: boolean | undefined;
  enforceResource?: boolean | undefined;
  canonicalResource?: string | undefined;
}

export interface FakeOAuthServerInstance {
  url: string;
  issuer: string;
  resourceMetadataUrl: string;
  close: () => Promise<void>;
  requestLog: Array<{ path: string; method: string; body: unknown }>;
  getIssuedTokens: () => Array<{ accessToken: string; refreshToken: string }>;
  isRevoked: (token: string) => boolean;
}

/**
 * Creates an in-process mock OAuth 2.0 Authorization Server and Protected Resource Metadata server.
 * Used for offline verification of RFC 9728, RFC 8414, PKCE S256, RFC 8707, and RFC 9207.
 */
export async function createFakeOAuthServer(
  options: FakeOAuthServerOptions = {},
): Promise<FakeOAuthServerInstance> {
  const supportPkceS256 = options.supportPkceS256 ?? true;
  const tamperIss = options.tamperIss ?? false;
  const enforceResource = options.enforceResource ?? true;

  const requestLog: FakeOAuthServerInstance["requestLog"] = [];
  const authCodes = new Map<
    string,
    {
      codeChallenge: string;
      codeChallengeMethod: string;
      resource: string;
      redirectUri: string;
      clientId: string;
    }
  >();
  const issuedTokens: Array<{ accessToken: string; refreshToken: string }> = [];
  const revokedTokens = new Set<string>();

  let serverUrl = "";

  const server = http.createServer((req, res) => {
    const parsedUrl = new URL(req.url ?? "/", serverUrl || "http://127.0.0.1");
    const pathname = parsedUrl.pathname;
    let rawBody = "";

    // utf8 decoding keeps multi-byte characters intact across chunk boundaries
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      rawBody += chunk;
    });

    req.on("end", () => {
      let body: unknown = rawBody;
      const contentType = req.headers["content-type"] ?? "";
      if (contentType.includes("application/json")) {
        try {
          body = JSON.parse(rawBody);
        } catch {
          // ignore
        }
      } else if (contentType.includes("application/x-www-form-urlencoded")) {
        body = Object.fromEntries(new URLSearchParams(rawBody).entries());
      }

      requestLog.push({
        path: pathname,
        method: req.method ?? "GET",
        body,
      });

      const canonicalResource = options.canonicalResource ?? `${serverUrl}/mcp-api`;

      // 1. RFC 9728 Protected Resource Metadata endpoint
      if (pathname === "/.well-known/oauth-protected-resource") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            resource: canonicalResource,
            authorization_servers: [serverUrl],
            scopes_supported: ["tools:read", "tools:call"],
          }),
        );
        return;
      }

      // 2. RFC 8414 & OIDC Authorization Server Metadata endpoint
      if (
        pathname === "/.well-known/oauth-authorization-server" ||
        pathname === "/.well-known/openid-configuration"
      ) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            issuer: serverUrl,
            authorization_endpoint: `${serverUrl}/authorize`,
            token_endpoint: `${serverUrl}/token`,
            revocation_endpoint: `${serverUrl}/revoke`,
            registration_endpoint: `${serverUrl}/register`,
            code_challenge_methods_supported: supportPkceS256 ? ["S256"] : ["plain"],
            response_types_supported: ["code"],
            scopes_supported: ["tools:read", "tools:call"],
          }),
        );
        return;
      }

      // 3. Dynamic Client Registration (RFC 7591)
      if (pathname === "/register" && req.method === "POST") {
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            client_id: `dcr-client-${Date.now()}`,
            client_name: "Rylow",
            redirect_uris: (body as { redirect_uris?: string[] })?.redirect_uris,
          }),
        );
        return;
      }

      // 4. Authorization Endpoint
      if (pathname === "/authorize" && req.method === "GET") {
        const responseType = parsedUrl.searchParams.get("response_type");
        const clientId = parsedUrl.searchParams.get("client_id");
        const redirectUri = parsedUrl.searchParams.get("redirect_uri");
        const codeChallenge = parsedUrl.searchParams.get("code_challenge");
        const codeChallengeMethod = parsedUrl.searchParams.get("code_challenge_method");
        const state = parsedUrl.searchParams.get("state");
        const resource = parsedUrl.searchParams.get("resource");

        if (responseType !== "code" || !redirectUri || !codeChallenge) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_request" }));
          return;
        }

        const code = `code_${crypto.randomBytes(16).toString("hex")}`;
        authCodes.set(code, {
          codeChallenge,
          codeChallengeMethod: codeChallengeMethod ?? "plain",
          resource: resource ?? "",
          redirectUri,
          clientId: clientId ?? "",
        });

        // Redirect back with code, state, and RFC 9207 iss parameter
        const targetRedirect = new URL(redirectUri);
        targetRedirect.searchParams.set("code", code);
        if (state) targetRedirect.searchParams.set("state", state);
        targetRedirect.searchParams.set(
          "iss",
          tamperIss ? "http://evil-attacker-issuer.com" : serverUrl,
        );

        res.writeHead(302, { Location: targetRedirect.toString() });
        res.end();
        return;
      }

      // 5. Token Endpoint
      if (pathname === "/token" && req.method === "POST") {
        const form = body as Record<string, string>;
        const grantType = form.grant_type;

        if (grantType === "authorization_code") {
          const code = form.code ?? "";
          const codeVerifier = form.code_verifier;
          const resource = form.resource;

          const record = authCodes.get(code);
          if (!record) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: "invalid_grant",
                error_description: "Invalid or expired authorization code",
              }),
            );
            return;
          }

          // Verify PKCE S256
          const computedChallenge = crypto
            .createHash("sha256")
            .update(codeVerifier ?? "")
            .digest("base64url");
          if (computedChallenge !== record.codeChallenge) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: "invalid_grant",
                error_description: "PKCE code_verifier verification failed",
              }),
            );
            return;
          }

          // Enforce RFC 8707 resource match
          if (enforceResource && resource !== record.resource) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: "invalid_target",
                error_description: "RFC 8707 resource parameter mismatch",
              }),
            );
            return;
          }

          authCodes.delete(code);

          const accessToken = `at_${crypto.randomBytes(16).toString("hex")}`;
          const refreshToken = `rt_${crypto.randomBytes(16).toString("hex")}`;
          issuedTokens.push({ accessToken, refreshToken });

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              access_token: accessToken,
              token_type: "Bearer",
              expires_in: 3600,
              refresh_token: refreshToken,
              scope: "tools:read tools:call",
            }),
          );
          return;
        }

        if (grantType === "refresh_token") {
          const rt = form.refresh_token ?? "";
          if (revokedTokens.has(rt)) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: "invalid_grant",
                error_description: "Refresh token is revoked",
              }),
            );
            return;
          }

          const accessToken = `at_refreshed_${crypto.randomBytes(16).toString("hex")}`;
          const refreshToken = `rt_rotated_${crypto.randomBytes(16).toString("hex")}`;
          issuedTokens.push({ accessToken, refreshToken });

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              access_token: accessToken,
              token_type: "Bearer",
              expires_in: 3600,
              refresh_token: refreshToken,
            }),
          );
          return;
        }

        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unsupported_grant_type" }));
        return;
      }

      // 6. Revocation Endpoint
      if (pathname === "/revoke" && req.method === "POST") {
        const token = (body as Record<string, string>)?.token;
        if (token) {
          revokedTokens.add(token);
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "revoked" }));
        return;
      }

      // 7. MCP RPC Endpoint (for end-to-end OAuth connection testing)
      if (
        (pathname === "/" || pathname === "/mcp-api") &&
        req.method === "POST" &&
        typeof body === "object" &&
        body !== null &&
        (body as { method?: string }).method === "server/discover"
      ) {
        const auth = req.headers.authorization;
        if (!auth?.startsWith("Bearer at_")) {
          res.writeHead(401, {
            "Content-Type": "application/json",
            "WWW-Authenticate": `Bearer resource_metadata="${serverUrl}/.well-known/oauth-protected-resource"`,
          });
          res.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }

        res.writeHead(200, {
          "Content-Type": "application/json",
          "MCP-Protocol-Version": "2026-07-28",
        });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: (body as { id?: number }).id,
            result: {
              protocolVersion: "2026-07-28",
              capabilities: { tools: {} },
              serverInfo: { name: "fake-mcp-oauth", version: "1.0.0" },
            },
          }),
        );
        return;
      }

      // 404 Not Found
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address() as { port: number };
  serverUrl = `http://127.0.0.1:${address.port}`;

  return {
    url: serverUrl,
    issuer: serverUrl,
    resourceMetadataUrl: `${serverUrl}/.well-known/oauth-protected-resource`,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
    requestLog,
    getIssuedTokens: () => [...issuedTokens],
    isRevoked: (token: string) => revokedTokens.has(token),
  };
}
