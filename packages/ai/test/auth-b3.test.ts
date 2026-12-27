import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CredentialManager, onCredentialResolved } from "../src/auth/credentials.js";
import type { KeyringAdapter } from "../src/auth/keyring.js";
import { ProviderRegistry } from "../src/registry.js";

function memoryKeyring(
  opts: { failSet?: boolean } = {},
): KeyringAdapter & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    isAvailable: async () => true,
    getPassword: async (_s, a) => store.get(a) ?? null,
    setPassword: async (_s, a, v) => {
      if (opts.failSet) throw new Error("locked");
      store.set(a, v);
    },
    deletePassword: async (_s, a) => store.delete(a),
  };
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "rylow-auth-"));

describe("credentials", () => {
  it("rylowHome selects the credentials file", async () => {
    const home = tmp();
    const mgr = new CredentialManager({
      rylowHome: home,
      keyring: { ...memoryKeyring(), isAvailable: async () => false },
    });
    await mgr.store("openai", "sk-a", { preferFile: true });
    expect(fs.existsSync(path.join(home, "credentials.json"))).toBe(true);
  });

  it("gemini and google share one stored key", async () => {
    const mgr = new CredentialManager({
      credentialsPath: path.join(tmp(), "credentials.json"),
      keyring: memoryKeyring(),
    });
    await mgr.store("gemini", "g-key");
    expect((await mgr.resolve("google"))?.value).toBe("g-key");
  });

  it("a re-login to the file removes the old keychain key that would win", async () => {
    const keyring = memoryKeyring();
    const file = path.join(tmp(), "credentials.json");
    const mgr = new CredentialManager({ credentialsPath: file, keyring });
    await mgr.store("openai", "old-key");
    expect((await mgr.resolve("openai"))?.value).toBe("old-key");

    keyring.setPassword = async () => {
      throw new Error("locked");
    };
    await mgr.store("openai", "new-key");
    expect((await mgr.resolve("openai"))?.value).toBe("new-key");
  });

  it("a corrupt credentials file is backed up, not silently overwritten", async () => {
    const dir = tmp();
    const file = path.join(dir, "credentials.json");
    fs.writeFileSync(file, '{"v":1,"entries":{"provider:openai:default":{"type":"api_key"', {
      mode: 0o600,
    });
    const warnings: string[] = [];
    const mgr = new CredentialManager({
      credentialsPath: file,
      keyring: { ...memoryKeyring(), isAvailable: async () => false },
      onWarning: (m) => warnings.push(m),
    });
    await mgr.store("anthropic", "sk-ant", { preferFile: true });
    const backups = fs.readdirSync(dir).filter((f) => f.startsWith("credentials.json.corrupt-"));
    expect(backups).toHaveLength(1);
    expect(warnings.join(" ")).toContain("kept as");
    expect(fs.readdirSync(dir).some((f) => f.includes(".tmp."))).toBe(false);
  });

  it("a file with a UTF-8 BOM still reads", async () => {
    const dir = tmp();
    const file = path.join(dir, "credentials.json");
    const body = JSON.stringify({
      v: 1,
      entries: {
        "provider:openai:default": { type: "api_key", value: "sk-bom", createdAt: "x" },
      },
    });
    fs.writeFileSync(file, `﻿${body}`, { mode: 0o600 });
    const mgr = new CredentialManager({
      credentialsPath: file,
      keyring: { ...memoryKeyring(), isAvailable: async () => false },
    });
    expect((await mgr.resolve("openai"))?.value).toBe("sk-bom");
  });
});

describe("registry apiKeyEnv", () => {
  it("a key read from def.apiKeyEnv is announced for redaction and trimmed", async () => {
    process.env.RYLOW_B3_TEST_KEY = "  secret-from-env \n";
    const seen: string[] = [];
    const off = onCredentialResolved((_id, value) => seen.push(value));
    try {
      const reg = new ProviderRegistry({
        credentialManager: new CredentialManager({
          credentialsPath: path.join(tmp(), "credentials.json"),
          keyring: { ...memoryKeyring(), isAvailable: async () => false },
        }),
      });
      reg.register({
        id: "mylan",
        name: "mylan",
        family: "openai-chat",
        baseUrl: "http://x/v1",
        authType: "bearer",
        apiKeyEnv: "RYLOW_B3_TEST_KEY",
      });
      expect(reg.resolveApiKey("mylan")).toBe("secret-from-env");
      expect(await reg.resolveApiKeyAsync("mylan")).toBe("secret-from-env");
      expect(seen).toContain("secret-from-env");
    } finally {
      off();
      delete process.env.RYLOW_B3_TEST_KEY;
    }
  });
});
