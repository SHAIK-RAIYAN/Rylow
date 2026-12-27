import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadNative, resolveNative, runtimeDir } from "../src/native.js";

describe("on-demand native runtime resolution", () => {
  let dir: string;
  const saved = process.env.RYLOW_VOICE_RUNTIME_DIR;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-native-"));
    process.env.RYLOW_VOICE_RUNTIME_DIR = dir;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.RYLOW_VOICE_RUNTIME_DIR;
    else process.env.RYLOW_VOICE_RUNTIME_DIR = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("defaults to <Rylow home>/voice-runtime and honors RYLOW_HOME and the override", () => {
    expect(runtimeDir({}, "/home/u")).toBe(path.join("/home/u", ".rylow", "voice-runtime"));
    expect(runtimeDir({ RYLOW_HOME: path.resolve("/x/rylow") }, "/home/u")).toBe(
      path.join(path.resolve("/x/rylow"), "voice-runtime"),
    );
    expect(runtimeDir({ RYLOW_VOICE_RUNTIME_DIR: dir })).toBe(path.resolve(dir));
  });

  it("loads a module installed in the runtime directory", () => {
    const mod = path.join(dir, "node_modules", "fake-native-xyz");
    fs.mkdirSync(mod, { recursive: true });
    fs.writeFileSync(path.join(mod, "package.json"), '{"name":"fake-native-xyz","main":"i.js"}');
    fs.writeFileSync(path.join(mod, "i.js"), "module.exports = { hello: 'prefix' };");
    expect(resolveNative("fake-native-xyz")).toContain("fake-native-xyz");
    expect(loadNative<{ hello: string }>("fake-native-xyz").hello).toBe("prefix");
  });

  it("falls back to the normal lookup (dev installs) and reports a missing module", () => {
    expect(resolveNative("vitest")).toBeDefined();
    expect(resolveNative("definitely-not-installed-xyz")).toBeUndefined();
    expect(() => loadNative("definitely-not-installed-xyz")).toThrow();
  });
});
