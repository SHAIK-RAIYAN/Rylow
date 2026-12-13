import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, ModelInfo, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  collectReviewDiff,
  createModelReviewer,
  fitDiff,
  formatReviewReport,
  parseReviewAnswer,
  runMultiModelReview,
} from "../src/review/index.js";

const MODEL: ModelInfo = {
  id: "mock/model",
  ref: "mock/model",
  name: "mock",
  provider: "mock",
  family: "openai-chat",
  contextWindow: 100000,
  maxOutput: 8000,
  caps: { tools: true, parallelTools: true, reasoning: false },
};

/** Scripted model: returns the given text for every request and records the requests. */
class TextClient implements ModelClient {
  readonly requests: NormalizedRequest[] = [];
  constructor(private readonly answers: string[]) {}
  async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
    const text = this.answers[this.requests.length] ?? this.answers.at(-1) ?? "";
    this.requests.push(req);
    yield { type: "start", model: req.model.id };
    yield { type: "text.delta", text };
    yield { type: "usage", usage: { inputTokens: 120, outputTokens: 30 } };
    yield {
      type: "end",
      stopReason: "end_turn",
      message: { role: "assistant", content: [{ type: "text", text }] },
    };
  }
  prompt(i = 0): string {
    const msg = this.requests[i]?.messages[0]?.content[0];
    return msg && msg.type === "text" ? msg.text : "";
  }
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "ignore"] }).toString();

