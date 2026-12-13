import type { ProviderDef } from "./ollama.js";

export const QWEN_BASE_URLS = {
  intl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
  cn: "https://dashscope.aliyuncs.com/compatible-mode/v1",
} as const;

/**
 * Alibaba Cloud Qwen (DashScope) provider definition.
 * Supports international and China endpoints.
 * Normative reference: docs/blueprint/providers/PROVIDER_MATRIX.md.
 */
export const qwenProvider: ProviderDef = {
  id: "qwen",
  name: "Alibaba Cloud Qwen (DashScope)",
  family: "openai-chat",
  baseUrl: QWEN_BASE_URLS.intl,
  authType: "bearer",
  apiKeyEnv: "DASHSCOPE_API_KEY",
  defaultModel: "qwen3.7-plus",
  docUrl: "https://www.alibabacloud.com/help/en/model-studio",
  quirks: {
    streamUsage: true,
  },
};
