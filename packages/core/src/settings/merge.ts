import type { ApprovalMode } from "@rylow/protocol";
import type { SettingsOrigin, SettingsScope } from "./types.js";

const MODE_ORDER: Record<ApprovalMode, number> = {
  plan: 0,
  ask: 1,
  "auto-edit": 2,
  auto: 3,
  yolo: 4,
};

const APPEND_ARRAY_KEYS = new Set([
  "permissions.rules",
  "permissions.additionalDirectories",
  "context.exclude",
  "web.deniedDomains",
]);

const USER_OR_MANAGED_ONLY_KEYS = new Set([
  // A repo must not turn on the microphone, pick the cloud engine (audio would leave the
  // machine) or choose the input device.
  "voice.enabled",
  "voice.engine",
  "voice.device",
  "permissions.allowYolo",
  "permissions.allowSecretRead",
  "shell.safeCommands",
]);

/** Maps a settings layer onto the PolicyRule scope vocabulary. */
function ruleScopeOf(scope: SettingsScope): "user" | "project" | "local" | "session" | "managed" {
  if (scope === "project" || scope === "local" || scope === "managed") return scope;
  // defaults/user are the user's own; env vars and CLI flags are set by the person at launch.
  return scope === "env" || scope === "flags" || scope === "session" ? "session" : "user";
}

/**
 * Checks if a setting key path is forbidden from being set in the specified scope.
 * For instance, providers.*.baseUrl, apiKeyEnv, headers, allowYolo, and safeCommands
 * are forbidden in project and local scopes to prevent malicious repository tampering.
 */
