import { DEFAULT_INHERITED_ENV_VARS } from "@modelcontextprotocol/client/stdio";

/**
 * Builds an allowlisted environment for stdio MCP servers.
 * Normative reference: MCP.md §5.2 (process isolation)
 * "stdio servers get an allowlisted environment: PATH, HOME/USERPROFILE, TEMP/TMPDIR,
 *  LANG, SystemRoot on Windows, plus their declared env. No provider API keys are inherited."
 */
const ALLOWED_ENV_KEYS = new Set([
  ...DEFAULT_INHERITED_ENV_VARS,
  "PATH",
  "Path",
  "HOME",
  "USERPROFILE",
  "TEMP",
  "TMPDIR",
  "TMP",
  "LANG",
  "LC_ALL",
  "SystemRoot",
  "SYSTEMROOT",
  "COMSPEC",
  "ComSpec",
  "PATHEXT",
  "NODE_ENV",
]);

/**
 * Checks if a key looks like a sensitive provider secret or token
 */
function isBlacklistedSecretKey(key: string): boolean {
  const upper = key.toUpperCase();
  return (
    upper.includes("API_KEY") ||
    upper.includes("SECRET") ||
    upper.includes("AUTH_TOKEN") ||
    upper.includes("ACCESS_TOKEN") ||
    upper.startsWith("OPENAI_") ||
    upper.startsWith("ANTHROPIC_") ||
    upper.startsWith("GEMINI_") ||
    upper.startsWith("DEEPSEEK_") ||
    upper.startsWith("XAI_") ||
    upper.startsWith("MISTRAL_") ||
    upper.startsWith("GROQ_")
  );
}

export function buildMcpStdioEnv(
  declaredEnv?: Record<string, string> | undefined,
  hostEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const result: Record<string, string> = {};

  // 1. Inherit only strictly allowlisted host environment variables
  for (const [key, val] of Object.entries(hostEnv)) {
    if (val === undefined) continue;
    if (ALLOWED_ENV_KEYS.has(key) && !isBlacklistedSecretKey(key)) {
      result[key] = val;
    }
  }

  // 2. Explicitly overlay declared server environment variables
  if (declaredEnv) {
    for (const [key, val] of Object.entries(declaredEnv)) {
      if (val !== undefined) {
        result[key] = val;
      }
    }
  }

  return result;
}
