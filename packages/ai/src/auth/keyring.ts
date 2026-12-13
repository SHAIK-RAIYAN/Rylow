export interface KeyringAdapter {
  isAvailable(): Promise<boolean>;
  getPassword(service: string, account: string): Promise<string | null>;
  setPassword(service: string, account: string, password: string): Promise<void>;
  deletePassword(service: string, account: string): Promise<boolean>;
  /** Accounts stored for a service (used by `logout --all`); optional. */
  listAccounts?(service: string): Promise<string[]>;
}

/**
 * The part of @napi-rs/keyring (2.x) Rylow uses: the package root exports
 * `AsyncEntry` (Promise-based getPassword / setPassword / deletePassword) and
 * `findCredentialsAsync` (unpkg.com/@napi-rs/keyring@2.1.2/index.d.ts).
 */
export interface NapiKeyringModule {
  AsyncEntry: new (
    service: string,
    username: string,
  ) => {
    getPassword(): Promise<string | null | undefined>;
    setPassword(password: string): Promise<void>;
    deletePassword(): Promise<boolean>;
  };
  findCredentialsAsync?:
    | ((service: string) => Promise<Array<{ account: string; password: string }>>)
    | undefined;
}

/** Shown once when the OS keychain cannot be used. */
export const KEYCHAIN_UNAVAILABLE_MESSAGE =
  "keychain unavailable — using ~/.rylow/credentials.json";

/**
 * OS keychain via the optional dependency @napi-rs/keyring (Windows Credential
 * Manager, macOS Keychain, Linux Secret Service). When the native module is
 * missing or fails to load, the adapter reports unavailable and callers fall
 * back to the credentials file.
 */
export class DefaultKeyringAdapter implements KeyringAdapter {
  private mod: NapiKeyringModule | null = null;
  private attempted = false;
  private available = false;
  private warned = false;
  private readonly onWarning?: ((msg: string) => void) | undefined;
  private readonly loadModule: () => Promise<unknown>;
  /** Why the keychain is unavailable (load error), for `rylow auth status`. */
  unavailableReason: string | undefined;

  constructor(options?: {
    onWarning?: ((msg: string) => void) | undefined;
    /** Loads the keyring module (tests inject a fake). */
    loadModule?: (() => Promise<unknown>) | undefined;
  }) {
    this.onWarning = options?.onWarning;
    this.loadModule = options?.loadModule ?? (() => import("@napi-rs/keyring"));
  }

  private async load(): Promise<NapiKeyringModule | null> {
    if (this.attempted) return this.mod;
    this.attempted = true;
    try {
      // RYLOW_KEYCHAIN=off opts out (headless boxes without a secret service;
      // the test runner sets it so tests never touch the real keychain).
      if (process.env.RYLOW_KEYCHAIN === "off") {
        throw new Error("disabled by RYLOW_KEYCHAIN=off");
      }
      const loaded = (await this.loadModule()) as Partial<NapiKeyringModule> & {
        default?: Partial<NapiKeyringModule>;
      };
      const mod = typeof loaded.AsyncEntry === "function" ? loaded : loaded.default;
      if (!mod || typeof mod.AsyncEntry !== "function") {
        throw new Error("@napi-rs/keyring does not export AsyncEntry");
      }
      this.mod = mod as NapiKeyringModule;
      this.available = true;
    } catch (err) {
      this.mod = null;
      this.available = false;
      this.unavailableReason = err instanceof Error ? err.message : String(err);
      if (!this.warned) {
        this.warned = true;
        this.onWarning?.(KEYCHAIN_UNAVAILABLE_MESSAGE);
      }
    }
    return this.mod;
  }

  async isAvailable(): Promise<boolean> {
    await this.load();
    return this.available;
  }

  async getPassword(service: string, account: string): Promise<string | null> {
    const mod = await this.load();
    if (!mod) return null;
    try {
      return (await new mod.AsyncEntry(service, account).getPassword()) ?? null;
    } catch {
      return null;
    }
  }

  async setPassword(service: string, account: string, password: string): Promise<void> {
    const mod = await this.load();
    if (!mod) {
      throw new Error("Keyring is not available");
    }
    await new mod.AsyncEntry(service, account).setPassword(password);
  }

  async deletePassword(service: string, account: string): Promise<boolean> {
    const mod = await this.load();
    if (!mod) return false;
    try {
      return await new mod.AsyncEntry(service, account).deletePassword();
    } catch {
      return false;
    }
  }

  async listAccounts(service: string): Promise<string[]> {
    const mod = await this.load();
    if (!mod?.findCredentialsAsync) return [];
    try {
      return (await mod.findCredentialsAsync(service)).map((c) => c.account);
    } catch {
      return [];
    }
  }
}

export class MockKeyringAdapter implements KeyringAdapter {
  private storage = new Map<string, string>();
  public shouldThrow = false;
  public throwOnSet = false;
  public isMockAvailable = true;

  async isAvailable(): Promise<boolean> {
    return this.isMockAvailable;
  }

  async getPassword(service: string, account: string): Promise<string | null> {
    if (this.shouldThrow) throw new Error("Keyring system failure");
    return this.storage.get(`${service}:${account}`) ?? null;
  }

  async setPassword(service: string, account: string, password: string): Promise<void> {
    if (this.shouldThrow || this.throwOnSet) throw new Error("Keyring system failure");
    this.storage.set(`${service}:${account}`, password);
  }

  async deletePassword(service: string, account: string): Promise<boolean> {
    if (this.shouldThrow) throw new Error("Keyring system failure");
    return this.storage.delete(`${service}:${account}`);
  }

  async listAccounts(service: string): Promise<string[]> {
    if (this.shouldThrow) throw new Error("Keyring system failure");
    const prefix = `${service}:`;
    return [...this.storage.keys()]
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.slice(prefix.length));
  }

  dump(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of this.storage.entries()) {
      out[k] = v;
    }
    return out;
  }

  clear(): void {
    this.storage.clear();
  }
}
