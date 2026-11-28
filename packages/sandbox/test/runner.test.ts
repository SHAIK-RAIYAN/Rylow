import * as os from "node:os";
import { describe, expect, it } from "vitest";
import {
  buildChildEnvironment,
  isSecretEnvVar,
  runProcess,
  stripAnsi,
  truncateOutput,
} from "../src/runner.js";

describe("ProcessRunner (M1-T13 — Confinement & Safety)", () => {
  const workspaceRoot = os.tmpdir();

  describe("Environment Allowlist & Secret Isolation", () => {
    it("detects secret environment variables reliably", () => {
      expect(isSecretEnvVar("OPENAI_API_KEY")).toBe(true);
      expect(isSecretEnvVar("ANTHROPIC_API_KEY")).toBe(true);
      expect(isSecretEnvVar("GEMINI_API_KEY")).toBe(true);
      expect(isSecretEnvVar("DEEPSEEK_API_KEY")).toBe(true);
      expect(isSecretEnvVar("AWS_SECRET_ACCESS_KEY")).toBe(true);
      expect(isSecretEnvVar("GITHUB_TOKEN")).toBe(true);
      expect(isSecretEnvVar("DATABASE_PASSWORD_SECRET")).toBe(true);

      // Safe non-secret variables (and tightened token boundary check)
      expect(isSecretEnvVar("PATH")).toBe(false);
      expect(isSecretEnvVar("HOME")).toBe(false);
      expect(isSecretEnvVar("USERPROFILE")).toBe(false);
      expect(isSecretEnvVar("NODE_ENV")).toBe(false);
      expect(isSecretEnvVar("TOKENIZER_MODE")).toBe(false);
    });

    it("keeps mixed-case Windows system vars and drops provider keys on win32", () => {
      const childEnv = buildChildEnvironment(
        undefined,
        undefined,
        {
          Path: "C:\\Windows\\System32",
          ComSpec: "C:\\Windows\\System32\\cmd.exe",
          ProgramFiles: "C:\\Program Files",
          OPENAI_API_KEY: "sk-secret",
          DASHSCOPE_API_KEY: "sk-qwen",
        },
        "win32",
      );

      expect(childEnv.Path).toBe("C:\\Windows\\System32");
      expect(childEnv.ComSpec).toBe("C:\\Windows\\System32\\cmd.exe");
      expect(childEnv.ProgramFiles).toBe("C:\\Program Files");
      expect(childEnv.OPENAI_API_KEY).toBeUndefined();
      expect(childEnv.DASHSCOPE_API_KEY).toBeUndefined();
    });

    it("keeps SSH_AUTH_SOCK and drops secrets on POSIX", () => {
      const childEnv = buildChildEnvironment(
        undefined,
        undefined,
        {
          PATH: "/usr/bin",
          SSH_AUTH_SOCK: "/tmp/ssh-agent.sock",
          http_proxy: "http://127.0.0.1:8080",
          OPENAI_API_KEY: "sk-secret",
          GITHUB_TOKEN: "ghp-secret",
        },
        "linux",
      );

      expect(childEnv.SSH_AUTH_SOCK).toBe("/tmp/ssh-agent.sock");
      expect(childEnv.http_proxy).toBe("http://127.0.0.1:8080");
      expect(childEnv.OPENAI_API_KEY).toBeUndefined();
      expect(childEnv.GITHUB_TOKEN).toBeUndefined();
    });

    it("never passes provider keys or secrets to child processes by default", () => {
      // Mock parent environment with secrets
      const prevOpenAi = process.env.OPENAI_API_KEY;
      const prevAws = process.env.AWS_SECRET_KEY;
      try {
        process.env.OPENAI_API_KEY = "sk-fake-secret-key-12345";
        process.env.AWS_SECRET_KEY = "aws-secret-test";

        const childEnv = buildChildEnvironment({
          MY_CUSTOM_VAR: "custom_value",
          ANOTHER_SECRET_TOKEN: "should_be_stripped",
        });

        expect(childEnv.OPENAI_API_KEY).toBeUndefined();
        expect(childEnv.AWS_SECRET_KEY).toBeUndefined();
        expect(childEnv.ANOTHER_SECRET_TOKEN).toBeUndefined();
        expect(childEnv.MY_CUSTOM_VAR).toBe("custom_value");
      } finally {
        if (prevOpenAi !== undefined) {
          process.env.OPENAI_API_KEY = prevOpenAi;
        } else {
          delete process.env.OPENAI_API_KEY;
        }
        if (prevAws !== undefined) {
          process.env.AWS_SECRET_KEY = prevAws;
        } else {
          delete process.env.AWS_SECRET_KEY;
        }
      }
    });

    it("allows passing specific variables when explicitly declared in envPassthrough", () => {
      const prevGh = process.env.GITHUB_TOKEN;
      try {
        process.env.GITHUB_TOKEN = "ghp_allowed_token";
        const childEnv = buildChildEnvironment(
          {},
          ["GITHUB_TOKEN"], // explicitly passed through
        );
        expect(childEnv.GITHUB_TOKEN).toBe("ghp_allowed_token");
      } finally {
        if (prevGh !== undefined) {
          process.env.GITHUB_TOKEN = prevGh;
        } else {
          delete process.env.GITHUB_TOKEN;
        }
      }
    });
  });

  describe("Output Capping & ANSI Stripping", () => {
    it("strips ANSI escape sequences", () => {
      const raw = "\u001b[31mRed text\u001b[0m and \u001b[32mgreen text\u001b[0m";
      expect(stripAnsi(raw)).toBe("Red text and green text");
    });

    it("truncates large output preserving head (30%) and tail (70%)", () => {
      const longOutput = "H".repeat(100) + "M".repeat(500) + "T".repeat(100);
      const { text, truncated } = truncateOutput(longOutput, 50);

      expect(truncated).toBe(true);
      expect(text).toContain("[... truncated");
      expect(text.startsWith("H")).toBe(true);
      expect(text.endsWith("T")).toBe(true);
    });
  });

  describe("Process Execution & Confinement", () => {
    it("executes simple commands and returns exitCode as data", async () => {
      const res = await runProcess({
        command: ["node", "-e", 'console.log("runner works"); process.exit(42);'],
        workspaceRoot,
      });

      expect(res.ok).toBe(true);
      expect(res.exitCode).toBe(42);
      expect(res.stdout).toContain("runner works");
      expect(res.timedOut).toBe(false);
    });

    it("enforces cwd jail and rejects paths outside workspace", async () => {
      const res = await runProcess({
        command: ["node", "-v"],
        cwd: "../../../outside",
        workspaceRoot,
      });

      expect(res.ok).toBe(false);
      expect(res.code).toBe("CWD_OUTSIDE_WORKSPACE");
    });

    it("terminates processes that exceed timeout", async () => {
      const res = await runProcess({
        command: ["node", "-e", "setTimeout(() => {}, 60000);"],
        workspaceRoot,
        timeoutMs: 300, // 300 ms timeout
      });

      expect(res.ok).toBe(false);
      expect(res.timedOut).toBe(true);
      expect(res.exitCode).toBeNull();
      expect(res.code).toBe("COMMAND_TIMEOUT");
    });

    it("bounds multi-megabyte streaming output to 30KB cap and marks truncated", async () => {
      const res = await runProcess({
        command: ["node", "-e", "for(let i=0;i<200;i++)process.stdout.write('x'.repeat(1e5))"],
        workspaceRoot,
      });

      const cap = 30 * 1024;
      expect(res.ok).toBe(true);
      expect(res.truncated).toBe(true);
      expect(res.stdout.length).toBeLessThanOrEqual(cap + 200);
      expect(res.stdout).toContain("bytes omitted");
    });

    it("decodes split multi-byte UTF-8 sequences cleanly via StringDecoder", async () => {
      const streamed: string[] = [];
      const res = await runProcess({
        command: [
          "node",
          "-e",
          "process.stdout.write(Buffer.from([0xe2]));setTimeout(()=>process.stdout.write(Buffer.from([0x9c,0x93])),50)",
        ],
        workspaceRoot,
        onOutput: (stream, text) => {
          if (stream === "stdout") streamed.push(text);
        },
      });

      expect(res.ok).toBe(true);
      expect(res.stdout).toBe("✓");
      expect(streamed.join("")).toBe("✓");
    });

    it("returns aborted immediately when AbortSignal is already aborted", async () => {
      const ac = new AbortController();
      ac.abort();
      const res = await runProcess({
        command: ["node", "-e", "console.log('never')"],
        workspaceRoot,
        signal: ac.signal,
      });

      expect(res.ok).toBe(false);
      expect(res.code).toBe("ABORTED");
      expect(res.stdout).toBe("");
    });
  });
});
