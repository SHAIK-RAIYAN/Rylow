import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  CredentialManager,
  CredentialsFileStore,
  formatFingerprint,
  InsecureCredentialsFileError,
  MockKeyringAdapter,
  ProviderRegistry,
} from "@rylow/ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("Credential Management & Security (M1-T15 — AUTH & KEYRING)", () => {
  let tmpDir: string;
  let credPath: string;

  beforeEach(async () => {
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "rylow-cred-test-"));
    credPath = path.join(tmpDir, "credentials.json");
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
  });

  afterEach(async () => {
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  describe("Fingerprint Formatting", () => {
    it("masks API keys and shows only the last 4 characters", () => {
      expect(formatFingerprint("sk-proj-1234567890abcdef")).toBe("...cdef");
      expect(formatFingerprint("gsk_1234567890")).toBe("...7890");
      expect(formatFingerprint("abcd")).toBe("...****");
      expect(formatFingerprint("")).toBe("");
    });
  });

  describe("File Store Permissions & Atomicity", () => {
    it("writes credentials atomically and reads them back", async () => {
      const store = new CredentialsFileStore(credPath);
      await store.setEntry("provider:openai:default", {
        type: "api_key",
        value: "sk-file-stored-secret",
        createdAt: new Date().toISOString(),
      });

      const entry = await store.getEntry("provider:openai:default");
      expect(entry).not.toBeNull();
      expect(entry?.value).toBe("sk-file-stored-secret");
      expect(entry?.type).toBe("api_key");
    });

    it("verifies permissions on POSIX systems and rejects insecure modes", async () => {
      if (process.platform === "win32") {
        return; // POSIX mode bits do not apply on Windows
      }

      const store = new CredentialsFileStore(credPath);
      await store.setEntry("provider:test:default", {
        type: "api_key",
        value: "secret",
        createdAt: new Date().toISOString(),
      });

      // Intentionally make file world-readable (0644)
      await fs.promises.chmod(credPath, 0o644);

      await expect(store.read()).rejects.toThrow(InsecureCredentialsFileError);
    });
  });

  describe("Credential Resolution Order", () => {
    it("respects strict resolution order: flag > env > keychain > file", async () => {
      const mockKeyring = new MockKeyringAdapter();
      const manager = new CredentialManager({
        credentialsPath: credPath,
        keyring: mockKeyring,
      });

      // 1. Setup file store
      await manager.store("openai", "sk-file-key", { preferFile: true });

      // Resolution with only file available
      let res = await manager.resolve("openai");
      expect(res?.source).toBe("file");
      expect(res?.value).toBe("sk-file-key");

      // 2. Setup keychain
      await mockKeyring.setPassword("rylow", "provider:openai:default", "sk-keychain-key");

      // Keychain takes precedence over file
      res = await manager.resolve("openai");
      expect(res?.source).toBe("keychain");
      expect(res?.value).toBe("sk-keychain-key");

      // 3. Setup environment variable
      process.env.OPENAI_API_KEY = "sk-env-key";

      // Env takes precedence over keychain
      res = await manager.resolve("openai");
      expect(res?.source).toBe("env");
      expect(res?.value).toBe("sk-env-key");

      // 4. Pass CLI flag
      res = await manager.resolve("openai", { flagKey: "sk-flag-key" });
      expect(res?.source).toBe("flag");
      expect(res?.value).toBe("sk-flag-key");
    });

    it("falls back to file store with warning when keychain throws", async () => {
      const warnings: string[] = [];
      const mockKeyring = new MockKeyringAdapter();
      mockKeyring.throwOnSet = true; // Keyring fails on set

      const manager = new CredentialManager({
        credentialsPath: credPath,
        keyring: mockKeyring,
        onWarning: (msg) => warnings.push(msg),
      });

      // Store should gracefully fall back to file store
      const storeRes = await manager.store("anthropic", "sk-ant-fallback-key");
      expect(storeRes.source).toBe("file");
      expect(warnings.length).toBeGreaterThan(0);

      // Resolve should fall back to file store
      mockKeyring.shouldThrow = true;
      const res = await manager.resolve("anthropic");
      expect(res?.source).toBe("file");
      expect(res?.value).toBe("sk-ant-fallback-key");
    });
  });

  describe("Credential Lifecycle (store, delete, deleteAll, getStatus)", () => {
    it("stores, deletes, and reports status", async () => {
      const mockKeyring = new MockKeyringAdapter();
      const manager = new CredentialManager({
        credentialsPath: credPath,
        keyring: mockKeyring,
      });

      // Initially no credentials
      let status = await manager.getStatus(["openai"]);
      expect(status[0]?.hasCredential).toBe(false);
      expect(status[0]?.source).toBe("none");

      // Store in keychain
      await manager.store("openai", "sk-openai-12345");
      status = await manager.getStatus(["openai"]);
      expect(status[0]?.hasCredential).toBe(true);
      expect(status[0]?.source).toBe("keychain");
      expect(status[0]?.fingerprint).toBe("...2345");

      // Delete
      await manager.delete("openai");
      status = await manager.getStatus(["openai"]);
      expect(status[0]?.hasCredential).toBe(false);
    });

    it("clears all stored credentials on deleteAll", async () => {
      const manager = new CredentialManager({
        credentialsPath: credPath,
      });

      await manager.store("openai", "sk-1", { preferFile: true });
      await manager.store("anthropic", "sk-2", { preferFile: true });

      const del = await manager.deleteAll();
      expect(del.count).toBe(2);

      const status = await manager.getStatus(["openai", "anthropic"]);
      expect(status.every((s) => !s.hasCredential)).toBe(true);
    });
  });

  describe("Integration with ProviderRegistry", () => {
    it("asynchronously resolves provider credentials through registry", async () => {
      const mockKeyring = new MockKeyringAdapter();
      const manager = new CredentialManager({
        credentialsPath: credPath,
        keyring: mockKeyring,
      });
      await manager.store("openai", "sk-registry-resolved-key");

      const registry = new ProviderRegistry({ credentialManager: manager });
      const resolved = await registry.resolveProviderAsync("openai");

      expect(resolved).not.toBeUndefined();
      expect(resolved?.apiKey).toBe("sk-registry-resolved-key");
      expect(resolved?.headers.Authorization).toBe("Bearer sk-registry-resolved-key");
    });
  });
});
