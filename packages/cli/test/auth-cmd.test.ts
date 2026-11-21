import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import { CredentialManager, MockKeyringAdapter } from "@rylow/ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseArgs } from "../src/args.js";
import { runAuthCommand } from "../src/commands/auth.js";

function createMockIO(stdinData?: string) {
  let stdoutData = "";
  let stderrData = "";

  const stdout = {
    write: (chunk: string | Uint8Array) => {
      stdoutData += chunk.toString();
      return true;
    },
  } as unknown as NodeJS.WriteStream;

  const stderr = {
    write: (chunk: string | Uint8Array) => {
      stderrData += chunk.toString();
      return true;
    },
  } as unknown as NodeJS.WriteStream;

  const stdin = (stdinData !== undefined
    ? Readable.from([stdinData])
    : Readable.from([])) as unknown as NodeJS.ReadableStream;

  return {
    io: { stdout, stderr, stdin },
    getStdout: () => stdoutData,
    getStderr: () => stderrData,
  };
}

describe("CLI Auth Command (M1-T15 — rylow auth)", () => {
  let tmpDir: string;
  let credPath: string;
  let mockKeyring: MockKeyringAdapter;
  let manager: CredentialManager;

  beforeEach(async () => {
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "rylow-cli-auth-"));
    credPath = path.join(tmpDir, "credentials.json");
    mockKeyring = new MockKeyringAdapter();
    manager = new CredentialManager({
      credentialsPath: credPath,
      keyring: mockKeyring,
    });
    delete process.env.OPENAI_API_KEY;
  });

  afterEach(async () => {
    delete process.env.OPENAI_API_KEY;
    try {
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("shows help text on 'rylow auth --help'", async () => {
    const { io, getStdout } = createMockIO();
    const args = parseArgs(["auth", "--help"]);

    const code = await runAuthCommand(args, io, manager);
    expect(code).toBe(0);
    expect(getStdout()).toContain("rylow auth");
    expect(getStdout()).toContain("status");
    expect(getStdout()).toContain("login");
    expect(getStdout()).toContain("logout");
  });

  it("reports 'status' as JSON and plain text", async () => {
    await manager.store("openai", "sk-proj-test12345678");

    // Plain text status
    const { io: io1, getStdout: getStdout1 } = createMockIO();
    const args1 = parseArgs(["auth", "status"]);
    const code1 = await runAuthCommand(args1, io1, manager);
    expect(code1).toBe(0);
    expect(getStdout1()).toContain("openai");
    expect(getStdout1()).toContain("[OK]");
    expect(getStdout1()).toContain("...5678");

    // JSON status
    const { io: io2, getStdout: getStdout2 } = createMockIO();
    const args2 = parseArgs(["auth", "status", "--json"]);
    const code2 = await runAuthCommand(args2, io2, manager);
    expect(code2).toBe(0);
    const parsed = JSON.parse(getStdout2());
    expect(Array.isArray(parsed)).toBe(true);
    const openaiStatus = parsed.find((p: { providerId: string }) => p.providerId === "openai");
    expect(openaiStatus?.hasCredential).toBe(true);
    expect(openaiStatus?.fingerprint).toBe("...5678");
  });

  it("exits with 1 when targeted provider has no credential", async () => {
    const { io, getStdout } = createMockIO();
    const args = parseArgs(["auth", "status", "anthropic"]);
    const code = await runAuthCommand(args, io, manager);

    expect(code).toBe(1);
    expect(getStdout()).toContain("anthropic");
    expect(getStdout()).toContain("[MISSING]");
  });

  it("stores API key securely via 'rylow auth login --stdin'", async () => {
    const { io, getStdout } = createMockIO("sk-ant-test-stdin-secret-key-1234\n");
    const args = parseArgs(["auth", "login", "anthropic", "--stdin"]);

    const code = await runAuthCommand(args, io, manager);
    expect(code).toBe(0);
    expect(getStdout()).toContain("Successfully saved credential");
    expect(getStdout()).toContain("...1234");

    // Verify stored
    const resolved = await manager.resolve("anthropic");
    expect(resolved?.value).toBe("sk-ant-test-stdin-secret-key-1234");
  });

  it("removes credentials via 'rylow auth logout' and reminds user if env var is still set", async () => {
    await manager.store("openai", "sk-to-be-removed");
    process.env.OPENAI_API_KEY = "sk-persisted-env-var";

    const { io, getStdout } = createMockIO();
    const args = parseArgs(["auth", "logout", "openai"]);

    const code = await runAuthCommand(args, io, manager);
    expect(code).toBe(0);
    expect(getStdout()).toContain("Credential removed for provider 'openai'");
    expect(getStdout()).toContain("Note: Environment variable OPENAI_API_KEY is still set");

    // Stored credential in manager should be deleted, but env var still resolves
    const resolved = await manager.resolve("openai");
    expect(resolved?.source).toBe("env");
  });
});
