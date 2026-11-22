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
  "sandbox.denyDomains",
  "shell.dangerousCommands",
]);

const USER_OR_MANAGED_ONLY_KEYS = new Set(["permissions.allowYolo", "shell.safeCommands"]);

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
        !keyPath.startsWith("context.") &&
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
    if (scope === "project" && keyPath === "permissions.mode") {
      const currentMode = (target.mode ?? "auto-edit") as ApprovalMode;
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
      if (APPEND_ARRAY_KEYS.has(keyPath)) {
        const existing = Array.isArray(target[key]) ? (target[key] as unknown[]) : [];
        const merged = [...existing];
        for (const item of sourceVal) {
          const itemSerialized = JSON.stringify(item);
          const alreadyHas = merged.some((m) => JSON.stringify(m) === itemSerialized);
          if (!alreadyHas) {
            merged.push(item);
          }
        }
        target[key] = merged;
      } else {
        target[key] = [...sourceVal];
      }
      origins.set(keyPath, { scope, file, keyPath });
      continue;
    }

    // 7. Scalar replacement
    target[key] = sourceVal;
    origins.set(keyPath, { scope, file, keyPath });
  }
}
