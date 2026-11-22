import type { Quirks } from "../quirks.js";
import type { ProtocolFamily } from "../types.js";

export interface ProviderDef {
  id: string;
  name: string;
  family: ProtocolFamily;
  fallbackFamily?: ProtocolFamily | undefined;
  baseUrl: string;
  authType: "none" | "bearer" | "header";
  authHeader?: string | undefined;
  apiKeyEnv?: string | undefined;
  quirks?: Quirks | undefined;
  defaultModel?: string | undefined;
  tier?: "free" | "paid" | undefined;
  dataPolicyNote?: string | undefined;
  docUrl?: string | undefined;
}

export const ollamaProvider: ProviderDef = {
  id: "ollama",
  name: "Ollama (Local)",
  family: "openai-chat",
  baseUrl: "http://localhost:11434/v1",
  authType: "none",
  quirks: {
    streamUsage: false,
    toolCallIdsMissing: true,
  },
  defaultModel: "llama3.2",
};
