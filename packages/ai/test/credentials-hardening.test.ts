import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CredentialManager,
  onCredentialResolved,
  PROVIDER_ENV_VARS,
} from "../src/auth/credentials.js";
import { CredentialsFileStore } from "../src/auth/file-store.js";
import {
  DefaultKeyringAdapter,
  KEYCHAIN_UNAVAILABLE_MESSAGE,
  MockKeyringAdapter,
} from "../src/auth/keyring.js";
import { closestId, verifyApiKey } from "../src/auth/verify.js";
import { anthropicProvider, googleProvider, openaiProvider } from "../src/providers/index.js";

/** Fake @napi-rs/keyring module with the 2.x root API (AsyncEntry, findCredentialsAsync). */
function fakeKeyringModule() {
  const store = new Map<string, string>();
  class AsyncEntry {
    constructor(
      private service: string,
      private user: string,
    ) {}
    async getPassword() {
      return store.get(`${this.service}|${this.user}`) ?? null;
    }
    async setPassword(p: string) {
      store.set(`${this.service}|${this.user}`, p);
    }
    async deletePassword() {
      return store.delete(`${this.service}|${this.user}`);
    }
  }
  const findCredentialsAsync = async (service: string) =>
    [...store.entries()]
      .filter(([k]) => k.startsWith(`${service}|`))
      .map(([k, password]) => ({ account: k.split("|")[1] ?? "", password }));
  return { store, mod: { AsyncEntry, findCredentialsAsync } };
}

describe("keychain adapter uses the @napi-rs/keyring 2.x API (P06-T14)", () => {
  // The test runner sets RYLOW_KEYCHAIN=off; these tests use a fake module.
  beforeEach(() => vi.stubEnv("RYLOW_KEYCHAIN", ""));
  afterEach(() => vi.unstubAllEnvs());

  it("RYLOW_KEYCHAIN=off disables the keychain without loading the module", async () => {
    vi.stubEnv("RYLOW_KEYCHAIN", "off");
    const load = vi.fn(async () => fakeKeyringModule().mod);
    const kr = new DefaultKeyringAdapter({ loadModule: load });
    expect(await kr.isAvailable()).toBe(false);
    expect(load).not.toHaveBeenCalled();
  });

  it("stores, reads, lists and deletes through AsyncEntry", async () => {
    const { mod, store } = fakeKeyringModule();
    const kr = new DefaultKeyringAdapter({ loadModule: async () => mod });
    expect(await kr.isAvailable()).toBe(true);
    await kr.setPassword("rylow", "provider:openai:default", "sk-1");
    expect(store.get("rylow|provider:openai:default")).toBe("sk-1");
    expect(await kr.getPassword("rylow", "provider:openai:default")).toBe("sk-1");
    expect(await kr.listAccounts("rylow")).toEqual(["provider:openai:default"]);
    expect(await kr.deletePassword("rylow", "provider:openai:default")).toBe(true);
    expect(await kr.getPassword("rylow", "provider:openai:default")).toBeNull();
  });

  it("accepts a CommonJS default export too", async () => {
    const { mod } = fakeKeyringModule();
    const kr = new DefaultKeyringAdapter({ loadModule: async () => ({ default: mod }) });
    expect(await kr.isAvailable()).toBe(true);
  });

  it("falls back honestly when the native module is missing, warning once", async () => {
    const warnings: string[] = [];
    const kr = new DefaultKeyringAdapter({
      loadModule: async () => {
        throw new Error("Cannot find module '@napi-rs/keyring'");
      },
      onWarning: (m) => warnings.push(m),
    });
    expect(await kr.isAvailable()).toBe(false);
    expect(await kr.isAvailable()).toBe(false);
    expect(warnings).toEqual([KEYCHAIN_UNAVAILABLE_MESSAGE]);
    expect(kr.unavailableReason).toContain("Cannot find module");
    await expect(kr.setPassword("rylow", "a", "b")).rejects.toThrow(/not available/);
  });
});

