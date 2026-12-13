import { describe, expect, it } from "vitest";
import { executeReadArtifact, readArtifactInputSchema } from "../src/index.js";

describe("read_artifact (P07-T08)", () => {
  const id = `sha256:${"a".repeat(64)}`;
  const body = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join("\n");
  const ctx = {
    readArtifact: async (ref: string) => {
      if (ref !== id) throw new Error("missing");
      return Buffer.from(body);
    },
  };

  it("returns the requested line window", async () => {
    const res = await executeReadArtifact({ id, offset: 2500, limit: 2 }, ctx);
    expect(res.ok && res.data).toMatchObject({
      totalLines: 5000,
      startLine: 2500,
      endLine: 2501,
      content: "line 2499\nline 2500",
    });
  });

  it("reports an unknown artifact", async () => {
    const res = await executeReadArtifact({ id: `sha256:${"b".repeat(64)}` }, ctx);
    expect(res.code).toBe("NOT_FOUND");
  });

  it("only accepts sha256 ids (no path traversal)", () => {
    expect(readArtifactInputSchema.safeParse({ id: "../../etc/passwd" }).success).toBe(false);
  });
});
