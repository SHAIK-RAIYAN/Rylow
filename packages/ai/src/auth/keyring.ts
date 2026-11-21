export interface KeyringAdapter {
  isAvailable(): Promise<boolean>;
  getPassword(service: string, account: string): Promise<string | null>;
  setPassword(service: string, account: string, password: string): Promise<void>;
  deletePassword(service: string, account: string): Promise<boolean>;
}

interface KeyringModule {
  getPassword(service: string, account: string): Promise<string | null | undefined>;
  setPassword(service: string, account: string, password: string): Promise<void>;
  deletePassword(service: string, account: string): Promise<boolean>;
}

export class DefaultKeyringAdapter implements KeyringAdapter {
  private mod: KeyringModule | null = null;
  private attempted = false;
  private available = false;
  private warned = false;
  private onWarning?: ((msg: string) => void) | undefined;

  constructor(options?: { onWarning?: ((msg: string) => void) | undefined }) {
    this.onWarning = options?.onWarning;
  }

  private async load(): Promise<KeyringModule | null> {
    if (this.attempted) return this.mod;
    this.attempted = true;
    try {
      // dynamic import of optional dependency @napi-rs/keyring
      // @ts-expect-error dynamic optional dependency
      this.mod = (await import("@napi-rs/keyring")) as KeyringModule;
      this.available = true;
    } catch {
      this.mod = null;
      this.available = false;
      if (!this.warned) {
        this.warned = true;
        this.onWarning?.(
          "OS Keychain (@napi-rs/keyring) is unavailable. Falling back to credentials file (~/.rylow/credentials.json).",
        );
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
      return (await mod.getPassword(service, account)) ?? null;
    } catch {
      return null;
    }
  }

  async setPassword(service: string, account: string, password: string): Promise<void> {
    const mod = await this.load();
    if (!mod) {
      throw new Error("Keyring is not available");
    }
    await mod.setPassword(service, account, password);
  }

  async deletePassword(service: string, account: string): Promise<boolean> {
    const mod = await this.load();
    if (!mod) return false;
    try {
      return await mod.deletePassword(service, account);
    } catch {
      return false;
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
