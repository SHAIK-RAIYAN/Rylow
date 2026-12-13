import { describe, expect, it } from "vitest";
import { buildChildEnvironment, isSecretEnvVar } from "../src/runner.js";

describe("buildChildEnvironment allowlist (P02-T02)", () => {
  it("matches Windows env names case-insensitively and drops provider keys", () => {
    const env = buildChildEnvironment(undefined, undefined, {
      platform: "win32",
      baseEnv: {
        Path: "x",
        ComSpec: "y",
        ProgramFiles: "z",
        "ProgramFiles(x86)": "w",
        SystemRoot: "C:/Windows",
        OPENAI_API_KEY: "sk",
        RANDOM_UNLISTED: "nope",
      },
    });
    expect(env).toEqual({
      Path: "x",
      ComSpec: "y",
      ProgramFiles: "z",
      "ProgramFiles(x86)": "w",
      SystemRoot: "C:/Windows",
    });
  });

  it("keeps SSH_AUTH_SOCK and both proxy spellings on POSIX, compared exactly", () => {
    const env = buildChildEnvironment(undefined, undefined, {
      platform: "linux",
      baseEnv: {
        SSH_AUTH_SOCK: "/tmp/agent.sock",
        HTTPS_PROXY: "http://proxy:1",
        https_proxy: "http://proxy:2",
        JAVA_HOME: "/opt/jdk",
        Path: "wrong-case-on-posix",
        ANTHROPIC_API_KEY: "sk-ant",
      },
    });
    expect(env.SSH_AUTH_SOCK).toBe("/tmp/agent.sock");
    expect(env.HTTPS_PROXY).toBe("http://proxy:1");
    expect(env.https_proxy).toBe("http://proxy:2");
    expect(env.JAVA_HOME).toBe("/opt/jdk");
    expect(env.Path).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("never passes provider API keys, even via envPassthrough or a caller env", () => {
    const env = buildChildEnvironment(
      { OPENAI_API_KEY: "sk-custom", GROQ_API_KEY: "gsk" },
      ["OPENAI_API_KEY", "MISTRAL_API_KEY"],
      { platform: "linux", baseEnv: { OPENAI_API_KEY: "sk", MISTRAL_API_KEY: "m" } },
    );
    expect(env).toEqual({});
  });

  it("treats passthrough names case-insensitively on Windows", () => {
    const env = buildChildEnvironment(undefined, ["NPM_TOKEN"], {
      platform: "win32",
      baseEnv: { Npm_Token: "npm_x" },
    });
    expect(env.Npm_Token).toBe("npm_x");
  });

  it("does not create case-duplicate keys when a caller overrides PATH on Windows", () => {
    const env = buildChildEnvironment({ PATH: "override" }, undefined, {
      platform: "win32",
      baseEnv: { Path: "original" },
    });
    expect(env).toEqual({ PATH: "override" });
  });

  it("matches TOKEN only as a whole name segment", () => {
    expect(isSecretEnvVar("NPM_TOKEN")).toBe(true);
    expect(isSecretEnvVar("TOKEN")).toBe(true);
    expect(isSecretEnvVar("GH_TOKEN_FILE")).toBe(true);
    expect(isSecretEnvVar("TOKENIZERS_PARALLELISM")).toBe(false);
    expect(isSecretEnvVar("DB_PASSWORD")).toBe(true);
    expect(isSecretEnvVar("SSH_AUTH_SOCK")).toBe(false);
  });
});