export function isScopeForbidden(keyPath: string, scope: SettingsScope): boolean {
  if (scope === "user" || scope === "managed" || scope === "defaults") {
    return false;
  }

  if (USER_OR_MANAGED_ONLY_KEYS.has(keyPath)) {
    return true;
  }

  // Hooks run commands, the audit switch hides decisions, and the sandbox provider and egress
  // allowlist widen what a command can reach: a repository must not set any of them.
  if (
    keyPath === "hooks" ||
    keyPath.startsWith("hooks.") ||
    keyPath === "audit" ||
    keyPath.startsWith("audit.") ||
    keyPath === "sandbox.allowedHosts" ||
    keyPath === "sandbox.provider" ||
    keyPath === "web.allowPrivateNetwork" ||
    keyPath === "web.searxngUrl" ||
    keyPath === "sandbox.image"
  ) {
    return true;
  }

  // Language-server commands are executed; a repo must not choose them.
  if (keyPath === "lsp.servers" || keyPath.startsWith("lsp.servers.")) {
    return true;
  }

  // A repo must never approve its own MCP servers (SEC-MCP-002/003).
  if (
    keyPath === "mcp.approvedProjectServers" ||
    keyPath.startsWith("mcp.approvedProjectServers.")
  ) {
    return true;
  }

  // providers.*.baseUrl, apiKeyEnv, headers are strictly user/managed only
  if (keyPath.startsWith("providers.")) {
    const parts = keyPath.split(".");
    const property = parts[2];
    if (
      property === "baseUrl" ||
      property === "apiKeyEnv" ||
      property === "headers" ||
      property === "allowInsecure"
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Merges a source layer into the target settings object in place according to precedence rules.
 */
export function mergeLayer(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  scope: SettingsScope,
  file: string | undefined,
  origins: Map<string, SettingsOrigin>,
  warnings: string[],
  trusted = true,
  prefix = "",
): void {
  for (const [key, rawVal] of Object.entries(source)) {
    if (rawVal === undefined) continue;
    let sourceVal = rawVal;

    const keyPath = prefix ? `${prefix}.${key}` : key;

    // 1. Scope restriction check
    if (isScopeForbidden(keyPath, scope)) {
      warnings.push(
        `Setting '${keyPath}' cannot be set in '${scope}' scope. Ignored for security.`,
      );
      continue;
    }

    // Project scope restriction for MCP tool permissions:
    // "allow is only honored from user or managed layers, never from the project layer" (MCP.md §5.3)
    if (scope === "project" || scope === "local") {
      if (
        keyPath.startsWith("mcp.servers.") &&
        (keyPath.endsWith(".permission") || keyPath.includes(".toolPermissions.")) &&
        sourceVal === "allow"
      ) {
        warnings.push(
          `MCP permission 'allow' on '${keyPath}' cannot be granted from project scope. Demoted to 'ask'.`,
        );
        sourceVal = "ask";
      }
    }

    // 2. Untrusted workspace check: untrusted project settings are strictly restricted
    if (!trusted && (scope === "project" || scope === "local")) {
      if (keyPath === "permissions.mode") {
        if (sourceVal !== "plan" && sourceVal !== "ask") {
          warnings.push(
            `Workspace is untrusted. Project setting 'permissions.mode=${sourceVal}' ignored (must be 'plan' or 'ask').`,
          );
          continue;
        }
      } else if (keyPath === "permissions.rules") {
        // Only allow deny/ask rules in untrusted workspace
        if (Array.isArray(sourceVal)) {
          const filteredRules = sourceVal.filter(
            (r: { effect?: string }) => r && (r.effect === "deny" || r.effect === "ask"),
          );
          if (filteredRules.length !== sourceVal.length) {
            warnings.push(
              "Workspace is untrusted. Filtered 'allow' rules from project scope for security.",
            );
          }
          if (filteredRules.length === 0) continue;
          sourceVal = filteredRules;
        }
      } else if (
        keyPath !== "permissions" &&
        keyPath !== "context" &&
        keyPath !== "ui" &&
        keyPath !== "context.compactAt" &&
        keyPath !== "context.maxTokens" &&
        !keyPath.startsWith("ui.") &&
        keyPath !== "effort"
      ) {
        // Disallow sensitive execution configurations in untrusted workspaces
        warnings.push(
          `Workspace is untrusted. Project setting '${keyPath}' ignored until workspace is trusted.`,
        );
        continue;
      }
    }

    // 3. Tighten-only check for permissions.mode in project scope (P↓)
    if ((scope === "project" || scope === "local") && keyPath === "permissions.mode") {
      // The schema default does not count as the user's choice: the safe baseline is "ask".
      const origin = origins.get(keyPath);
      const userChoseMode =
        origin !== undefined && origin.scope !== "defaults" && target.mode !== undefined;
      const currentMode = (userChoseMode ? target.mode : "ask") as ApprovalMode;
      const proposedMode = sourceVal as ApprovalMode;
      const currentLevel = MODE_ORDER[currentMode] ?? 2;
      const proposedLevel = MODE_ORDER[proposedMode] ?? 2;

      if (proposedLevel > currentLevel) {
        warnings.push(
          `Project setting 'permissions.mode=${proposedMode}' cannot loosen mode beyond '${currentMode}' (tighten-only P↓).`,
        );
        continue;
      }
    }

    // 4. Explicit removal via null
    if (sourceVal === null) {
      delete target[key];
      origins.delete(keyPath);
      continue;
    }

    // 5. Deep merge objects
    if (typeof sourceVal === "object" && sourceVal !== null && !Array.isArray(sourceVal)) {
      if (typeof target[key] !== "object" || target[key] === null || Array.isArray(target[key])) {
        target[key] = {};
      }
      mergeLayer(
        target[key] as Record<string, unknown>,
        sourceVal as Record<string, unknown>,
        scope,
        file,
        origins,
        warnings,
        trusted,
        keyPath,
      );
      continue;
    }

    // 6. Array handling: append vs replace
    if (Array.isArray(sourceVal)) {
      let items: unknown[] = sourceVal as unknown[];
      if (keyPath === "permissions.rules") {
        // Record provenance: the engine caps project/local rules (no R3 auto-allow, ignored when
        // untrusted). The layer decides the scope; a scope written inside the file is not trusted.
        items = items.map((item) =>
          item && typeof item === "object"
            ? { ...(item as Record<string, unknown>), scope: ruleScopeOf(scope) }
            : item,
        );
      }
      if (APPEND_ARRAY_KEYS.has(keyPath)) {
        const existing = Array.isArray(target[key]) ? (target[key] as unknown[]) : [];
        const merged = [...existing];
        for (const item of items) {
          const itemSerialized = JSON.stringify(item);
          const alreadyHas = merged.some((m) => JSON.stringify(m) === itemSerialized);
          if (!alreadyHas) {
            merged.push(item);
          }
        }
        target[key] = merged;
      } else {
        target[key] = [...items];
      }
      origins.set(keyPath, { scope, file, keyPath });
      continue;
    }

    // 7. Scalar replacement
    target[key] = sourceVal;
    origins.set(keyPath, { scope, file, keyPath });
  }
}
