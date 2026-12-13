import { describe, expect, it } from "vitest";
import {
  generateProviderMatrix,
  resolveOutputPath,
} from "../../../scripts/gen-provider-matrix.mjs";

describe("Generate Provider Matrix from catalog (M3-T15)", () => {
  it("generates markdown containing first-party, aggregator, and local provider tables", () => {
    const markdown = generateProviderMatrix();

    expect(typeof markdown).toBe("string");
    expect(markdown).toContain("# Provider Matrix (Generated)");
    expect(markdown).toContain("## 1. Hosted First-Party Providers");
    expect(markdown).toContain("## 2. Inference Hosts and Aggregators");
    expect(markdown).toContain("## 3. Local Inference");
    expect(markdown).toContain("## 4. Models Catalog Summary");

    // Check first-party entries
    expect(markdown).toContain("`openai`");
    expect(markdown).toContain("`anthropic`");
    expect(markdown).toContain("`google`");
    expect(markdown).toContain("`xai`");
    expect(markdown).toContain("`deepseek`");

    // Check aggregators
    expect(markdown).toContain("`openrouter`");
    expect(markdown).toContain("`groq`");

    // Check local inference
    expect(markdown).toContain("`ollama`");
    expect(markdown).toContain("`llamacpp`");
    expect(markdown).toContain("`vllm`");
    expect(markdown).toContain("`lmstudio`");
    expect(markdown).toContain("--jinja");
  });

  it("handles custom seed data properly", () => {
    const customData = {
      version: 1,
      updatedAt: "2026-11-20T12:00:00.000Z",
      models: [
        {
          id: "custom-model",
          ref: "openai/custom-model",
          provider: "openai",
          caps: { tools: true, streaming: true, reasoning: true, vision: true },
        },
      ],
    };

    const markdown = generateProviderMatrix({ seedData: customData });
    expect(markdown).toContain("2026-11-20");
    expect(markdown).toContain("total 1 catalog models across 1 providers");
    expect(markdown).toContain("`openai/custom-model`");
  });

  it("never targets argv[0] when --output is absent (P01-T09)", () => {
    const argv = ["/usr/bin/node", "scripts/gen-provider-matrix.mjs", "--write"];
    const out = resolveOutputPath(argv);
    expect(out).not.toBe(argv[0]);
    expect(out.endsWith("PROVIDER_MATRIX.md")).toBe(true);
    expect(resolveOutputPath([...argv, "--output", "x.md"])).toBe("x.md");
    expect(resolveOutputPath([...argv, "--output"]).endsWith("PROVIDER_MATRIX.md")).toBe(true);
  });
});
