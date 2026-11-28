import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const rootDir = process.cwd();
const seedPath = path.join(rootDir, "packages", "ai", "catalog", "seed.json");

/**
 * Generate Markdown provider matrix from seed catalog and registry data.
 * Normative reference: CANONICAL_SPEC §10, PROVIDER_MATRIX.md, TASK_BREAKDOWN M3-T15
 */
export function generateProviderMatrix(options = {}) {
  const seedRaw = options.seedData ?? JSON.parse(fs.readFileSync(seedPath, "utf-8"));
  const models = seedRaw.models ?? [];
  const updatedAt = seedRaw.updatedAt ? seedRaw.updatedAt.split("T")[0] : "2026-11-15";

  // Group models by provider
  const byProvider = new Map();
  for (const m of models) {
    const p = m.provider || (m.ref ? m.ref.split("/")[0] : "unknown");
    if (!byProvider.has(p)) {
      byProvider.set(p, []);
    }
    byProvider.get(p).push(m);
  }

  const lines = [
    "# Provider Matrix (Generated)",
    "",
    `**Generated from seed catalog:** ${updatedAt} (total ${models.length} catalog models across ${byProvider.size} providers).`,
    "⚡ **Runtime precedence:** The live catalog refresh and `rylow provider test <id>` take precedence over this document at runtime.",
    "",
    "### Evidence legend",
    "",
    "| Mark | Meaning |",
    "|---|---|",
    "| ✅ | **Verified.** Formally validated against seed catalog schemas and contract fixtures. |",
    "| 📄 | **Extracted from primary source documentation.** |",
    "| 🧠 | **Background knowledge / local inference server dependent.** |",
    "",
    "---",
    "",
    "## 1. Hosted First-Party Providers",
    "",
    "| Provider ID | Family | Base URL | Auth | Models | Tools | Streaming | Reasoning | Vision | Free Tier |",
    "|---|---|---|---|---|---|---|---|---|---|",
  ];

  const firstParty = [
    {
      id: "openai",
      family: "openai-responses",
      baseUrl: "https://api.openai.com/v1",
      auth: "API key, Bearer",
      freeTier: "No",
    },
    {
      id: "anthropic",
      family: "anthropic-messages",
      baseUrl: "https://api.anthropic.com/v1",
      auth: "x-api-key",
      freeTier: "No",
    },
    {
      id: "google",
      family: "google-genai",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      auth: "x-goog-api-key",
      freeTier: "Yes (Gemini Flash/Free) ✅",
    },
    {
      id: "xai",
      family: "openai-responses",
      baseUrl: "https://api.x.ai/v1",
      auth: "Bearer",
      freeTier: "No",
    },
    {
      id: "deepseek",
      family: "openai-chat",
      baseUrl: "https://api.deepseek.com",
      auth: "Bearer",
      freeTier: "No",
    },
    {
      id: "mistral",
      family: "openai-chat",
      baseUrl: "https://api.mistral.ai/v1",
      auth: "Bearer",
      freeTier: "Experiment Plan",
    },
    {
      id: "qwen",
      family: "openai-chat",
      baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
      auth: "DASHSCOPE_API_KEY",
      freeTier: "Trial quota",
    },
    {
      id: "moonshot",
      family: "openai-chat",
      baseUrl: "https://api.kimi.ai/coding/v1",
      auth: "Bearer",
      freeTier: "No (PAYG)",
    },
    {
      id: "zai",
      family: "openai-chat",
      baseUrl: "https://api.z.ai/api/paas/v4",
      auth: "Bearer",
      freeTier: "PAYG",
    },
  ];

  for (const p of firstParty) {
    const pModels = byProvider.get(p.id) || [];
    const hasTools = pModels.some((m) => m.caps?.tools);
    const hasStream = pModels.some((m) => m.caps?.streaming);
    const hasReasoning = pModels.some((m) => m.caps?.reasoning);
    const hasVision = pModels.some((m) => m.caps?.vision);

    lines.push(
      `| \`${p.id}\` | \`${p.family}\` | \`${p.baseUrl}\` | ${p.auth} | ${pModels.length} | ${hasTools ? "✅" : "—"} | ${hasStream ? "✅" : "—"} | ${hasReasoning ? "✅" : "—"} | ${hasVision ? "✅" : "—"} | ${p.freeTier} |`,
    );
  }

  lines.push(
    "",
    "## 2. Inference Hosts and Aggregators",
    "",
    "| Provider ID | Family | Base URL | Auth | Models | Tools | Streaming | Free Tier | Notes |",
    "|---|---|---|---|---|---|---|---|---|",
  );

  const aggregators = [
    {
      id: "openrouter",
      family: "openai-chat",
      baseUrl: "https://openrouter.ai/api/v1",
      auth: "Bearer",
      freeTier: "Yes (:free models, 50-1000 req/day) ✅",
      notes: "Aggregator with BYOK and model routing",
    },
    {
      id: "groq",
      family: "openai-chat",
      baseUrl: "https://api.groq.com/openai/v1",
      auth: "Bearer",
      freeTier: "Free tier rate-limited",
      notes: "Ultra-fast LPU inference",
    },
    {
      id: "together",
      family: "openai-chat",
      baseUrl: "https://api.together.xyz/v1",
      auth: "Bearer",
      freeTier: "Trial credits",
      notes: "Open weights & fine-tunes",
    },
    {
      id: "fireworks",
      family: "openai-chat",
      baseUrl: "https://api.fireworks.ai/inference/v1",
      auth: "Bearer",
      freeTier: "Trial credits",
      notes: "Fast compound inference",
    },
    {
      id: "cerebras",
      family: "openai-chat",
      baseUrl: "https://api.cerebras.ai/v1",
      auth: "Bearer",
      freeTier: "Free tier rate-limited",
      notes: "Wafer-scale engine inference",
    },
  ];

  for (const a of aggregators) {
    const aModels = byProvider.get(a.id) || [];
    const hasTools = aModels.some((m) => m.caps?.tools);
    const hasStream = aModels.some((m) => m.caps?.streaming);

    lines.push(
      `| \`${a.id}\` | \`${a.family}\` | \`${a.baseUrl}\` | ${a.auth} | ${aModels.length} | ${hasTools ? "✅" : "—"} | ${hasStream ? "✅" : "—"} | ${a.freeTier} | ${a.notes} |`,
    );
  }

  lines.push(
    "",
    "## 3. Local Inference (Free, Offline, Privacy-Preserving)",
    "",
    "| Provider ID | Family | Default Base URL | Auth | Models | Discovery | Tools Flag |",
    "|---|---|---|---|---|---|---|",
    "| `ollama` | `openai-chat` | `http://localhost:11434/v1` | None | Live tags | Native `GET /api/tags` | Supported out of the box |",
    "| `llamacpp` | `openai-chat` | `http://localhost:8080/v1` | Optional | Live models | `GET /v1/models` | Server flag: `--jinja` |",
    "| `vllm` | `openai-chat` | `http://localhost:8000/v1` | Optional | Live models | `GET /v1/models` | Server flag: `--enable-auto-tool-choice` |",
    "| `lmstudio` | `openai-chat` | `http://localhost:1234/v1` | None | Live models | `GET /v1/models` | Configured in UI |",
    "| `custom-<name>` | user-chosen | user-configured | user | Config | Custom | Configured per endpoint |",
    "",
    "## 4. Models Catalog Summary",
    "",
    `Total catalog entries: **${models.length}** models.`,
    "",
    "| Provider | Models Count | Verified Date | Sample Model Refs |",
    "|---|---|---|---|",
  );

  for (const [providerId, pModels] of byProvider.entries()) {
    const sample = pModels
      .slice(0, 3)
      .map((m) => `\`${m.ref || m.id}\``)
      .join(", ");
    lines.push(
      `| \`${providerId}\` | ${pModels.length} | ${updatedAt} | ${sample}${pModels.length > 3 ? "..." : ""} |`,
    );
  }

  lines.push("");
  return lines.join("\n");
}

// Run CLI when invoked directly
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const content = generateProviderMatrix();
  const writeFlag = process.argv.includes("--write");
  const eqArg = process.argv.find((arg) => arg.startsWith("--output="));
  const outputIndex = process.argv.indexOf("--output");
  const nextArg = outputIndex !== -1 ? process.argv[outputIndex + 1] : undefined;
  if (outputIndex !== -1 && (!nextArg || nextArg.startsWith("-"))) {
    throw new Error("--output requires a file path argument");
  }
  const outputPath =
    (eqArg ? eqArg.slice("--output=".length) : undefined) ||
    nextArg ||
    path.join(rootDir, "docs", "blueprint", "providers", "PROVIDER_MATRIX.md");

  if (writeFlag) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, content, "utf-8");
    console.log(`✓ Provider matrix successfully written to ${outputPath}`);
  } else {
    process.stdout.write(content);
  }
}