describe("real /review diff and reviewer (P11-T06)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-review-real-"));
    git(dir, "init", "-q");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "t");
    git(dir, "config", "core.autocrlf", "false");
    await fs.writeFile(path.join(dir, "a.ts"), "export const a = 1;\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "init", "--no-gpg-sign");
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("the diff has tracked changes AND untracked files, but never secret files", async () => {
    await fs.writeFile(path.join(dir, "a.ts"), "export const a = 2;\n");
    await fs.writeFile(path.join(dir, "new file.ts"), "export const fresh = true;\n");
    await fs.writeFile(path.join(dir, ".env"), "API_KEY=sk-live-secret-value-123456\n");
    const diff = await collectReviewDiff(dir);
    expect(diff).toContain("+export const a = 2;");
    expect(diff).toContain("-export const a = 1;");
    expect(diff).toContain("new file.ts");
    expect(diff).toContain("+export const fresh = true;");
    expect(diff).not.toContain("sk-live-secret-value");
    expect(diff).not.toContain(".env");
  });

  it("a clean tree gives an empty diff, a non-repo throws instead of reading as clean", async () => {
    expect((await collectReviewDiff(dir)).trim()).toBe("");
    const plain = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-review-nogit-"));
    try {
      await expect(collectReviewDiff(plain)).rejects.toThrow(/git/);
    } finally {
      await fs.rm(plain, { recursive: true, force: true });
    }
  });

  it("works in a repository with no commit yet", async () => {
    const fresh = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-review-nocommit-"));
    try {
      git(fresh, "init", "-q");
      await fs.writeFile(path.join(fresh, "x.ts"), "export const x = 1;\n");
      expect(await collectReviewDiff(fresh)).toContain("+export const x = 1;");
    } finally {
      await fs.rm(fresh, { recursive: true, force: true });
    }
  });

  it("a scripted model's finding shows up in the report with path:line", async () => {
    await fs.writeFile(path.join(dir, "a.ts"), "export const a = 2;\nexport const b = a / 0;\n");
    const client = new TextClient([
      JSON.stringify({
        summary: "One bug.",
        findings: [
          {
            severity: "critical",
            file: "a.ts",
            line: 2,
            claim: "Division by zero produces Infinity",
            evidence: "a / 0",
          },
        ],
      }),
    ]);
    const result = await runMultiModelReview({
      workspaceRoot: dir,
      models: ["mock/model"],
      reviewerFn: createModelReviewer({ modelClient: client, modelInfoFor: () => MODEL }),
    });
    const report = formatReviewReport(result);
    expect(report).toContain("a.ts:2");
    expect(report).toContain("Division by zero produces Infinity");
    expect(report).toContain("CRITICAL");
    expect(client.requests).toHaveLength(1);
    expect(client.requests[0]?.toolChoice).toBe("none");
    expect(client.requests[0]?.system[0]?.text).toContain("ONLY the diff");
    expect(client.prompt()).toContain("a / 0");
  });

  it("with nothing to review the report says so and no model is called", async () => {
    const client = new TextClient(["{}"]);
    const result = await runMultiModelReview({
      workspaceRoot: dir,
      models: ["mock/model"],
      reviewerFn: createModelReviewer({ modelClient: client, modelInfoFor: () => MODEL }),
    });
    expect(formatReviewReport(result)).toContain("No changes to review");
    expect(client.requests).toHaveLength(0);
  });

  it("an unparseable answer is a failed review, never a clean one", async () => {
    await fs.writeFile(path.join(dir, "a.ts"), "export const a = 3;\n");
    const client = new TextClient(["Looks fine to me!"]);
    const result = await runMultiModelReview({
      workspaceRoot: dir,
      models: ["mock/model"],
      reviewerFn: createModelReviewer({ modelClient: client, modelInfoFor: () => MODEL }),
    });
    const report = formatReviewReport(result);
    expect(report).toContain("Review failed");
    expect(report).not.toContain("No issues");
  });

  it("an unknown model fails that reviewer clearly", async () => {
    await fs.writeFile(path.join(dir, "a.ts"), "export const a = 4;\n");
    const result = await runMultiModelReview({
      workspaceRoot: dir,
      models: ["nonsense"],
      reviewerFn: createModelReviewer({
        modelClient: new TextClient(["{}"]),
        modelInfoFor: () => undefined,
      }),
    });
    expect(formatReviewReport(result)).toContain("Unknown review model 'nonsense'");
  });

  it("asks before spending on several models and runs once confirmed", async () => {
    const client = new TextClient([JSON.stringify({ summary: "ok", findings: [] })]);
    const reviewerFn = createModelReviewer({ modelClient: client, modelInfoFor: () => MODEL });
    const options = {
      workspaceRoot: dir,
      models: ["mock/a", "mock/b"],
      diff: "diff --git a/a.ts b/a.ts\n+++ b/a.ts\n+x\n",
      confirmAboveUsd: 0,
      reviewerFn,
    };
    const asked = await runMultiModelReview(options);
    expect(asked.error).toBe("NEEDS_CONFIRMATION");
    expect(client.requests).toHaveLength(0);
    expect(formatReviewReport(asked)).toContain("--yes");
    const ran = await runMultiModelReview({ ...options, confirmed: true });
    expect(ran.error).toBeUndefined();
    expect(client.requests).toHaveLength(2);
  });

  it("parseReviewAnswer reads JSON from prose, drops malformed findings and rejects non-reviews", () => {
    const parsed = parseReviewAnswer(
      'Here you go: {"summary":"s","findings":[{"severity":"bogus","file":".\\\\src\\\\x.ts","line":"7","claim":"c","evidence":"e"},{"file":"y.ts"}]}',
    );
    expect(parsed?.dropped).toBe(1);
    expect(parsed?.findings).toEqual([
      { severity: "warning", file: "src/x.ts", line: 7, claim: "c", evidence: "e" },
    ]);
    expect(parseReviewAnswer("no json here")).toBeUndefined();
    expect(parseReviewAnswer('{"nothing":true}')).toBeUndefined();
  });

  it("fitDiff keeps whole file sections and names what it left out", () => {
    const a = `diff --git a/a.ts b/a.ts\n${"+a\n".repeat(10)}`;
    const b = `diff --git a/b.ts b/b.ts\n${"+b\n".repeat(10)}`;
    const fitted = fitDiff(a + b, a.length + 5);
    expect(fitted.text).toBe(a);
    expect(fitted.omittedFiles).toEqual(["b.ts"]);
    expect(fitDiff(a, 1000).omittedFiles).toEqual([]);
  });
});
