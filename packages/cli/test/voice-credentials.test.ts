import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { CredentialManager, MockKeyringAdapter } from "@rylow/ai";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEEPGRAM_CREDENTIAL_ID,
  deepgramKeyState,
  removeDeepgramKey,
  saveDeepgramKey,
  voiceCredentialProvider,
} from "../src/interactive/voice/credentials.js";

describe("Deepgram key storage", () => {
  const dirs: string[] = [];
  const saved = process.env.DEEPGRAM_API_KEY;
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
    if (saved === undefined) delete process.env.DEEPGRAM_API_KEY;
    else process.env.DEEPGRAM_API_KEY = saved;
  });
  function manager(keyring = new MockKeyringAdapter()) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-vcred-"));
    dirs.push(dir);
    return {
      mgr: new CredentialManager({ keyring, credentialsPath: path.join(dir, "credentials.json") }),
      keyring,
      dir,
    };
  }

  it("is its own credential, under a voice-specific id, not an LLM provider's", async () => {
    delete process.env.DEEPGRAM_API_KEY;
    const { mgr, keyring } = manager();
    expect(await deepgramKeyState(mgr)).toBe("not set");
    await saveDeepgramKey("dg-test-key-0123456789", mgr);
    expect(DEEPGRAM_CREDENTIAL_ID).toBe("voice-deepgram");
    expect(await keyring.getPassword("rylow", "provider:voice-deepgram:default")).toBe(
      "dg-test-key-0123456789",
    );
    expect(await deepgramKeyState(mgr)).toBe("connected");
    expect(await voiceCredentialProvider(mgr)("deepgram")).toBe("dg-test-key-0123456789");
    // No LLM provider id resolves to it, and other voice engines get nothing.
    expect(await mgr.resolve("openai")).toBeNull();
    expect(await voiceCredentialProvider(mgr)("elevenlabs")).toBeUndefined();
  });

  it("falls back to the 0600 credentials file when there is no keychain", async () => {
    delete process.env.DEEPGRAM_API_KEY;
    const unavailable = new MockKeyringAdapter();
    unavailable.isAvailable = async () => false;
    const { mgr, dir } = manager(unavailable);
    await saveDeepgramKey("dg-file-key-0123456789", mgr);
    const raw = fs.readFileSync(path.join(dir, "credentials.json"), "utf8");
    expect(raw).toContain("provider:voice-deepgram:default");
    expect(await voiceCredentialProvider(mgr)("deepgram")).toBe("dg-file-key-0123456789");
  });

  it("DEEPGRAM_API_KEY in the environment counts and says so", async () => {
    const { mgr } = manager();
    process.env.DEEPGRAM_API_KEY = "dg-env-key-0123456789";
    expect(await deepgramKeyState(mgr)).toBe("env");
    expect(await voiceCredentialProvider(mgr)("deepgram")).toBe("dg-env-key-0123456789");
  });

  it("can be removed", async () => {
    delete process.env.DEEPGRAM_API_KEY;
    const { mgr } = manager();
    await saveDeepgramKey("dg-gone-0123456789", mgr);
    await removeDeepgramKey(mgr);
    expect(await deepgramKeyState(mgr)).toBe("not set");
  });
});