describe("credential manager hardening (P06-T14)", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-cred-hard-"));
    for (const vars of Object.values(PROVIDER_ENV_VARS)) for (const v of vars) vi.stubEnv(v, "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("logout --all clears keychain entries as well as the file", async () => {
    const keyring = new MockKeyringAdapter();
    const cm = new CredentialManager({ keyring, credentialsPath: path.join(tmp, "c.json") });
    await cm.store("openai", "sk-openai-key-1");
    await cm.store("anthropic", "sk-ant-key-2", { profile: "work" });
    await cm.store("google", "AIza-file-key-3", { preferFile: true });

    const res = await cm.deleteAll();
    expect(res.keychain).toBe(2);
    expect(res.file).toBe(1);
    expect(keyring.dump()).toEqual({});
    expect(await cm.resolve("openai")).toBeNull();
    expect(await cm.resolve("google")).toBeNull();
  });

  it("notifies listeners for keys resolved from the keychain and file (for redaction)", async () => {
    const keyring = new MockKeyringAdapter();
    const cm = new CredentialManager({ keyring, credentialsPath: path.join(tmp, "c.json") });
    await cm.store("openai", "sk-from-keychain-123");
    await cm.store("xai", "xai-from-file-456", { preferFile: true });
    const seen: string[] = [];
    const off = onCredentialResolved((p, v) => seen.push(`${p}=${v}`));
    try {
      await cm.resolve("openai");
      await cm.resolve("xai");
    } finally {
      off();
    }
    expect(seen).toEqual(["openai=sk-from-keychain-123", "xai=xai-from-file-456"]);
  });

  it("KIMI_API_KEY is an alias for moonshot", () => {
    vi.stubEnv("KIMI_API_KEY", "kimi-key-xyz");
    const cm = new CredentialManager({
      keyring: new MockKeyringAdapter(),
      credentialsPath: path.join(tmp, "c.json"),
    });
    expect(cm.resolveSync("moonshot")?.sourceDetail).toBe("env:KIMI_API_KEY");
  });

  it("Windows: grants the file to the current user's SID through icacls and warns when it fails", async () => {
    const calls: string[][] = [];
    const warnings: string[] = [];
    const ok = new CredentialsFileStore(path.join(tmp, "a.json"), {
      platform: "win32",
      onWarning: (m) => warnings.push(m),
      execFile: async (file, args) => {
        calls.push([file, ...args]);
        return file === "whoami" ? '"PC\\Jürgen","S-1-5-21-1-2-3-1001"\r\n' : "";
      },
    });
    await ok.write({ v: 1, entries: {} });
    expect(calls[1]).toEqual([
      "icacls.exe",
      path.resolve(tmp, "a.json"),
      "/inheritance:r",
      "/grant:r",
      "*S-1-5-21-1-2-3-1001:(F)",
    ]);
    expect(warnings).toEqual([]);

    const failing = new CredentialsFileStore(path.join(tmp, "b.json"), {
      platform: "win32",
      onWarning: (m) => warnings.push(m),
      execFile: async (file) => {
        if (file === "whoami") return "me";
        throw new Error("Access is denied.");
      },
    });
    await failing.write({ v: 1, entries: {} });
    expect(warnings[0]).toContain("icacls failed: Access is denied.");
  });

  it("Windows: a credentials file that inherits permissions is tightened on first read", async () => {
    const file = path.join(tmp, "c.json");
    fs.writeFileSync(file, JSON.stringify({ v: 1, entries: {} }));
    const calls: string[][] = [];
    const warnings: string[] = [];
    const store = new CredentialsFileStore(file, {
      platform: "win32",
      onWarning: (m) => warnings.push(m),
      execFile: async (f, args) => {
        calls.push([f, ...args]);
        if (f === "icacls.exe" && args.length === 1) {
          return `${file} BUILTIN\\Users:(I)(RX)\n`;
        }
        return f === "whoami" ? '"PC\\me","S-1-5-21-9"' : "";
      },
    });
    await store.read();
    await store.read();
    const grants = calls.filter((c) => c[0] === "icacls.exe" && c.includes("/grant:r"));
    expect(grants).toHaveLength(1);
    expect(warnings[0]).toContain("readable by other users");
    // checked once per process, not on every read
    expect(calls.filter((c) => c[0] === "icacls.exe" && c.length === 2)).toHaveLength(1);
  });
});

describe("API key verification (P06-T14)", () => {
  it("401 means rejected; Anthropic gets anthropic-version; Google uses x-goog-api-key", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchFn = (status: number) =>
      (async (url: string, init?: RequestInit) => {
        seen.push({ url: String(url), headers: init?.headers as Record<string, string> });
        return new Response("{}", { status });
      }) as unknown as typeof fetch;

    const rejected = await verifyApiKey(openaiProvider, "sk-bad", fetchFn(401));
    expect(rejected).toMatchObject({ ok: false, rejected: true, status: 401 });
    expect(seen[0]?.url).toBe("https://api.openai.com/v1/models");
    expect(seen[0]?.headers.Authorization).toBe("Bearer sk-bad");

    expect((await verifyApiKey(anthropicProvider, "sk-ant", fetchFn(200))).ok).toBe(true);
    expect(seen[1]?.headers["anthropic-version"]).toBe("2023-06-01");
    expect(seen[1]?.headers["x-api-key"]).toBe("sk-ant");

    await verifyApiKey(googleProvider, "AIza", fetchFn(200));
    expect(seen[2]?.headers["x-goog-api-key"]).toBe("AIza");

    const down = await verifyApiKey(openaiProvider, "k", (async () => {
      throw new Error("ENOTFOUND");
    }) as unknown as typeof fetch);
    expect(down).toMatchObject({ ok: false, rejected: false });
  });

  it("suggests the closest provider id on a typo", () => {
    const ids = ["openai", "anthropic", "google", "openrouter", "moonshot"];
    expect(closestId("opnai", ids)).toBe("openai");
    expect(closestId("antropic", ids)).toBe("anthropic");
    expect(closestId("zzzzzzzz", ids)).toBeUndefined();
  });
});
