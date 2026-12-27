import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { CredentialManager } from "@rylow/ai";
import { afterEach, describe, expect, it } from "vitest";
import { CredentialMcpOAuthStorage } from "../src/runtime/mcp-oauth-storage.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true }).catch(() => {});
});

const noKeyring = {
  isAvailable: async () => false,
  getPassword: async () => null,
  setPassword: async () => {},
  deletePassword: async () => false,
};

describe("B7: MCP OAuth tokens in the credential store", () => {
  it("round-trips tokens through the credentials file and removes them", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-oauth-"));
    dirs.push(dir);
    const manager = new CredentialManager({
      credentialsPath: path.join(dir, "credentials.json"),
      keyring: noKeyring,
    });
    const store = new CredentialMcpOAuthStorage(manager);
    expect(await store.getTokens("https://as", "https://mcp/")).toBeNull();
    await store.setTokens("https://as", "https://mcp", {
      accessToken: "at",
      refreshToken: "rt",
      expiresAt: "2030-01-01T00:00:00.000Z",
    });
    // Trailing slashes do not matter.
    const got = await store.getTokens("https://as/", "https://mcp/");
    expect(got).toMatchObject({ accessToken: "at", refreshToken: "rt" });
    await store.deleteTokens("https://as", "https://mcp");
    expect(await store.getTokens("https://as", "https://mcp")).toBeNull();
  });

  it("prefers the keychain when there is one", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-oauth-"));
    dirs.push(dir);
    const mem = new Map<string, string>();
    const ring = {
      isAvailable: async () => true,
      getPassword: async (_s: string, a: string) => mem.get(a) ?? null,
      setPassword: async (_s: string, a: string, p: string) => void mem.set(a, p),
      deletePassword: async (_s: string, a: string) => mem.delete(a),
    };
    const manager = new CredentialManager({
      credentialsPath: path.join(dir, "c.json"),
      keyring: ring,
    });
    const store = new CredentialMcpOAuthStorage(manager);
    await store.setTokens("i", "s", { accessToken: "x" });
    expect(mem.size).toBe(1);
    await expect(fs.access(path.join(dir, "c.json"))).rejects.toThrow();
    expect((await store.getTokens("i", "s"))?.accessToken).toBe("x");
  });
});
