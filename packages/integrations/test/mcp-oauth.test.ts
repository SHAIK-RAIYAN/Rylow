import { createFakeOAuthServer } from "@rylow/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { HttpMcpConnection } from "../src/mcp/http.js";
import {
  discoverAuthorizationServerMetadata,
  discoverProtectedResourceMetadata,
  extractResourceMetadataUrl,
  InMemoryMcpOAuthStorage,
  logoutMcpOAuth,
  performOAuthFlow,
  refreshOAuthTokens,
} from "../src/mcp/oauth.js";

describe("M4-T11: MCP OAuth (PKCE S256, RFC 9728, RFC 8707, RFC 9207, CIMD, Issuer-keyed Storage)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup) {
        await cleanup().catch(() => {});
      }
    }
  });

  describe("RFC 9728 & RFC 8414 Discovery", () => {
    it("extracts resource_metadata from WWW-Authenticate header", () => {
      const header =
        'Bearer realm="mcp", resource_metadata="https://api.example.com/.well-known/oauth-protected-resource", error="invalid_token"';
      const extracted = extractResourceMetadataUrl(header);
      expect(extracted).toBe("https://api.example.com/.well-known/oauth-protected-resource");
    });

    it("discovers Protected Resource Metadata pointing to canonical resource and AS", async () => {
      const asServer = await createFakeOAuthServer();
      cleanups.push(asServer.close);

      const prm = await discoverProtectedResourceMetadata(asServer.url);
      expect(prm.authorizationServers).toContain(asServer.issuer);
      expect(prm.resource).toBe(`${asServer.url}/mcp-api`);
    });

    it("discovers Authorization Server Metadata per RFC 8414 / OIDC", async () => {
      const asServer = await createFakeOAuthServer({ supportPkceS256: true });
      cleanups.push(asServer.close);

      const asMeta = await discoverAuthorizationServerMetadata(asServer.issuer);
      expect(asMeta.issuer).toBe(asServer.issuer);
      expect(asMeta.authorizationEndpoint).toBe(`${asServer.url}/authorize`);
      expect(asMeta.tokenEndpoint).toBe(`${asServer.url}/token`);
      expect(asMeta.codeChallengeMethodsSupported).toContain("S256");
    });

    it("strictly refuses authorization when AS does not support PKCE S256", async () => {
      const insecureAs = await createFakeOAuthServer({
        supportPkceS256: false,
      });
      cleanups.push(insecureAs.close);

      await expect(discoverAuthorizationServerMetadata(insecureAs.issuer)).rejects.toThrow(
        /InsecureAuthorizationServerError/,
      );
    });
  });

  describe("PKCE Flow, RFC 8707, RFC 9207 & Issuer Keying", () => {
    it("executes full PKCE S256 flow with loopback listener and stores tokens keyed by issuer", async () => {
      const asServer = await createFakeOAuthServer({ supportPkceS256: true });
      cleanups.push(asServer.close);

      const storage = new InMemoryMcpOAuthStorage();
      const asMeta = await discoverAuthorizationServerMetadata(asServer.issuer);
      const canonicalResource = `${asServer.url}/mcp-api`;

      let capturedAuthUrl = "";
      const tokensPromise = performOAuthFlow({
        serverUrl: asServer.url,
        asMetadata: asMeta,
        canonicalResource,
        storage,
        onAuthorizeUrl: (url) => {
          capturedAuthUrl = url;
          // Simulate user browser navigating to authorization URL
          fetch(url, { redirect: "follow" }).catch(() => {});
        },
      });

      const tokens = await tokensPromise;
      expect(tokens.accessToken).toMatch(/^at_/);
      expect(tokens.refreshToken).toMatch(/^rt_/);
      expect(tokens.issuer).toBe(asServer.issuer);

      // Verify URL parameters: RFC 8707 resource & PKCE code_challenge_method=S256
      const parsedAuthUrl = new URL(capturedAuthUrl);
      expect(parsedAuthUrl.searchParams.get("code_challenge_method")).toBe("S256");
      expect(parsedAuthUrl.searchParams.get("resource")).toBe(canonicalResource);

      // Verify tokens stored by issuer and resource
      const stored = await storage.getTokens(asServer.issuer, canonicalResource);
      expect(stored?.accessToken).toBe(tokens.accessToken);
      expect(stored?.refreshToken).toBe(tokens.refreshToken);
    });

    it("rejects authorization when callback iss parameter does not match AS issuer (RFC 9207)", async () => {
      const tamperedAs = await createFakeOAuthServer({
        supportPkceS256: true,
        tamperIss: true, // Callback sends http://evil-attacker-issuer.com
      });
      cleanups.push(tamperedAs.close);

      const storage = new InMemoryMcpOAuthStorage();
      const asMeta = await discoverAuthorizationServerMetadata(tamperedAs.issuer);
      const canonicalResource = `${tamperedAs.url}/mcp-api`;

      const flowPromise = performOAuthFlow({
        serverUrl: tamperedAs.url,
        asMetadata: asMeta,
        canonicalResource,
        storage,
        onAuthorizeUrl: (url) => {
          fetch(url, { redirect: "follow" }).catch(() => {});
        },
      });

      await expect(flowPromise).rejects.toThrow(/IssuerMismatchError/);
    });
  });

  describe("Token Refresh & Logout Revocation", () => {
    it("refreshes expired access tokens using refresh_token and updates storage", async () => {
      const asServer = await createFakeOAuthServer({ supportPkceS256: true });
      cleanups.push(asServer.close);

      const storage = new InMemoryMcpOAuthStorage();
      const asMeta = await discoverAuthorizationServerMetadata(asServer.issuer);
      const canonicalResource = `${asServer.url}/mcp-api`;

      // Perform initial authorization
      const initialTokens = await performOAuthFlow({
        serverUrl: asServer.url,
        asMetadata: asMeta,
        canonicalResource,
        storage,
        onAuthorizeUrl: (url) => {
          fetch(url, { redirect: "follow" }).catch(() => {});
        },
      });

      // Refresh
      expect(initialTokens.refreshToken).toBeDefined();
      const refreshed = await refreshOAuthTokens({
        asMetadata: asMeta,
        canonicalResource,
        refreshToken: initialTokens.refreshToken ?? "",
        storage,
      });

      expect(refreshed.accessToken).toMatch(/^at_refreshed_/);
      expect(refreshed.refreshToken).toMatch(/^rt_rotated_/);

      const stored = await storage.getTokens(asServer.issuer, canonicalResource);
      expect(stored?.accessToken).toBe(refreshed.accessToken);
      expect(stored?.refreshToken).toBe(refreshed.refreshToken);
    });

    it("revokes tokens at revocation_endpoint and deletes them from storage on logout", async () => {
      const asServer = await createFakeOAuthServer({ supportPkceS256: true });
      cleanups.push(asServer.close);

      const storage = new InMemoryMcpOAuthStorage();
      const asMeta = await discoverAuthorizationServerMetadata(asServer.issuer);
      const canonicalResource = `${asServer.url}/mcp-api`;

      const initialTokens = await performOAuthFlow({
        serverUrl: asServer.url,
        asMetadata: asMeta,
        canonicalResource,
        storage,
        onAuthorizeUrl: (url) => {
          fetch(url, { redirect: "follow" }).catch(() => {});
        },
      });

      // Logout and revoke
      await logoutMcpOAuth({
        asMetadata: asMeta,
        canonicalResource,
        issuer: asServer.issuer,
        storage,
      });

      // Tokens removed from storage
      const afterLogout = await storage.getTokens(asServer.issuer, canonicalResource);
      expect(afterLogout).toBeNull();

      // Revoked in AS
      expect(asServer.isRevoked(initialTokens.accessToken)).toBe(true);
      expect(asServer.isRevoked(initialTokens.refreshToken ?? "")).toBe(true);
    });
  });

  describe("HttpMcpConnection OAuth Integration", () => {
    it("transparently performs OAuth flow and injects Bearer token into Streamable HTTP requests", async () => {
      const asServer = await createFakeOAuthServer({ supportPkceS256: true });
      cleanups.push(asServer.close);

      const storage = new InMemoryMcpOAuthStorage();

      const conn = new HttpMcpConnection(
        "oauth-mcp-server",
        {
          type: "http",
          url: asServer.url,
          auth: {
            type: "oauth",
          },
        },
        {
          oauthStorage: storage,
          onAuthorizeUrl: (url) => {
            fetch(url, { redirect: "follow" }).catch(() => {});
          },
        },
      );
      cleanups.push(() => conn.stop());

      // Start triggers PRM discovery, AS discovery, and PKCE auth
      await conn.start();
      expect(conn.state).toBe("ready");

      // Verify tokens were stored in storage
      const tokens = await storage.getTokens(asServer.issuer, `${asServer.url}/mcp-api`);
      expect(tokens).not.toBeNull();
      expect(tokens?.accessToken).toBeDefined();
    });
  });
});
