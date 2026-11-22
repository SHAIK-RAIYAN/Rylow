import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { llamacppProvider } from "../../src/providers/llamacpp.js";
import { lmstudioProvider } from "../../src/providers/lmstudio.js";
import { convertOllamaTagToModelInfo, fetchOllamaModels } from "../../src/providers/ollama.js";
import { vllmProvider } from "../../src/providers/vllm.js";
import { ProviderRegistry } from "../../src/registry.js";

describe("Local Providers & Ollama /api/tags Discovery (M3-T10)", () => {
  describe("Local Provider Definitions", () => {
    it("configures llamacppProvider with port 8080 default", () => {
      expect(llamacppProvider.id).toBe("llamacpp");
      expect(llamacppProvider.family).toBe("openai-chat");
      expect(llamacppProvider.baseUrl).toBe("http://localhost:8080/v1");
      expect(llamacppProvider.authType).toBe("none");
      expect(llamacppProvider.apiKeyEnv).toBe("LLAMACPP_API_KEY");
      expect(llamacppProvider.quirks?.toolCallIdsMissing).toBe(true);
      expect(llamacppProvider.quirks?.streamUsage).toBe(false);
    });

    it("configures vllmProvider with port 8000 default", () => {
      expect(vllmProvider.id).toBe("vllm");
      expect(vllmProvider.family).toBe("openai-chat");
      expect(vllmProvider.baseUrl).toBe("http://localhost:8000/v1");
      expect(vllmProvider.authType).toBe("none");
      expect(vllmProvider.apiKeyEnv).toBe("VLLM_API_KEY");
      expect(vllmProvider.quirks?.toolCallIdsMissing).toBe(false);
      expect(vllmProvider.quirks?.streamUsage).toBe(true);
    });

    it("configures lmstudioProvider with port 1234 default", () => {
      expect(lmstudioProvider.id).toBe("lmstudio");
      expect(lmstudioProvider.family).toBe("openai-chat");
      expect(lmstudioProvider.baseUrl).toBe("http://localhost:1234/v1");
      expect(lmstudioProvider.authType).toBe("none");
      expect(lmstudioProvider.apiKeyEnv).toBe("LMSTUDIO_API_KEY");
      expect(lmstudioProvider.quirks?.toolCallIdsMissing).toBe(true);
      expect(lmstudioProvider.quirks?.streamUsage).toBe(false);
    });

    it("registers all local providers in ProviderRegistry", () => {
      const registry = new ProviderRegistry();
      expect(registry.has("ollama")).toBe(true);
      expect(registry.has("llamacpp")).toBe(true);
      expect(registry.has("vllm")).toBe(true);
      expect(registry.has("lmstudio")).toBe(true);
    });
  });

  describe("Ollama /api/tags Model Conversion", () => {
    it("converts tag with parameter size and quantization level into ModelInfo", () => {
      const tag = {
        name: "llama3.2:latest",
        model: "llama3.2:latest",
        modified_at: "2024-10-25T12:00:00Z",
        size: 2019393189,
        digest: "a80c4f17...",
        details: {
          parent_model: "",
          format: "gguf",
          family: "llama",
          families: ["llama"],
          parameter_size: "3.2B",
          quantization_level: "Q4_K_M",
        },
      };

      const modelInfo = convertOllamaTagToModelInfo(tag);

      expect(modelInfo.id).toBe("llama3.2:latest");
      expect(modelInfo.name).toBe("llama3.2:latest (3.2B, Q4_K_M)");
      expect(modelInfo.provider).toBe("ollama");
      expect(modelInfo.family).toBe("openai-chat");
      expect(modelInfo.tier).toBe("free");
      expect(modelInfo.caps.tools).toBe(true);
      expect(modelInfo.caps.parallelTools).toBe(false);
      expect(modelInfo.caps.reasoning).toBe(false);
      expect(modelInfo.cost).toEqual({ inputPerMillionUsd: 0, outputPerMillionUsd: 0 });
    });

    it("detects reasoning capabilities for DeepSeek R1 models", () => {
      const tag = {
        name: "deepseek-r1:7b",
        size: 4683075276,
        digest: "0a8c2669...",
        details: {
          parameter_size: "7B",
          quantization_level: "Q4_K_M",
        },
      };

      const modelInfo = convertOllamaTagToModelInfo(tag);
      expect(modelInfo.caps.reasoning).toBe(true);
      expect(modelInfo.caps.tools).toBe(true);
    });
  });

  describe("Ollama /api/tags Discovery with Recorded Fixture", () => {
    it("fetches and parses recorded /api/tags JSON fixture", async () => {
      const fixturePath = path.resolve(__dirname, "../../fixtures/ollama/tags.json");
      const fixtureData = fs.readFileSync(fixturePath, "utf-8");

      let requestedUrl = "";
      const mockFetch: typeof fetch = async (input) => {
        requestedUrl = String(input);
        return new Response(fixtureData, {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      };

      const models = await fetchOllamaModels("http://localhost:11434/v1", mockFetch);

      expect(requestedUrl).toBe("http://localhost:11434/api/tags");
      expect(models).toHaveLength(3);

      expect(models[0]?.id).toBe("llama3.2:latest");
      expect(models[0]?.name).toBe("llama3.2:latest (3.2B, Q4_K_M)");

      expect(models[1]?.id).toBe("deepseek-r1:7b");
      expect(models[1]?.caps.reasoning).toBe(true);

      expect(models[2]?.id).toBe("qwen2.5-coder:7b");
      expect(models[2]?.caps.tools).toBe(true);
    });

    it("handles server error responses cleanly", async () => {
      const mockFetch: typeof fetch = async () => {
        return new Response("Service Unavailable", { status: 503 });
      };

      await expect(fetchOllamaModels("http://localhost:11434", mockFetch)).rejects.toThrow(
        "HTTP 503",
      );
    });
  });
});
