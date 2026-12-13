import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import { CredentialManager, MockKeyringAdapter, ProviderRegistry } from "@rylow/ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseArgs } from "../src/args.js";
import { readMaskedKey, runAuthCommand } from "../src/commands/auth.js";
import { executeSlashCommand } from "../src/interactive/commands.js";
import type { InteractiveState } from "../src/interactive/types.js";

function mockIO(stdinData?: string) {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: {
        write: (c: string) => {
          out += c;
          return true;
        },
      },
      stderr: {
        write: (c: string) => {
          err += c;
          return true;
        },
      },
      stdin: Readable.from(stdinData !== undefined ? [stdinData] : []) as NodeJS.ReadableStream,
    },
    out: () => out,
    err: () => err,
  };
}

const status = (code: number) =>
  (async () => new Response("{}", { status: code })) as unknown as typeof fetch;

describe("rylow auth login hardening (P06-T14)", () => {
  let tmp: string;
  let keyring: MockKeyringAdapter;
  let manager: CredentialManager;
  let registry: ProviderRegistry;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-auth-hard-"));
    keyring = new MockKeyringAdapter();
    manager = new CredentialManager({ credentialsPath: path.join(tmp, "c.json"), keyring });
    registry = new ProviderRegistry({ credentialManager: manager });
    vi.stubEnv("OPENAI_API_KEY", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("--with-key-stdin reads the whole of stdin and verifies the key first", async () => {
    const h = mockIO("sk-test-good-key-0001\n");
    const code = await runAuthCommand(
      parseArgs(["auth", "login", "openai", "--with-key-stdin"]),
      h.io,
      manager,
      { registry, fetchFn: status(200) },
    );
    expect(code).toBe(0);
    expect((await manager.resolve("openai"))?.value).toBe("sk-test-good-key-0001");
  });

  it("a key on the command line is refused (shell history / process list)", async () => {
    const h = mockIO();
    const code = await runAuthCommand(
      parseArgs(["auth", "login", "openai", "--with-key-stdin", "sk-leaked-key"]),
      h.io,
      manager,
      { registry, fetchFn: status(200) },
    );
    expect(code).toBe(2);
    expect(h.err()).toContain("Do not pass the API key as an argument");
    expect(await manager.resolve("openai")).toBeNull();
  });

  it("a rejected key (401) is reported and not saved; --no-verify skips the check", async () => {
    const h = mockIO("sk-test-bad-key-0002");
    const code = await runAuthCommand(
      parseArgs(["auth", "login", "openai", "--stdin"]),
      h.io,
      manager,
      { registry, fetchFn: status(401) },
    );
    expect(code).toBe(1);
    expect(h.err()).toContain("key rejected");
    expect(await manager.resolve("openai")).toBeNull();

    const fetchSpy = vi.fn(status(401));
    const h2 = mockIO("sk-test-unchecked-0003");
    const code2 = await runAuthCommand(
      parseArgs(["auth", "login", "openai", "--stdin", "--no-verify"]),
      h2.io,
      manager,
      { registry, fetchFn: fetchSpy as unknown as typeof fetch },
    );
    expect(code2).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("unknown provider ids are refused with a suggestion", async () => {
    const h = mockIO("k-123456789012");
    const code = await runAuthCommand(
      parseArgs(["auth", "login", "opneai", "--stdin"]),
      h.io,
      manager,
      { registry, fetchFn: status(200) },
    );
    expect(code).toBe(2);
    expect(h.err()).toContain("Did you mean 'openai'?");
  });

  it("logout --all clears keychain and file entries", async () => {
    await manager.store("openai", "sk-keychain-entry-1");
    await manager.store("google", "AIza-file-entry-22", { preferFile: true });
    const h = mockIO();
    const code = await runAuthCommand(parseArgs(["auth", "logout", "--all"]), h.io, manager);
    expect(code).toBe(0);
    expect(h.out()).toContain("1 keychain, 1 file");
    expect(keyring.dump()).toEqual({});
  });

  it("status says when the keychain is unavailable", async () => {
    keyring.isMockAvailable = false;
    const h = mockIO();
    await runAuthCommand(parseArgs(["auth", "status"]), h.io, manager);
    expect(h.out()).toContain("keychain unavailable — using ~/.rylow/credentials.json");
  });
});

describe("masked TTY prompt (P06-T14)", () => {
  function fakeTty() {
    const em = new EventEmitter() as EventEmitter & {
      isTTY: boolean;
      isRaw: boolean;
      setRawMode: (v: boolean) => void;
      resume: () => void;
      pause: () => void;
    };
    em.isTTY = true;
    em.isRaw = false;
    em.setRawMode = (v) => {
      em.isRaw = v;
    };
    em.resume = () => {};
    em.pause = () => {};
    return em;
  }

  it("echoes * per character, handles backspace, restores raw mode", async () => {
    const tty = fakeTty();
    let echoed = "";
    const p = readMaskedKey(
      tty as unknown as NodeJS.ReadStream,
      { write: (s) => (echoed += s) },
      "Key: ",
    );
    expect(tty.isRaw).toBe(true);
    tty.emit("data", Buffer.from("sk-abx"));
    tty.emit("data", Buffer.from("\u007fc\r"));
    expect(await p).toBe("sk-abc");
    expect(tty.isRaw).toBe(false);
    expect(echoed).not.toContain("sk-abc");
    expect(echoed.startsWith("Key: ******")).toBe(true);
  });

  it("Ctrl+C cancels", async () => {
    const tty = fakeTty();
    const p = readMaskedKey(tty as unknown as NodeJS.ReadStream, { write: () => true }, "Key: ");
    tty.emit("data", Buffer.from("sk\u0003"));
    await expect(p).rejects.toThrow("Login cancelled.");
    expect(tty.isRaw).toBe(false);
  });
});

describe("/logout never deletes the user's environment variables (P06-T14)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("keeps OPENAI_API_KEY in process.env and says so", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-users-own-env-key");
    const state = {
      model: "openai/gpt-6.2-sol",
      status: {},
      committedLines: [],
    } as unknown as InteractiveState;
    const res = await executeSlashCommand("/logout openai", state);
    expect(process.env.OPENAI_API_KEY).toBe("sk-users-own-env-key");
    expect(res.message).toContain("OPENAI_API_KEY is still set");
  });
});
